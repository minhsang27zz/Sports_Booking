"""Train and evaluate a Qwen2.5-3B customer LoRA adapter on one CUDA GPU."""

import argparse
import importlib.metadata
import json
import math
import shutil
import subprocess
import time
from pathlib import Path

from pydantic import ValidationError

from app.booking_agent.customer_booking import IntentDecision
from training_qlora.customer_dataset import (
    BASE_MODEL, BASE_REVISION, DEFAULT_DATASET, HERE, MAX_LENGTH, SEED,
    encode_messages, load_dataset, load_tokenizer, sha256,
)

OUTPUT_DIR = HERE / "output_qlora"
TARGET_MODULES = ["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]
PACKAGES = ("torch", "transformers", "peft", "accelerate", "bitsandbytes", "safetensors", "psutil")
GIB = 1024 ** 3


def save_json(path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False, default=str) + "\n", encoding="utf-8")


def preflight(output):
    versions = {}
    for package in PACKAGES:
        try:
            versions[package] = importlib.metadata.version(package)
        except importlib.metadata.PackageNotFoundError:
            versions[package] = None
    import psutil

    free_disk = shutil.disk_usage(next(parent for parent in (output, *output.parents) if parent.exists())).free
    memory = psutil.virtual_memory()
    resources = {"packages": versions, "disk_free_gib": round(free_disk / GIB, 2),
                 "ram_gib": round(memory.total / GIB, 2), "ram_free_gib": round(memory.available / GIB, 2),
                 "gpu": None, "torch_cuda": None, "blockers": []}
    blockers = resources["blockers"]
    try:
        report = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name,memory.total,memory.free,driver_version", "--format=csv,noheader"],
            text=True, timeout=5,
        ).splitlines()[0]
        name, total, available, driver = (part.strip() for part in report.split(","))
        resources["nvidia_smi"] = {"gpu": name, "total": total, "free": available, "driver": driver}
    except (OSError, subprocess.SubprocessError, IndexError, ValueError):
        resources["nvidia_smi"] = None
    missing = [package for package, version in versions.items() if version is None]
    if missing:
        blockers.append(f"Missing dependencies: {', '.join(missing)}")
    if versions["torch"]:
        import torch

        resources["torch_cuda"] = torch.version.cuda
        if torch.cuda.is_available():
            gpu_free, gpu_total = torch.cuda.mem_get_info(0)
            resources["gpu"] = {"name": torch.cuda.get_device_name(0), "total_gib": round(gpu_total / GIB, 2),
                                "free_gib": round(gpu_free / GIB, 2), "compute_capability": torch.cuda.get_device_capability(0)}
            if gpu_total < 12 * GIB or gpu_free < 10 * GIB:
                blockers.append("This QLoRA profile requires at least 12 GiB total and 10 GiB free CUDA VRAM")
        else:
            blockers.append("CUDA is unavailable to the selected PyTorch interpreter")
    if free_disk < 18 * GIB:
        blockers.append("At least 18 GiB of free disk is required for the base weights and training artifacts")
    if memory.available < 5 * GIB:
        blockers.append("At least 5 GiB of available host RAM is required before model load")
    return resources


def assistant_collator(tokenizer):
    import torch

    def collate(rows):
        batch = tokenizer.pad(
            [{k: v for k, v in row.items() if k != "labels"} for row in rows],
            padding=True, pad_to_multiple_of=8, return_tensors="pt",
        )
        width = batch["input_ids"].shape[1]
        batch["labels"] = torch.tensor([row["labels"] + [-100] * (width - len(row["labels"])) for row in rows])
        return batch

    return collate


