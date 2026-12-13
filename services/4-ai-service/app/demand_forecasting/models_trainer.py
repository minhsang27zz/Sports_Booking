import os
import sys
import joblib
import numpy as np
from typing import Dict, Any, Tuple
from sklearn.linear_model import LinearRegression
from sklearn.ensemble import RandomForestRegressor

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(os.path.dirname(CURRENT_DIR))
if SERVICE_ROOT not in sys.path:
    sys.path.insert(0, SERVICE_ROOT)

from app.demand_forecasting.data_preprocessor import data_preprocessor

MODEL_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "saved_models")
os.makedirs(MODEL_DIR, exist_ok=True)

LINEAR_MODEL_PATH = os.path.join(MODEL_DIR, "linear_regression_baseline.joblib")
RF_MODEL_PATH = os.path.join(MODEL_DIR, "random_forest_model.joblib")

class DemandModelsTrainer:
    """
    Huấn luyện mô hình cơ sở Linear Regression (Baseline)
    và mô hình phi tuyến Random Forest để dự báo nhu cầu đặt sân.
    """
    def __init__(self):
        self.linear_model = None
        self.rf_model = None
        self.feature_columns = None

    def train_models(self) -> Dict[str, Any]:
        print("[Trainer] Dang chuan bi du lieu va chia tap theo thoi gian (Time-based split)...")
        X_train, y_train, X_test, y_test, feature_cols = data_preprocessor.prepare_train_test_matrices()
        self.feature_columns = feature_cols

        # 1. Huấn luyện Linear Regression (Baseline)
        print("[Trainer] Huan luyen mo hinh co so Linear Regression (Baseline)...")
        self.linear_model = LinearRegression()
        self.linear_model.fit(X_train, y_train)
        joblib.dump(self.linear_model, LINEAR_MODEL_PATH)

        # 2. Huấn luyện Random Forest Regressor (Phi tuyến)
        print("[Trainer] Huan luyen mo hinh phi tuyen Random Forest Regressor (n_estimators=100, max_depth=14)...")
        self.rf_model = RandomForestRegressor(
            n_estimators=100,
            max_depth=14,
            min_samples_split=5,
            min_samples_leaf=2,
            random_state=42,
            n_jobs=-1
        )
        self.rf_model.fit(X_train, y_train)
        joblib.dump(self.rf_model, RF_MODEL_PATH)
        # Đặt n_jobs=1 sau khi huấn luyện để suy luận đơn mẫu trên CPU không tốn chi phí khởi tạo luồng
        self.rf_model.n_jobs = 1

        print("[Trainer] [OK] Da huan luyen va luu cac mo hinh vao thu muc saved_models thanh cong!")

        return {
            "linear_model_path": LINEAR_MODEL_PATH,
            "rf_model_path": RF_MODEL_PATH,
            "train_samples": len(X_train),
            "test_samples": len(X_test),
            "num_features": len(feature_cols)
        }

    def load_or_train(self, force_reload: bool = False) -> Tuple[Any, Any]:
        if (
            not force_reload
            and self.linear_model is not None
            and self.rf_model is not None
        ):
            return self.linear_model, self.rf_model

        if os.path.exists(LINEAR_MODEL_PATH) and os.path.exists(RF_MODEL_PATH):
            self.linear_model = joblib.load(LINEAR_MODEL_PATH)
            self.rf_model = joblib.load(RF_MODEL_PATH)
            if getattr(self.rf_model, "n_jobs", None) != 1:
                self.rf_model.n_jobs = 1
            self.feature_columns = data_preprocessor.feature_columns
        else:
            self.train_models()
        return self.linear_model, self.rf_model

models_trainer = DemandModelsTrainer()

if __name__ == "__main__":
    models_trainer.train_models()
