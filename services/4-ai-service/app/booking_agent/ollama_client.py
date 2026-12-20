import os
import re
import sys
import json
import time
import asyncio
import subprocess
from typing import Optional, Dict, Any, List, Tuple, AsyncGenerator
import httpx
import psutil
from dotenv import load_dotenv

from app.extensions.internal_event_harvester import assert_internal_only_url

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
        self.keep_alive = self._normalize_keep_alive(OLLAMA_KEEP_ALIVE)
        
        # Hàng đợi / Semaphore khống chế số lượng truy cập đồng thời để không tràn 4GB VRAM
        self._semaphore = asyncio.Semaphore(self.max_concurrent)
        self._active_requests = 0
        self._models_cache: Optional[Dict[str, Any]] = None
        self._models_cache_at: float = 0.0
        self._models_cache_ttl: float = 60.0
        self._thinking_cache: Dict[str, Tuple[bool, float]] = {}
        self._thinking_cache_ttl: float = 60.0

    # Cấu hình an toàn mặc định cho Phase 1 AI Marketing Co-Pilot trên RTX 3050 4GB VRAM
    MARKETING_COPILOT_DEFAULTS: Dict[str, Any] = {
        "num_ctx": 2048,
        "num_predict": 768,
        "repeat_penalty": 1.15,
        "temperature": 0.45,
    }

    @property
    def active_requests_count(self) -> int:
        return self._active_requests

    @staticmethod
    def _normalize_keep_alive(value: Any, default: Any = "15m") -> Any:
        """Chuẩn hóa `keep_alive`: chuyển chuỗi số nguyên (vd: '-1', '0') thành int tránh lỗi Ollama Go duration."""
        raw = str(value).strip() if value is not None else ""
        if not raw:
            raw = str(default).strip() if default is not None else "15m"
        if not raw:
            return "15m"
        if re.fullmatch(r"-?\d+", raw):
            return int(raw)
        return raw

    @staticmethod
    def _strip_think_tags(text: str) -> str:
        """Loại bỏ triệt để mọi khối <think>...</think> (kể cả thẻ mở/đóng lẻ) trước khi parse hoặc trả về."""
        if not text:
            return ""
        cleaned = re.sub(r"<think\b[^>]*>.*?</think>", "", str(text), flags=re.IGNORECASE | re.DOTALL)
        if "</think>" in cleaned.lower():
            cleaned = re.sub(r"^.*?</think>", "", cleaned, flags=re.IGNORECASE | re.DOTALL)
        if "<think" in cleaned.lower():
            cleaned = re.sub(r"<think\b[^>]*>.*$", "", cleaned, flags=re.IGNORECASE | re.DOTALL)
        return cleaned.strip()

    @staticmethod
    def _is_thinking_model_heuristic(model_name: str) -> bool:
        lower = str(model_name or "").strip().lower()
        return any(tok in lower for tok in ("qwen3", "sporty-editorial-writer", "deepseek-r1"))

    async def _supports_thinking(self, client: httpx.AsyncClient, model_name: str, timeout: float = 2.5) -> bool:
        """
        Kiểm tra có cache qua `/api/show` xem model hỗ trợ `thinking` hay không.
        Tránh gửi `think: false` lên model không hỗ trợ (như Qwen2.5) gây HTTP 400.
        """
        raw_name = str(model_name or "").strip()
        if not raw_name:
            return False
        cache_key = raw_name.lower()
        now = time.time()
        cached = self._thinking_cache.get(cache_key)
        if cached is not None and (now - cached[1]) < self._thinking_cache_ttl:
            return cached[0]

        detected: Optional[bool] = None
        try:
            show_url = assert_internal_only_url(f"{self.base_url}/api/show")
            res = await client.post(show_url, json={"model": raw_name}, timeout=timeout)
            if res.status_code == 200 and res.content:
                data = res.json()
                if isinstance(data, dict):
                    caps = data.get("capabilities")
                    if isinstance(caps, list) and caps:
                        detected = any(str(c).strip().lower() == "thinking" for c in caps)
                    else:
                        details = data.get("details") if isinstance(data.get("details"), dict) else {}
                        model_info = data.get("model_info") if isinstance(data.get("model_info"), dict) else {}
                        family = str(details.get("family") or "").lower()
                        arch = str(model_info.get("general.architecture") or "").lower()
                        if "qwen3" in family or "qwen3" in arch:
                            detected = True
        except Exception:
            pass

        if detected is None:
            heuristic = self._is_thinking_model_heuristic(raw_name)
            # Cache ngắn 15s khi probe chưa kết luận được từ /api/show
            self._thinking_cache[cache_key] = (heuristic, now - (self._thinking_cache_ttl - 15.0))
            return heuristic

        self._thinking_cache[cache_key] = (detected, now)
        return detected

    @staticmethod
    def _looks_like_untagged_thinking(text: str) -> bool:
        """Nhận diện phản hồi bị tràn CoT tiếng Anh không thẻ <think> khi bật think=True."""
        s = str(text or "").strip()
        if not s:
            return False
        if s.startswith("{") and s.endswith("}"):
            return False
        return bool(
            re.match(
                r"^(?:Okay[,\s]|Let me think|Let's think|First[,\s]+the user|Hmm[,\s]|Wait[,\s]+the user|"
                r"The user wants|I need to\b|To answer\b|Step\s+\d+:|Thinking Process:)",
                s,
                re.IGNORECASE,
            )
        )

    @staticmethod
    def _parse_json_payload(raw_text: Optional[str]) -> Optional[Dict[str, Any]]:
        """Phân tích JSON an toàn từ văn bản đã tách bỏ <think>."""
        if not raw_text:
            return None
        try:
            parsed = json.loads(raw_text)
            return parsed if isinstance(parsed, dict) else None
        except json.JSONDecodeError:
            start_idx = raw_text.find("{")
            end_idx = raw_text.rfind("}")
            if start_idx != -1 and end_idx > start_idx:
                try:
                    parsed = json.loads(raw_text[start_idx:end_idx + 1])
                    return parsed if isinstance(parsed, dict) else None
                except Exception:
                    return None
        except Exception:
            pass
        return None

    async def _execute_generate(
        self,
        *,
        prompt: str,
        system_prompt: Optional[str],
        temperature: float,
        default_top_p: float,
        top_p: Optional[float],
        top_k: Optional[int],
        num_ctx: Optional[int],
        num_predict: Optional[int],
        repeat_penalty: Optional[float],
        timeout_override: Optional[float],
        model_override: Optional[str],
        keep_alive: Optional[str],
        response_format: Optional[str] = None,
        think: Optional[bool] = None,
    ) -> Optional[str]:
        url = assert_internal_only_url(f"{self.base_url}/api/generate")
        ctx = int(num_ctx) if num_ctx is not None else self.num_ctx
        predict = int(num_predict) if num_predict is not None else 512
        req_timeout = float(timeout_override) if timeout_override is not None else self.timeout
        want_think = bool(think is True)
        target_model = (str(model_override).strip() if model_override else "") or self.model
        target_low = target_model.lower()
        # Editorial / secondary models must never inherit OLLAMA_KEEP_ALIVE=-1 ("Forever") on 4GB VRAM
        is_editorial_target = (
            "sporty-booking-agent" not in target_low
            and (
                any(tok in target_low for tok in ("editorial", "qwen3", "gemma3"))
                or target_low != str(self.model or "").strip().lower()
            )
        )
        default_ka = "3m" if (keep_alive is None and is_editorial_target and self.keep_alive == -1) else self.keep_alive
        target_keep_alive = self._normalize_keep_alive(keep_alive, default=default_ka)

        options: Dict[str, Any] = {
            "num_ctx": ctx,
            "temperature": float(temperature),
            "top_p": float(top_p) if top_p is not None else default_top_p,
            "num_predict": predict,
        }
        if top_k is not None:
            options["top_k"] = int(top_k)
        if repeat_penalty is not None:
            options["repeat_penalty"] = float(repeat_penalty)

        base_payload: Dict[str, Any] = {
            "model": target_model,
            "prompt": prompt,
            "stream": False,
            "keep_alive": target_keep_alive,
            "options": options,
        }
        if response_format:
            base_payload["format"] = response_format
        if system_prompt:
            base_payload["system"] = system_prompt

        async def _send_attempt(
            client: httpx.AsyncClient,
            *,
            supports_thinking: bool,
            use_think: bool,
            attempt_timeout: float,
        ) -> Tuple[Optional[str], bool]:
            """Gửi 1 request tới Ollama; trả về `(cleaned_text, retry_without_think_recommended)`."""
            payload = dict(base_payload)
            if supports_thinking:
                payload["think"] = bool(use_think)
            try:
                res = await client.post(url, json=payload, timeout=attempt_timeout)
                if res.status_code == 400 and "think" in payload and "think" in (res.text or "").lower():
                    self._thinking_cache[target_model.lower()] = (False, time.time())
                    retry_payload = dict(payload)
                    retry_payload.pop("think", None)
                    res = await client.post(url, json=retry_payload, timeout=attempt_timeout)
                if res.status_code == 200:
                    data = res.json()
                    raw_resp = data.get("response", "") if isinstance(data, dict) else ""
                    cleaned = self._strip_think_tags(raw_resp)
                    if use_think and supports_thinking and (
                        not cleaned or self._looks_like_untagged_thinking(cleaned)
                    ):
                        return None, True
                    return cleaned, False
                print(f"[OllamaClient Warning] HTTP {res.status_code}: {res.text}")
                return None, False
            except httpx.ConnectError:
                return None, False
            except httpx.TimeoutException:
                print(f"[OllamaClient Warning] Quá thời gian chờ ({attempt_timeout}s) từ máy chủ Ollama.")
                return None, bool(use_think and supports_thinking)

        async with self._semaphore:
            self._active_requests += 1
            try:
                async with httpx.AsyncClient(timeout=req_timeout, trust_env=False) as client:
                    supports_thinking = await self._supports_thinking(client, target_model, timeout=min(2.5, req_timeout))
                    cleaned_out, should_fallback = await _send_attempt(
                        client,
                        supports_thinking=supports_thinking,
                        use_think=want_think,
                        attempt_timeout=req_timeout,
                    )
                    if should_fallback:
                        fallback_timeout = max(12.0, min(req_timeout, 45.0))
                        cleaned_out, _ = await _send_attempt(
                            client,
                            supports_thinking=supports_thinking,
                            use_think=False,
                            attempt_timeout=fallback_timeout,
                        )
                    return cleaned_out
            except Exception as e:
                print(f"[OllamaClient Error]: {e}")
                return None
            finally:
                self._active_requests = max(0, self._active_requests - 1)

    async def generate_response(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: Optional[float] = None,
        num_ctx: Optional[int] = None,
        num_predict: Optional[int] = None,
        repeat_penalty: Optional[float] = None,
        top_p: Optional[float] = None,
        top_k: Optional[int] = None,
        timeout_override: Optional[float] = None,
        model_override: Optional[str] = None,
        keep_alive: Optional[str] = None,
        think: Optional[bool] = None,
    ) -> str:
        """
        Sinh phản hồi văn bản tự nhiên từ Ollama LLM (Không stream, trả chuỗi hoàn chỉnh).
        Hỗ trợ các tham số tùy chọn tối ưu cho RTX 3050 4GB (VD: num_ctx=2048, num_predict=768,
        repeat_penalty=1.15, temperature=0.45, top_p=0.85, top_k=30, model_override, keep_alive, think) đồng thời tương thích ngược 100%.
        """
        temp = float(temperature) if temperature is not None else float(self.temperature)
        text = await self._execute_generate(
            prompt=prompt,
            system_prompt=system_prompt,
            temperature=temp,
            default_top_p=0.85,
            top_p=top_p,
            top_k=top_k,
            num_ctx=num_ctx,
            num_predict=num_predict,
            repeat_penalty=repeat_penalty,
            timeout_override=timeout_override,
            model_override=model_override,
            keep_alive=keep_alive,
            response_format=None,
            think=think,
        )
        return text or ""

    async def generate_json(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: Optional[float] = None,
        num_ctx: Optional[int] = None,
        num_predict: Optional[int] = None,
        repeat_penalty: Optional[float] = None,
        top_p: Optional[float] = None,
        top_k: Optional[int] = None,
        timeout_override: Optional[float] = None,
        model_override: Optional[str] = None,
        keep_alive: Optional[str] = None,
        think: Optional[bool] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Yêu cầu Ollama xuất định dạng JSON có cấu trúc (Structured Output).
        Mặc định nhiệt độ thấp 0.1 để đảm bảo cú pháp JSON tuân thủ schema;
        cho phép ghi đè temperature, num_ctx, num_predict, repeat_penalty, top_p, top_k,
        timeout_override, model_override, keep_alive, think (tự động fallback think=False nếu timeout/rỗng/JSON lỗi).
        """
        temp = float(temperature) if temperature is not None else 0.1
        raw_text = await self._execute_generate(
            prompt=prompt,
            system_prompt=system_prompt,
            temperature=temp,
            default_top_p=0.8,
            top_p=top_p,
            top_k=top_k,
            num_ctx=num_ctx,
            num_predict=num_predict,
            repeat_penalty=repeat_penalty,
            timeout_override=timeout_override,
            model_override=model_override,
            keep_alive=keep_alive,
            response_format="json",
            think=think,
        )
        parsed = self._parse_json_payload(raw_text)
        if parsed is None and think is True:
            eff_to = float(timeout_override) if timeout_override is not None else self.timeout
            fallback_to = max(12.0, min(eff_to, 45.0))
            retry_text = await self._execute_generate(
                prompt=prompt,
                system_prompt=system_prompt,
                temperature=temp,
                default_top_p=0.8,
                top_p=top_p,
                top_k=top_k,
                num_ctx=num_ctx,
                num_predict=num_predict,
                repeat_penalty=repeat_penalty,
                timeout_override=fallback_to,
                model_override=model_override,
                keep_alive=keep_alive,
                response_format="json",
                think=False,
            )
            parsed = self._parse_json_payload(retry_text)
        return parsed

    async def generate_stream(
        self,
        prompt: str,
        system_prompt: Optional[str] = None,
        temperature: Optional[float] = None,
        num_ctx: Optional[int] = None,
        num_predict: Optional[int] = None,
        repeat_penalty: Optional[float] = None,
        timeout_override: Optional[float] = None
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Truyền phát từng token theo chuẩn Server-Sent Events (SSE Streaming)
        Duy trì TTFT < 150ms trên Qwen2.5 3B Q4.
        """
        url = f"{self.base_url}/api/generate"
        temp = temperature if temperature is not None else self.temperature
        ctx = int(num_ctx) if num_ctx is not None else self.num_ctx
        predict = int(num_predict) if num_predict is not None else 512
        req_timeout = float(timeout_override) if timeout_override is not None else self.timeout

        options: Dict[str, Any] = {
            "num_ctx": ctx,
            "temperature": float(temp),
            "top_p": 0.85,
            "num_predict": predict,
        }
        if repeat_penalty is not None:
            options["repeat_penalty"] = float(repeat_penalty)

        payload = {
            "model": self.model,
            "prompt": prompt,
            "stream": True,
            "keep_alive": self.keep_alive,
            "options": options
        }
        if system_prompt:
            payload["system"] = system_prompt

        async with self._semaphore:
            self._active_requests += 1
            try:
                async with httpx.AsyncClient(timeout=req_timeout) as client:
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

    async def list_available_models(self, force_refresh: bool = False) -> Dict[str, Any]:
        """
        Truy vấn danh sách model sinh văn bản cục bộ hiện có trên máy chủ Ollama (`GET /api/tags`),
        tự động lọc bỏ các model embedding (như nomic-embed-text) và cache 60 giây trong bộ nhớ.
        """
        now = time.time()
        if not force_refresh and self._models_cache is not None:
            ttl = self._models_cache_ttl if self._models_cache.get("online") else 10.0
            if (now - self._models_cache_at) < ttl:
                return {
                    "online": bool(self._models_cache.get("online", False)),
                    "default_model": self.model,
                    "models": [dict(item) for item in self._models_cache.get("models", [])],
                }

        def _is_embedding_model(model_obj: Dict[str, Any]) -> bool:
            name = str(model_obj.get("name") or model_obj.get("model") or "").lower()
            details = model_obj.get("details") if isinstance(model_obj.get("details"), dict) else {}
            family = str(details.get("family") or "").lower()
            families = [str(f).lower() for f in (details.get("families") or []) if f]
            capabilities = [str(c).lower() for c in (model_obj.get("capabilities") or []) if c]

            if any(tok in name for tok in ("embed", "embedding", "nomic-embed", "bge-", "e5-")):
                return True
            if any(tok in family for tok in ("bert", "embed")):
                return True
            if any("bert" in fam or "embed" in fam for fam in families):
                return True
            if capabilities and "embedding" in capabilities and "completion" not in capabilities:
                return True
            return False

        def _sort_priority(item: Dict[str, Any]) -> tuple:
            name_l = str(item.get("name") or "").lower()
            default_l = self.model.lower()
            default_base = default_l.split(":")[0]
            # Ưu tiên persona biên tập viên chuyên dụng lên đầu cho Tòa soạn AI
            if name_l in ("sporty-editorial-writer:latest", "sporty-editorial-writer"):
                return (0, 0.0, name_l)
            if name_l == default_l or (":" not in default_l and name_l == f"{default_base}:latest"):
                return (1, 0.0, name_l)
            if name_l.startswith("gemma3:"):
                return (2, 0.0, name_l)
            if name_l.startswith("qwen3:") or name_l.startswith("qwen3.5:") or name_l.startswith("qwen2.5:"):
                return (3, 0.0, name_l)
            if "sporty" in name_l:
                return (4, 0.0, name_l)
            return (5, float(item.get("size_gb") or 0.0), name_l)

        result: Dict[str, Any] = {
            "online": False,
            "default_model": self.model,
            "models": [],
        }

        try:
            tags_url = assert_internal_only_url(f"{self.base_url}/api/tags")
            async with httpx.AsyncClient(timeout=2.5, trust_env=False) as client:
                res = await client.get(tags_url)
                if res.status_code == 200:
                    payload = res.json() if res.content else {}
                    raw_models = payload.get("models", []) if isinstance(payload, dict) else []
                    parsed_models: List[Dict[str, Any]] = []
                    for m in raw_models:
                        if not isinstance(m, dict) or _is_embedding_model(m):
                            continue
                        name = str(m.get("name") or m.get("model") or "").strip()
                        if not name:
                            continue
                        details = m.get("details") if isinstance(m.get("details"), dict) else {}
                        size_bytes = float(m.get("size") or 0)
                        parsed_models.append({
                            "name": name,
                            "size_gb": round(size_bytes / 1_000_000_000, 2),
                            "family": str(details.get("family") or ""),
                            "parameter_size": str(details.get("parameter_size") or ""),
                        })
                    parsed_models.sort(key=_sort_priority)
                    result = {
                        "online": True,
                        "default_model": self.model,
                        "models": parsed_models,
                    }
        except Exception:
            pass

        self._models_cache = {
            "online": result["online"],
            "default_model": self.model,
            "models": [dict(item) for item in result["models"]],
        }
        self._models_cache_at = now
        return result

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