def validation_tasks(model, tokenizer, rows):
    import torch

    correct, count = 0, 0
    checks = []
    model.eval()
    for row in rows:
        task = row["metadata"]["task"]
        target = row["messages"][-1]["content"]
        if task != "decision" and target != "NO_MATCH":
            continue
        inputs = tokenizer.apply_chat_template(
            row["messages"][:-1], tokenize=True, add_generation_prompt=True, return_dict=True, return_tensors="pt",
        ).to(model.device)
        with torch.inference_mode():
            tokens = model.generate(
                **inputs, do_sample=False, max_new_tokens=160,
                pad_token_id=tokenizer.pad_token_id, eos_token_id=tokenizer.eos_token_id,
                temperature=None, top_p=None, top_k=None, use_cache=True,
            )
        output = tokenizer.decode(tokens[0, inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()
        passed = output == "NO_MATCH"
        prediction = None
        if task == "decision":
            try:
                prediction = IntentDecision.model_validate_json(output)
                passed = prediction == IntentDecision.model_validate_json(target)
                prediction = prediction.model_dump(exclude_none=True, mode="json")
            except ValidationError:
                passed = False
        correct += int(passed)
        count += 1
        checks.append({"id": row["metadata"]["id"], "task": task, "passed": passed, "prediction": prediction})
    return {"correct": correct, "count": count, "checks": checks}


def train(args, resources):
    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from safetensors import safe_open
    from transformers import AutoModelForCausalLM, BitsAndBytesConfig, Trainer, TrainingArguments, set_seed
    from transformers.trainer_utils import get_last_checkpoint

    if args.epochs <= 0 or args.lr <= 0:
        raise ValueError("Epochs and learning rate must be positive")
    data = load_dataset(args.dataset)
    tokenizer = load_tokenizer(local_only=args.local_only)
    encoded = {split: [encode_messages(tokenizer, row["messages"]) for row in rows] for split, rows in data.items()}
    config = {
        "base_model": BASE_MODEL, "base_revision": BASE_REVISION,
        "dataset_manifest_sha256": sha256(args.dataset / "manifest.json"), "seed": SEED, "epochs": args.epochs,
        "lr": args.lr, "max_sequence_length": MAX_LENGTH, "batch": 1, "gradient_accumulation": 8,
        "quantization": "4-bit NF4 double quant", "lora_rank": 16, "lora_alpha": 32, "target_modules": TARGET_MODULES,
        "gradient_checkpointing": True, "packages": resources["packages"],
    }
    manifest_file = args.output_dir / "run_config.json"
    result_file = args.output_dir / "run_result.json"
    if result_file.exists():
        raise ValueError("This run has completed. Choose a fresh --output-dir for a new run")
    checkpoint = get_last_checkpoint(str(args.output_dir))
    if args.resume:
        if not checkpoint or json.loads(manifest_file.read_text(encoding="utf-8")) != config:
            raise ValueError("Resume requires a checkpoint and the same dataset, versions and training settings")
    elif checkpoint or manifest_file.exists():
        raise ValueError("Training output already exists. Use --resume with the original settings")
    else:
        save_json(manifest_file, config)

    set_seed(SEED)
    torch.cuda.reset_peak_memory_stats(0)
    bf16 = torch.cuda.is_bf16_supported(including_emulation=False)
    dtype = torch.bfloat16 if bf16 else torch.float16
    quantization = BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=dtype,
    )
    base = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL, revision=BASE_REVISION, local_files_only=args.local_only, device_map={"": 0},
        torch_dtype=dtype, quantization_config=quantization,
    )
    base.config.use_cache = False
    base = prepare_model_for_kbit_training(base, gradient_checkpointing_kwargs={"use_reentrant": False})
    lora = LoraConfig(r=16, lora_alpha=32, target_modules=TARGET_MODULES,
                      lora_dropout=0.05, bias="none", task_type="CAUSAL_LM")
    model = get_peft_model(base, lora)
    model.print_trainable_parameters()
    settings = TrainingArguments(
        output_dir=str(args.output_dir), per_device_train_batch_size=1, per_device_eval_batch_size=1,
        gradient_accumulation_steps=8, gradient_checkpointing=True, gradient_checkpointing_kwargs={"use_reentrant": False},
        learning_rate=args.lr, lr_scheduler_type="cosine", num_train_epochs=args.epochs,
        logging_steps=1, save_strategy="epoch", eval_strategy="epoch", prediction_loss_only=True,
        save_total_limit=3, fp16=not bf16, bf16=bf16, optim="paged_adamw_8bit", seed=SEED, data_seed=SEED,
        label_names=["labels"], remove_unused_columns=False, report_to="none",
    )
    trainer = Trainer(
        model=model, args=settings, train_dataset=encoded["train"], eval_dataset=encoded["validation"],
        processing_class=tokenizer, data_collator=assistant_collator(tokenizer),
    )
    started = time.perf_counter()
    trained = trainer.train(resume_from_checkpoint=checkpoint if args.resume else None)
    if trained.global_step <= 0:
        raise RuntimeError("No optimizer step completed")
    save_json(args.output_dir / "training_history.json", trainer.state.log_history)
    comparisons = []
    for candidate in sorted(args.output_dir.glob("checkpoint-*")):
        if not (candidate / "adapter_model.safetensors").is_file():
            continue
        model.load_adapter(str(candidate), adapter_name="validation_candidate")
        model.set_adapter("validation_candidate")
        val_loss = trainer.evaluate()["eval_loss"]
        task_score = validation_tasks(model, tokenizer, data["validation"])
        if math.isfinite(val_loss):
            comparisons.append((candidate, val_loss, task_score))
        model.set_adapter("default")
        model.delete_adapter("validation_candidate")
    if not comparisons:
        raise RuntimeError("No checkpoint passed validation with a finite loss")
    best, val_loss, task_score = max(comparisons, key=lambda item: (item[2]["correct"], -item[1]))
    selected = args.output_dir / "selected_adapter"
    selected.mkdir(exist_ok=True)
    for name in ("adapter_config.json", "adapter_model.safetensors"):
        shutil.copy2(best / name, selected / name)
    tokenizer.save_pretrained(selected)
    weights = selected / "adapter_model.safetensors"
    with safe_open(weights, framework="pt", device="cpu") as tensors:
        learned = False
        for key in tensors.keys():
            tensor = tensors.get_tensor(key)
            if not bool(torch.isfinite(tensor).all()):
                raise RuntimeError("Selected adapter contains non-finite weights")
            learned |= "lora_B" in key and bool(torch.count_nonzero(tensor))
    if not learned:
        raise RuntimeError("Selected adapter contains no learned LoRA B weights")
    result = {
        "global_steps": trained.global_step, "training": trained.metrics, "selected_checkpoint": best.name,
        "selected_adapter_sha256": sha256(weights), "selected_eval_loss": val_loss, "selected_validation": task_score,
        "candidates": [{"checkpoint": path.name, "eval_loss": loss, "validation": score}
                       for path, loss, score in comparisons],
        "duration_seconds": round(time.perf_counter() - started, 2), "gpu_peak_gib": round(torch.cuda.max_memory_allocated(0) / GIB, 2),
    }
    save_json(result_file, result)
    print(json.dumps(result, ensure_ascii=False, default=str))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--output-dir", type=Path, default=OUTPUT_DIR)
    parser.add_argument("--validate-only", "--dry-run", action="store_true")
    parser.add_argument("--preflight", action="store_true")
    parser.add_argument("--tokenizer", help="Qwen tokenizer path for validation only")
    parser.add_argument("--local-only", action="store_true")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--lr", type=float, default=2e-4)
    args = parser.parse_args()
    if args.validate_only:
        data = load_dataset(args.dataset)
        tokenizer = load_tokenizer(args.tokenizer or BASE_MODEL, local_only=args.local_only)
        for split, rows in data.items():
            lengths = [len(encode_messages(tokenizer, row["messages"])["input_ids"]) for row in rows]
            print(f"{split}: {len(rows)} valid examples, maximum {max(lengths)} tokens")
        return
    if args.tokenizer:
        parser.error("--tokenizer is only supported with --validate-only")
    args.output_dir = args.output_dir.resolve()
    resources = preflight(args.output_dir)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    save_json(args.output_dir / "preflight.json", resources)
    print(json.dumps(resources, ensure_ascii=False), flush=True)
    if resources["blockers"]:
        raise SystemExit("QLoRA preflight blocked before loading model weights")
    if not args.preflight:
        train(args, resources)


if __name__ == "__main__":
    main()
