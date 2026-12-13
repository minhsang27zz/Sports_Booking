"""Register a versioned local GGUF exported from a completed QLoRA run."""

import argparse
import hashlib
import json
import re
import subprocess
import tempfile
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--name", required=True)
    args = parser.parse_args()
    if not re.fullmatch(r"sporty-booking-agent:v[0-9][a-z0-9._-]{1,45}", args.name):
        parser.error("Use a versioned name, for example sporty-booking-agent:v1-20261126")
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    if (manifest["base_model"] != "Qwen/Qwen2.5-3B-Instruct" or manifest["global_steps"] <= 0
            or not re.fullmatch(r"[a-f0-9]{64}", manifest["adapter_sha256"])):
        raise SystemExit("Expected a completed SPORTY Qwen2.5 QLoRA export")
    name = manifest["gguf"]
    if not re.fullmatch(r"[a-zA-Z0-9_.-]+\.gguf", name):
        raise SystemExit("Invalid GGUF file name in export manifest")
    gguf = args.manifest.resolve().parent / name
    with gguf.open("rb") as source:
        if source.read(4) != b"GGUF":
            raise SystemExit("The export is not a GGUF file")
        source.seek(0)
        if hashlib.file_digest(source, "sha256").hexdigest() != manifest["gguf_sha256"]:
            raise SystemExit("GGUF checksum does not match the export manifest")
    installed = subprocess.run(["ollama", "list"], check=True, capture_output=True, text=True)
    if args.name in {row.split()[0] for row in installed.stdout.splitlines() if row.strip()}:
        raise SystemExit("This version already exists. Choose a new version")
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", prefix="Modelfile.", dir=gguf.parent, delete=False,
    ) as temporary:
        config = Path(temporary.name)
        temporary.write(f"FROM ./{gguf.name}\nPARAMETER num_ctx 2048\n")
    try:
        subprocess.run(["ollama", "create", args.name, "-f", str(config)], check=True, cwd=gguf.parent)
    finally:
        config.unlink(missing_ok=True)
    template = subprocess.run(["ollama", "show", args.name, "--template"], check=True, capture_output=True, text=True)
    if not all(marker in template.stdout for marker in ("<|im_start|>", "<|im_end|>", ".Messages")):
        raise SystemExit("Candidate registered, but Ollama reported an unexpected chat template. Keep it out of service")
    print(f"Registered candidate {args.name}. Run the release benchmark before enabling it")


if __name__ == "__main__":
    main()
