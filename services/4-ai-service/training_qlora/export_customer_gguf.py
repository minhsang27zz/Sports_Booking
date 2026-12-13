"""Merge a selected QLoRA adapter and export Qwen2.5 GGUF Q4_K_M via llama.cpp."""

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

from training_qlora.customer_dataset import BASE_MODEL, BASE_REVISION, sha256


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--llama-cpp", required=True, type=Path)
    parser.add_argument("--quantize-bin", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--local-only", action="store_true")
    args = parser.parse_args()
    run = args.run.resolve()
    output = args.output.resolve()
    config_path, result_path = run / "run_config.json", run / "run_result.json"
    config = json.loads(config_path.read_text(encoding="utf-8"))
    result = json.loads(result_path.read_text(encoding="utf-8"))
    adapter = run / "selected_adapter"
    weights = adapter / "adapter_model.safetensors"
    if result["global_steps"] <= 0 or sha256(weights) != result["selected_adapter_sha256"]:
        raise SystemExit("Selected adapter does not match a completed training run")
    if config["base_model"] != BASE_MODEL or config["base_revision"] != BASE_REVISION:
        raise SystemExit("The adapter was trained on an unexpected base checkpoint")
    converter = args.llama_cpp.resolve() / "convert_hf_to_gguf.py"
    quantize = args.quantize_bin.resolve()
    if not converter.is_file() or not quantize.is_file():
        raise SystemExit("llama.cpp converter or quantizer is missing")
    output.mkdir(parents=True, exist_ok=True)
    if any(output.iterdir()):
        raise SystemExit("Use an empty export directory")
    if shutil.disk_usage(output).free < 16 * 1024 ** 3:
        raise SystemExit("Provide at least 16 GiB for merged weights and GGUF output")

    import psutil
    import torch
    from peft import PeftModel
    from transformers import AutoModelForCausalLM, AutoTokenizer

    if psutil.virtual_memory().available < 10 * 1024 ** 3:
        raise SystemExit("Provide at least 10 GiB of free RAM to merge the unquantized checkpoint")
    model = AutoModelForCausalLM.from_pretrained(
        BASE_MODEL, revision=BASE_REVISION, torch_dtype=torch.bfloat16,
        low_cpu_mem_usage=True, local_files_only=args.local_only,
    )
    merged = PeftModel.from_pretrained(model, adapter).merge_and_unload(safe_merge=True)
    merged_dir = output / "merged"
    merged.save_pretrained(merged_dir, safe_serialization=True)
    tokenizer = AutoTokenizer.from_pretrained(adapter, local_files_only=True)
    tokenizer.save_pretrained(merged_dir)
    del model, merged
    f16_file = output / "sporty-qwen25-3b-f16.gguf"
    gguf = output / "sporty-qwen25-3b-q4_k_m.gguf"
    llama_commit = subprocess.check_output(["git", "-C", str(args.llama_cpp), "rev-parse", "HEAD"], text=True).strip()
    subprocess.run([sys.executable, str(converter), str(merged_dir), "--outfile", str(f16_file), "--outtype", "f16"], check=True)
    subprocess.run([str(quantize), str(f16_file), str(gguf), "Q4_K_M"], check=True)
    with gguf.open("rb") as stream:
        if stream.read(4) != b"GGUF":
            raise RuntimeError("Quantizer did not produce a GGUF model")
    manifest = {
        "base_model": BASE_MODEL, "base_revision": BASE_REVISION, "global_steps": result["global_steps"],
        "selected_checkpoint": result["selected_checkpoint"], "adapter_sha256": sha256(weights),
        "training_result_sha256": sha256(result_path), "llama_cpp_commit": llama_commit,
        "gguf": gguf.name, "gguf_sha256": sha256(gguf), "quantization": "Q4_K_M",
    }
    (output / "export_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(f"Exported {gguf}")


if __name__ == "__main__":
    main()
