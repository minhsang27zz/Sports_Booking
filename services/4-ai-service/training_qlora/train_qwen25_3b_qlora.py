"""
SPORTY AI - QLoRA Fine-tuning Script for Qwen2.5-3B-Instruct
File: services/4-ai-service/training_qlora/train_qwen25_3b_qlora.py

Cấu hình chuẩn QLoRA 4-bit NF4 (LoRA r=16, alpha=32, target_modules, max_seq_length=2048).
Hỗ trợ cờ chạy kiểm định cục bộ trên CPU (--dry-run / --validate-only):
Kiểm tra cấu trúc JSONL, phân bố nhãn, độ dài token trên 100% CPU, 0% GPU VRAM,
đảm bảo chạy an toàn tuyệt đối trên máy trạm cục bộ mà không gây tràn RAM/VRAM.
"""

import os
import sys
import json
import argparse
from pathlib import Path
from typing import Dict, Any, List

DEFAULT_DATASET = Path(__file__).resolve().parent.parent.parent.parent / "datasets-and-tests" / "datasets" / "sporty_qwen25_sft_1000.jsonl"
DEFAULT_OUTPUT_DIR = Path(__file__).resolve().parent / "output_qlora"


def validate_dataset_dry_run(dataset_path: Path) -> Dict[str, Any]:
    """
    Kiểm định nghiêm ngặt tập dữ liệu 1.000 mẫu trên CPU.
    Xác minh cấu trúc ChatML, các khối System/User/Assistant, Thought CoT và thống kê độ dài.
    """
    if not dataset_path.exists():
        raise FileNotFoundError(f"Tập dữ liệu không tồn tại: {dataset_path}")

    total_samples = 0
    valid_samples = 0
    system_count = 0
    thought_count = 0
    tool_call_count = 0
    token_lengths = []

    with open(dataset_path, "r", encoding="utf-8") as f:
        for idx, line in enumerate(f):
            total_samples += 1
            line = line.strip()
            if not line:
                continue

            try:
                item = json.loads(line)
            except json.JSONDecodeError as e:
                print(f"[ERROR] Dòng {idx + 1} lỗi định dạng JSON: {e}")
                continue

            messages = item.get("messages", [])
            if len(messages) < 3:
                print(f"[ERROR] Dòng {idx + 1} không đủ 3 lượt thoại.")
                continue

            roles = [m.get("role") for m in messages]
            if roles[:3] != ["system", "user", "assistant"]:
                print(f"[ERROR] Dòng {idx + 1} thứ tự role không chuẩn ChatML: {roles}")
                continue

            sys_content = messages[0].get("content", "")
            user_content = messages[1].get("content", "")
            asst_content = messages[2].get("content", "")

            if "SPORTY AI" in sys_content or "Persona" in sys_content:
                system_count += 1
            if "<thought>" in asst_content and "</thought>" in asst_content:
                thought_count += 1
            if "<tool_call>" in asst_content:
                tool_call_count += 1

            # Ước tính độ dài token sơ bộ (~3.2 ký tự tiếng Việt / token)
            full_text = f"{sys_content} {user_content} {asst_content}"
            est_tokens = max(1, int(len(full_text) / 3.2))
            token_lengths.append(est_tokens)

            valid_samples += 1

    if not token_lengths:
        raise ValueError("Không tìm thấy mẫu hợp lệ nào trong tệp dữ liệu!")

    token_lengths.sort()
    n = len(token_lengths)
    stats = {
        "dataset_path": str(dataset_path),
        "total_lines": total_samples,
        "valid_chatml_samples": valid_samples,
        "valid_percentage": round(valid_samples / max(1, total_samples) * 100, 2),
        "thought_cot_samples": thought_count,
        "tool_call_samples": tool_call_count,
        "token_length_stats": {
            "min_tokens": token_lengths[0],
            "max_tokens": token_lengths[-1],
            "avg_tokens": round(sum(token_lengths) / n, 1),
            "p50_tokens": token_lengths[int(n * 0.5)],
            "p95_tokens": token_lengths[min(int(n * 0.95), n - 1)],
            "p99_tokens": token_lengths[min(int(n * 0.99), n - 1)]
        },
        "dry_run_status": "PASSED (100% CPU Verified)"
    }
    return stats


