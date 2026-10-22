import os
import sys
import random
import datetime
import pandas as pd
import numpy as np
from typing import Tuple, Dict, Any, List

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

DATASET_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "..",
    "datasets-and-tests",
    "datasets",
    "historical_simulated_bookings.csv"
)

# Danh sách sân thể thao và đặc tính cơ sở vật chất
FIELDS_METADATA = [
    {"field_id": 1, "branch_id": 1, "sport_type": "football", "is_indoor": False, "base_price": 200000, "capacity": 6},
    {"field_id": 2, "branch_id": 1, "sport_type": "badminton", "is_indoor": True, "base_price": 80000, "capacity": 8},
    {"field_id": 3, "branch_id": 2, "sport_type": "tennis", "is_indoor": False, "base_price": 250000, "capacity": 4},
    {"field_id": 4, "branch_id": 2, "sport_type": "basketball", "is_indoor": True, "base_price": 120000, "capacity": 4},
    {"field_id": 5, "branch_id": 3, "sport_type": "football", "is_indoor": False, "base_price": 180000, "capacity": 6},
    {"field_id": 6, "branch_id": 3, "sport_type": "badminton", "is_indoor": True, "base_price": 70000, "capacity": 8},
]

# Các ngày lễ tiêu biểu tại Việt Nam
VIETNAM_HOLIDAYS = [
    "2026-01-01", "2026-02-14", "2026-02-15", "2026-02-16", "2026-02-17", # Tết
    "2026-04-26", # Giỗ tổ Hùng Vương
    "2026-04-30", "2026-05-01", # 30/4 - 1/5
    "2026-09-02", # Quốc khánh
    "2025-01-01", "2025-04-30", "2025-05-01", "2025-09-02"
]

def generate_historical_dataset(num_days: int = 180, save_path: str = DATASET_PATH) -> pd.DataFrame:
    """
    Tạo bộ dữ liệu lịch sử/mô phỏng đặt sân thể thao có tính chu kỳ thời gian và thời tiết thực tế
    """
    os.makedirs(os.path.dirname(save_path), exist_ok=True)
    random.seed(42)
    np.random.seed(42)

    start_date = datetime.date(2026, 4, 1) - datetime.timedelta(days=num_days)
    records = []
    booking_id = 1000

    hours = list(range(6, 23)) # 6h sáng đến 22h đêm

    for d in range(num_days):
        current_date = start_date + datetime.timedelta(days=d)
        date_str = current_date.strftime("%Y-%m-%d")
        dow = current_date.weekday() # 0: Mon ... 6: Sun
        is_weekend = 1 if dow in [5, 6] else 0
        is_holiday = 1 if date_str in VIETNAM_HOLIDAYS else 0

        # Thời tiết ngẫu nhiên theo mùa TP.HCM (Nắng 70%, Mưa 20%, Nhiều mây 10%)
        weather_roll = random.random()
        if weather_roll < 0.65:
            weather = "sunny"
            temp = round(random.uniform(30.0, 36.0), 1)
        elif weather_roll < 0.85:
            weather = "rainy"
            temp = round(random.uniform(25.0, 29.0), 1)
        else:
            weather = "cloudy"
            temp = round(random.uniform(28.0, 32.0), 1)

        for field in FIELDS_METADATA:
            f_id = field["field_id"]
            b_id = field["branch_id"]
            sport = field["sport_type"]
            is_indoor = field["is_indoor"]
            cap = field["capacity"]

            for hour in hours:
                # 1. Tính hệ số thời gian (Khung giờ vàng 17h-21h)
                if 17 <= hour <= 21:
                    hour_factor = 0.85 + random.uniform(0.0, 0.15)
                elif 6 <= hour <= 8:
                    hour_factor = 0.50 + random.uniform(-0.1, 0.15)
                elif 12 <= hour <= 14:
                    hour_factor = 0.20 + random.uniform(-0.05, 0.1)
                else:
                    hour_factor = 0.40 + random.uniform(-0.1, 0.1)

                # 2. Tác động của cuối tuần / ngày lễ
                if is_weekend or is_holiday:
                    if 8 <= hour <= 11 or 15 <= hour <= 21:
                        hour_factor = min(1.0, hour_factor + 0.25)
                    else:
                        hour_factor = min(1.0, hour_factor + 0.15)

                # 3. Tác động của thời tiết (Mưa làm giảm mạnh sân ngoài trời)
                if weather == "rainy":
                    if not is_indoor:
                        hour_factor *= random.uniform(0.15, 0.40)
                    else:
                        # Sân trong nhà lại hút khách hơn khi trời mưa
                        hour_factor = min(1.0, hour_factor * random.uniform(1.05, 1.25))

                # 4. Tính toán tỷ lệ lấp đầy (Occupancy Rate)
                occupancy_rate = max(0.0, min(1.0, round(hour_factor, 3)))

                # 5. Phân loại mức độ nhu cầu (Demand Level)
                if occupancy_rate >= 0.80:
                    demand_level = "peak"
                elif occupancy_rate >= 0.60:
                    demand_level = "high"
                elif occupancy_rate >= 0.35:
                    demand_level = "medium"
                else:
                    demand_level = "low"

                actual_bookings = int(round(occupancy_rate * cap))

                records.append({
                    "booking_id": booking_id,
                    "field_id": f_id,
                    "branch_id": b_id,
                    "sport_type": sport,
                    "is_indoor": 1 if is_indoor else 0,
                    "booking_date": date_str,
                    "booking_hour": hour,
                    "day_of_week": dow,
                    "is_weekend": is_weekend,
                    "is_holiday": is_holiday,
                    "weather_condition": weather,
                    "temperature_c": temp,
                    "occupancy_rate": occupancy_rate,
                    "demand_level": demand_level,
                    "bookings_count": actual_bookings,
                    "base_price": field["base_price"]
                })
                booking_id += 1

    df = pd.DataFrame(records)
    df.to_csv(save_path, index=False, encoding="utf-8")
    print(f"[DataPreprocessor] [OK] Da tao bo du lieu lich su/mo phong tai: {save_path} voi {len(df)} dong du lieu.")
    return df


