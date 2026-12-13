"""Hybrid Policy RAG Engine (Pillar 4) for SPORTY AI Booking Concierge.

Flow:
1. Fast-path exact/paraphrase lookup via booking_faq.policy_answer (<1ms, rag_extract)
2. Live-data guard: never answer live court prices or slot availability from static RAG
3. SemanticCache lookup (FAQ_POLICY route, Cosine >= 0.92, scoped by persona_role & branch)
4. ChromaDB Hybrid Retrieval (excluding BRANCH_TENNIS_BASKETBALL) + keyword/branch rerank
5. Grounded synthesis via optional ollama_infer (with strict numeric/grounding verification
   and deterministic fallback) + SemanticCache write-through.
"""

from __future__ import annotations

import inspect
import logging
import re
import time
from typing import Any, Callable, Optional

from app.booking_agent.booking_faq import (
    NO_MATCH,
    POLICY_DIR,
    SITE_REFERENCE,
    VENUE_HOURS_OR_PARKING,
    infer_branch_id,
    load_documents,
    normalize_words,
    policy_answer,
    significant_words,
)

logger = logging.getLogger("sporty_hybrid_policy_rag")

EXCLUDED_DOC_IDS = {"BRANCH_TENNIS_BASKETBALL"}
LIVE_DATA_REDIRECT = (
    "Thông tin giá sân và lịch trống thay đổi theo thời gian thực. "
    "Bạn vui lòng cho biết môn thể thao, chi nhánh, ngày và khung giờ để mình tra cứu trực tiếp nhé."
)

_BRANCH_LABELS = {
    1: "Quận 7",
    2: "Thủ Đức",
    3: "Quận 1",
}
_KNOWN_SITES = {"quan 1", "quan 7", "thu duc", "binh thanh", "trung tam", "nguyen van linh", "le van viet", "le loi"}

_UNSUPPORTED_LOCATION_RE = re.compile(
    r"\b(?:quan (?:[2345689]|1[012])|go vap|tan binh|tan phu|phu nhuan|binh tan|"
    r"nha be|binh chanh|hoc mon|cu chi|can gio|ha noi|da nang|hai phong|can tho|"
    r"binh duong|dong nai|bien hoa|vung tau)\b"
)

_LIVE_AVAILABILITY_RE = re.compile(
    r"\b(?:con trong|lich trong|con san|san trong|may san trong|bao nhieu san trong|"
    r"trong khung gio|con slot|con cho trong|kiem tra lich trong)\b"
)
_LIVE_COURT_PRICE_RE = re.compile(
    r"\b(?:gia san|gia thue san|tien san|gia luc|gia khung gio|gia gio vang|"
    r"gia hom nay|gia ngay mai|gia cuoi tuan|bang gia san|bao gia san)\b"
)
_AUX_RENTAL_OR_POLICY_PRICE_RE = re.compile(
    r"\b(?:thue giay|thue vot|thue bong|mua cau|ao bib|nuoc uong|quan can|"
    r"gui xe|dau xe|do xe|thue trong tai|livestream|quay video|"
    r"bien do|gia dong|gia san|gia tran|dynamic pricing|chinh sach|quy dinh|the sinh vien|co dinh|theo thang)\b"
)
_LIVE_HOW_MUCH_RE = re.compile(r"\b(?:bao nhieu tien|gia bao nhieu|nhieu tien|gia the nao|gia sao)\b")
_LIVE_SPORT_OR_TIME_RE = re.compile(
    r"\b(?:san|bong da|cau long|tennis|bong ro|pickleball|hom nay|ngay mai|cuoi tuan|\d{1,2}\s*(?:h|gio))\b"
)

_EXTRA_FILLER_WORDS = {
    "duoc", "khong", "bao", "nhieu", "sao", "the", "nao", "thi", "la", "co", "bi",
    "mat", "phi", "tra", "tien", "san", "sporty", "minh", "toi", "em", "ban", "cho",
    "hoi", "xin", "voi", "nhe", "nha", "muon", "can", "phai", "khi", "neu",
    "cach", "lam", "xu", "ly", "he", "thong", "chi", "nhanh", "so", "khach",
    "hang", "quy", "dinh", "chinh", "sach", "ho", "tro", "dung", "quay", "le", "tan",
    "nhan", "hay", "gi", "nguoi", "dat", "su",
}