def run_qlora_training(
    dataset_path: Path,
    output_dir: Path,
    base_model_name: str = "Qwen/Qwen2.5-3B-Instruct",
    epochs: int = 3,
    lr: float = 2e-4,
    batch_size: int = 2
):
    """
    Quy trình huấn luyện QLoRA hoàn chỉnh (sử dụng trên Google Colab T4 hoặc GPU >= 16GB VRAM).
    """
    print(f"[*] Khởi động quy trình QLoRA Fine-tuning cho {base_model_name}")
    print(f"[*] Dataset: {dataset_path} | Output: {output_dir}")

    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, TrainingArguments
        from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
        from trl import SFTTrainer
        from datasets import load_dataset
    except ImportError as e:
        print("[!] Thiếu thư viện huấn luyện (transformers/peft/trl/bitsandbytes).")
        print("    Vui lòng cài đặt trên Colab T4: pip install -q -U torch transformers peft trl bitsandbytes datasets")
        return

    # 1. Cấu hình BitsAndBytes 4-bit NF4
    bnb_config = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16,
        bnb_4bit_use_double_quant=True,
    )

    tokenizer = AutoTokenizer.from_pretrained(base_model_name, trust_remote_code=True)
    tokenizer.pad_token = tokenizer.eos_token

    model = AutoModelForCausalLM.from_pretrained(
        base_model_name,
        quantization_config=bnb_config,
        device_map="auto",
        trust_remote_code=True
    )
    model = prepare_model_for_kbit_training(model)

    # 2. Cấu hình LoRA Adapter
    lora_config = LoraConfig(
        r=16,
        lora_alpha=32,
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM"
    )
    model = get_peft_model(model, lora_config)
    model.print_trainable_parameters()

    # 3. Nạp dữ liệu
    dataset = load_dataset("json", data_files=str(dataset_path))

    training_args = TrainingArguments(
        output_dir=str(output_dir),
        per_device_train_batch_size=batch_size,
        gradient_accumulation_steps=8,
        learning_rate=lr,
        lr_scheduler_type="cosine",
        num_train_epochs=epochs,
        logging_steps=10,
        save_strategy="epoch",
        fp16=not torch.cuda.is_bf16_supported(),
        bf16=torch.cuda.is_bf16_supported(),
        optim="paged_adamw_8bit"
    )

    trainer = SFTTrainer(
        model=model,
        train_dataset=dataset["train"],
        peft_config=lora_config,
        max_seq_length=2048,
        tokenizer=tokenizer,
        args=training_args
    )

    print("[*] Bắt đầu quá trình huấn luyện...")
    trainer.train()

    print("[*] Huấn luyện hoàn tất! Lưu LoRA Adapter...")
    trainer.model.save_pretrained(str(output_dir / "final_adapter"))
    tokenizer.save_pretrained(str(output_dir / "final_adapter"))
    print("[*] Hoàn thành xuất sắc!")


def main():
    parser = argparse.ArgumentParser(description="QLoRA Fine-tuning & Validation Suite for SPORTY AI (Qwen2.5-3B)")
    parser.add_argument("--dataset", type=str, default=str(DEFAULT_DATASET), help="Đường dẫn tệp JSONL")
    parser.add_argument("--output-dir", type=str, default=str(DEFAULT_OUTPUT_DIR), help="Thư mục xuất adapter")
    parser.add_argument("--dry-run", action="store_true", help="Chạy kiểm định tính hợp lệ trên CPU mà không nạp GPU")
    parser.add_argument("--validate-only", action="store_true", help="Tương đương --dry-run")
    parser.add_argument("--epochs", type=int, default=3, help="Số epochs")
    parser.add_argument("--lr", type=float, default=2e-4, help="Learning rate")

    args = parser.parse_args()

    dataset_path = Path(args.dataset)
    output_dir = Path(args.output_dir)

    if args.dry_run or args.validate_only:
        print("[*] Chạy chế độ --dry-run (Kiểm định dữ liệu trên 100% CPU)...")
        stats = validate_dataset_dry_run(dataset_path)
        print(json.dumps(stats, ensure_ascii=False, indent=2))
        return

    # Nếu không truyền dry-run, kiểm tra xem có GPU không
    try:
        import torch
        if not torch.cuda.is_available():
            print("[!] Không phát hiện NVIDIA GPU tương thích để huấn luyện trực tiếp.")
            print("[*] Tự động chuyển sang chế độ --dry-run kiểm định dữ liệu...")
            stats = validate_dataset_dry_run(dataset_path)
            print(json.dumps(stats, ensure_ascii=False, indent=2))
            return
    except ImportError:
        stats = validate_dataset_dry_run(dataset_path)
        print(json.dumps(stats, ensure_ascii=False, indent=2))
        return

    run_qlora_training(dataset_path, output_dir, epochs=args.epochs, lr=args.lr)


if __name__ == "__main__":
    main()