class DataPreprocessor:
    """
    Quy trình làm sạch, biến đổi đặc trưng (Feature Engineering) và
    chia tập huấn luyện / kiểm thử theo thời gian (Time-based split).
    """
    def __init__(self, dataset_path: str = DATASET_PATH):
        self.dataset_path = dataset_path
        self.feature_columns = [
            "field_id", "branch_id", "is_indoor", "booking_hour", 
            "day_of_week", "is_weekend", "is_holiday", "temperature_c",
            "hour_sin", "hour_cos", "day_sin", "day_cos", "is_peak_hour",
            "sport_football", "sport_badminton", "sport_tennis", "sport_basketball",
            "weather_sunny", "weather_rainy", "weather_cloudy"
        ]
        self.target_column = "occupancy_rate"

    def load_data(self) -> pd.DataFrame:
        if not os.path.exists(self.dataset_path):
            return generate_historical_dataset(num_days=180, save_path=self.dataset_path)
        return pd.read_csv(self.dataset_path)

    def engineer_features(self, df: pd.DataFrame) -> pd.DataFrame:
        df = df.copy()
        df["booking_date"] = pd.to_datetime(df["booking_date"])
        df = df.sort_values(by=["booking_date", "booking_hour"]).reset_index(drop=True)

        # Biến đổi chu kỳ giờ trong ngày (24h)
        df["hour_sin"] = np.sin(2 * np.pi * df["booking_hour"] / 24.0)
        df["hour_cos"] = np.cos(2 * np.pi * df["booking_hour"] / 24.0)

        # Biến đổi chu kỳ ngày trong tuần (7 ngày)
        df["day_sin"] = np.sin(2 * np.pi * df["day_of_week"] / 7.0)
        df["day_cos"] = np.cos(2 * np.pi * df["day_of_week"] / 7.0)

        # Cờ giờ cao điểm (17h - 21h)
        df["is_peak_hour"] = df["booking_hour"].apply(lambda h: 1 if 17 <= h <= 21 else 0)

        # One-hot encoding môn thể thao
        for s in ["football", "badminton", "tennis", "basketball"]:
            df[f"sport_{s}"] = (df["sport_type"] == s).astype(int)

        # One-hot encoding thời tiết
        for w in ["sunny", "rainy", "cloudy"]:
            df[f"weather_{w}"] = (df["weather_condition"] == w).astype(int)

        return df

    def time_based_split(self, df: pd.DataFrame, test_ratio: float = 0.2) -> Tuple[pd.DataFrame, pd.DataFrame]:
        """
        Chia tập Train / Test THEO THỜI GIAN (Time-based split):
        80% thời gian đầu dùng để Huấn luyện (Train), 20% thời gian sau dùng để Đánh giá (Test).
        Không dùng random shuffle để phản ánh đúng thực tế chuỗi thời gian.
        """
        unique_dates = df["booking_date"].drop_duplicates().sort_values().reset_index(drop=True)
        split_idx = int(len(unique_dates) * (1 - test_ratio))
        split_date = unique_dates.iloc[split_idx]

        train_df = df[df["booking_date"] < split_date].copy()
        test_df = df[df["booking_date"] >= split_date].copy()

        print(f"[TimeBasedSplit] Mốc phân tách thời gian: {split_date.strftime('%Y-%m-%d')}")
        print(f"[TimeBasedSplit] Tập Train: {len(train_df)} mẫu | Tập Test: {len(test_df)} mẫu (Tỷ lệ test: {len(test_df)/len(df):.1%})")

        return train_df, test_df

    def prepare_train_test_matrices(self) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, List[str]]:
        raw_df = self.load_data()
        processed_df = self.engineer_features(raw_df)
        train_df, test_df = self.time_based_split(processed_df, test_ratio=0.2)

        X_train = train_df[self.feature_columns].values
        y_train = train_df[self.target_column].values

        X_test = test_df[self.feature_columns].values
        y_test = test_df[self.target_column].values

        return X_train, y_train, X_test, y_test, self.feature_columns

data_preprocessor = DataPreprocessor()
