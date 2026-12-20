"""Colab T4 (16GB VRAM) 4-bit QLoRA trainer & Q4_K_M GGUF exporter for `sporty-editorial-writer`.

Matches `training_qlora/run_customer_qlora.py` conventions while targeting:
- Default base model: `Qwen/Qwen3-4B` (also configurable to `Qwen/Qwen2.5-3B-Instruct`)
- Unsloth (when installed on Colab) OR PEFT + TRL SFTTrainer 4-bit NF4 LoRA fallback
- GGUF Q4_K_M export (~2.5 GB) paired with `training_qlora/Modelfile.sporty-editorial-qlora`
  (`num_ctx 2560`, `temperature 0.32`, neutral Vietnamese sports editor SYSTEM prompt)
- 100% offline `--dry-run` config + dataset validation with zero HF downloads.
"""

from __future__ import annotations

import argparse
import importlib.metadata
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

if str(Path(__file__).resolve().parents[1]) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training_qlora.editorial_dataset_builder import (  # noqa: E402
    DEFAULT_OUT_DIR,
    DEFAULT_SEED,
    HERE,
    MODELFILE_EDITORIAL_QLORA_PATH,
    SPLITS,
    build_and_validate,
    sha256_file,
    validate_dataset,
)

DEFAULT_BASE_MODEL = "Qwen/Qwen3-4B"
SUPPORTED_BASE_MODELS = (
    "Qwen/Qwen3-4B",
    "Qwen/Qwen2.5-3B-Instruct",
)
DEFAULT_OUTPUT_DIR = HERE / "output_editorial_qlora"
DEFAULT_EXPORT_DIR = HERE / "export_editorial"
DEFAULT_GGUF_NAME = "sporty-editorial-q4_k_m.gguf"

TARGET_MODULES: List[str] = [
    "q_proj",
    "k_proj",
    "v_proj",
    "o_proj",
    "gate_proj",
    "up_proj",
    "down_proj",
]
REQUIRED_TRAIN_PACKAGES = (
    "torch",
    "transformers",
    "peft",
    "trl",
    "accelerate",
    "bitsandbytes",
    "safetensors",
    "psutil",
)
OPTIONAL_FAST_PACKAGES = ("unsloth",)
GIB = 1024 ** 3


def save_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, indent=2, ensure_ascii=False, default=str) + "\n",
        encoding="utf-8",
    )


def build_training_config(args: argparse.Namespace) -> Dict[str, Any]:
    """Build deterministic QLoRA + Modelfile training configuration."""
    return {
        "base_model": args.base_model,
        "target_runtime": "Google Colab T4 16GB VRAM -> Q4_K_M GGUF for RTX 3050 4GB VRAM",
        "backend_preference": "unsloth_if_available_else_peft_trl",
        "seed": int(args.seed),
        "epochs": int(args.epochs),
        "learning_rate": float(args.lr),
        "max_seq_length": int(args.max_seq_length),
        "per_device_train_batch_size": int(args.batch_size),
        "gradient_accumulation_steps": int(args.grad_accum),
        "quantization": "4-bit NF4 double quant",
        "lora_r": int(args.lora_r),
        "lora_alpha": int(args.lora_alpha),
        "lora_dropout": 0.05,
        "target_modules": TARGET_MODULES,
        "optim": "paged_adamw_8bit",
        "lr_scheduler_type": "cosine",
        "warmup_ratio": 0.05,
        "gguf_quantization": "Q4_K_M",
        "gguf_filename": DEFAULT_GGUF_NAME,
        "modelfile": str(MODELFILE_EDITORIAL_QLORA_PATH.name),
        "ollama_params": {
            "num_ctx": 2560,
            "temperature": 0.32,
            "top_p": 0.85,
            "top_k": 30,
            "repeat_penalty": 1.18,
            "num_predict": 1450,
        },
    }


def validate_modelfile(path: Path = MODELFILE_EDITORIAL_QLORA_PATH) -> Dict[str, Any]:
    """Verify Modelfile.sporty-editorial-qlora contains required offline neutral settings."""
    if not path.is_file():
        raise FileNotFoundError(f"Missing editorial QLoRA Modelfile: {path}")
    text = path.read_text(encoding="utf-8")
    if "num_ctx 2560" not in text:
        raise ValueError(f"{path.name} must set PARAMETER num_ctx 2560")
    if "temperature 0.32" not in text:
        raise ValueError(f"{path.name} must set PARAMETER temperature 0.32")
    for banned in ("Dink", "Kitchen", "phân tích nhân - quả chiến thuật"):
        if re.search(rf"\b{re.escape(banned)}\b", text, re.IGNORECASE):
            raise ValueError(f"{path.name} must stay intent-neutral (found {banned!r})")
    return {
        "path": path.name,
        "num_ctx": 2560,
        "temperature": 0.32,
        "neutral_system_prompt": True,
    }