_NUMBER_TOKEN_RE = re.compile(
    r"\b\d+(?:[.,]\d+)?(?:\s*(?:%|k|đ|d|dong|vnd|trieu|nghin|ngan|phut|gio|tieng|ngay|thang|nam|km|lux|m2))?\b",
    re.IGNORECASE,
)

_RAW_DOCS_CACHE: dict[str, dict[str, Any]] | None = None
_KB_VOCAB_CACHE: set[str] | None = None
_KB_VOCAB_ACCENTED_CACHE: set[str] | None = None

_ACCENTED_STOP_WORDS = {
    "a", "ạ", "ai", "anh", "bao", "bạn", "bên", "bị", "biết", "bỏ", "cái", "cần", "các", "câu", "cho",
    "chỉ", "chứ", "có", "cùng", "của", "đã", "đang", "đây", "đến", "để", "được", "em", "gì", "giúp",
    "hay", "hỏi", "hiểu", "khách", "không", "ko", "là", "lại", "làm", "lần", "liệu", "lúc", "mà",
    "mai", "mấy", "mình", "một", "nào", "này", "nếu", "ngày", "nha", "nhé", "nhiều", "nhưng", "nói",
    "nữa", "ở", "ơi", "phải", "quá", "ra", "rồi", "sao", "sau", "sẽ", "sporty", "tại", "thế", "thì",
    "thử", "tôi", "trong", "từ", "từng", "và", "vậy", "về", "với", "xin", "dùng", "hỗ", "trợ",
    "muốn", "khi", "cách", "thể", "cả", "lấy", "quận", "chi", "nhánh", "cơ", "sở", "sân", "hệ", "thống",
}


def _accented_words(text: str) -> set[str]:
    return {w for w in re.findall(r"\w+", (text or "").lower(), re.UNICODE) if len(w) >= 2} - _ACCENTED_STOP_WORDS


def _has_vietnamese_accents(text: str) -> bool:
    return any(ord(ch) > 127 for ch in (text or ""))


def _get_raw_docs_by_id() -> dict[str, dict[str, Any]]:
    global _RAW_DOCS_CACHE, _KB_VOCAB_CACHE, _KB_VOCAB_ACCENTED_CACHE
    if _RAW_DOCS_CACHE is None:
        docs: dict[str, dict[str, Any]] = {}
        vocab: set[str] = set()
        vocab_acc: set[str] = set()
        for doc in load_documents(POLICY_DIR):
            docs[doc["id"]] = doc
            if doc["id"] not in EXCLUDED_DOC_IDS:
                kw_list = doc.get("keywords") or []
                kw_text = " ".join(kw_list) if isinstance(kw_list, list) else str(kw_list)
                raw_blob = f"{doc.get('title', '')} {doc.get('question', '')} {doc.get('answer', '')} {kw_text}"
                vocab |= significant_words(normalize_words(raw_blob))
                vocab_acc |= _accented_words(raw_blob)
        _RAW_DOCS_CACHE = docs
        _KB_VOCAB_CACHE = vocab
        _KB_VOCAB_ACCENTED_CACHE = vocab_acc
    return _RAW_DOCS_CACHE


def _get_kb_vocab() -> set[str]:
    _get_raw_docs_by_id()
    return _KB_VOCAB_CACHE or set()


def _get_kb_vocab_accented() -> set[str]:
    _get_raw_docs_by_id()
    return _KB_VOCAB_ACCENTED_CACHE or set()


def is_live_data_query(message: str) -> bool:
    """Return True if the query asks for live court pricing, inventory, or slot availability."""
    norm = normalize_words(message or "")
    if not norm:
        return False
    if _LIVE_AVAILABILITY_RE.search(norm):
        return True
    # Dynamic pricing policy bounds or auxiliary rentals (shoes/racket/referee/parking) are policy FAQs
    has_aux_or_policy = bool(_AUX_RENTAL_OR_POLICY_PRICE_RE.search(norm))
    if _LIVE_COURT_PRICE_RE.search(norm) and not re.search(
        r"\b(?:bien do|gia dong|gia tran|dynamic pricing|chinh sach|quy dinh)\b", norm
    ):
        return True
    if _LIVE_HOW_MUCH_RE.search(norm) and _LIVE_SPORT_OR_TIME_RE.search(norm) and not has_aux_or_policy:
        return True
    if re.search(r"\b(?:co san|bao nhieu san)\s+(?:tennis|bong ro|bong da|cau long|pickleball)\b", norm):
        return True
    return False


