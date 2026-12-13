import os
import sys
import math
import time
import datetime
from typing import Dict, Any, Optional, List, Tuple

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(os.path.dirname(CURRENT_DIR))
if SERVICE_ROOT not in sys.path:
    sys.path.insert(0, SERVICE_ROOT)

from app.demand_forecasting.predictor import demand_predictor
from app.dynamic_pricing.weather_service import weather_service
from app.database.connection import execute_query, execute_non_query

# RÀNG BUỘC PHÁP LÝ & KINH DOANH BẮT BUỘC:
# Giá sàn (Floor): Không bao giờ giảm quá 40% (Tối thiểu 60% giá niêm yết)
# Giá trần (Ceiling): Không bao giờ tăng quá 10% (Tối đa 110% giá niêm yết)
FLOOR_PRICE_RATIO = 0.60
CEILING_PRICE_RATIO = 1.10

class DynamicPricingRuleEngine:
    """
    Hệ thống Bộ luật Định giá động (Rule Engine) có kiểm soát nghiêm ngặt.
    Kết hợp Dự báo Nhu cầu (ML) + Thời tiết (OpenWeatherMap) + Khung giờ cao/thấp điểm.
    Bảo đảm 100% tuân thủ giá sàn 60% và giá trần 110%.
    """
    def __init__(self):
        self.rules_registry = [
            {"id": "RULE_1_BAD_WEATHER", "name": "Giảm giá kích cầu ngày mưa (Sân ngoài trời)", "priority": 1},
            {"id": "RULE_2_PEAK_HOUR", "name": "Phụ thu khung giờ cao điểm vàng (17h-21h)", "priority": 2},
            {"id": "RULE_3_WEEKEND_DEMAND", "name": "Điều chỉnh theo nhu cầu ngày cuối tuần", "priority": 3},
            {"id": "RULE_4_LOW_OCCUPANCY", "name": "Giảm giá giờ thấp điểm tăng tỷ lệ lấp đầy", "priority": 4},
            {"id": "RULE_5_INDOOR_RAINY", "name": "Tăng nhẹ sân trong nhà khi trời mưa", "priority": 5},
            {"id": "RULE_6_DEFAULT_BASE", "name": "Áp dụng giá niêm yết tiêu chuẩn", "priority": 6}
        ]

    async def calculate_price(
        self,
        field_id: int,
        base_price: float,
        slot_date: str,
        slot_hour: int = 18,
        weather_override: Optional[str] = None,
        persist_log: bool = True,
        constraints: Optional[Dict[str, Any]] = None,
        field_meta_override: Optional[Dict[str, Any]] = None,
        weather_data_override: Optional[Dict[str, Any]] = None,
        persist_forecast: bool = False
    ) -> Dict[str, Any]:
        """
        Tính toán giá động theo thứ tự ưu tiên quy tắc nghiệp vụ.
        Hỗ trợ ràng buộc đàm phán từ Admin (constraints) và luôn kẹp cứng
        Business Guardrails: Giá sàn 60% - Giá trần 110% so với giá niêm yết.
        """
        c = constraints or {}

        # 1. Dự báo nhu cầu từ Machine Learning
        field_info = dict(demand_predictor._get_field_info(field_id))
        if field_meta_override:
            field_info.update({k: v for k, v in field_meta_override.items() if v is not None})
        is_indoor = bool(field_info.get("is_indoor", False))
        branch_id = int(field_info.get("branch_id", 1))

        # 2. Lấy thông tin thời tiết
        if weather_data_override:
            weather_data = dict(weather_data_override)
        elif weather_override:
            w_low = weather_override.lower()
            is_r = w_low in ["rainy", "rain", "storm", "drizzle"]
            weather_data = {
                "weather_condition": "rainy" if is_r else ("cloudy" if w_low == "cloudy" else "sunny"),
                "weather_description": "Mưa rào lớn" if is_r else ("Râm mát, nhiều mây" if w_low == "cloudy" else "Trời nắng đẹp"),
                "is_raining": is_r,
                "rain_probability": 85 if is_r else (30 if w_low == "cloudy" else 10),
                "temperature_c": 27.0 if is_r else 31.5,
                "source": "override"
            }
        else:
            weather_data = await weather_service.get_weather(branch_id)

        w_cond = weather_data.get("weather_condition", "sunny")
        is_raining = bool(weather_data.get("is_raining", False))
        temp_c = float(weather_data.get("temperature_c", 31.0))

        # Dự báo nhu cầu ML với dữ liệu thời tiết (ghi bảng Forecasts nếu được yêu cầu)
        forecast = demand_predictor.predict_slot(
            field_id=field_id,
            target_date=slot_date,
            target_hour=slot_hour,
            weather=w_cond,
            temperature=temp_c,
            persist_to_db=persist_forecast
        )

        occupancy_rate = forecast["occupancy_rate"]
        demand_level = forecast["demand_level"]

        try:
            dt = datetime.datetime.strptime(slot_date, "%Y-%m-%d").date()
        except Exception:
            dt = datetime.date.today()
            slot_date = dt.strftime("%Y-%m-%d")

        dow = dt.weekday()
        is_weekend = dow in [5, 6]

        # Phân loại khung giờ rõ ràng cho bảng phân tích
        if 17 <= slot_hour <= 20:
            slot_category = "Giờ vàng cao điểm"
        elif 6 <= slot_hour <= 11:
            slot_category = "Sáng thấp điểm"
        elif 12 <= slot_hour <= 16:
            slot_category = "Trưa / Đầu chiều"
        else:
            slot_category = "Tối muộn"

        # 3. Áp dụng Rule Engine theo thứ tự ưu tiên (có tôn trọng ràng buộc đàm phán của Admin)
        factor_demand = 1.0
        factor_weather = 1.0
        factor_peak = 1.0
        applied_rule_id = "RULE_6_DEFAULT_BASE"
        applied_rule_name = "Áp dụng giá niêm yết tiêu chuẩn"
        reason = "Khung giờ và điều kiện bình thường, giữ nguyên giá tiêu chuẩn."

        keep_base_fields = set(int(x) for x in c.get("keep_base_field_ids", []) if str(x).isdigit())
        keep_base_branches = set(int(x) for x in c.get("keep_base_branch_ids", []) if str(x).isdigit())
        disable_rain_discount = bool(c.get("disable_rain_discount", False))
        disable_peak_surcharge = bool(c.get("disable_peak_surcharge", False))

        # Rào chắn an toàn kinh doanh bất biến (HARD BUSINESS GUARDRAILS: Sàn 60% — Trần 110%)
        # Tuyệt đối KHÔNG mở rộng trần > 110% hoặc hạ sàn < 60% dưới bất kỳ hình thức nào.
        system_floor_ratio = FLOOR_PRICE_RATIO
        system_ceiling_ratio = CEILING_PRICE_RATIO
        guardrail_clamped = False
        guardrail_note = ""

        req_min_g = c.get("min_guardrail_ratio")
        if req_min_g is not None:
            req_min_val = float(req_min_g)
            if req_min_val > 2.0:
                req_min_val /= 100.0
            if req_min_val < FLOOR_PRICE_RATIO:
                guardrail_clamped = True
                guardrail_note = (
                    f"Yêu cầu giá sàn {int(round(req_min_val * 100))}% thấp hơn rào chắn an toàn 60% "
                    f"(Sàn 60% — Trần 110%) -> đã kẹp cứng về 60%."
                )

        req_max_g = c.get("max_guardrail_ratio")
        if req_max_g is not None:
            req_max_val = float(req_max_g)
            if req_max_val > 2.0:
                req_max_val /= 100.0
            if req_max_val > CEILING_PRICE_RATIO:
                guardrail_clamped = True
                guardrail_note = (
                    f"Yêu cầu giá trần {int(round(req_max_val * 100))}% vượt quá rào chắn an toàn 110% "
                    f"(Sàn 60% — Trần 110%) -> đã kẹp cứng về 110%."
                )

        # Hệ số điều chỉnh tùy biến theo yêu cầu Admin (kẹp cứng trong biên độ [60%, 110%])
        custom_rain_pct = c.get("rain_discount_pct")  # VD: 20 nghĩa là giảm 20% -> 0.80
        if custom_rain_pct is not None:
            req_rain_pct = float(custom_rain_pct)
            if req_rain_pct > 40.0:
                guardrail_clamped = True
                guardrail_note = (
                    f"Yêu cầu giảm ngày mưa -{req_rain_pct:.0f}% thấp hơn giá sàn an toàn 60% -> đã kẹp cứng về -40%."
                )
            rain_factor_val = 1.0 - max(0.0, min(40.0, req_rain_pct)) / 100.0
        else:
            rain_factor_val = 0.70

        custom_peak_pct = c.get("peak_max_increase_pct")  # VD: 5 nghĩa là tăng tối đa +5% -> 1.05
        eff_peak_pct = 10.0
        if custom_peak_pct is not None:
            req_peak_pct = float(custom_peak_pct)
            if req_peak_pct > 10.0:
                guardrail_clamped = True
                guardrail_note = (
                    f"Yêu cầu phụ thu giờ vàng +{req_peak_pct:.0f}% vượt quá giá trần an toàn 110% (+10%) -> đã kẹp cứng về +10%."
                )
            eff_peak_pct = max(0.0, min(10.0, req_peak_pct))
            peak_factor_val = 1.0 + eff_peak_pct / 100.0
        else:
            peak_factor_val = 1.10

        custom_morning_discount_pct = c.get("morning_discount_pct")
        if custom_morning_discount_pct is not None:
            req_morning_pct = float(custom_morning_discount_pct)
            if req_morning_pct > 40.0:
                guardrail_clamped = True
                guardrail_note = (
                    f"Yêu cầu giảm giờ thấp điểm -{req_morning_pct:.0f}% thấp hơn giá sàn an toàn 60% -> đã kẹp cứng về -40%."
                )
            offpeak_factor_val = 1.0 - max(0.0, min(40.0, req_morning_pct)) / 100.0
        else:
            offpeak_factor_val = 0.75

        if field_id in keep_base_fields or branch_id in keep_base_branches:
            applied_rule_id = "RULE_6_DEFAULT_BASE"
            applied_rule_name = "Giữ nguyên giá niêm yết theo yêu cầu Admin"
            reason = "Admin yêu cầu giữ nguyên mức giá niêm yết chuẩn (100%) cho sân/chi nhánh này."
        # RULE 1: Sân ngoài trời bị mưa to -> Ưu tiên 1: giảm giá mạnh kích cầu
        elif is_raining and not is_indoor and not disable_rain_discount:
            applied_rule_id = "RULE_1_BAD_WEATHER"
            applied_rule_name = "Giảm giá kích cầu ngày mưa (Sân ngoài trời)"
            factor_weather = round(rain_factor_val, 3)
            factor_demand = 0.95 if custom_rain_pct is None else 1.0
            disc_lbl = int(round((1.0 - factor_weather * factor_demand) * 100))
            reason = f"Trời mưa ({weather_data.get('weather_description', 'mưa')}) đối với sân ngoài trời. Tự động giảm giá ~{min(40, disc_lbl)}% để hỗ trợ và thu hút khách hàng."

        # RULE 2: Khung giờ cao điểm (17h - 21h) -> Ưu tiên 2: phụ thu giờ vàng
        elif 17 <= slot_hour <= 21 and demand_level in ["peak", "high"] and not disable_peak_surcharge:
            applied_rule_id = "RULE_2_PEAK_HOUR"
            applied_rule_name = "Phụ thu khung giờ cao điểm vàng (17h-21h)"
            factor_peak = round(peak_factor_val, 3)
            factor_demand = 1.05 if (custom_peak_pct is None or eff_peak_pct >= 10.0) else 1.0
            inc_lbl = round((factor_peak - 1.0) * 100, 1)
            reason = f"Khung giờ cao điểm ({slot_hour}h00) với tỷ lệ lấp đầy dự báo {forecast['occupancy_percent']}. Áp dụng mức giá giờ vàng (+{inc_lbl}%)."

        # RULE 3: Cuối tuần có nhu cầu cao -> Ưu tiên 3: điều chỉnh theo nhu cầu ngày cuối tuần
        elif is_weekend and demand_level in ["peak", "high"] and not disable_peak_surcharge:
            applied_rule_id = "RULE_3_WEEKEND_DEMAND"
            applied_rule_name = "Điều chỉnh theo nhu cầu ngày cuối tuần"
            weekend_factor = min(peak_factor_val, 1.08) if custom_peak_pct is not None else 1.08
            factor_peak = round(weekend_factor, 3)
            inc_lbl = round((factor_peak - 1.0) * 100, 1)
            reason = f"Ngày cuối tuần ({'Thứ Bảy' if dow == 5 else 'Chủ Nhật'}) có lượng đặt chỗ đông. Điều chỉnh nhẹ +{inc_lbl}% theo cơ chế thị trường."

        # RULE 4: Giờ thấp điểm (6h - 15h) giữa tuần vắng khách -> Ưu tiên 4: giảm giá tăng tỷ lệ lấp đầy
        elif (6 <= slot_hour <= 15 or demand_level in ["low", "very_low"]) and not is_weekend and (demand_level in ["low", "very_low"] or 6 <= slot_hour <= 11 or 12 <= slot_hour <= 15):
            applied_rule_id = "RULE_4_LOW_OCCUPANCY"
            applied_rule_name = "Giảm giá giờ thấp điểm tăng tỷ lệ lấp đầy"
            factor_demand = round(offpeak_factor_val, 3)
            disc_lbl = int(round((1.0 - factor_demand) * 100))
            reason = f"Khung giờ thấp điểm ({slot_hour}h00 ngày trong tuần), tỷ lệ lấp đầy dự báo thấp ({forecast['occupancy_percent']}). Giảm {disc_lbl}% giá thuê để kích cầu lấp đầy sân."

        # RULE 5: Trời mưa nhưng sân trong nhà -> Ưu tiên 5: tăng nhẹ sân trong nhà khi trời mưa
        elif is_raining and is_indoor and demand_level in ["peak", "high", "medium"] and not disable_peak_surcharge:
            applied_rule_id = "RULE_5_INDOOR_RAINY"
            applied_rule_name = "Tăng nhẹ sân trong nhà khi trời mưa"
            indoor_factor = min(peak_factor_val, 1.08) if (custom_peak_pct is not None and float(custom_peak_pct) < 8.0) else 1.08
            factor_weather = round(indoor_factor, 3)
            factor_demand = 1.05 if (custom_peak_pct is None or float(custom_peak_pct) >= 10.0) else 1.0
            reason = "Thời tiết mưa ngoài trời khiến nhu cầu sân thể thao trong nhà tăng cao. Áp dụng mức điều chỉnh ưu tiên (+8%)."

        # 4. Tính toán giá gợi ý chưa qua clamp
        combined_factor = factor_demand * factor_weather * factor_peak
        suggested_price = round(base_price * combined_factor, -3)  # Làm tròn nghìn đồng

        # Áp dụng ràng buộc giá tối thiểu buổi sáng nếu Admin yêu cầu (VD: buổi sáng tối thiểu 175k)
        morning_min_price = c.get("morning_min_price")
        if morning_min_price is not None and 6 <= slot_hour <= 11:
            min_p_val = float(morning_min_price)
            # Chỉ nâng lên không vượt quá giá trần 110% của sân đó
            hard_ceil_temp = float(math.floor((base_price * CEILING_PRICE_RATIO + 1e-6) / 1000.0) * 1000)
            effective_morning_min = min(min_p_val, hard_ceil_temp)
            if suggested_price < effective_morning_min:
                suggested_price = round(effective_morning_min, -3)
                reason += f" [Áp dụng sàn buổi sáng Admin: tối thiểu {effective_morning_min:,.0f}đ]."

        # Áp dụng biên độ sàn/trần mềm nếu Admin yêu cầu (nhưng luôn kẹp cứng trong [60%, 110%])
        effective_floor_ratio = FLOOR_PRICE_RATIO
        effective_ceiling_ratio = CEILING_PRICE_RATIO

        if c.get("floor_ratio") is not None:
            req_floor = float(c["floor_ratio"])
            if req_floor > 2.0:
                req_floor /= 100.0
            if req_floor < FLOOR_PRICE_RATIO:
                guardrail_clamped = True
                guardrail_note = f"Yêu cầu giá sàn {int(round(req_floor*100))}% thấp hơn rào chắn an toàn 60% -> đã tự động kẹp về 60%."
                effective_floor_ratio = FLOOR_PRICE_RATIO
            else:
                effective_floor_ratio = min(1.0, req_floor)

        if c.get("ceiling_ratio") is not None:
            req_ceil = float(c["ceiling_ratio"])
            if req_ceil > 2.0:
                req_ceil /= 100.0
            if req_ceil > CEILING_PRICE_RATIO:
                guardrail_clamped = True
                guardrail_note = f"Yêu cầu giá trần {int(round(req_ceil*100))}% vượt quá rào chắn an toàn 110% -> đã tự động kẹp về 110%."
                effective_ceiling_ratio = CEILING_PRICE_RATIO
            else:
                effective_ceiling_ratio = max(1.0, req_ceil)

        # Kiểm tra ghi đè trực tiếp 1 ô giá từ Admin (Inline Override)
        override_key = f"{field_id}:{slot_hour}"
        field_overrides = c.get("field_overrides") or {}
        is_inline_overridden = False
        if override_key in field_overrides:
            is_inline_overridden = True
            suggested_price = round(float(field_overrides[override_key]), -3)
            reason = f"Admin chỉnh tay trực tiếp mức giá đề xuất ({suggested_price:,.0f}đ)."

        # 5. BẮT BUỘC ÁP DỤNG NGƯỠNG GIÁ SÀN CỨNG (60%) VÀ GIÁ TRẦN CỨNG (110%) — BẤT BIẾN
        # Dùng ceil cho sàn và floor cho trần (bội số 1.000đ) để KHÔNG BAO GIỜ làm tròn vượt biên độ
        hard_floor_price = float(math.ceil((base_price * FLOOR_PRICE_RATIO - 1e-6) / 1000.0) * 1000)
        hard_ceiling_price = float(math.floor((base_price * CEILING_PRICE_RATIO + 1e-6) / 1000.0) * 1000)
        floor_price = max(hard_floor_price, float(math.ceil((base_price * effective_floor_ratio - 1e-6) / 1000.0) * 1000))
        ceiling_price = min(hard_ceiling_price, float(math.floor((base_price * effective_ceiling_ratio + 1e-6) / 1000.0) * 1000))

        is_clamped_floor = False
        is_clamped_ceiling = False

        if suggested_price < floor_price:
            final_price = floor_price
            is_clamped_floor = True
            if is_inline_overridden and suggested_price < hard_floor_price:
                guardrail_clamped = True
                guardrail_note = f"Mức giá yêu cầu ({suggested_price:,.0f}đ) thấp hơn giá sàn an toàn 60% ({hard_floor_price:,.0f}đ) -> đã tự động kẹp về {hard_floor_price:,.0f}đ."
            reason += f" (Đã kẹp ngưỡng giá sàn {int(round(floor_price/base_price*100))}%: {floor_price:,.0f}đ)."
        elif suggested_price > ceiling_price:
            final_price = ceiling_price
            is_clamped_ceiling = True
            if is_inline_overridden and suggested_price > hard_ceiling_price:
                guardrail_clamped = True
                guardrail_note = f"Mức giá yêu cầu ({suggested_price:,.0f}đ) vượt giá trần an toàn 110% ({hard_ceiling_price:,.0f}đ) -> đã tự động kẹp về {hard_ceiling_price:,.0f}đ."
            reason += f" (Chạm ngưỡng giá trần {int(round(ceiling_price/base_price*100))}%: {ceiling_price:,.0f}đ)."
        else:
            final_price = suggested_price

        price_ratio = round(final_price / base_price, 3) if base_price > 0 else 1.0
        adjustment_percent = round(((final_price - base_price) / base_price) * 100.0, 1) if base_price > 0 else 0.0

        # Tính toán tác động doanh thu dự kiến cho slot này dựa trên độ co giãn cầu thực tế
        # (giống cơ chế simulation_evaluator.py)
        if applied_rule_id == "RULE_1_BAD_WEATHER":
            dyn_occ = min(1.0, occupancy_rate * 1.45)
        elif applied_rule_id == "RULE_4_LOW_OCCUPANCY":
            dyn_occ = min(1.0, occupancy_rate * (1.0 + max(0.0, (1.0 - price_ratio) * 1.5)))
        elif applied_rule_id in ["RULE_2_PEAK_HOUR", "RULE_3_WEEKEND_DEMAND"]:
            dyn_occ = min(1.0, occupancy_rate * (1.0 - max(0.0, (price_ratio - 1.0) * 0.20)))
        elif applied_rule_id == "RULE_5_INDOOR_RAINY":
            dyn_occ = min(1.0, occupancy_rate * 1.04)
        else:
            dyn_occ = occupancy_rate

        expected_revenue_fixed = round(base_price * occupancy_rate, -2)
        expected_revenue_dynamic = round(final_price * dyn_occ, -2)
        expected_revenue_diff = round(expected_revenue_dynamic - expected_revenue_fixed, -2)

        # 6. Ghi log vào bảng PricingLogs trên MSSQL (sporty_ai_db)
        log_id = None
        if persist_log:
            try:
                execute_non_query(
                    """
                    INSERT INTO pricing_logs (
                        field_id, base_price, suggested_price, final_price,
                        factor_demand, factor_weather, factor_peak_hour, reason, applied_at, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, GETDATE(), GETDATE())
                    """,
                    (
                        field_id,
                        base_price,
                        suggested_price,
                        final_price,
                        factor_demand,
                        factor_weather,
                        factor_peak,
                        reason
                    )
                )
                last_row = execute_query("SELECT TOP 1 id FROM pricing_logs ORDER BY id DESC")
                if last_row:
                    log_id = last_row[0].get("id")
            except Exception:
                pass

        return {
            "log_id": log_id,
            "field_id": field_id,
            "sport_type": field_info.get("sport_type"),
            "is_indoor": is_indoor,
            "slot_date": slot_date,
            "slot_hour": slot_hour,
            "slot_category": slot_category,
            "base_price": base_price,
            "suggested_price": suggested_price,
            "final_price": final_price,
            "price_ratio": price_ratio,
            "total_multiplier": price_ratio,
            "adjustment_percent": adjustment_percent,
            "adjustment_amount": final_price - base_price,
            "floor_price": hard_floor_price,
            "ceiling_price": hard_ceiling_price,
            "is_clamped_floor": is_clamped_floor,
            "is_clamped_ceiling": is_clamped_ceiling,
            "guardrail_clamped": guardrail_clamped,
            "guardrail_note": guardrail_note,
            "is_inline_overridden": is_inline_overridden,
            "expected_revenue_fixed": expected_revenue_fixed,
            "expected_revenue_dynamic": expected_revenue_dynamic,
            "expected_revenue_diff": expected_revenue_diff,
            "predicted_occupancy_rate": occupancy_rate,
            "dynamic_occupancy_rate": round(dyn_occ, 3),
            "factors": {
                "demand": factor_demand,
                "weather": factor_weather,
                "peak_hour": factor_peak,
                "combined": round(combined_factor, 3)
            },
            "applied_rule": {
                "id": applied_rule_id,
                "name": applied_rule_name
            },
            "forecast_context": {
                "occupancy_rate": occupancy_rate,
                "occupancy_percent": forecast["occupancy_percent"],
                "demand_level": demand_level,
                "forecast_id": forecast.get("forecast_id")
            },
            "weather_context": {
                "condition": w_cond,
                "description": weather_data.get("weather_description", "Ổn định"),
                "temperature_c": temp_c,
                "rain_probability": weather_data.get("rain_probability", 10),
                "is_raining": is_raining,
                "source": weather_data.get("source", "openweathermap")
            },
            "reason": reason,
            "status": "APPROVED_AUTO"
        }

rule_engine = DynamicPricingRuleEngine()