def preflight(output_dir: Path, *, min_vram_gib: float = 12.0) -> Dict[str, Any]:
    """Check CUDA GPU, free disk, RAM, and QLoRA packages before loading weights."""
    versions: Dict[str, Optional[str]] = {}
    for pkg in REQUIRED_TRAIN_PACKAGES + OPTIONAL_FAST_PACKAGES:
        try:
            versions[pkg] = importlib.metadata.version(pkg)
        except importlib.metadata.PackageNotFoundError:
            versions[pkg] = None

    anchor = next(parent for parent in (output_dir, *output_dir.parents) if parent.exists())
    free_disk = shutil.disk_usage(anchor).free
    resources: Dict[str, Any] = {
        "packages": versions,
        "disk_free_gib": round(free_disk / GIB, 2),
        "ram_gib": None,
        "ram_free_gib": None,
        "gpu": None,
        "torch_cuda": None,
        "blockers": [],
    }
    blockers: List[str] = resources["blockers"]

    if versions.get("psutil"):
        import psutil

        mem = psutil.virtual_memory()
        resources["ram_gib"] = round(mem.total / GIB, 2)
        resources["ram_free_gib"] = round(mem.available / GIB, 2)
        if mem.available < 6 * GIB:
            blockers.append("At least 6 GiB of free RAM is required before model load")

    missing = [pkg for pkg in REQUIRED_TRAIN_PACKAGES if versions.get(pkg) is None]
    if missing:
        blockers.append(f"Missing dependencies: {', '.join(missing)}")

    if versions.get("torch"):
        import torch

        resources["torch_cuda"] = torch.version.cuda
        if torch.cuda.is_available():
            gpu_free, gpu_total = torch.cuda.mem_get_info(0)
            resources["gpu"] = {
                "name": torch.cuda.get_device_name(0),
                "total_gib": round(gpu_total / GIB, 2),
                "free_gib": round(gpu_free / GIB, 2),
                "compute_capability": torch.cuda.get_device_capability(0),
            }
            if gpu_total < min_vram_gib * GIB:
                blockers.append(f"Expected Colab T4 >= {min_vram_gib} GiB VRAM for 4B QLoRA training")
        else:
            blockers.append("CUDA GPU is required for QLoRA training")

    if free_disk < 18 * GIB:
        blockers.append("At least 18 GiB of free disk is recommended for HF weights and Q4_K_M export")
    return resources


def load_or_build_dataset(
    dataset_dir: Optional[Path],
    *,
    dry_run: bool,
    min_samples: int,
    seed: int,
) -> tuple[Dict[str, List[Dict[str, Any]]], Dict[str, Any]]:
    """Load prebuilt JSONL dataset when present, otherwise build & validate in memory/output."""
    if dataset_dir is not None and (dataset_dir / "train.jsonl").is_file() and (dataset_dir / "validation.jsonl").is_file():
        data: Dict[str, List[Dict[str, Any]]] = {}
        for split in SPLITS:
            src = dataset_dir / f"{split}.jsonl"
            data[split] = [
                json.loads(line)
                for line in src.read_text(encoding="utf-8").splitlines()
                if line.strip()
            ]
        summary = validate_dataset(data, min_samples=min_samples)
        return data, summary
    return build_and_validate(out_dir=dataset_dir, dry_run=dry_run, min_samples=min_samples, seed=seed)


def _format_chat_dataset(tokenizer: Any, rows: List[Dict[str, Any]]) -> Any:
    """Apply tokenizer chat template (disabling Qwen3 thinking blocks for clean SFT targets)."""
    from datasets import Dataset

    formatted: List[Dict[str, str]] = []
    for row in rows:
        msgs = row["messages"]
        try:
            text = tokenizer.apply_chat_template(
                msgs,
                tokenize=False,
                add_generation_prompt=False,
                enable_thinking=False,
            )
        except TypeError:
            text = tokenizer.apply_chat_template(
                msgs,
                tokenize=False,
                add_generation_prompt=False,
            )
        formatted.append({"text": text})
    return Dataset.from_list(formatted)


