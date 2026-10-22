import os
import sys
import time
import httpx
from typing import Dict, Any, Optional
from dotenv import load_dotenv

load_dotenv()

OPENWEATHERMAP_API_KEY = os.getenv("OPENWEATHERMAP_API_KEY", "").strip()
OPENWEATHERMAP_BASE_URL = "https://api.openweathermap.org/data/2.5"

BRANCH_COORDINATES = {
    1: {"name": "Chi nhánh Quận 1", "lat": 10.7769, "lon": 106.7009, "district": "Quận 1"},
    2: {"name": "Chi nhánh Quận 7", "lat": 10.7340, "lon": 106.7218, "district": "Quận 7"},
    3: {"name": "Chi nhánh Thủ Đức", "lat": 10.8494, "lon": 106.7716, "district": "TP. Thủ Đức"}
}

class WeatherService:
    """
    Dịch vụ tích hợp OpenWeatherMap API lấy dữ liệu thời tiết phục vụ
    dự báo nhu cầu đặt sân và bộ luật định giá động (Rule Engine).
    Hỗ trợ bảo mật biến môi trường, caching 30 phút và cơ chế fallback tự động.
    """
    def __init__(self, api_key: str = OPENWEATHERMAP_API_KEY):
        self.api_key = api_key
        self._cache: Dict[int, Dict[str, Any]] = {}
        self.cache_ttl_seconds = 1800 # 30 phút

    def _get_fallback_weather(self, branch_id: int) -> Dict[str, Any]:
        branch = BRANCH_COORDINATES.get(branch_id, BRANCH_COORDINATES[1])
        # Mô phỏng thời tiết nắng đẹp tiêu biểu TP.HCM
        return {
            "source": "fallback_offline",
            "branch_id": branch_id,
            "branch_name": branch["name"],
            "district": branch["district"],
            "weather_condition": "sunny",
            "weather_description": "Trời nắng, điều kiện chơi thể thao lý tưởng",
            "temperature_c": 32.5,
            "feels_like_c": 35.0,
            "humidity": 65,
            "rain_probability": 10,
            "is_raining": False,
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S")
        }

    async def get_weather(self, branch_id: int = 1) -> Dict[str, Any]:
        """
        Lấy thông tin thời tiết theo chi nhánh (có cache 30 phút)
        """
        now = time.time()
        # Kiểm tra cache còn hạn
        if branch_id in self._cache:
            entry = self._cache[branch_id]
            if now - entry["cached_at"] < self.cache_ttl_seconds:
                return entry["data"]

        branch = BRANCH_COORDINATES.get(branch_id, BRANCH_COORDINATES[1])

        # Nếu không có API Key hoặc key demo -> Dùng fallback
        if not self.api_key or "mock" in self.api_key or "demo" in self.api_key or len(self.api_key) < 16:
            fallback = self._get_fallback_weather(branch_id)
            self._cache[branch_id] = {"cached_at": now, "data": fallback}
            return fallback

        # Gọi OpenWeatherMap API
        url = f"{OPENWEATHERMAP_BASE_URL}/weather"
        params = {
            "lat": branch["lat"],
            "lon": branch["lon"],
            "appid": self.api_key,
            "units": "metric",
            "lang": "vi"
        }

        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                res = await client.get(url, params=params)
                if res.status_code == 200:
                    data = res.json()
                    weather_main = data.get("weather", [{}])[0].get("main", "Clear").lower()
                    weather_desc = data.get("weather", [{}])[0].get("description", "Trời trong xanh")

                    # Quy đổi về 3 nhóm chính: sunny, rainy, cloudy
                    if any(w in weather_main for w in ["rain", "drizzle", "thunderstorm"]):
                        cond = "rainy"
                        is_raining = True
                    elif any(w in weather_main for w in ["cloud", "mist", "haze"]):
                        cond = "cloudy"
                        is_raining = False
                    else:
                        cond = "sunny"
                        is_raining = False

                    main_info = data.get("main", {})
                    result = {
                        "source": "openweathermap_api",
                        "branch_id": branch_id,
                        "branch_name": branch["name"],
                        "district": branch["district"],
                        "weather_condition": cond,
                        "weather_description": weather_desc,
                        "temperature_c": round(main_info.get("temp", 31.0), 1),
                        "feels_like_c": round(main_info.get("feels_like", 33.0), 1),
                        "humidity": main_info.get("humidity", 70),
                        "rain_probability": 80 if is_raining else 15,
                        "is_raining": is_raining,
                        "timestamp": time.strftime("%Y-%m-%d %H:%M:%S")
                    }
                    self._cache[branch_id] = {"cached_at": now, "data": result}
                    return result
        except Exception:
            pass

        fallback = self._get_fallback_weather(branch_id)
        self._cache[branch_id] = {"cached_at": now, "data": fallback}
        return fallback

weather_service = WeatherService()
