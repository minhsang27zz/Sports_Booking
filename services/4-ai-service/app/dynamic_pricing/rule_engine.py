import os
import sys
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
        persist_log: bool = True
    ) -> Dict[str, Any]:
        """
        Tính toán giá động theo thứ tự ưu tiên quy tắc nghiệp vụ
        """
        # 1. Dự báo nhu cầu từ Machine Learning
        field_info = demand_predictor._get_field_info(field_id)
        is_indoor = field_info.get("is_indoor", False)
        branch_id = field_info.get("branch_id", 1)

        # 2. Lấy thông tin thời tiết
        if weather_override:
            weather_data = {
                "weather_condition": weather_override.lower(),
                "is_raining": (weather_override.lower() == "rainy"),
                "temperature_c": 31.0
            }
        else:
            weather_data = await weather_service.get_weather(branch_id)

        w_cond = weather_data.get("weather_condition", "sunny")
        is_raining = weather_data.get("is_raining", False)
        temp_c = weather_data.get("temperature_c", 31.0)

        # Dự báo nhu cầu ML với dữ liệu thời tiết
        forecast = demand_predictor.predict_slot(
            field_id=field_id,
            target_date=slot_date,
            target_hour=slot_hour,
            weather=w_cond,
            temperature=temp_c,
            persist_to_db=False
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

        # 3. Áp dụng Rule Engine theo thứ tự ưu tiên
        factor_demand = 1.0
        factor_weather = 1.0
        factor_peak = 1.0
        applied_rule_id = "RULE_6_DEFAULT_BASE"
        applied_rule_name = "Áp dụng giá niêm yết tiêu chuẩn"
        reason = "Khung giờ và điều kiện bình thường, giữ nguyên giá tiêu chuẩn."

        # RULE 1: Sân ngoài trời bị mưa to -> Ưu tiên 1: giảm giá mạnh kích cầu
        if is_raining and not is_indoor:
            applied_rule_id = "RULE_1_BAD_WEATHER"
            applied_rule_name = "Giảm giá kích cầu ngày mưa (Sân ngoài trời)"
            factor_weather = 0.70 # Giảm 30%
            factor_demand = 0.95
            reason = f"Trời mưa ({weather_data.get('weather_description', 'mưa')}) đối với sân ngoài trời. Tự động giảm giá 30% để hỗ trợ và thu hút khách hàng."

        # RULE 2: Khung giờ cao điểm (17h - 21h) -> Ưu tiên 2: phụ thu giờ vàng
        elif 17 <= slot_hour <= 21 and demand_level in ["peak", "high"]:
            applied_rule_id = "RULE_2_PEAK_HOUR"
            applied_rule_name = "Phụ thu khung giờ cao điểm vàng (17h-21h)"
            factor_peak = 1.10 # Tăng 10%
            factor_demand = 1.05
            reason = f"Khung giờ cao điểm ({slot_hour}h00) với tỷ lệ lấp đầy dự báo {forecast['occupancy_percent']}. Áp dụng mức giá giờ vàng (+10%)."

        # RULE 3: Cuối tuần có nhu cầu cao -> Ưu tiên 3: điều chỉnh theo nhu cầu ngày cuối tuần
        elif is_weekend and demand_level in ["peak", "high"]:
            applied_rule_id = "RULE_3_WEEKEND_DEMAND"
            applied_rule_name = "Điều chỉnh theo nhu cầu ngày cuối tuần"
            factor_peak = 1.08 # Tăng 8%
            reason = f"Ngày cuối tuần ({'Thứ Bảy' if dow == 5 else 'Chủ Nhật'}) có lượng đặt chỗ đông. Điều chỉnh nhẹ +8% theo cơ chế thị trường."

        # RULE 4: Giờ thấp điểm (9h - 15h) giữa tuần vắng khách -> Ưu tiên 4: giảm giá tăng tỷ lệ lấp đầy
        elif (9 <= slot_hour <= 15 or demand_level in ["low", "very_low"]) and not is_weekend:
            applied_rule_id = "RULE_4_LOW_OCCUPANCY"
            applied_rule_name = "Giảm giá giờ thấp điểm tăng tỷ lệ lấp đầy"
            factor_demand = 0.75 # Giảm 25%
            reason = f"Khung giờ thấp điểm ({slot_hour}h00 ngày trong tuần), tỷ lệ lấp đầy dự báo thấp ({forecast['occupancy_percent']}). Giảm 25% giá thuê để kích cầu lấp đầy sân."

        # RULE 5: Trời mưa nhưng sân trong nhà -> Ưu tiên 5: tăng nhẹ sân trong nhà khi trời mưa
        elif is_raining and is_indoor and demand_level in ["peak", "high", "medium"]:
            applied_rule_id = "RULE_5_INDOOR_RAINY"
            applied_rule_name = "Tăng nhẹ sân trong nhà khi trời mưa"
            factor_weather = 1.08 # Tăng 8%
            factor_demand = 1.05
            reason = "Thời tiết mưa ngoài trời khiến nhu cầu sân thể thao trong nhà tăng cao. Áp dụng mức điều chỉnh ưu tiên (+8%)."

        # 4. Tính toán giá gợi ý chưa qua clamp
        combined_factor = factor_demand * factor_weather * factor_peak
        suggested_price = round(base_price * combined_factor, -3) # Làm tròn nghìn đồng

        # 5. BẮT BUỘC ÁP DỤNG NGƯỠNG GIÁ SÀN (60%) VÀ GIÁ TRẦN (110%)
        floor_price = round(base_price * FLOOR_PRICE_RATIO, -3)
        ceiling_price = round(base_price * CEILING_PRICE_RATIO, -3)

        is_clamped_floor = False
        is_clamped_ceiling = False

        if suggested_price < floor_price:
            final_price = floor_price
            is_clamped_floor = True
            reason += f" (Đã chạm ngưỡng giá sàn 60% niêm yết: {floor_price:,.0f}đ)."
        elif suggested_price > ceiling_price:
            final_price = ceiling_price
            is_clamped_ceiling = True
            reason += f" (Đã chạm ngưỡng giá trần 110% niêm yết: {ceiling_price:,.0f}đ)."
        else:
            final_price = suggested_price

        adjustment_percent = round(((final_price - base_price) / base_price) * 100.0, 1)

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
            "slot_date": slot_date,
            "slot_hour": slot_hour,
            "base_price": base_price,
            "suggested_price": suggested_price,
            "final_price": final_price,
            "adjustment_percent": adjustment_percent,
            "adjustment_amount": final_price - base_price,
            "floor_price": floor_price,
            "ceiling_price": ceiling_price,
            "is_clamped_floor": is_clamped_floor,
            "is_clamped_ceiling": is_clamped_ceiling,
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
                "demand_level": demand_level
            },
            "weather_context": {
                "condition": w_cond,
                "temperature_c": temp_c,
                "is_raining": is_raining,
                "source": weather_data.get("source")
            },
            "reason": reason,
            "status": "APPROVED_AUTO"
        }

rule_engine = DynamicPricingRuleEngine()