def _has_unsupported_location(message: str) -> bool:
    norm = normalize_words(message or "")
    if _UNSUPPORTED_LOCATION_RE.search(norm):
        return True
    sites = set(SITE_REFERENCE.findall(norm))
    return any(site not in _KNOWN_SITES for site in sites)


def _extract_chunk_answer(chunk: dict[str, Any]) -> str:
    doc_id = str(chunk.get("doc_id") or "")
    raw_doc = _get_raw_docs_by_id().get(doc_id)
    if raw_doc and raw_doc.get("answer"):
        return str(raw_doc["answer"]).strip()
    content = str(chunk.get("content") or "").strip()
    marker = "Quy định & Giải đáp:"
    if marker in content:
        return content.split(marker, 1)[1].strip()
    return content


def _extract_numbers(text: str) -> set[str]:
    """Extract canonical numeric tokens (ignoring list numbering like '1.' or '(1)')."""
    cleaned = re.sub(r"(?:^|\n)\s*\d+[.)]\s+", " ", text or "")
    cleaned = re.sub(r"\(\d+\)", " ", cleaned)
    nums: set[str] = set()
    for m in re.finditer(r"\b(\d+(?:[.,]\d+)*)\s*(%|k|tr|trieu|nghin|ngan|d|đ|vnd|h|gio)?\b", cleaned.lower()):
        raw_num, unit = m.group(1), m.group(2) or ""
        if unit in ("k", "nghin", "ngan", "tr", "trieu"):
            mult = 1_000_000 if unit in ("tr", "trieu") else 1_000
            try:
                if re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+", raw_num):
                    val = int(re.sub(r"[.,]", "", raw_num)) * mult
                else:
                    val = int(round(float(raw_num.replace(",", ".")) * mult))
                nums.add(str(val))
            except ValueError:
                continue
        else:
            digits_only = re.sub(r"[.,]", "", raw_num)
            if digits_only.isdigit():
                nums.add(str(int(digits_only)))
    return nums


def _is_grounded_in_chunks(answer: str, chunks: list[dict[str, Any]], question: str) -> bool:
    """Verify LLM output did not hallucinate numbers, prices, or policies outside retrieved chunks."""
    if not answer or len(answer.strip()) < 15:
        return False
    norm_ans = normalize_words(answer)
    if "no match" in norm_ans or norm_ans.strip() == "no_match":
        return False

    source_blob = " ".join(
        f"{c.get('doc_title', '')} {c.get('content', '')} {_extract_chunk_answer(c)}"
        for c in chunks
    ) + " " + (question or "")
    allowed_nums = _extract_numbers(source_blob) | {"1", "2", "3"}
    ans_nums = _extract_numbers(answer)
    for num in ans_nums:
        if num not in allowed_nums:
            logger.warning("Hybrid RAG grounding guard rejected hallucinated number '%s'", num)
            return False
    return True


def _build_grounded_prompt(message: str, chunks: list[dict[str, Any]]) -> list[dict[str, str]]:
    context_lines = []
    for idx, chunk in enumerate(chunks, start=1):
        title = chunk.get("doc_title") or chunk.get("doc_id") or f"Chính sách {idx}"
        ans_text = _extract_chunk_answer(chunk)
        context_lines.append(f"[{idx}] {title}: {ans_text}")
    context_block = "\n".join(context_lines)

    system_prompt = (
        "Bạn là trợ lý giải đáp chính sách chính thức của hệ thống sân thể thao SPORTY.\n"
        "QUY TẮC BẮT BUỘC:\n"
        "1. Chỉ trả lời dựa trên TÀI LIỆU CHÍNH SÁCH bên dưới.\n"
        "2. TUYỆT ĐỐI KHÔNG tự bịa thêm con số, mức giá, phần trăm, thời gian hay điều kiện ngoài tài liệu.\n"
        "3. Nếu tài liệu bên dưới KHÔNG trả lời trực tiếp câu hỏi, chỉ trả về đúng chuỗi: NO_MATCH\n"
        "4. Trả lời tự nhiên, súc tích bằng tiếng Việt (2-4 câu), nêu rõ căn cứ chính sách."
    )
    user_prompt = (
        f"TÀI LIỆU CHÍNH SÁCH:\n{context_block}\n\n"
        f"CÂU HỎI KHÁCH HÀNG: {message}"
    )
    return [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_prompt},
    ]


