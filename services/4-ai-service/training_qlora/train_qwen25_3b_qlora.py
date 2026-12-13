"""Compatibility entry point for the supported customer QLoRA pipeline."""

if __package__ in (None, ""):
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from training_qlora.run_customer_qlora import main


if __name__ == "__main__":
    main()
