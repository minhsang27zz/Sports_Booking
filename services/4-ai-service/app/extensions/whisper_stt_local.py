import os
import threading
import tempfile
from pathlib import Path


class WhisperSTTLocal:
    def __init__(self):
        self.model = None
        self.lock = threading.Lock()

    def transcribe_audio_bytes(self, audio_bytes, filename="voice.webm"):
        if not audio_bytes:
            return {"success": False}
        try:
            with self.lock:
                if self.model is None:
                    checkpoint = Path(os.getenv("WHISPER_MODEL_PATH") or Path.home() / ".cache" / "whisper" / "base.pt")
                    if not checkpoint.is_file():
                        return {"success": False}
                    import whisper
                    self.model = whisper.load_model(str(checkpoint), device="cpu")
                extension = Path(filename).suffix.lower()
                suffix = extension if extension in {".webm", ".wav", ".mp3", ".ogg", ".m4a"} else ".webm"
                with tempfile.TemporaryDirectory() as directory:
                    audio = Path(directory) / ("audio" + suffix)
                    audio.write_bytes(audio_bytes)
                    result = self.model.transcribe(str(audio), language="vi", fp16=False)
            text = result.get("text", "").strip()
            if text:
                return {"success": True, "text": text, "language": "vi", "engine": "Whisper Local CPU"}
        except Exception:
            pass
        return {"success": False}


whisper_stt_local = WhisperSTTLocal()
