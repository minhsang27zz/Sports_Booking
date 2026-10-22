from app.demand_forecasting.forecaster import demand_forecaster
from app.database.connection import execute_non_query

class DynamicPricingEngine:
    def calculate_price(self, field_id: int, base_price: float, slot_date: str, slot_hour: int = 18, weather: str = "sunny") -> dict:
        forecast = demand_forecaster.forecast_demand(field_id, slot_date, slot_hour)
        demand_level = forecast.get("demand_level", "medium")

        # Hệ số nhu cầu
        demand_factor = 1.0
        if demand_level == "peak":
            demand_factor = 1.15  # Tăng 15% giờ cực cao điểm
        elif demand_level == "high":
            demand_factor = 1.10  # Tăng 10%
        elif demand_level == "low":
            demand_factor = 0.90  # Giảm 10% giờ thấp điểm kích cầu

        # Hệ số thời tiết
        weather_factor = 1.0
        if weather == "rainy":
            weather_factor = 0.85 # Giảm 15% khi trời mưa kích cầu sân có mái che
        elif weather == "sunny":
            weather_factor = 1.0

        # Giờ cao điểm
        peak_factor = 1.1 if (17 <= slot_hour <= 20) else 1.0

        final_multiplier = demand_factor * weather_factor * peak_factor
        suggested_price = round(base_price * final_multiplier, -3) # Làm tròn nghìn đồng
        
        reason = f"Định giá dựa trên nhu cầu [{demand_level}], giờ [{slot_hour}h], thời tiết [{weather}]"

        try:
            execute_non_query(
                """
                INSERT INTO pricing_logs (field_id, base_price, suggested_price, final_price, factor_demand, factor_weather, factor_peak_hour, reason)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (field_id, base_price, suggested_price, suggested_price, demand_factor, weather_factor, peak_factor, reason)
            )
        except Exception as e:
            print(f"[DynamicPricing] DB log warning: {e}")

        return {
            "field_id": field_id,
            "base_price": base_price,
            "suggested_price": suggested_price,
            "discount_or_surge_percentage": round((suggested_price - base_price) / base_price * 100, 1),
            "factors": {
                "demand": demand_factor,
                "weather": weather_factor,
                "peak_hour": peak_factor
            },
            "reason": reason
        }

dynamic_pricing_engine = DynamicPricingEngine()
