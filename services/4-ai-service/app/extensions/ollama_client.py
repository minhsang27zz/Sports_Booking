import os
import httpx
from dotenv import load_dotenv

load_dotenv()

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "sporty-booking-agent:latest")

class OllamaClient:
    def __init__(self, base_url: str = OLLAMA_BASE_URL, model: str = OLLAMA_MODEL):
        self.base_url = base_url.rstrip("/")
        self.model = model

    async def generate_response(self, prompt: str, system_prompt: str = None) -> str:
        url = f"{self.base_url}/api/generate"
        payload = {
            "model": self.model,
            "prompt": prompt,
            "stream": False
        }
        if system_prompt:
            payload["system"] = system_prompt

        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                res = await client.post(url, json=payload)
                if res.status_code == 200:
                    data = res.json()
                    return data.get("response", "")
                else:
                    return f"[Ollama Service Error HTTP {res.status_code}] Trợ lý tạm thời phản hồi tự động."
        except Exception as e:
            # Fallback khi máy chủ chưa khởi động container Ollama
            return f"[Chế độ cục bộ Offline] Chào bạn, tôi là Trợ lý Đặt sân Thông minh SPORTY AI. Hiện đang hỗ trợ bạn tìm kiếm và đặt sân thể thao!"

    async def check_health(self) -> dict:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"{self.base_url}/api/tags")
                if res.status_code == 200:
                    return {"status": "connected", "models": res.json().get("models", [])}
        except Exception as e:
            return {"status": "unavailable", "message": str(e), "hint": "Khởi chạy container Ollama hoặc kiểm tra cổng 11434"}
        return {"status": "unavailable"}

ollama_client = OllamaClient()
