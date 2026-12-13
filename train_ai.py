"""
SPORTY - PIPELINE HUẤN LUYỆN DỰ BÁO VÀ KIỂM ĐỊNH AI
File: train_ai.py
Chạy lệnh: py train_ai.py  (hoặc: npm run train:ai)
"""

import os
import sys
import json
import time
import shutil

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
AI_SERVICE_DIR = os.path.join(ROOT_DIR, "services", "4-ai-service")
if AI_SERVICE_DIR not in sys.path:
    sys.path.insert(0, AI_SERVICE_DIR)


def print_banner(title: str):
    print("\n" + "=" * 72)
    print(f" 🚀 {title}")
    print("=" * 72)


def step1_train_demand_forecasting():
    print_banner("BƯỚC 1/4: HUẤN LUYỆN MÔ HÌNH DỰ BÁO NHU CẦU & ĐỊNH GIÁ ĐỘNG (A3)")
    from app.demand_forecasting.models_trainer import models_trainer
    from app.demand_forecasting.evaluator import model_evaluator
    from app.dynamic_pricing.simulation_evaluator import simulation_evaluator

    t0 = time.time()
    train_info = models_trainer.train_models()
    eval_metrics = model_evaluator.evaluate_all()
    sim_report = simulation_evaluator.run_simulation()
    elapsed = round(time.time() - t0, 2)

    lr_m = eval_metrics.get("baseline_linear_regression", {})
    rf_m = eval_metrics.get("random_forest", {})
    comp = eval_metrics.get("comparison_summary", {})

    print(f" ✅ Thời gian huấn luyện: {elapsed}s")
    print(f" 📊 Số mẫu Train: {train_info['train_samples']} | Số mẫu Test: {train_info['test_samples']}")
    print(f" 📈 Linear Regression (Baseline) -> MAE: {lr_m.get('mae')} | WAPE: {lr_m.get('wape_percent')}% | R2: {lr_m.get('r2_score')}")
    print(f" 🌲 Random Forest Regressor      -> MAE: {rf_m.get('mae')} | WAPE: {rf_m.get('wape_percent')}% | R2: {rf_m.get('r2_score')}")
    print(f" 🏆 Mô hình tốt nhất: {comp.get('best_model')} (Giảm {comp.get('wape_reduction_percent')}% sai số WAPE)")
    print(f" 💾 Đã lưu trọng số tại: {train_info['rf_model_path']}")


def step2_evaluate_and_register_booking_agent():
    print_banner("BƯỚC 2/4: KIỂM ĐỊNH & ĐỒNG BỘ TRỢ LÝ AI ĐẶT SÂN TIẾNG VIỆT (A1)")
    eval_dir = os.path.join(AI_SERVICE_DIR, "datasets-and-tests")
    if eval_dir not in sys.path:
        sys.path.insert(0, eval_dir)
    from evaluate_booking_agent import run_evaluation

    run_evaluation()

    ollama_bin = shutil.which("ollama")
    if not ollama_bin:
        local_ollama = os.path.expandvars(r"%LOCALAPPDATA%\Programs\Ollama\ollama.exe")
        if os.path.exists(local_ollama):
            ollama_bin = local_ollama

    if ollama_bin:
        print(f" 🤖 Phát hiện Ollama tại: {ollama_bin}")
        modelfile_path = os.path.join(AI_SERVICE_DIR, "Modelfile")
        if os.path.exists(modelfile_path):
            import subprocess
            res_list = subprocess.run(
                [ollama_bin, "list"], capture_output=True, text=True, encoding="utf-8", errors="replace"
            )
            if res_list.returncode != 0:
                print(" ℹ️  Không đọc được danh sách model Ollama.")
                return
            installed = {line.split()[0] for line in res_list.stdout.splitlines() if line.strip()}
            if "sporty-booking-agent:latest" in installed:
                print(" ℹ️  sporty-booking-agent:latest đã có trong Ollama.")
            elif "qwen2.5:3b-instruct-q4_K_M" in installed:
                print(" 🔧 Đăng ký cấu hình sporty-booking-agent từ Modelfile.")
                subprocess.run([ollama_bin, "create", "sporty-booking-agent", "-f", modelfile_path], check=True)
                print(" ✅ Đăng ký cấu hình thành công.")
    else:
        print(" ℹ️  Ollama CLI chưa sẵn sàng. Kết quả NLU ở trên đến từ bộ luật.")


def step3_evaluate_sentiment_nlp():
    print_banner("BƯỚC 3/4: HUẤN LUYỆN & ĐÁNH GIÁ NLP PHÂN TÍCH ĐÁNH GIÁ SÂN (B3)")
    from app.extensions.review_sentiment_alert import review_sentiment_alert_engine

    report = review_sentiment_alert_engine.evaluate_on_labeled_dataset()
    macro = report.get("macro_metrics", {})
    aspects = report.get("aspect_extraction_accuracy", {})
    print(f" 📝 Tổng số mẫu đánh giá gán nhãn: {report.get('dataset_size', 100)} câu")
    print(f" 🎯 Độ chính xác phân loại Sắc thái (Overall Accuracy): {report.get('overall_accuracy', 0)}%")
    print(f" 📊 Macro Precision: {macro.get('precision', 0)}% | Macro Recall: {macro.get('recall', 0)}% | Macro F1: {macro.get('f1_score', 0)}%")
    print(f" 🚨 Độ chính xác trích xuất khía cạnh -> Vệ sinh: {aspects.get('cleanliness')}% | Ánh sáng: {aspects.get('lighting')}% | Mặt sân: {aspects.get('court_surface')}%")


def step4_validate_sft_qlora():
    print_banner("BƯỚC 4/4: KIỂM ĐỊNH CẤU TRÚC DỮ LIỆU SFT CHATBOT")
    from training_qlora.customer_dataset import DEFAULT_DATASET, load_dataset

    for split, rows in load_dataset(DEFAULT_DATASET).items():
        print(f" 📦 {split}: {len(rows)} mẫu hợp lệ theo schema và checksum.")
    print(" Để đo token và cập nhật trọng số QLoRA, xem training_qlora/COLAB_TRAINING_GUIDE.md.")


if __name__ == "__main__":
    print("\n" + "#" * 72)
    print(" 🏆 HUẤN LUYỆN DỰ BÁO VÀ KIỂM ĐỊNH AI SPORTY")
    print("#" * 72)
    step1_train_demand_forecasting()
    step2_evaluate_and_register_booking_agent()
    step3_evaluate_sentiment_nlp()
    step4_validate_sft_qlora()
    print("\n" + "=" * 72)
    print(" ✅ HOÀN TẤT HUẤN LUYỆN DỰ BÁO VÀ KIỂM ĐỊNH. QLORA CÓ LỆNH RIÊNG.")
    print("=" * 72 + "\n")
