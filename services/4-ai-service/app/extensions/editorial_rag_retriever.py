"""
SPORTY - 100% Offline CPU Hybrid Editorial Local RAG Retriever (Stage 2/3)
File: services/4-ai-service/app/extensions/editorial_rag_retriever.py

Truy xuất tri thức chuyên môn 5 bộ môn thể thao 100% cục bộ trên CPU (< 15ms warm, 0% VRAM, 0% Internet):
- Nguồn tri thức hợp nhất (nạp sẵn & tiền tính toán ma trận TF-IDF trong RAM theo Singleton):
  1. `services/4-ai-service/data/editorial_knowledge_5sports.json` (65+ mảnh tri thức chuẩn 5 môn x 4 trụ cột).
  2. `services/4-ai-service/data/sports_entities_kb.json` (60+ thực thể CLB/giải đấu/kỹ thuật kèm verified_tactical_facts).
  3. `dbo.SportsNewsTopicQueue` `verified_facts` cục bộ (fallback im lặng không chặn nếu DB ngoại tuyến).
- Kiến trúc truy xuất lai (Hybrid CPU Retrieval):
  * Tổ hợp `scikit-learn` TF-IDF (`word` ngram 1..2 + `char_wb` ngram 3..5) chạy hoàn toàn trên RAM.
  * Điểm thưởng ưu tiên theo `sport_type`, khớp chính xác cụm `topic_tags` (có dấu + không dấu + tiếng Anh),
    và trọng số trụ cột danh mục (`category`).
  * Tuyệt đối tôn trọng `HF_HUB_OFFLINE=1` / `TRANSFORMERS_OFFLINE=1` và không bao giờ phát sinh tải mô hình từ Internet.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import linear_kernel

# Khóa chế độ ngoại tuyến tuyệt đối trước mọi tương tác thư viện ML cục bộ
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

from app.extensions.internal_event_harvester import normalize_sport_type
from app.extensions.sports_entity_normalizer import (
    expand_contextual_club_shorthands,
    is_mu_foot_technique_context,
    is_valid_quan_vot_tennis_context,
    load_sports_entities_kb,
)

logger = logging.getLogger("sporty_editorial_rag_retriever")

SERVICE_ROOT = Path(__file__).resolve().parents[2]
EDITORIAL_KB_5SPORTS_PATH = SERVICE_ROOT / "data" / "editorial_knowledge_5sports.json"

CORE_FIVE_SPORTS: Tuple[str, ...] = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
)

_VN_ACCENT_LOWER_TRANS = str.maketrans({
    "à": "a", "á": "a", "ả": "a", "ã": "a", "ạ": "a",
    "ă": "a", "ằ": "a", "ắ": "a", "ẳ": "a", "ẵ": "a", "ặ": "a",
    "â": "a", "ầ": "a", "ấ": "a", "ẩ": "a", "ẫ": "a", "ậ": "a",
    "è": "e", "é": "e", "ẻ": "e", "ẽ": "e", "ẹ": "e",
    "ê": "e", "ề": "e", "ế": "e", "ể": "e", "ễ": "e", "ệ": "e",
    "ì": "i", "í": "i", "ỉ": "i", "ĩ": "i", "ị": "i",
    "ò": "o", "ó": "o", "ỏ": "o", "õ": "o", "ọ": "o",
    "ô": "o", "ồ": "o", "ố": "o", "ổ": "o", "ỗ": "o", "ộ": "o",
    "ơ": "o", "ờ": "o", "ớ": "o", "ở": "o", "ỡ": "o", "ợ": "o",
    "ù": "u", "ú": "u", "ủ": "u", "ũ": "u", "ụ": "u",
    "ư": "u", "ừ": "u", "ứ": "u", "ử": "u", "ữ": "u", "ự": "u",
    "ỳ": "y", "ý": "y", "ỷ": "y", "ỹ": "y", "ỵ": "y",
    "đ": "d",
})
_EXTRA_DIACRITIC_RE = re.compile(r"[\u00c0-\u024f\u0300-\u036f\u1e00-\u1eff]")
_TOKEN_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)?")

DEFAULT_MIN_RELEVANCE_SCORE = 0.18
LOOKUP_MIN_RELEVANCE_SCORE = 0.24
GENERAL_EDITORIAL_MIN_RELEVANCE_SCORE = 0.36

_LOOKUP_INTENTS_SET: frozenset[str] = frozenset({
    "NEXT_FIXTURE",
    "LAST_RESULT",
    "FIXTURE_LIST",
    "STANDINGS",
    "HEAD_TO_HEAD",
    "INJURY_NEWS",
    "TRANSFER_NEWS",
    "PLAYER_FORM",
})

_GENERIC_SPORT_TAGS: frozenset[str] = frozenset({
    "bong da", "cau long", "pickleball", "tennis", "bong ro",
    "football", "soccer", "badminton", "basketball", "the thao", "the thao chung",
    "phong trao", "truyen cam hung",
})

_GENERIC_STOPWORDS: frozenset[str] = frozenset({
    "la", "va", "cua", "cho", "voi", "tai", "trong", "tren", "tu", "den", "de",
    "khi", "nao", "ai", "gi", "sao", "se", "da", "dang", "vua", "roi", "moi",
    "tiep", "theo", "sap", "toi", "nay", "qua", "truoc", "sau", "hay", "hoac",
    "khong", "co", "duoc", "bi", "nhung", "cac", "mot", "nhieu", "hon", "thu",
    "may", "bao", "nhieu", "gap", "dau", "tran", "vong", "tuan", "thang", "ngay",
    "hom", "dem", "sang", "chieu", "gio", "luc", "ve", "di", "o", "ra", "vao",
    "the", "thao", "bong", "cau", "long", "ro", "sporty", "bai", "viet", "tom",
    "tat", "dien", "bien", "tin", "tuc", "cap", "nhat", "moi", "nhat", "gan",
    "nguoi", "choi", "phong", "trao",
})

_AMBIGUOUS_2CHAR_TAGS: frozenset[str] = frozenset({"mu", "m.u", "mc"})
_GENERAL_NON_TOPIC_WORDS: frozenset[str] = _GENERIC_STOPWORDS | {"mon", "gioi", "hien", "buoi", "viet", "nam"}

_INSTEP_CHUNK_RE = re.compile(
    r"(?<![a-z0-9])(?:mu\s+ban\s+chan|sut\s+mu|mu\s+chinh\s+dien|xuong\s+mu|mu\s+chan|phan\s+mu|long\s+mu|chinh\s+dien\s+mu)(?![a-z0-9])",
    re.IGNORECASE,
)
_INSTEP_QUERY_RE = re.compile(
    r"(?<![a-z0-9])(?:mu\s+ban\s+chan|sut\s+mu|mu\s+chinh\s+dien|xuong\s+mu|mu\s+chan|phan\s+mu|long\s+mu|chinh\s+dien\s+mu|"
    r"dut\s+diem|cua\s+long|dat\s+long|chan\s+tru|khoa\s+co\s+chan|sut\s+bong)(?![a-z0-9])",
    re.IGNORECASE,
)

_AMATEUR_PRESSING_CHUNK_RE = re.compile(
    r"(?<![a-z0-9])(?:san\s*7|san\s*5|7v7|5v5|phong\s+trao|counter-?press|pressing|2-3-1|1-2-1|phan\s+vay\s+rap|co\s+nhan\s+tao|giay\s+dinh)(?![a-z0-9])",
    re.IGNORECASE,
)
_EXPLICIT_DRILL_OR_PRESSING_RE = re.compile(
    r"(?<![a-z0-9])(?:san\s*7|san\s*5|7v7|5v5|futsal|pressing|counter-?press|thoat\s+pressing|2-3-1|1-2-1|phui|phong\s+trao|ky\s+thuat|giay\s+dinh|chuyen\s+set|bo\s+nho)(?![a-z0-9])",
    re.IGNORECASE,
)

_NUTRITION_QUERY_RE = re.compile(
    r"(?<![a-z0-9])(?:dinh\s+duong|an\s+uong|bua\s+an|bu\s+nuoc|dien\s+giai|chong\s+chuot\s+rut|hydration)(?![a-z0-9])",
    re.IGNORECASE,
)
_FOOTWEAR_TURF_CHUNK_RE = re.compile(
    r"(?<![a-z0-9])(?:giay\s+dinh|tf\s+vs\s+ag|de\s+cao\s+su|co\s+nhan\s+tao|chan\s+thuong\s+khop|viet\s+vi|tinh\s+huong\s+co\s+dinh)(?![a-z0-9])",
    re.IGNORECASE,
)
_GEAR_CARE_QUERY_RE = re.compile(
    r"(?<![a-z0-9])(?:bao\s+quan\s+vot|ve\s+sinh\s+vot|lau\s+mat\s+vot|thay\s+quan\s+can|tui\s+dung\s+vot)(?![a-z0-9])",
    re.IGNORECASE,
)
_INJURY_WARMUP_CHUNK_RE = re.compile(
    r"(?<![a-z0-9])(?:khoi\s+dong|phong\s+tranh\s+chan\s+thuong|moi\s+co\s+tay|dau\s+khuyu\s+tay|pickleball\s+elbow|tennis\s+elbow|acl|hydration|bu\s+nuoc|dien\s+giai|court\s+scoring|dupr)(?![a-z0-9])",
    re.IGNORECASE,
)

_SPORT_QUERY_HINTS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("Pickleball", ("pickleball", "picklebal", "pickeball", "kitchen", "non-volley", "nvz", "two-bounce", "third shot", "dink", "paddle", "dupr", "16mm", "2.13m")),
    ("Cầu lông", ("cau long", "badminton", "bwf", "cang cuoc", "1.524m", "1.55m", "tham pvc", "bo phap", "chasse", "dap cau", "phong cau", "4u", "5u")),
    ("Tennis", ("tennis", "quan vot", "topspin", "serve & volley", "serve and volley", "tie-break", "tiebreak", "multifilament", "polyester", "tennis elbow", "atp", "grand slam", "acrylic", "baseline")),
    ("Bóng rổ", ("bong ro", "basketball", "fiba", "3x3", "5x5", "pick and roll", "zone defense", "2-3", "rebound", "layup", "shot clock", "12 giay", "21 diem", "nem ro", "nba")),
    ("Bóng đá", ("bong da", "da bong", "da banh", "bong phui", "da phui", "san co nhan tao", "football", "soccer", "futsal", "san 7", "san 5", "2-3-1", "pressing", "gegenpressing", "half-space", "dinh tf", "co nhan tao", "viet vi", "premier league", "champions league")),
)


def _fold_vn(text: str) -> str:
    if not text:
        return ""
    out = str(text).lower().translate(_VN_ACCENT_LOWER_TRANS)
    if _EXTRA_DIACRITIC_RE.search(out):
        norm = unicodedata.normalize("NFD", out)
        out = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn").replace("đ", "d")
    return re.sub(r"\s+", " ", out).strip()


def _clean_text(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _infer_sport_from_query(query: str, explicit_sport: Optional[str]) -> str:
    norm_explicit = normalize_sport_type(explicit_sport) if explicit_sport else "Thể thao chung"
    q_fold = _fold_vn(query)
    if q_fold:
        best_sport = ""
        best_hits = 0
        for sp, hints in _SPORT_QUERY_HINTS:
            hits = 0
            for h in hints:
                if h not in q_fold:
                    continue
                if sp == "Tennis" and h == "quan vot" and not is_valid_quan_vot_tennis_context(query):
                    continue
                hits += 1
            if hits > best_hits:
                best_hits = hits
                best_sport = sp
        if best_hits >= 1 and (norm_explicit == "Thể thao chung" or best_hits >= 2 or best_sport == norm_explicit):
            return best_sport
    return norm_explicit


def _tokenize_folded(folded_text: str) -> Set[str]:
    return {tok for tok in _TOKEN_RE.findall(folded_text) if len(tok) >= 2}


def _load_topic_queue_chunks_safe() -> List[Dict[str, Any]]:
    """
    Nạp bổ sung `verified_facts` từ bảng cục bộ `dbo.SportsNewsTopicQueue` (chạy 1 lần khi dựng index).
    An toàn tuyệt đối nếu MSSQL/SQLite chưa sẵn sàng (không bao giờ raise exception).
    """
    chunks: List[Dict[str, Any]] = []
    try:
        from app.database.connection import get_connection

        conn = get_connection()
        if not conn:
            return chunks
        try:
            with conn.cursor(as_dict=True) as cur:
                cur.execute(
                    """
                    SELECT TOP 80 id, sport_type, category, topic_title, angle_notes, verified_facts
                    FROM dbo.SportsNewsTopicQueue
                    WHERE ISNULL(is_active, 1) = 1
                      AND verified_facts IS NOT NULL
                      AND LEN(LTRIM(RTRIM(verified_facts))) > 15
                    ORDER BY priority DESC, id ASC
                    """
                )
                rows = cur.fetchall() or []
        finally:
            try:
                conn.close()
            except Exception:
                pass

        for row in rows:
            raw_vf = str(row.get("verified_facts") or "").strip()
            facts = [
                ln.strip().lstrip("-•*0123456789. ").strip()
                for ln in raw_vf.splitlines()
                if ln.strip().lstrip("-•* ").strip()
            ]
            if not facts:
                continue
            sp = normalize_sport_type(row.get("sport_type"))
            title = _clean_text(row.get("topic_title"))
            angle = _clean_text(row.get("angle_notes"))
            chunks.append({
                "chunk_id": f"topic_queue_{row.get('id')}",
                "sport_type": sp,
                "category": _clean_text(row.get("category") or "Cẩm nang kỹ thuật"),
                "topic_tags": [title, sp, _fold_vn(title)],
                "title": title,
                "verified_facts": facts[:5],
                "pro_journalist_terms": [],
                "practical_court_tip": "",
                "source_kind": "topic_queue_db",
                "search_extra": angle,
            })
    except Exception as exc:
        logger.debug("[EditorialLocalRAGRetriever] Bỏ qua dbo.SportsNewsTopicQueue (offline/unavailable): %s", exc)
    return chunks


class EditorialLocalRAGRetriever:
    """
    Bộ truy xuất tri thức chuyên môn 5 bộ môn 100% CPU nội bộ (Singleton, tiền tính ma trận TF-IDF trong RAM).
    Độ trễ ấm < 5–15ms, tiêu thụ 0 MiB VRAM GPU, 0 gói tin Internet.
    """

    _instance: Optional["EditorialLocalRAGRetriever"] = None
    _init_lock = threading.Lock()

    def __init__(
        self,
        kb_path: Optional[Path] = None,
        include_topic_queue_db: bool = True,
    ) -> None:
        self.kb_path = Path(kb_path) if kb_path else EDITORIAL_KB_5SPORTS_PATH
        self.include_topic_queue_db = include_topic_queue_db
        self._chunks: List[Dict[str, Any]] = []
        self._word_vectorizer: Optional[TfidfVectorizer] = None
        self._char_vectorizer: Optional[TfidfVectorizer] = None
        self._word_matrix: Any = None
        self._char_matrix: Any = None
        self._chunk_meta_folded: List[Dict[str, Any]] = []
        self._kb_chunk_count: int = 0
        self._build_index()

    @classmethod
    def get_instance(cls, force_reload: bool = False) -> "EditorialLocalRAGRetriever":
        if cls._instance is None or force_reload:
            with cls._init_lock:
                if cls._instance is None or force_reload:
                    cls._instance = cls()
        return cls._instance

    def _load_5sports_kb(self) -> List[Dict[str, Any]]:
        if not self.kb_path.is_file():
            logger.warning("[EditorialLocalRAGRetriever] Không tìm thấy kho tri thức: %s", self.kb_path)
            return []
        try:
            raw = json.loads(self.kb_path.read_text(encoding="utf-8"))
            items = raw.get("chunks") if isinstance(raw, dict) else (raw if isinstance(raw, list) else [])
            out: List[Dict[str, Any]] = []
            for item in items:
                if not isinstance(item, dict) or not item.get("chunk_id"):
                    continue
                out.append({
                    "chunk_id": str(item["chunk_id"]).strip(),
                    "sport_type": normalize_sport_type(item.get("sport_type")),
                    "category": _clean_text(item.get("category") or "Cẩm nang kỹ thuật"),
                    "topic_tags": [_clean_text(t) for t in (item.get("topic_tags") or []) if _clean_text(t)],
                    "title": _clean_text(item.get("title")),
                    "verified_facts": [_clean_text(f) for f in (item.get("verified_facts") or []) if _clean_text(f)],
                    "pro_journalist_terms": [_clean_text(t) for t in (item.get("pro_journalist_terms") or []) if _clean_text(t)],
                    "practical_court_tip": _clean_text(item.get("practical_court_tip")),
                    "source_kind": "editorial_5sports_kb",
                })
            return out
        except Exception as exc:
            logger.error("[EditorialLocalRAGRetriever] Lỗi đọc editorial_knowledge_5sports.json: %s", exc)
            return []

    def _load_entity_kb_chunks(self) -> List[Dict[str, Any]]:
        entities = load_sports_entities_kb()
        out: List[Dict[str, Any]] = []
        for ent in entities:
            facts = [_clean_text(f) for f in (ent.get("verified_tactical_facts") or []) if _clean_text(f)]
            if not facts:
                continue
            cname = _clean_text(ent.get("canonical_name"))
            sp = normalize_sport_type(ent.get("sport_type"))
            lsi = [_clean_text(k) for k in (ent.get("lsi_keywords") or []) if _clean_text(k)]
            aliases = [
                _clean_text(a)
                for a in (ent.get("valid_aliases") or [])
                if _clean_text(a) and _fold_vn(a) not in _AMBIGUOUS_2CHAR_TAGS
            ]
            tags = list(dict.fromkeys([cname] + aliases + lsi + [sp]))
            out.append({
                "chunk_id": f"entity_{ent.get('entity_id') or _fold_vn(cname).replace(' ', '_')}",
                "sport_type": sp,
                "category": "Chiến thuật & Thi đấu" if str(ent.get("entity_type") or "").upper() in ("CLUB", "LEAGUE") else "Kỹ thuật thực chiến",
                "topic_tags": tags,
                "entity_aliases_folded": list(dict.fromkeys([_fold_vn(cname)] + [_fold_vn(a) for a in aliases])),
                "title": f"Dữ kiện chuẩn thực thể {cname} ({sp})",
                "verified_facts": facts[:6],
                "pro_journalist_terms": lsi[:5],
                "practical_court_tip": "",
                "source_kind": "sports_entities_kb",
                "entity_type": str(ent.get("entity_type") or "").upper(),
                "canonical_folded": _fold_vn(cname),
            })
        return out

    def _build_index(self) -> None:
        t0 = time.perf_counter()
        kb_chunks = self._load_5sports_kb()
        self._kb_chunk_count = len(kb_chunks)
        entity_chunks = self._load_entity_kb_chunks()
        topic_chunks = _load_topic_queue_chunks_safe() if self.include_topic_queue_db else []

        all_chunks = kb_chunks + entity_chunks + topic_chunks
        self._chunks = all_chunks
        self._chunk_meta_folded = []

        word_docs: List[str] = []
        char_docs: List[str] = []

        for ch in all_chunks:
            title_f = _fold_vn(ch.get("title") or "")
            sport_f = _fold_vn(ch.get("sport_type") or "")
            cat_f = _fold_vn(ch.get("category") or "")
            tags_f = [_fold_vn(t) for t in (ch.get("topic_tags") or []) if _fold_vn(t)]
            facts_f = " ".join(_fold_vn(f) for f in (ch.get("verified_facts") or []))
            terms_f = " ".join(_fold_vn(t) for t in (ch.get("pro_journalist_terms") or []))
            extra_f = _fold_vn(ch.get("search_extra") or "")

            # Weight title & topic_tags more strongly in the TF-IDF representation
            tags_str = " ".join(tags_f)
            w_doc = " ".join(
                part for part in (
                    title_f, title_f,
                    tags_str, tags_str, tags_str,
                    sport_f, cat_f, terms_f, facts_f, extra_f,
                ) if part
            )
            c_doc = " ".join(part for part in (title_f, tags_str, sport_f, facts_f) if part)
            word_docs.append(w_doc or "sporty")
            char_docs.append(c_doc or "sporty")

            tag_tokens: Set[str] = set()
            for tg in tags_f:
                tag_tokens.update(_tokenize_folded(tg))
            title_tokens = _tokenize_folded(title_f)
            is_instep_chunk = bool(_INSTEP_CHUNK_RE.search(f"{title_f} {' '.join(tags_f)}"))
            cid_str = str(ch.get("chunk_id") or "")
            canon_f_meta = ch.get("canonical_folded") or ""
            is_amateur_or_pressing = bool(
                ch.get("source_kind") != "sports_entities_kb"
                and (
                    cid_str.startswith("topic_queue_")
                    or _AMATEUR_PRESSING_CHUNK_RE.search(f"{cid_str} {title_f} {' '.join(tags_f)}")
                )
            )
            is_generic_sport_entity = bool(
                ch.get("source_kind") == "sports_entities_kb" and canon_f_meta in _GENERIC_SPORT_TAGS
            )
            title_words_nfc = {w for w in re.findall(r"[a-zà-ỹ0-9]+(?:-[a-zà-ỹ0-9]+)?", str(ch.get("title") or "").lower()) if len(w) >= 2}
            for tg_raw in (ch.get("topic_tags") or []):
                title_words_nfc.update(w for w in re.findall(r"[a-zà-ỹ0-9]+(?:-[a-zà-ỹ0-9]+)?", str(tg_raw).lower()) if len(w) >= 2)
            self._chunk_meta_folded.append({
                "sport_type": ch.get("sport_type") or "Thể thao chung",
                "category_fold": cat_f,
                "tags_folded": tags_f,
                "tag_tokens": tag_tokens,
                "title_tokens": title_tokens,
                "title_words_nfc": title_words_nfc,
                "source_kind": ch.get("source_kind") or "editorial_5sports_kb",
                "entity_type": ch.get("entity_type") or "",
                "canonical_folded": canon_f_meta,
                "entity_aliases_folded": list(ch.get("entity_aliases_folded") or ([canon_f_meta] if canon_f_meta else [])),
                "is_instep_chunk": is_instep_chunk,
                "is_amateur_or_pressing": is_amateur_or_pressing,
                "is_generic_sport_entity": is_generic_sport_entity,
            })

        if all_chunks:
            self._word_vectorizer = TfidfVectorizer(
                ngram_range=(1, 2),
                sublinear_tf=True,
                lowercase=True,
                token_pattern=r"(?u)\b[a-z0-9][a-z0-9.\-]+\b",
            )
            self._word_matrix = self._word_vectorizer.fit_transform(word_docs)

            self._char_vectorizer = TfidfVectorizer(
                analyzer="char_wb",
                ngram_range=(3, 5),
                sublinear_tf=True,
                lowercase=True,
                max_features=12000,
            )
            self._char_matrix = self._char_vectorizer.fit_transform(char_docs)

        elapsed = (time.perf_counter() - t0) * 1000.0
        logger.info(
            "[EditorialLocalRAGRetriever] Indexed %d total chunks (5sports=%d, entities=%d, topic_queue=%d) in %.1fms CPU.",
            len(all_chunks),
            len(kb_chunks),
            len(entity_chunks),
            len(topic_chunks),
            elapsed,
        )

    @property
    def kb_chunk_count(self) -> int:
        return self._kb_chunk_count

    @property
    def total_chunk_count(self) -> int:
        return len(self._chunks)

    def retrieve(
        self,
        query: str,
        sport_type: Optional[str] = None,
        top_k: int = 4,
        category: Optional[str] = None,
        min_score: Optional[float] = None,
        intent: Optional[str] = None,
        entities: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """
        Truy xuất Top-K mảnh tri thức chuyên môn chính xác nhất (< 15ms CPU, 0% VRAM).
        - Áp ngưỡng điểm liên quan tối thiểu (`min_score`) + yêu cầu khớp thực thể/chủ đề thật sự
          (không còn trả dữ kiện lấp chỗ trống như mẹo đỡ bóng hay kích thước sân 7 cho câu hỏi tra cứu).
        - Với ý định tra cứu (`LOOKUP`), chỉ giữ mảnh thực thể khớp hoặc mảnh chiến thuật liên quan
          để phục vụ riêng mục "Điểm nóng chiến thuật".
        """
        t0 = time.perf_counter()
        top_k = max(1, min(10, int(top_k or 4)))
        intent_norm = str(intent or "").strip().upper()
        is_lookup_intent = intent_norm in _LOOKUP_INTENTS_SET
        raw_q_fold = _fold_vn(query)
        has_instep_query = is_mu_foot_technique_context(query) or bool(_INSTEP_QUERY_RE.search(raw_q_fold))
        effective_query = (
            query
            if has_instep_query
            else expand_contextual_club_shorthands(
                query,
                sport_type=sport_type,
                intent=intent_norm,
                entities=entities,
            )
        )
        resolved_sport = _infer_sport_from_query(effective_query, sport_type)
        q_fold = _fold_vn(effective_query)
        q_tokens = _tokenize_folded(q_fold)
        meaningful_q_tokens = q_tokens - _GENERIC_STOPWORDS
        cat_fold = _fold_vn(category or "")
        entity_folded_set: Set[str] = {
            _fold_vn(e)
            for e in (entities or [])
            if _fold_vn(e) and len(_fold_vn(e)) >= 2 and _fold_vn(e) not in _GENERIC_SPORT_TAGS
        }
        q_words_nfc = {w for w in re.findall(r"[a-zà-ỹ0-9]+(?:-[a-zà-ỹ0-9]+)?", effective_query.lower()) if len(w) >= 2}
        has_q_diacritics = any(ord(c) > 127 for c in effective_query)
        is_club_story = intent_norm == "CLUB_STORY"
        is_club_tactical_intent = intent_norm in ("TACTICAL_PREVIEW", "MATCH_RECAP", "CLUB_STORY") and bool(entity_folded_set)
        is_general_editorial = (intent_norm == "GENERAL_EDITORIAL") or (
            resolved_sport not in CORE_FIVE_SPORTS and not is_lookup_intent and not is_club_tactical_intent
        )
        is_gear_health = intent_norm == "GEAR_AND_HEALTH"
        is_nutrition_query = is_gear_health and bool(_NUTRITION_QUERY_RE.search(q_fold)) and not bool(
            re.search(r"\b(?:giay|vot|day\s+cuoc|cang\s+cuoc|khoi\s+dong)\b", q_fold)
        )
        is_gear_care_query = is_gear_health and bool(_GEAR_CARE_QUERY_RE.search(q_fold)) and not bool(
            re.search(r"\b(?:moi\s+co\s+tay|khuyu\s+tay|chan\s+thuong|khoi\s+dong)\b", q_fold)
        )
        has_explicit_drill_or_pressing = bool(_EXPLICIT_DRILL_OR_PRESSING_RE.search(q_fold))
        spec_q_tokens = (meaningful_q_tokens - _GENERAL_NON_TOPIC_WORDS) or meaningful_q_tokens
        default_min_sc = (
            LOOKUP_MIN_RELEVANCE_SCORE
            if is_lookup_intent
            else (GENERAL_EDITORIAL_MIN_RELEVANCE_SCORE if is_general_editorial else DEFAULT_MIN_RELEVANCE_SCORE)
        )
        effective_min_score = float(min_score if min_score is not None else default_min_sc)

        if not self._chunks or self._word_vectorizer is None or self._char_vectorizer is None:
            return {
                "query": query,
                "sport_type": resolved_sport,
                "matched_facts": [],
                "pro_journalist_terms": [],
                "suggested_court_tip": "",
                "matched_chunks": [],
                "matched_rag_count": 0,
                "matched_chunk_count": 0,
                "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            }

        # Vectorize the actual query terms (do not dilute with generic sport name when query has terms)
        query_for_vec = q_fold if q_fold else (_fold_vn(resolved_sport) if resolved_sport != "Thể thao chung" else "the thao")
        q_word_vec = self._word_vectorizer.transform([query_for_vec])
        q_char_vec = self._char_vectorizer.transform([query_for_vec])

        word_sims = linear_kernel(q_word_vec, self._word_matrix).ravel()
        char_sims = linear_kernel(q_char_vec, self._char_matrix).ravel()

        scores = 0.54 * word_sims + 0.28 * char_sims

        # Apply sport affinity, specific topic_tags/entity hits, category boost, and source authority weights
        source_weights = {
            "editorial_5sports_kb": 1.28,
            "sports_entities_kb": 0.80,
            "topic_queue_db": 0.72,
        }
        adjusted = np.zeros(len(self._chunks), dtype=np.float64)
        eligible = np.zeros(len(self._chunks), dtype=bool)

        for idx, meta in enumerate(self._chunk_meta_folded):
            # Strict homonym guard: NEVER let short "mu" pull instep-shooting chunks unless query is about foot/shooting technique
            if meta.get("is_instep_chunk") and not has_instep_query:
                eligible[idx] = False
                adjusted[idx] = 0.0
                continue

            w_sim = float(word_sims[idx])
            base = float(scores[idx])

            # Check entity match (CLUB/LEAGUE/entity canonical name or valid aliases mentioned in query or entities list)
            canon_f = meta["canonical_folded"]
            ent_aliases_f = meta.get("entity_aliases_folded") or []
            entity_hit = False
            if meta["source_kind"] == "sports_entities_kb" and canon_f and canon_f not in _GENERIC_SPORT_TAGS:
                if canon_f == "doi tuyen viet nam" and any("nu " in ef or "u23" in ef or "u22" in ef for ef in entity_folded_set):
                    entity_hit = canon_f in entity_folded_set
                elif (len(canon_f) >= 3 and canon_f in q_fold) or canon_f in entity_folded_set:
                    entity_hit = True
                elif entity_folded_set and any(ef in ent_aliases_f for ef in entity_folded_set):
                    entity_hit = True
                elif meta["entity_type"] in ("CLUB", "LEAGUE") and not entity_folded_set and any(
                    len(tg) >= 3 and tg not in _GENERIC_SPORT_TAGS and tg in q_fold
                    for tg in ent_aliases_f
                ):
                    entity_hit = True
            elif entity_folded_set:
                if any(
                    len(ef) >= 3 and (ef in meta["tags_folded"] or ef in meta["title_tokens"])
                    for ef in entity_folded_set
                ):
                    entity_hit = True

            # Exact tag substring hits (excluding bare sport name tags from counting as specific topic hits)
            tag_phrase_bonus = 0.0
            specific_phrase_hits = 0
            if q_fold:
                phrase_hits = 0
                for tg in meta["tags_folded"]:
                    if len(tg) >= 3 and tg in q_fold:
                        if tg in _GENERIC_SPORT_TAGS:
                            continue
                        specific_phrase_hits += 1
                        if " " in tg or len(tg) >= 6:
                            phrase_hits += 2
                        else:
                            phrase_hits += 1
                tag_phrase_bonus = min(0.65, phrase_hits * 0.14)

            tok_bonus = 0.0
            specific_tag_overlap = 0
            specific_title_overlap = 0
            if meaningful_q_tokens:
                specific_tag_overlap = len(meaningful_q_tokens & (meta["tag_tokens"] - _GENERIC_STOPWORDS))
                specific_title_overlap = len(meaningful_q_tokens & (meta["title_tokens"] - _GENERIC_STOPWORDS))
                tok_bonus = min(0.32, specific_tag_overlap * 0.06 + specific_title_overlap * 0.07)

            topic_hit = (
                specific_phrase_hits >= 1
                or specific_tag_overlap >= 1
                or specific_title_overlap >= 1
                or w_sim >= 0.15
            )

            src_weight = source_weights.get(meta["source_kind"], 1.0)
            # Only let CLUB/LEAGUE entity chunks rank high when that club/league is actually mentioned
            if meta["source_kind"] == "sports_entities_kb" and meta["entity_type"] in ("CLUB", "LEAGUE"):
                if entity_hit:
                    src_weight = 1.40
                else:
                    src_weight = 0.20

            content_match = base + tag_phrase_bonus + tok_bonus
            sc = content_match * src_weight

            # Sport filtering / boosting — NEVER grant free +0.25 to unrelated 0-match filler chunks!
            ch_sport = meta["sport_type"]
            if resolved_sport != "Thể thao chung":
                if ch_sport == resolved_sport:
                    if entity_hit or topic_hit or content_match >= 0.12:
                        sc += 0.25
                elif ch_sport == "Thể thao chung" and (entity_hit or specific_phrase_hits >= 1):
                    sc *= 0.95
                else:
                    sc *= 0.12

            if cat_fold and meta["category_fold"] and (entity_hit or topic_hit):
                if cat_fold in meta["category_fold"] or meta["category_fold"] in cat_fold:
                    sc += 0.08

            # Eligibility gate: require genuine entity/topic relevance & respect lookup tactical scoping
            if is_lookup_intent:
                is_tactical_cat = "chien thuat" in meta["category_fold"]
                if meta["source_kind"] == "sports_entities_kb":
                    is_allowed = entity_hit and sc >= effective_min_score
                elif is_tactical_cat:
                    is_allowed = (entity_hit or (topic_hit and content_match >= 0.16)) and sc >= effective_min_score
                else:
                    # Lookup intents must NEVER pull general technique/gear/pitch-size filler chunks
                    is_allowed = False
            elif is_club_story or is_club_tactical_intent:
                if (meta.get("is_amateur_or_pressing") or meta.get("is_generic_sport_entity")) and not has_explicit_drill_or_pressing:
                    is_allowed = False
                elif meta["source_kind"] == "sports_entities_kb":
                    if meta["entity_type"] in ("CLUB", "LEAGUE") or is_club_story:
                        is_allowed = entity_hit and sc >= effective_min_score
                    else:
                        is_allowed = (entity_hit or topic_hit) and sc >= effective_min_score
                elif is_club_story:
                    is_allowed = (entity_hit or specific_phrase_hits >= 1) and sc >= effective_min_score
                elif "chien thuat" in meta["category_fold"]:
                    is_allowed = (entity_hit or topic_hit) and sc >= effective_min_score
                else:
                    # Club-focused tactical/recap prompts must NOT pull unrelated gear/community chunks via generic words
                    is_allowed = (entity_hit or specific_phrase_hits >= 1 or w_sim >= 0.20) and sc >= effective_min_score
            elif is_nutrition_query:
                ch_text_f = f"{' '.join(meta['tags_folded'])} {' '.join(meta['title_tokens'])}"
                if _FOOTWEAR_TURF_CHUNK_RE.search(ch_text_f) or ("chien thuat" in meta["category_fold"]):
                    is_allowed = False
                else:
                    is_allowed = (entity_hit or specific_phrase_hits >= 1 or specific_tag_overlap >= 1 or w_sim >= 0.14) and sc >= effective_min_score
            elif is_gear_care_query:
                ch_text_f = f"{' '.join(meta['tags_folded'])} {' '.join(meta['title_tokens'])}"
                if _INJURY_WARMUP_CHUNK_RE.search(ch_text_f):
                    is_allowed = False
                else:
                    is_allowed = (entity_hit or specific_phrase_hits >= 1 or specific_tag_overlap >= 1 or w_sim >= 0.15) and sc >= effective_min_score
            elif is_general_editorial:
                if meta.get("is_generic_sport_entity"):
                    is_allowed = False
                elif meta["source_kind"] == "sports_entities_kb":
                    is_allowed = entity_hit and sc >= effective_min_score
                else:
                    spec_tokens_matched = spec_q_tokens & ((meta["title_tokens"] | meta["tag_tokens"]) - _GENERIC_STOPWORDS)
                    if has_q_diacritics and spec_tokens_matched:
                        # Prevent diacritic-collapsed homonym collisions ("lịch sử" != "lịch sự")
                        chunk_nfc = meta.get("title_words_nfc") or set()
                        verified_tokens = {
                            t for t in spec_tokens_matched
                            if any(_fold_vn(qw) == t and qw in chunk_nfc for qw in q_words_nfc)
                        }
                        spec_overlap = len(verified_tokens)
                    else:
                        spec_overlap = len(spec_tokens_matched)
                    is_allowed = (entity_hit or specific_phrase_hits >= 1 or spec_overlap >= 2) and sc >= effective_min_score
            else:
                is_allowed = (entity_hit or topic_hit) and sc >= effective_min_score

            eligible[idx] = is_allowed
            adjusted[idx] = sc

        # Rank indices descending
        ranked_indices = np.argsort(-adjusted)

        selected_chunks: List[Dict[str, Any]] = []
        seen_chunk_ids: Set[str] = set()
        for idx_np in ranked_indices:
            idx = int(idx_np)
            if not eligible[idx]:
                continue
            sc = float(adjusted[idx])
            if sc < effective_min_score:
                break
            ch = self._chunks[idx]
            if resolved_sport != "Thể thao chung" and ch["sport_type"] != resolved_sport and len(selected_chunks) >= 1:
                continue
            cid = ch["chunk_id"]
            if cid in seen_chunk_ids:
                continue
            seen_chunk_ids.add(cid)
            selected_chunks.append({
                "chunk_id": cid,
                "sport_type": ch["sport_type"],
                "category": ch["category"],
                "title": ch["title"],
                "verified_facts": list(ch["verified_facts"]),
                "pro_journalist_terms": list(ch["pro_journalist_terms"]),
                "practical_court_tip": ch.get("practical_court_tip") or "",
                "source_kind": ch.get("source_kind") or "editorial_5sports_kb",
                "score": round(sc, 4),
            })
            if len(selected_chunks) >= top_k:
                break

        # Aggregate deduplicated facts, pro_journalist_terms, and best suggested_court_tip
        matched_facts: List[str] = []
        seen_facts: Set[str] = set()
        pro_terms: List[str] = []
        seen_terms: Set[str] = set()
        suggested_tip = ""

        for ch in selected_chunks:
            if not suggested_tip and ch.get("practical_court_tip"):
                suggested_tip = ch["practical_court_tip"]
            for f in ch.get("verified_facts") or []:
                fk = _fold_vn(f)
                if fk and fk not in seen_facts:
                    seen_facts.add(fk)
                    matched_facts.append(f)
            for term in ch.get("pro_journalist_terms") or []:
                tk = _fold_vn(term)
                if tk and tk not in seen_terms:
                    seen_terms.add(tk)
                    pro_terms.append(term)

        fact_cap = 5 if (is_club_story or (is_club_tactical_intent and not has_explicit_drill_or_pressing)) else 12
        capped_facts = matched_facts[:fact_cap]
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "query": query,
            "sport_type": resolved_sport,
            "matched_facts": capped_facts,
            "pro_journalist_terms": pro_terms[:10],
            "suggested_court_tip": suggested_tip,
            "matched_chunks": selected_chunks,
            "matched_rag_count": len(capped_facts),
            "matched_chunk_count": len(selected_chunks),
            "elapsed_ms": elapsed_ms,
        }


def retrieve_grounding_knowledge(
    query: str,
    sport_type: Optional[str] = None,
    top_k: int = 4,
    category: Optional[str] = None,
    min_score: Optional[float] = None,
    intent: Optional[str] = None,
    entities: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """
    Hàm xuất chuẩn truy xuất Local RAG 5 bộ môn 100% trên CPU (< 15ms warm, 0% VRAM).
    Trả về `{ matched_facts, pro_journalist_terms, suggested_court_tip, matched_chunks, matched_rag_count, elapsed_ms }`.
    """
    retriever = EditorialLocalRAGRetriever.get_instance()
    return retriever.retrieve(
        query=query,
        sport_type=sport_type,
        top_k=top_k,
        category=category,
        min_score=min_score,
        intent=intent,
        entities=entities,
    )


__all__ = [
    "EDITORIAL_KB_5SPORTS_PATH",
    "DEFAULT_MIN_RELEVANCE_SCORE",
    "LOOKUP_MIN_RELEVANCE_SCORE",
    "EditorialLocalRAGRetriever",
    "retrieve_grounding_knowledge",
]
