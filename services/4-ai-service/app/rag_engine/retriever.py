"""
Knowledge Base Retriever with ChromaDB Vector Store & Hybrid Reranker (Layer 3).
Performs Cosine Similarity search combined with CPU-based Keyword Boost.
Ensures retrieval latency < 80ms and zero GPU VRAM consumption.
"""

import os
import json
import time
import logging
from pathlib import Path
from typing import List, Dict, Any, Optional, Tuple

# Offline Air-Gapped Guard: never hang waiting for HuggingFace Hub / Chroma telemetry
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("ANONYMIZED_TELEMETRY", "False")

import chromadb
from chromadb.config import Settings

from app.rag_engine.chunker import SemanticChunker
from app.rag_engine.embedder import VietnameseEmbedder

logger = logging.getLogger("sporty_rag_retriever")

BASE_DIR = Path(__file__).resolve().parent.parent.parent  # services/4-ai-service
DATA_DIR = BASE_DIR / "data" / "chroma_db"
KB_DIR = Path(__file__).resolve().parent / "knowledge_base"


class SportyKnowledgeRetriever:
    _instance: Optional["SportyKnowledgeRetriever"] = None

    def __init__(self, db_path: Optional[str] = None):
        self.db_path = Path(db_path) if db_path else DATA_DIR
        self.db_path.mkdir(parents=True, exist_ok=True)
        
        self.client = chromadb.PersistentClient(
            path=str(self.db_path),
            settings=Settings(anonymized_telemetry=False)
        )
        self.collection_name = "sporty_knowledge_base"
        self.collection = self.client.get_or_create_collection(
            name=self.collection_name,
            metadata={"hnsw:space": "cosine"}
        )
        self.chunker = SemanticChunker(target_chunk_size=400, overlap_ratio=0.10)
        self.embedder = VietnameseEmbedder.get_instance()

        # Seed knowledge base if empty
        if self.collection.count() == 0:
            logger.info("ChromaDB knowledge base is empty. Running initial auto-seed...")
            self.seed_knowledge_base()
        else:
            logger.info(f"ChromaDB knowledge base loaded with {self.collection.count()} chunks.")

    @classmethod
    def get_instance(cls, db_path: Optional[str] = None) -> "SportyKnowledgeRetriever":
        if cls._instance is None:
            cls._instance = cls(db_path=db_path)
        return cls._instance

    def _load_all_kb_files(self) -> List[Dict[str, Any]]:
        """Loads all raw FAQ & rule JSON documents from knowledge_base directory."""
        all_docs: List[Dict[str, Any]] = []
        if not KB_DIR.exists():
            logger.warning(f"Knowledge base directory {KB_DIR} not found.")
            return all_docs

        for file_path in KB_DIR.glob("*.json"):
            try:
                with open(file_path, "r", encoding="utf-8") as f:
                    docs = json.load(f)
                    if isinstance(docs, list):
                        all_docs.extend(docs)
                    elif isinstance(docs, dict):
                        all_docs.append(docs)
            except Exception as e:
                logger.error(f"Failed to read KB file {file_path}: {e}")
        return all_docs

    def seed_knowledge_base(self) -> int:
        """Chunks and indexes all documents into ChromaDB."""
        docs = self._load_all_kb_files()
        if not docs:
            logger.warning("No knowledge base documents to seed.")
            return 0

        chunks = self.chunker.chunk_all(docs)
        if not chunks:
            return 0

        ids = [c["chunk_id"] for c in chunks]
        texts = [c["content"] for c in chunks]
        metadatas = [
            {
                "doc_id": c["doc_id"],
                "category": c["category"],
                "branch_id": int(c["branch_id"]),
                "doc_title": c["doc_title"],
                "updated_at": c["updated_at"],
                "keywords": c["keywords"],
                "chunk_index": int(c["chunk_index"]),
            }
            for c in chunks
        ]

        logger.info(f"Embedding {len(texts)} chunks on CPU...")
        embeddings = self.embedder.embed_documents(texts)

        self.collection.add(
            ids=ids,
            documents=texts,
            embeddings=embeddings,
            metadatas=metadatas
        )
        logger.info(f"Successfully indexed {len(chunks)} chunks into ChromaDB.")
        return len(chunks)

    def reindex_all(self) -> Dict[str, Any]:
        """Admin operation: wipes and repopulates the knowledge base."""
        start_time = time.time()
        try:
            self.client.delete_collection(self.collection_name)
        except Exception:
            pass

        self.collection = self.client.get_or_create_collection(
            name=self.collection_name,
            metadata={"hnsw:space": "cosine"}
        )
        count = self.seed_knowledge_base()

        # Tầng 7: Tự động vô hiệu hóa toàn bộ cache FAQ cũ khi cập nhật tri thức
        invalidated_cache_count = 0
        try:
            from app.router_cache.semantic_cache import SemanticCache
            invalidated_cache_count = SemanticCache.get_instance().invalidate_faq_cache()
        except Exception as e:
            logger.warning(f"Failed to invalidate semantic cache on reindex: {e}")

        elapsed_ms = round((time.time() - start_time) * 1000, 2)
        return {
            "status": "success",
            "message": "Knowledge base reindexed successfully",
            "indexed_chunks": count,
            "invalidated_cache_records": invalidated_cache_count,
            "elapsed_ms": elapsed_ms
        }

    def _compute_keyword_boost(self, query: str, doc_text: str, keywords: str, title: str) -> float:
        """
        Lightweight BM25/Keyword overlap scoring on CPU (< 1ms).
        """
        import re
        query_words = [w.lower() for w in re.findall(r"\w+", query, re.UNICODE) if len(w) > 2]
        if not query_words:
            return 0.0

        target_text = f"{title.lower()} {keywords.lower()} {doc_text.lower()}"
        matched = sum(1 for w in query_words if w in target_text)
        return min(1.0, matched / max(1, len(query_words)))

    def search(
        self,
        query: str,
        top_k: int = 3,
        threshold: float = 0.78,
        branch_id: Optional[int] = None
    ) -> List[Dict[str, Any]]:
        """
        Retrieves top_k relevant chunks using Hybrid Cosine Similarity + Keyword Boost.
        Filters by threshold (>= 0.78) and optional branch_id.
        """
        start_time = time.time()
        total_chunks = self.collection.count()
        if total_chunks == 0:
            return []

        # 1. Embed query on CPU
        query_emb = self.embedder.embed_query(query)

        # 2. ChromaDB query (fetch extra candidates for reranking)
        n_candidates = min(10, total_chunks)
        where_filter = None
        if branch_id is not None and branch_id > 0:
            where_filter = {"$or": [{"branch_id": branch_id}, {"branch_id": 0}]}

        try:
            res = self.collection.query(
                query_embeddings=[query_emb],
                n_results=n_candidates,
                where=where_filter,
                include=["documents", "metadatas", "distances"]
            )
        except Exception as e:
            logger.error(f"ChromaDB search query failed: {e}")
            return []

        documents = res.get("documents", [[]])[0]
        metadatas = res.get("metadatas", [[]])[0]
        distances = res.get("distances", [[]])[0]

        candidates: List[Dict[str, Any]] = []

        for doc, meta, dist in zip(documents, metadatas, distances):
            # Chroma with cosine space: dist = 1 - cosine_similarity
            raw_cosine = max(0.0, min(1.0, 1.0 - float(dist)))
            
            # Hybrid keyword boost
            title = str(meta.get("doc_title", ""))
            kws = str(meta.get("keywords", ""))
            kw_score = self._compute_keyword_boost(query, doc, kws, title)
            
            # Calibrated Cosine Similarity for SBERT embeddings:
            # SBERT raw cosine between query and paragraph:
            # - Irrelevant: raw_cosine < 0.35 (distance > 0.65) -> score < 0.60
            # - Relevant: raw_cosine >= 0.45 (distance <= 0.55) -> score >= 0.78
            if raw_cosine >= 0.45:
                calibrated_cosine = min(1.0, 0.78 + (raw_cosine - 0.45) * 0.55)
            elif raw_cosine > 0.30:
                calibrated_cosine = 0.50 + (raw_cosine - 0.30) * 1.86
            else:
                calibrated_cosine = raw_cosine * 1.4

            # Hybrid scoring: 60% calibrated vector + 40% keyword match
            hybrid_score = round(0.60 * calibrated_cosine + 0.40 * kw_score, 4)

            # Combined effective score
            effective_score = max(hybrid_score, round(calibrated_cosine, 4))

            if effective_score >= threshold:
                candidates.append({
                    "score": effective_score,
                    "cosine_similarity": round(raw_cosine, 4),
                    "calibrated_cosine": round(calibrated_cosine, 4),
                    "keyword_score": round(kw_score, 4),
                    "doc_id": meta.get("doc_id"),
                    "doc_title": title,
                    "category": meta.get("category"),
                    "branch_id": meta.get("branch_id"),
                    "content": doc,
                    "updated_at": meta.get("updated_at")
                })

        # Sort descending by score
        candidates.sort(key=lambda x: x["score"], reverse=True)
        top_results = candidates[:top_k]

        elapsed_ms = round((time.time() - start_time) * 1000, 2)
        logger.debug(f"RAG search '{query[:30]}...' took {elapsed_ms}ms, returned {len(top_results)} chunks")
        return top_results

    def get_formatted_rag_context(
        self,
        query: str,
        top_k: int = 3,
        threshold: float = 0.78,
        branch_id: Optional[int] = None
    ) -> Tuple[str, List[Dict[str, Any]]]:
        """
        Returns structured prompt context to inject into LLM system prompt.
        If no matching documents are found, returns empty string.
        """
        results = self.search(query=query, top_k=top_k, threshold=threshold, branch_id=branch_id)
        if not results:
            return "", []

        lines = [
            "=== BỘ TRI THỨC NGHIỆP VỤ & QUY ĐỊNH DOANH NGHIỆP SPORTY (RAG KNOWLEDGE) ==="
        ]
        for idx, r in enumerate(results, start=1):
            lines.append(f"\n[Trích dẫn {idx}: {r['doc_title']}] (Hạng mục: {r['category']}, Độ khớp: {r['score']})")
            lines.append(r["content"])

        lines.append(
            "\n[NGUYÊN TẮC RAG BẮT BUỘC]:"
            "\n1. Ưu tiên giải đáp chính xác 100% theo các quy định được trích dẫn ở trên."
            "\n2. Luôn nêu rõ tên chính sách / quy định làm căn cứ trả lời."
            "\n3. Nếu câu hỏi về chính sách nhưng không nằm trong dữ liệu trên, hãy thông báo lịch sự rằng hiện chưa có quy định cụ thể và hướng dẫn liên hệ Hotline 1900-SPORTY, tuyệt đối không bịa đặt."
        )
        return "\n".join(lines), results
