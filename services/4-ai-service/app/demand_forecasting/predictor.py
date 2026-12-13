import os
import sys
import datetime
import numpy as np
import pandas as pd
from typing import Dict, Any, List, Optional

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(os.path.dirname(CURRENT_DIR))
if SERVICE_ROOT not in sys.path:
    sys.path.insert(0, SERVICE_ROOT)

from app.demand_forecasting.models_trainer import models_trainer, RF_MODEL_PATH
from app.demand_forecasting.data_preprocessor import data_preprocessor, FIELDS_METADATA, VIETNAM_HOLIDAYS
from app.database.connection import execute_query, execute_non_query

class DemandPredictor:
    """
    Công cụ dự báo nhu cầu đặt sân và tỷ lệ lấp đầy dựa trên Machine Learning.
    Tự động phân loại khung giờ cao điểm / thấp điểm và ghi nhận vào CSDL forecasts.
    """
    def __init__(self):
        self.trainer = models_trainer

    def _get_field_info(self, field_id: int) -> Dict[str, Any]:
        for f in FIELDS_METADATA:
            if f["field_id"] == field_id:
                return f
        return {
            "field_id": field_id,
            "branch_id": 1,
            "sport_type": "football",
            "is_indoor": False,
            "base_price": 200000,
            "capacity": 6
        }

    def predict_slot(
        self,
        field_id: int,
        target_date: str,
        target_hour: int,
        weather: Optional[str] = "sunny",
        temperature: Optional[float] = 31.0,
        persist_to_db: bool = True
    ) -> Dict[str, Any]:
        """
        Dự báo tỷ lệ lấp đầy cho 1 khung giờ cụ thể và lưu vào CSDL forecasts nếu được yêu cầu.
        """
        _, rf_model = self.trainer.load_or_train()
        # Tối ưu độ trễ suy luận đơn lẻ trên CPU (tránh overhead mở 20 luồng joblib cho 1 mẫu)
        if getattr(rf_model, "n_jobs", None) != 1:
            rf_model.n_jobs = 1
        field_info = self._get_field_info(field_id)

        try:
            dt = datetime.datetime.strptime(target_date, "%Y-%m-%d").date()
        except Exception:
            dt = datetime.date.today()
            target_date = dt.strftime("%Y-%m-%d")

        dow = dt.weekday()
        is_weekend = 1 if dow in [5, 6] else 0
        is_holiday = 1 if target_date in VIETNAM_HOLIDAYS else 0
        weather_clean = weather.lower() if weather else "sunny"
        if weather_clean not in ["sunny", "rainy", "cloudy"]:
            weather_clean = "sunny"

        # Tính toán đặc trưng vòng lặp thời gian
        hour_sin = np.sin(2 * np.pi * target_hour / 24.0)
        hour_cos = np.cos(2 * np.pi * target_hour / 24.0)
        day_sin = np.sin(2 * np.pi * dow / 7.0)
        day_cos = np.cos(2 * np.pi * dow / 7.0)
        is_peak_hour = 1 if 17 <= target_hour <= 21 else 0

        # One-hot đặc trưng
        sport = field_info["sport_type"]
        sport_football = 1 if sport == "football" else 0
        sport_badminton = 1 if sport == "badminton" else 0
        sport_tennis = 1 if sport == "tennis" else 0
        sport_basketball = 1 if sport == "basketball" else 0

        w_sunny = 1 if weather_clean == "sunny" else 0
        w_rainy = 1 if weather_clean == "rainy" else 0
        w_cloudy = 1 if weather_clean == "cloudy" else 0

        features = np.array([[
            field_id,
            field_info["branch_id"],
            1 if field_info["is_indoor"] else 0,
            target_hour,
            dow,
            is_weekend,
            is_holiday,
            temperature or 31.0,
            hour_sin,
            hour_cos,
            day_sin,
            day_cos,
            is_peak_hour,
            sport_football,
            sport_badminton,
            sport_tennis,
            sport_basketball,
            w_sunny,
            w_rainy,
            w_cloudy
        ]])

        pred_occupancy = float(np.clip(rf_model.predict(features)[0], 0.0, 1.0))

        # Phân loại mức độ nhu cầu
        if pred_occupancy >= 0.75:
            demand_level = "peak"
            category_vn = "Giờ cao điểm (Nhu cầu rất cao)"
        elif pred_occupancy >= 0.60:
            demand_level = "high"
            category_vn = "Giờ cao điểm vừa"
        elif pred_occupancy >= 0.38:
            demand_level = "medium"
            category_vn = "Giờ bình thường"
        elif pred_occupancy >= 0.20:
            demand_level = "low"
            category_vn = "Giờ thấp điểm"
        else:
            demand_level = "very_low"
            category_vn = "Giờ rất thấp điểm (Vắng khách)"

        cap = field_info["capacity"]
        predicted_bookings = int(round(pred_occupancy * cap))
        confidence = 0.94 if demand_level in ["peak", "low"] else 0.88

        # Lưu kết quả vào CSDL sporty_ai_db (Bảng forecasts)
        saved_id = None
        if persist_to_db:
            try:
                execute_non_query(
                    """
                    INSERT INTO forecasts (
                        branch_id, field_id, forecast_date, forecast_hour,
                        predicted_demand_level, predicted_booking_count,
                        confidence_score, weather_condition, model_version, created_at
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'v2-random-forest', GETDATE())
                    """,
                    (
                        field_info["branch_id"],
                        field_id,
                        target_date,
                        target_hour,
                        demand_level,
                        predicted_bookings,
                        confidence,
                        weather_clean
                    )
                )
                last_row = execute_query("SELECT TOP 1 id FROM forecasts ORDER BY id DESC")
                if last_row:
                    saved_id = last_row[0].get("id")
            except Exception as e:
                # Ghi nhận nhẹ nếu DB đang bận
                pass

        return {
            "forecast_id": saved_id,
            "field_id": field_id,
            "branch_id": field_info["branch_id"],
            "sport_type": sport,
            "target_date": target_date,
            "target_hour": target_hour,
            "occupancy_rate": round(pred_occupancy, 3),
            "occupancy_percent": f"{pred_occupancy * 100:.1f}%",
            "demand_level": demand_level,
            "demand_category_vn": category_vn,
            "predicted_booking_count": predicted_bookings,
            "capacity": cap,
            "confidence_score": confidence,
            "weather": weather_clean,
            "temperature_c": temperature,
            "model_version": "v2-random-forest"
        }

    def predict_full_day(
        self,
        field_id: int,
        target_date: str,
        weather: Optional[str] = "sunny",
        temperature: Optional[float] = 31.0
    ) -> Dict[str, Any]:
        """
        Dự báo toàn bộ các khung giờ trong ngày (6h - 22h) để hiển thị Dashboard
        """
        hourly_forecasts = []
        peak_hours = []
        low_hours = []

        for h in range(6, 23):
            # Lưu 1-2 khung giờ tiêu biểu vào DB, các giờ khác dự báo realtime
            should_save = (h in [8, 14, 18, 20])
            pred = self.predict_slot(
                field_id=field_id,
                target_date=target_date,
                target_hour=h,
                weather=weather,
                temperature=temperature,
                persist_to_db=should_save
            )
            hourly_forecasts.append(pred)
            if pred["demand_level"] in ["peak", "high"]:
                peak_hours.append(h)
            elif pred["demand_level"] in ["low", "very_low"]:
                low_hours.append(h)

        avg_occupancy = float(np.mean([f["occupancy_rate"] for f in hourly_forecasts]))

        return {
            "field_id": field_id,
            "target_date": target_date,
            "average_occupancy_rate": round(avg_occupancy, 3),
            "average_occupancy_percent": f"{avg_occupancy * 100:.1f}%",
            "total_slots": len(hourly_forecasts),
            "peak_hours_count": len(peak_hours),
            "low_hours_count": len(low_hours),
            "peak_hours_list": peak_hours,
            "low_hours_list": low_hours,
            "hourly_timeline": hourly_forecasts
        }

demand_predictor = DemandPredictor()
