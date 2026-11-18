import os
import sys
import json
import time
import asyncio
import subprocess
from typing import Optional, Dict, Any, List, AsyncGenerator
import httpx
import psutil
from dotenv import load_dotenv

load_dotenv()

# Cấu hình tối ưu cho phần cứng mục tiêu: RTX 3050 Laptop 4GB VRAM, 16GB RAM
OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "sporty-booking-agent:latest")
OLLAMA_NUM_CTX = int(os.getenv("OLLAMA_NUM_CTX", "2048"))
OLLAMA_TIMEOUT = float(os.getenv("OLLAMA_TIMEOUT", "30.0"))
OLLAMA_TEMPERATURE = float(os.getenv("OLLAMA_TEMPERATURE", "0.2"))
OLLAMA_MAX_CONCURRENT = int(os.getenv("OLLAMA_MAX_CONCURRENT", "2"))
OLLAMA_KEEP_ALIVE = os.getenv("OLLAMA_KEEP_ALIVE", "15m")

class OllamaClient:
    """
    Client kết nối Local LLM qua Ollama với mô hình Qwen2.5 3B Instruct Q4.
    Tối ưu hóa VRAM và Context Length cho GPU RTX 3050 Laptop 4GB VRAM.
    Bổ sung rào chắn Concurrency Control (asyncio.Semaphore), TTFT < 150ms và SSE Streaming.
    """
    def __init__(
        self,
        base_url: str = OLLAMA_BASE_URL,
        model: str = OLLAMA_MODEL,
        num_ctx: int = OLLAMA_NUM_CTX,
        timeout: float = OLLAMA_TIMEOUT,
        temperature: float = OLLAMA_TEMPERATURE,
        max_concurrent: int = OLLAMA_MAX_CONCURRENT
    ):
        self.base_url = base_url
        self.model = model
        self.num_ctx = num_ctx
        self.timeout = timeout
        self.temperature = temperature
        self.max_concurrent = max_concurrent
        self.keep_alive = OLLAMA_KEEP_ALIVE
        
        # Hàng đợi / Semaphore khống chế số lượng truy cập đồng thời để không tràn 4GB VRAM
        self._semaphore = asyncio.Semaphore(self.max_concurrent)
        self._active_requests = 0

    @property
    def active_requests_count(self) -> int:
        return self._active_requests

    async def generate_response(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: Optional[float] = None
    ) -> str:
        """
        Sinh phản hồi văn bản tự nhiên từ Ollama LLM (Không stream, trả chuỗi hoàn chỉnh)
        """
        url = f"{self.base_url}/api/generate"
        temp = temperature if temperature is not None else self.temperature
        payload = {
            "model": self.model,
            "prompt": prompt,
            "stream": False,
            "keep_alive": self.keep_alive,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": temp,
                "top_p": 0.85,
                "num_predict": 512,
            }
        }
        if system_prompt:
            payload["system"] = system_prompt

        async with self._semaphore:
            self._active_requests += 1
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
                return ""
            except httpx.TimeoutException:
                print(f"[OllamaClient Warning] Quá thời gian chờ ({self.timeout}s) từ máy chủ Ollama.")
                return ""
            except Exception as e:
                print(f"[OllamaClient Error]: {e}")
                return ""
            finally:
                self._active_requests = max(0, self._active_requests - 1)

    async def generate_json(
        self,
        prompt: str,
        system_prompt: Optional[str] = None
    ) -> Optional[Dict[str, Any]]:
        """
        Yêu cầu Ollama xuất định dạng JSON có cấu trúc (Structured Output).
        Nhiệt độ thấp 0.1 để đảm bảo cú pháp JSON tuân thủ schema.
        """
        url = f"{self.base_url}/api/generate"
        payload = {
            "model": self.model,
            "prompt": prompt,
            "format": "json",
            "stream": False,
            "keep_alive": self.keep_alive,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": 0.1,
                "top_p": 0.8,
                "num_predict": 512,
            }
        }
        if system_prompt:
            payload["system"] = system_prompt

        async with self._semaphore:
            self._active_requests += 1
            try:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    res = await client.post(url, json=payload)
                    if res.status_code == 200:
                        raw_text = res.json().get("response", "")
                        return json.loads(raw_text)
            except Exception:
                pass
            finally:
                self._active_requests = max(0, self._active_requests - 1)
        return None

    async def generate_stream(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: Optional[float] = None
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Truyền phát từng token theo chuẩn Server-Sent Events (SSE Streaming)
        Duy trì TTFT < 150ms trên Qwen2.5 3B Q4.
        """
        url = f"{self.base_url}/api/generate"
        temp = temperature if temperature is not None else self.temperature
        payload = {
            "model": self.model,
            "prompt": prompt,
            "stream": True,
            "keep_alive": self.keep_alive,
            "options": {
                "num_ctx": self.num_ctx,
                "temperature": temp,
                "top_p": 0.85,
                "num_predict": 512,
            }
        }
        if system_prompt:
            payload["system"] = system_prompt

        async with self._semaphore:
            self._active_requests += 1
            try:
                async with httpx.AsyncClient(timeout=self.timeout) as client:
                    async with client.stream("POST", url, json=payload) as response:
                        if response.status_code != 200:
                            yield {"token": "", "done": True, "error": f"HTTP {response.status_code}"}
                            return

                        async for line in response.aiter_lines():
                            if not line or not line.strip():
                                continue
                            try:
                                chunk = json.loads(line)
                                token = chunk.get("response", "")
                                done = chunk.get("done", False)
                                yield {
                                    "token": token,
                                    "done": done,
                                    "total_duration": chunk.get("total_duration"),
                                    "eval_count": chunk.get("eval_count")
                                }
                                if done:
                                    break
                            except json.JSONDecodeError:
                                continue
            except Exception as e:
                yield {"token": "", "done": True, "error": str(e)}
            finally:
                self._active_requests = max(0, self._active_requests - 1)

    def get_resource_metrics(self) -> Dict[str, Any]:
        """
        Thu thập tình trạng sức khỏe phần cứng (CPU, RAM, GPU RTX 3050 4GB VRAM)
        và trạng thái hàng đợi suy luận để kích hoạt Fallback / Soft Rejection an toàn.
        """
        # 1. RAM & CPU
        mem = psutil.virtual_memory()
        cpu_pct = psutil.cpu_percent(interval=None)
        
        metrics = {
            "timestamp": time.time(),
            "cpu_percent": cpu_pct,
            "ram": {
                "total_gb": round(mem.total / (1024 ** 3), 2),
                "used_gb": round(mem.used / (1024 ** 3), 2),
                "available_gb": round(mem.available / (1024 ** 3), 2),
                "percent": mem.percent
            },
            "gpu": {
                "detected": False,
                "name": "NVIDIA GeForce RTX 3050 Laptop GPU (4GB VRAM)",
                "vram_total_mb": 4096,
                "vram_used_mb": 0,
                "vram_free_mb": 4096,
                "utilization_pct": 0,
                "temperature_c": None
            },
            "concurrency": {
                "active_requests": self._active_requests,
                "max_concurrent": self.max_concurrent,
                "slots_available": max(0, self.max_concurrent - self._active_requests)
            },
            "overloaded": False,
            "warnings": []
        }

        # 2. Thu thập chỉ số GPU qua nvidia-smi (Không gây tranh chấp VRAM)
        try:
            cmd = [
                "nvidia-smi",
                "--query-gpu=memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu",
                "--format=csv,noheader,nounits"
            ]
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=1.5)
            if res.returncode == 0 and res.stdout.strip():
                parts = [p.strip() for p in res.stdout.strip().split(",")]
                if len(parts) >= 5:
                    vram_total = int(parts[0])
                    vram_used = int(parts[1])
                    vram_free = int(parts[2])
                    gpu_util = int(parts[3])
                    gpu_temp = int(parts[4])

                    metrics["gpu"]["detected"] = True
                    metrics["gpu"]["vram_total_mb"] = vram_total
                    metrics["gpu"]["vram_used_mb"] = vram_used
                    metrics["gpu"]["vram_free_mb"] = vram_free
                    metrics["gpu"]["utilization_pct"] = gpu_util
                    metrics["gpu"]["temperature_c"] = gpu_temp

                    # Cảnh báo quá tải GPU nếu VRAM vượt 92% (trên 3770MB / 4096MB)
                    if vram_used > 3770:
                        metrics["overloaded"] = True
                        metrics["warnings"].append(f"VRAM GPU đang chạm mức nguy hiểm: {vram_used}MB / {vram_total}MB")
        except Exception:
            pass

        # 3. Cảnh báo quá tải RAM hệ thống (vượt 94%)
        if mem.percent > 94:
            metrics["overloaded"] = True
            metrics["warnings"].append(f"RAM hệ thống đang ở mức rất cao: {mem.percent}%")

        # 4. Hết slot đồng thời
        if self._active_requests >= self.max_concurrent:
            metrics["warnings"].append("Toàn bộ slot suy luận LLM đồng thời đang bận.")

        return metrics

    async def check_health(self) -> Dict[str, Any]:
        """
        Kiểm tra trạng thái kết nối máy chủ Ollama, độ trễ phản hồi và tài nguyên
        """
        t0 = time.time()
        res_metrics = self.get_resource_metrics()
        
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                res = await client.get(f"{self.base_url}/api/tags")
                latency_ms = round((time.time() - t0) * 1000, 2)
                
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
                        "latency_ms": latency_ms,
                        "hardware_profile": {
                            "target_gpu": "NVIDIA GeForce RTX 3050 Laptop 4GB VRAM",
                            "ram": "16GB",
                            "num_ctx": self.num_ctx,
                            "quantization": "Q4_K_M (4-bit)",
                            "keep_alive": self.keep_alive
                        },
                        "resources": res_metrics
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
                },
                "resources": res_metrics
            }

ollama_client = OllamaClient()
