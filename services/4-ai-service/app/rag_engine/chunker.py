"""
Semantic Document Chunker for SPORTY RAG Engine (Layer 3).
Performs semantic text chunking (300-500 tokens, ~10% overlap)
and enriches chunks with business metadata.
"""

import re
from typing import List, Dict, Any


class SemanticChunker:
    def __init__(self, target_chunk_size: int = 400, overlap_ratio: float = 0.10):
        """
        :param target_chunk_size: Target token count per chunk (approx 300-500 words/tokens).
        :param overlap_ratio: Overlap ratio between successive chunks (~10%).
        """
        self.target_chunk_size = target_chunk_size
        self.overlap_tokens = int(target_chunk_size * overlap_ratio)

    def _approx_token_count(self, text: str) -> int:
        """Approximates token count based on words and punctuation."""
        return len(re.findall(r"\w+|[^\w\s]", text, re.UNICODE))

    def chunk_document(self, doc_data: Dict[str, Any]) -> List[Dict[str, Any]]:
        """
        Takes a raw FAQ or rule document and breaks it into semantic chunks with metadata.
        """
        doc_id = str(doc_data.get("id", "DOC_UNKNOWN"))
        category = str(doc_data.get("category", "general"))
        branch_id = int(doc_data.get("branch_id", 0))
        doc_title = str(doc_data.get("title", ""))
        question = str(doc_data.get("question", ""))
        answer = str(doc_data.get("answer", ""))
        keywords = doc_data.get("keywords", [])
        if isinstance(keywords, list):
            keywords_str = ", ".join(keywords)
        else:
            keywords_str = str(keywords)
        updated_at = str(doc_data.get("updated_at", "2026-11-01"))

        # Primary rich text content for RAG embedding and matching
        full_content = (
            f"Tiêu đề: {doc_title}\n"
            f"Hạng mục: {category}\n"
            f"Câu hỏi: {question}\n"
            f"Quy định & Giải đáp: {answer}"
        )

        tokens = re.findall(r"\S+", full_content)
        total_tokens = len(tokens)

        chunks: List[Dict[str, Any]] = []

        if total_tokens <= self.target_chunk_size + 50:
            # Atomic semantic chunk: best for FAQ items to preserve complete context
            chunk_item = {
                "chunk_id": f"{doc_id}_c0",
                "doc_id": doc_id,
                "category": category,
                "branch_id": branch_id,
                "doc_title": doc_title,
                "content": full_content,
                "updated_at": updated_at,
                "keywords": keywords_str,
                "chunk_index": 0,
                "total_chunks": 1,
            }
            chunks.append(chunk_item)
        else:
            # Sliding window with overlap
            step = self.target_chunk_size - self.overlap_tokens
            if step <= 0:
                step = self.target_chunk_size // 2

            start = 0
            chunk_idx = 0
            while start < total_tokens:
                end = min(start + self.target_chunk_size, total_tokens)
                chunk_text = " ".join(tokens[start:end])
                chunk_item = {
                    "chunk_id": f"{doc_id}_c{chunk_idx}",
                    "doc_id": doc_id,
                    "category": category,
                    "branch_id": branch_id,
                    "doc_title": doc_title,
                    "content": f"Tiêu đề: {doc_title} (Phần {chunk_idx + 1})\n{chunk_text}",
                    "updated_at": updated_at,
                    "keywords": keywords_str,
                    "chunk_index": chunk_idx,
                    "total_chunks": 0,  # will update after loop
                }
                chunks.append(chunk_item)
                chunk_idx += 1
                if end >= total_tokens:
                    break
                start += step

            for c in chunks:
                c["total_chunks"] = len(chunks)

        return chunks

    def chunk_all(self, doc_list: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Processes a list of raw documents into chunks."""
        all_chunks: List[Dict[str, Any]] = []
        for doc in doc_list:
            all_chunks.extend(self.chunk_document(doc))
        return all_chunks