def _rerank_and_filter_chunks(
    message: str,
    raw_results: list[dict[str, Any]],
    effective_branch_id: int | None,
    top_k: int = 3,
) -> list[dict[str, Any]]:
    norm_query = normalize_words(message)
    q_sig = significant_words(norm_query)
    q_domain = q_sig - _EXTRA_FILLER_WORDS
    raw_docs = _get_raw_docs_by_id()
    kb_vocab = _get_kb_vocab()
    oov_domain = {w for w in q_domain if w not in kb_vocab}
    use_accented = _has_vietnamese_accents(message)
    q_acc = _accented_words(message) if use_accented else set()
    kb_vocab_acc = _get_kb_vocab_accented() if use_accented else set()
    oov_acc = {w for w in q_acc if w not in kb_vocab_acc} if use_accented else set()
    effective_oov = oov_domain | {normalize_words(w) for w in oov_acc}
    oov_ratio = len(effective_oov) / max(1, len(q_acc if use_accented else q_domain)) if (q_acc or q_domain) else 0.0

    scored: list[dict[str, Any]] = []
    for item in raw_results:
        doc_id = str(item.get("doc_id") or "")
        if not doc_id or doc_id in EXCLUDED_DOC_IDS:
            continue

        doc_branch = int(item.get("branch_id") or 0)
        if doc_branch > 0:
            if effective_branch_id is not None and effective_branch_id > 0:
                if doc_branch != effective_branch_id:
                    continue
            else:
                if re.search(VENUE_HOURS_OR_PARKING, norm_query):
                    continue

        raw_doc = raw_docs.get(doc_id, {})
        kw_list = raw_doc.get("keywords") or []
        kw_text = " ".join(kw_list) if isinstance(kw_list, list) else str(kw_list)
        raw_doc_blob = (
            f"{item.get('doc_title', '')} {raw_doc.get('question', '')} "
            f"{item.get('content', '')} {kw_text}"
        )
        doc_blob = normalize_words(raw_doc_blob)
        doc_sig = significant_words(doc_blob)

        overlap_all = q_sig & doc_sig
        overlap_domain = q_domain & doc_sig
        uncovered_domain = q_domain - doc_sig
        sig_coverage = len(overlap_all) / max(1, len(q_sig))
        domain_coverage = len(overlap_domain) / max(1, len(q_domain)) if q_domain else sig_coverage
        uncovered_ratio = len(uncovered_domain) / max(1, len(q_domain)) if q_domain else 0.0

        uncovered_acc = (q_acc - _accented_words(raw_doc_blob)) if use_accented else set()
        uncovered_acc_ratio = len(uncovered_acc) / max(1, len(q_acc)) if q_acc else 0.0

        raw_cosine = float(item.get("cosine_similarity") or 0.0)
        base_score = float(item.get("score") or 0.0)
        kw_score = float(item.get("keyword_score") or 0.0)

        # Anti-hallucination gate calibrated on Vietnamese SBERT + KB vocabulary (accent-aware) + domain overlap
        if raw_cosine < 0.42:
            continue
        if raw_cosine < 0.50 and not (len(effective_oov) == 0 and domain_coverage >= 0.55):
            continue
        if len(q_sig) >= 2 and len(overlap_all) < 2:
            continue
        if q_domain and len(overlap_domain) == 0:
            continue
        if raw_cosine < 0.54 and (domain_coverage < 0.55 or len(effective_oov) > 0):
            continue
        if len(effective_oov) >= 1 and (
            (len(uncovered_domain) >= 2 and uncovered_ratio >= 0.25)
            or (use_accented and len(uncovered_acc) >= 3 and uncovered_acc_ratio >= 0.35)
        ):
            continue
        if len(effective_oov) >= 2 and (domain_coverage < 0.65 or raw_cosine < 0.72):
            continue
        if oov_ratio >= 0.30 and (domain_coverage < 0.55 or raw_cosine < 0.65):
            continue
        if domain_coverage < 0.45 and raw_cosine < 0.65:
            continue
        if domain_coverage < 0.35:
            continue

        branch_boost = 0.05 if (effective_branch_id and doc_branch == effective_branch_id) else 0.0
        rerank_score = round(
            0.55 * base_score + 0.25 * sig_coverage + 0.20 * max(kw_score, domain_coverage) + branch_boost,
            4,
        )
        if rerank_score < 0.60:
            continue

        enriched = dict(item)
        enriched["rerank_score"] = rerank_score
        enriched["sig_coverage"] = round(sig_coverage, 4)
        enriched["domain_coverage"] = round(domain_coverage, 4)
        scored.append(enriched)

    scored.sort(key=lambda x: (x["rerank_score"], x["cosine_similarity"]), reverse=True)
    # Deduplicate by doc_id while preserving order
    deduped: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    for item in scored:
        did = str(item.get("doc_id"))
        if did in seen_ids:
            continue
        seen_ids.add(did)
        deduped.append(item)
        if len(deduped) >= top_k:
            break
    return deduped


