import os
import sys
import json
import httpx
from typing import Optional, Dict, Any, List
from dotenv import load_dotenv

load_dotenv()

# Cấu hình tối ưu cho phần cứng mục tiêu: RTX 3050 Laptop 4GB VRAM, 16GB RAM
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "sporty-booking-agent:latest")
OLLAMA_NUM_CTX = int(os.getenv("OLLAMA_NUM_CTX", "2048"))
OLLAMA_TIMEOUT = float(os.getenv("OLLAMA_TIMEOUT", "30.0"))
OLLAMA_TEMPERATURE = float(os.getenv("OLLAMA_TEMPERATURE", "0.2"))

class OllamaClient:
    """
    Client kết nối Local LLM qua Ollama với mô hình Qwen2.5 3B Instruct Q4.
    Tối ưu hóa VRAM và Context Length cho GPU RTX 3050 Laptop.
    """
    def __init__(
        self,
        base_url: str = OLLAMA_BASE_URL,
        model: str = OLLAMA_MODEL,
        num_ctx: int = OLLAMA_NUM_CTX,
        timeout: float = OLLAMA_TIMEOUT,
        temperature: float = OLLAMA_TEMPERATURE
    ):
        self.base_url = base_url
        self.model = model
        self.num_ctx = num_ctx
        self.timeout = timeout
        self.temperature = temperature

    async def generate_response(self, prompt: str, system_prompt: Optional[str] = None) -> str:
        """
        Sinh phản hồi văn bản tự nhiên từ Ollama LLM
        """
        url = f"{self.base_url}/api/generate"
        payload = {
            "model": self.model,
            "prompt": prompt,
            "stream": False,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": self.temperature,
                "top_p": 0.9,
                "num_predict": 512,
            }
        }
        if system_prompt:
            payload["system"] = system_prompt

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                res = await client.post(url, json=payload)
                if res.status_code == 200:
                    data = res.json()
                    return data.get("response", "").strip()
                else:
                    print(f"[OllamaClient Warning] HTTP {res.status_code}: {res.text}")
                    return ""
        except httpx.ConnectError:
            # Máy chủ chưa bật Ollama container hoặc chưa chạy ollama serve
            return ""
        except httpx.TimeoutException:
            print(f"[OllamaClient Warning] Quá thời gian chờ ({self.timeout}s) từ máy chủ Ollama.")
            return ""
        except Exception as e:
            print(f"[OllamaClient Error]: {e}")
            return ""

    async def generate_json(self, prompt: str, system_prompt: Optional[str] = None) -> Optional[Dict[str, Any]]:
        """
        Yêu cầu Ollama xuất định dạng JSON có cấu trúc (Structured Output)
        """
        url = f"{self.base_url}/api/generate"
        payload = {
            "model": self.model,
            "prompt": prompt,
            "format": "json",
            "stream": False,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": 0.1,  # Nhiệt độ thấp để cấu trúc JSON chuẩn xác
                "num_predict": 512,
            }
        }
        if system_prompt:
            payload["system"] = system_prompt

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                res = await client.post(url, json=payload)
                if res.status_code == 200:
                    raw_text = res.json().get("response", "")
                    return json.loads(raw_text)
        except Exception:
            pass
        return None

    async def check_health(self) -> Dict[str, Any]:
        """
        Kiểm tra trạng thái kết nối máy chủ Ollama và thông tin mô hình
        """
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"{self.base_url}/api/tags")
                if res.status_code == 200:
                    models = [m.get("name", "") for m in res.json().get("models", [])]
                    has_target_model = any(self.model in m for m in models)
                    return {
                        "status": "connected",
                        "engine": "Ollama Local AI",
                        "base_url": self.base_url,
                        "configured_model": self.model,
                        "available_models": models,
                        "target_model_ready": has_target_model,
                        "hardware_profile": {
                            "target_gpu": "NVIDIA GeForce RTX 3050 Laptop 4GB VRAM",
                            "ram": "16GB",
                            "num_ctx": self.num_ctx,
                            "quantization": "Q4_K_M (4-bit)"
                        }
                    }
        except Exception as e:
            return {
                "status": "offline_ready",
                "message": f"Ollama chưa khởi động trên cổng 11434 ({str(e)}). Chế độ NLU Rule-based cục bộ đang hoạt động dự phòng sẵn sàng 100%.",
                "configured_model": self.model,
                "hardware_profile": {
                    "target_gpu": "NVIDIA GeForce RTX 3050 Laptop 4GB VRAM",
                    "ram": "16GB",
                    "num_ctx": self.num_ctx
                }
            }

ollama_client = OllamaClient()
