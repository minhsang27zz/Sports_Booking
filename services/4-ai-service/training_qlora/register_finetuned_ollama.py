"""
SPORTY AI - Register Fine-tuned Model into Ollama
File: services/4-ai-service/training_qlora/register_finetuned_ollama.py

Kịch bản tự động kiểm tra trọng số GGUF và đăng ký mô hình
sporty-booking-agent:finetuned vào Ollama cục bộ.
"""

import os
import sys
import subprocess
from pathlib import Path

CURRENT_DIR = Path(__file__).resolve().parent
MODELFILE_PATH = CURRENT_DIR / "Modelfile.sporty-qwen25"
GGUF_PATH = CURRENT_DIR / "sporty-qwen25-3b-q4_k_m.gguf"


def register_model():
    print("[*] Kiểm tra tệp cấu hình Modelfile và trọng số GGUF...")

    if not MODELFILE_PATH.exists():
        print(f"[ERROR] Không tìm thấy Modelfile tại: {MODELFILE_PATH}")
        sys.exit(1)

    # Nếu có tệp GGUF do người dùng huấn luyện và tải về, cập nhật FROM trong Modelfile
    if GGUF_PATH.exists():
        print(f"[+] Phát hiện tệp trọng số GGUF: {GGUF_PATH}")
        content = MODELFILE_PATH.read_text(encoding="utf-8")
        lines = content.splitlines()
        for i, l in enumerate(lines):
            if l.startswith("FROM "):
                lines[i] = f"FROM {GGUF_PATH.as_posix()}"
                break
        MODELFILE_PATH.write_text("\n".join(lines), encoding="utf-8")
    else:
        print("[i] Chưa tìm thấy tệp GGUF tinh chỉnh, sử dụng cấu hình base qwen2.5:3b-instruct-q4_K_M.")

    cmd = ["ollama", "create", "sporty-booking-agent:finetuned", "-f", str(MODELFILE_PATH)]
    print(f"[*] Thực thi: {' '.join(cmd)}")

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=True)
        print("[+] Đăng ký mô hình thành công!")
        print(proc.stdout)
    except subprocess.CalledProcessError as e:
        print(f"[!] Lỗi khi chạy lệnh ollama create: {e.stderr}")
        print("    Vui lòng đảm bảo Ollama Service đang khởi chạy trên máy trạm.")
    except FileNotFoundError:
        print("[!] Không tìm thấy lệnh 'ollama' trong PATH hệ thống.")


if __name__ == "__main__":
    register_model()