async def answer_policy_hybrid(
    message: str,
    *,
    branch_id: int | None = None,
    persona_role: str = "user",
    ollama_infer: Optional[Callable[..., Any]] = None,
) -> dict[str, Any]:
    """Answer SPORTY policy questions via Fast-Path -> Guard -> SemanticCache -> Hybrid ChromaDB RAG."""
    query_text = (message or "").strip()
    if not query_text:
        return {
            "answer": NO_MATCH,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": 0.0,
            "llm_ms": 0.0,
        }

    inferred_branch = infer_branch_id(query_text)
    effective_branch_id = inferred_branch or (int(branch_id) if branch_id else None)
    branch_scope_int = int(effective_branch_id or 0)
    branch_scope_str = str(effective_branch_id or "all")

    # Step 1: Live-data guard FIRST (never answer live court prices / availability from static FAQ/RAG)
    if is_live_data_query(query_text):
        return {
            "answer": LIVE_DATA_REDIRECT,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": 0.0,
            "llm_ms": 0.0,
        }

    # Step 2: Fast-path conservative lookup via booking_faq.policy_answer
    t_fast = time.perf_counter()
    faq_answer, faq_docs = policy_answer(query_text)
    if not faq_docs and effective_branch_id and inferred_branch is None and faq_answer != NO_MATCH:
        # User asked a branch-scoped question (e.g. hours/parking) while session already has branch_id
        hinted_label = _BRANCH_LABELS.get(effective_branch_id)
        if hinted_label:
            faq_answer, faq_docs = policy_answer(f"{query_text} {hinted_label}")
    fast_ms = round((time.perf_counter() - t_fast) * 1000.0, 2)

    if faq_docs:
        return {
            "answer": faq_answer,
            "citations": faq_docs,
            "source": "rag_extract",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": fast_ms,
            "llm_ms": 0.0,
        }

    # Explicit branch disambiguation needed (e.g., "Gửi xe máy có tốn phí không?" with no branch_id)
    if faq_answer != NO_MATCH:
        return {
            "answer": faq_answer,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": fast_ms,
            "llm_ms": 0.0,
        }

    # Unsupported location/branch guard (e.g. Quận 4, Hà Nội -> never hallucinate Q7/Q1/Thủ Đức)
    if _has_unsupported_location(query_text):
        return {
            "answer": NO_MATCH,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": fast_ms,
            "llm_ms": 0.0,
        }

    # Guard inverted/nonsense condition explicitly known to be unanswerable
    norm_q = normalize_words(query_text)
    if "chua bi tru tien" in norm_q and "xac nhan" in norm_q:
        return {
            "answer": NO_MATCH,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "BYPASS",
            "rag_retrieval_ms": fast_ms,
            "llm_ms": 0.0,
        }

    # Step 3: SemanticCache lookup (FAQ_POLICY route ONLY, Cosine >= 0.92, persona + branch scoped)
    cache_instance = None
    try:
        from app.router_cache.semantic_cache import SemanticCache

        cache_instance = SemanticCache.get_instance()
        is_hit, cached_payload, _sim, cache_ms = cache_instance.lookup(
            query=query_text,
            intent_route="FAQ_POLICY",
            persona_role=persona_role,
            branch_scope=branch_scope_int,
        )
        if is_hit and isinstance(cached_payload, dict):
            cached_answer = str(cached_payload.get("answer") or cached_payload.get("reply_message") or "").strip()
            cached_citations = cached_payload.get("citations") or []
            cached_scope = str(cached_payload.get("branch_scope") or "all")
            scope_ok = cached_scope == branch_scope_str or cached_scope == "all" or branch_scope_str == "all"
            if cached_answer and cached_answer != NO_MATCH and cached_citations and scope_ok:
                return {
                    "answer": cached_answer,
                    "citations": cached_citations,
                    "source": "rag_cache_hit",
                    "cache_status": "HIT",
                    "rag_retrieval_ms": round(float(cache_ms), 2),
                    "llm_ms": 0.0,
                }
    except Exception as exc:
        logger.warning("SemanticCache lookup failed (continuing to ChromaDB): %s", exc)

    # Step 4: ChromaDB Hybrid Retrieval (top_k=3 after excluding BRANCH_TENNIS_BASKETBALL & rerank)
    t_rag = time.perf_counter()
    chunks: list[dict[str, Any]] = []
    try:
        from app.rag_engine.retriever import SportyKnowledgeRetriever

        retriever = SportyKnowledgeRetriever.get_instance()
        search_fn = getattr(retriever, "retrieve", None) or retriever.search
        raw_results = search_fn(
            query=query_text,
            top_k=10,
            threshold=0.55,
            branch_id=effective_branch_id,
        )
        chunks = _rerank_and_filter_chunks(
            query_text,
            raw_results or [],
            effective_branch_id=effective_branch_id,
            top_k=3,
        )
    except Exception as exc:
        logger.error("ChromaDB retrieval failed in hybrid_policy_rag: %s", exc)
        chunks = []
    rag_ms = round((time.perf_counter() - t_rag) * 1000.0, 2)

    if not chunks:
        return {
            "answer": NO_MATCH,
            "citations": [],
            "source": "rag_no_match",
            "cache_status": "MISS",
            "rag_retrieval_ms": rag_ms,
            "llm_ms": 0.0,
        }

    # Build grounded citations (strictly from retrieved chunks)
    citations = [
        {
            "id": str(c.get("doc_id")),
            "title": str(c.get("doc_title") or c.get("doc_id")),
            "updated_at": c.get("updated_at"),
        }
        for c in chunks
    ]

    # Step 5: Grounded Synthesis via optional ollama_infer (with strict anti-hallucination fallback)
    llm_ms = 0.0
    final_answer: str | None = None
    if ollama_infer is not None:
        t_llm = time.perf_counter()
        try:
            prompt_messages = _build_grounded_prompt(query_text, chunks)
            raw_llm = ollama_infer(prompt_messages)
            if inspect.isawaitable(raw_llm):
                raw_llm = await raw_llm
            llm_text = str(raw_llm or "").strip()
            llm_ms = round((time.perf_counter() - t_llm) * 1000.0, 2)

            if normalize_words(llm_text).strip() in {"no match", "no_match"}:
                return {
                    "answer": NO_MATCH,
                    "citations": [],
                    "source": "rag_no_match",
                    "cache_status": "MISS",
                    "rag_retrieval_ms": rag_ms,
                    "llm_ms": llm_ms,
                }
            if _is_grounded_in_chunks(llm_text, chunks, query_text):
                final_answer = llm_text
        except Exception as exc:
            llm_ms = round((time.perf_counter() - t_llm) * 1000.0, 2)
            logger.warning("ollama_infer synthesis failed, using deterministic chunk fallback: %s", exc)

    if not final_answer:
        top_chunk = chunks[0]
        top_title = str(top_chunk.get("doc_title") or "").strip()
        top_ans = _extract_chunk_answer(top_chunk)
        final_answer = f"{top_ans} (Căn cứ: {top_title})" if top_title else top_ans

    # Store grounded answer in SemanticCache under FAQ_POLICY
    if cache_instance is not None:
        try:
            cache_instance.store(
                query=query_text,
                response_payload={
                    "reply_message": final_answer,
                    "answer": final_answer,
                    "citations": citations,
                    "branch_scope": branch_scope_str,
                    "source": "rag_hybrid",
                },
                intent_route="FAQ_POLICY",
                persona_role=persona_role,
                branch_scope=branch_scope_int,
            )
        except Exception as exc:
            logger.warning("SemanticCache store failed: %s", exc)

    return {
        "answer": final_answer,
        "citations": citations,
        "source": "rag_hybrid",
        "cache_status": "MISS",
        "rag_retrieval_ms": rag_ms,
        "llm_ms": llm_ms,
    }