def train_qlora(args: argparse.Namespace, config: Dict[str, Any]) -> Dict[str, Any]:
    """Run 4-bit NF4 QLoRA fine-tuning on Colab T4 using Unsloth (preferred) or PEFT + TRL."""
    import torch
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, TrainingArguments, set_seed
    from trl import SFTTrainer

    set_seed(int(args.seed))
    data, data_summary = load_or_build_dataset(
        args.dataset,
        dry_run=False,
        min_samples=int(args.min_samples),
        seed=int(args.seed),
    )

    out_dir = args.output_dir.resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    save_json(out_dir / "run_config.json", {**config, "dataset_summary": data_summary})

    use_unsloth = not args.disable_unsloth
    if use_unsloth:
        try:
            from unsloth import FastLanguageModel  # type: ignore

            model, tokenizer = FastLanguageModel.from_pretrained(
                model_name=args.base_model,
                max_seq_length=int(args.max_seq_length),
                dtype=None,
                load_in_4bit=True,
                local_files_only=bool(args.local_only),
            )
            model = FastLanguageModel.get_peft_model(
                model,
                r=int(args.lora_r),
                target_modules=TARGET_MODULES,
                lora_alpha=int(args.lora_alpha),
                lora_dropout=0.05,
                bias="none",
                use_gradient_checkpointing="unsloth",
                random_state=int(args.seed),
            )
        except ImportError:
            use_unsloth = False

    if not use_unsloth:
        bf16 = torch.cuda.is_bf16_supported()
        dtype = torch.bfloat16 if bf16 else torch.float16
        bnb_cfg = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=dtype,
        )
        tokenizer = AutoTokenizer.from_pretrained(
            args.base_model,
            local_files_only=bool(args.local_only),
        )
        if tokenizer.pad_token is None:
            tokenizer.pad_token = tokenizer.eos_token
        tokenizer.padding_side = "right"

        base_model = AutoModelForCausalLM.from_pretrained(
            args.base_model,
            torch_dtype=dtype,
            quantization_config=bnb_cfg,
            device_map="auto",
            local_files_only=bool(args.local_only),
        )
        base_model.config.use_cache = False
        base_model = prepare_model_for_kbit_training(base_model)
        lora_cfg = LoraConfig(
            r=int(args.lora_r),
            lora_alpha=int(args.lora_alpha),
            target_modules=TARGET_MODULES,
            lora_dropout=0.05,
            bias="none",
            task_type="CAUSAL_LM",
        )
        model = get_peft_model(base_model, lora_cfg)

    train_ds = _format_chat_dataset(tokenizer, data["train"])
    val_ds = _format_chat_dataset(tokenizer, data["validation"])

    bf16_flag = torch.cuda.is_bf16_supported()
    train_args = TrainingArguments(
        output_dir=str(out_dir),
        per_device_train_batch_size=int(args.batch_size),
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=int(args.grad_accum),
        learning_rate=float(args.lr),
        lr_scheduler_type="cosine",
        warmup_ratio=0.05,
        num_train_epochs=float(args.epochs),
        logging_steps=1,
        save_strategy="epoch",
        eval_strategy="epoch",
        save_total_limit=2,
        load_best_model_at_end=True,
        metric_for_best_model="eval_loss",
        fp16=not bf16_flag,
        bf16=bf16_flag,
        optim="paged_adamw_8bit",
        seed=int(args.seed),
        report_to="none",
    )

    trainer = SFTTrainer(
        model=model,
        tokenizer=tokenizer,
        train_dataset=train_ds,
        eval_dataset=val_ds,
        dataset_text_field="text",
        max_seq_length=int(args.max_seq_length),
        args=train_args,
    )
    started = time.perf_counter()
    trained = trainer.train(resume_from_checkpoint=args.resume)
    eval_metrics = trainer.evaluate()

    adapter_dir = out_dir / "selected_adapter"
    model.save_pretrained(str(adapter_dir))
    tokenizer.save_pretrained(str(adapter_dir))

    result = {
        "backend": "unsloth" if use_unsloth else "peft_trl",
        "global_steps": int(trained.global_step),
        "train_metrics": trained.metrics,
        "eval_metrics": eval_metrics,
        "selected_adapter": str(adapter_dir),
        "duration_seconds": round(time.perf_counter() - started, 2),
    }
    save_json(out_dir / "run_result.json", result)

    if args.export_gguf:
        export_info = export_q4km_gguf(
            base_model=args.base_model,
            adapter_dir=adapter_dir,
            export_dir=args.export_dir,
            llama_cpp_dir=args.llama_cpp,
            quantize_bin=args.quantize_bin,
            local_only=bool(args.local_only),
        )
        result["gguf_export"] = export_info
        save_json(out_dir / "run_result.json", result)

    return result


