"""
Vietnamese Embedding Module for SPORTY RAG Engine (Layer 3).
Configured strictly on CPU (device="cpu") to conserve GPU VRAM for Ollama LLM.
Implements Singleton pattern for efficient memory usage.
"""

import os
import logging
from typing import List, Optional
import numpy as np

from app.extensions.internal_event_harvester import assert_internal_only_url

# Khóa chế độ ngoại tuyến cho HuggingFace Hub & Transformers (0 gói tin ra Internet khi khởi động RAG)
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

logger = logging.getLogger("sporty_embedder")


class VietnameseEmbedder:
    _instance: Optional["VietnameseEmbedder"] = None

    def __init__(self, model_name: str = "keepitreal/vietnamese-sbert"):
        self.model_name = model_name
        self.device = "cpu"
        self._st_model = None
        self._ollama_client = None
        self._fallback_mode = "none"

        self._initialize_model()

    def _initialize_model(self):
        """Loads embedding model strictly onto CPU with fallback protection."""
        try:
            import torch
            torch.set_num_threads(12)
            from sentence_transformers import SentenceTransformer
            logger.info(f"Loading {self.model_name} onto CPU (100% offline local_files_only=True)...")
            try:
                self._st_model = SentenceTransformer(self.model_name, device=self.device, local_files_only=True)
            except TypeError:
                self._st_model = SentenceTransformer(self.model_name, device=self.device)
            self._fallback_mode = "sentence_transformers"
            logger.info("Vietnamese SentenceTransformer loaded successfully on CPU.")
            return
        except Exception as e:
            logger.warning(f"Could not load SentenceTransformer ({e}). Trying Ollama CPU embedding fallback...")

        # Fallback 1: Ollama nomic-embed-text (chỉ cho phép host nội bộ qua Firewall)
        try:
            import httpx
            ollama_url = assert_internal_only_url(
                os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
            )
            resp = httpx.post(
                f"{ollama_url}/api/embeddings",
                json={"model": "nomic-embed-text", "prompt": "test"},
                timeout=2.0
            )
            if resp.status_code == 200 and "embedding" in resp.json():
                self._fallback_mode = "ollama"
                logger.info("Using local Ollama nomic-embed-text for embeddings.")
                return
        except Exception as e:
            logger.warning(f"Ollama embedding fallback unavailable: {e}")

        # Fallback 2: Fast deterministic TF-IDF / Substring vectorizer (Always works offline)
        self._fallback_mode = "tfidf"
        logger.info("Using internal normalized vectorizer for embeddings.")

    @classmethod
    def get_instance(cls) -> "VietnameseEmbedder":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def _embed_via_ollama(self, text: str) -> List[float]:
        import httpx
        ollama_url = assert_internal_only_url(
            os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
        )
        resp = httpx.post(
            f"{ollama_url}/api/embeddings",
            json={"model": "nomic-embed-text", "prompt": text},
            timeout=5.0
        )
        if resp.status_code == 200:
            vec = resp.json().get("embedding", [])
            # L2 normalize
            arr = np.array(vec, dtype=np.float32)
            norm = np.linalg.norm(arr)
            if norm > 1e-6:
                arr = arr / norm
            return arr.tolist()
        raise RuntimeError("Ollama embedding failed")

    def _embed_via_tfidf(self, text: str) -> List[float]:
        """Lightweight 384-dimensional hashed token embedding on CPU."""
        import hashlib
        dim = 384
        vec = np.zeros(dim, dtype=np.float32)
        words = text.lower().split()
        if not words:
            return vec.tolist()
        for w in words:
            h = int(hashlib.md5(w.encode("utf-8")).hexdigest(), 16)
            idx = h % dim
            sign = 1.0 if (h >> 8) % 2 == 0 else -1.0
            vec[idx] += sign
        norm = np.linalg.norm(vec)
        if norm > 1e-6:
            vec = vec / norm
        return vec.tolist()

    def embed_query(self, query: str) -> List[float]:
        """Embeds a single query string on CPU."""
        if self._fallback_mode == "sentence_transformers" and self._st_model is not None:
            emb = self._st_model.encode(query, convert_to_numpy=True, device=self.device)
            # L2 normalize
            norm = np.linalg.norm(emb)
            if norm > 1e-6:
                emb = emb / norm
            return emb.tolist()
        elif self._fallback_mode == "ollama":
            try:
                return self._embed_via_ollama(query)
            except Exception:
                return self._embed_via_tfidf(query)
        else:
            return self._embed_via_tfidf(query)

    def embed_documents(self, documents: List[str]) -> List[List[float]]:
        """Embeds multiple documents on CPU."""
        if self._fallback_mode == "sentence_transformers" and self._st_model is not None:
            embs = self._st_model.encode(documents, convert_to_numpy=True, device=self.device)
            # L2 normalize
            normalized = []
            for e in embs:
                norm = np.linalg.norm(e)
                if norm > 1e-6:
                    e = e / norm
                normalized.append(e.tolist())
            return normalized
        elif self._fallback_mode == "ollama":
            res = []
            for doc in documents:
                try:
                    res.append(self._embed_via_ollama(doc))
                except Exception:
                    res.append(self._embed_via_tfidf(doc))
            return res
        else:
            return [self._embed_via_tfidf(doc) for doc in documents]