def export_q4km_gguf(
    *,
    base_model: str,
    adapter_dir: Path,
    export_dir: Path,
    llama_cpp_dir: Optional[Path] = None,
    quantize_bin: Optional[Path] = None,
    local_only: bool = False,
) -> Dict[str, Any]:
    """Merge adapter and export Q4_K_M GGUF (~2.5 GB) compatible with Modelfile.sporty-editorial-qlora."""
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    export_dir = export_dir.resolve()
    export_dir.mkdir(parents=True, exist_ok=True)
    merged_dir = export_dir / "merged"

    base = AutoModelForCausalLM.from_pretrained(
        base_model,
        torch_dtype=torch.bfloat16,
        low_cpu_mem_usage=True,
        local_files_only=local_only,
    )
    merged = PeftModel.from_pretrained(base, adapter_dir).merge_and_unload(safe_merge=True)
    merged.save_pretrained(merged_dir, safe_serialization=True)
    tokenizer = AutoTokenizer.from_pretrained(adapter_dir, local_files_only=True)
    tokenizer.save_pretrained(merged_dir)
    del base, merged

    gguf_path = export_dir / DEFAULT_GGUF_NAME
    if llama_cpp_dir and quantize_bin:
        converter = llama_cpp_dir.resolve() / "convert_hf_to_gguf.py"
        if not converter.is_file() or not quantize_bin.resolve().is_file():
            raise FileNotFoundError("llama.cpp convert_hf_to_gguf.py or llama-quantize binary not found")
        f16_path = export_dir / "sporty-editorial-f16.gguf"
        subprocess.run([sys.executable, str(converter), str(merged_dir), "--outfile", str(f16_path), "--outtype", "f16"], check=True)
        subprocess.run([str(quantize_bin.resolve()), str(f16_path), str(gguf_path), "Q4_K_M"], check=True)
        manifest = {
            "base_model": base_model,
            "gguf": gguf_path.name,
            "gguf_sha256": sha256_file(gguf_path),
            "quantization": "Q4_K_M",
            "modelfile": MODELFILE_EDITORIAL_QLORA_PATH.name,
        }
        save_json(export_dir / "export_manifest.json", manifest)
        return manifest

    return {
        "base_model": base_model,
        "merged_dir": str(merged_dir),
        "expected_gguf": str(gguf_path),
        "quantization": "Q4_K_M",
    }


def parse_args(argv: Optional[List[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-model", default=DEFAULT_BASE_MODEL, help=f"Base HF checkpoint (default: {DEFAULT_BASE_MODEL}; supported: {', '.join(SUPPORTED_BASE_MODELS)})")
    parser.add_argument("--dataset", type=Path, default=DEFAULT_OUT_DIR, help="Prebuilt JSONL dataset dir (optional in --dry-run)")
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR, help="Checkpoint & LoRA adapter output dir")
    parser.add_argument("--export-dir", type=Path, default=DEFAULT_EXPORT_DIR, help="Merged + Q4_K_M GGUF output dir")
    parser.add_argument("--llama-cpp", type=Path, default=None, help="Path to llama.cpp checkout for GGUF conversion")
    parser.add_argument("--quantize-bin", type=Path, default=None, help="Path to llama-quantize binary for Q4_K_M")
    parser.add_argument("--dry-run", "--validate-only", dest="dry_run", action="store_true", help="Offline config + dataset + Modelfile validation with zero downloads")
    parser.add_argument("--preflight", action="store_true", help="Run GPU/RAM/disk preflight check and exit")
    parser.add_argument("--export-gguf", action="store_true", help="Merge LoRA and convert to Q4_K_M GGUF after training")
    parser.add_argument("--disable-unsloth", action="store_true", help="Force pure PEFT + TRL trainer path")
    parser.add_argument("--local-only", action="store_true", help="Do not query HuggingFace Hub")
    parser.add_argument("--resume", default=None, help="Resume checkpoint path")
    parser.add_argument("--epochs", type=int, default=3)
    parser.add_argument("--lr", type=float, default=2e-4)
    parser.add_argument("--batch-size", type=int, default=2)
    parser.add_argument("--grad-accum", type=int, default=4)
    parser.add_argument("--max-seq-length", type=int, default=2048)
    parser.add_argument("--lora-r", type=int, default=16)
    parser.add_argument("--lora-alpha", type=int, default=32)
    parser.add_argument("--min-samples", type=int, default=20)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None) -> None:
    args = parse_args(argv)
    config = build_training_config(args)
    modelfile_status = validate_modelfile()

    if args.dry_run:
        _, dataset_summary = load_or_build_dataset(
            args.dataset if (args.dataset / "train.jsonl").is_file() else None,
            dry_run=True,
            min_samples=int(args.min_samples),
            seed=int(args.seed),
        )
        print(
            json.dumps(
                {
                    "status": "ok",
                    "mode": "dry_run_offline",
                    "config": config,
                    "modelfile": modelfile_status,
                    "dataset": dataset_summary,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return

    resources = preflight(args.output_dir.resolve())
    if args.preflight:
        print(json.dumps({"status": "ok" if not resources["blockers"] else "blocked", "config": config, "resources": resources}, ensure_ascii=False, indent=2))
        if resources["blockers"]:
            raise SystemExit(1)
        return

    if resources["blockers"]:
        save_json(args.output_dir.resolve() / "preflight.json", resources)
        raise SystemExit(f"Editorial QLoRA preflight blocked: {resources['blockers']}")

    result = train_qlora(args, config)
    print(json.dumps({"status": "ok", **result}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
