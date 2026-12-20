"""
SPORTY - Local AI Editorial Article Generator v2.0 (Phase 2 Deep Hardening)
File: services/4-ai-service/app/extensions/local_article_generator.py

Sáng tác bài báo thể thao tiếng Việt gốc 100% nội bộ qua Ollama Local:
- 4 nguồn gốc thuần AI (`PURE_AI_ORIGIN_TYPES` / `VALID_ORIGIN_TYPES`):
  `AI_EVENT`, `AI_TOPIC`, `AI_COMMUNITY_DIGEST`, `AI_EVENT_BRIEF`.
- Persona chuyên biệt `sporty-editorial-writer:latest` (kế thừa chung GGUF với Chatbot, 0 MB VRAM swap),
  tự động fallback về `ollama_client.model` kèm System Prompt nhà báo khi alias chưa có.
- Khóa GPU lịch sự (`_article_gen_lock`): CHỈ giữ khóa trong đúng 1 lời gọi Ollama đơn lẻ,
  nhả khóa ngay trước cổng kiểm duyệt / Pillow và `await asyncio.sleep(2.0)` trước khi retry (tối đa 2 lần).
- Cổng Kiểm Duyệt Tự Động 5 Tầng (`evaluate_article_quality_gate` & `compute_semantic_similarity_and_fingerprint`):
  * G1: Mật độ dấu tiếng Việt + chặn CJK / Cyrillic / `\\ufffd` / câu bỏ lửng + kiểm tra cấu trúc.
  * G2: Chặn rò rỉ giọng Chatbot Đặt sân, trích dẫn/URL báo ngoài, từ khóa cá độ/spam.
  * G3: Trích xuất & đối chiếu claim rủi ro cao (tiền VNĐ, %, mã voucher, SĐT, ngày cụ thể, tỷ số, thông số chuẩn)
        với `fact_sheet` / `verified_facts` -> gắn `UNGROUNDED_NUMERIC_CLAIM` trong `critical_errors`.
  * G4: Khử trùng lặp ngữ nghĩa trên CPU (`char_wb (3,5)` + word `(1,2)` TF-IDF, `< 5ms`) với 50 bài gần nhất
        -> gắn `SEMANTIC_DUPLICATE_DETECTED` khi `similarity_score >= 0.72` hoặc `title_similarity >= 0.80`.
  * G5: Điểm chất lượng 5 thành phần (`25 + 20 + 20 + 20 + 15 = 100`) & quyết định `auto_publish_eligible` / `recommended_status`.
"""

from __future__ import annotations

import asyncio
import difflib
import logging
import math
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple, Union

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.booking_agent.ollama_client import ollama_client
from app.extensions.internal_event_harvester import (
    EDITORIAL_CATEGORIES,
    assert_internal_only_url,
    normalize_category,
    normalize_sport_type,
    sanitize_internal_cta_url,
)
from app.extensions.sports_entity_normalizer import (
    EDITORIAL_MODE_EVERGREEN,
    EDITORIAL_MODE_TACTICAL,
    EDITORIAL_MODE_TODAY,
    EDITORIAL_MODE_USER_FACT,
    _FUZZY_SAFELIST,
    get_default_cta_for_sport,
    get_kb_canonical_vocab,
    get_kb_latin_canonical_words,
    get_kb_strict_typo_map,
)
from app.extensions.veteran_journalist_persona import (
    LOOKUP_INTENTS,
    SPORT_JOURNALIST_LEXICON,
    build_section_journalist_system_prompt,
    build_veteran_journalist_system_prompt,
    get_intent_editorial_rules,
)

logger = logging.getLogger("sporty_local_article_generator")

# Khóa tuần tự cấp module bảo đảm tại mọi thời điểm chỉ có tối đa 1 lời gọi Ollama viết bài dài
_article_gen_lock = asyncio.Lock()

# Stage 4 Progress Registry (keyed by request_id, bounded to 200 entries)
_PROGRESS_REGISTRY: Dict[str, Dict[str, Any]] = {}
_PROGRESS_MAX_ENTRIES = 200

_PROGRESS_STAGE_LABELS: Dict[str, str] = {
    "OUTLINE": "Đang lập dàn ý…",
    "SECTION": "Đang viết mục {section_index}/{total_sections}…",
    "COURT_TIP": "Đang viết mẹo ra sân…",
    "AUDIT": "Đang kiểm định chất lượng…",
    "DONE": "Hoàn tất bản thảo",
}


def _copy_partial_sections(items: Any) -> List[Dict[str, str]]:
    """Sao chép an toàn danh sách các mục H2 đang sinh dần cho progress polling."""
    if not isinstance(items, (list, tuple)):
        return []
    copied: List[Dict[str, str]] = []
    for item in items[:10]:
        if isinstance(item, dict):
            copied.append({
                "heading": str(item.get("heading") or item.get("title") or "")[:140],
                "body": str(item.get("body") or item.get("content") or "")[:4000],
            })
    return copied


def report_progress(request_id: Optional[str], state: Dict[str, Any]) -> None:
    """Cập nhật trạng thái tiến trình sinh bài theo từng mục cho `request_id` (Contract C + live partial preview)."""
    rid = str(request_id or "").strip()
    if not rid:
        return
    prev = _PROGRESS_REGISTRY.get(rid) if isinstance(_PROGRESS_REGISTRY.get(rid), dict) else {}
    stage = str(state.get("stage") or "OUTLINE").strip().upper()
    if stage not in _PROGRESS_STAGE_LABELS:
        stage = "OUTLINE"
    sec_idx = int(state.get("section_index") or 0)
    total_sec = int(state.get("total_sections") or 0)
    msg = str(state.get("message") or "").strip()
    if not msg:
        tpl = _PROGRESS_STAGE_LABELS[stage]
        msg = tpl.format(section_index=sec_idx, total_sections=max(1, total_sec))

    if "partial_title" in state and state.get("partial_title") is not None:
        partial_title = " ".join(str(state.get("partial_title") or "").split())[:140]
    else:
        partial_title = str(prev.get("partial_title") or "")

    if "partial_summary_bullets" in state and isinstance(state.get("partial_summary_bullets"), (list, tuple)):
        partial_bullets = [
            " ".join(str(b or "").split())[:360]
            for b in state["partial_summary_bullets"]
            if str(b or "").strip()
        ][:3]
    else:
        partial_bullets = list(prev.get("partial_summary_bullets") or [])

    if "partial_sections" in state and isinstance(state.get("partial_sections"), (list, tuple)):
        partial_sections = _copy_partial_sections(state["partial_sections"])
    else:
        partial_sections = _copy_partial_sections(prev.get("partial_sections"))

    if len(_PROGRESS_REGISTRY) >= _PROGRESS_MAX_ENTRIES and rid not in _PROGRESS_REGISTRY:
        oldest_key = min(_PROGRESS_REGISTRY.keys(), key=lambda k: float(_PROGRESS_REGISTRY[k].get("updated_at") or 0.0))
        _PROGRESS_REGISTRY.pop(oldest_key, None)
    _PROGRESS_REGISTRY[rid] = {
        "request_id": rid,
        "stage": stage,
        "section_index": sec_idx,
        "total_sections": total_sec,
        "message": msg,
        "updated_at": round(time.time(), 3),
        "partial_title": partial_title,
        "partial_summary_bullets": partial_bullets,
        "partial_sections": partial_sections,
    }


def get_progress(request_id: Optional[str]) -> Optional[Dict[str, Any]]:
    """Đọc trạng thái tiến trình sinh bài của `request_id` (trả bản sao cô lập an toàn, None nếu không có)."""
    rid = str(request_id or "").strip()
    if not rid or rid not in _PROGRESS_REGISTRY:
        return None
    snap = _PROGRESS_REGISTRY[rid]
    return {
        **snap,
        "partial_summary_bullets": list(snap.get("partial_summary_bullets") or []),
        "partial_sections": _copy_partial_sections(snap.get("partial_sections")),
    }

DEFAULT_EDITORIAL_MODEL = "sporty-editorial-writer:latest"
DEFAULT_AUTHOR_LABEL = "Ban Biên Tập SPORTY"
SEMANTIC_DEDUP_THRESHOLD = 0.72
TITLE_DEDUP_THRESHOLD = 0.80

PURE_AI_ORIGIN_TYPES: List[str] = [
    "AI_EVENT",
    "AI_TOPIC",
    "AI_COMMUNITY_DIGEST",
    "AI_EVENT_BRIEF",
]
SELF_CREATED_ORIGIN_TYPES: List[str] = [
    "ADMIN_MANUAL",
    "AI_EVENT",
    "AI_TOPIC",
    "AI_COMMUNITY_DIGEST",
    "AI_EVENT_BRIEF",
]
VALID_ORIGIN_TYPES: Tuple[str, ...] = tuple(SELF_CREATED_ORIGIN_TYPES)
VALID_MODES: Tuple[str, ...] = tuple(PURE_AI_ORIGIN_TYPES)
VALID_TONES: Tuple[str, ...] = ("magazine", "hype", "beginner")
VALID_LENGTHS: Tuple[str, ...] = ("short", "standard", "deep")

TONE_INSTRUCTIONS: Dict[str, str] = {
    "magazine": (
        "Văn phong Tạp chí Thể thao chuyên nghiệp, sâu sắc, khách quan, mạch lạc như ấn phẩm biên tập chuyên đề; "
        "dùng câu văn sắc nét, giàu tính phân tích và truyền cảm hứng rèn luyện."
    ),
    "hype": (
        "Văn phong sôi động, giàu năng lượng trước giờ G sự kiện, khích lệ tinh thần thi đấu và kết nối cộng đồng; "
        "vẫn giữ chuẩn mực báo chí văn minh, tuyệt đối không phóng đại sai sự thật."
    ),
    "beginner": (
        "Văn phong Cẩm nang gần gũi, dễ hiểu, trực quan dành cho người mới bắt đầu hoặc người chơi phong trào; "
        "giải thích rõ ràng từng bước thực hành an toàn và dễ áp dụng ngay trên sân."
    ),
}

# Locked Local Ollama decoding defaults for natural Vietnamese journalism (RTX 3050 Ti 4GB VRAM)
EDITORIAL_DECODING_OPTIONS: Dict[str, Any] = {
    "temperature": 0.32,
    "top_p": 0.85,
    "top_k": 30,
    "repeat_penalty": 1.18,
    "num_predict": 1450,
}

LENGTH_CONFIG: Dict[str, Dict[str, Any]] = {
    "short": {
        "num_predict": 1024,
        "section_count": 3,
        "section_words": "90-120",
        "section_min_words": 80,
        "section_target_words": 105,
        "total_words": "300-420",
        "min_words": 100,
    },
    "standard": {
        "num_predict": 1450,
        "section_count": 4,
        "section_words": "120-170",
        "section_min_words": 120,
        "section_target_words": 150,
        "total_words": "500-700",
        "min_words": 450,
    },
    "deep": {
        "num_predict": 1450,
        "section_count": 5,
        "section_words": "150-190",
        "section_min_words": 150,
        "section_target_words": 170,
        "total_words": "750-950",
        "min_words": 700,
    },
}

DEFAULT_SPORT_CTAS: Dict[str, Tuple[str, str]] = {
    "Bóng đá": ("/fields?sport=football", "Đặt sân Bóng đá SPORTY ngay"),
    "Cầu lông": ("/fields?sport=badminton", "Đặt sân Cầu lông SPORTY ngay"),
    "Pickleball": ("/fields?sport=pickleball", "Đặt sân Pickleball SPORTY ngay"),
    "Tennis": ("/fields?sport=tennis", "Đặt sân Tennis SPORTY ngay"),
    "Bóng rổ": ("/fields?sport=basketball", "Đặt sân Bóng rổ SPORTY ngay"),
    "Thể thao chung": ("/fields", "Khám phá & đặt sân thể thao SPORTY"),
}

# Banned fabricated Sino-Vietnamese LLM compounds & robotic calques (longest-first deterministic cleanup)
BANNED_CLICHES: Dict[str, str] = {
    "ghi bàn từ các vị trí không thường trực": "dứt điểm bất ngờ từ tuyến hai",
    "các vị trí không thường trực": "các mũi nhọn băng lên từ tuyến hai",
    "vị trí không thường trực": "các mũi nhọn băng lên từ tuyến hai",
    "đội hình đáng ngưỡng chấp": "chiều sâu đội hình giàu sức cạnh tranh",
    "bữa tiệc bóng đá thực sự": "màn so tài giàu cảm xúc",
    "bữa tiệc thể thao đáng nhớ": "cuộc tranh tài giàu dấu ấn chuyên môn",
    "cuộc so đấu chiến thắng": "bản lĩnh định đoạt chiến thắng",
    "so đấu chiến thắng": "định đoạt chiến thắng",
    "đáng ngưỡng chấp": "giàu sức cạnh tranh",
    "cuộc so đấu": "cuộc so tài",
    "ngưỡng chấp": "tranh chấp quyết liệt",
    "kịch trạng": "thế trận kịch tính",
    "so đấu": "so tài",
}

# Overused editorial clichés capped to <= 1 occurrence across an entire article
OVERUSED_CLICHE_CAP: Dict[str, Tuple[str, ...]] = {
    "bữa tiệc thể thao": ("màn tranh tài hấp dẫn", "cuộc so tài sôi nổi", "nhịp thi đấu giàu cảm xúc"),
    "bữa tiệc bóng đá": ("màn so tài giàu tốc độ", "cuộc đối đầu chặt chẽ", "trận đấu giàu chất chiến thuật"),
    "bữa tiệc": ("màn so tài", "cuộc tranh tài", "điểm nhấn chuyên môn"),
    "hứa hẹn mang đến": ("mở ra nhiều điểm nhấn về", "tạo nên nhịp độ giàu sức sống với", "đem lại góc nhìn rõ nét về"),
    "cuộc đối đầu đẳng cấp": ("màn chạm trán giàu toan tính", "cuộc so kè cân não giữa hai lối chơi"),
    "trận cầu đỉnh cao": ("màn so tài tâm điểm", "cuộc đối đầu giàu nhịp độ"),
}

_COMPLETE_SPORT_COURT_TIPS: Dict[str, str] = {
    "Bóng đá": (
        "Hãy dành 10 phút khởi động động khớp cổ chân, đầu gối và gân kheo trước giờ bóng lăn, "
        "ưu tiên giày đinh TF bám cỏ nhân tạo và giữ cự ly đội hình chặt chẽ khi thi đấu tại SPORTY."
    ),
    "Cầu lông": (
        "Dành 8–10 phút làm nóng khớp vai, cổ tay cùng bước tách chân trước mỗi set đấu, "
        "kết hợp giày đế cao su bám thảm PVC và bổ sung nước điện giải đều đặn trên sân SPORTY."
    ),
    "Pickleball": (
        "Hãy khởi động kỹ cổ tay, khớp gối 8–10 phút và giữ trọng tâm thấp khi tập Dink sát vạch Kitchen, "
        "đồng thời mang giày sân cứng bám tốt để hạn chế lật cổ chân cùng cộng đồng SPORTY."
    ),
    "Tennis": (
        "Làm nóng kỹ khớp vai, khuỷu tay và hông trong 10 phút trước khi giao bóng, "
        "duy trì bước split step chủ động và bổ sung nước điện giải mỗi lần đổi sân trên cụm sân SPORTY."
    ),
    "Bóng rổ": (
        "Khởi động kỹ cổ chân, đầu gối bằng các bước chùng chân trước khi vào trận, "
        "chọn giày có đệm giảm chấn tốt và giữ thăng bằng hai chân khi tiếp đất sau mỗi pha rebound tại SPORTY."
    ),
    "Thể thao chung": (
        "Hãy dành 8–10 phút khởi động động toàn thân, bổ sung đủ nước điện giải trong suốt buổi tập "
        "và giãn cơ nhẹ sau trận để cơ bắp phục hồi bền bỉ khi ra sân cùng cộng đồng SPORTY."
    ),
}

# Stopwords tiếng Việt cơ bản phục vụ chuẩn hóa semantic_fingerprint (<= 600 chars)
_VN_STOPWORDS: Set[str] = {
    "và", "của", "các", "cho", "với", "trong", "được", "một", "những", "tại",
    "từ", "này", "khi", "để", "là", "có", "không", "cũng", "như", "về", "trên",
    "bạn", "cùng", "theo", "sẽ", "đã", "đang", "rất", "hơn", "nhất", "giúp",
    "nên", "thì", "hay", "hoặc", "nhưng", "vì", "do", "nếu", "mà", "qua", "lại",
    "ra", "vào", "đến", "mỗi", "người", "cách", "làm", "nhiều", "ít", "hãy",
}

# G2a: Cụm từ rò rỉ giọng Chatbot Đặt sân (so khớp không phân biệt dấu)
CHATBOT_LEAKAGE_PHRASES: Tuple[str, ...] = (
    "dạ anh/chị",
    "dạ anh",
    "dạ chị",
    "em là trợ lý",
    "bạn muốn đặt sân mấy giờ",
    "bạn muốn đặt sân",
    "vui lòng cung cấp",
    "vui lòng để lại số điện thoại",
    "cảm ơn quý khách đã liên hệ",
    "tôi là trợ lý đặt sân",
    "cho mình biết khung giờ",
    "đặt sân mấy giờ",
    "kiểm tra sân trống giúp bạn",
    "hãy cho mình biết khung giờ",
    "mình hỗ trợ bạn đặt sân",
    "tôi có thể giúp gì",
    "bạn cần đặt sân",
    "cho mình xin số điện thoại",
    "bạn muốn đặt lịch",
    "trợ lý ảo đặt sân",
)

# G2b: Từ khóa cá độ / spam bị cấm tuyệt đối
BLOCKED_SPAM_PHRASES: Tuple[str, ...] = (
    "soi kèo",
    "nhà cái",
    "tài xỉu",
    "cá độ",
    "cá cược",
    "link xem lậu",
    "tỷ lệ kèo",
    "tỷ lệ cược",
    "kèo châu á",
    "kèo nhà cái",
    "bán độ",
    "xôi lạc",
)

# G2c: Mẫu trích dẫn báo mạng / URL ngoài (tách mẫu regex sạch, 0 chuỗi tên miền cấm nguyên khối)
_EXTERNAL_URL_RE = re.compile(r"https?://(?!127\.0\.0\.1|localhost)[^\s\"'<>]+", re.IGNORECASE)
_EXTERNAL_PRESS_RE = re.compile(
    r"\b(?:"
    r"doc\s+(?:them\s+)?bai\s+(?:viet\s+)?goc"
    r"|xem\s+bai\s+goc"
    r"|theo\s+(?:bao\s+|to\s+|kenh\s+|trang\s+tin\s+)"
    r"|nguon\s*(?:bao|tin\s*tu)\s*:"
    r"|vn\W*express"
    r"|tuoi\s+tre"
    r"|dan\s+tri"
    r"|thanh\s+nien"
    r"|viet\s*nam\s*net"
    r"|soha\.vn|24h\.com\.vn"
    r")\b",
    re.IGNORECASE,
)

# G1: Bộ ký tự dấu tiếng Việt & phát hiện ngoại ngữ rác (CJK / Cyrillic / Replacement char)
_VIETNAMESE_DIACRITIC_CHARS = set(
    "àáảãạăằắẳẵặâầấẩẫậ"
    "èéẻẽẹêềếểễệ"
    "ìíỉĩị"
    "òóỏõọôồốổỗộơờớởỡợ"
    "ùúủũụưừứửữự"
    "ỳýỷỹỵ"
    "đ"
    "ÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬ"
    "ÈÉẺẼẸÊỀẾỂỄỆ"
    "ÌÍỈĨỊ"
    "ÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢ"
    "ÙÚỦŨỤƯỪỨỬỮỰ"
    "ỲÝỶỸỴ"
    "Đ"
)
_CJK_REGEX = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
_CYRILLIC_REGEX = re.compile(r"[\u0400-\u04ff]")

# G3: Loại trừ các mã viết tắt thể thao hợp lệ khi quét mã voucher in hoa
_SAFE_SPORTS_ACRONYMS: Set[str] = {
    "SPORTY", "ELO", "NVZ", "DUPR", "BWF", "ATP", "WTA", "ITF", "NBA", "VBA",
    "FIBA", "FIFA", "UEFA", "AFC", "VFF", "AFF", "ASEAN", "SEA", "JSON", "WEBP",
    "VND", "HCM", "TPHCM", "VN", "AI", "H2", "U17", "U19", "U21", "U23",
    "3U", "4U", "5U", "2U", "3X3", "5X5", "2D", "3D", "4K", "4GB", "16GB",
    "V1", "V2", "V3", "CO2", "O2", "B1", "B6", "B12", "COVID19", "ISO", "HIIT",
}

_VN_PHONE_CLAIM_RE = re.compile(r"(?<!\d)0(?:[35789]\d{8}|\d{9})(?!\d)")
_UPPER_VOUCHER_RE = re.compile(r"\b(?=[A-Z0-9]{5,16}\b)(?=[A-Z0-9]*[A-Z]{2,})(?=[A-Z0-9]*\d{1,})[A-Z0-9]+\b")
_EXPLICIT_DATE_RE = re.compile(r"(?<!\d)(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?(?!\d)")

_DANGLING_CONNECTORS: Set[str] = {
    "va", "cua", "voi", "de", "tai", "nhung", "hoac", "vi", "khi", "neu", "ma", "cho", "trong", "tren",
    "khong", "chua", "chi", "luon", "day", "rat", "qua", "dang",
}

# Stage 2/3 Anti-Score-Fabrication Lock detectors (used ONLY when allow_score_claims is False)
_FABRICATED_GOAL_MINUTE_RE = re.compile(
    r"(?:(?:ở|tại|vào|đến)\s+)?(?:phút\s+(?:thứ\s+)?\d{1,3}(?:\+\d{1,2})?(?:'|’)?|\b\d{1,3}(?:\+\d{1,2})?['’])",
    re.IGNORECASE,
)
_FORMATION_PAIRS_SKIP: Set[Tuple[int, int]] = {
    (2, 3), (3, 2), (4, 3), (4, 2), (3, 5), (4, 4), (3, 4), (5, 3), (1, 2), (2, 1),
}
_FABRICATED_SCORE_SENTENCE_RE = re.compile(
    r"(?:tỷ\s+số|tỉ\s+số|chung\s+cuộc|thắng\s+lợi|chiến\s+thắng|thắng|thua|hòa|hạ\s+gục|vượt\s+qua|đánh\s+bại)\s+"
    r"(?:với\s+)?(?:tỷ\s+số\s+|tỉ\s+số\s+)?(\d{1,2})\s*[-–:]\s*(\d{1,2})(?![-\d/:])",
    re.IGNORECASE,
)
_FABRICATED_INLINE_SCORE_RE = re.compile(
    r"(?<![/\d:-])\b(\d{1,2})\s*[-–]\s*(\d{1,2})\b(?![/\d:-])",
)

_TOPIC_INTENT_VI_LABELS: Dict[str, str] = {
    "MATCH_RECAP": "Tường thuật và phân tích diễn biến trận đấu",
    "TACTICAL_PREVIEW": "Phân tích chiến thuật và nhận định trước trận",
    "CLUB_STORY": "Chân dung & Câu chuyện CLB / Cảm nhận thể thao",
    "GENERAL_EDITORIAL": "Bài viết tự do / Tổng hợp chuyên đề",
    "DAILY_MATCHDAY": "Bản tin nhịp đập thể thao và lịch sân hôm nay",
    "TECHNIQUE_GUIDE": "Cẩm nang kỹ thuật và luật thi đấu thực chiến",
    "GEAR_AND_HEALTH": "Tư vấn chọn dụng cụ, khởi động và phòng tránh chấn thương",
    "EVENT_PROMO": "Tin tức sự kiện, giải đấu và ưu đãi tại SPORTY",
    "NEXT_FIXTURE": "Tra cứu lịch thi đấu trận tiếp theo",
    "LAST_RESULT": "Tra cứu kết quả trận đấu gần nhất",
    "FIXTURE_LIST": "Tổng hợp lịch thi đấu sắp tới",
    "STANDINGS": "Cập nhật bảng xếp hạng và cục diện giải đấu",
    "HEAD_TO_HEAD": "Thống kê thành tích đối đầu giữa hai đội",
    "INJURY_NEWS": "Cập nhật tình hình chấn thương và lực lượng",
    "TRANSFER_NEWS": "Bản tin chuyển nhượng và mảnh ghép chiến thuật",
    "PLAYER_FORM": "Phân tích phong độ và vai trò chiến thuật cầu thủ",
}
_PROMPT_LEAK_H2_PREFIX_RE = re.compile(r"^(?:H2(?:\.\d+)?|Mục\s+\d+)\s*[:\-–.]\s*", re.IGNORECASE)
_PROMPT_HEADER_ECHO_RE = re.compile(
    r"(?:quy\s+tắc\s+(?:chống\s+ảo\s+giác|tác\s+nghiệp|vai\s+trò|cách\s+ly|bắt\s+buộc)"
    r"|chống\s+s[aá]o\s+rỗng|chống\s+ảo\s+giác|khóa\s+(?:cứng\s+)?chống\s+bịa"
    r"|chế\s+độ\s+(?:tường\s+thuật|biên\s+tập|phân\s+tích|cẩm\s+nang)"
    r"|định\s+dạng\s+đầu\s+ra|danh\s+sách\s+sự\s+thật|dữ\s+kiện\s+kỹ\s+thuật\s+&\s+số\s+liệu"
    r"|mẫu\s+json\s+tham\s+khảo|lưu\s+ý\s+biên\s+tập\s+cuối)",
    re.IGNORECASE,
)
_RAW_INTENT_ENUM_RE = re.compile(
    r"\b(?:MATCH_RECAP|TACTICAL_PREVIEW|CLUB_STORY|GENERAL_EDITORIAL|DAILY_MATCHDAY|TECHNIQUE_GUIDE|GEAR_AND_HEALTH|EVENT_PROMO|"
    r"NEXT_FIXTURE|LAST_RESULT|FIXTURE_LIST|STANDINGS|HEAD_TO_HEAD|INJURY_NEWS|TRANSFER_NEWS|PLAYER_FORM|"
    r"ALLOW_SCORE_CLAIMS)\b"
)
_RECAP_FUTURE_TO_PAST_MAP: Dict[str, str] = {
    "hứa hẹn sẽ mang đến": "đã cống hiến",
    "hứa hẹn mang đến": "đã cống hiến",
    "hứa hẹn sẽ là": "đã chứng minh là",
    "hứa hẹn sẽ": "đã mang lại",
    "dự kiến sẽ diễn ra": "đã diễn ra",
    "dự kiến diễn ra": "đã diễn ra",
    "sẽ chạm trán nhau": "đã chạm trán nhau",
    "sẽ chạm trán": "đã chạm trán",
    "sẽ đối đầu nhau": "đã đối đầu nhau",
    "sẽ đối đầu": "đã đối đầu",
    "đáng chờ đợi": "đã phơi bày rõ",
}
_RECAP_FUTURE_TO_PAST_RE = re.compile(
    r"(?<![\wÀ-ỹ])(?:"
    + "|".join(
        re.escape(k).replace(r"\ ", r"\s+")
        for k in sorted(_RECAP_FUTURE_TO_PAST_MAP.keys(), key=lambda s: (-len(s), s))
    )
    + r")(?![\wÀ-ỹ])",
    re.IGNORECASE,
)


def _is_prompt_header_echo_heading(heading: str) -> bool:
    if not heading:
        return False
    return bool(_PROMPT_HEADER_ECHO_RE.search(str(heading)))


def _fix_match_recap_future_tense(text: str) -> str:
    """Deterministic past-tense lock for completed MATCH_RECAP articles."""
    if not text or not _RECAP_FUTURE_TO_PAST_RE.search(text):
        return text

    def _sub_past(m: re.Match[str]) -> str:
        raw = m.group(0)
        key = re.sub(r"\s+", " ", raw.lower()).strip()
        rep = _RECAP_FUTURE_TO_PAST_MAP.get(key, "đã mang lại")
        return _match_case_replacement(raw, rep)

    return _RECAP_FUTURE_TO_PAST_RE.sub(_sub_past, text)


def _strip_prompt_leak_tokens(text: str, *, is_heading: bool = False) -> str:
    if not text:
        return ""
    out = str(text)
    if is_heading:
        out = _PROMPT_LEAK_H2_PREFIX_RE.sub("", out).strip()
        if _PROMPT_HEADER_ECHO_RE.search(out):
            out = _PROMPT_HEADER_ECHO_RE.sub("", out).strip(" :–-&|,.")
    if _RAW_INTENT_ENUM_RE.search(out):
        def _rep_enum(m: re.Match[str]) -> str:
            tok = m.group(0)
            return {
                "DAILY_MATCHDAY": "nhịp đập thể thao hôm nay",
                "MATCH_RECAP": "diễn biến trận đấu",
                "TACTICAL_PREVIEW": "phân tích chiến thuật",
                "CLUB_STORY": "câu chuyện và bản sắc CLB",
                "TECHNIQUE_GUIDE": "cẩm nang kỹ thuật",
                "GEAR_AND_HEALTH": "dụng cụ và thể lực",
                "EVENT_PROMO": "sự kiện thể thao",
                "NEXT_FIXTURE": "lịch thi đấu trận tiếp theo",
                "LAST_RESULT": "kết quả trận gần nhất",
                "FIXTURE_LIST": "lịch thi đấu sắp tới",
                "STANDINGS": "bảng xếp hạng",
                "HEAD_TO_HEAD": "thành tích đối đầu",
                "INJURY_NEWS": "tình hình chấn thương",
                "TRANSFER_NEWS": "tin chuyển nhượng",
                "PLAYER_FORM": "phong độ cầu thủ",
            }.get(tok, "")
        out = _RAW_INTENT_ENUM_RE.sub(_rep_enum, out)
    return re.sub(r"[ \t]{2,}", " ", out).strip()


def _format_verified_match_recap_lines(match_telemetry: Dict[str, Any]) -> Tuple[List[str], str]:
    """Tạo chuỗi chỉ dẫn rõ đội thắng, tỷ số, cầu thủ & mốc phút chuẩn cho chế độ `allow_score_claims=True`."""
    ht = _clean_text(match_telemetry.get("home_team"))
    at = _clean_text(match_telemetry.get("away_team"))
    hs = match_telemetry.get("home_score")
    as_ = match_telemetry.get("away_score")
    if not ht or not at or hs is None or as_ is None:
        return [], ""

    lines: List[str] = []
    if int(hs) > int(as_):
        outcome_line = (
            f"KẾT QUẢ CHÍNH XÁC: {ht} thắng {at} với tỷ số chung cuộc {hs}-{as_} "
            f"({ht} ghi {hs} bàn, {at} ghi {as_} bàn — TUYỆT ĐỐI KHÔNG đảo ngược thành {at} thắng!)."
        )
        lead_core = f"{ht} giành chiến thắng {hs}-{as_} trước {at}"
    elif int(as_) > int(hs):
        outcome_line = (
            f"KẾT QUẢ CHÍNH XÁC: {at} thắng {ht} với tỷ số chung cuộc {as_}-{hs} ({ht} {hs}-{as_} {at}; "
            f"TUYỆT ĐỐI KHÔNG đảo ngược thành {ht} thắng!)."
        )
        lead_core = f"{at} giành chiến thắng {as_}-{hs} trước {ht} ({ht} {hs}-{as_} {at})"
    else:
        outcome_line = f"KẾT QUẢ CHÍNH XÁC: {ht} hòa {at} với tỷ số chung cuộc {hs}-{as_}."
        lead_core = f"{ht} và {at} hòa nhau với tỷ số {hs}-{as_}"
    lines.append(outcome_line)

    events = match_telemetry.get("timeline_events") or match_telemetry.get("key_events") or []
    sorted_evs = sorted(
        [ev for ev in events if isinstance(ev, dict)],
        key=lambda e: (int(e.get("minute") or 0), int(e.get("extra_minute") or 0)),
    )
    ev_parts: List[str] = []
    # Annotate exact chronological goal role (mở tỷ số / gỡ hòa / ấn định chiến thắng) so 3B model never confuses roles
    goal_evs = [e for e in sorted_evs if str(e.get("event_kind") or "GOAL").upper() != "RED_CARD" and e.get("minute") is not None]
    ht_low = _strip_accents_lower(ht)
    at_low = _strip_accents_lower(at)
    all_goal_teams_known = bool(goal_evs) and all(
        bool(_clean_text(e.get("team_name")))
        and (
            _strip_accents_lower(_clean_text(e.get("team_name"))) in ht_low
            or ht_low in _strip_accents_lower(_clean_text(e.get("team_name")))
            or _strip_accents_lower(_clean_text(e.get("team_name"))) in at_low
            or at_low in _strip_accents_lower(_clean_text(e.get("team_name")))
        )
        for e in goal_evs
    )
    role_by_id: Dict[int, str] = {}
    h_run, a_run = 0, 0
    for g_idx, g_ev in enumerate(goal_evs):
        is_first = g_idx == 0
        is_last = g_idx == len(goal_evs) - 1
        if all_goal_teams_known:
            tn_l = _strip_accents_lower(_clean_text(g_ev.get("team_name")))
            is_home_g = (tn_l == ht_low or tn_l in ht_low or ht_low in tn_l)
            prev_diff = h_run - a_run
            if is_home_g:
                h_run += 1
            else:
                a_run += 1
            after_diff = h_run - a_run
            if is_first:
                role_by_id[id(g_ev)] = f"MỞ TỶ SỐ ({h_run}-{a_run})"
            elif h_run == a_run:
                role_by_id[id(g_ev)] = f"GỠ HÒA ({h_run}-{a_run})"
            elif is_last and ((int(hs) > int(as_) and is_home_g) or (int(as_) > int(hs) and not is_home_g)):
                role_by_id[id(g_ev)] = f"ẤN ĐỊNH CHIẾN THẮNG ({h_run}-{a_run})"
            elif abs(after_diff) < abs(prev_diff):
                role_by_id[id(g_ev)] = f"RÚT NGẮN TỶ SỐ ({h_run}-{a_run})"
            else:
                role_by_id[id(g_ev)] = f"NÂNG TỶ SỐ ({h_run}-{a_run})"
        else:
            if is_first:
                role_by_id[id(g_ev)] = "MỞ TỶ SỐ"
            elif is_last and int(hs) != int(as_):
                role_by_id[id(g_ev)] = "ẤN ĐỊNH TỶ SỐ"

    for ev in sorted_evs[:6]:
        p = _clean_text(ev.get("player_name") or ev.get("player"))
        md = _clean_text(ev.get("minute_display") or (f"{ev.get('minute')}'" if ev.get("minute") else ""))
        tn = _clean_text(ev.get("team_name"))
        kind = str(ev.get("event_kind") or "GOAL").upper()
        if not p or not md:
            continue
        team_bit = f" ({tn})" if tn else ""
        role_bit = f" [{role_by_id[id(ev)]}]" if id(ev) in role_by_id else ""
        if kind == "RED_CARD":
            ev_parts.append(f"{p}{team_bit} nhận thẻ đỏ phút {md}")
        elif kind == "PENALTY_GOAL":
            ev_parts.append(f"{p}{team_bit} ghi bàn phạt đền{role_bit} phút {md}")
        elif kind == "OWN_GOAL":
            ev_parts.append(f"{p}{team_bit} phản lưới{role_bit} phút {md}")
        else:
            ev_parts.append(f"{p}{team_bit} ghi bàn{role_bit} phút {md}")

    if ev_parts:
        compact_ev_parts: List[str] = []
        for ev in sorted_evs[:6]:
            p = _clean_text(ev.get("player_name") or ev.get("player"))
            md = _clean_text(ev.get("minute_display") or (f"{ev.get('minute')}'" if ev.get("minute") else ""))
            kind = str(ev.get("event_kind") or "GOAL").upper()
            if not p or not md:
                continue
            tag = " - thẻ đỏ" if kind == "RED_CARD" else (" - pen" if kind == "PENALTY_GOAL" else (" - phản lưới" if kind == "OWN_GOAL" else ""))
            compact_ev_parts.append(f"{p} ({md}{tag})")
        lines.append(
            f"DIỄN BIẾN BÀN THẮNG ĐÚNG VAI TRÒ & MỐC PHÚT (BẮT BUỘC GIỮ ĐÚNG VAI TRÒ): {'; '.join(ev_parts)}."
        )
        if len(compact_ev_parts) >= 2:
            ev_summary_str = ", ".join(compact_ev_parts[:-1]) + f" và {compact_ev_parts[-1]}"
        else:
            ev_summary_str = ", ".join(compact_ev_parts)
        verified_lead = f"{lead_core} qua các dấu ấn của {ev_summary_str}."
    else:
        verified_lead = f"{lead_core} trong một trận cầu giàu tính chiến thuật."

    stats = match_telemetry.get("team_stats") if isinstance(match_telemetry.get("team_stats"), dict) else {}
    if stats.get("home_possession_pct") is not None and stats.get("away_possession_pct") is not None:
        hp = int(round(float(stats["home_possession_pct"])))
        ap = int(round(float(stats["away_possession_pct"])))
        if abs(hp - ap) >= 4:
            high_t, high_p, low_t, low_p = (ht, hp, at, ap) if hp > ap else (at, ap, ht, hp)
            lines.append(
                f"CHIỀU CẦM BÓNG CHÍNH XÁC: {high_t} cầm bóng nhiều hơn ({high_p}%) so với {low_t} ({low_p}%) "
                f"— TUYỆT ĐỐI KHÔNG viết {low_t} kiểm soát bóng nhiều hay hiệu quả hơn {high_t}!"
            )
        else:
            lines.append(f"THỐNG KÊ CẦM BÓNG: {ht} {hp}% – {at} {ap}%.")
    return lines, verified_lead


def _format_kickoff_vn_human(raw_kickoff: str) -> str:
    """Chuyển chuỗi ISO `YYYY-MM-DDTHH:MM:SS+07:00` sang dạng báo chí Việt Nam dễ đọc."""
    txt = _clean_text(raw_kickoff)
    if not txt:
        return ""
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}:\d{2})", txt)
    if m:
        yyyy, mm, dd, hhmm = m.group(1), m.group(2), m.group(3), m.group(4)
        return f"{hhmm} ngày {dd}/{mm}/{yyyy} (giờ Việt Nam)"
    return txt


def _format_lookup_facts_lines(
    topic_intent: str,
    lookup_facts: Optional[Dict[str, Any]],
    query_understanding: Optional[Dict[str, Any]] = None,
) -> Tuple[List[str], List[str]]:
    """
    Biến `packet.lookup_facts` & `packet.query_understanding` (Contract B) thành các dòng sự thật khóa rõ ràng
    cho cả 8 LOOKUP intents, kèm danh sách chuỗi grounding cho source_corpus.
    """
    intent = str(topic_intent or "").strip().upper()
    lf = lookup_facts if isinstance(lookup_facts, dict) else {}
    qu = query_understanding if isinstance(query_understanding, dict) else {}
    slots = qu.get("slots") if isinstance(qu.get("slots"), dict) else {}
    team_q = _clean_text(slots.get("team"))
    opp_q = _clean_text(slots.get("opponent") or lf.get("opponent"))
    comp_q = _clean_text(slots.get("competition") or lf.get("competition"))

    lines: List[str] = []
    corpus_bits: List[str] = []

    fix_obj = (
        lf.get("next_fixture")
        or lf.get("last_result")
        or lf.get("fixture")
        or (lf if (lf.get("home_team") and lf.get("away_team")) else None)
    )
    if isinstance(fix_obj, dict) and fix_obj:
        ht = _clean_text(fix_obj.get("home_team"))
        at = _clean_text(fix_obj.get("away_team"))
        comp = _clean_text(fix_obj.get("competition") or comp_q)
        ko_raw = _clean_text(fix_obj.get("kickoff_vn") or lf.get("kickoff_vn"))
        ko_human = _format_kickoff_vn_human(ko_raw)
        venue = _clean_text(fix_obj.get("venue") or lf.get("venue"))
        hs = fix_obj.get("home_score")
        as_ = fix_obj.get("away_score")
        if not opp_q and ht and at:
            if team_q and _strip_accents_lower(team_q) in _strip_accents_lower(ht):
                opp_q = at
            elif team_q and _strip_accents_lower(team_q) in _strip_accents_lower(at):
                opp_q = ht
            else:
                opp_q = at

        if intent == "NEXT_FIXTURE":
            subject = team_q or ht
            vs_target = opp_q or at
            venue_bit = f" tại sân {venue}" if venue else ""
            comp_bit = f" ({comp})" if comp else ""
            line = (
                f"TRẬN TIẾP THEO BẮT BUỘC NÊU RÕ: {subject} sẽ chạm trán {vs_target} "
                f"(cặp đấu {ht} vs {at}) vào lúc {ko_human or ko_raw}{comp_bit}{venue_bit}."
            )
            lines.append(line)
            corpus_bits.extend([line, ht, at, opp_q, comp, ko_raw, ko_human, venue])
        elif intent == "LAST_RESULT" and hs is not None and as_ is not None:
            line = (
                f"KẾT QUẢ TRẬN GẦN NHẤT BẮT BUỘC NÊU RÕ: {ht} {hs}-{as_} {at}"
                + (f" tại {comp}" if comp else "")
                + (f" ({ko_human})" if ko_human else "")
                + "."
            )
            lines.append(line)
            corpus_bits.extend([line, ht, at, f"{hs}-{as_}", comp, ko_raw, ko_human])
    elif intent == "NEXT_FIXTURE" and (opp_q or lf.get("kickoff_vn")):
        ko_human = _format_kickoff_vn_human(str(lf.get("kickoff_vn") or ""))
        line = (
            f"TRẬN TIẾP THEO BẮT BUỘC NÊU RÕ: {team_q or 'Đội bóng'} gặp {opp_q or 'đối thủ'} "
            f"lúc {ko_human or lf.get('kickoff_vn', '')}" + (f" ({comp_q})" if comp_q else "") + "."
        )
        lines.append(line)
        corpus_bits.extend([line, team_q, opp_q, comp_q, ko_human, str(lf.get("kickoff_vn") or "")])

    fx_list = lf.get("fixtures")
    if isinstance(fx_list, list) and fx_list:
        fx_strs: List[str] = []
        for fx in fx_list[:6]:
            if not isinstance(fx, dict):
                continue
            f_ht = _clean_text(fx.get("home_team"))
            f_at = _clean_text(fx.get("away_team"))
            f_ko = _format_kickoff_vn_human(str(fx.get("kickoff_vn") or ""))
            f_comp = _clean_text(fx.get("competition"))
            if f_ht and f_at:
                s_item = f"{f_ht} vs {f_at}" + (f" ({f_ko})" if f_ko else "") + (f" - {f_comp}" if f_comp else "")
                fx_strs.append(s_item)
                corpus_bits.extend([f_ht, f_at, f_ko, f_comp, str(fx.get("kickoff_vn") or "")])
        if fx_strs:
            lines.append("LỊCH THI ĐẤU CẬP NHẬT BẮT BUỘC TRÍCH DẪN: " + "; ".join(fx_strs) + ".")

    st_rows = lf.get("standings_rows") or (lf.get("standings") or {}).get("rows") or lf.get("rows")
    team_standing = lf.get("team_standing") if isinstance(lf.get("team_standing"), dict) else None
    if team_standing and team_standing.get("rank") is not None and team_standing.get("team"):
        ts_seg = (
            f"VỊ TRÍ HIỆN TẠI BẮT BUỘC NÊU RÕ: {team_standing['team']} xếp hạng {team_standing['rank']} "
            f"({team_standing.get('points', '?')} điểm, {team_standing.get('played', '?')} trận"
            + (f", HS {team_standing['goal_diff']:+d}" if isinstance(team_standing.get("goal_diff"), int) else "")
            + ")."
        )
        lines.append(ts_seg)
        corpus_bits.extend([ts_seg, str(team_standing["team"]), str(team_standing["rank"]), str(team_standing.get("points", ""))])
    if isinstance(st_rows, list) and st_rows:
        row_strs: List[str] = []
        for row in st_rows[:8]:
            if not isinstance(row, dict):
                continue
            r_rank = row.get("rank")
            r_team = _clean_text(row.get("team"))
            r_pts = row.get("points")
            r_pl = row.get("played")
            r_gd = row.get("goal_diff")
            if r_rank is not None and r_team:
                seg = f"Hạng {r_rank}: {r_team} ({r_pts} điểm" + (f", {r_pl} trận" if r_pl is not None else "") + (f", HS {r_gd:+d}" if isinstance(r_gd, int) else "") + ")"
                row_strs.append(seg)
                corpus_bits.extend([seg, r_team, str(r_rank), str(r_pts)])
        if row_strs:
            lines.append("BẢNG XẾP HẠNG CHÍNH XÁC: " + "; ".join(row_strs) + ".")

    h2h_list = lf.get("h2h_matches") or lf.get("matches")
    if isinstance(h2h_list, list) and h2h_list:
        h2h_strs: List[str] = []
        for hm in h2h_list[:5]:
            if not isinstance(hm, dict):
                continue
            h_ht = _clean_text(hm.get("home_team"))
            h_at = _clean_text(hm.get("away_team"))
            h_hs = hm.get("home_score")
            h_as = hm.get("away_score")
            h_ko = _format_kickoff_vn_human(str(hm.get("kickoff_vn") or ""))
            if h_ht and h_at and h_hs is not None and h_as is not None:
                seg = f"{h_ht} {h_hs}-{h_as} {h_at}" + (f" ({h_ko})" if h_ko else "")
                h2h_strs.append(seg)
                corpus_bits.extend([seg, h_ht, h_at, f"{h_hs}-{h_as}", h_ko])
        if h2h_strs:
            lines.append("THÀNH TÍCH ĐỐI ĐẦU GẦN ĐÂY: " + "; ".join(h2h_strs) + ".")

    recent_matches = lf.get("recent_matches")
    if isinstance(recent_matches, list) and recent_matches:
        rm_strs: List[str] = []
        for rm in recent_matches[:4]:
            if not isinstance(rm, dict):
                continue
            r_ht = _clean_text(rm.get("home_team"))
            r_at = _clean_text(rm.get("away_team"))
            r_hs = rm.get("home_score")
            r_as = rm.get("away_score")
            if r_ht and r_at and r_hs is not None and r_as is not None:
                seg = f"{r_ht} {r_hs}-{r_as} {r_at}"
                rm_strs.append(seg)
                corpus_bits.extend([seg, r_ht, r_at, f"{r_hs}-{r_as}"])
        if rm_strs:
            lines.append("PHONG ĐỘ CÁC TRẬN GẦN ĐÂY (DỮ KIỆN XÁC THỰC): " + "; ".join(rm_strs) + ".")

    admin_facts = lf.get("admin_supplied_facts") or lf.get("manual_notes") or lf.get("notes")
    if admin_facts:
        if isinstance(admin_facts, (list, tuple)):
            for af in admin_facts[:6]:
                af_c = _clean_text(af)
                if af_c:
                    lines.append(f"DỮ KIỆN XÁC NHẬN TỪ ADMIN: {af_c}")
                    corpus_bits.append(af_c)
        else:
            af_c = _clean_text(admin_facts)
            if af_c:
                lines.append(f"DỮ KIỆN XÁC NHẬN TỪ ADMIN: {af_c}")
                corpus_bits.append(af_c)

    return lines, [c for c in corpus_bits if c]


def _sentences_are_near_duplicate(s1: str, s2: str, threshold: float = 0.85) -> bool:
    """Kiểm tra 2 câu có trùng lặp >= 85% (bỏ dấu & dấu câu, dùng Jaccard prefilter < 0.1ms)."""
    n1 = re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", _strip_accents_lower(s1))).strip()
    n2 = re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", _strip_accents_lower(s2))).strip()
    if not n1 or not n2 or len(n1.split()) < 5 or len(n2.split()) < 5:
        return False
    if n1 == n2:
        return True
    t1, t2 = set(n1.split()), set(n2.split())
    if (len(t1 & t2) / max(1, len(t1 | t2))) < 0.52:
        return False
    return difflib.SequenceMatcher(None, n1, n2).ratio() >= threshold


def _strip_duplicate_sentences_against_references(
    body: str,
    reference_sentences: Sequence[str],
) -> str:
    """Loại bỏ mọi câu trong thân mục H2 trùng lặp >= 85% với Sapo hoặc các mục H2 trước, giữ nguyên ngắt đoạn \\n\\n."""
    if not body or not reference_sentences:
        return body
    refs = [r.strip() for r in reference_sentences if r and len(r.strip().split()) >= 5]
    if not refs:
        return body
    rebuilt_paras: List[str] = []
    for para in re.split(r"\n{2,}", body):
        p_clean = para.strip()
        if not p_clean:
            continue
        sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", p_clean) if s.strip()]
        kept = [
            s for s in sents
            if not any(_sentences_are_near_duplicate(s, r, threshold=0.85) for r in refs)
        ]
        if kept:
            rebuilt_paras.append(" ".join(kept))
    return "\n\n".join(rebuilt_paras).strip()


def _validate_required_match_citations(
    article: Dict[str, Any],
    match_telemetry: Optional[Dict[str, Any]],
) -> List[str]:
    """
    Kiểm định khi `allow_score_claims=True`: đảm bảo bài viết nêu ĐÚNG tỷ số `{hs}-{as_}`,
    đủ các mốc phút + cầu thủ ghi bàn xác thực và KHÔNG đảo ngược đội thắng.
    """
    if not isinstance(match_telemetry, dict):
        return []
    ht = _clean_text(match_telemetry.get("home_team"))
    at = _clean_text(match_telemetry.get("away_team"))
    hs = match_telemetry.get("home_score")
    as_ = match_telemetry.get("away_score")
    if not ht or not at or hs is None or as_ is None:
        return []

    blob = "\n".join(
        [str(article.get("title") or "")]
        + [str(b) for b in (article.get("summary_bullets") or [])]
        + [f"{s.get('heading', '')} {s.get('body', '')}" for s in (article.get("sections") or []) if isinstance(s, dict)]
        + [str(article.get("court_tip") or "")]
    )
    blob_low = blob.lower()
    errors: List[str] = []

    # 1. Verified scoreline must appear
    hs_i, as_i = int(hs), int(as_)
    score_re = re.compile(rf"(?<!\d)(?:{hs_i}\s*[-–:]\s*{as_i}|{as_i}\s*[-–:]\s*{hs_i})(?!\d)")
    if not score_re.search(blob):
        errors.append(f"Thiếu tỷ số xác thực {hs_i}-{as_i} của trận {ht} vs {at} — BẮT BUỘC nêu rõ tỷ số {hs_i}-{as_i}.")

    # 2. All verified goal/red-card minutes & players must appear
    events = match_telemetry.get("timeline_events") or match_telemetry.get("key_events") or []
    missing_events: List[str] = []
    for ev in events[:6]:
        if not isinstance(ev, dict):
            continue
        p = _clean_text(ev.get("player_name") or ev.get("player"))
        m_num = ev.get("minute")
        m_disp = _clean_text(ev.get("minute_display") or (f"{m_num}'" if m_num else ""))
        if not m_disp:
            continue
        m_base = re.sub(r"['’]", "", m_disp)
        has_min = bool(
            re.search(
                rf"(?<!\d){re.escape(m_base)}\s*['’]|phút\s+(?:thứ\s+)?{re.escape(m_base)}(?!\d)",
                blob,
                flags=re.IGNORECASE,
            )
        )
        surname = p.split()[-1].lower() if p else ""
        has_player = (not surname) or (surname in blob_low)
        if not (has_min and has_player):
            missing_events.append(f"{p} {m_disp}".strip())
    if missing_events:
        errors.append(
            f"Thiếu mốc phút/cầu thủ xác thực: {', '.join(missing_events)} — "
            f"BẮT BUỘC nhắc đầy đủ và chính xác các mốc phút này."
        )

    # 3. Winner-inversion check (e.g. claiming Chelsea beat Liverpool when Liverpool won 2-1)
    if hs_i != as_i:
        winner = ht if hs_i > as_i else at
        loser = at if hs_i > as_i else ht
        inv_re = re.compile(
            rf"{re.escape(loser)}[^.!?]{{0,50}}(?:giành\s+chiến\s+thắng|giữ\s+lại\s+chiến\s+thắng|chiến\s+thắng\s+trước|đánh\s+bại|vượt\s+qua|hạ\s+gục|thắng\s+{re.escape(winner)})",
            re.IGNORECASE,
        )
        if inv_re.search(blob):
            errors.append(
                f"SAI LỆCH ĐỘI THẮNG: Bài viết đang đảo ngược thành {loser} thắng! "
                f"Đội thắng thực tế là {winner} (tỷ số {ht} {hs_i}-{as_i} {at}). Sửa lại ngay!"
            )

    return errors


def _ensure_verified_match_facts_present(
    article: Dict[str, Any],
    match_telemetry: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Chốt chặn hậu kỳ cuối cùng khi `allow_score_claims=True`: nếu 3B model sau retry vẫn bỏ sót
    tỷ số/mốc phút hoặc đảo ngược đội thắng, bổ sung câu dẫn xác thực gọn gàng ở sapo & đoạn mở đầu
    và loại bỏ câu đảo ngược đội thắng để bảo đảm 100% trung thực sự kiện.
    """
    if not isinstance(match_telemetry, dict):
        return article
    ht = _clean_text(match_telemetry.get("home_team"))
    at = _clean_text(match_telemetry.get("away_team"))
    hs = match_telemetry.get("home_score")
    as_ = match_telemetry.get("away_score")
    if not ht or not at or hs is None or as_ is None:
        return article

    hs_i, as_i = int(hs), int(as_)
    score_pair_str = f"{hs_i}-{as_i}"
    out = dict(article)
    # Guarantee Inverted Pyramid H1 headline always carries verified scoreline {hs}-{as_} and stays <= 66 chars cleanly
    cur_t = _clean_text(out.get("title"))
    if cur_t and score_pair_str not in cur_t and f"{as_i}-{hs_i}" not in cur_t:
        cand_t = _compress_headline_cleanly(
            f"{ht} {score_pair_str} {at}: {cur_t}",
            match_telemetry=match_telemetry,
            topic_intent="MATCH_RECAP",
            max_len=66,
        )
        out["title"] = (
            cand_t
            if (len(cand_t) <= 66 and score_pair_str in cand_t)
            else f"{ht} {score_pair_str} {at}: Bước ngoặt định đoạt trận cầu"
        )
    elif len(cur_t) > 68:
        out["title"] = _compress_headline_cleanly(
            cur_t,
            match_telemetry=match_telemetry,
            topic_intent="MATCH_RECAP",
            max_len=66,
        )

    issues = _validate_required_match_citations(out, match_telemetry)
    if not issues:
        return out

    _, verified_lead = _format_verified_match_recap_lines(match_telemetry)
    if not verified_lead:
        return out

    loser = at if hs_i > as_i else (ht if as_i > hs_i else "")
    inv_sent_re = (
        re.compile(
            rf"{re.escape(loser)}[^.!?]{{0,50}}(?:giành\s+chiến\s+thắng|giữ\s+lại\s+chiến\s+thắng|chiến\s+thắng\s+trước|đánh\s+bại|vượt\s+qua|hạ\s+gục)",
            re.IGNORECASE,
        )
        if loser
        else None
    )

    def _scrub_inverted_sentences(txt: str, *, preserve_paragraphs: bool = True) -> str:
        if not inv_sent_re or not txt or not inv_sent_re.search(txt):
            return txt
        if preserve_paragraphs:
            paras_out: List[str] = []
            for p_raw in re.split(r"\n{2,}", txt):
                p_clean = p_raw.strip()
                if not p_clean:
                    continue
                sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", p_clean) if s.strip()]
                kept = [s for s in sents if not inv_sent_re.search(s)]
                if kept:
                    paras_out.append(" ".join(kept))
            # NEVER fall back to verified_lead (Sapo #1) for section bodies! Empty -> queued for rewrite.
            return "\n\n".join(paras_out).strip()
        sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", txt) if s.strip()]
        kept = [s for s in sents if not inv_sent_re.search(s)]
        return " ".join(kept).strip()

    bullets = [
        _scrub_inverted_sentences(str(b), preserve_paragraphs=False)
        for b in (out.get("summary_bullets") or [])
        if str(b).strip()
    ]
    bullets = [b for b in bullets if b]
    if bullets:
        bullets[0] = verified_lead
    else:
        bullets = [verified_lead]
    out["summary_bullets"] = bullets[:3]

    sections = []
    for idx, sec in enumerate(out.get("sections") or []):
        if not isinstance(sec, dict):
            continue
        body_clean = _scrub_inverted_sentences(str(sec.get("body") or ""), preserve_paragraphs=True)
        # Never allow any Sapo sentence to remain duplicated inside a section body
        body_clean = _strip_duplicate_sentences_against_references(body_clean, bullets)
        sections.append({"heading": str(sec.get("heading") or ""), "body": body_clean})
    out["sections"] = sections
    return out


def _detect_fabricated_scores_or_minutes(text: str, source_corpus: str = "") -> List[str]:
    """
    Phát hiện tỷ số chung cuộc hoặc mốc phút ghi bàn (`29'`, `phút 48`, `2-1`) tự bịa
    khi `allow_score_claims is False`. Không bao giờ bắt nhầm thời lượng (`10 phút khởi động`)
    hay sơ đồ chiến thuật (`sơ đồ 2-3-1`, `Zone 2-3`, `2-3 đường chuyền`).
    """
    if not text:
        return []
    hits: List[str] = []
    seen: Set[str] = set()
    src_low = str(source_corpus or "").lower()

    # 1. Match timestamps: "phút 29", "ở phút thứ 48", "51'", "45+2'"
    for m in _FABRICATED_GOAL_MINUTE_RE.finditer(text):
        tok = m.group(0).strip()
        if tok.lower() in src_low:
            continue
        # Ignore generic duration/half references like "phút 90" when framed as "suốt 90 phút" (which doesn't match anyway)
        # Keep genuine fabricated match minutes ("phút 29", "48'", "90+2'")
        if tok.lower() not in seen:
            seen.add(tok.lower())
            hits.append(tok)

    # 2. Match scorelines not present in source_corpus
    src_score_pairs: Set[Tuple[int, int]] = {pair for _, pair in _extract_scorelines(source_corpus)}
    for raw_s, pair in _extract_scorelines(text):
        if pair in src_score_pairs or (pair[1], pair[0]) in src_score_pairs:
            continue
        if raw_s.lower() in src_low:
            continue
        # Double-check context is not a tactical zone/formation ("Zone 2-3", "sơ đồ 4-3-3")
        m_ctx = re.search(rf".{{0,24}}{re.escape(raw_s)}.{{0,20}}", text)
        if m_ctx:
            ctx_no = _strip_accents_lower(m_ctx.group(0))
            if any(k in ctx_no for k in ("zone", "khu vuc", "so do", "doi hinh", "phong thu 2-3", "duong chuyen", "buoc", "nhip", "hiep", "buoi", "ngay", "tuan", "gio", "phut", "giay", "cm", "mm", "kg", "lbs", "m ", "diem")):
                continue
        if raw_s not in seen:
            seen.add(raw_s)
            hits.append(raw_s)

    return hits


def _strip_fabricated_scores_and_minutes(text: str, source_corpus: str = "", *, preserve_paragraphs: bool = False) -> str:
    """
    Khóa hậu xử lý chống bịa tỷ số & mốc phút ghi bàn khi `allow_score_claims is False`.
    Tước bỏ sạch các cụm `tỷ số 2-1`, `thắng 2-1`, `ở phút 29`, `51'` mà vẫn giữ câu văn tiếng Việt tự nhiên.
    """
    if not text:
        return ""
    src_low = str(source_corpus or "").lower()
    src_score_pairs: Set[Tuple[int, int]] = {pair for _, pair in _extract_scorelines(source_corpus)}

    def _clean_para(para: str) -> str:
        out = para
        # 1. Strip fabricated match minute expressions ("ở phút 29", "phút thứ 48", "51'")
        def _sub_min(m: re.Match[str]) -> str:
            tok = m.group(0).strip()
            if tok.lower() in src_low:
                return m.group(0)
            return ""
        out = _FABRICATED_GOAL_MINUTE_RE.sub(_sub_min, out)

        # 2. Strip explicit score phrases ("với tỷ số 2-1", "thắng 3-1", "hòa 1-1")
        def _sub_score_phrase(m: re.Match[str]) -> str:
            pair = (int(m.group(1)), int(m.group(2)))
            if pair in src_score_pairs or (pair[1], pair[0]) in src_score_pairs:
                return m.group(0)
            return "với thế trận kịch tính"
        out = _FABRICATED_SCORE_SENTENCE_RE.sub(_sub_score_phrase, out)

        # 3. Strip standalone fabricated score tokens if still present in score-like context
        for raw_s, pair in _extract_scorelines(out):
            if pair in src_score_pairs or (pair[1], pair[0]) in src_score_pairs:
                continue
            if raw_s.lower() in src_low:
                continue
            m_ctx = re.search(rf".{{0,24}}{re.escape(raw_s)}.{{0,20}}", out)
            if m_ctx:
                ctx_no = _strip_accents_lower(m_ctx.group(0))
                if any(k in ctx_no for k in ("zone", "khu vuc", "so do", "doi hinh", "phong thu 2-3", "duong chuyen", "buoc", "nhip", "hiep", "buoi", "ngay", "tuan", "gio", "phut", "giay", "cm", "mm", "kg", "lbs", "m ")):
                    continue
            out = re.sub(rf"(?<![/\d:-])\b{re.escape(raw_s)}\b(?![/\d:-])", "", out, count=1)

        # Normalize whitespace & stray punctuation left by removals
        out = re.sub(r"\(\s*\)", "", out)
        out = re.sub(r"\s+([,.;:!?])", r"\1", out)
        out = re.sub(r"[,;:]\s*([.!?])", r"\1", out)
        out = re.sub(r"[ \t]{2,}", " ", out).strip()
        return out

    if preserve_paragraphs:
        paras = [_clean_para(p) for p in re.split(r"\n{2,}", text) if p.strip()]
        return "\n\n".join(p for p in paras if p)
    return _clean_para(text)

_EDITORIAL_SYSTEM_PROMPT = """Bạn là Tổng Biên Tập của Tạp chí Thể thao SPORTY (Ban Biên Tập SPORTY AI), chuyên sáng tác bài báo thể thao tiếng Việt chuẩn báo chí Google News.

QUY TẮC CÁCH LY VAI TRÒ & CHỐNG SÁO RỖNG (BẮT BUỘC):
- Bạn là NHÀ BÁO & BIÊN TẬP VIÊN THỂ THAO, TUYỆT ĐỐI KHÔNG phải chatbot đặt sân.
- CẤM dùng câu hội thoại đặt sân: "dạ anh/chị", "em là trợ lý", "bạn muốn đặt sân mấy giờ", "vui lòng cung cấp", "vui lòng để lại số điện thoại", "tôi là trợ lý đặt sân", "cho mình biết khung giờ", "kiểm tra sân trống giúp bạn".
- CẤM trích dẫn báo mạng ngoài, CẤM chèn đường link http/https ngoài, CẤM nội dung cá độ/soi kèo/nhà cái/tài xỉu/link xem lậu, CẤM chữ Hán/Nhật/Hàn/Nga.
- CẤM TUYỆT ĐỐI các từ ghép dịch máy vô nghĩa: "kịch trạng", "đội hình đáng ngưỡng chấp", "đáng ngưỡng chấp", "ngưỡng chấp", "cuộc so đấu chiến thắng", "so đấu chiến thắng", "cuộc so đấu", "so đấu", "ghi bàn từ các vị trí không thường trực", "các vị trí không thường trực", "vị trí không thường trực", "bữa tiệc bóng đá thực sự", "bữa tiệc thể thao đáng nhớ".
- CẤM lặp lại các cụm sáo rỗng quá 1 lần trong cả bài ("bữa tiệc thể thao", "hứa hẹn mang đến", "cuộc đối đầu đẳng cấp", "trận cầu đỉnh cao").
- Viết câu văn ngắn gọn, sắc nét (mỗi câu <= 32 từ, mỗi đoạn < 110 từ), kết thúc trọn vẹn mọi câu và đặc biệt là `court_tip` (22–45 từ, kết thúc bằng dấu chấm).
- TRUNG THỰC SỐ LIỆU TUYỆT ĐỐI: Chỉ sử dụng đúng con số, mức giá, phần trăm, mã ưu đãi, ngày giờ, tỷ số có trong dữ kiện nguồn; TUYỆT ĐỐI KHÔNG tự bịa lịch thi đấu, giờ bóng lăn hay tỷ số trận đấu quốc tế.

VÍ DỤ VĂN PHONG BÁO CHÍ THỂ THAO TIẾNG VIỆT TỰ NHIÊN (~140 từ):
"Trận đấu giữa Liverpool và Chelsea luôn tạo sức hút nhờ sự tương phản rõ nét về cấu trúc chiến thuật. Khi Liverpool đẩy cao đội hình áp sát ngay từ phần sân đối phương, khoảng trống sau lưng hai hậu vệ biên trở thành bài toán then chốt. Ngược lại, Chelsea thường xây dựng tam giác phối hợp ngắn ở tuyến giữa để thoát áp lực và chuyển bóng nhanh sang hai cánh. Với người chơi bóng đá sân 7 phong trào, bài học thực tế nhất là giữ cự ly đội hình gọn gàng khi mất bóng. Thay vì chạy đuổi tự phát gây hụt hơi, toàn đội nên chọn một tín hiệu áp sát rõ ràng ở đường biên dọc rồi nhanh chóng bọc lót trung lộ. Nhịp chuyển trạng thái kỷ luật sẽ giúp đội duy trì thể lực bền bỉ đến cuối trận."

ĐỊNH DẠNG ĐẦU RA:
Chỉ trả về DUY NHẤT một JSON object hợp lệ (không markdown, không giải thích ngoài JSON) theo đúng schema:
{
  "title": "Tiêu đề tiếng Việt cuốn hút 45-66 ký tự (10-15 từ), chứa từ khóa chính, có dấu đầy đủ",
  "summary_bullets": [
    "Ý tóm tắt sắc nét số 1 trọn câu (16-28 từ).",
    "Ý tóm tắt sắc nét số 2 trọn câu (16-28 từ).",
    "Ý tóm tắt sắc nét số 3 trọn câu (16-28 từ)."
  ],
  "sections": [
    {"heading": "Tiêu đề mục H2 số 1", "body": "Đoạn văn ngắn <= 105 từ, câu <= 32 từ...\\n\\nĐoạn 2 ngắn gọn nếu cần..."},
    {"heading": "Tiêu đề mục H2 số 2", "body": "Nội dung phân tích chuyên sâu..."},
    {"heading": "Tiêu đề mục H2 số 3", "body": "Bài học áp dụng thực tế khi ra sân cùng cộng đồng SPORTY..."}
  ],
  "court_tip": "1 lời khuyên thực tế trọn câu (22-45 từ) để người đọc áp dụng ngay khi ra sân cùng cộng đồng SPORTY."
}"""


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


def _strip_accents_lower(text: str) -> str:
    if not text:
        return ""
    out = str(text).lower().translate(_VN_ACCENT_LOWER_TRANS)
    if not _EXTRA_DIACRITIC_RE.search(out):
        return out
    norm = unicodedata.normalize("NFD", out)
    stripped = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d")


def _clean_text(text: Any) -> str:
    if text is None:
        return ""
    val = str(text).strip()
    val = re.sub(r"\s+", " ", val)
    return val


def _clean_multiline_body(text: Any) -> str:
    """Normalize horizontal spaces while preserving intentional `\\n\\n` paragraph breaks."""
    if text is None:
        return ""
    val = str(text).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not val:
        return ""
    paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", val) if p.strip()]
    return "\n\n".join(paras)


def _parse_facts_input(raw: Optional[Union[Sequence[str], str]]) -> List[str]:
    if not raw:
        return []
    if isinstance(raw, str):
        lines = [line.lstrip("-•*0123456789. ").strip() for line in re.split(r"[\r\n;]+", raw) if line.strip()]
        return [_clean_text(x) for x in lines if _clean_text(x)]
    return [_clean_text(item) for item in raw if _clean_text(item)]


def _phrase_matches_word_boundary(phrase: str, lowered_accented: str, lowered_no_accent: str, strict_diacritics: bool = False) -> bool:
    """
    Khớp cụm từ theo ranh giới từ đầy đủ để tránh bắt nhầm tiền tố (VD: 'bán độ' không bắt nhầm 'bạn đọc' / 'bản đồ';
    'cá độ' không bắt nhầm 'cả đội').
    """
    p_acc = unicodedata.normalize("NFC", phrase).lower().strip()
    p_no = _strip_accents_lower(phrase).strip()
    if not p_no:
        return False
    if re.search(rf"(?<![\wÀ-ỹ]){re.escape(p_acc)}(?![\wÀ-ỹ])", lowered_accented):
        return True
    if strict_diacritics:
        # Chỉ khớp bản không dấu khi văn bản gốc thực sự viết chữ ASCII không dấu đó (không phải 'bản đồ' hay 'cả đội')
        return bool(re.search(rf"(?<![\wÀ-ỹ]){re.escape(p_no)}(?![\wÀ-ỹ])", lowered_accented))
    return bool(re.search(rf"(?<![a-z0-9]){re.escape(p_no)}(?![a-z0-9])", lowered_no_accent))


_AMBIGUOUS_SPAM_DIACRITIC_PHRASES: Set[str] = {"bán độ", "cá độ"}


def _strip_chatbot_leakage_sentences(text: str) -> str:
    if not text:
        return ""
    raw_paras = re.split(r"\n{2,}", str(text).replace("\r\n", "\n").strip())
    kept_paras: List[str] = []
    for para in raw_paras:
        p_clean = para.strip()
        if not p_clean:
            continue
        sentences = re.split(r"(?<=[.!?])\s+", p_clean)
        kept_sents: List[str] = []
        for sent in sentences:
            low_acc = unicodedata.normalize("NFC", sent).lower()
            low_no = _strip_accents_lower(sent)
            if any(_phrase_matches_word_boundary(p, low_acc, low_no) for p in CHATBOT_LEAKAGE_PHRASES):
                continue
            kept_sents.append(sent)
        if kept_sents:
            kept_paras.append(" ".join(kept_sents).strip())
    return "\n\n".join(kept_paras).strip()


def _infer_category(
    mode: str,
    topic: str,
    explicit_category: Optional[str],
    *,
    topic_intent: Optional[str] = None,
) -> str:
    if explicit_category and str(explicit_category).strip():
        return normalize_category(explicit_category)
    if mode in ("AI_EVENT", "AI_EVENT_BRIEF"):
        return "Sự kiện SPORTY"
    if mode == "AI_COMMUNITY_DIGEST":
        return "Nhịp đập cộng đồng"

    low = _strip_accents_lower(topic)
    if any(k in low for k in ("dinh duong", "the luc", "chan thuong", "khoi dong", "phuc hoi", "gian co", "nhay", "tiep dat", "chay bo", "suc khoe")):
        return "Dinh dưỡng & Thể lực"
    if any(k in low for k in ("vot", "giay", "day cuoc", "cang cuoc", "san bai", "dung cu", "mat san", "thoi tiet", "chon bong")):
        return "Dụng cụ & Sân bãi"
    if any(k in low for k in ("chien thuat", "luat", "doi hinh", "phong ngu", "tan cong", "futsal", "xoay vong")):
        return "Chiến thuật & Luật chơi"
    if any(k in low for k in ("cong dong", "cap keo", "elo", "giao luu", "bang xep hang", "lich su", "phong trao", "hoc duong", "truyen cam hung")):
        return "Nhịp đập cộng đồng"
    if any(k in low for k in ("giai dau", "uu dai", "khuyen mai", "khai truong", "su kien")):
        return "Sự kiện SPORTY"
    if str(topic_intent or "").strip().upper() in ("CLUB_STORY", "GENERAL_EDITORIAL"):
        return "Nhịp đập cộng đồng"
    return "Cẩm nang kỹ thuật"


def _normalize_fingerprint_tokens(raw_text: str) -> str:
    """
    Chuẩn hóa văn bản fingerprint: chữ thường, loại dấu câu thừa, lọc stopwords tiếng Việt cơ bản,
    giữ gọn <= 600 ký tự khớp cột NVARCHAR(600) trong DB.
    """
    cleaned = re.sub(r"[^\w\sÀ-ỹ]", " ", str(raw_text or "").lower())
    tokens = [tok for tok in cleaned.split() if len(tok) > 1 and tok not in _VN_STOPWORDS]
    return " ".join(tokens)[:600]


def compute_semantic_fingerprint(
    title: str,
    summary_bullets: Sequence[str],
    sport_type: str = "",
    category: str = "",
    sections: Optional[Sequence[Dict[str, Any]]] = None,
) -> str:
    """
    Tạo chuỗi đặc trưng ngữ nghĩa chuẩn hóa (<= 600 ký tự) kết hợp
    `sport_type + title + 3 summary_bullets + H2 headings`, đã lọc stopwords tiếng Việt.
    """
    parts: List[str] = []
    if sport_type:
        parts.append(_clean_text(sport_type))
    if title:
        parts.append(_clean_text(title))
    for bullet in (summary_bullets or [])[:3]:
        cb = _clean_text(bullet)
        if cb:
            parts.append(cb)
    for sec in (sections or [])[:4]:
        if isinstance(sec, dict):
            h = _clean_text(sec.get("heading") or sec.get("title") or "")
            if h:
                parts.append(h)
    if not parts and category:
        parts.append(_clean_text(category))
    return _normalize_fingerprint_tokens(" ".join(parts))


def _tfidf_blended_similarities(candidate: str, corpus: List[str]) -> List[float]:
    """
    Đo cosine similarity trên CPU (< 5ms) bằng tổ hợp
    `TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5))` và `TfidfVectorizer(ngram_range=(1, 2))`.
    """
    cand = _clean_text(candidate).lower()
    if not cand or not corpus:
        return []

    docs = [cand] + corpus
    n = len(corpus)
    word_sims = [0.0] * n
    char_sims = [0.0] * n

    try:
        vec_w = TfidfVectorizer(ngram_range=(1, 2), min_df=1)
        mat_w = vec_w.fit_transform(docs)
        word_sims = [float(x) for x in cosine_similarity(mat_w[0:1], mat_w[1:]).ravel()]
    except ValueError:
        pass

    try:
        vec_c = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=1)
        mat_c = vec_c.fit_transform(docs)
        char_sims = [float(x) for x in cosine_similarity(mat_c[0:1], mat_c[1:]).ravel()]
    except ValueError:
        pass

    blended: List[float] = []
    for i in range(n):
        if cand == corpus[i]:
            blended.append(1.0)
        else:
            score = 0.45 * word_sims[i] + 0.55 * char_sims[i]
            blended.append(round(min(1.0, max(0.0, score)), 4))
    return blended


def compute_semantic_similarity_and_fingerprint(
    candidate_text: Union[str, Dict[str, Any]],
    recent_articles: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
) -> Dict[str, Any]:
    """
    Tính `semantic_fingerprint` (<= 600 ký tự) và độ trùng lặp ngữ nghĩa trên CPU (< 5ms, 0% VRAM)
    so với tối đa 50 bài viết gần nhất (hỗ trợ cả dict `{slug, title, semantic_fingerprint, ...}` lẫn chuỗi).
    Trả về:
    {
        "semantic_fingerprint": str,
        "similarity_score": float,
        "max_similarity": float,
        "title_similarity": float,
        "matched_slug": Optional[str],
        "is_duplicate": bool,
    }
    """
    cand_title = ""
    if isinstance(candidate_text, dict):
        cand_title = _clean_text(candidate_text.get("title"))
        cand_fp = compute_semantic_fingerprint(
            title=cand_title,
            summary_bullets=candidate_text.get("summary_bullets") or [],
            sport_type=_clean_text(candidate_text.get("sport_type")),
            category=_clean_text(candidate_text.get("category")),
            sections=candidate_text.get("sections") or [],
        )
    else:
        raw_str = _clean_text(candidate_text)
        cand_fp = _normalize_fingerprint_tokens(raw_str)
        # Nếu chuỗi có dạng "tiêu đề | ý 1 | ý 2", lấy vế đầu làm title proxy
        if "|" in raw_str:
            cand_title = _clean_text(raw_str.split("|", 1)[0])
        elif "\n" in raw_str:
            cand_title = _clean_text(raw_str.splitlines()[0])

    if not cand_fp or not recent_articles:
        return {
            "semantic_fingerprint": cand_fp,
            "similarity_score": 0.0,
            "max_similarity": 0.0,
            "title_similarity": 0.0,
            "matched_slug": None,
            "is_duplicate": False,
        }

    recent_slice = list(recent_articles)[:50]
    recent_fps: List[str] = []
    recent_slugs: List[Optional[str]] = []
    recent_titles: List[str] = []

    for item in recent_slice:
        if isinstance(item, dict):
            slug = str(item.get("slug") or "").strip() or None
            title_i = _clean_text(item.get("title"))
            fp_i = _clean_text(item.get("semantic_fingerprint"))
            if fp_i:
                fp_norm = _normalize_fingerprint_tokens(fp_i)
            else:
                fp_norm = compute_semantic_fingerprint(
                    title=title_i,
                    summary_bullets=item.get("summary_bullets") or [],
                    sport_type=_clean_text(item.get("sport_type")),
                    category=_clean_text(item.get("category")),
                    sections=item.get("sections") or [],
                )
            if fp_norm:
                recent_fps.append(fp_norm)
                recent_slugs.append(slug)
                recent_titles.append(_normalize_fingerprint_tokens(title_i) if title_i else "")
        elif isinstance(item, str) and _clean_text(item):
            norm_s = _normalize_fingerprint_tokens(item)
            if norm_s:
                recent_fps.append(norm_s)
                recent_slugs.append(None)
                recent_titles.append("")

    if not recent_fps:
        return {
            "semantic_fingerprint": cand_fp,
            "similarity_score": 0.0,
            "max_similarity": 0.0,
            "title_similarity": 0.0,
            "matched_slug": None,
            "is_duplicate": False,
        }

    fp_sims = _tfidf_blended_similarities(cand_fp, recent_fps)
    best_idx = max(range(len(fp_sims)), key=lambda i: fp_sims[i])
    best_sim = fp_sims[best_idx]
    matched_slug = recent_slugs[best_idx]

    # Tính riêng title_similarity khi có tiêu đề của bài ứng viên và bài gần đây
    best_title_sim = 0.0
    cand_title_norm = _normalize_fingerprint_tokens(cand_title) if cand_title else ""
    if cand_title_norm:
        valid_title_pairs = [(i, t) for i, t in enumerate(recent_titles) if t]
        if valid_title_pairs:
            t_corpus = [t for _, t in valid_title_pairs]
            t_sims = _tfidf_blended_similarities(cand_title_norm, t_corpus)
            t_best_pos = max(range(len(t_sims)), key=lambda j: t_sims[j])
            best_title_sim = t_sims[t_best_pos]
            if best_title_sim >= TITLE_DEDUP_THRESHOLD and best_sim < SEMANTIC_DEDUP_THRESHOLD:
                orig_idx = valid_title_pairs[t_best_pos][0]
                matched_slug = recent_slugs[orig_idx] or matched_slug

    is_dup = (best_sim >= SEMANTIC_DEDUP_THRESHOLD) or (best_title_sim >= TITLE_DEDUP_THRESHOLD)
    return {
        "semantic_fingerprint": cand_fp,
        "similarity_score": round(best_sim, 4),
        "max_similarity": round(best_sim, 4),
        "title_similarity": round(best_title_sim, 4),
        "matched_slug": matched_slug if (best_sim > 0.0 or best_title_sim > 0.0) else None,
        "is_duplicate": bool(is_dup),
    }


def max_semantic_similarity(
    candidate_fp: str,
    recent_fingerprints: Optional[Sequence[Union[str, Dict[str, Any]]]],
) -> float:
    """Wrapper tương thích ngược trả về `similarity_score` (`0.0..1.0`)."""
    res = compute_semantic_similarity_and_fingerprint(candidate_fp, recent_fingerprints)
    return float(res["similarity_score"])


def _extract_monetary_values(text: str) -> List[Tuple[str, int]]:
    if not text:
        return []
    results: List[Tuple[str, int]] = []
    for m in re.finditer(r"(?<!\d)(\d+(?:[.,]\d+)?)\s*(triệu|trieu|tr)(?:\s*(?:đồng|dong|vnđ|vnd|đ))?\b", text, flags=re.IGNORECASE):
        raw = m.group(0).strip()
        num_str = m.group(1).replace(",", ".")
        try:
            val = int(round(float(num_str) * 1_000_000))
            if val > 0:
                results.append((raw, val))
        except Exception:
            continue

    for m in re.finditer(r"(?<!\d)(\d+(?:[.,]\d+)?)\s*(k|nghìn|nghin|ngàn|ngan)(?:\s*(?:đồng|dong|vnđ|vnd|đ))?(?![a-zA-ZÀ-ỹ])", text, flags=re.IGNORECASE):
        raw = m.group(0).strip()
        num_str = m.group(1).replace(",", ".")
        try:
            val = int(round(float(num_str) * 1_000))
            if val > 0:
                results.append((raw, val))
        except Exception:
            continue

    for m in re.finditer(r"(?<!\d)(\d{1,3}(?:[.,]\d{3})+|\d{4,})\s*(vnđ|vnd|đồng|dong|đ)(?![a-zA-ZÀ-ỹ])", text, flags=re.IGNORECASE):
        raw = m.group(0).strip()
        digits = re.sub(r"[.,]", "", m.group(1))
        try:
            val = int(digits)
            if val > 0:
                results.append((raw, val))
        except Exception:
            continue

    return results


def _extract_percentages(text: str) -> List[Tuple[str, float]]:
    if not text:
        return []
    out: List[Tuple[str, float]] = []
    for m in re.finditer(r"(?<!\d)(\d+(?:[.,]\d+)?)\s*%", text):
        raw = m.group(0).strip()
        try:
            out.append((raw, round(float(m.group(1).replace(",", ".")), 2)))
        except Exception:
            continue
    return out


def _extract_voucher_codes(text: str) -> List[str]:
    if not text:
        return []
    codes: List[str] = []
    seen: Set[str] = set()
    for m in _UPPER_VOUCHER_RE.finditer(text):
        tok = m.group(0).strip()
        if tok in _SAFE_SPORTS_ACRONYMS:
            continue
        # Tránh nhầm định dạng mã giải kiểu U19 / W50 / Q1 / Q7
        if re.match(r"^[A-Z]{1,2}\d{1,2}$", tok):
            continue
        if tok not in seen:
            seen.add(tok)
            codes.append(tok)
    return codes


def _extract_explicit_dates(text: str) -> List[Tuple[str, Tuple[int, int]]]:
    """
    Trích xuất ngày tháng dạng `dd/mm` hoặc `dd/mm/yyyy`.
    Bỏ qua các tỷ lệ phân số không phải ngày như `8/10 điểm`, `12/16 đội`, `5/5 sao`.
    """
    if not text:
        return []
    out: List[Tuple[str, Tuple[int, int]]] = []
    ratio_after = ("diem", "doi", "suat", "nguoi", "sao", "buoi", "tran", "set", "van", "tuan", "ngay", "thang", "lan", "mon")
    for m in _EXPLICIT_DATE_RE.finditer(text):
        day_i = int(m.group(1))
        mon_i = int(m.group(2))
        year_s = m.group(3)
        if not (1 <= day_i <= 31 and 1 <= mon_i <= 12):
            continue
        end = m.end()
        after = _strip_accents_lower(text[end:min(len(text), end + 18)]).lstrip()
        if not year_s and any(after.startswith(tok) for tok in ratio_after):
            continue
        if not year_s and day_i <= mon_i and "ngay" not in _strip_accents_lower(text[max(0, m.start() - 12):m.start()]):
            # Dạng 3/4, 5/10 không có chữ "ngày" và không có năm thường là phân số
            if day_i <= 10 and mon_i <= 10:
                continue
        out.append((m.group(0), (day_i, mon_i)))
    return out


def _extract_scorelines(text: str) -> List[Tuple[str, Tuple[int, int]]]:
    if not text:
        return []
    out: List[Tuple[str, Tuple[int, int]]] = []
    score_hints = (
        "ty so", "ti so", "thang", "thua", "hoa", "chung cuoc", "ket qua",
        "vuot qua", "ha guc", "danh bai", "chung ket", "ban ket", "set", "van dau",
    )
    skip_after_tokens = (
        "gio", "phut", "giay", "ngay", "tuan", "thang", "nam", "tuoi", "doi", "nguoi",
        "suat", "lan", "buoi", "hiep", "tu", "muc", "buoc", "cau", "bai", "san",
        "%", "°", "cm", "mm", "kg", "km", "lbs", "lb", "m ", "h",
    )
    skip_before_endings = (
        "tu", "khoang", "tam", "gom", "giai doan", "ngay", "thang",
        "khung gio", "top", "nhom", "san", "loai", "cap",
    )

    for m in re.finditer(r"(?<![/\d:-])\b(\d{1,2})\s*[-–]\s*(\d{1,2})\b(?![/\d:-])", text):
        raw = m.group(0).strip()
        start, end = m.span()
        before = _strip_accents_lower(text[max(0, start - 28):start])
        after = _strip_accents_lower(text[end:min(len(text), end + 24)])
        a, b = int(m.group(1)), int(m.group(2))
        if not (0 <= a <= 30 and 0 <= b <= 30):
            continue

        context_window = before + " " + after
        if any(h in context_window for h in score_hints):
            out.append((raw, (a, b)))
            continue

        after_clean = after.lstrip()
        before_clean = before.rstrip()
        if any(after_clean.startswith(tok) for tok in skip_after_tokens):
            continue
        if any(re.search(rf"(?:^|\s){re.escape(tok)}$", before_clean) for tok in skip_before_endings):
            continue
        if a > b or a == 0 or b == 0 or max(a, b) >= 11:
            out.append((raw, (a, b)))
    return out


def _extract_measurements(text: str) -> List[Tuple[str, str, float]]:
    if not text:
        return []
    unit_map = {
        "cm": "cm", "mm": "mm", "m": "m", "mét": "m", "met": "m",
        "lbs": "lbs", "lb": "lbs", "kg": "kg", "gram": "g", "gam": "g", "g": "g",
    }
    out: List[Tuple[str, str, float]] = []
    pattern = r"(?<!\d)(\d+(?:[.,]\d+)?)\s*(cm|mm|lbs|lb|kg|gram|gam|mét|met|m|g)(?![a-zA-ZÀ-ỹ])"
    for m in re.finditer(pattern, text, flags=re.IGNORECASE):
        raw = m.group(0).strip()
        unit = unit_map.get(m.group(2).lower(), m.group(2).lower())
        try:
            val = round(float(m.group(1).replace(",", ".")), 2)
            out.append((raw, unit, val))
        except Exception:
            continue
    return out


def _vietnamese_diacritics_ratio(text: str) -> float:
    letters = [ch for ch in str(text or "") if ch.isalpha()]
    if not letters:
        return 0.0
    diacritics = sum(1 for ch in letters if ch in _VIETNAMESE_DIACRITIC_CHARS)
    return diacritics / len(letters)


def _has_dangling_sentence(texts: Sequence[str]) -> bool:
    for raw in texts:
        t = _clean_text(raw)
        if len(t) < 35:
            continue
        if t.endswith((",", ";", ":", "(", "[", "–", "-", "...")):
            return True
        if t[-1] not in ".!?\"”')":
            last_word = _strip_accents_lower(t.split()[-1]) if t.split() else ""
            if last_word in _DANGLING_CONNECTORS:
                return True
    return False


def _normalize_article_payload(raw_data: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(raw_data, dict):
        return None

    title = _clean_text(raw_data.get("title"))
    raw_bullets = raw_data.get("summary_bullets") or raw_data.get("bullets") or raw_data.get("summary") or []
    if isinstance(raw_bullets, str):
        raw_bullets = [line.lstrip("-•*0123456789. ").strip() for line in raw_bullets.splitlines() if line.strip()]
    bullets: List[str] = []
    if isinstance(raw_bullets, list):
        for item in raw_bullets:
            cleaned = _clean_text(item).lstrip("-•* ").strip()
            if cleaned:
                bullets.append(cleaned)

    raw_sections = raw_data.get("sections") or []
    sections: List[Dict[str, str]] = []
    if isinstance(raw_sections, list):
        for idx_sec, sec in enumerate(raw_sections):
            if isinstance(sec, dict):
                heading = _clean_text(sec.get("heading") or sec.get("title") or sec.get("h2"))
                body = _clean_multiline_body(sec.get("body") or sec.get("content") or sec.get("text"))
                if heading and body:
                    sections.append({"heading": heading, "body": body})
            elif isinstance(sec, str) and len(sec.strip()) >= 30:
                s_str = sec.strip()
                if "\n" in s_str:
                    h_part, b_part = s_str.split("\n", 1)
                    heading = _clean_text(h_part).lstrip("#0123456789. -")
                    body = _clean_multiline_body(b_part)
                elif ":" in s_str[:90]:
                    h_part, b_part = s_str.split(":", 1)
                    heading = _clean_text(h_part).lstrip("#0123456789. -")
                    body = _clean_multiline_body(b_part)
                else:
                    heading = f"Phân tích chuyên môn phần {idx_sec + 1}"
                    body = _clean_multiline_body(s_str)
                if heading and body:
                    sections.append({"heading": heading, "body": body})

    tip = _clean_text(
        raw_data.get("court_tip")
        or raw_data.get("practical_tip")
        or raw_data.get("tip")
        or raw_data.get("sporty_tip")
        or ""
    )

    return {
        "title": title,
        "summary_bullets": bullets[:3],
        "sections": sections[:6],
        "court_tip": tip,
        "practical_tip": tip,
    }


def _build_digest_content(sections: List[Dict[str, str]], court_tip: str) -> str:
    blocks: List[str] = []
    for sec in sections:
        heading = _clean_text(sec.get("heading"))
        body = _clean_multiline_body(sec.get("body"))
        if heading and body:
            blocks.append(f"{heading}\n{body}")
        elif body:
            blocks.append(body)
    tip = _clean_text(court_tip)
    if tip:
        blocks.append(f"Mẹo ra sân SPORTY: {tip}")
    return "\n\n".join(blocks).strip()


def _collect_source_corpus(
    topic: str,
    fact_bullets: Optional[Sequence[str]],
    verified_facts: Optional[Union[Sequence[str], str]],
    fact_sheet: Optional[Dict[str, Any]],
) -> Tuple[str, List[str]]:
    parts: List[str] = []
    if topic:
        parts.append(str(topic))
    clean_fb = _parse_facts_input(fact_bullets)
    clean_vf = _parse_facts_input(verified_facts)
    parts.extend(clean_fb)
    parts.extend(clean_vf)

    if isinstance(fact_sheet, dict):
        for key in ("title", "subtitle"):
            if fact_sheet.get(key):
                parts.append(str(fact_sheet[key]))
        for list_key in ("allowed_numbers", "facts_bullets", "fact_bullets"):
            val = fact_sheet.get(list_key)
            if isinstance(val, (list, tuple)):
                parts.extend(str(x) for x in val if x is not None)
            elif isinstance(val, str) and val.strip():
                parts.append(val.strip())
        meta = fact_sheet.get("meta")
        if isinstance(meta, dict):
            for mv in meta.values():
                if isinstance(mv, (str, int, float)):
                    parts.append(str(mv))
    return " ".join(parts), clean_vf


def evaluate_article_quality_gate(
    article_data: Optional[Dict[str, Any]] = None,
    *,
    title: Optional[str] = None,
    summary_bullets: Optional[Sequence[str]] = None,
    sections: Optional[Sequence[Dict[str, Any]]] = None,
    digest_content: Optional[str] = None,
    court_tip: Optional[str] = None,
    practical_tip: Optional[str] = None,
    sport_type: Optional[str] = None,
    mode: str = "AI_TOPIC",
    topic: str = "",
    fact_sheet: Optional[Dict[str, Any]] = None,
    verified_facts: Optional[Union[Sequence[str], str]] = None,
    fact_bullets: Optional[Sequence[str]] = None,
    recent_articles: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
    recent_fingerprints: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
    min_auto_publish_score: int = 85,
    length: str = "standard",
) -> Dict[str, Any]:
    """
    Cổng Kiểm Duyệt Tự Động 5 Tầng (Deterministic CPU < 15ms, 0% VRAM):
    - G1: Tiếng Việt chuẩn dấu + chặn CJK/Cyrillic/`\\ufffd`/câu bỏ lửng + cấu trúc JSON.
    - G2: Chặn giọng Chatbot đặt sân, trích dẫn/URL báo ngoài, từ khóa cá độ/spam.
    - G3: Đối chiếu claim rủi ro cao (tiền VNĐ, %, mã voucher, SĐT, ngày cụ thể, tỷ số, thông số chuẩn)
          -> `UNGROUNDED_NUMERIC_CLAIM` trong `critical_errors`.
    - G4: CPU Semantic Dedup (`similarity_score >= 0.72` hoặc `title_similarity >= 0.80`)
          -> `SEMANTIC_DUPLICATE_DETECTED` trong `critical_errors`.
    - G5: Điểm 5 thành phần (`25 + 20 + 20 + 20 + 15 = 100`) & `auto_publish_eligible` / `recommended_status`.
    """
    critical_errors: List[str] = []
    hard_errors: List[str] = []
    warnings: List[str] = []
    ungrounded_numbers: List[str] = []

    def _add_critical(code: str, detail_msg: str, is_hard: bool = True) -> None:
        if code not in critical_errors:
            critical_errors.append(code)
        if is_hard and detail_msg not in hard_errors:
            hard_errors.append(detail_msg)
        if detail_msg not in warnings:
            warnings.append(detail_msg)

    art: Dict[str, Any] = dict(article_data) if isinstance(article_data, dict) else {}
    if title is not None:
        art["title"] = title
    if summary_bullets is not None:
        art["summary_bullets"] = list(summary_bullets)
    if sections is not None:
        art["sections"] = list(sections)
    if digest_content is not None:
        art["digest_content"] = digest_content
    if court_tip is not None:
        art["court_tip"] = court_tip
    if practical_tip is not None:
        art["practical_tip"] = practical_tip
    if sport_type is not None:
        art["sport_type"] = sport_type

    if not art:
        return {
            "quality_score": 0,
            "breakdown": {"structure": 0, "length": 0, "language_tone": 0, "fact_fidelity": 0, "semantic_novelty": 0},
            "critical_errors": ["MISSING_REQUIRED_STRUCTURE"],
            "warnings": ["Dữ liệu bài viết không hợp lệ hoặc bị rỗng."],
            "ungrounded_numbers": [],
            "diacritics_ratio": 0.0,
            "similarity_score": 0.0,
            "max_similarity": 0.0,
            "title_similarity": 0.0,
            "matched_slug": None,
            "semantic_fingerprint": "",
            "auto_publish_eligible": False,
            "recommended_status": "NEEDS_REVIEW",
            "passed": False,
            "hard_errors": ["Dữ liệu bài viết không hợp lệ."],
            "quality_warnings": ["Dữ liệu bài viết không hợp lệ hoặc bị rỗng."],
            "has_critical_warning": True,
        }

    clean_title = _clean_text(art.get("title"))
    clean_bullets = [_clean_text(b) for b in (art.get("summary_bullets") or []) if _clean_text(b)]
    clean_sections = [
        {"heading": _clean_text(s.get("heading")), "body": _clean_text(s.get("body"))}
        for s in (art.get("sections") or [])
        if isinstance(s, dict) and _clean_text(s.get("heading")) and _clean_text(s.get("body"))
    ]
    clean_tip = _clean_text(art.get("court_tip") or art.get("practical_tip") or "")
    clean_digest = _clean_text(art.get("digest_content"))

    # --- G1: Cấu trúc + Ngôn ngữ Tiếng Việt + Chặn ký tự lỗi/ngoại lai ---
    structure_score = 0
    if len(clean_title) >= 12:
        structure_score += 5
    else:
        _add_critical("MISSING_REQUIRED_STRUCTURE", "Tiêu đề quá ngắn hoặc bị trống.")

    if len(clean_bullets) >= 3:
        structure_score += 7
    elif len(clean_bullets) == 2:
        structure_score += 4
        warnings.append("Bài viết chỉ có 2 ý tóm tắt thay vì 3 ý chuẩn.")
    else:
        _add_critical("MISSING_REQUIRED_STRUCTURE", "Thiếu các ý tóm tắt chính (cần 3 gạch đầu dòng).")

    if len(clean_sections) >= 3:
        structure_score += 8
    elif len(clean_sections) == 2:
        structure_score += 4
        warnings.append("Bài viết chỉ có 2 mục H2 (khuyến nghị 3–4 mục).")
    else:
        _add_critical("MISSING_REQUIRED_STRUCTURE", "Thiếu các mục phân tích H2 (cần tối thiểu 3 mục).")

    if len(clean_tip) >= 15:
        structure_score += 5
    else:
        warnings.append("Thiếu hộp Mẹo ra sân SPORTY cụ thể.")

    full_parts = [clean_title] + clean_bullets + [f"{s['heading']} {s['body']}" for s in clean_sections] + [clean_tip]
    if clean_digest and not clean_sections:
        full_parts.append(clean_digest)
    full_text = "\n".join(p for p in full_parts if p).strip()
    word_count = len(full_text.split())

    norm_len_gate = str(length or "standard").strip().lower()
    min_words = LENGTH_CONFIG.get(norm_len_gate, LENGTH_CONFIG["standard"])["min_words"]
    if word_count < min_words:
        _add_critical(
            "MISSING_REQUIRED_STRUCTURE",
            f"Bài viết quá ngắn ({word_count} từ, yêu cầu tối thiểu {min_words} từ).",
        )

    # Thành phần độ dài tạp chí (0..20)
    if norm_len_gate == "short":
        if 150 <= word_count <= 600:
            length_score = 20
        elif 100 <= word_count < 150 or word_count > 600:
            length_score = 16
        else:
            length_score = 8
    elif norm_len_gate == "deep":
        if 700 <= word_count <= 1300:
            length_score = 20
        elif 500 <= word_count < 700 or word_count > 1300:
            length_score = 15
        elif 350 <= word_count < 500:
            length_score = 10
        else:
            length_score = 4
    else:
        if 450 <= word_count <= 1050:
            length_score = 20
        elif 350 <= word_count < 450 or (1050 < word_count <= 1300):
            length_score = 15
        elif 250 <= word_count < 350:
            length_score = 10
        else:
            length_score = 4

    language_score = 20

    if "\ufffd" in full_text:
        _add_critical("ENCODING_CORRUPTION", "Phát hiện ký tự lỗi mã hóa (\\ufffd) trong nội dung bài viết.")
        language_score = 0

    cjk_hits = _CJK_REGEX.findall(full_text)
    cyr_hits = _CYRILLIC_REGEX.findall(full_text)
    if cjk_hits or cyr_hits:
        _add_critical(
            "FOREIGN_SCRIPT_LEAKAGE",
            f"Phát hiện ký tự ngoại lai không hợp lệ (CJK={len(cjk_hits)}, Cyrillic={len(cyr_hits)}) trong bài tiếng Việt.",
        )
        language_score = 0

    diacritics_ratio = round(_vietnamese_diacritics_ratio(full_text), 4)
    if diacritics_ratio < 0.08:
        _add_critical(
            "LOW_VN_DIACRITICS",
            f"Tỷ lệ dấu tiếng Việt quá thấp ({diacritics_ratio:.1%}), nghi ngờ văn bản mất dấu hoặc sai ngôn ngữ.",
        )
        language_score = 0
    elif diacritics_ratio < 0.12:
        warnings.append(f"Tỷ lệ dấu tiếng Việt hơi thấp ({diacritics_ratio:.1%}), nên rà soát lại câu chữ.")
        language_score = max(0, language_score - 6)

    if _has_dangling_sentence([s["body"] for s in clean_sections] + ([clean_tip] if clean_tip else [])):
        _add_critical("UNCLOSED_DANGLING_SENTENCE", "Phát hiện đoạn văn bị cắt cụt hoặc kết thúc bỏ lửng chưa trọn câu.")
        language_score = max(0, language_score - 8)

    lowered_no_accent = _strip_accents_lower(full_text)

    # --- G2: Chặn rò rỉ giọng Chatbot + trích dẫn báo ngoài/URL + cá độ/spam ---
    lowered_accented = full_text.lower()
    leaked_hits = [
        p for p in CHATBOT_LEAKAGE_PHRASES
        if re.search(rf"(?<!\w){re.escape(_strip_accents_lower(p))}(?!\w)", lowered_no_accent)
    ]
    if leaked_hits:
        _add_critical(
            "CHATBOT_PERSONA_LEAKAGE",
            f"Phát hiện rò rỉ giọng Chatbot Đặt sân: {', '.join(leaked_hits[:3])}.",
        )
        language_score = 0

    ext_urls = _EXTERNAL_URL_RE.findall(full_text)
    ext_press = _EXTERNAL_PRESS_RE.findall(lowered_no_accent)
    if ext_urls or ext_press:
        sample_ext = (ext_urls[:2] + ext_press[:2])[:3]
        _add_critical(
            "EXTERNAL_SOURCE_LEAKAGE",
            f"Phát hiện liên kết ngoài hoặc trích dẫn nguồn báo chí bên thứ 3: {', '.join(sample_ext)}.",
        )
        language_score = 0

    # Khớp ranh giới từ chính xác (tránh trùng giả 'cả đội'/'bản đồ'/'cơ bản đồng')
    accent_sensitive_spam = {"bán độ", "cá độ"}
    spam_hits: List[str] = []
    for p in BLOCKED_SPAM_PHRASES:
        if p in accent_sensitive_spam:
            if re.search(rf"(?<!\w){re.escape(p)}(?!\w)", lowered_accented):
                spam_hits.append(p)
        else:
            if re.search(rf"(?<!\w){re.escape(_strip_accents_lower(p))}(?!\w)", lowered_no_accent):
                spam_hits.append(p)
    if spam_hits:
        _add_critical(
            "SPAM_GAMBLING_BLOCKED",
            f"Phát hiện từ khóa bị cấm (cá độ/spam): {', '.join(spam_hits[:3])}.",
        )
        language_score = 0

    # --- G3: Đối chiếu Claim Rủi Ro Cao & Số Liệu (Numeric / Fact Grounding) ---
    source_corpus, clean_verified_facts = _collect_source_corpus(topic, fact_bullets, verified_facts, fact_sheet)
    fact_score = 20

    # 3a. Mốc tiền tệ VNĐ (kiểm tra trên MỌI chế độ kể cả AI_TOPIC để chặn bịa giá tiền)
    src_money_vals: Set[int] = {val for _, val in _extract_monetary_values(source_corpus)}
    seen_money: Set[int] = set()
    for raw_m, val_m in _extract_monetary_values(full_text):
        if val_m not in src_money_vals and val_m not in seen_money:
            seen_money.add(val_m)
            ungrounded_numbers.append(raw_m)
            _add_critical(
                "UNGROUNDED_NUMERIC_CLAIM",
                f"Phát hiện mốc tiền chưa có trong dữ liệu nguồn: '{raw_m}' — cần Admin kiểm chứng.",
                is_hard=False,
            )
            fact_score = max(0, fact_score - 10)

    # 3b. Phần trăm % (ưu đãi / giảm giá / số liệu %)
    src_pct_vals: Set[float] = {val for _, val in _extract_percentages(source_corpus)}
    seen_pct: Set[float] = set()
    for raw_p, val_p in _extract_percentages(full_text):
        if val_p not in src_pct_vals and val_p not in seen_pct:
            seen_pct.add(val_p)
            ungrounded_numbers.append(raw_p)
            _add_critical(
                "UNGROUNDED_NUMERIC_CLAIM",
                f"Phát hiện tỷ lệ phần trăm chưa có trong dữ liệu nguồn: '{raw_p}' — cần Admin kiểm chứng.",
                is_hard=False,
            )
            fact_score = max(0, fact_score - 10)

    # 3c. Mã voucher in hoa (VD: VIP999, P3AB545, SPORTY50)
    src_vouchers: Set[str] = set(_extract_voucher_codes(source_corpus))
    for code in _extract_voucher_codes(full_text):
        if code not in src_vouchers and code.upper() not in source_corpus.upper():
            ungrounded_numbers.append(code)
            _add_critical(
                "UNGROUNDED_NUMERIC_CLAIM",
                f"Phát hiện mã ưu đãi/voucher chưa có trong dữ liệu nguồn: '{code}' — cần Admin kiểm chứng.",
                is_hard=False,
            )
            fact_score = max(0, fact_score - 10)

    # 3d. Số điện thoại Việt Nam (0\d{9}) — không bao giờ cho phép tự bịa hay lọt PII
    for phone_m in _VN_PHONE_CLAIM_RE.finditer(full_text):
        ph = phone_m.group(0)
        ungrounded_numbers.append(ph)
        _add_critical(
            "UNGROUNDED_NUMERIC_CLAIM",
            f"Phát hiện số điện thoại không hợp lệ trong bài báo: '{ph}' — đã chặn tự đăng.",
            is_hard=False,
        )
        fact_score = max(0, fact_score - 15)

    # 3e. Ngày tháng sự kiện cụ thể (dd/mm hoặc dd/mm/yyyy)
    src_dates: Set[Tuple[int, int]] = {dm for _, dm in _extract_explicit_dates(source_corpus)}
    # Cũng chấp nhận các ngày dạng YYYY-MM-DD trong source_corpus
    for ym in re.finditer(r"\b(\d{4})-(\d{2})-(\d{2})\b", source_corpus):
        src_dates.add((int(ym.group(3)), int(ym.group(2))))
    seen_dates: Set[Tuple[int, int]] = set()
    for raw_d, dm in _extract_explicit_dates(full_text):
        if dm not in src_dates and dm not in seen_dates:
            seen_dates.add(dm)
            ungrounded_numbers.append(raw_d)
            _add_critical(
                "UNGROUNDED_NUMERIC_CLAIM",
                f"Phát hiện ngày sự kiện chưa có trong dữ liệu nguồn: '{raw_d}' — cần Admin kiểm chứng.",
                is_hard=False,
            )
            fact_score = max(0, fact_score - 10)

    # 3f. Tỷ số trận đấu (khi ở chế độ sự kiện hoặc khi có nguồn dữ kiện chuẩn)
    norm_mode = str(mode or "AI_TOPIC").strip().upper()
    if norm_mode in ("AI_EVENT", "AI_EVENT_BRIEF", "AI_COMMUNITY_DIGEST") or bool(clean_verified_facts) or bool(fact_sheet):
        src_scores: Set[Tuple[int, int]] = set()
        for _, (sa, sb) in _extract_scorelines(source_corpus):
            src_scores.add((sa, sb))
            src_scores.add((sb, sa))
        seen_scores: Set[Tuple[int, int]] = set()
        for raw_s, pair in _extract_scorelines(full_text):
            if pair not in src_scores and pair not in seen_scores:
                seen_scores.add(pair)
                ungrounded_numbers.append(raw_s)
                _add_critical(
                    "UNGROUNDED_NUMERIC_CLAIM",
                    f"Phát hiện tỷ số chưa có trong dữ liệu nguồn: '{raw_s}' — cần Admin kiểm chứng.",
                    is_hard=False,
                )
                fact_score = max(0, fact_score - 10)

    # 3g. Thông số đo lường kỹ thuật khi `verified_facts` có nêu chuẩn (cm, m, lbs, kg, g)
    if clean_verified_facts:
        src_meas = _extract_measurements(source_corpus)
        src_units_present: Set[str] = {u for _, u, _ in src_meas}
        src_unit_vals: Dict[str, Set[float]] = {}
        for _, u, v in src_meas:
            src_unit_vals.setdefault(u, set()).add(v)
            if u == "m":
                src_unit_vals.setdefault("cm", set()).add(round(v * 100.0, 2))
            elif u == "cm":
                src_unit_vals.setdefault("m", set()).add(round(v / 100.0, 2))

        seen_meas: Set[Tuple[str, float]] = set()
        for raw_meas, u_out, v_out in _extract_measurements(full_text):
            if u_out not in src_units_present:
                continue
            allowed_vals = src_unit_vals.get(u_out, set())
            if not any(abs(v_out - av) <= 0.15 for av in allowed_vals):
                if (u_out, v_out) not in seen_meas:
                    seen_meas.add((u_out, v_out))
                    ungrounded_numbers.append(raw_meas)
                    _add_critical(
                        "UNGROUNDED_NUMERIC_CLAIM",
                        f"Phát hiện thông số kỹ thuật '{raw_meas}' lệch so với dữ kiện chuẩn (verified_facts).",
                        is_hard=False,
                    )
                    fact_score = max(0, fact_score - 10)

    # --- G4: Khử trùng lặp ngữ nghĩa trên CPU (< 5ms) ---
    merged_recent: List[Union[str, Dict[str, Any]]] = []
    if recent_articles:
        merged_recent.extend(recent_articles)
    if recent_fingerprints:
        merged_recent.extend(recent_fingerprints)

    sim_res = compute_semantic_similarity_and_fingerprint(
        {
            "sport_type": _clean_text(art.get("sport_type")),
            "title": clean_title,
            "summary_bullets": clean_bullets,
            "sections": clean_sections,
        },
        merged_recent[:50] if merged_recent else None,
    )
    similarity_score = float(sim_res["similarity_score"])
    title_similarity = float(sim_res["title_similarity"])
    matched_slug = sim_res["matched_slug"]

    if sim_res["is_duplicate"]:
        slug_note = f" (trùng gần với '{matched_slug}')" if matched_slug else ""
        _add_critical(
            "SEMANTIC_DUPLICATE_DETECTED",
            f"Phát hiện bài viết trùng lặp ngữ nghĩa (similarity={similarity_score:.2f}, title_sim={title_similarity:.2f}){slug_note}.",
            is_hard=False,
        )
        novelty_score = 0
    else:
        novelty_score = int(round(15.0 * max(0.0, 1.0 - similarity_score)))
        novelty_score = max(0, min(15, novelty_score))

    # --- G5: Điểm chất lượng 5 thành phần (0..100) & Quyết định Tự đăng ---
    quality_score = max(0, min(100, structure_score + length_score + language_score + fact_score + novelty_score))
    threshold = max(0, min(100, int(min_auto_publish_score)))
    auto_publish_eligible = (
        quality_score >= threshold
        and len(critical_errors) == 0
        and similarity_score < SEMANTIC_DEDUP_THRESHOLD
        and title_similarity < TITLE_DEDUP_THRESHOLD
    )
    recommended_status = "PUBLISHED" if auto_publish_eligible else "NEEDS_REVIEW"

    return {
        "quality_score": quality_score,
        "breakdown": {
            "structure": structure_score,
            "length": length_score,
            "language_tone": language_score,
            "fact_fidelity": fact_score,
            "semantic_novelty": novelty_score,
        },
        "critical_errors": critical_errors,
        "warnings": warnings,
        "similarity_score": similarity_score,
        "max_similarity": similarity_score,
        "title_similarity": title_similarity,
        "matched_slug": matched_slug,
        "semantic_fingerprint": sim_res["semantic_fingerprint"],
        "auto_publish_eligible": auto_publish_eligible,
        "recommended_status": recommended_status,
        # Tương thích ngược 100% với các caller & test cũ
        "passed": len(hard_errors) == 0,
        "hard_errors": hard_errors,
        "quality_warnings": warnings,
        "ungrounded_numbers": ungrounded_numbers,
        "diacritics_ratio": diacritics_ratio,
        "has_critical_warning": len(critical_errors) > 0,
    }


def validate_generated_article(
    article: Dict[str, Any],
    *,
    mode: str = "AI_TOPIC",
    topic: str = "",
    fact_bullets: Optional[Sequence[str]] = None,
    verified_facts: Optional[Union[Sequence[str], str]] = None,
    fact_sheet: Optional[Dict[str, Any]] = None,
    recent_articles: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
    recent_fingerprints: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
    min_auto_publish_score: int = 85,
    length: str = "standard",
) -> Dict[str, Any]:
    """Wrapper tương thích ngược ủy quyền trực tiếp cho `evaluate_article_quality_gate()`."""
    return evaluate_article_quality_gate(
        article,
        mode=mode,
        topic=topic,
        fact_bullets=fact_bullets,
        verified_facts=verified_facts,
        fact_sheet=fact_sheet,
        recent_articles=recent_articles,
        recent_fingerprints=recent_fingerprints,
        min_auto_publish_score=min_auto_publish_score,
        length=length,
    )


def _default_cta_for_sport(sport_type: str, mode: str = "AI_TOPIC") -> Tuple[str, str]:
    if mode == "AI_COMMUNITY_DIGEST":
        return ("/matchmaking", "Tham gia sàn cáp kèo & cộng đồng SPORTY")
    cta_info = get_default_cta_for_sport(sport_type)
    return (cta_info["cta_url"], cta_info["cta_label"])


def _safe_internal_cta_url(raw_url: Optional[str], fallback: str) -> str:
    return sanitize_internal_cta_url(raw_url, fallback=fallback, strict=False)


def _match_case_replacement(original: str, replacement: str) -> str:
    if not original or not replacement:
        return replacement
    if original.isupper() and len(original) > 1:
        return replacement.upper()
    orig_words = [w for w in original.split() if any(ch.isalpha() for ch in w)]
    if len(orig_words) >= 2 and all(w[0].isupper() for w in orig_words):
        return " ".join(w[0].upper() + w[1:] if w else w for w in replacement.split())
    if original[0].isupper() and replacement[0].islower():
        return replacement[0].upper() + replacement[1:]
    return replacement


def _is_truncated_vietnamese_text(text: str, *, is_court_tip: bool = False) -> bool:
    """Phát hiện câu/đoạn bị cắt cụt (thiếu dấu kết thúc, đuôi '...', chữ cái đơn lẻ 'vs C', hoặc nối từ bỏ lửng)."""
    clean = _clean_text(text)
    if not clean:
        return True
    if clean.endswith(("...", "…", ",", ";", ":", "(", "[", "-", "–", "—", "/")):
        return True
    if re.search(r"(?:\bvs\.?\s+[A-Za-zÀ-ỹ]{1,2}|\s[A-ZÀ-Ỹ])$", clean):
        return True
    if clean[-1] not in ".!?\"”')":
        return True
    words = clean.split()
    if is_court_tip and len(words) < 15:
        return True
    # Check if text before final punctuation ended with dangling connector
    stripped_body = clean.rstrip(".!?\"”') ").strip()
    if stripped_body:
        last_w = _strip_accents_lower(stripped_body.split()[-1])
        if last_w in _DANGLING_CONNECTORS or last_w in {"vs", "v.s", "cac", "nhung", "mot"}:
            return True
    return False


def _ensure_complete_vietnamese_sentence(
    text: str,
    sport_type: str = "Thể thao chung",
    *,
    is_court_tip: bool = False,
    topic_intent: Optional[str] = None,
    freeform_mode: bool = False,
) -> str:
    """
    Bảo đảm `court_tip` hoặc `summary_bullets` là câu tiếng Việt hoàn chỉnh, đúng dấu câu (`.`, `!`, `?`):
    - Phát hiện đoạn bị cắt cụt (`...Livepool vs C`, thiếu dấu chấm cuối, nối từ bỏ lửng).
    - Với `court_tip`: trả về lời khuyên thực tế 22–45 từ khớp bộ môn `sport_type` (hoặc góc nhìn mở phi-SPORTY cho `GENERAL_EDITORIAL`/`CLUB_STORY`/`freeform_mode`) nếu bị cắt cụt hoặc quá ngắn.
    - Với bullet: giữ nguyên các câu trọn vẹn hoặc bổ sung dấu chấm kết thúc chuẩn xác.
    """
    norm_sport = normalize_sport_type(sport_type)
    open_takeaway = bool(freeform_mode or str(topic_intent or "").strip().upper() in ("GENERAL_EDITORIAL", "CLUB_STORY"))
    default_tip = (
        "Hiểu rõ bối cảnh lịch sử, giá trị cốt lõi và hành trình phát triển giúp người đọc cảm nhận trọn vẹn chiều sâu của câu chuyện thể thao."
        if open_takeaway
        else _COMPLETE_SPORT_COURT_TIPS.get(norm_sport, _COMPLETE_SPORT_COURT_TIPS["Thể thao chung"])
    )
    clean = _clean_text(text)

    if not clean:
        if is_court_tip:
            return default_tip
        return (
            "Nội dung trọng tâm phản ánh rõ bối cảnh và góc nhìn nổi bật của chủ đề."
            if open_takeaway
            else f"Góc nhìn chuyên môn thiết thực dành cho người chơi {norm_sport} tại SPORTY."
        )

    if is_court_tip:
        min_tip_w = 14 if open_takeaway else 18
        if not _is_truncated_vietnamese_text(clean, is_court_tip=True):
            wc = len(clean.split())
            if min_tip_w <= wc <= 58:
                return clean
        # Try salvaging complete leading sentence(s) if clean
        complete_sents = [
            s.strip()
            for s in re.findall(r"[^.!?]+[.!?]", clean)
            if s.strip() and not s.strip().endswith("...") and len(s.strip().split()) >= 8
        ]
        if complete_sents:
            salvaged = ""
            for s in complete_sents:
                cand = f"{salvaged} {s}".strip() if salvaged else s
                if len(cand.split()) <= 52:
                    salvaged = cand
                else:
                    break
            if salvaged and min_tip_w <= len(salvaged.split()) <= 52 and not _is_truncated_vietnamese_text(salvaged, is_court_tip=True):
                return salvaged
        return default_tip

    # Summary bullet / generic incomplete sentence repair
    clean = _clean_text_cliches_and_typos(clean, preserve_paragraphs=False)
    if clean.startswith(("...", "…")):
        clean = clean.lstrip(".… ").strip()
    if clean.endswith(("...", "…")):
        clean = clean.rstrip(".… ").strip()
    if re.search(r"(?:\bvs\.?\s+[A-Za-zÀ-ỹ]{1,2}|\s[A-ZÀ-Ỹ])$", clean):
        complete_sents = [s.strip() for s in re.findall(r"[^.!?]+[.!?]", clean) if len(s.strip().split()) >= 8]
        if complete_sents:
            return complete_sents[0]
        # Truncated mid-entity clause (e.g. "...như Livepool vs C"): strip dangling comparison tail or fallback cleanly
        stripped_clause = re.sub(
            r"(?:,\s*)?(?:như|giữa|với|của)\s+[^,.!?]*\bvs\.?\s+[A-Za-zÀ-ỹ]{1,2}$",
            "",
            clean,
            flags=re.IGNORECASE,
        ).strip(" ,;:-–")
        if not stripped_clause or stripped_clause == clean or len(stripped_clause.split()) < 8:
            return default_tip
        clean = stripped_clause
    clean = clean.rstrip(",;:-– ")
    words = clean.split()
    while len(words) > 6 and _strip_accents_lower(words[-1]) in _DANGLING_CONNECTORS:
        words.pop()
    rebuilt = " ".join(words).strip(" ,;:-–")
    if not rebuilt or len(rebuilt.split()) < 4:
        return default_tip if is_court_tip else f"Điểm nhấn chuyên môn {norm_sport} được biên tập riêng cho cộng đồng người chơi SPORTY."
    if rebuilt[0].islower():
        rebuilt = rebuilt[0].upper() + rebuilt[1:]
    if rebuilt[-1] not in ".!?":
        rebuilt += "."
    return rebuilt


_TITLE_DANGLING_TAIL_WORDS: Set[str] = {
    "của", "tại", "trên", "về", "với", "cho", "từ", "giữa", "cùng", "hướng", "đến", "tới",
    "sang", "là", "được", "bị", "giúp", "mang", "làm", "có", "sẽ", "đã", "đang", "dẫn",
    "khiến", "tạo", "nên", "nhằm", "ở", "vào", "ra", "các", "những", "một", "mọi", "nhiều",
    "ít", "và", "hay", "hoặc", "nhưng", "mà", "thì", "để", "qua", "trong", "ngoài", "sau",
    "trước", "khi", "nếu", "tuy", "dù", "bởi", "vì", "do", "theo", "như",
    "không", "chưa", "chỉ", "luôn", "đầy", "rất", "quá", "từng", "vẫn", "còn", "cũng", "hơn", "nhất",
    "khởi", "bảo", "chăm", "cải", "phòng", "kiểm", "nâng", "tối", "tăng", "chất", "hiệu", "điều", "chuẩn", "vượt",
    "chấn", "tổn", "tránh", "giảm", "duy",
    "chiến", "định", "thành", "tuyệt", "bất", "người", "old", "thực", "chuyên",
    "rèn", "luyện", "thể", "giáo", "dinh", "phát", "vận", "cộng", "quốc", "bền", "toàn", "tài", "năng",
}

_COMPLETE_TAIL_BIGRAMS_KEEP: Set[Tuple[str, str]] = {
    ("buổi", "tối"),
    ("ban", "tối"),
    ("thể", "chất"),
    ("tố", "chất"),
    ("thực", "chất"),
    ("vật", "chất"),
    ("danh", "hiệu"),
    ("thương", "hiệu"),
    ("tín", "hiệu"),
    ("dấu", "hiệu"),
    ("tiêu", "chuẩn"),
    ("đạt", "chuẩn"),
    ("đúng", "chuẩn"),
    ("kỹ thuật", "chuẩn"),
    ("tư thế", "chuẩn"),
    ("hướng dẫn", "chuẩn"),
    ("độ", "bền"),
    ("sức", "bền"),
    ("an", "toàn"),
    ("tài", "năng"),
    ("tiềm", "năng"),
    ("khả", "năng"),
    ("kỹ", "năng"),
    ("hiện", "tại"),
    ("tập", "thể"),
    ("cơ", "thể"),
    ("ổn", "định"),
    ("trưởng", "thành"),
    ("toàn", "quốc"),
    ("tư", "duy"),
}

_TITLE_CLAUSE_SPLIT_MARKERS: Tuple[str, ...] = (
    " — ", " – ", " | ", ", ",
    " dẫn đến ", " hướng đến ", " hướng tới ", " tạo nên ", " góp phần ",
    " với ", " qua ", " để ", " nhằm ", " cùng ", " khiến ", " giúp ", " cho ", " và ",
    " tại ", " từ ", " trong ", " trước ", " sau ",
)

_TITLE_FILLER_REPLACEMENTS: Tuple[Tuple[str, str], ...] = (
    ("quá trình chuẩn bị ", "chuẩn bị "),
    ("quá trình ", ""),
    ("khả năng ", ""),
    ("cho người mới bắt đầu", "cho người mới"),
    ("cho người mới chơi", "cho người mới"),
    ("hiệu quả và an toàn", "chuẩn xác"),
    ("qua từng chặng đường", ""),
    ("đơn giản cho người mới", "cho người mới"),
    ("hướng dẫn thực chiến ", "hướng dẫn "),
    ("hướng dẫn thực hành ", "cẩm nang "),
    ("bản lĩnh không khuất phục", "bản lĩnh kiên cường"),
    ("tinh thần không khuất phục", "tinh thần kiên cường"),
    ("ý chí không khuất phục", "ý chí kiên cường"),
    ("bản lĩnh không ngừng", "bản lĩnh bền bỉ"),
    ("hành trình thách thức và ", "thử thách và "),
    ("hành trình thử thách và ", "thử thách và "),
    ("không khuất phục", "kiên cường"),
    ("tạo nên sức mạnh", "củng cố bản lĩnh"),
    ("tinh thần không ngừng nghỉ", "tinh thần bền bỉ"),
    ("tinh thần không ngừng", "tinh thần bền bỉ"),
    ("trong giai đoạn ", "giai đoạn "),
    ("hướng đến tầm cao ", "vươn tầm "),
)

_TITLE_RAW_PROMPT_PREFIX_RE = re.compile(
    r"^(Manchester\s+United|MU|Liverpool|Arsenal|Chelsea|Real\s+Madrid|Barcelona|Bayern\s+Munich|"
    r"Đội\s+tuyển\s+Việt\s+Nam|ĐTVN|U23\s+Việt\s+Nam)\s+đội\s+bóng\s+tôi\s+yêu(?:\s*[:–—-]\s*|\s+|$)",
    re.IGNORECASE,
)


def _title_has_keyword_tokens(title: str, focus_keyword: Optional[str]) -> bool:
    clean_kw = _clean_text(focus_keyword)
    if not clean_kw:
        return True
    t_no = _strip_accents_lower(title)
    kw_no = _strip_accents_lower(clean_kw)
    if kw_no in t_no:
        return True
    m_yr = re.match(r"^(.+?)\s+(20[2-3]\d)$", kw_no)
    if m_yr:
        return (m_yr.group(1).strip() in t_no) and (m_yr.group(2) in t_no)
    return False


_TAIL_PUNCT_STRIP = " ,;:-–—|\"'"


def _strip_dangling_title_tail(text: str) -> str:
    clean = _clean_text(text).rstrip(" ,;:-–—|")
    words = clean.split()
    while len(words) > 5:
        last_tok = words[-1].strip(_TAIL_PUNCT_STRIP).lower()
        if last_tok not in _TITLE_DANGLING_TAIL_WORDS:
            break
        prev1 = words[-2].strip(_TAIL_PUNCT_STRIP).lower()
        prev2_word = words[-3].strip(_TAIL_PUNCT_STRIP).lower() if len(words) >= 3 else ""
        prev2 = f"{prev2_word} {prev1}" if prev2_word else ""
        if (prev1, last_tok) in _COMPLETE_TAIL_BIGRAMS_KEEP or (prev2, last_tok) in _COMPLETE_TAIL_BIGRAMS_KEEP:
            break
        words.pop()
    return " ".join(words).rstrip(" ,;:-–—|")


def _compress_headline_cleanly(
    title: str,
    *,
    focus_keyword: Optional[str] = None,
    match_telemetry: Optional[Dict[str, Any]] = None,
    topic_intent: Optional[str] = None,
    max_len: int = 66,
) -> str:
    """Rút gọn tiêu đề H1 gọn 36–66 ký tự theo ranh giới mệnh đề hoàn chỉnh, không cắt giữa từ hay bỏ lửng giới từ."""
    clean = _strip_prompt_leak_tokens(_clean_text(title), is_heading=True)
    clean = _TITLE_RAW_PROMPT_PREFIX_RE.sub(lambda m: f"{m.group(1)}: ", clean).strip(" ,;:-–—|")
    clean = re.sub(r":\s*:", ":", clean)
    if not clean:
        return ""
    if clean.endswith(":") and len(clean) < 28:
        clean = f"{clean} Bản sắc và ký ức sân cỏ"

    score_pair = ""
    ht = at = ""
    if isinstance(match_telemetry, dict):
        ht = _clean_text(match_telemetry.get("home_team"))
        at = _clean_text(match_telemetry.get("away_team"))
        hs = match_telemetry.get("home_score")
        as_ = match_telemetry.get("away_score")
        if ht and at and hs is not None and as_ is not None:
            score_pair = f"{int(hs)}-{int(as_)}"

    def _valid_cand(cand: str, min_len: int = 34) -> bool:
        if not cand or len(cand) > max_len or len(cand) < min_len:
            return False
        if score_pair and score_pair not in cand:
            return False
        if focus_keyword and _title_has_keyword_tokens(clean, focus_keyword) and not _title_has_keyword_tokens(cand, focus_keyword):
            return False
        return True

    def _finalize_h1(res_t: str) -> str:
        t_out = re.sub(
            r"\s+(?:của|tại|trên|về|cho|tới|đến|cùng|với)\s+(?:Old|Mỹ|Việt|Man|Manchester|Real|Asian|ASEAN|người)$",
            "",
            res_t,
            flags=re.IGNORECASE,
        )
        t_out = _strip_dangling_title_tail(t_out)
        t_out = re.sub(
            r"\s+(?:của|tại|trên|về|cho|tới|đến|cùng|với)\s+(?:Old|Mỹ|Việt|Man|Manchester|Real|Asian|ASEAN|người)$",
            "",
            t_out,
            flags=re.IGNORECASE,
        ).strip(" ,;:-–—|")
        if re.search(r"\bcho\s+người$", t_out, re.IGNORECASE):
            if len(t_out) + 4 <= max_len:
                t_out = f"{t_out} mới"
            else:
                t_out = re.sub(r"\s+cho\s+người$", "", t_out, flags=re.IGNORECASE).strip(" ,;:-–—|")
        return _strip_dangling_title_tail(t_out)

    def _enrich_if_too_short(res_t: str) -> str:
        t_cur = _clean_text(res_t).rstrip(" ,;:-–—|")
        if not t_cur or len(t_cur) >= 42 or max_len < 48:
            return t_cur
        intent_u = str(topic_intent or "").upper()
        if intent_u == "TECHNIQUE_GUIDE":
            if "cho người mới" not in t_cur.lower() and len(t_cur) + 36 <= max_len:
                return f"{t_cur} cho người mới: Bí quyết chuẩn xác"
            if ":" not in t_cur and len(t_cur) + 21 <= max_len:
                return f"{t_cur}: Điểm chạm chuẩn xác"
            if ":" not in t_cur and len(t_cur) + 17 <= max_len:
                return f"{t_cur}: Kỹ thuật chuẩn"
        elif intent_u == "CLUB_STORY" and ":" not in t_cur and len(t_cur) + 29 <= max_len:
            return f"{t_cur}: Bản sắc và khát vọng vươn tầm"
        elif ":" not in t_cur and len(t_cur) + 28 <= max_len:
            return f"{t_cur}: Điểm nhấn chuyên môn đáng chú ý"
        return t_cur

    stripped_init = _finalize_h1(clean)
    if len(clean) <= max_len:
        base_init = stripped_init if len(stripped_init) >= 18 else _strip_dangling_title_tail(clean)
        return _strip_dangling_title_tail(_enrich_if_too_short(base_init))
    if _valid_cand(stripped_init, min_len=34):
        return _strip_dangling_title_tail(_enrich_if_too_short(stripped_init))

    # Stage 1: condense verbose Vietnamese filler phrases while preserving meaning
    condensed = clean
    for src_f, rep_f in _TITLE_FILLER_REPLACEMENTS:
        if len(condensed) <= max_len:
            break
        pat_f = re.compile(re.escape(src_f), re.IGNORECASE)
        if pat_f.search(condensed):
            condensed = _clean_text(pat_f.sub(rep_f, condensed))
    condensed = re.sub(r":\s+([a-zà-ỹ])", lambda m: f": {m.group(1).upper()}", condensed)
    condensed_tail = _strip_dangling_title_tail(condensed)
    if _valid_cand(condensed_tail, min_len=34):
        return _strip_dangling_title_tail(_enrich_if_too_short(condensed_tail))

    # Stage 2: find longest complete clause <= max_len split at natural Vietnamese boundaries (prefer >= 40 chars)
    best_clause = ""
    for min_c in (40, 34):
        for src_text in (condensed, clean):
            low_src = src_text.lower()
            for sep in _TITLE_CLAUSE_SPLIT_MARKERS:
                pos = 0
                while True:
                    idx_sep = low_src.find(sep, pos)
                    if idx_sep < 0:
                        break
                    cand_part = _strip_dangling_title_tail(src_text[:idx_sep])
                    if _valid_cand(cand_part, min_len=min_c) and len(cand_part) > len(best_clause):
                        best_clause = cand_part
                    pos = idx_sep + len(sep)
        if best_clause:
            break
    if best_clause:
        return _strip_dangling_title_tail(_enrich_if_too_short(best_clause))

    # Stage 3: pop whole trailing words cleanly and strip dangling connectors (NEVER mid-word slice!)
    for src_text in (condensed, clean):
        words = src_text.split()
        while len(words) > 5 and len(" ".join(words)) > max_len:
            words.pop()
        rebuilt = _strip_dangling_title_tail(" ".join(words))
        if _valid_cand(rebuilt, min_len=28):
            return _strip_dangling_title_tail(_enrich_if_too_short(rebuilt))

    if score_pair and ht and at:
        return f"{ht} {score_pair} {at}: Bước ngoặt định đoạt trận cầu"
    if focus_keyword and len(_clean_text(focus_keyword)) <= max_len - 18:
        kw_c = _clean_text(focus_keyword)
        kw_c = kw_c[0].upper() + kw_c[1:] if kw_c else ""
        if str(topic_intent or "").upper() == "CLUB_STORY":
            return _strip_dangling_title_tail(f"{kw_c}: Bản sắc và khát vọng vươn tầm"[:max_len].strip())
        return _strip_dangling_title_tail(f"{kw_c}: Điểm nhấn chuyên môn đáng chú ý"[:max_len].strip())
    words = condensed.split()
    while len(words) > 4 and len(" ".join(words)) > max_len:
        words.pop()
    return _strip_dangling_title_tail(_finalize_h1(" ".join(words)) or clean[:max_len].rsplit(" ", 1)[0])


_HANGING_FRAGMENT_MERGE_RE = re.compile(
    r"\.\s+(Kết\s+hợp\s+với|Thể\s+hiện\s+(?:rõ|trong|qua|sự)|Cho\s+thấy\s+rõ|Cho\s+thấy|Khẳng\s+định\s+rõ|Tạo\s+nên|Mang\s+lại|Góp\s+phần)\s+",
)


def _clean_vietnamese_sport_slips_and_fragments(
    text: str,
    *,
    sport_type: str = "Bóng đá",
    preserve_paragraphs: bool = True,
) -> str:
    """Sửa lỗi động từ sai bộ môn (VD: 'sau khi đánh' trong bóng đá -> 'sau khi dứt điểm') và ghép câu cụt không chủ ngữ."""
    if not text:
        return ""
    norm_sport = normalize_sport_type(sport_type or "Bóng đá")
    out = str(text)

    if norm_sport == "Bóng đá":
        out = re.sub(r"\bđánh\s+bóng\s+bằng\s+mu\b", "sút bóng bằng mu", out, flags=re.IGNORECASE)
        out = re.sub(r"\bđánh\s+(?:bằng|với)\s+mu\b", "sút bằng mu", out, flags=re.IGNORECASE)
        out = re.sub(
            r"\b(sau\s+khi|vừa|khi)\s+đánh\b(?!\s+(?:đầu|bại|giá|dấu|chặn|mất|rơi|bật|lạc|cắp))",
            r"\1 dứt điểm",
            out,
            flags=re.IGNORECASE,
        )
        out = re.sub(r"\b(cú|pha)\s+đánh\s+bóng\b", r"\1 dứt điểm", out, flags=re.IGNORECASE)

    def _clean_para(p: str, para_idx: int = 0) -> str:
        # Merge split fragment sentences like "... thực tế. Kết hợp với ..." when compact
        def _merge_frag(m: re.Match[str]) -> str:
            conj = m.group(1)
            return f", {conj[0].lower()}{conj[1:]} "

        fixed = _HANGING_FRAGMENT_MERGE_RE.sub(_merge_frag, p)
        fixed = re.sub(
            r"(?:(?<=^)|(?<=\.\s))(Từ\s+[^.\n]{6,65}\s+đến\s+nay)\.\s+([A-ZÀ-Ỹ])",
            lambda m: f"{m.group(1)}, {m.group(2).lower()}",
            fixed,
        )
        if para_idx == 0 and preserve_paragraphs:
            # Never open an H2 section body with a dangling anaphor ("Điều này giúp...", "Việc này tạo...")
            fixed = re.sub(
                r"^(?:Điều\s+này|Việc\s+này|Điều\s+đó)\s+"
                r"(giúp|mang\s+lại|tạo\s+ra|tạo\s+nên|làm|góp\s+phần|hỗ\s+trợ|khiến|đem\s+đến|đem\s+lại|đặt|mở)\b",
                r"Cách tiếp cận này \1",
                fixed,
            )
        # Fix subjectless paragraph openers: "Thể hiện rõ sự..." -> "Điều này thể hiện rõ sự..."
        fixed = re.sub(
            r"^(Thể\s+hiện\s+rõ|Cho\s+thấy\s+rõ|Cho\s+thấy\s+sự|Khẳng\s+định\s+rõ)\s+",
            lambda m: f"Điều này {m.group(1)[0].lower()}{m.group(1)[1:]} ",
            fixed,
        )
        # Strip unmatched trailing apostrophe on Vietnamese words (e.g. "Quỷ đỏ'") while preserving minute marks ("29'") and balanced "'Quỷ đỏ'"
        sents = re.split(r"(?<=[.!?])\s+", _clean_text(fixed))
        cleaned_sents: List[str] = []
        for s_item in sents:
            if "'" in s_item or "’" in s_item:
                paired_q: List[str] = []

                def _save_q(m_q: re.Match[str], _pq: List[str] = paired_q) -> str:
                    _pq.append(m_q.group(0))
                    return f"__SPORTY_Q_{len(_pq) - 1}__"

                masked_q = re.sub(r"(?<![A-Za-zÀ-ỹ0-9])(['’])[^'’\n]{1,48}\1(?![A-Za-zÀ-ỹ0-9])", _save_q, s_item)
                masked_q = re.sub(r"(?<=[A-Za-zÀ-ỹ])['’](?=\s|$|[.,;:!?])", "", masked_q)
                for idx_q, val_q in enumerate(paired_q):
                    masked_q = masked_q.replace(f"__SPORTY_Q_{idx_q}__", val_q)
                s_item = masked_q
            cleaned_sents.append(s_item)
        return _clean_text(" ".join(cleaned_sents))

    if preserve_paragraphs:
        paras = [_clean_para(p.strip(), para_idx=idx_p) for idx_p, p in enumerate(re.split(r"\n{2,}", out)) if p.strip()]
        return "\n\n".join(paras)
    return _clean_para(out, para_idx=0)


_NGRAM_TOK_RE = re.compile(r"[A-Za-zÀ-ỹ0-9]+")

_VI_PHRASE_ALTERNATIVES: Dict[str, Tuple[str, ...]] = {
    "người hâm mộ": ("cổ động viên", "giới mộ điệu", "khán giả", "cộng đồng yêu bóng đá"),
    "đội chủ nhà": ("tập thể chủ sân", "đại diện chủ sân", "phía chủ nhà"),
    "đội bóng chủ nhà": ("đội chủ sân", "tập thể chủ nhà"),
    "chuyển đổi trạng thái": ("chuyển nhịp lên bóng", "xoay trục tấn công", "phản công nhanh"),
    "chuyển trạng thái": ("chuyển nhịp đấu", "lên bóng nhanh", "xoay chuyển thế trận"),
    "xây dựng sức mạnh": ("củng cố nội lực", "nâng tầm bản lĩnh", "gia tăng sức cạnh tranh"),
    "sức mạnh bền bỉ": ("nền tảng ổn định", "nội lực dài hơi", "phong độ dẻo dai"),
    "mạnh bền bỉ": ("vững chãi dài lâu", "ổn định suốt mùa"),
    "không ngừng nỗ lực": ("luôn giữ quyết tâm", "bền bỉ hoàn thiện mình", "tiếp tục phấn đấu"),
    "khả năng kiểm soát": ("nhịp làm chủ", "sự điềm tĩnh cầm nhịp", "bản lĩnh giữ bóng"),
    "tạo nên sức sống": ("thổi bùng khí thế", "nuôi dưỡng niềm tin", "khơi dậy nguồn cảm hứng"),
    "không khóa chặt cổ": ("giữ cổ chân lỏng", "thả lỏng cổ chân", "chưa cố định khớp cổ chân"),
    "bài tập thực chiến": ("giáo án trên sân", "bài rèn kỹ năng thực tế", "mô phỏng tình huống thi đấu"),
    "tình huống cố định": ("pha bóng chết", "tình huống đá phạt", "bóng bổng cố định"),
    "trong hành trình": ("xuyên suốt chặng đường", "qua từng giai đoạn", "trên con đường"),
    "chu kỳ chuẩn bị": ("giai đoạn rèn quân", "tiến trình tích lũy", "quá trình chuẩn bị lực lượng"),
    "tinh thần không ngừng": ("ý chí bền bỉ", "khí thế kiên cường", "nỗ lực không mệt mỏi"),
    "không ngừng nghỉ": ("liên tục", "mãi rực cháy", "bền bỉ suốt nhiều thập kỷ"),
    "tinh thần không": ("ý chí luôn", "khí thế chưa bao giờ", "bản lĩnh luôn"),
    "điểm tiếp xúc": ("vị trí chạm bóng", "bề mặt tiếp bóng", "tâm điểm chạm bóng"),
    "quỹ đạo bóng": ("đường đi của trái bóng", "hướng bay của quả bóng", "độ xoáy và đường bóng"),
    "nhịp lên bóng": ("tốc độ triển khai tấn công", "mạch luân chuyển bóng", "đà tổ chức phản công"),
    "thoát pressing tầm cao": ("vượt qua lớp áp sát tuyến đầu", "phá vỡ hệ thống gây sức ép cao", "hóa giải áp lực ngay từ sân nhà"),
    "khả năng thoát pressing": ("bản lĩnh hóa giải áp sát", "nhịp luân chuyển thoát vây ráp", "sự điềm tĩnh trước sức ép"),
    "thoát pressing": ("hóa giải áp sát", "vượt lớp vây ráp", "thoát khỏi sức ép"),
    "pressing tầm cao": ("gây sức ép tuyến đầu", "áp sát ngay phần sân đối phương", "vây ráp tầm cao"),
    "những giấc mơ": ("bao khát vọng lớn", "những hoài bão", "nhiều ước vọng"),
    "cổ động viên": ("người hâm mộ", "giới mộ điệu", "khán giả", "cộng đồng yêu bóng đá"),
    "sân mỹ đình": ("chảo lửa Mỹ Đình", "khán đài Mỹ Đình", "Sân vận động Quốc gia"),
    "không bỏ cuộc": ("kiên cường đến phút chót", "bền gan vững chí", "quyết không chùn bước"),
    "đã trở thành": ("vốn là", "dần khẳng định vị thế là", "gắn liền như"),
    "xuống mặt cỏ": ("hướng xuống thảm cỏ", "chúi về phía mặt sân", "chạm gần bề mặt sân"),
    "ngang tâm bóng cách": ("song song tâm bóng khoảng", "đặt cạnh trái bóng với khoảng cách", "căn ngang bóng tầm"),
    "từ áp lực": ("trước sức ép", "dưới nhịp vây ráp", "từ những pha tranh chấp"),
    "của đội tuyển": ("của tuyển quốc gia", "của đoàn quân áo đỏ", "thuộc về tập thể tuyển"),
    "tập trung vào việc": ("ưu tiên", "dồn sức cho nhiệm vụ", "hướng trọng tâm vào quá trình"),
    "học viện carrington": ("lò đào tạo Carrington", "trung tâm huấn luyện trẻ Carrington", "hệ thống đào tạo trứ danh"),
    "đầy cảm xúc": ("giàu cung bậc", "tràn ngập tự hào", "rực lửa khán đài"),
    "phần xương mu cứng": ("vùng mu chân vững chắc", "điểm tiếp bóng cứng cáp trên mu bàn chân", "bề mặt mu chân ổn định"),
    "bay vọt xà ngang": ("đi cao hơn khung thành", "chệch lên trên cầu môn", "vọt quá mục tiêu"),
    "liverpool giành chiến thắng": ("Liverpool đoạt trọn ba điểm", "đội chủ sân Anfield ca khúc khải hoàn", "Lữ đoàn đỏ thắng thuyết phục"),
    "giành chiến thắng": ("giành thắng lợi", "đoạt trọn ba điểm", "giữ lại thắng lợi"),
    "cự ly đội hình": ("khoảng cách giữa các tuyến", "cấu trúc vị trí trên sân", "độ gắn kết các tuyến"),
    "phòng ngự phản công": ("tổ chức phòng thủ chặt rồi phản đòn", "chơi rình rập chờ thời cơ", "bọc lót kín kẽ và lên bóng nhanh"),
    "hướng tới năm 2027": ("cho cột mốc 2027", "với đích ngắm 2027", "trước thềm chiến dịch 2027"),
    "biệt danh quỷ đỏ": ("tên gọi Quỷ đỏ", "danh xưng biểu tượng Quỷ đỏ", "sắc áo đỏ thành Manchester"),
    "không chỉ là": ("chẳng đơn thuần là", "vượt xa phạm vi là", "không dừng lại ở"),
    "mũi bàn chân": ("phần đầu bàn chân", "vùng mũi giày", "phần trước bàn chân"),
    "chìm vào góc thấp": ("đi sệt về góc khung thành", "găm sát mép lưới dưới", "bay thấp vào góc hiểm"),
    "kiểm soát bóng nhiều": ("cầm bóng vượt trội", "giữ bóng phần lớn thời gian", "làm chủ thế trận về thời lượng"),
    "tấn công quyết liệt": ("dâng cao dồn dập", "tổ chức hãm thành mạnh mẽ", "liên tục đẩy tốc độ tấn công"),
    "nghiêng nhẹ thân trên về phía trước": ("đổ nhẹ trọng tâm ra trước", "hơi chúi người về phía bóng", "hạ thấp trọng tâm hướng lên trước"),
    "thân trên về phía trước": ("trọng tâm người hướng về bóng", "phần trên cơ thể đổ tới", "vai và thân chúi nhẹ lên trước"),
    "trên về phía trước": ("vai ra phía trước", "trọng tâm lên trước", "người hướng về bóng"),
    "nhẹ thân trên": ("hơi đổ người", "giữ thân mình hơi chúi", "tạo độ nghiêng vai"),
    "về phía trước": ("ra hướng bóng", "lên phía trên", "chúi tới trước"),
    "trong premier league": ("tại Ngoại hạng Anh", "ở giải đấu cao nhất xứ sương mù", "qua nhiều mùa bóng Anh"),
    "sân old trafford": ("thánh địa Old Trafford", "Nhà hát của những giấc mơ", "pháo đài đỏ tại Manchester"),
    "mở tỷ số": ("khai thông thế bế tắc", "ghi bàn mở màn", "đưa đội nhà vươn lên"),
    "sân vận động quốc gia": ("chảo lửa quốc gia", "đấu trường quốc gia", "sân nhà của tuyển"),
    "di sản không phai": ("giá trị trường tồn", "truyền thống bền lâu", "dấu ấn sâu đậm"),
    "những khoảnh khắc": ("bao giây phút", "loạt dấu ấn", "nhiều thời khắc"),
    "hướng mục tiêu": ("nhắm đúng đích", "giữ thẳng hướng sút", "căn chỉnh hướng bóng"),
    "giữ thăng bằng": ("duy trì trọng tâm", "bảo toàn thế cân bằng", "ổn định trục cơ thể"),
    "chelsea cầm bóng": ("đội khách kiểm soát bóng", "đại diện London giữ bóng", "Chelsea làm chủ thế trận"),
    "sự linh hoạt": ("độ cơ động", "khả năng xoay xở", "nét biến hóa"),
    "cầm bóng": ("giữ bóng", "làm chủ trái bóng", "điều phối bóng"),
    "niềm tự hào": ("niềm kiêu hãnh", "dấu ấn vinh quang", "sự hãnh diện"),
    "hơn với tỷ lệ": ("vượt trội ở mức", "nhỉnh hơn cùng thông số", "áp đảo với mốc"),
    "asian cup 2027": ("đấu trường châu lục 2027", "giải vô địch châu Á 2027", "sân chơi lớn châu Á 2027"),
    "độ chính xác": ("tính chuẩn xác", "sự ổn định", "độ chuẩn mực"),
    "thời gian trôi qua": ("năm tháng đi qua", "những mùa giải nối tiếp", "chặng đường dài lịch sử"),
    "được khơi dậy từ": ("được nuôi dưỡng qua", "bắt nguồn từ", "hình thành qua"),
    "lộ trình trẻ hóa": ("kế hoạch làm mới đội ngũ", "chiến lược bồi đắp sức trẻ", "bước chuyển giao thế hệ"),
    "quá trình trẻ hóa": ("tiến trình làm mới lực lượng", "công cuộc trao cơ hội lớp trẻ", "nhịp chuyển giao nhân sự"),
    "bóng cách khoảng": ("bóng một đoạn tầm", "trái bóng chừng", "điểm đặt bóng cách"),
    "cách khoảng": ("cách tầm", "ở cự ly", "tầm chừng"),
    "bàn chân đòi hỏi": ("bàn chân yêu cầu", "bàn chân cần tới", "bàn chân phụ thuộc vào"),
    "thế hệ quỷ đỏ": ("lứa danh thủ Quỷ đỏ", "nhiều lớp cầu thủ Quỷ đỏ", "các đời sao Quỷ đỏ"),
    "thế hệ trẻ": ("lớp kế cận", "dàn sao trẻ", "lực lượng trẻ"),
    "của đội bóng": ("của câu lạc bộ", "của tập thể", "thuộc về đoàn quân"),
    "sự khác biệt": ("dấu ấn quyết định", "nét vượt trội", "bước ngoặt"),
    "với tỷ số": ("bằng kết quả", "chung cuộc", "ở mốc"),
    "bước ngoặt trận đấu": ("điểm xoay chiều cục diện", "thời khắc định đoạt", "nút thắt màn so tài"),
    "vị trí chân trụ": ("điểm đặt chân đỡ", "tư thế chân trụ", "vị trí trục đứng"),
    "người mới tập": ("tân binh sân cỏ", "người mới làm quen", "người bắt đầu"),
    "người mới chơi": ("tân binh", "người mới làm quen", "người tập ban đầu"),
    "bài tập mô phỏng": ("giáo án mô phỏng", "bài tập không bóng", "bài rèn động tác"),
    "bài tập bổ trợ": ("giáo án rèn luyện", "bài rèn phản xạ", "bài tập tăng cường"),
    "khung thành đối phương": ("cầu môn đối thủ", "mục tiêu phía trước", "khu vực cầu môn"),
    "hàng phòng ngự": ("tuyến dưới", "khối phòng thủ", "hệ thống chốt chặn"),
    "gây sức ép": ("tạo áp lực", "vây ráp tầm cao", "đẩy nhịp áp sát"),
    "tạo sức ép": ("gây áp lực", "đẩy mạnh nhịp ép sân", "vây ráp liên tục"),
    "phá vỡ thế bế tắc": ("khai thông trận đấu", "mở điểm bước ngoặt", "đưa đội nhà dẫn trước"),
    "trên sân cỏ": ("trên mặt sân", "trong thi đấu", "qua từng pha bóng"),
    "trong thi đấu": ("khi ra sân", "trên thảm cỏ", "lúc tranh tài"),
    "giúp đội bóng": ("hỗ trợ tập thể", "tiếp sức cho đoàn quân", "tạo đà cho toàn đội"),
    "giúp người tập": ("hỗ trợ người chơi", "giúp học viên", "tạo thuận lợi cho người mới"),
    "nhiều cơ hội": ("loạt thời cơ", "không ít pha uy hiếp", "nhiều khoảng trống"),
    "một cách hiệu quả": ("đầy sắc bén", "với hiệu suất cao", "tròn trịa và chuẩn xác"),
    "thành điểm tựa": ("là chỗ dựa", "làm bệ phóng", "thành nền tảng vững"),
    "gỡ hòa phút": ("san bằng tỷ số ở phút", "đưa trận đấu về thế quân bình phút", "cân bằng cách biệt tại phút"),
    "mở tỷ số phút": ("khai thông thế bế tắc ở phút", "ghi bàn mở màn tại phút", "đưa đội nhà dẫn trước phút"),
    "ấn định phút": ("định đoạt thắng lợi ở phút", "khép lại chiến thắng tại phút", "chốt hạ tỷ số ở phút"),
    "ghi bàn phút": ("lập công ở phút", "xé lưới đối thủ tại phút", "điền tên lên bảng tỷ số phút"),
    "gỡ hòa": ("san bằng tỷ số", "lập lại thế cân bằng", "đưa trận đấu về vạch xuất phát"),
    "với đối thủ": ("trước đội bạn", "khi chạm trán kình địch", "trước phía bên kia"),
    "giúp đội nhà": ("tiếp sức cho tập thể", "đưa đội bóng", "tạo lợi thế cho đội chủ sân"),
    "đội chủ sân": ("tập thể chủ nhà", "đoàn quân chủ sân", "phía chủ nhà"),
    "cú sút uy lực": ("pha dứt điểm sấm sét", "tình huống ra chân đầy uy lực", "cú nã đại bác"),
    "bóng đá việt nam": ("nền bóng đá nước nhà", "làng túc cầu Việt Nam", "bóng đá nội"),
    "của quỷ đỏ": ("thuộc về sắc áo đỏ", "của nửa đỏ thành Manchester", "của đội chủ sân Old Trafford"),
    "hành lang trung lộ": ("khu vực giữa sân", "trục giữa", "khu trung tuyến"),
    "pha dứt điểm": ("cú ra chân", "tình huống sút bóng", "cú đá về cầu môn"),
    "làm trơn bóng": ("khiến bóng trượt", "làm lệch quỹ đạo bóng", "khiến cú đá mất xoáy"),
    "phân phối thể lực": ("điều tiết sức bền", "cân đối năng lượng", "giữ sức hợp lý"),
    "sự kiên trì": ("ý chí bền bỉ", "tinh thần bền gan", "nỗ lực kiên định"),
    "thử thách lớn": ("chướng ngại lớn", "khó khăn không nhỏ", "bài kiểm tra bản lĩnh"),
    "thi đấu mà còn": ("ra sân lẫn", "tranh tài đồng thời", "so tài nhưng cũng"),
    "mà còn": ("đồng thời còn", "cũng như", "lẫn"),
    "jones ấn định": ("Jones chốt hạ", "Jones định đoạt", "Jones hoàn tất"),
    "cầu thủ kế cận": ("lớp tài năng trẻ", "dàn sao kế thừa", "nhân tố trẻ triển vọng"),
    "được mệnh danh": ("được ví như", "nổi danh là", "được gọi với cái tên"),
    "được mệnh": ("được ví là", "mang danh", "nổi bật với tên gọi"),
    "ở premier league": ("tại Ngoại hạng Anh", "ở giải Ngoại hạng", "trên đấu trường bóng đá Anh"),
    "premier league": ("Ngoại hạng Anh", "giải Ngoại hạng Anh", "đấu trường số một xứ sương mù"),
    "bước chân đầu tiên": ("những nhịp chạy ban đầu", "khởi đầu tuổi trẻ", "giai đoạn đầu đời"),
    "bắt đầu với": ("khởi đầu bằng", "làm quen từ", "bắt nhịp cùng"),
    "sức mạnh nội tâm": ("nội lực tinh thần", "bản lĩnh bên trong", "ý chí cốt lõi"),
    "tối ưu lực truyền": ("tối đa hóa xung lực", "truyền lực trọn vẹn", "giải phóng lực sút tối đa"),
    "mu bàn chân chuẩn": ("mu bàn chân đúng kỹ thuật", "mu bàn chân bài bản", "mu bàn chân chính xác"),
    "phần xương mu": ("bề mặt xương mu", "mặt trên xương mu", "vùng xương mu"),
    "dù trải qua": ("dẫu bước qua", "bất chấp", "mặc cho bao"),
    "được nuôi dưỡng từ": ("được hun đúc qua", "bắt nguồn từ", "hình thành qua"),
    "phản ứng nhanh": ("ứng biến tức thì", "xử lý chớp nhoáng", "đáp trả mau lẹ"),
    "tấn công biên": ("lên bóng dọc biên", "đột phá hành lang cánh", "tổ chức đánh biên"),
    "chuyền vượt tuyến": ("phất bóng dài lên trên", "triển khai bóng trực diện", "mở bóng xuyên tuyến"),
    "còn là": ("cũng là", "vẫn giữ vai trò là", "đồng thời là"),
    "điều chỉnh lực": ("cân chỉnh lực sút", "tiết chế lực đá", "kiểm soát xung lực"),
    "sân vận động": ("chảo lửa bóng đá", "đấu trường bóng đá", "thánh địa"),
    "quỷ đỏ không chỉ": ("nửa đỏ thành Manchester chẳng chỉ", "tập thể áo đỏ vượt xa", "sắc đỏ thành Manchester chẳng đơn thuần"),
    "quỷ đỏ không": ("tập thể áo đỏ chẳng", "sắc đỏ thành Manchester chẳng", "nửa đỏ Old Trafford chẳng"),
    "sự đồng lòng": ("tinh thần chung sức", "sự gắn kết", "ý chí đoàn kết"),
    "vị trí chân": ("điểm đặt chân", "tư thế chân", "chỗ đặt bàn chân"),
    "ngày càng": ("ngày một", "từng bước", "dần dần"),
    "nhờ vào": ("nhờ có", "xuất phát từ", "bởi"),
    "cảm giác bóng": ("nhịp chạm bóng", "độ nhạy chân", "sự thanh thoát khi xử lý bóng"),
    "đóng vai trò": ("giữ vị trí", "làm mắt xích", "trở thành điểm tựa"),
    "nguyên tắc phản công": ("quy luật chuyển trạng thái tấn công", "cơ chế phản đòn nhanh", "nguyên lý lên bóng tốc độ"),
    "nguyên tắc": ("quy luật", "nền tảng cốt lõi", "chuẩn mực"),
    "lịch sử phát triển": ("chặng đường hình thành", "tiến trình ra đời", "bề dày qua nhiều thế hệ"),
    "buổi sáng": ("sáng sớm", "đầu ngày", "khung giờ ban mai"),
    "thể thao học đường": ("phong trào rèn luyện trường học", "hoạt động rèn luyện trong nhà trường", "sân chơi trường lớp"),
    "truyền cảm hứng": ("thắp lửa đam mê", "tạo động lực tích cực", "lan tỏa tinh thần lạc quan"),
    "giá trị cốt lõi": ("ý nghĩa nền tảng", "tinh hoa bền vững", "nền móng tinh thần"),
    "sức khỏe cộng đồng": ("thể chất xã hội", "đời sống khỏe mạnh của người dân", "nền tảng thể lực chung"),
    "môn thể thao": ("bộ môn vận động", "bộ môn thi đấu", "lĩnh vực thi đấu", "môn rèn luyện"),
    "hoạt động thể chất": ("rèn luyện cơ thể", "vận động lành mạnh", "rèn luyện sức khỏe"),
    "thành lập năm": ("ra đời năm", "khai sinh vào năm", "hình thành vào năm"),
    "đánh dấu bước": ("mở ra chặng", "tạo nên cột mốc", "khởi đầu giai đoạn"),
    "từ trò chơi": ("từ hình thức giải trí", "từ môn vận động dân gian", "từ nét sinh hoạt truyền thống"),
    "trò chơi": ("hình thức giải trí", "môn vận động", "loại hình vận động"),
    "kỹ thuật footwork": ("nhịp di chuyển bộ chân", "bước chân linh hoạt trên sân", "động tác bước chân"),
    "là minh chứng": ("thể hiện rõ nét", "cho thấy thuyết phục", "khẳng định dấu ấn"),
    "cô gái kim cương": ("các nữ tuyển thủ", "tập thể áo đỏ", "những gương mặt tiêu biểu"),
    "đầu thế kỷ": ("giai đoạn khai mở", "thời kỳ sơ khai", "những năm mở đầu"),
    "đấu trường sea games": ("mặt trận thể thao khu vực", "giải đấu tầm khu vực", "đại hội lớn của vùng"),
    "kỳ sea games": ("mùa đại hội khu vực", "lần dự sân chơi khu vực", "kỳ đại hội thể thao"),
    "sea games": ("Đại hội Thể thao Đông Nam Á", "giải đấu khu vực", "sự kiện thể thao khu vực"),
    "đông nam á": ("toàn khu vực", "các nước láng giềng", "bình diện khu vực"),
}

_VI_WORD_SYNONYMS: Dict[str, Tuple[str, ...]] = {
    "bền bỉ": ("vững vàng", "dẻo dai", "kiên định"),
    "hiệu quả": ("sắc nét", "tối ưu", "thuyết phục"),
    "mạnh mẽ": ("quyết liệt", "dứt khoát", "sung mãn"),
    "quan trọng": ("then chốt", "cốt lõi", "trọng yếu"),
    "tích cực": ("khởi sắc", "lạc quan", "tươi sáng"),
    "chặt chẽ": ("kín kẽ", "gắn kết", "kỷ luật"),
    "nhanh chóng": ("tức thì", "mau lẹ", "chớp nhoáng"),
    "xây dựng": ("củng cố", "vun đắp", "kiến tạo"),
    "cải thiện": ("nâng cao", "hoàn thiện", "trau dồi"),
    "duy trì": ("giữ vững", "bảo toàn", "tiếp nối"),
    "phát triển": ("nâng tầm", "mở rộng", "bồi đắp"),
    "tạo nên": ("mang lại", "khơi dậy", "hình thành"),
    "góp phần": ("thúc đẩy", "tiếp sức", "hỗ trợ"),
    "khán giả": ("cổ động viên", "người xem", "giới mộ điệu"),
    "tinh thần": ("ý chí", "khí thế", "tâm thế"),
    "lực lượng": ("nhân sự", "đội ngũ", "chiều sâu đội hình"),
    "phong độ": ("nhịp thi đấu", "cảm giác bóng", "trạng thái"),
    "chiến lược": ("định hướng", "kế hoạch", "toan tính"),
    "trọng tâm": ("ưu tiên", "điểm tựa", "mục tiêu chính"),
    "giai đoạn": ("chặng đường", "chu kỳ", "thời kỳ"),
    "đấu trường": ("sân chơi", "mặt trận", "giải đấu"),
    "chất lượng": ("đẳng cấp", "độ sắc sảo", "hiệu suất"),
    "nền tảng": ("bệ phóng", "chân đế", "cơ sở"),
    "tập thể": ("toàn đội", "đội hình", "đoàn quân"),
    "cơ hội": ("thời cơ", "khoảng trống", "dịp tốt"),
    "khả năng": ("năng lực", "bản lĩnh", "sự linh hoạt"),
    "ổn định": ("vững chắc", "đều đặn", "nhất quán"),
    "ấn tượng": ("thuyết phục", "đậm nét", "nổi bật"),
    "cảm giác": ("độ nhạy", "nhịp chạm", "sự tự tin"),
    "tốc độ": ("nhịp độ", "độ bứt tốc", "sự nhanh nhẹn"),
    "đồng đội": ("các vệ tinh xung quanh", "những người sát cánh"),
    "hành trình": ("chặng đường", "quá trình", "bước tiến"),
    "chu kỳ": ("chặng đường", "giai đoạn", "thời kỳ"),
    "chuẩn bị": ("tích lũy", "rèn giũa", "hoàn thiện"),
    "tiếp xúc": ("chạm bóng", "va chạm", "bắt điểm"),
    "quỹ đạo": ("đường đi", "hướng bay", "độ xoáy"),
    "nhịp": ("tốc độ", "mạch", "đà"),
    "tầm cao": ("tuyến đầu", "khu vực cao", "áp sát sớm"),
    "ngừng": ("dừng", "lùi bước", "nguôi"),
    "giấc mơ": ("khát vọng", "hoài bão", "ước vọng"),
    "khu vực": ("vị trí", "mặt trận", "không gian"),
    "châu lục": ("châu Á", "sân chơi lớn", "đẳng cấp cao hơn"),
    "biểu tượng": ("dấu ấn", "niềm tự hào", "tượng đài"),
    "truyền thống": ("di sản", "bề dày", "giá trị lâu đời"),
    "ký ức": ("kỷ niệm", "dấu mốc", "câu chuyện"),
    "chân trụ": ("chân đỡ", "trụ nâng", "trục đứng"),
    "cổ chân": ("mắt cá chân", "khớp nối bàn chân", "khớp mắt cá"),
    "lực sút": ("lực dứt điểm", "uy lực cú đá", "xung lực"),
    "đường chuyền": ("pha phối hợp", "nhát cắt bóng", "bóng mở"),
    "khoảng trống": ("khe hở", "không gian mở", "khoảng hở"),
    "hàng thủ": ("tuyến phòng ngự", "hệ thống phòng thủ"),
    "tuyến giữa": ("khu trung tuyến", "trục giữa sân"),
    "sân cỏ": ("mặt sân", "thảm cỏ"),
    "mùa giải": ("chiến dịch", "mùa bóng"),
    "áp lực": ("sức ép", "nhịp vây ráp", "sức nóng"),
    "bỏ cuộc": ("lùi bước", "chùn bước", "nản lòng"),
    "trở thành": ("đóng vai trò là", "vươn mình thành", "biến thành"),
    "mặt cỏ": ("thảm cỏ", "bề mặt sân", "nền sân"),
    "tâm bóng": ("trục giữa bóng", "chính giữa quả bóng"),
    "sân nhà": ("tổ ấm", "pháo đài", "mái nhà chung"),
    "động tác": ("nhịp vung chân", "kỹ thuật xử lý", "tư thế"),
    "thực hiện": ("triển khai", "vận dụng", "áp dụng"),
    "người chơi": ("vận động viên", "người tập", "cầu thủ phong trào"),
    "chiến thắng": ("thắng lợi", "kết quả viên mãn", "ba điểm trọn vẹn"),
    "giành": ("đoạt", "mang về", "thu về"),
    "cự ly": ("khoảng cách", "nhịp gắn kết"),
    "đội hình": ("hệ thống vị trí", "các tuyến"),
    "cảm xúc": ("cung bậc", "rung động", "tình cảm"),
    "học viện": ("lò đào tạo", "trung tâm huấn luyện trẻ"),
    "tập trung": ("dồn tâm huyết", "chú trọng", "ưu tiên"),
    "việc": ("nhiệm vụ", "quá trình", "khâu"),
    "đầy": ("giàu", "tràn ngập"),
    "cứng": ("vững chắc", "ổn định"),
    "bay": ("đi", "vút", "chệch"),
    "xà ngang": ("khung thành", "cầu môn"),
    "phòng ngự": ("phòng thủ", "che chắn", "bọc lót"),
    "phản công": ("phản đòn", "chuyển nhịp tấn công", "lên bóng nhanh"),
    "tấn công": ("hãm thành", "dâng cao", "lên bóng"),
    "quyết liệt": ("dữ dội", "khẩn trương", "sắc bén"),
    "kiểm soát": ("làm chủ", "điều tiết", "cầm nhịp"),
    "biệt danh": ("tên gọi", "danh xưng"),
    "hướng tới": ("nhắm tới", "vươn tới", "chuẩn bị cho"),
    "góc thấp": ("góc gần mặt cỏ", "mép lưới dưới", "góc hẹp tầm thấp"),
    "chìm": ("sệt", "thấp", "găm"),
    "mũi": ("phần đầu", "đầu"),
    "nhiều": ("vượt trội", "áp đảo", "dày đặc"),
    "tạo ra": ("mang lại", "mở ra", "hình thành"),
    "mang lại": ("đem đến", "tạo nên", "khơi dậy"),
    "thể hiện": ("bộc lộ", "khắc họa", "cho thấy"),
    "khẳng định": ("chứng tỏ", "minh chứng", "nhấn mạnh"),
    "trận đấu": ("màn so tài", "cuộc đối đầu", "trận cầu"),
    "cầu thủ": ("tuyển thủ", "nhân tố trên sân", "học trò"),
    "khán đài": ("các bậc khán giả", "sắc cờ trên sân", "khán giả nhà"),
    "giải đấu": ("mặt trận", "đấu trường", "sân chơi"),
    "tình huống": ("pha bóng", "tình tiết", "khoảnh khắc"),
    "đường chuyền": ("pha phối hợp", "nhát cắt", "bóng mở"),
    "lối chơi": ("cách vận hành", "hệ thống thi đấu", "phong cách chơi bóng"),
    "chiến thuật": ("đấu pháp", "bài bản", "toan tính"),
    "bản sắc": ("cá tính", "giá trị cốt lõi", "dấu ấn riêng"),
    "cộng đồng": ("giới mộ điệu", "người yêu bóng đá", "người hâm mộ"),
    "kết hợp": ("hòa quyện", "song hành", "gắn kết"),
    "chinh phục": ("vươn tới", "tạo dấu ấn ở", "khẳng định vị thế tại"),
    "phía trước": ("lên trước", "ra trước", "về hướng bóng"),
    "thân trên": ("trọng tâm người", "phần trên cơ thể", "vai và thân"),
    "những": ("các", "nhiều", "loạt"),
    "các": ("những", "nhiều"),
    "giữ": ("duy trì", "bảo toàn", "ổn định"),
    "thăng bằng": ("trọng tâm", "thế cân bằng", "độ vững"),
    "khoảnh khắc": ("giây phút", "dấu ấn", "thời khắc"),
    "mục tiêu": ("đích ngắm", "hướng sút", "trọng tâm"),
    "không phai": ("trường tồn", "bền lâu", "sâu đậm"),
    "di sản": ("nền móng", "giá trị", "truyền thống"),
    "linh hoạt": ("cơ động", "biến hóa", "uyển chuyển"),
    "quốc gia": ("cả nước", "hàng đầu"),
    "tự hào": ("kiêu hãnh", "hãnh diện", "vinh dự"),
    "kinh nghiệm": ("bản lĩnh trận mạc", "sự dày dạn", "vốn trận mạc"),
    "trẻ hóa": ("làm mới lực lượng", "bồi đắp sức trẻ", "chuyển giao thế hệ"),
    "thời gian": ("năm tháng", "chặng đường", "giai đoạn"),
    "khơi dậy": ("nuôi dưỡng", "hun đúc", "thắp sáng"),
    "chính xác": ("chuẩn mực", "ổn định", "sắc bén"),
    "thẳng": ("vuông góc", "chuẩn trục"),
    "cơ bản": ("nền tảng", "cốt lõi", "tiêu chuẩn"),
    "vững chắc": ("kiên cố", "bền vững", "chắc chắn"),
    "nhiệt huyết": ("máu lửa", "quyết tâm", "năng lượng"),
    "chuyên nghiệp": ("bài bản", "đỉnh cao", "chính quy"),
    "tiêu biểu": ("nổi bật", "xuất sắc", "đặc sắc"),
    "phối hợp": ("liên kết", "ban bật", "tổ chức"),
    "quyết định": ("then chốt", "định đoạt", "bước ngoặt"),
    "khởi đầu": ("nhập cuộc", "mở màn", "bắt nhịp"),
    "giữ vững": ("duy trì", "bảo toàn", "củng cố"),
    "nâng tầm": ("phát triển", "cải thiện", "đưa lên tầm mới"),
    "xuất sắc": ("ấn tượng", "nổi trội", "chói sáng"),
    "thực chiến": ("áp dụng thực tế", "thi đấu thật", "trên sân"),
    "phản xạ": ("tốc độ xử lý", "độ nhạy", "nhịp ứng biến"),
    "hướng dẫn": ("chỉ dẫn", "bí quyết", "phương pháp"),
    "đòi hỏi": ("yêu cầu", "cần tới", "đặt nặng"),
    "đội bóng": ("câu lạc bộ", "tập thể", "đoàn quân"),
    "câu lạc bộ": ("tập thể", "đại diện", "đội bóng"),
    "thế hệ": ("lứa cầu thủ", "lớp kế cận", "thời kỳ"),
    "tỷ số": ("kết quả", "bảng điện tử", "cách biệt"),
    "khác biệt": ("vượt trội", "đột biến", "riêng biệt"),
    "bước ngoặt": ("điểm nhấn", "thời khắc quyết định", "bước chuyển"),
    "chuẩn xác": ("chính xác", "gọn gàng", "tròn trịa"),
    "áp sát": ("vây ráp", "truy cản", "bám đuổi"),
    "triển khai": ("tổ chức", "vận hành", "luân chuyển"),
    "tận dụng": ("khai thác", "chớp lấy", "phát huy"),
    "đối thủ": ("đội bạn", "phía bên kia", "kình địch"),
    "tư thế": ("dáng đứng", "trạng thái cơ thể", "góc người"),
    "phong trào": ("sân phủi", "cộng đồng", "nghiệp dư"),
    "đẳng cấp": ("trình độ", "chất lượng", "bản lĩnh"),
    "vượt trội": ("áp đảo", "nhỉnh hơn", "nổi trội"),
    "điểm tựa": ("chỗ dựa", "nền móng", "bệ phóng"),
    "khung thành": ("cầu môn", "lưới đối phương", "vùng cấm địa"),
    "dứt điểm": ("sút bóng", "ra chân", "kết thúc pha bóng"),
    "thể lực": ("sức bền", "nền tảng thể chất", "năng lượng"),
    "trung lộ": ("trục giữa", "khu vực giữa sân"),
    "hành lang": ("khu vực", "biên độ", "tuyến"),
    "phân phối": ("điều tiết", "cân đối", "bổ sung"),
    "chuyển động": ("di chuyển", "chạy chỗ", "vận động"),
    "sức bền": ("thể lực", "độ dẻo dai", "nền tảng thể chất"),
    "bài bản": ("khoa học", "quy củ", "chặt chẽ"),
    "khắc phục": ("sửa chữa", "điều chỉnh", "hạn chế"),
    "nhịp điệu": ("nhịp độ", "tiết tấu", "tốc độ"),
    "tuyệt đối": ("hoàn toàn", "triệt để", "tối đa"),
    "đặc biệt": ("nổi bật", "đáng chú ý", "riêng biệt"),
    "rõ rệt": ("đậm nét", "trông thấy", "nổi bật"),
    "liên tục": ("không ngớt", "nối tiếp", "bền bỉ"),
    "chủ động": ("tích cực", "táo bạo", "linh hoạt"),
    "nỗ lực": ("cố gắng", "quyết tâm", "phấn đấu"),
    "quá trình": ("tiến trình", "chặng đường", "giai đoạn"),
    "gắn kết": ("hòa quyện", "đồng lòng", "liên kết"),
    "vượt qua": ("hóa giải", "vượt lên", "khắc chế"),
    "kiên trì": ("bền lòng", "bền gan", "nhẫn nại"),
    "thử thách": ("khó khăn", "chướng ngại", "bài kiểm tra"),
    "thi đấu": ("ra sân", "tranh tài", "so tài"),
    "lớn": ("đáng kể", "quan trọng", "không nhỏ"),
    "ấn định": ("chốt hạ", "định đoạt", "hoàn tất"),
    "bàn thắng": ("pha lập công", "tình huống ghi bàn", "cú sút tung lưới"),
    "kế cận": ("kế thừa", "triển vọng", "lớp trẻ"),
    "huyền thoại": ("lẫy lừng", "lịch sử", "vang bóng"),
    "mệnh danh": ("gọi tên", "ví von", "tôn vinh"),
    "tài năng": ("sao trẻ", "tố chất", "ngôi sao đang lên"),
    "chuyên môn": ("kỹ chiến thuật", "trình độ", "nội dung"),
    "kịch tính": ("căng thẳng", "nghẹt thở", "giằng co"),
    "cân bằng": ("quân bình", "giữ nhịp", "đối trọng"),
    "khát khao": ("khát vọng", "khao khát", "quyết tâm"),
    "niềm tin": ("sự tin tưởng", "tâm lý vững vàng", "kỳ vọng"),
    "thành công": ("thắng lợi", "kết quả tốt", "vượt mong đợi"),
    "bắt đầu": ("khởi đầu", "mở màn", "làm quen"),
    "đầu tiên": ("ban đầu", "mở đầu", "trước hết"),
    "bước chân": ("nhịp chạy", "chặng đường", "dấu chân"),
    "sức mạnh": ("nội lực", "uy lực", "bản lĩnh"),
    "nội tâm": ("bên trong", "cốt lõi", "tâm thế"),
    "tối ưu": ("tối đa hóa", "phát huy tối đa", "nâng cao"),
    "lực truyền": ("xung lực", "động lượng", "lực phát động"),
    "chuẩn": ("đúng kỹ thuật", "chính xác", "hợp lý"),
    "chứng kiến": ("ghi nhận", "cho thấy", "khắc họa"),
    "trải qua": ("bước qua", "đi qua", "vượt qua"),
    "nuôi dưỡng": ("hun đúc", "bồi đắp", "ươm mầm"),
    "dễ dàng": ("thuận lợi", "trơn tru", "nhanh gọn"),
    "lịch sử": ("truyền thống", "bề dày", "dấu mốc xưa"),
    "dẫn dắt": ("lèo lái", "chỉ đạo", "điều phối"),
    "phản ứng": ("ứng biến", "đáp trả", "xử lý tình huống"),
    "nhanh": ("mau lẹ", "tức thì", "chớp nhoáng"),
    "bền vững": ("dài lâu", "vững chãi", "lâu bền"),
    "vượt tuyến": ("xuyên tuyến", "từ tuyến dưới", "dài tầm cao"),
    "điều chỉnh": ("cân chỉnh", "tiết chế", "tinh chỉnh"),
    "đồng lòng": ("chung sức", "gắn kết", "hòa nhịp"),
    "vị trí": ("tọa độ", "điểm đặt", "chỗ đặt"),
    "cảm hứng": ("động lực", "nhiệt huyết", "nguồn năng lượng tích cực"),
    "footwork": ("nhịp bước chân", "khả năng di chuyển", "tốc độ chạy chỗ"),
}

_PROTECTED_ENTITY_PHRASES: Tuple[str, ...] = (
    "đội tuyển việt nam", "những chiến binh sao vàng", "chiến binh sao vàng",
    "manchester united", "u23 việt nam", "mu bàn chân",
)


def _extract_section_memory_and_repeats(
    title: str,
    summary_bullets: Sequence[str],
    built_sections: Sequence[Dict[str, str]],
    *,
    focus_keyword: Optional[str] = None,
    locked_corpus: str = "",
) -> Tuple[List[str], List[str]]:
    """Tổng hợp trí nhớ các mục đã viết (`section_memory`) và danh sách cụm từ cần tránh lặp (`anti_repeat_phrases`)."""
    memory_lines: List[str] = []
    if summary_bullets:
        sapo_short = " | ".join(_clean_text(b)[:85] for b in summary_bullets[:2] if _clean_text(b))
        if sapo_short:
            memory_lines.append(f"Sapo đã nêu: {sapo_short}")
    for idx_s, sec in enumerate(built_sections):
        hd = _clean_text(sec.get("heading"))[:48]
        body = _clean_multiline_body(sec.get("body") or "").replace("\n\n", " ")
        first_s = re.split(r"(?<=[.!?])\s+", body)[0] if body else ""
        core = " ".join(first_s.split()[:18])
        if hd or core:
            memory_lines.append(f"Mục {idx_s + 1} ({hd}): {core}")

    focus_no = _strip_accents_lower(focus_keyword or "")
    locked_no = _strip_accents_lower(locked_corpus or "")
    texts: List[str] = [title or ""] + list(summary_bullets or [])
    for sec in built_sections:
        texts.append(f"{sec.get('heading', '')} {sec.get('body', '')}")

    tri_cnt: Dict[Tuple[str, ...], int] = {}
    quad_cnt: Dict[Tuple[str, ...], int] = {}
    bi_cnt: Dict[Tuple[str, ...], int] = {}
    orig_map: Dict[Tuple[str, ...], str] = {}

    for t in texts:
        toks = _NGRAM_TOK_RE.findall(str(t or ""))
        lows = [tk.lower() for tk in toks]
        for i in range(len(lows) - 1):
            bg = (lows[i], lows[i + 1])
            bi_cnt[bg] = bi_cnt.get(bg, 0) + 1
            orig_map.setdefault(bg, " ".join(toks[i:i + 2]))
            if i + 2 < len(lows):
                tg = (lows[i], lows[i + 1], lows[i + 2])
                tri_cnt[tg] = tri_cnt.get(tg, 0) + 1
                orig_map.setdefault(tg, " ".join(toks[i:i + 3]))
            if i + 3 < len(lows):
                qg = (lows[i], lows[i + 1], lows[i + 2], lows[i + 3])
                quad_cnt[qg] = quad_cnt.get(qg, 0) + 1
                orig_map.setdefault(qg, " ".join(toks[i:i + 4]))

    def _is_exempt_phrase(phrase_low: str) -> bool:
        p_no = _strip_accents_lower(phrase_low)
        if focus_no and (p_no in focus_no or focus_no in p_no):
            return True
        if locked_no and p_no in locked_no:
            return True
        if any(p_no in prot or prot in p_no for prot in _PROTECTED_ENTITY_PHRASES):
            return True
        parts = phrase_low.split()
        meaningful = sum(1 for w in parts if w not in _VN_STOPWORDS and len(w) >= 2)
        return meaningful < 2

    cands: List[Tuple[int, int, str]] = []
    for gram, cnt in quad_cnt.items():
        if cnt >= 2:
            pl = " ".join(gram)
            if not _is_exempt_phrase(pl):
                cands.append((cnt, 4, orig_map[gram]))
    for gram, cnt in tri_cnt.items():
        if cnt >= 2:
            pl = " ".join(gram)
            if not _is_exempt_phrase(pl):
                cands.append((cnt, 3, orig_map[gram]))
    for gram, cnt in bi_cnt.items():
        if cnt >= 3:
            pl = " ".join(gram)
            if not _is_exempt_phrase(pl) and not all(w in _VN_STOPWORDS for w in gram):
                cands.append((cnt, 2, orig_map[gram]))

    cands.sort(key=lambda x: (-x[0], -x[1], x[2]))
    anti_phrases: List[str] = []
    for _, _, phrase_str in cands:
        p_low = phrase_str.lower()
        if any(p_low in existing.lower() or existing.lower() in p_low for existing in anti_phrases):
            continue
        anti_phrases.append(phrase_str)
        if len(anti_phrases) >= 10:
            break
    return memory_lines[:5], anti_phrases


def _diversify_overused_ngrams(
    article: Dict[str, Any],
    *,
    focus_keyword: Optional[str] = None,
    locked_corpus: str = "",
) -> Dict[str, Any]:
    """Hậu kiểm nhẹ sau sinh bài: nếu cụm 3-4 từ phi-thực-thể nào vẫn lặp >= 3 lần, biến thể các lần #3+ trong thân bài/court_tip."""
    if not isinstance(article, dict) or not article.get("sections"):
        return article
    out = {
        **article,
        "sections": [dict(s) for s in (article.get("sections") or []) if isinstance(s, dict)],
    }
    focus_no = _strip_accents_lower(focus_keyword or "")
    locked_no = _strip_accents_lower(locked_corpus or "")

    # Pre-diversify secondary occurrences of fixed cliché metaphor "Nhà hát của những giấc mơ"
    # so it stays evocative once instead of inflating 'những giấc mơ' >= 3x.
    dream_theater_re = re.compile(r"nhà\s+hát\s+của\s+những\s+giấc\s+mơ", re.IGNORECASE)
    dream_theater_kept = 0
    dream_theater_alts = ("thánh địa Old Trafford", "pháo đài Old Trafford", "sân Old Trafford")

    def _dedup_dream_theater(text_in: str, *, allow_edit: bool) -> str:
        nonlocal dream_theater_kept
        if not text_in or not dream_theater_re.search(text_in):
            return text_in

        def _rep_dt(m: re.Match[str]) -> str:
            nonlocal dream_theater_kept
            if not allow_edit or dream_theater_kept == 0:
                dream_theater_kept += 1
                return m.group(0)
            alt_dt = dream_theater_alts[(dream_theater_kept - 1) % len(dream_theater_alts)]
            dream_theater_kept += 1
            return _match_case_replacement(m.group(0), alt_dt)

        return dream_theater_re.sub(_rep_dt, text_in)

    out["title"] = _dedup_dream_theater(str(out.get("title") or ""), allow_edit=False)
    out["summary_bullets"] = [_dedup_dream_theater(str(b or ""), allow_edit=False) for b in (out.get("summary_bullets") or [])]
    for s_dt in out["sections"]:
        s_dt["heading"] = _dedup_dream_theater(str(s_dt.get("heading") or ""), allow_edit=False)
    for s_dt in out["sections"]:
        s_dt["body"] = _dedup_dream_theater(str(s_dt.get("body") or ""), allow_edit=True)
    out["court_tip"] = _dedup_dream_theater(str(out.get("court_tip") or ""), allow_edit=True)
    out["practical_tip"] = out["court_tip"]

    for _ in range(3):
        # Collect field tokens in same order as google_news_and_spell_auditor
        fields: List[Tuple[str, str]] = [("title", str(out.get("title") or ""))]
        for idx_b, b in enumerate(out.get("summary_bullets") or []):
            fields.append((f"bullet_{idx_b + 1}", str(b or "")))
        for idx_s, s in enumerate(out["sections"]):
            fields.append((f"sec_h_{idx_s}", str(s.get("heading") or "")))
            fields.append((f"sec_b_{idx_s}", str(s.get("body") or "")))
        fields.append(("court_tip", str(out.get("court_tip") or "")))

        tri_cnt: Dict[Tuple[str, str, str], int] = {}
        quad_cnt: Dict[Tuple[str, str, str, str], int] = {}
        for _, ftxt in fields:
            lows = [tk.lower() for tk in _NGRAM_TOK_RE.findall(ftxt)]
            for i in range(len(lows) - 2):
                tg = (lows[i], lows[i + 1], lows[i + 2])
                tri_cnt[tg] = tri_cnt.get(tg, 0) + 1
                if i + 3 < len(lows):
                    qg = (lows[i], lows[i + 1], lows[i + 2], lows[i + 3])
                    quad_cnt[qg] = quad_cnt.get(qg, 0) + 1

        hot_grams: List[Tuple[int, str]] = []
        for qg, c in quad_cnt.items():
            if c >= 3:
                hot_grams.append((c, " ".join(qg)))
        for tg, c in tri_cnt.items():
            if c >= 3:
                hot_grams.append((c, " ".join(tg)))
        hot_grams.sort(key=lambda x: (-x[0], -len(x[1])))

        blob_now_low = " ".join(ftxt.lower() for _, ftxt in fields)
        changed = False
        for occ_cnt, gram_low in hot_grams:
            parts = gram_low.split()
            if sum(1 for w in parts if w not in _VN_STOPWORDS and len(w) >= 2) < 2:
                continue
            g_no = _strip_accents_lower(gram_low)
            if re.search(r"(?:\d+-\d+|\d+['’%]|\bcm\b)", g_no):
                continue
            if focus_no and (g_no in focus_no or focus_no in g_no) and occ_cnt < 5:
                continue
            if locked_no and g_no in locked_no:
                continue
            if any(g_no == prot for prot in _PROTECTED_ENTITY_PHRASES):
                continue

            # Match across quotes/punctuation inside a clause just like _WORD_NUM_RE in the auditor
            pat_g = re.compile(
                (
                    r"(?<!Nhà hát của )(?<!nhà hát của )(?<![A-Za-zÀ-ỹ0-9])"
                    if gram_low == "những giấc mơ"
                    else r"(?<![A-Za-zÀ-ỹ0-9])"
                )
                + r"[\s'\"“”‘’()–-]+".join(re.escape(w) for w in parts)
                + r"(?![A-Za-zÀ-ỹ0-9])",
                re.IGNORECASE,
            )
            total_kept = 0
            # Keep title strictly immutable; count bullets/headings so body/tip take priority first
            title_txt = str(out.get("title") or "")
            total_kept += len(pat_g.findall(title_txt))
            if gram_low == "những giấc mơ":
                # Account for any preserved "Nhà hát của những giấc mơ" hits so non-theater hits get varied cleanly
                for _, ftxt_dt in fields:
                    total_kept += len(re.findall(r"nhà\s+hát\s+của\s+những\s+giấc\s+mơ", ftxt_dt, re.IGNORECASE))
            for fid, ftxt in fields:
                if fid.startswith(("bullet_", "sec_h_")):
                    total_kept += len(pat_g.findall(ftxt))

            def _vary_occurrence(
                exact_span: str,
                occ_idx: int,
                left_ctx_toks: Sequence[str] = (),
                right_ctx_toks: Sequence[str] = (),
            ) -> Optional[str]:
                low_span = exact_span.lower()
                span_no = _strip_accents_lower(exact_span)
                norm_span = re.sub(r"[\s'\"“”‘’()–-]+", " ", low_span).strip()
                span_prots = [p for p in _PROTECTED_ENTITY_PHRASES if p in span_no]
                span_nums = re.findall(r"\d+", exact_span)

                def _is_clean_rep(cand: str) -> bool:
                    if not cand or cand.lower() == low_span:
                        return False
                    cand_no = _strip_accents_lower(cand)
                    if any(p not in cand_no for p in span_prots):
                        return False
                    if span_nums and any(n not in cand for n in span_nums):
                        return False
                    rep_toks = _NGRAM_TOK_RE.findall(cand.lower())
                    if not rep_toks:
                        return False
                    l_slice = [t.lower() for t in left_ctx_toks[-2:]]
                    r_slice = [t.lower() for t in right_ctx_toks[:2]]
                    win_toks = l_slice + rep_toks + r_slice
                    rep_start = len(l_slice)
                    rep_end = rep_start + len(rep_toks)
                    for wi in range(len(win_toks) - 1):
                        in_rep_1 = rep_start <= wi < rep_end
                        if (in_rep_1 or rep_start <= wi + 1 < rep_end) and win_toks[wi] == win_toks[wi + 1] and win_toks[wi] not in {"song", "dần"}:
                            return False
                        if wi + 2 < len(win_toks) and (in_rep_1 or rep_start <= wi + 2 < rep_end) and win_toks[wi] == win_toks[wi + 2]:
                            return False
                    return True

                for ph_src in sorted(_VI_PHRASE_ALTERNATIVES.keys(), key=lambda k: (-len(k), k)):
                    if ph_src in low_span or ph_src == norm_span:
                        alts = _VI_PHRASE_ALTERNATIVES[ph_src]
                        ranked_alts = sorted(
                            enumerate(alts),
                            key=lambda pair: (blob_now_low.count(pair[1].lower()), (pair[0] - occ_idx) % len(alts)),
                        )
                        for _, alt_pick in ranked_alts:
                            if ph_src in low_span:
                                rep = re.sub(
                                    re.escape(ph_src),
                                    lambda m, ap=alt_pick: _match_case_replacement(m.group(0), ap),
                                    exact_span,
                                    count=1,
                                    flags=re.IGNORECASE,
                                )
                            else:
                                rep = _match_case_replacement(exact_span, alt_pick)
                            if _is_clean_rep(rep):
                                return rep
                for w_key in sorted(_VI_WORD_SYNONYMS.keys(), key=lambda k: (-len(k), k)):
                    if re.search(rf"(?<![A-Za-zÀ-ỹ0-9]){re.escape(w_key)}(?![A-Za-zÀ-ỹ0-9])", low_span):
                        syns = _VI_WORD_SYNONYMS[w_key]
                        ranked_syns = sorted(
                            enumerate(syns),
                            key=lambda pair: (blob_now_low.count(pair[1].lower()), (pair[0] - occ_idx) % len(syns)),
                        )
                        for _, alt_w in ranked_syns:
                            rep = re.sub(
                                rf"(?<![A-Za-zÀ-ỹ0-9]){re.escape(w_key)}(?![A-Za-zÀ-ỹ0-9])",
                                lambda m, aw=alt_w: _match_case_replacement(m.group(0), aw),
                                exact_span,
                                count=1,
                                flags=re.IGNORECASE,
                            )
                            if _is_clean_rep(rep):
                                return rep
                for conn_src, conn_alts in (
                    ("cùng với", ("song hành cùng", "kết hợp với")),
                    ("mà còn", ("đồng thời", "cũng như")),
                    ("khiến", ("làm cho", "đẩy")),
                    ("giúp", ("hỗ trợ", "tạo đà cho")),
                    ("nhằm", ("để", "hướng tới việc")),
                    ("dù", ("dẫu", "mặc dù")),
                    ("tuy", ("dẫu", "mặc dù")),
                    ("khi", ("lúc", "mỗi khi")),
                    ("để", ("nhằm",)),
                    ("tại", ("ở",)),
                    ("ở", ("tại",)),
                    ("cùng", ("với",)),
                    ("với", ("cùng",)),
                    ("bằng", ("qua",)),
                    ("đã", ("từng", "vốn")),
                    ("và", ("cùng", "cũng như")),
                ):
                    if conn_src == "với" and ("tỷ số" in low_span or "tỉ số" in low_span):
                        continue
                    if re.search(rf"(?<![A-Za-zÀ-ỹ0-9]){re.escape(conn_src)}(?![A-Za-zÀ-ỹ0-9])", low_span):
                        ranked_c = sorted(
                            enumerate(conn_alts),
                            key=lambda pair: (blob_now_low.count(pair[1].lower()), (pair[0] - occ_idx) % len(conn_alts)),
                        )
                        for _, alt_c in ranked_c:
                            rep = re.sub(
                                rf"(?<![A-Za-zÀ-ỹ0-9]){re.escape(conn_src)}(?![A-Za-zÀ-ỹ0-9])",
                                lambda m, ac=alt_c: _match_case_replacement(m.group(0), ac),
                                exact_span,
                                count=1,
                                flags=re.IGNORECASE,
                            )
                            if _is_clean_rep(rep):
                                return rep
                return None

            occ_counter = 0
            total_all_now = 0

            def _apply_pat_to_field(field_txt: str, *, mode: str) -> str:
                nonlocal total_kept, occ_counter, changed, total_all_now, blob_now_low
                if not pat_g.search(field_txt):
                    return field_txt

                def _sub_match(m: re.Match[str]) -> str:
                    nonlocal total_kept, occ_counter, changed, total_all_now, blob_now_low
                    if mode == "body":
                        if total_kept < 2:
                            total_kept += 1
                            return m.group(0)
                    elif total_all_now <= 2:
                        return m.group(0)
                    l_toks = _NGRAM_TOK_RE.findall(field_txt[:m.start()])
                    r_toks = _NGRAM_TOK_RE.findall(field_txt[m.end():])
                    cand_rep = _vary_occurrence(
                        m.group(0),
                        occ_counter,
                        left_ctx_toks=[t.lower() for t in l_toks[-3:]],
                        right_ctx_toks=[t.lower() for t in r_toks[:3]],
                    )
                    occ_counter += 1
                    if cand_rep:
                        changed = True
                        blob_now_low = f"{blob_now_low} {cand_rep.lower()}"
                        if mode != "body":
                            total_all_now -= 1
                        return cand_rep
                    if mode == "body":
                        total_kept += 1
                    return m.group(0)

                return pat_g.sub(_sub_match, field_txt)

            # First scan sec_b_0..sec_b_N (keeping up to 2 occurrences total), then court_tip
            for idx_s in range(len(out["sections"])):
                out["sections"][idx_s]["body"] = _apply_pat_to_field(str(out["sections"][idx_s].get("body") or ""), mode="body")

            new_tip = _apply_pat_to_field(str(out.get("court_tip") or ""), mode="body")
            out["court_tip"] = new_tip
            out["practical_tip"] = new_tip

            # Fallback: if title + bullets + headings ALONE already repeat >= 3x, vary trailing bullets/headings cleanly
            total_all_now = len(pat_g.findall(str(out.get("title") or ""))) + len(pat_g.findall(str(out.get("court_tip") or "")))
            for b_chk in (out.get("summary_bullets") or []):
                total_all_now += len(pat_g.findall(str(b_chk or "")))
            for s_chk in out["sections"]:
                total_all_now += len(pat_g.findall(str(s_chk.get("heading") or ""))) + len(pat_g.findall(str(s_chk.get("body") or "")))

            if total_all_now >= 3:
                bullets_list = list(out.get("summary_bullets") or [])
                for idx_b in range(len(bullets_list) - 1, -1, -1):
                    if total_all_now <= 2:
                        break
                    bullets_list[idx_b] = _apply_pat_to_field(str(bullets_list[idx_b] or ""), mode="fallback")
                out["summary_bullets"] = bullets_list

            if total_all_now >= 3:
                for idx_s in range(len(out["sections"]) - 1, -1, -1):
                    if total_all_now <= 2:
                        break
                    out["sections"][idx_s]["heading"] = _apply_pat_to_field(
                        str(out["sections"][idx_s].get("heading") or ""),
                        mode="fallback",
                    )

        if not changed:
            break
    return out


def _clean_text_cliches_and_typos(
    text: str,
    *,
    typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
    overused_counts: Optional[Dict[str, int]] = None,
    preserve_paragraphs: bool = False,
) -> str:
    """
    Hậu xử lý tất định trên CPU (< 1ms):
    1. Sửa sạch typo đã chuẩn hóa từ prompt & từ điển thực thể KB (`Livepool` -> `Liverpool`, `Picklebal` -> `Pickleball`).
    2. Thay thế 100% từ ghép vô nghĩa trong `BANNED_CLICHES` (`kịch trạng`, `đáng ngưỡng chấp`, `ngưỡng chấp`...).
    3. Giới hạn cụm sáo rỗng `OVERUSED_CLICHE_CAP` <= 1 lần toàn bài.
    """
    if not text:
        return ""
    out = unicodedata.normalize("NFC", str(text))

    # 0. Scrub accidental Vi+En CamelCase merges (e.g. 'chiếmLead' -> 'chiếm ưu thế') & English possessives ('Jones\'s' -> 'Jones')
    _en_camel_map = {
        "lead": " ưu thế",
        "goal": " bàn thắng",
        "win": " chiến thắng",
        "score": " tỷ số",
        "pass": " chuyền bóng",
        "press": " áp sát",
        "space": " khoảng trống",
        "control": " kiểm soát",
        "match": " trận đấu",
        "game": " trận đấu",
        "team": " đội bóng",
        "ball": " bóng",
        "half": " hiệp đấu",
        "zone": " khu vực",
        "play": " lối chơi",
        "time": " thời điểm",
    }
    _vi_camel_re = re.compile(
        r"([a-zà-ỹ]*[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ][a-z]{0,3})([A-Z][a-z]{1,16})\b"
    )
    if _vi_camel_re.search(out):
        def _fix_vi_camel(m: re.Match[str]) -> str:
            vn_ch, en_tail = m.group(1), m.group(2)
            return vn_ch + _en_camel_map.get(en_tail.lower(), "")
        out = _vi_camel_re.sub(_fix_vi_camel, out)
    out = re.sub(r"\b([A-Z][a-z]{2,18})['’]s\b", r"\1", out)

    # 1. Apply explicit prompt typo_corrections + strict KB entity typos
    merged_typos: Dict[str, str] = dict(get_kb_strict_typo_map())
    for item in (typo_corrections or []):
        if isinstance(item, dict):
            frm = str(item.get("original") or item.get("from") or "").strip()
            to = str(item.get("corrected") or item.get("to") or "").strip()
            if frm and to and frm.lower() != to.lower():
                merged_typos[frm.lower()] = to

    if merged_typos:
        for wrong_low in sorted(merged_typos.keys(), key=lambda k: (-len(k), k)):
            target_val = merged_typos[wrong_low]
            pat = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(wrong_low)}(?![\wÀ-ỹ])", re.IGNORECASE)
            if pat.search(out):
                def _sub_t(m: re.Match[str], tv: str = target_val) -> str:
                    if tv.isascii():
                        return tv
                    return _match_case_replacement(m.group(0), tv)
                out = pat.sub(_sub_t, out)

    # 1b. KB fuzzy correction (SequenceMatcher >= 0.86 & < 1.0) for LLM-invented Latin typos (e.g. "Liverool" -> "Liverpool")
    latin_canon = get_kb_latin_canonical_words()
    canon_vocab = get_kb_canonical_vocab()
    if latin_canon:
        def _sub_fuzzy_kb(m: re.Match[str]) -> str:
            tok = m.group(0)
            tok_low = tok.lower()
            if tok_low in _FUZZY_SAFELIST or tok_low in canon_vocab or tok_low in latin_canon:
                return tok
            best_ratio = 0.0
            best_word: Optional[str] = None
            for cand_low, (canon_word, _) in latin_canon.items():
                if abs(len(cand_low) - len(tok_low)) > 2:
                    continue
                ratio = difflib.SequenceMatcher(None, tok_low, cand_low).ratio()
                if ratio > best_ratio:
                    best_ratio = ratio
                    best_word = canon_word
            if best_word is not None and 0.86 <= best_ratio < 1.0:
                return best_word
            return tok

        out = re.sub(r"\b[A-Za-z]{6,}\b", _sub_fuzzy_kb, out)

    # 2. Replace 100% of BANNED_CLICHES (longest-first)
    for bad_phrase in sorted(BANNED_CLICHES.keys(), key=lambda k: (-len(k), k)):
        good_phrase = BANNED_CLICHES[bad_phrase]
        pat_bad = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(bad_phrase)}(?![\wÀ-ỹ])", re.IGNORECASE)
        if pat_bad.search(out):
            out = pat_bad.sub(lambda m, gp=good_phrase: _match_case_replacement(m.group(0), gp), out)

    # 3. Cap OVERUSED_CLICHE_CAP phrases to <= 1 across entire article
    if overused_counts is not None:
        for cliché in sorted(OVERUSED_CLICHE_CAP.keys(), key=lambda k: (-len(k), k)):
            alts = OVERUSED_CLICHE_CAP[cliché]
            pat_ov = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(cliché)}(?![\wÀ-ỹ])", re.IGNORECASE)
            if pat_ov.search(out):
                def _sub_ov(m: re.Match[str], cl: str = cliché, choices: Tuple[str, ...] = alts) -> str:
                    cnt = overused_counts.get(cl, 0) + 1
                    overused_counts[cl] = cnt
                    if cnt <= 1:
                        return m.group(0)
                    alt = choices[(cnt - 2) % len(choices)]
                    return _match_case_replacement(m.group(0), alt)
                out = pat_ov.sub(_sub_ov, out)

    return _clean_multiline_body(out) if preserve_paragraphs else _clean_text(out)


def _post_clean_generated_article(
    article: Dict[str, Any],
    *,
    sport_type: str,
    typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
    strip_chatbot_leakage: bool = True,
    repair_dangling: bool = True,
    allow_score_claims: Optional[bool] = None,
    source_corpus: str = "",
    topic_intent: Optional[str] = None,
    focus_keyword: Optional[str] = None,
    match_telemetry: Optional[Dict[str, Any]] = None,
    freeform_mode: bool = False,
) -> Dict[str, Any]:
    """Làm sạch đồng bộ toàn bộ trường của bài viết sau khi Ollama sinh JSON (0 typo, 0 từ ghép vô nghĩa, câu trọn vẹn).

    Lưu ý: Khi chạy TRƯỚC Cổng Kiểm Duyệt trong vòng retry, đặt
    `strip_chatbot_leakage=False, repair_dangling=False` để Cổng Kiểm Duyệt vẫn bắt được
    lỗi rò rỉ giọng chatbot (`CHATBOT_PERSONA_LEAKAGE`) và câu cụt (`UNCLOSED_DANGLING_SENTENCE`)
    nhằm nhả khóa GPU lịch sự và kích hoạt retry đúng chuẩn. Ở bước hậu kỳ cuối cùng trước khi trả về,
    cả hai cờ đều bật `True` để bảo đảm 100% đầu ra sạch và trọn câu.
    Khi `allow_score_claims is False` và `repair_dangling=True`, khóa hậu xử lý cũng sẽ tước bỏ
    mọi tỷ số/mốc phút ghi bàn tự bịa nếu LLM vẫn lọt qua vòng kiểm soát.
    """
    enforce_no_scores = (allow_score_claims is False) and repair_dangling
    enforce_past_tense = (str(topic_intent or "").strip().upper() == "MATCH_RECAP") and repair_dangling
    overused_counts: Dict[str, int] = {}
    clean_title = _strip_prompt_leak_tokens(
        _clean_text_cliches_and_typos(
            str(article.get("title") or ""),
            typo_corrections=typo_corrections,
            overused_counts=overused_counts,
            preserve_paragraphs=False,
        ),
        is_heading=True,
    )
    if enforce_no_scores:
        clean_title = _strip_fabricated_scores_and_minutes(clean_title, source_corpus, preserve_paragraphs=False)
    if enforce_past_tense:
        clean_title = _fix_match_recap_future_tense(clean_title)
    if repair_dangling and clean_title:
        clean_title = _compress_headline_cleanly(
            clean_title,
            focus_keyword=focus_keyword,
            match_telemetry=match_telemetry if allow_score_claims is True else None,
            topic_intent=topic_intent,
            max_len=66,
        )
    clean_bullets: List[str] = []
    for b in (article.get("summary_bullets") or []):
        if not _clean_text(b):
            continue
        cleaned_b = _strip_prompt_leak_tokens(
            _clean_text_cliches_and_typos(
                str(b or ""),
                typo_corrections=typo_corrections,
                overused_counts=overused_counts,
                preserve_paragraphs=False,
            ),
            is_heading=False,
        )
        if enforce_no_scores:
            cleaned_b = _strip_fabricated_scores_and_minutes(cleaned_b, source_corpus, preserve_paragraphs=False)
        if enforce_past_tense:
            cleaned_b = _fix_match_recap_future_tense(cleaned_b)
        if repair_dangling:
            cleaned_b = _clean_vietnamese_sport_slips_and_fragments(
                cleaned_b,
                sport_type=sport_type,
                preserve_paragraphs=False,
            )
            cleaned_b = _ensure_complete_vietnamese_sentence(
                cleaned_b,
                sport_type,
                is_court_tip=False,
                topic_intent=topic_intent,
                freeform_mode=freeform_mode,
            )
        if cleaned_b:
            clean_bullets.append(cleaned_b)
    clean_bullets = clean_bullets[:3]

    raw_sec_list = [s for s in (article.get("sections") or []) if isinstance(s, dict)]
    clean_sections: List[Dict[str, str]] = []
    for sec in raw_sec_list:
        raw_h = str(sec.get("heading") or sec.get("title") or "")
        # Drop spurious meta-section when 3B model echoes prompt guidelines as an extra H2 heading
        if _is_prompt_header_echo_heading(raw_h) and len(raw_sec_list) >= 4:
            continue
        h = _strip_prompt_leak_tokens(
            _clean_text_cliches_and_typos(
                raw_h,
                typo_corrections=typo_corrections,
                overused_counts=overused_counts,
                preserve_paragraphs=False,
            ),
            is_heading=True,
        )
        if not h or len(h) < 6:
            h = f"Điểm nhấn chuyên môn {normalize_sport_type(sport_type)}"
        b_raw = _strip_prompt_leak_tokens(
            _clean_text_cliches_and_typos(
                str(sec.get("body") or sec.get("content") or ""),
                typo_corrections=typo_corrections,
                overused_counts=overused_counts,
                preserve_paragraphs=True,
            ),
            is_heading=False,
        )
        if enforce_no_scores:
            h = _strip_fabricated_scores_and_minutes(h, source_corpus, preserve_paragraphs=False)
            b_raw = _strip_fabricated_scores_and_minutes(b_raw, source_corpus, preserve_paragraphs=True)
        if enforce_past_tense:
            h = _fix_match_recap_future_tense(h)
            b_raw = _fix_match_recap_future_tense(b_raw)
        b_clean = (_strip_chatbot_leakage_sentences(b_raw) or b_raw) if strip_chatbot_leakage else b_raw
        if repair_dangling and b_clean:
            b_clean = _clean_vietnamese_sport_slips_and_fragments(
                b_clean,
                sport_type=sport_type,
                preserve_paragraphs=True,
            )
        # Ensure body ends cleanly with terminal punctuation (not truncated mid-clause) on final polish
        if repair_dangling and b_clean and b_clean[-1] not in ".!?\"”')":
            b_clean = b_clean.rstrip(",;:-– ") + "."
        if h and b_clean:
            clean_sections.append({"heading": h, "body": b_clean})

    raw_tip = _strip_prompt_leak_tokens(
        _clean_text_cliches_and_typos(
            str(article.get("court_tip") or article.get("practical_tip") or ""),
            typo_corrections=typo_corrections,
            overused_counts=overused_counts,
            preserve_paragraphs=False,
        ),
        is_heading=False,
    )
    if enforce_no_scores:
        raw_tip = _strip_fabricated_scores_and_minutes(raw_tip, source_corpus, preserve_paragraphs=False)
    if enforce_past_tense:
        raw_tip = _fix_match_recap_future_tense(raw_tip)
    if repair_dangling and raw_tip:
        raw_tip = _clean_vietnamese_sport_slips_and_fragments(
            raw_tip,
            sport_type=sport_type,
            preserve_paragraphs=False,
        )
    clean_tip = (
        _ensure_complete_vietnamese_sentence(
            raw_tip,
            sport_type,
            is_court_tip=True,
            topic_intent=topic_intent,
            freeform_mode=freeform_mode,
        )
        if repair_dangling
        else raw_tip
    )

    return {
        **article,
        "title": clean_title,
        "summary_bullets": clean_bullets,
        "sections": clean_sections,
        "court_tip": clean_tip,
        "practical_tip": clean_tip,
    }


def _synthesize_deterministic_fallback(
    *,
    mode: str,
    sport_type: str,
    topic: str,
    fact_bullets: List[str],
    tone: str,
) -> Dict[str, Any]:
    clean_topic = _clean_text(topic) or f"Cẩm nang rèn luyện {sport_type} hiệu quả cùng cộng đồng SPORTY"
    clean_facts = [_clean_text(f) for f in fact_bullets if _clean_text(f)]
    sport_label = sport_type if sport_type != "Thể thao chung" else "thể thao phong trào"

    if mode == "AI_EVENT":
        title = clean_topic if len(clean_topic) >= 24 else f"Điểm nhấn sự kiện {sport_type}: {clean_topic}"
    elif mode == "AI_COMMUNITY_DIGEST":
        title = clean_topic if len(clean_topic) >= 24 else f"Nhịp đập cộng đồng SPORTY: {clean_topic}"
    elif mode == "AI_EVENT_BRIEF":
        title = clean_topic if len(clean_topic) >= 24 else f"Tiêu điểm {sport_type}: {clean_topic}"
    else:
        title = clean_topic if len(clean_topic) >= 24 else f"Cẩm nang {sport_type}: {clean_topic}"

    if clean_facts:
        summary_bullets = clean_facts[:3]
        while len(summary_bullets) < 3:
            if len(summary_bullets) == 1:
                summary_bullets.append(
                    f"Góc nhìn biên tập SPORTY giúp cộng đồng người chơi {sport_label} nắm rõ thông tin cốt lõi và chuẩn bị thể lực tốt nhất."
                )
            else:
                summary_bullets.append(
                    f"Áp dụng các nguyên tắc khởi động, phân phối sức và kết nối đồng đội để nâng cao chất lượng mỗi buổi ra sân {sport_label}."
                )

        fact_para_1 = " ".join(clean_facts[:3])
        fact_para_2 = " ".join(clean_facts[3:6]) if len(clean_facts) > 3 else (
            f"Từ những dữ kiện thực tế này, cộng đồng người chơi {sport_label} tại SPORTY có thể chủ động sắp xếp lịch tập luyện, "
            f"rủ thêm đồng đội phù hợp trình độ và chuẩn bị đầy đủ trang bị cần thiết trước giờ ra sân."
        )
        sections = [
            {
                "heading": "Những điểm nhấn đáng chú ý nhất",
                "body": (
                    f"{fact_para_1} Đây là những thông tin cốt lõi giúp cộng đồng yêu thích {sport_label} "
                    f"nắm bắt trọn vẹn bối cảnh sự kiện và lên kế hoạch tham gia một cách chủ động, hiệu quả."
                ),
            },
            {
                "heading": f"Ý nghĩa và cơ hội kết nối cộng đồng {sport_type}",
                "body": (
                    f"{fact_para_2} Khi duy trì nhịp độ thi đấu và giao lưu đều đặn, người chơi không chỉ cải thiện sức bền "
                    f"tim mạch mà còn mở rộng mạng lưới đồng đội chung đam mê, nâng cao tinh thần thi đấu Fair-Play."
                ),
            },
            {
                "heading": "Chuẩn bị thể lực và trang bị trước giờ ra sân",
                "body": (
                    f"Để đạt phong độ ổn định với bộ môn {sport_label}, người chơi nên dành thời gian khởi động động các khớp "
                    f"cổ chân, gối, vai và kiểm tra kỹ giày chuyên dụng cùng dụng cụ thi đấu. Bổ sung đủ nước và giữ nhịp thở "
                    f"đều đặn trong suốt buổi chơi sẽ giúp giảm thiểu nguy cơ căng cơ và giữ cảm giác bóng tốt đến phút cuối."
                ),
            },
        ]
    else:
        summary_bullets = [
            f"Tổng hợp những nguyên tắc nền tảng và kỹ thuật quan trọng xoay quanh chủ đề {clean_topic}.",
            f"Phân tích lỗi thường gặp của người chơi {sport_label} phong trào cùng cách khắc phục trực tiếp trên sân.",
            f"Lộ trình áp dụng thực tế giúp nâng cao cảm giác thi đấu, độ bền thể lực và phòng tránh chấn thương.",
        ]
        sections = [
            {
                "heading": f"Vì sao chủ đề này quan trọng với người chơi {sport_type}?",
                "body": (
                    f"Trong quá trình tập luyện và thi đấu {sport_label}, chủ đề \"{clean_topic}\" đóng vai trò then chốt "
                    f"giúp người chơi tối ưu hiệu suất vận động và duy trì sự ổn định xuyên suốt trận đấu. Thay vì tập luyện "
                    f"theo cảm tính, việc hiểu đúng nguyên lý cơ bản sẽ giúp từng bước di chuyển và pha xử lý trở nên gọn gàng, "
                    f"tiết kiệm thể lực và hiệu quả hơn rõ rệt."
                ),
            },
            {
                "heading": "Những yếu tố kỹ thuật và chiến thuật cần chú trọng",
                "body": (
                    f"Người chơi {sport_label} nên bắt đầu từ nền tảng giữ thăng bằng trọng tâm, quan sát không gian sân trước khi "
                    f"ra quyết định và duy trì sự giao tiếp rõ ràng với đồng đội. Khi tập trung cải thiện từng chi tiết nhỏ trong "
                    f"những buổi tập chất lượng, tốc độ phản xạ và độ chính xác của các pha xử lý sẽ tiến bộ bền vững qua từng tuần."
                ),
            },
            {
                "heading": "Cách rèn luyện đều đặn và hạn chế chấn thương",
                "body": (
                    f"Một buổi ra sân hiệu quả luôn bắt đầu bằng phần khởi động kỹ lưỡng từ khớp cổ chân, khớp gối đến vùng vai "
                    f"và kết thúc bằng động tác giãn cơ nhẹ nhàng để phục hồi. Duy trì lịch vận động hợp lý, chọn mặt sân đạt chuẩn "
                    f"và giày phù hợp với bộ môn {sport_label} là chìa khóa để chơi thể thao lâu dài và đầy hứng khởi."
                ),
            },
        ]

    tip = (
        f"Hãy dành thời gian khởi động kỹ khớp cổ chân, gối và vai trước mỗi trận {sport_label}, "
        f"chọn mặt sân đạt chuẩn và rủ thêm đồng đội cùng trình độ trên SPORTY để buổi tập luôn trọn vẹn và an toàn."
    )

    return {
        "title": title,
        "summary_bullets": summary_bullets[:3],
        "sections": sections,
        "court_tip": tip,
        "practical_tip": tip,
    }


def _parse_editorial_constraints_list(raw: Any, *, max_items: int = 6) -> List[str]:
    """Chuẩn hóa `must_include` / `avoid_points` từ chuỗi (xuống dòng, `;`, `,`, `|`) hoặc list thành danh sách gọn."""
    if raw is None:
        return []
    candidates: List[str] = []
    if isinstance(raw, str):
        for seg in re.split(r"[\r\n;|,]+", raw):
            cleaned = _clean_text(seg.lstrip("-•* ").strip())
            if cleaned:
                candidates.append(cleaned[:160])
    elif isinstance(raw, (list, tuple, set)):
        for item in raw:
            if isinstance(item, str):
                cleaned = _clean_text(item.lstrip("-•* ").strip())
                if cleaned:
                    candidates.append(cleaned[:160])
            elif item is not None:
                cleaned = _clean_text(str(item))
                if cleaned:
                    candidates.append(cleaned[:160])

    deduped: List[str] = []
    seen: Set[str] = set()
    for cand in candidates:
        norm = _strip_accents_lower(cand)
        if norm and norm not in seen:
            seen.add(norm)
            deduped.append(cand)
            if len(deduped) >= max_items:
                break
    return deduped


def _normalize_custom_outline(raw_outline: Any) -> List[Dict[str, Any]]:
    """Chuẩn hóa `custom_outline` của Admin thành danh sách `{heading, key_points}` (tối đa 6 mục)."""
    if not isinstance(raw_outline, (list, tuple)):
        return []
    normalized: List[Dict[str, Any]] = []
    seen_headings: Set[str] = set()
    for item in raw_outline:
        heading = ""
        key_points: List[str] = []
        if isinstance(item, dict):
            heading = _clean_text(item.get("heading") or item.get("title") or item.get("h2"))
            raw_kps = (
                item.get("key_points")
                if item.get("key_points") is not None
                else (
                    item.get("keyPoints")
                    if item.get("keyPoints") is not None
                    else (item.get("points") or item.get("notes") or [])
                )
            )
            if isinstance(raw_kps, str):
                key_points = [
                    _clean_text(x.lstrip("-•* ").strip())[:140]
                    for x in re.split(r"[\r\n;]+", raw_kps)
                    if _clean_text(x.lstrip("-•* ").strip())
                ][:4]
            elif isinstance(raw_kps, (list, tuple)):
                key_points = [
                    _clean_text(str(x).lstrip("-•* ").strip())[:140]
                    for x in raw_kps
                    if _clean_text(str(x).lstrip("-•* ").strip())
                ][:4]
        elif isinstance(item, str):
            heading = _clean_text(item)

        if not heading:
            continue
        hn = _strip_accents_lower(heading)
        if hn in seen_headings:
            continue
        seen_headings.add(hn)
        normalized.append({"heading": heading[:100], "key_points": key_points})
        if len(normalized) >= 6:
            break
    return normalized


def _normalize_custom_summary_bullets(raw_bullets: Any) -> List[str]:
    """Chuẩn hóa `custom_summary_bullets` của Admin thành tối đa 3 câu Sapo sạch."""
    if raw_bullets is None:
        return []
    if isinstance(raw_bullets, str):
        items = [ln.lstrip("-•*0123456789. ").strip() for ln in raw_bullets.splitlines() if ln.strip()]
    elif isinstance(raw_bullets, (list, tuple)):
        items = [str(x or "").lstrip("-•* ").strip() for x in raw_bullets]
    else:
        return []
    return [_clean_text(x) for x in items if _clean_text(x)][:3]


def _get_outline_few_shot_for_intent(
    topic_intent: str,
    allow_score_claims: Optional[bool] = None,
    *,
    is_pro_match: bool = False,
    temporal_focus: str = "",
) -> str:
    """Trả về 1 ví dụ JSON dàn ý ngắn gọn khớp `topic_intent` (không mồi tỷ số giả khi chưa có nguồn)."""
    intent = str(topic_intent or "TECHNIQUE_GUIDE").strip().upper()
    score_ok = bool(allow_score_claims is True)

    if intent == "MATCH_RECAP" and score_ok:
        second_h2 = (
            "Ý nghĩa cục diện và bước chuẩn bị cho vòng đấu tới"
            if is_pro_match
            else "Bản lĩnh thoát pressing ở khu trung tuyến"
        )
        second_kp = "Tác động bảng xếp hạng và nhịp độ đội bóng" if is_pro_match else "Tam giác chuyền ngắn qua hành lang trong"
        return (
            '{"title":"FC Thủ Đức 2-1 FC Quận 7: Thoát pressing định đoạt cúp",'
            '"summary_bullets":["FC Thủ Đức thắng FC Quận 7 2-1 nhờ tốc độ chuyển trạng thái.",'
            '"Minh Quân mở tỷ số phút 24, Hoàng Nam gỡ hòa phút 50 trước khi Đức Anh ấn định phút 54.",'
            '"Khả năng thoát pressing trung tuyến giúp đội chủ nhà làm chủ thế trận."],'
            '"outline":[{"heading":"Diễn biến chính và bước ngoặt trận đấu","key_points":["Ba bàn thắng định đoạt cục diện"]},'
            f'{{"heading":"{second_h2}","key_points":["{second_kp}"]}}]}}'
        )
    if intent == "CLUB_STORY":
        if temporal_focus:
            return (
                '{"title":"Đội tuyển Việt Nam 2027: Lộ trình trẻ hóa và khát vọng châu lục",'
                '"summary_bullets":["Chu kỳ chuẩn bị hướng tới năm 2027 tập trung vào lứa cầu thủ kế cận giàu khát vọng.",'
                '"Sự kết hợp giữa trụ cột kinh nghiệm và nhân tố trẻ mở ra chiều sâu đội hình.",'
                '"Điểm tựa Mỹ Đình và tình yêu cổ động viên tiếp sức cho chặng đường mới."],'
                '"outline":[{"heading":"Bức tranh mục tiêu và chu kỳ chuẩn bị hướng tới 2027","key_points":["Định hướng dài hạn và đấu trường khu vực"]},'
                '{"heading":"Thế hệ kế cận và niềm tự hào màu cờ sắc áo","key_points":["Trao cơ hội cho lớp trẻ trưởng thành"]}]}'
            )
        return (
            '{"title":"Manchester United: Ký ức Nhà hát và sợi dây gắn kết bền bỉ",'
            '"summary_bullets":["Biệt danh Quỷ đỏ và sân Old Trafford khắc sâu bản sắc văn hóa bóng đá đặc trưng.",'
            '"Các thế hệ biểu tượng đã hun đúc tinh thần chiến đấu không bỏ cuộc.",'
            '"Tình cảm của cộng đồng cổ động viên toàn cầu giữ ngọn lửa truyền thống rực cháy."],'
            '"outline":[{"heading":"Dấu ấn sân Old Trafford và biểu tượng truyền thống","key_points":["Bản sắc văn hóa và niềm tự hào khán đài"]},'
            '{"heading":"Thế hệ biểu tượng và tình yêu bền chặt của người hâm mộ","key_points":["Ký ức gắn bó qua nhiều thập kỷ"]}]}'
        )
    if intent == "GENERAL_EDITORIAL":
        return (
            '{"title":"Lịch sử môn cầu lông thế giới: Từ trò chơi cổ đến Olympic",'
            '"summary_bullets":["Cầu lông hiện đại khởi nguồn từ môn Poona tại Ấn Độ trước khi được chuẩn hóa ở Anh thế kỷ 19.",'
            '"Liên đoàn Cầu lông Thế giới ra đời năm 1934 giúp bộ môn phát triển rộng khắp toàn cầu.",'
            '"Cầu lông chính thức trở thành môn thi đấu Olympic từ kỳ Thế vận hội Barcelona 1992."],'
            '"outline":[{"heading":"Nguồn gốc sơ khai và cột mốc chuẩn hóa luật chơi hiện đại","key_points":["Từ Poona tới câu lạc bộ Bath tại Anh"]},'
            '{"heading":"Bước ngoặt Olympic và sức hút của cầu lông đương đại","key_points":["Hành trình phổ biến tại châu Á và thế giới"]}]}'
        )
    if intent in ("TACTICAL_PREVIEW", "MATCH_RECAP") or (intent == "LAST_RESULT" and not score_ok):
        return (
            '{"title":"Phân tích bản sắc pressing và chuyển đổi trạng thái ở tuyến giữa",'
            '"summary_bullets":["Cấu trúc pressing tầm trung giúp đội bóng giữ cự ly đội hình chặt chẽ.",'
            '"Khả năng kiểm soát hành lang trong mở ra hướng lên bóng trực diện.",'
            '"Điểm nóng khu trung tuyến đóng vai trò then chốt trong thế trận kiểm soát."],'
            '"outline":[{"heading":"Cấu trúc đội hình và cơ chế vận hành lối chơi","key_points":["Cự ly ba tuyến và nhịp áp sát"]},'
            '{"heading":"Điểm nóng hành lang trong và bài toán chuyển trạng thái","key_points":["Tốc độ đưa bóng lên phía trên"]}]}'
        )
    if intent == "GEAR_AND_HEALTH":
        return (
            '{"title":"Chọn thông số vợt chuẩn và khởi động đúng cách để bảo vệ khớp cổ tay",'
            '"summary_bullets":["Trọng lượng và độ dày mặt vợt ảnh hưởng trực tiếp tới khả năng kiểm soát bóng.",'
            '"Khởi động động 10 phút giúp giảm nguy cơ quá tải gân khuỷu tay và cổ chân.",'
            '"Kết hợp chọn giày bám sân chuẩn mực giúp người chơi duy trì phong độ bền bỉ."],'
            '"outline":[{"heading":"Tiêu chí thông số dụng cụ phù hợp thể trạng","key_points":["Trọng lượng và điểm cân bằng"]},'
            '{"heading":"Quy trình khởi động an toàn phòng tránh chấn thương","key_points":["Làm nóng khớp vai, cổ tay và gối"]}]}'
        )
    if intent in ("EVENT_PROMO", "DAILY_MATCHDAY"):
        return (
            '{"title":"Giải đấu giao lưu cuối tuần SPORTY: Điểm hẹn kết nối cộng đồng đam mê",'
            '"summary_bullets":["Sự kiện quy tụ các đội phong trào thi đấu theo thể thức chia bảng cạnh tranh.",'
            '"Lịch thi đấu và thông tin sân bãi được công bố minh bạch giúp vận động viên chủ động.",'
            '"Không khí giao lưu Fair-Play tạo nên ngày hội thể thao sôi nổi cuối tuần."],'
            '"outline":[{"heading":"Toàn cảnh lịch trình và thể thức thi đấu sự kiện","key_points":["Thời gian, địa điểm và quy mô tham dự"]},'
            '{"heading":"Điểm nhấn kết nối cộng đồng và lưu ý chuẩn bị","key_points":["Chuẩn bị thể lực và trang bị ra sân"]}]}'
        )
    if intent in LOOKUP_INTENTS:
        if intent == "LAST_RESULT" and score_ok:
            return (
                '{"title":"Kết quả trận gần nhất: Bước ngoặt chiến thuật định đoạt tỷ số chung cuộc",'
                '"summary_bullets":["Đội thắng tận dụng tốt các pha chuyển trạng thái để định đoạt trận đấu.",'
                '"Các mốc bàn thắng phản ánh đúng thế trận kiểm soát khu trung tuyến.",'
                '"Kết quả này tạo đà tâm lý tích cực cho chặng đường kế tiếp tại giải."],'
                '"outline":[{"heading":"Kết quả chung cuộc và dấu ấn các bàn thắng","key_points":["Tỷ số và diễn biến then chốt"]},'
                '{"heading":"Phân tích nguyên nhân chiến thuật định đoạt trận đấu","key_points":["Kiểm soát nhịp độ và tận dụng cơ hội"]}]}'
            )
        return (
            '{"title":"Cập nhật lịch thi đấu và tương quan chuyên môn trước giờ bóng lăn",'
            '"summary_bullets":["Thông tin đối thủ, khung giờ Việt Nam và giải đấu được tổng hợp chính xác từ dữ kiện.",'
            '"Phong độ gần đây của hai đội cho thấy sự cân bằng ở khu vực tuyến giữa.",'
            '"Điểm nóng chiến thuật hai cánh hứa hẹn định đoạt nhịp độ màn so tài."],'
            '"outline":[{"heading":"Thông tin lịch thi đấu, đối thủ và giải đấu chi tiết","key_points":["Mốc giờ Việt Nam và địa điểm"]},'
            '{"heading":"Tương quan lực lượng và điểm nóng chiến thuật","key_points":["Phong độ gần đây và cách tiếp cận"]}]}'
        )
    return (
        '{"title":"Làm chủ bước tách chân và điểm chạm bóng chuẩn xác khi ra sân",'
        '"summary_bullets":["Bước tách chân đúng nhịp giúp người chơi giữ thăng bằng và phản xạ linh hoạt.",'
        '"Lỗi phổ biến của người mới là vung tay vội vàng trước khi ổn định trọng tâm.",'
        '"Bài tập di chuyển ngắn 15 phút mỗi buổi giúp cải thiện rõ độ ổn định."],'
        '"outline":[{"heading":"Nguyên lý kỹ thuật và tư thế chuẩn bị cốt lõi","key_points":["Trọng tâm thấp và điểm chạm trước thân"]},'
        '{"heading":"Lỗi thường gặp và bài tập thực chiến trên sân","key_points":["Khắc phục thói quen đứng thẳng chân"]}]}'
    )


def _normalize_editorial_angle(raw_angle: Any, ctx_pkt: Optional[Dict[str, Any]] = None) -> str:
    """Chuẩn hóa `editorial_angle` (bỏ qua giá trị mặc định 'Tự động' / 'auto')."""
    cand = _clean_text(raw_angle)
    if not cand and isinstance(ctx_pkt, dict):
        cand = _clean_text(ctx_pkt.get("editorial_angle"))
    if not cand or _strip_accents_lower(cand) in ("tu dong", "auto", "default"):
        return ""
    return cand[:180]


def _append_separated_fact_blocks(
    lines: List[str],
    *,
    locked_sources: Sequence[str],
    background_sources: Sequence[str],
    max_locked: int = 7,
    max_background: int = 4,
    locked_header: str = "DỮ KIỆN KHÓA BẮT BUỘC TUÂN THỦ:",
    background_header: str = (
        "TƯ LIỆU NỀN THAM KHẢO (chỉ dùng hỗ trợ khi khớp đúng CHỦ ĐỀ TRỌNG TÂM & GÓC VIẾT; "
        "KHÔNG gượng ép thuật ngữ chiến thuật khô cứng như 'cự ly ba tuyến' vào bài chân dung/lộ trình):"
    ),
) -> None:
    """Tách bạch dữ kiện khóa bắt buộc với tư liệu nền RAG (Intent-First, RAG-Second)."""
    seen_norms: Set[str] = set()
    locked_items: List[str] = []
    for raw in locked_sources:
        cleaned = _clean_text(raw)[:220]
        norm = _strip_accents_lower(cleaned)
        if cleaned and norm not in seen_norms:
            seen_norms.add(norm)
            locked_items.append(cleaned)
            if len(locked_items) >= max_locked:
                break

    bg_items: List[str] = []
    for raw in background_sources:
        cleaned = _clean_text(raw)[:220]
        norm = _strip_accents_lower(cleaned)
        if cleaned and norm not in seen_norms:
            seen_norms.add(norm)
            bg_items.append(cleaned)
            if len(bg_items) >= max_background:
                break

    if locked_items:
        lines.append(locked_header)
        for item in locked_items:
            lines.append(f"- {item}")
    if bg_items:
        lines.append(background_header)
        for item in bg_items:
            lines.append(f"- {item}")


def _is_pro_match_context(
    topic: str = "",
    ctx_pkt: Optional[Dict[str, Any]] = None,
    fact_bullets: Sequence[str] = (),
) -> bool:
    """Nhận diện trận đấu/đội bóng chuyên nghiệp quốc tế hoặc V-League (tránh gượng ép bài tập phong trào SPORTY)."""
    pkt = ctx_pkt if isinstance(ctx_pkt, dict) else {}
    internal_ctx = pkt.get("internal_today_context")
    if isinstance(internal_ctx, dict) and internal_ctx.get("has_db_events"):
        return False
    blob_low = _strip_accents_lower(
        " ".join(
            [str(topic or "")]
            + [str(f) for f in (fact_bullets or [])]
            + [str(pkt.get("normalized_prompt") or ""), str(pkt.get("entity_name") or "")]
        )
    )
    if any(tok in blob_low for tok in ("sporty", "phong trao", "san 5", "san 7", "fc quan", "fc thu duc", "giao huu noi bo")):
        return False
    if isinstance(pkt.get("match_telemetry"), dict):
        return True
    if pkt.get("entity_ids") or pkt.get("resolved_entities"):
        return True
    pro_cues = (
        "liverpool", "chelsea", "arsenal", "manchester", "real madrid", "barcelona",
        "bayern", "psg", "tottenham", "juventus", "inter", "ac milan", "atletico",
        "viet nam", "dtvn", "u23", "premier league", "champions league", "la liga",
        "serie a", "bundesliga", "asian cup", "asean cup", "world cup", "v-league",
    )
    return any(cue in blob_low for cue in pro_cues)


def _build_editorial_system_prompt(
    persona_context_packet: Dict[str, Any],
    *,
    section_mode: bool = False,
    freeform_mode: bool = False,
) -> str:
    """Lắp ghép System Prompt theo `topic_intent`, xử lý riêng `CLUB_STORY`, `GENERAL_EDITORIAL`, `freeform_mode` và `MATCH_RECAP` chuyên nghiệp."""
    raw_intent = str(persona_context_packet.get("topic_intent") or "TECHNIQUE_GUIDE").strip().upper()
    is_freeform = bool(freeform_mode or persona_context_packet.get("freeform_mode"))
    is_pro = _is_pro_match_context("", persona_context_packet, ())
    if raw_intent not in ("CLUB_STORY", "GENERAL_EDITORIAL") and not (
        is_freeform and raw_intent not in ("MATCH_RECAP", "LAST_RESULT", "TACTICAL_PREVIEW")
    ):
        base_sys = (
            build_section_journalist_system_prompt(persona_context_packet)
            if section_mode
            else build_veteran_journalist_system_prompt(persona_context_packet)
        )
        if raw_intent in ("MATCH_RECAP", "LAST_RESULT") and is_pro:
            base_sys += (
                "\n- TRẬN ĐẤU CHUYÊN NGHIỆP: Giữ trọn góc nhìn bình luận chuyên nghiệp, phân tích diễn biến và ý nghĩa cục diện giải đấu; "
                "TUYỆT ĐỐI KHÔNG gượng ép mục H2 hay lời khuyên 'người chơi phong trào SPORTY'."
            )
        return base_sys

    if raw_intent == "GENERAL_EDITORIAL" or is_freeform:
        free_note = (
            "- CHẾ ĐỘ VIẾT TỰ DO (FREEFORM): Viết tự nhiên, sáng tạo trực tiếp theo CHỦ ĐỀ TRỌNG TÂM, GÓC VIẾT và ràng buộc của biên tập viên mà KHÔNG cần chèn tư liệu RAG nền."
            if is_freeform
            else "- ĐỊNH HƯỚNG CHUYÊN ĐỀ MỞ: Khai thác đúng bản chất chủ đề (lịch sử, văn hóa, phong trào, sức khỏe vận động, giáo dục thể chất) bằng giọng văn báo chí mạch lạc, giàu thông tin."
        )
        if section_mode:
            return "\n".join([
                "Bạn là Cây bút bình luận & Biên Tập Viên Thể Thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
                free_note,
                "- NGÔN NGỮ BÁO CHÍ: Tiếng Việt tự nhiên, giàu chiều sâu và khách quan; KHÔNG gượng ép bài tập kỹ thuật, thuật ngữ chiến thuật khô cứng hay lời mời đặt sân phong trào khi bài viết không yêu cầu.",
                "- ĐỘ DÀI & BỐ CỤC BẮT BUỘC: Viết ĐẦY ĐỦ 130–180 từ chia thành 2 hoặc 3 đoạn văn mạch lạc ngăn cách bằng \\n\\n (mỗi đoạn 50–85 từ, mỗi câu <= 32 từ, trọn câu có dấu chấm). Đổi từ ngữ đa dạng, KHÔNG lặp lại cụm từ quá 2 lần.",
                "- CẤM TUYỆT ĐỐI: bịa tỷ số chung cuộc/phút ghi bàn hay số liệu giả; lặp Sapo/mục trước; giọng chatbot CSKH; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); link ngoài, cá độ, CJK/Cyrillic.",
                'CHỈ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown): {"heading": "Tiêu đề H2", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
            ])
        return "\n".join([
            "Bạn là Cây bút bình luận & Tổng Biên Tập thể thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
            free_note,
            "- VĂN PHONG: Câu <= 32 từ, đoạn < 105 từ (tách bằng \\n\\n), kết thúc trọn câu; bám sát 100% chủ đề người dùng nhập, KHÔNG gượng ép mẹo kỹ thuật hay lời chào mời đặt sân nếu bài không viết về tập luyện.",
            "- CẤM TUYỆT ĐỐI: giọng chatbot CSKH; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); bịa tỷ số/phút ghi bàn ngoài nguồn; link ngoài, cá độ, CJK/Cyrillic.",
            'CHỈ xuất DUY NHẤT 1 JSON object hợp lệ (không markdown) đúng 4 khóa: {"title":"48-64 ký tự","summary_bullets":["ý 1.","ý 2.","ý 3."],"sections":[{"heading":"Tiêu đề H2","body":"Đoạn 1...\\n\\nĐoạn 2..."}],"court_tip":"Gợi ý thực tế 22-45 từ."}',
        ])

    norm_sport = normalize_sport_type(str(persona_context_packet.get("sport_type") or "Bóng đá"))
    angle_low = _strip_accents_lower(str(persona_context_packet.get("editorial_angle") or ""))
    temporal_focus = _clean_text(persona_context_packet.get("temporal_focus"))
    tactical_angle = any(tok in angle_low for tok in ("chien thuat", "loi choi", "so do"))
    lexicon = SPORT_JOURNALIST_LEXICON.get(norm_sport) or SPORT_JOURNALIST_LEXICON["Thể thao chung"]
    lang_guidance = (
        f"- THUẬT NGỮ {norm_sport.upper()} (dùng tự nhiên khi phân tích lối chơi): {', '.join(lexicon[:5])}."
        if tactical_angle
        else "- NGÔN NGỮ BÁO CHÍ: Tiếng Việt tự nhiên, giàu cảm xúc và chiều sâu câu chuyện, bối cảnh giải đấu, sân nhà và khát vọng cống hiến; KHÔNG gượng ép thuật ngữ chiến thuật khô cứng (như 'cự ly ba tuyến') nếu chủ đề là chân dung/lộ trình."
    )
    temporal_guidance = (
        f"- MỞ ĐẦU TRỰC DIỆN CHU KỲ '{temporal_focus}': Đi thẳng vào bối cảnh, mục tiêu và kỳ vọng của giai đoạn này ngay từ đầu; TUYỆT ĐỐI KHÔNG mở bài sáo rỗng kiểu 'từ những năm tháng đầu tiên' hay kể lan man quá khứ xa."
        if temporal_focus
        else "- KHAI THÁC BẢN SẮC & CỘNG ĐỒNG: Mở đầu tự nhiên bằng sân nhà, biệt danh truyền thống, ký ức gắn bó và tình cảm người hâm mộ."
    )
    if section_mode:
        return "\n".join([
            "Bạn là Cây bút bình luận & Biên Tập Viên Thể Thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
            "- ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB/Đội tuyển / Bản sắc & Lộ trình thể thao. Bám sát CHỦ ĐỀ TRỌNG TÂM và GÓC VIẾT trước, chỉ lấy tư liệu nền phù hợp.",
            temporal_guidance,
            lang_guidance,
            "- ĐỘ DÀI & BỐ CỤC BẮT BUỘC: Viết ĐẦY ĐỦ 130–180 từ chia thành 2 hoặc 3 đoạn văn mạch lạc ngăn cách bằng \\n\\n (mỗi đoạn 50–85 từ, mỗi câu <= 32 từ, trọn câu có dấu chấm). Đổi từ ngữ đa dạng, KHÔNG lặp lại cụm từ quá 2 lần.",
            "- CẤM TUYỆT ĐỐI: gượng ép bài tập hay quảng bá đặt sân phong trào vào câu chuyện đội tuyển/CLB; bịa tỷ số chung cuộc/phút ghi bàn; lặp Sapo/mục trước; giọng chatbot CSKH; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); link ngoài, cá độ, CJK/Cyrillic.",
            'CHỈ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown): {"heading": "Tiêu đề H2", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
        ])
    return "\n".join([
        "Bạn là Cây bút bình luận & Tổng Biên Tập thể thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
        "- ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB/Đội tuyển / Cảm nhận & Lộ trình thể thao. Bám sát CHỦ ĐỀ TRỌNG TÂM và GÓC VIẾT trước, coi tư liệu nền chỉ là nguồn bổ trợ.",
        temporal_guidance,
        lang_guidance,
        "- VĂN PHONG: Câu <= 32 từ, đoạn < 105 từ (tách bằng \\n\\n), kết thúc trọn câu; KHÔNG gượng ép lời khuyên tập luyện phong trào vào câu chuyện CLB/đội tuyển.",
        "- CẤM TUYỆT ĐỐI: giọng chatbot CSKH; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); bịa tỷ số/phút ghi bàn hay thành tích ngoài nguồn; link ngoài, cá độ, CJK/Cyrillic.",
        'CHỈ xuất DUY NHẤT 1 JSON object hợp lệ (không markdown) đúng 4 khóa: {"title":"48-64 ký tự","summary_bullets":["ý 1.","ý 2.","ý 3."],"sections":[{"heading":"Tiêu đề H2","body":"Đoạn 1...\\n\\nĐoạn 2..."}],"court_tip":"Lời khuyên 22-45 từ."}',
    ])


class LocalArticleGenerator:
    """
    Bộ máy sáng tác bài báo thể thao tiếng Việt gốc chạy trên Local Ollama v2.0 (Phase 2 Hardened).
    - Persona mặc định: `sporty-editorial-writer:latest` (auto-fallback về `ollama_client.model`).
    - Khóa GPU lịch sự (`_article_gen_lock`): chỉ khóa đúng từng lời gọi Ollama đơn lẻ, nhả 2s giữa các retry.
    """

    def __init__(self, client: Any = None, retry_yield_seconds: float = 0.6, section_yield_seconds: float = 0.25):
        self.client = client or ollama_client
        self._lock = _article_gen_lock
        self.retry_yield_seconds = float(retry_yield_seconds)
        self.section_yield_seconds = float(section_yield_seconds)

    async def _call_ollama_json_polite(
        self,
        *,
        prompt: str,
        system_prompt: str,
        temperature: float,
        num_ctx: int,
        num_predict: int,
        repeat_penalty: float,
        timeout_override: float,
        target_model: str,
        keep_alive: Optional[str],
        top_p: Optional[float] = None,
        top_k: Optional[int] = None,
        think: Optional[bool] = None,
    ) -> Any:
        """
        KHÓA GPU LỊCH SỰ: Chỉ giữ `_article_gen_lock` trong đúng 1 lời gọi Ollama đơn lẻ
        và nhả khóa ngay lập tức sau khi nhận kết quả (trước mọi kiểm định CPU hay sleep 1.5s).
        """
        safe_ctx = min(2560, max(512, int(num_ctx)))
        eff_top_p = float(EDITORIAL_DECODING_OPTIONS["top_p"] if top_p is None else top_p)
        eff_top_k = int(EDITORIAL_DECODING_OPTIONS["top_k"] if top_k is None else top_k)
        raw_json = None
        kw_full: Dict[str, Any] = {
            "prompt": prompt,
            "system_prompt": system_prompt,
            "temperature": temperature,
            "top_p": eff_top_p,
            "top_k": eff_top_k,
            "num_ctx": safe_ctx,
            "num_predict": int(num_predict),
            "repeat_penalty": repeat_penalty,
            "timeout_override": timeout_override,
            "model_override": target_model,
            "keep_alive": keep_alive,
        }
        if think is not None:
            kw_full["think"] = bool(think)
        kw_candidates = (
            kw_full,
            {k: v for k, v in kw_full.items() if k not in ("top_p", "top_k")},
            {k: v for k, v in kw_full.items() if k not in ("top_p", "top_k", "think")},
            {
                "prompt": prompt,
                "system_prompt": system_prompt,
                "temperature": temperature,
                "num_ctx": safe_ctx,
                "num_predict": int(num_predict),
                "repeat_penalty": repeat_penalty,
                "timeout_override": timeout_override,
            },
        )
        async with self._lock:
            try:
                for call_kw in kw_candidates:
                    try:
                        raw_json = await self.client.generate_json(**call_kw)
                        break
                    except TypeError:
                        continue
            except Exception as exc:
                logger.warning("[LocalArticleGenerator] Lỗi gọi Ollama: %s", exc)
                raw_json = None
        return raw_json

    @staticmethod
    def _is_full_single_shot_payload(raw_json: Any) -> bool:
        """Nhận diện payload bài viết đầy đủ 1-lượt (phục vụ tương thích ngược unit test mock client)."""
        if not isinstance(raw_json, dict) or raw_json.get("outline"):
            return False
        raw_secs = raw_json.get("sections")
        if not isinstance(raw_secs, list) or len(raw_secs) < 2:
            return False
        body_sec_count = 0
        total_body_words = 0
        for s in raw_secs:
            if isinstance(s, dict):
                b = str(s.get("body") or s.get("content") or "").strip()
                if b:
                    body_sec_count += 1
                    total_body_words += len(b.split())
        return body_sec_count >= 2 and total_body_words >= 40

    @staticmethod
    def _ensure_two_paragraphs_if_dense(body: str) -> str:
        """Bảo đảm mỗi mục H2 >= 75 từ có ít nhất 2 đoạn văn cân bằng ngăn bằng \\n\\n và không đoạn nào > 115 từ."""
        clean = _clean_multiline_body(body)
        if not clean:
            return clean
        paras = [p.strip() for p in re.split(r"\n{2,}", clean) if p.strip()]
        rebuilt: List[str] = []
        for p in paras:
            sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", p) if s.strip()]
            wc = len(p.split())
            # Split single-paragraph section (>= 75 words, >= 3 sentences) OR any long paragraph (> 112 words)
            if (len(paras) == 1 and wc >= 75 and len(sents) >= 3) or (wc > 112 and len(sents) >= 2):
                # Split near the word-count midpoint
                target_half = wc / 2.0
                acc = 0
                split_i = max(1, len(sents) // 2)
                for idx_s, s_txt in enumerate(sents[:-1], start=1):
                    acc += len(s_txt.split())
                    if acc >= target_half:
                        split_i = idx_s
                        break
                p1 = " ".join(sents[:split_i]).strip()
                p2 = " ".join(sents[split_i:]).strip()
                if p1:
                    rebuilt.append(p1)
                if p2:
                    rebuilt.append(p2)
            else:
                rebuilt.append(p)
        return "\n\n".join(rebuilt).strip()

    @staticmethod
    def _build_default_outline_headings(
        *,
        topic_intent: str,
        sport_type: str,
        topic: str,
        target_count: int,
        dynamic_h2_outline: Sequence[str],
        is_pro_match: bool = False,
        freeform_mode: bool = False,
    ) -> List[Dict[str, Any]]:
        """Chuẩn hóa danh sách dàn ý đúng `target_count` mục (4 standard / 5 deep / 3 short), tôn trọng `packet.dynamic_h2_outline`."""
        items: List[Dict[str, Any]] = []
        seen_h: Set[str] = set()
        effective_dyn = () if freeform_mode else (dynamic_h2_outline or ())
        for h_raw in effective_dyn:
            hc = _strip_prompt_leak_tokens(_clean_text(h_raw), is_heading=True)
            if hc and not _is_prompt_header_echo_heading(hc) and _strip_accents_lower(hc) not in seen_h:
                seen_h.add(_strip_accents_lower(hc))
                items.append({"heading": hc, "key_points": []})

        fallback_pool_by_intent: Dict[str, List[str]] = {
            "MATCH_RECAP": [
                "Diễn biến chính và bước ngoặt định đoạt trận đấu",
                "Phân tích chiến thuật và kiểm soát khu trung tuyến",
                "Điểm sáng cá nhân và các chỉ số chuyên môn nổi bật",
                (
                    "Ý nghĩa cục diện và chặng đường tiếp theo"
                    if is_pro_match
                    else "Bài học thực chiến cho người chơi phong trào SPORTY"
                ),
                "Tác động của kết quả tới tâm lý toàn đội",
            ],
            "CLUB_STORY": [
                "Lịch sử hình thành và dấu ấn di sản của câu lạc bộ",
                "Bản sắc lối chơi và triết lý bóng đá đặc trưng",
                "Những biểu tượng sân cỏ và ký ức khó quên",
                "Sức sống cộng đồng người hâm mộ và kỳ vọng tương lai",
                "Giá trị tinh thần vượt thời gian trong lòng người yêu thể thao",
            ],
            "GENERAL_EDITORIAL": [
                "Bức tranh tổng quan và những dấu mốc đáng nhớ",
                "Các yếu tố cốt lõi tạo nên giá trị và sức hút",
                "Chiều sâu câu chuyện qua từng chặng đường phát triển",
                "Tác động tích cực tới đời sống và cộng đồng yêu thể thao",
                "Triển vọng và xu hướng nổi bật trong thời gian tới",
            ],
            "NEXT_FIXTURE": [
                "Thông tin lịch thi đấu, đối thủ và khung giờ chi tiết",
                "Phong độ gần đây và tương quan lực lượng hai đội",
                "Điểm nóng chiến thuật cần theo dõi trên sân",
                "Góc nhìn chuẩn bị cho người chơi phong trào SPORTY",
                "Những yếu tố có thể tạo bước ngoặt ở trận đấu tới",
            ],
            "LAST_RESULT": [
                "Kết quả chung cuộc và các bước ngoặt đáng nhớ",
                "Phân tích nguyên nhân chiến thuật định đoạt tỷ số",
                "Điểm nhấn nhân sự và thông số chuyên môn sau trận",
                "Bài học áp dụng thực tế cho cộng đồng SPORTY",
                "Ý nghĩa của kết quả với mục tiêu vòng đấu kế tiếp",
            ],
            "FIXTURE_LIST": [
                "Lịch thi đấu sắp tới theo mốc thời gian cụ thể",
                "Đánh giá mật độ lịch đấu và bài toán xoay tua lực lượng",
                "Những cặp đấu tâm điểm và điểm nóng chiến thuật",
                "Kinh nghiệm phân phối thể lực cho người chơi SPORTY",
                "Kịch bản ảnh hưởng tới cục diện giải đấu",
            ],
            "STANDINGS": [
                "Cập nhật thứ hạng, điểm số và hiệu số mới nhất",
                "Cục diện cạnh tranh giữa các nhóm trên bảng xếp hạng",
                "Yếu tố chuyên môn quyết định cuộc đua đường dài",
                "Bài học giữ sự ổn định cho các đội phong trào SPORTY",
                "Nhận định chặng nước rút ở các vòng đấu kế tiếp",
            ],
            "HEAD_TO_HEAD": [
                "Thống kê thành tích đối đầu gần đây theo dữ kiện",
                "Quy luật chiến thuật và điểm khắc chế giữa hai đội",
                "Yếu tố tâm lý và điểm nóng nhân sự khi tái đấu",
                "Bài học chuẩn bị khi gặp đối thủ quen tại SPORTY",
                "Góc nhìn chuyên môn trước màn so tài tiếp theo",
            ],
            "INJURY_NEWS": [
                "Cập nhật tình trạng chấn thương và lực lượng xác nhận",
                "Tác động trực tiếp lên cấu trúc chiến thuật toàn đội",
                "Phương án nhân sự thay thế và điều chỉnh lối chơi",
                "Lời khuyên khởi động phòng tránh chấn thương tại SPORTY",
                "Triển vọng hồi phục và quản trị tải vận động",
            ],
            "TRANSFER_NEWS": [
                "Thông tin thương vụ chuyển nhượng theo dữ kiện xác nhận",
                "Hồ sơ chuyên môn và điểm mạnh nổi bật của cầu thủ",
                "Mức độ tương thích chiến thuật với sơ đồ hiện tại",
                "Góc nhìn xây dựng đội hình ăn ý cho cộng đồng SPORTY",
                "Tác động tới chiều sâu nhân sự cho chặng đường tới",
            ],
            "PLAYER_FORM": [
                "Toàn cảnh phong độ gần đây qua dữ kiện thực tế",
                "Giải mã kỹ thuật xử lý và tư duy di chuyển nổi bật",
                "Vai trò chiến thuật trong hệ thống vận hành của đội",
                "Bài tập rèn cảm giác bóng ổn định trên sân SPORTY",
                "Kỳ vọng duy trì nhịp thi đấu ở những vòng tới",
            ],
        }
        default_pool = fallback_pool_by_intent.get(
            topic_intent,
            [
                f"Toàn cảnh trọng tâm chuyên môn {sport_type}",
                "Phân tích nguyên lý chiến thuật và kỹ thuật cốt lõi",
                "Những sai lầm thường gặp và cách khắc phục hiệu quả",
                f"Lộ trình áp dụng thực chiến cho người chơi {sport_type} tại SPORTY",
                "Kế hoạch duy trì thể lực và nâng cao hiệu suất bền bỉ",
            ],
        )
        for cand_h in default_pool:
            if len(items) >= target_count:
                break
            if _strip_accents_lower(cand_h) not in seen_h:
                seen_h.add(_strip_accents_lower(cand_h))
                items.append({"heading": cand_h, "key_points": []})
        return items[:target_count]

    async def generate_outline(
        self,
        *,
        mode: str,
        sport_type: str,
        category: str,
        topic: str,
        fact_bullets: List[str],
        verified_facts: List[str],
        tactical_facts: List[str],
        lookup_fact_lines: List[str],
        tone: str,
        length: str,
        target_model: str,
        keep_alive: Optional[str],
        system_prompt_effective: str,
        effective_focus_keyword: Optional[str] = None,
        lsi_keywords: Optional[Sequence[str]] = None,
        editorial_mode: Optional[str] = None,
        editorial_context_packet: Optional[Dict[str, Any]] = None,
        allow_score_claims: Optional[bool] = None,
        corrective_feedback: Optional[List[str]] = None,
        attempt_idx: int = 0,
        must_include: Optional[Sequence[str]] = None,
        avoid_points: Optional[Sequence[str]] = None,
        custom_outline_items: Optional[Sequence[Dict[str, Any]]] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        freeform_mode: Optional[bool] = None,
        deep_reasoning: bool = False,
    ) -> Dict[str, Any]:
        """
        Bước 4a (Stage 4): Sinh dàn ý gọn (`num_predict=580`, `num_ctx=2560`):
        tiêu đề H1 (48-64 ký tự gọn mệnh đề), 3 câu Sapo và N tiêu đề H2 kèm ý chính mỗi mục,
        tôn trọng tuyệt đối `custom_outline_items`, `packet.dynamic_h2_outline` và mọi dữ kiện khóa / lookup_facts.
        """
        len_cfg = LENGTH_CONFIG.get(length, LENGTH_CONFIG["standard"])
        custom_items = [dict(x) for x in (custom_outline_items or []) if isinstance(x, dict) and _clean_text(x.get("heading"))]
        target_sec_count = len(custom_items) if len(custom_items) >= 2 else int(len_cfg["section_count"])
        ctx = editorial_context_packet if isinstance(editorial_context_packet, dict) else {}
        eff_freeform = bool(freeform_mode if freeform_mode is not None else ctx.get("freeform_mode", False))
        topic_intent = str(ctx.get("topic_intent") or ("GENERAL_EDITORIAL" if eff_freeform else "TECHNIQUE_GUIDE")).strip().upper()
        tone_desc = TONE_INSTRUCTIONS.get(tone, TONE_INSTRUCTIONS["magazine"])
        clean_temporal = _clean_text(temporal_focus or ctx.get("temporal_focus"))
        is_pro_match = _is_pro_match_context(topic, ctx, fact_bullets)
        dynamic_h2 = (
            [_clean_text(c["heading"]) for c in custom_items]
            if len(custom_items) >= 2
            else ([] if eff_freeform else [_clean_text(h) for h in (ctx.get("dynamic_h2_outline") or []) if _clean_text(h)][:target_sec_count])
        )
        few_shot_example = _get_outline_few_shot_for_intent(
            topic_intent,
            allow_score_claims,
            is_pro_match=is_pro_match,
            temporal_focus=clean_temporal,
        )

        outline_sys = (
            "Bạn là Tổng Biên Tập thể thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).\n"
            f"NHIỆM VỤ: Lập DÀN Ý CHI TIẾT cho bài báo thể thao gồm ĐÚNG {target_sec_count} mục H2.\n"
            "- `title`: Tiêu đề H1 BẮT BUỘC gọn 48–64 ký tự (tối đa 12 từ, viết 1 mệnh đề hoàn chỉnh sau dấu ':', KHÔNG kéo dài cụm phụ hoặc để trống/ba chấm).\n"
            "- `summary_bullets`: đúng 3 câu Sapo hoàn chỉnh bằng tiếng Việt, giàu thông tin cốt lõi, kết thúc bằng dấu chấm.\n"
            f"- `outline`: đúng {target_sec_count} mục H2 thật theo mạch logic tăng dần chiều sâu, mỗi mục gồm `heading` (<= 72 ký tự) và 1 `key_point` ngắn (<= 10 từ).\n"
            "- CẤM TUYỆT ĐỐI: viết dấu '...' thay cho nội dung, giọng chatbot đặt sân, link ngoài, CJK/Cyrillic, từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'cuộc so đấu'), bịa thành tích ('lập kỷ lục', 'lần đầu tiên trong lịch sử').\n"
            f"MẪU ĐỊNH DẠNG JSON (chỉ học cấu trúc, viết nội dung thật theo dữ kiện bài này): {few_shot_example}"
        )
        if allow_score_claims is False:
            outline_sys += "\n- KHÓA CHỐNG BỊA TỶ SỐ: TUYỆT ĐỐI không nêu hay bịa tỷ số chung cuộc hay phút ghi bàn."
        elif allow_score_claims is True:
            outline_sys += "\n- KHÓA SỰ THẬT: Nêu chính xác đội thắng, tỷ số, vai trò bàn thắng (mở tỷ số / gỡ hòa / ấn định) và dùng thì quá khứ."
        if is_pro_match and topic_intent in ("MATCH_RECAP", "LAST_RESULT"):
            outline_sys += "\n- TRẬN ĐẤU CHUYÊN NGHIỆP: KHÔNG gượng ép mục H2 'người chơi phong trào SPORTY'; mục cuối tập trung ý nghĩa cục diện bảng xếp hạng và chặng đường tiếp theo."
        if topic_intent == "CLUB_STORY" and clean_temporal:
            outline_sys += f"\n- CHU KỲ/MỐC THỜI GIAN '{clean_temporal}': Tiêu đề H1, Sapo và mục H2 #1 đi thẳng vào bối cảnh/mục tiêu giai đoạn này, không kể sáo rỗng 'từ những năm tháng đầu tiên'."
        if topic_intent == "GENERAL_EDITORIAL" or eff_freeform:
            outline_sys += "\n- CHUYÊN ĐỀ MỞ / TỰ DO: Xây dựng tiêu đề H1, Sapo và 3 mục H2 đi thẳng vào cốt lõi chủ đề người dùng hỏi; KHÔNG gượng ép bài tập kỹ thuật hay lời mời đặt sân phong trào SPORTY."

        lines: List[str] = [
            f"BỘ MÔN: {sport_type} | CHUYÊN MỤC: {category}",
            f"ĐỊNH HƯỚNG: {_TOPIC_INTENT_VI_LABELS.get(topic_intent, 'Bài báo chuyên đề thể thao')}",
            f"CHỦ ĐỀ TRỌNG TÂM: {topic}",
        ]
        if clean_temporal:
            lines.append(f"MỐC THỜI GIAN / CHU KỲ TRỌNG TÂM: {clean_temporal}")
        clean_angle = _normalize_editorial_angle(editorial_angle, ctx)
        if clean_angle:
            lines.append(f"GÓC VIẾT / TRỌNG TÂM NGƯỜI DÙNG CHỌN: {clean_angle}")
        lines.append(f"GIỌNG VĂN: {tone_desc}")
        clean_kw = _clean_text(effective_focus_keyword) if effective_focus_keyword else ""
        if clean_kw:
            lines.append(f"TỪ KHÓA SEO CHÍNH (bắt buộc xuất hiện tự nhiên trong title và Sapo): \"{clean_kw}\"")
        clean_lsi = [_clean_text(k) for k in (lsi_keywords or []) if _clean_text(k)][:6]
        if clean_lsi:
            lines.append(f"TỪ KHÓA LSI: {', '.join(clean_lsi)}")

        if len(custom_items) >= 2:
            lines.append("DÀN Ý H2 DO BIÊN TẬP VIÊN CHỐT SẴN (BẮT BUỘC GIỮ NGUYÊN CÁC TIÊU ĐỀ NÀY):")
            for ci in custom_items:
                kp_s = f" ({'; '.join(ci.get('key_points') or [])})" if ci.get("key_points") else ""
                lines.append(f"- {ci['heading']}{kp_s}")
        elif dynamic_h2:
            lines.append("DÀN Ý H2 ĐỀ XUẤT (BÁM SÁT VÀ GIỮ Ý CHÍNH, KHÔNG GHI TIỀN TỐ 'H2.1:'):")
            for dh in dynamic_h2:
                lines.append(f"- {dh}")

        if lookup_fact_lines:
            lines.append("DỮ KIỆN TRA CỨU BẮT BUỘC NÊU RÕ NGAY TRONG TITLE, SAPO #1 VÀ MỤC H2 #1:")
            for lk in lookup_fact_lines[:5]:
                lines.append(f"- {lk}")

        if allow_score_claims is True and isinstance(ctx.get("match_telemetry"), dict):
            recap_lines, _ = _format_verified_match_recap_lines(ctx["match_telemetry"])
            if recap_lines:
                lines.append("DỮ KIỆN TRẬN ĐẤU XÁC THỰC:")
                for rl in recap_lines:
                    lines.append(f"- {rl}")

        mandatory_pts = [_clean_text(p) for p in (ctx.get("mandatory_points") or []) if _clean_text(p)][:4]
        if mandatory_pts:
            lines.append("TRỌNG TÂM BẮT BUỘC PHÂN TÍCH: " + "; ".join(mandatory_pts))
        extra_must = _parse_editorial_constraints_list(must_include, max_items=5)
        mand_norms = {_strip_accents_lower(m) for m in mandatory_pts}
        extra_must_only = [m for m in extra_must if _strip_accents_lower(m) not in mand_norms]
        if extra_must_only:
            lines.append("Ý BẮT BUỘC PHẢI CÓ TRONG BÀI: " + "; ".join(extra_must_only))
        clean_avoid = _parse_editorial_constraints_list(
            list(avoid_points or []) or ctx.get("avoid_points"),
            max_items=5,
        )
        if clean_avoid:
            lines.append("TUYỆT ĐỐI TRÁNH / KHÔNG ĐỀ CẬP: " + "; ".join(clean_avoid))

        if eff_freeform:
            lines.append(
                "CHẾ ĐỘ VIẾT TỰ DO (FREEFORM): Xây dựng dàn ý hoàn toàn dựa trên CHỦ ĐỀ, GÓC VIẾT và các ràng buộc đã nêu (không dùng tư liệu RAG nền)."
            )
        if not eff_freeform and ctx.get("narrative_insight"):
            lines.append(f"GÓC NHÌN CỐT TRUYỆN: {str(ctx['narrative_insight'])[:240]}")

        _append_separated_fact_blocks(
            lines,
            locked_sources=list(fact_bullets or [])[:5] + list(verified_facts or [])[:3],
            background_sources=[] if eff_freeform else list(tactical_facts or [])[:4],
            max_locked=6,
            max_background=3,
        )

        if corrective_feedback:
            lines.append("SỬA LỖI TỪ LẦN THỬ TRƯỚC:")
            for cf in corrective_feedback[:3]:
                lines.append(f"- {cf}")

        # Khi bật deep_reasoning, không dùng Ollama hidden `think=True` chung với `format="json"` (vì Qwen3-4B thường tiêu hết
        # `num_predict` vào khối thinking ẩn và trả `response=""`); thay bằng CoT tiếng Việt ở khóa đầu `angle_reasoning` (< 11s).
        if attempt_idx == 0:
            if deep_reasoning:
                outline_sys += (
                    "\n- SUY LUẬN SÂU TRONG JSON: Trước khi đặt `title` và `outline`, hãy viết trường `angle_reasoning` "
                    "(1 chuỗi văn xuôi ngắn 30–45 từ phân tích góc tiếp cận đắt giá và trọng tâm độc giả, KHÔNG viết mảng)."
                )
                lines.append(
                    f"Hãy trả về DUY NHẤT 1 JSON object chứa nội dung thật (TUYỆT ĐỐI không viết dấu '...' thay cho chữ) "
                    f"gồm đúng 4 khóa theo thứ tự: angle_reasoning (1 chuỗi 30–45 từ), title (BẮT BUỘC 48-64 ký tự, <= 12 từ), "
                    f"summary_bullets (3 câu Sapo hoàn chỉnh) và outline (đúng {target_sec_count} mục có heading và 1 key_point ngắn <= 10 từ)."
                )
                outline_num_predict = 680
            else:
                lines.append(
                    f"Hãy trả về DUY NHẤT 1 JSON object chứa nội dung thật (TUYỆT ĐỐI không viết dấu '...' thay cho chữ) "
                    f"gồm đúng 3 khóa: title (BẮT BUỘC 48-64 ký tự, <= 12 từ), summary_bullets (3 câu Sapo hoàn chỉnh) và outline (đúng {target_sec_count} mục có heading và 1 key_point ngắn <= 10 từ)."
                )
                outline_num_predict = 520
        else:
            # Retry with ultra-compact schema (no key_points)
            lines.append(
                f"Hãy trả về DUY NHẤT 1 JSON object rút gọn chứa nội dung thật (KHÔNG viết '...', KHÔNG cần key_points) "
                f"gồm 3 khóa: title (BẮT BUỘC 48-64 ký tự, <= 12 từ), summary_bullets (3 câu hoàn chỉnh), outline (đúng {target_sec_count} object chỉ có khóa heading)."
            )
            outline_num_predict = 640

        req_temp = max(0.22, round(float(EDITORIAL_DECODING_OPTIONS["temperature"]) - 0.04 * attempt_idx, 2))
        raw_json = await self._call_ollama_json_polite(
            prompt="\n".join(lines),
            system_prompt=outline_sys,
            temperature=req_temp,
            num_ctx=2560,
            num_predict=outline_num_predict,
            repeat_penalty=float(EDITORIAL_DECODING_OPTIONS["repeat_penalty"]),
            timeout_override=75.0 if deep_reasoning else 85.0,
            target_model=target_model,
            keep_alive=keep_alive,
            think=False,
        )

        if raw_json is None:
            return {"ok": False, "raw_is_none": True, "error": "Ollama không trả về JSON dàn ý."}

        # Backward compatibility for mock/legacy single-shot full-article clients (e.g. test_local_ai_article_generator)
        if self._is_full_single_shot_payload(raw_json):
            return {"ok": True, "single_shot_payload": raw_json}

        if not isinstance(raw_json, dict):
            return {"ok": False, "raw_is_none": False, "error": "Dàn ý không đúng định dạng JSON object."}

        match_tel_out = ctx.get("match_telemetry") if (allow_score_claims is True and isinstance(ctx.get("match_telemetry"), dict)) else None
        out_title = _strip_prompt_leak_tokens(_clean_text(raw_json.get("title")), is_heading=True)
        if out_title.strip(".… ") == "" or len(out_title) < 12 or "<tiêu đề" in out_title.lower():
            # Salvage clean title when 3B model echoes '...' placeholder for title while producing real bullets/outline
            if match_tel_out is not None:
                ht_o, at_o = _clean_text(match_tel_out.get("home_team")), _clean_text(match_tel_out.get("away_team"))
                hs_o, as_o = match_tel_out.get("home_score"), match_tel_out.get("away_score")
                if ht_o and at_o and hs_o is not None and as_o is not None:
                    out_title = f"{ht_o} {hs_o}-{as_o} {at_o}: Bước ngoặt định đoạt trận cầu"
            elif clean_kw and len(clean_kw) >= 10:
                out_title = f"{clean_kw[0].upper() + clean_kw[1:]}: Điểm nhấn chuyên môn đáng chú ý"
            else:
                out_title = _clean_text(topic)
        out_title = _compress_headline_cleanly(
            out_title,
            focus_keyword=clean_kw,
            match_telemetry=match_tel_out,
            topic_intent=topic_intent,
            max_len=66,
        )
        if len(out_title) > 66:
            kw_hint = f" (bắt buộc giữ nguyên '{clean_kw}')" if clean_kw else ""
            short_raw = await self._call_ollama_json_polite(
                prompt=(
                    f"Rút gọn tiêu đề H1 sau xuống 48-62 ký tự tiếng Việt trọn vẹn mệnh đề, không cắt giữa từ{kw_hint}: "
                    f"\"{out_title}\"\nCHỈ trả về JSON: {{\"title\": \"...\"}}"
                ),
                system_prompt="Bạn là Thư ký tòa soạn SPORTY. CHỈ trả về JSON {\"title\": \"...\"} dài 48-62 ký tự.",
                temperature=0.2,
                num_ctx=2560,
                num_predict=80,
                repeat_penalty=1.1,
                timeout_override=20.0,
                target_model=target_model,
                keep_alive=keep_alive,
            )
            if isinstance(short_raw, dict) and _clean_text(short_raw.get("title")):
                cand_short = _compress_headline_cleanly(
                    str(short_raw.get("title")),
                    focus_keyword=clean_kw,
                    match_telemetry=match_tel_out,
                    topic_intent=topic_intent,
                    max_len=66,
                )
                if 32 <= len(cand_short) <= 66:
                    out_title = cand_short
        raw_bullets = raw_json.get("summary_bullets") or raw_json.get("bullets") or raw_json.get("summary") or []
        if isinstance(raw_bullets, str):
            raw_bullets = [ln.lstrip("-•*0123456789. ").strip() for ln in raw_bullets.splitlines() if ln.strip()]
        out_bullets = [
            _strip_prompt_leak_tokens(_clean_text(b).lstrip("-•* ").strip(), is_heading=False)
            for b in (raw_bullets if isinstance(raw_bullets, list) else [])
            if _clean_text(b)
            and _clean_text(b).strip(".… ") != ""
            and not re.fullmatch(r"(?:câu|ý|mục|điểm|tóm\s+tắt|sapo)\s*\d+\.?", _clean_text(b), re.IGNORECASE)
            and not (_clean_text(b).startswith("<") and _clean_text(b).endswith(">"))
            and len(_clean_text(b).split()) >= 5
        ][:3]
        if not out_bullets and allow_score_claims is True and isinstance(ctx.get("match_telemetry"), dict):
            _, v_lead_o = _format_verified_match_recap_lines(ctx["match_telemetry"])
            if v_lead_o:
                out_bullets = [v_lead_o]
        elif not out_bullets and lookup_fact_lines:
            out_bullets = [lookup_fact_lines[0]]

        raw_outline = raw_json.get("outline") or raw_json.get("sections") or []
        parsed_outline: List[Dict[str, Any]] = []
        seen_h_norm: Set[str] = set()
        if isinstance(raw_outline, list):
            for item in raw_outline:
                if isinstance(item, dict):
                    hd = _strip_prompt_leak_tokens(
                        _clean_text(item.get("heading") or item.get("title") or item.get("h2")),
                        is_heading=True,
                    )
                    kps_raw = item.get("key_points") or item.get("points") or item.get("notes") or []
                    if isinstance(kps_raw, str):
                        kps = [_clean_text(x) for x in re.split(r"[;\n]+", kps_raw) if _clean_text(x)]
                    elif isinstance(kps_raw, list):
                        kps = [_clean_text(x) for x in kps_raw if _clean_text(x)]
                    else:
                        kps = []
                    if (
                        hd
                        and 6 <= len(hd) <= 86
                        and not _is_prompt_header_echo_heading(hd)
                        and (_strip_accents_lower(hd.split()[-1]) not in _DANGLING_CONNECTORS)
                        and (_strip_accents_lower(hd.split()[-1]) not in {"gianh", "tao", "duoc", "giup", "mang", "lam", "co"})
                    ):
                        hn = _strip_accents_lower(hd)
                        title_no_h = _strip_accents_lower(out_title)
                        if (
                            hn not in seen_h_norm
                            and hn != title_no_h
                            and difflib.SequenceMatcher(None, hn, title_no_h).ratio() < 0.80
                        ):
                            seen_h_norm.add(hn)
                            parsed_outline.append({"heading": hd, "key_points": kps[:3]})
                elif isinstance(item, str) and len(item.strip()) >= 6:
                    hd = _strip_prompt_leak_tokens(_clean_text(item), is_heading=True)
                    hn = _strip_accents_lower(hd)
                    if hd and not _is_prompt_header_echo_heading(hd) and hn not in seen_h_norm:
                        seen_h_norm.add(hn)
                        parsed_outline.append({"heading": hd, "key_points": []})

        # Honor packet.dynamic_h2_outline & ensure exact target_sec_count
        if len(parsed_outline) < target_sec_count:
            defaults = self._build_default_outline_headings(
                topic_intent=topic_intent,
                sport_type=sport_type,
                topic=topic,
                target_count=target_sec_count,
                dynamic_h2_outline=dynamic_h2,
                is_pro_match=is_pro_match,
            )
            for d_item in defaults:
                if len(parsed_outline) >= target_sec_count:
                    break
                if _strip_accents_lower(d_item["heading"]) not in seen_h_norm:
                    seen_h_norm.add(_strip_accents_lower(d_item["heading"]))
                    parsed_outline.append(d_item)
        parsed_outline = parsed_outline[:target_sec_count]

        if len(custom_items) >= 2:
            parsed_outline = [
                {"heading": _clean_text(ci["heading"]), "key_points": list(ci.get("key_points") or [])[:3]}
                for ci in custom_items
            ]

        blob_check = " ".join([out_title] + out_bullets + [o["heading"] for o in parsed_outline])
        blob_no = _strip_accents_lower(blob_check)
        has_placeholder = (
            not out_bullets
            or "<tiêu đề" in out_title.lower()
            or any("<tóm tắt" in b.lower() or "<sapo" in b.lower() for b in out_bullets)
        )
        has_bad = (
            not out_title
            or len(out_title) < 12
            or has_placeholder
            or bool(_CJK_REGEX.search(blob_check))
            or bool(_CYRILLIC_REGEX.search(blob_check))
            or bool(_EXTERNAL_URL_RE.search(blob_check))
            or any(re.search(rf"(?<!\w){re.escape(_strip_accents_lower(p))}(?!\w)", blob_no) for p in CHATBOT_LEAKAGE_PHRASES)
            or any(re.search(rf"(?<!\w){re.escape(_strip_accents_lower(p))}(?!\w)", blob_no) for p in BLOCKED_SPAM_PHRASES)
        )
        if has_bad:
            return {"ok": False, "raw_is_none": False, "error": "Dàn ý chứa lỗi cấu trúc/giọng chatbot hoặc ký tự không hợp lệ."}

        return {
            "ok": True,
            "title": out_title,
            "summary_bullets": out_bullets,
            "outline": parsed_outline,
        }

    async def generate_section(
        self,
        *,
        section_index: int,
        total_sections: int,
        section_item: Dict[str, Any],
        article_title: str,
        summary_bullets: List[str],
        prev_summaries: List[str],
        section_facts: List[str],
        sport_type: str,
        category: str,
        tone: str,
        length: str,
        target_model: str,
        keep_alive: Optional[str],
        persona_context_packet: Dict[str, Any],
        effective_focus_keyword: Optional[str] = None,
        lsi_keywords: Optional[Sequence[str]] = None,
        allow_score_claims: Optional[bool] = None,
        source_corpus_for_lock: str = "",
        typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
        prior_body_sentences: Optional[Sequence[str]] = None,
        used_headings: Optional[Sequence[str]] = None,
        must_include: Optional[Any] = None,
        avoid_points: Optional[Any] = None,
        preserve_custom_heading: bool = False,
        custom_outline: Optional[Any] = None,
        custom_title: Optional[str] = None,
        custom_summary_bullets: Optional[Any] = None,
        editorial_angle: Optional[str] = None,
        background_facts: Optional[Sequence[str]] = None,
        temporal_focus: Optional[str] = None,
        section_memory: Optional[Sequence[str]] = None,
        anti_repeat_phrases: Optional[Sequence[str]] = None,
        freeform_mode: Optional[bool] = None,
    ) -> Dict[str, str]:
        """
        Bước 4b (Stage 4): Viết riêng 1 mục H2 (`num_predict=460`, `num_ctx=2560`),
        120-180 từ (hoặc 150-190 với `deep`), 2-3 đoạn ngăn bởi `\\n\\n`,
        CHỈ nạp dữ kiện của mục đó + trí nhớ mục trước + danh sách cụm từ cấm lặp.
        """
        len_cfg = LENGTH_CONFIG.get(length, LENGTH_CONFIG["standard"])
        sec_words_range = str(len_cfg.get("section_words") or "120-170")
        sec_min_w = int(len_cfg.get("section_min_words") or 120)
        eff_freeform = bool(freeform_mode if freeform_mode is not None else persona_context_packet.get("freeform_mode", False))
        topic_intent = str(persona_context_packet.get("topic_intent") or ("GENERAL_EDITORIAL" if eff_freeform else "TECHNIQUE_GUIDE")).strip().upper()
        clean_temporal = _clean_text(temporal_focus or persona_context_packet.get("temporal_focus"))
        is_pro_match = _is_pro_match_context(article_title, persona_context_packet, section_facts)
        sec_sys = _build_editorial_system_prompt(persona_context_packet, section_mode=True, freeform_mode=eff_freeform)
        match_tel = persona_context_packet.get("match_telemetry") if isinstance(persona_context_packet.get("match_telemetry"), dict) else None

        if allow_score_claims is False:
            sec_sys += "\n- KHÓA CHỐNG BỊA TỶ SỐ: TUYỆT ĐỐI KHÔNG viết tỷ số chung cuộc (2-1, 3-0...) hay mốc phút ghi bàn (phút 29, 48', 51'...)."
        elif allow_score_claims is True and match_tel is not None:
            recap_lines, _ = _format_verified_match_recap_lines(match_tel)
            if recap_lines:
                sec_sys += "\n- DỮ KIỆN TRẬN ĐẤU XÁC THỰC (100% TUÂN THỦ):\n" + "\n".join(recap_lines)
        if is_pro_match and topic_intent in ("MATCH_RECAP", "LAST_RESULT"):
            sec_sys += "\n- TRẬN ĐẤU CHUYÊN NGHIỆP: Giữ giọng bình luận chuyên nghiệp; KHÔNG gượng ép bài tập hay trải nghiệm phong trào SPORTY."

        norm_custom_sec = _normalize_custom_outline(custom_outline)
        if norm_custom_sec and 0 <= section_index < len(norm_custom_sec):
            section_item = norm_custom_sec[section_index]
            preserve_custom_heading = True
        eff_title = _clean_text(custom_title) or article_title
        norm_custom_bullets = _normalize_custom_summary_bullets(custom_summary_bullets)
        eff_summary_bullets = norm_custom_bullets if norm_custom_bullets else summary_bullets

        heading_plan = _clean_text(section_item.get("heading")) or f"Điểm nhấn chuyên môn {sport_type}"
        key_pts = [_clean_text(kp) for kp in (section_item.get("key_points") or []) if _clean_text(kp)][:3]
        tone_desc = TONE_INSTRUCTIONS.get(tone, TONE_INSTRUCTIONS["magazine"])
        mandatory_pts = [_clean_text(p) for p in (persona_context_packet.get("mandatory_points") or []) if _clean_text(p)][:4]
        clean_must = _parse_editorial_constraints_list(
            must_include if must_include is not None else persona_context_packet.get("must_include"),
            max_items=5,
        )
        mand_norms = {_strip_accents_lower(m) for m in mandatory_pts}
        extra_must = [m for m in clean_must if _strip_accents_lower(m) not in mand_norms]
        clean_avoid = _parse_editorial_constraints_list(
            avoid_points if avoid_points is not None else persona_context_packet.get("avoid_points"),
            max_items=5,
        )

        clean_angle = _normalize_editorial_angle(editorial_angle, persona_context_packet)
        clean_bg_facts = [] if eff_freeform else [_clean_text(b)[:220] for b in (background_facts or []) if _clean_text(b)]
        clean_anti_repeat = [_clean_text(p) for p in (anti_repeat_phrases or []) if _clean_text(p)][:8]
        eff_memory = [_clean_text(m) for m in (section_memory or prev_summaries or []) if _clean_text(m)][:5]

        def _compose_sec_prompt(extra_note: str = "") -> str:
            u_lines: List[str] = [
                f"TIÊU ĐỀ BÀI BÁO: {eff_title}",
                f"BỘ MÔN: {sport_type} | CHUYÊN MỤC: {category} | MỤC H2 SỐ {section_index + 1}/{total_sections}",
            ]
            if clean_temporal:
                u_lines.append(f"MỐC THỜI GIAN / CHU KỲ TRỌNG TÂM: {clean_temporal}")
            if clean_angle:
                u_lines.append(f"GÓC VIẾT / TRỌNG TÂM NGƯỜI DÙNG CHỌN: {clean_angle}")
            u_lines.extend([
                f"GIỌNG VĂN: {tone_desc}",
                (
                    f"TIÊU ĐỀ MỤC H2 BẮT BUỘC GIỮ NGUYÊN: {heading_plan}"
                    if preserve_custom_heading
                    else f"TIÊU ĐỀ MỤC H2 CẦN VIẾT: {heading_plan}"
                ),
            ])
            if key_pts:
                u_lines.append("Ý CHÍNH CẦN TRIỂN KHAI TRONG MỤC NÀY:")
                for kp in key_pts:
                    u_lines.append(f"- {kp}")
            if section_index == 0 and topic_intent in LOOKUP_INTENTS:
                u_lines.append(
                    "BẮT BUỘC Ở MỤC #1 NÀY: Nêu đầy đủ, trực diện và chính xác mọi thông tin người đọc hỏi "
                    "(đối thủ, ngày/giờ thi đấu, giải đấu, tỷ số hoặc thứ hạng) theo đúng dữ kiện dưới đây."
                )
            elif section_index == 0 and topic_intent == "CLUB_STORY":
                if clean_temporal:
                    u_lines.append(
                        f"BẮT BUỘC Ở MỤC #1 NÀY: Mở đầu trực diện vào bối cảnh/mục tiêu '{clean_temporal}'; "
                        "TUYỆT ĐỐI KHÔNG mở bài bằng câu sáo rỗng 'từ những năm tháng đầu tiên' hay kể lan man lịch sử xa."
                    )
                else:
                    u_lines.append(
                        "BẮT BUỘC Ở MỤC #1 NÀY: Mở đầu tự nhiên từ bản sắc sân nhà, biệt danh truyền thống và niềm tự hào cộng đồng người hâm mộ."
                    )
            elif section_index == 0 and (topic_intent == "GENERAL_EDITORIAL" or eff_freeform):
                u_lines.append(
                    "BẮT BUỘC Ở MỤC #1 NÀY: Mở đầu trực diện, giàu thông tin về bối cảnh trung tâm và giá trị cốt lõi của chủ đề người đọc quan tâm."
                )
            if section_index == total_sections - 1:
                if topic_intent == "CLUB_STORY":
                    u_lines.append(
                        "VAI TRÒ MỤC CUỐI: Tổng kết giá trị bản sắc, di sản và sự gắn kết bền chặt giữa câu lạc bộ "
                        "với cộng đồng người hâm mộ (KHÔNG gượng ép bài tập phong trào)."
                    )
                elif topic_intent in ("MATCH_RECAP", "LAST_RESULT") and is_pro_match and not preserve_custom_heading:
                    u_lines.append(
                        "VAI TRÒ MỤC CUỐI: Đúc kết ý nghĩa kết quả đối với cục diện bảng xếp hạng, tâm lý đội bóng và bước chuẩn bị cho chặng đường kế tiếp "
                        "(TUYỆT ĐỐI KHÔNG gượng ép bài tập hay đặt sân phong trào)."
                    )
                elif (topic_intent == "GENERAL_EDITORIAL" or eff_freeform) and not preserve_custom_heading:
                    u_lines.append(
                        "VAI TRÒ MỤC CUỐI: Đúc kết thông điệp cốt lõi, góc nhìn thực tiễn hoặc xu hướng phát triển nổi bật của chủ đề "
                        "(KHÔNG gượng ép bài tập kỹ thuật hay lời mời đặt sân phong trào SPORTY)."
                    )
                elif not preserve_custom_heading:
                    u_lines.append(
                        f"VAI TRÒ MỤC CUỐI: Chuyển hóa góc phân tích thành lời khuyên, bài tập hoặc trải nghiệm thực tế cho người chơi {sport_type} phong trào tại SPORTY."
                    )
            if mandatory_pts and section_index in (0, 1):
                u_lines.append(f"TRỌNG TÂM BẮT BUỘC PHÂN TÍCH: {', '.join(mandatory_pts)}")
            if extra_must and (section_index in (0, 1) or preserve_custom_heading):
                u_lines.append(f"Ý BẮT BUỘC LỒNG GHÉP TỰ NHIÊN (nếu phù hợp mục này): {'; '.join(extra_must)}")
            if clean_avoid:
                u_lines.append(f"TUYỆT ĐỐI TRÁNH / KHÔNG ĐỀ CẬP: {'; '.join(clean_avoid)}")
            if effective_focus_keyword and section_index in (0, 1):
                u_lines.append(f"TỪ KHÓA SEO (lồng ghép tự nhiên 1 lần, KHÔNG lặp máy móc): \"{effective_focus_keyword}\"")
            if lsi_keywords:
                u_lines.append(f"TỪ KHÓA LIÊN QUAN: {', '.join(_clean_text(k) for k in list(lsi_keywords)[:5] if _clean_text(k))}")
            _append_separated_fact_blocks(
                u_lines,
                locked_sources=section_facts,
                background_sources=clean_bg_facts,
                max_locked=5,
                max_background=4,
            )
            if eff_summary_bullets:
                u_lines.append("SAPO ĐÃ VIẾT (KHÔNG CHÉP LẠI NGUYÊN VĂN CÁC CÂU NÀY):")
                for sb in eff_summary_bullets[:3]:
                    u_lines.append(f"- {sb[:140]}")
            if eff_memory:
                u_lines.append("Ý ĐÃ TRIỂN KHAI Ở CÁC MỤC TRƯỚC (TUYỆT ĐỐI KHÔNG LẶP Ý HAY MỞ ĐẦU TƯƠNG TỰ):")
                for pm in eff_memory:
                    u_lines.append(f"- {pm}")
            if clean_anti_repeat:
                quoted_ar = ", ".join(f'"{p}"' for p in clean_anti_repeat)
                u_lines.append(
                    f"CỤM TỪ ĐÃ DÙNG NHIỀU LẦN — CẤM LẶP LẠI (bắt buộc đổi sang cách diễn đạt mới): {quoted_ar}"
                )
            u_lines.append(
                f"YÊU CẦU ĐỘ DÀI & BỐ CỤC: Viết ĐẦY ĐỦ {sec_words_range} từ (tối thiểu {sec_min_w} từ), "
                "chia rõ thành 2 hoặc 3 đoạn văn ngăn cách bằng \\n\\n (mỗi đoạn 55–85 từ, mỗi câu <= 32 từ, trọn câu có dấu chấm). "
                + (
                    f'CHỈ trả về JSON hợp lệ với đúng heading trên: {{"heading": "{heading_plan}", "body": "Đoạn 1...\\n\\nĐoạn 2..."}}'
                    if preserve_custom_heading
                    else 'CHỈ trả về JSON hợp lệ: {"heading": "...", "body": "Đoạn 1...\\n\\nĐoạn 2..."}'
                )
            )
            if extra_note:
                u_lines.append(f"LƯU Ý BỔ SUNG: {extra_note}")
            return "\n".join(u_lines)

        ref_sents: List[str] = list(eff_summary_bullets or []) + list(prior_body_sentences or [])
        used_h_norms: Set[str] = {_strip_accents_lower(h) for h in (used_headings or []) if _clean_text(h)}
        best_heading = heading_plan
        best_body = ""
        best_words = 0

        for s_attempt in range(2):
            if s_attempt > 0 and self.section_yield_seconds > 0:
                await asyncio.sleep(self.section_yield_seconds)
            extra = (
                f"Lần nháp trước quá ngắn ({best_words} từ). Hãy viết ĐẦY ĐỦ ít nhất {sec_min_w} từ "
                "trong 2-3 đoạn văn chi tiết, giàu phân tích chuyên môn và KHÔNG lặp câu Sapo."
                if s_attempt > 0
                else ""
            )
            req_predict = 470 if s_attempt == 0 else 580
            req_temp = float(EDITORIAL_DECODING_OPTIONS["temperature"]) if s_attempt == 0 else 0.28
            raw_sec = await self._call_ollama_json_polite(
                prompt=_compose_sec_prompt(extra),
                system_prompt=sec_sys,
                temperature=req_temp,
                num_ctx=2560,
                num_predict=req_predict,
                repeat_penalty=float(EDITORIAL_DECODING_OPTIONS["repeat_penalty"]),
                timeout_override=65.0,
                target_model=target_model,
                keep_alive=keep_alive,
            )
            if not isinstance(raw_sec, dict):
                continue
            if preserve_custom_heading:
                cand_h = heading_plan
            else:
                cand_h = _strip_prompt_leak_tokens(
                    _clean_text_cliches_and_typos(
                        str(raw_sec.get("heading") or raw_sec.get("title") or heading_plan),
                        typo_corrections=typo_corrections,
                        preserve_paragraphs=False,
                    ),
                    is_heading=True,
                )
                cand_h_norm = _strip_accents_lower(cand_h)
                eff_title_norm = _strip_accents_lower(eff_title)
                cand_h_last = _strip_accents_lower(cand_h.split()[-1]) if cand_h.split() else ""
                if (
                    not cand_h
                    or len(cand_h) < 6
                    or len(cand_h) > 86
                    or cand_h_last in _DANGLING_CONNECTORS
                    or cand_h_last in {"gianh", "tao", "duoc", "giup", "mang", "lam", "co"}
                    or _is_prompt_header_echo_heading(cand_h)
                    or cand_h_norm == eff_title_norm
                    or (eff_title_norm and difflib.SequenceMatcher(None, cand_h_norm, eff_title_norm).ratio() >= 0.78)
                    or cand_h_norm in used_h_norms
                    or any(difflib.SequenceMatcher(None, cand_h_norm, uh).ratio() >= 0.72 for uh in used_h_norms)
                ):
                    cand_h = heading_plan
            cand_b = _strip_prompt_leak_tokens(
                _clean_text_cliches_and_typos(
                    str(raw_sec.get("body") or raw_sec.get("content") or ""),
                    typo_corrections=typo_corrections,
                    preserve_paragraphs=True,
                ),
                is_heading=False,
            )
            if not cand_b:
                continue
            if _EXTERNAL_URL_RE.search(cand_b) or _CJK_REGEX.search(cand_b) or _CYRILLIC_REGEX.search(cand_b):
                continue
            cand_b = _strip_chatbot_leakage_sentences(cand_b)
            if allow_score_claims is False:
                if not preserve_custom_heading:
                    cand_h = _strip_fabricated_scores_and_minutes(cand_h, source_corpus_for_lock, preserve_paragraphs=False)
                cand_b = _strip_fabricated_scores_and_minutes(cand_b, source_corpus_for_lock, preserve_paragraphs=True)
            if topic_intent in ("MATCH_RECAP", "LAST_RESULT"):
                if not preserve_custom_heading:
                    cand_h = _fix_match_recap_future_tense(cand_h)
                cand_b = _fix_match_recap_future_tense(cand_b)
            cand_b = _strip_duplicate_sentences_against_references(cand_b, ref_sents)
            cand_b = self._ensure_two_paragraphs_if_dense(cand_b)
            if cand_b and cand_b[-1] not in ".!?\"”')":
                cand_b = cand_b.rstrip(",;:-– ") + "."

            wc = len(cand_b.split())
            if wc > best_words:
                best_heading = cand_h
                best_body = cand_b
                best_words = wc
            min_accept = 90 if length != "short" else 70
            if wc >= min_accept and ("\n\n" in cand_b or length == "short"):
                break

        return {"heading": best_heading, "body": best_body}

    async def generate_section_body(self, **kwargs: Any) -> Dict[str, str]:
        """Alias tương thích ngược cho `generate_section(...)` hỗ trợ `custom_outline`, `must_include`, `avoid_points`."""
        return await self.generate_section(**kwargs)

    async def generate_court_tip(
        self,
        *,
        article_title: str,
        sport_type: str,
        topic: str,
        target_model: str,
        keep_alive: Optional[str],
        allow_score_claims: Optional[bool] = None,
        source_corpus_for_lock: str = "",
        typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
        avoid_points: Optional[Sequence[str]] = None,
        anti_repeat_phrases: Optional[Sequence[str]] = None,
        topic_intent: Optional[str] = None,
        freeform_mode: bool = False,
    ) -> str:
        """Bước 4c (Stage 4): Sinh riêng `court_tip` 22–45 từ trọn câu (`num_ctx=2560` đồng nhất để giữ KV-cache)."""
        eff_intent = str(topic_intent or "").strip().upper()
        open_takeaway = eff_intent in ("GENERAL_EDITORIAL", "CLUB_STORY") or bool(freeform_mode)
        if open_takeaway:
            tip_sys = (
                "Bạn là Biên tập viên Tạp chí Thể thao SPORTY.\n"
                "Viết DUY NHẤT 1 ghi chú / góc nhìn đọng lại (`court_tip`) dài 24–42 từ tiếng Việt, trọn câu có dấu chấm, "
                "bám sát đúng chủ đề bài viết (KHÔNG gượng ép bài tập kỹ thuật hay mời đặt sân phong trào), diễn đạt tươi mới (không lặp lại cụm từ đã viết trong bài). Không bịa giá tiền, tỷ số hay link ngoài.\n"
                'CHỈ trả về JSON: {"court_tip": "..."}'
            )
        else:
            tip_sys = (
                "Bạn là Huấn luyện viên thể thao & Biên tập viên SPORTY.\n"
                "Viết DUY NHẤT 1 lời khuyên thực hành khi ra sân (`court_tip`) dài 24–42 từ tiếng Việt, trọn câu có dấu chấm, "
                "cụ thể và an toàn cho người chơi phong trào trên hệ thống SPORTY, diễn đạt tươi mới (không lặp lại cụm từ đã viết trong bài). Không bịa giá tiền, tỷ số hay link ngoài.\n"
                'CHỈ trả về JSON: {"court_tip": "..."}'
            )
        clean_avoid = _parse_editorial_constraints_list(avoid_points, max_items=4)
        avoid_line = f"TUYỆT ĐỐI TRÁNH / KHÔNG ĐỀ CẬP: {'; '.join(clean_avoid)}\n" if clean_avoid else ""
        clean_ar_tip = [_clean_text(p) for p in (anti_repeat_phrases or []) if _clean_text(p)][:6]
        ar_tip_line = (
            f"CẤM LẶP CỤM TỪ ĐÃ DÙNG TRONG BÀI: {', '.join(clean_ar_tip)}\n"
            if clean_ar_tip
            else ""
        )
        tip_ask = (
            'Hãy viết 1 điểm nhấn / góc nhìn đọng lại ngắn gọn, súc tích (24–42 từ tiếng Việt, 1–2 câu trọn vẹn) dạng JSON {"court_tip": "..."}.'
            if open_takeaway
            else 'Hãy viết 1 lời khuyên ra sân ngắn gọn, thiết thực (24–42 từ tiếng Việt, 1–2 câu trọn vẹn) dạng JSON {"court_tip": "..."}.'
        )
        tip_prompt = (
            f"BỘ MÔN: {sport_type}\n"
            f"TIÊU ĐỀ BÀI VIẾT: {article_title}\n"
            f"CHỦ ĐỀ: {topic}\n"
            f"{avoid_line}"
            f"{ar_tip_line}"
            f"{tip_ask}"
        )
        raw_tip = await self._call_ollama_json_polite(
            prompt=tip_prompt,
            system_prompt=tip_sys,
            temperature=0.30,
            num_ctx=2560,
            num_predict=120,
            repeat_penalty=1.15,
            timeout_override=35.0,
            target_model=target_model,
            keep_alive=keep_alive,
        )
        cand = ""
        if isinstance(raw_tip, dict):
            cand = _strip_prompt_leak_tokens(
                _clean_text_cliches_and_typos(
                    str(raw_tip.get("court_tip") or raw_tip.get("practical_tip") or raw_tip.get("tip") or ""),
                    typo_corrections=typo_corrections,
                    preserve_paragraphs=False,
                ),
                is_heading=False,
            )
            if allow_score_claims is False and cand:
                cand = _strip_fabricated_scores_and_minutes(cand, source_corpus_for_lock, preserve_paragraphs=False)
            cand = _clean_vietnamese_sport_slips_and_fragments(cand, sport_type=sport_type, preserve_paragraphs=False)
            cand = _strip_chatbot_leakage_sentences(cand)
        min_tip_len = 14 if open_takeaway else 22
        if (
            cand
            and not _CJK_REGEX.search(cand)
            and not _CYRILLIC_REGEX.search(cand)
            and not _EXTERNAL_URL_RE.search(cand)
            and not _is_truncated_vietnamese_text(cand, is_court_tip=True)
            and min_tip_len <= len(cand.split()) <= 52
        ):
            return cand
        return _ensure_complete_vietnamese_sentence(
            cand,
            sport_type,
            is_court_tip=True,
            topic_intent=topic_intent,
            freeform_mode=freeform_mode,
        )

    def _verify_local_ollama_firewall(self) -> None:
        """
        Xác thực Ollama base_url chỉ được phép trỏ tới host nội bộ (localhost / 127.0.0.1 / ollama),
        bảo đảm 0% fallback sang bất kỳ Cloud LLM API bên ngoài Internet nào.
        """
        client_base_url = getattr(self.client, "base_url", None)
        if client_base_url is not None:
            assert_internal_only_url(str(client_base_url))
        elif self.client is ollama_client:
            assert_internal_only_url(str(getattr(ollama_client, "base_url", "")))

    async def _resolve_editorial_model(self, model_override: Optional[str]) -> Tuple[str, Optional[str]]:
        self._verify_local_ollama_firewall()
        default_chatbot_model = str(getattr(self.client, "model", "sporty-booking-agent:latest")).strip() or "sporty-booking-agent:latest"
        chatbot_self_models = {
            default_chatbot_model.lower(),
            f"{default_chatbot_model.split(':')[0].lower()}:latest",
            default_chatbot_model.split(":")[0].lower(),
        }

        installed_raw: List[str] = []
        installed_map: Dict[str, str] = {}
        online_known = False
        list_fn = getattr(self.client, "list_available_models", None)
        if callable(list_fn):
            try:
                info = await list_fn(force_refresh=False)
                if isinstance(info, dict) and info.get("online"):
                    online_known = True
                    for m in (info.get("models") or []):
                        if isinstance(m, dict):
                            m_name = str(m.get("name") or "").strip()
                            if m_name:
                                installed_raw.append(m_name)
                                installed_map[m_name.lower()] = m_name
            except Exception as exc:
                logger.warning("[LocalArticleGenerator] Không thể truy vấn model Ollama: %s", exc)

        def _match_installed(candidate: str) -> Optional[str]:
            c = str(candidate or "").strip()
            if not c:
                return None
            cl = c.lower()
            if cl in installed_map:
                return installed_map[cl]
            if ":" not in cl and f"{cl}:latest" in installed_map:
                return installed_map[f"{cl}:latest"]
            return None

        def _pick_installed_fallback() -> str:
            return (
                _match_installed(DEFAULT_EDITORIAL_MODEL)
                or _match_installed("sporty-editorial-writer")
                or _match_installed(default_chatbot_model)
                or installed_raw[0]
            )

        explicit = str(model_override or "").strip()
        if explicit:
            if online_known and installed_raw:
                matched = _match_installed(explicit)
                if matched:
                    target = matched
                else:
                    target = _pick_installed_fallback()
                    logger.warning(
                        "[LocalArticleGenerator] Model được yêu cầu %r không có trong Ollama (đang cài: %s); "
                        "chuyển sang model khả dụng %r để tránh rơi về mẫu dự phòng.",
                        explicit,
                        ", ".join(installed_raw[:8]),
                        target,
                    )
            else:
                target = explicit
        else:
            if online_known and installed_raw:
                target = _pick_installed_fallback()
            else:
                target = default_chatbot_model

        # Keep editorial models bounded at "3m" so RTX 3050 4GB VRAM frees back to booking agent after idle
        keep_alive = None if target.lower() in chatbot_self_models else "3m"
        return target, keep_alive

    async def infer_open_editorial_nlu_fast(
        self,
        *,
        prompt: str,
        sport_type: str = "",
        editorial_angle: str = "",
        model_override: Optional[str] = None,
        deep_reasoning: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """
        NLU dự phòng nhẹ hoàn toàn Offline bằng Ollama (`num_predict=140`, `timeout_override=18.0`,
        hoặc `num_predict=420`, `timeout_override=24.0`, `think=True` khi `deep_reasoning=True`)
        khi bộ lọc rule-based phân loại chủ đề mở chưa chắc chắn. Trả về `None` an toàn nếu lỗi/timeout.
        """
        clean_prompt = _clean_text(prompt)
        if not clean_prompt:
            return None
        try:
            self._verify_local_ollama_firewall()
            target_model, keep_alive = await self._resolve_editorial_model(model_override)
        except Exception as exc:
            logger.warning("[LocalArticleGenerator] infer_open_editorial_nlu_fast setup skipped: %s", exc)
            return None

        allowed_intents = (
            "GENERAL_EDITORIAL",
            "CLUB_STORY",
            "TECHNIQUE_GUIDE",
            "GEAR_AND_HEALTH",
            "EVENT_PROMO",
        )
        cats_ordered = sorted(
            EDITORIAL_CATEGORIES,
            key=lambda c: (0 if c == "Nhịp đập cộng đồng" else (2 if c == "Sự kiện SPORTY" else 1)),
        )
        cats_text = " | ".join(cats_ordered)
        clean_sport = _clean_text(sport_type)
        clean_angle = _clean_text(editorial_angle)
        sys_prompt = (
            "Bạn là bộ phân tích ý định bài viết thể thao tiếng Việt cho tòa soạn SPORTY.\n"
            "NHIỆM VỤ: Phân tích yêu cầu người dùng và trả về DUY NHẤT 1 JSON object hợp lệ gồm đúng 4 khóa:\n"
            "- `intent_style`: CHỈ chọn 1 trong 5 giá trị: GENERAL_EDITORIAL, CLUB_STORY, TECHNIQUE_GUIDE, GEAR_AND_HEALTH, EVENT_PROMO.\n"
            "- `clean_focus_keyword`: cụm từ khóa SEO tiếng Việt 2-7 từ gọn gàng (bỏ từ mệnh lệnh như 'viết bài về', 'cho tôi'; KHÔNG cắt dở giữa cụm từ ghép).\n"
            f"- `suggested_category`: CHỈ chọn đúng 1 trong 4 chuyên mục: {cats_text}.\n"
            "- `topic_angle`: 1 cụm ngắn (<= 14 từ) mô tả góc triển khai trọng tâm.\n"
            "- Phân biệt rõ: CHỈ dùng `GEAR_AND_HEALTH` khi prompt hỏi trực tiếp về chọn đồ/giày/vợt/dụng cụ hoặc dinh dưỡng/chấn thương cụ thể; các chủ đề thói quen vận động hàng ngày, lợi ích tổng quát, lịch sử, phong trào chung dùng `GENERAL_EDITORIAL`.\n"
            'Ví dụ mẫu: Prompt "phong trào bóng rổ học đường tại việt nam" -> '
            '{"intent_style":"GENERAL_EDITORIAL","clean_focus_keyword":"phong trào bóng rổ học đường","suggested_category":"Nhịp đập cộng đồng","topic_angle":"Thực trạng và sức lan tỏa phong trào bóng rổ học đường"}\n'
            'Ví dụ mẫu 2: Prompt "chọn giày chạy bộ và bù điện giải chống chuột rút" -> '
            '{"intent_style":"GEAR_AND_HEALTH","clean_focus_keyword":"chọn giày chạy bộ và bù điện giải","suggested_category":"Dinh dưỡng & Thể lực","topic_angle":"Tiêu chí chọn giày chạy bộ và bổ sung điện giải an toàn"}'
        )
        u_parts = [f"YÊU CẦU NGƯỜI DÙNG: {clean_prompt[:240]}"]
        if clean_sport:
            u_parts.append(f"BỘ MÔN GỢI Ý: {clean_sport}")
        if clean_angle:
            u_parts.append(f"GÓC VIẾT NGƯỜI DÙNG CHỌN: {clean_angle[:120]}")
        if deep_reasoning:
            u_parts.append(
                "Hãy suy luận ngắn ý định thật của câu hỏi vào khóa đầu `reasoning` (<= 18 từ) trước 4 khóa trên (`intent_style`, `clean_focus_keyword`, `suggested_category`, `topic_angle`)."
            )
        else:
            u_parts.append("CHỈ xuất 1 JSON object hợp lệ với 4 khóa trên.")

        try:
            use_deep_cot_nlu = bool(deep_reasoning)
            raw = await self._call_ollama_json_polite(
                prompt="\n".join(u_parts),
                system_prompt=sys_prompt,
                temperature=0.1,
                num_ctx=2560,
                num_predict=240 if use_deep_cot_nlu else 140,
                repeat_penalty=1.1,
                timeout_override=22.0 if use_deep_cot_nlu else 18.0,
                target_model=target_model,
                keep_alive=keep_alive,
                think=False,
            )
        except Exception as exc:
            logger.warning("[LocalArticleGenerator] infer_open_editorial_nlu_fast failed: %s", exc)
            return None

        if not isinstance(raw, dict):
            return None

        raw_intent = _clean_text(raw.get("intent_style")).upper().replace(" ", "_")
        if raw_intent not in allowed_intents:
            if any(tok in raw_intent for tok in ("CLUB", "TEAM", "STORY", "NATION")):
                raw_intent = "CLUB_STORY"
            elif any(tok in raw_intent for tok in ("TECH", "DRILL", "TACTIC")):
                raw_intent = "TECHNIQUE_GUIDE"
            elif any(tok in raw_intent for tok in ("GEAR", "HEALTH", "NUTRITION", "FITNESS")):
                raw_intent = "GEAR_AND_HEALTH"
            elif any(tok in raw_intent for tok in ("EVENT", "TOURNAMENT", "PROMO")):
                raw_intent = "EVENT_PROMO"
            else:
                raw_intent = "GENERAL_EDITORIAL"

        kw = _clean_text(raw.get("clean_focus_keyword"))
        if not kw or _CJK_REGEX.search(kw) or _CYRILLIC_REGEX.search(kw):
            kw = " ".join(clean_prompt.split()[:7]).strip(" ,.;:!?")
        else:
            kw = " ".join(kw.split()[:7]).strip(" ,.;:!?")
        # Heal accidental compound truncation if prompt preserves the trailing syllable
        low_prompt_src = clean_prompt.lower()
        for half, full in (
            (" thế", " thế giới"),
            (" việt", " việt nam"),
            (" học", " học đường"),
            (" cầu", " cầu lông"),
            (" bóng", " bóng đá"),
        ):
            if kw.lower().endswith(half) and full in low_prompt_src and not kw.lower().endswith(full):
                kw = f"{kw}{full[len(half):]}"
                break

        cat_default = _infer_category("AI_TOPIC", clean_prompt, None, topic_intent=raw_intent)
        raw_cat = _clean_text(raw.get("suggested_category"))
        valid_cat = normalize_category(raw_cat, default=cat_default) if raw_cat else cat_default
        low_prompt_ascii = _strip_accents_lower(clean_prompt)
        if valid_cat == "Sự kiện SPORTY" and raw_intent != "EVENT_PROMO" and not any(
            tok in low_prompt_ascii for tok in ("su kien", "giai dau", "uu dai", "khuyen mai", "khai truong")
        ):
            valid_cat = cat_default

        angle = _clean_text(raw.get("topic_angle"))
        if not angle or _CJK_REGEX.search(angle) or _CYRILLIC_REGEX.search(angle):
            angle = clean_prompt[:100]
        else:
            angle = angle[:120]

        return {
            "intent_style": raw_intent,
            "clean_focus_keyword": kw,
            "suggested_category": valid_cat,
            "topic_angle": angle,
        }

    def _build_user_prompt(
        self,
        *,
        mode: str,
        sport_type: str,
        category: str,
        topic: str,
        fact_bullets: List[str],
        verified_facts: List[str],
        tone: str,
        length: str,
        corrective_feedback: Optional[List[str]] = None,
        effective_focus_keyword: Optional[str] = None,
        lsi_keywords: Optional[Sequence[str]] = None,
        editorial_mode: Optional[str] = None,
        tactical_facts: Optional[Sequence[str]] = None,
        editorial_context_packet: Optional[Dict[str, Any]] = None,
        allow_score_claims: Optional[bool] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        freeform_mode: Optional[bool] = None,
    ) -> str:
        tone_desc = TONE_INSTRUCTIONS.get(tone, TONE_INSTRUCTIONS["magazine"])
        len_cfg = LENGTH_CONFIG.get(length, LENGTH_CONFIG["standard"])

        mode_label = {
            "AI_EVENT": "BÀI BÁO TỪ SỰ KIỆN THỰC TẾ TRONG HỆ SINH THÁI SPORTY",
            "AI_COMMUNITY_DIGEST": "BẢN TIN TỔNG KẾT CỘNG ĐỒNG SPORTY ĐỊNH KỲ",
            "AI_EVENT_BRIEF": "BÀI BÁO THỜI SỰ THỂ THAO DỰA TRÊN PHIẾU SỰ THẬT ĐÃ KIỂM CHỨNG",
            "AI_TOPIC": "BÀI CHUYÊN ĐỀ & CẨM NANG THỂ THAO GỐC SPORTY",
        }.get(mode, "BÀI CHUYÊN ĐỀ THỂ THAO GỐC SPORTY")

        ctx = editorial_context_packet if isinstance(editorial_context_packet, dict) else {}
        eff_freeform = bool(freeform_mode if freeform_mode is not None else ctx.get("freeform_mode", False))
        clean_angle = _normalize_editorial_angle(editorial_angle, ctx)
        clean_temporal = _clean_text(temporal_focus or ctx.get("temporal_focus"))

        lines: List[str] = [
            f"LOẠI BÀI VIẾT: {mode_label}",
            f"BỘ MÔN: {sport_type}",
            f"CHUYÊN MỤC TẠP CHÍ: {category}",
            f"CHỦ ĐỀ / SỰ KIỆN TRỌNG TÂM: {topic}",
        ]
        if clean_temporal:
            lines.append(f"MỐC THỜI GIAN / CHU KỲ TRỌNG TÂM: {clean_temporal}")
        if clean_angle:
            lines.append(f"GÓC VIẾT / TRỌNG TÂM NGƯỜI DÙNG CHỌN: {clean_angle}")
        lines.extend([
            f"GIỌNG VĂN: {tone_desc}",
            f"ĐỘ DÀI MỤC TIÊU: {len_cfg['total_words']}, gồm {len_cfg['section_count']} mục H2 ({len_cfg['section_words']}).",
        ])

        if ctx:
            if ctx.get("target_audience"):
                lines.append(f"ĐỐI TƯỢNG ĐỘC GIẢ MỤC TIÊU: {ctx['target_audience']}")
            if ctx.get("topic_intent"):
                intent_vi = _TOPIC_INTENT_VI_LABELS.get(
                    str(ctx["topic_intent"]).strip().upper(),
                    "Bài báo chuyên đề thể thao",
                )
                lines.append(f"ĐỊNH HƯỚNG NỘI DUNG: {intent_vi}")

        clean_kw = _clean_text(effective_focus_keyword) if effective_focus_keyword else ""
        if clean_kw:
            lines.append(
                f"TỪ KHÓA SEO MỤC TIÊU: \"{clean_kw}\" — duy trì mật độ tự nhiên 1.0%–2.2% "
                f"(xuất hiện 1 lần trong title, 1 ý trong summary_bullets, tối đa 1 mục H2 và 1–2 lần tự nhiên trong nội dung; "
                f"KHÔNG mở đầu mọi đoạn văn bằng cùng một cụm từ khóa)."
            )
        clean_lsi = [_clean_text(k) for k in (lsi_keywords or []) if _clean_text(k)][:8]
        if clean_lsi:
            lines.append(f"TỪ KHÓA NGỮ NGHĨA LIÊN QUAN (LSI — lồng ghép tự nhiên): {', '.join(clean_lsi)}.")

        pro_terms = [_clean_text(t) for t in (ctx.get("pro_journalist_terms") or []) if _clean_text(t)][:8]
        if pro_terms:
            lines.append(f"THUẬT NGỮ CHUYÊN MÔN BÁO CHÍ KHUYẾN NGHỊ: {', '.join(pro_terms)}.")

        dynamic_h2 = [] if eff_freeform else [_clean_text(h) for h in (ctx.get("dynamic_h2_outline") or []) if _clean_text(h)][:4]
        if dynamic_h2:
            lines.append("")
            lines.append("DÀN Ý 3 TIÊU ĐỀ MỤC ĐỀ XUẤT (BÁM SÁT Ý CHÍNH, KHÔNG ĐÁNH SỐ HAY GHI TIỀN TỐ 'H2.1:' TRONG HEADING):")
            for h_txt in dynamic_h2:
                lines.append(f"- {h_txt}")
        if eff_freeform:
            lines.append("")
            lines.append(
                "CHẾ ĐỘ VIẾT TỰ DO (FREEFORM): Triển khai mạch bài tự nhiên, sáng tạo trực tiếp theo CHỦ ĐỀ, GÓC VIẾT và các ràng buộc đã nêu mà không chèn tư liệu RAG nền."
            )

        mandatory_pts = [_clean_text(p) for p in (ctx.get("mandatory_points") or []) if _clean_text(p)][:5]
        if mandatory_pts:
            lines.append("")
            lines.append("YÊU CẦU TRỌNG TÂM BẮT BUỘC PHẢI PHÂN TÍCH RÕ TRONG BÀI:")
            for mp in mandatory_pts:
                lines.append(f"- {mp}")

        if not eff_freeform and ctx.get("narrative_insight"):
            lines.append("")
            lines.append("GÓC NHÌN CỐT TRUYỆN & CHIẾN THUẬT:")
            lines.append(str(ctx["narrative_insight"]))
            if ctx.get("turning_point"):
                lines.append(f"BƯỚC NGOẶT QUYẾT ĐỊNH: {ctx['turning_point']}")

        if allow_score_claims is True:
            match_tel = ctx.get("match_telemetry") if isinstance(ctx.get("match_telemetry"), dict) else None
            recap_lines, _ = _format_verified_match_recap_lines(match_tel) if match_tel else ([], "")
            lines.append("")
            lines.append(
                "CHẾ ĐỘ TƯỜNG THUẬT TRẬN ĐẤU XÁC THỰC (ĐƯỢC PHÉP & BẮT BUỘC NÊU TỶ SỐ THẬT): "
                "BẮT BUỘC trích dẫn CHÍNH XÁC tỷ số chung cuộc, đúng đội giành chiến thắng, tên cầu thủ ghi bàn, "
                "đầy đủ các mốc phút và thông số cầm bóng/dứt điểm dưới đây. "
                "TUYỆT ĐỐI KHÔNG đảo ngược đội thắng, KHÔNG bỏ sót mốc phút ghi bàn và KHÔNG tự thêm bàn thắng ngoài nguồn!"
            )
            for rl in recap_lines:
                lines.append(f"- {rl}")
        else:
            if editorial_mode == EDITORIAL_MODE_TODAY:
                lines.append(
                    "CHẾ ĐỘ BIÊN TẬP HÔM NAY (100% NỘI BỘ SPORTY): "
                    "Tập trung vào dữ liệu lịch sân, giải đấu, sàn cáp kèo, ưu đãi SPORTY hôm nay và hướng dẫn ra sân thực tế cho người chơi. "
                    "TUYỆT ĐỐI KHÔNG tự bịa lịch thi đấu, giờ bóng lăn hay tỷ số các giải đấu quốc tế không có trong dữ kiện nguồn."
                )
            elif editorial_mode == EDITORIAL_MODE_TACTICAL:
                lines.append(
                    "CHẾ ĐỘ PHÂN TÍCH CHIẾN THUẬT & BẢN SẮC: "
                    "Phân tích đối chiếu bản sắc chiến thuật, cấu trúc đội hình và điểm mạnh/điểm yếu dựa trên dữ kiện chiến thuật chuẩn dưới đây, "
                    "đồng thời rút ra bài học áp dụng thiết thực cho người chơi phong trào trên sân SPORTY. "
                    "TUYỆT ĐỐI KHÔNG dự đoán tỷ số sáo rỗng hay bịa lịch thi đấu không có nguồn."
                )
            elif editorial_mode == EDITORIAL_MODE_EVERGREEN:
                lines.append(
                    "CHẾ ĐỘ CẨM NANG CHUYÊN MÔN BỀN VỮNG: "
                    "Trình bày rõ nguyên lý kỹ thuật/luật chơi/dụng cụ, chỉ ra lỗi thường gặp và từng bước luyện tập an toàn trên sân."
                )

            if allow_score_claims is False:
                lines.append("")
                lines.append(
                    "KHÓA CHỐNG BỊA TỶ SỐ TUYỆT ĐỐI: "
                    "Hiện KHÔNG có dữ kiện tỷ số thực tế. TUYỆT ĐỐI CẤM nêu hoặc bịa bất kỳ tỷ số chung cuộc nào (VD: 2-1, 3-0, 1-1...), "
                    "CẤM bịa phút ghi bàn (VD: phút 29, 48', 51', phút 75...) hay tên cầu thủ ghi bàn. "
                    "Hãy tập trung 100% vào phân tích bản sắc chiến thuật, điểm nóng đội hình và bài học áp dụng thực tế!"
                )

        # Separate locked user/query facts from supporting background RAG facts
        lines.append("")
        _append_separated_fact_blocks(
            lines,
            locked_sources=list(fact_bullets or [])[:7] + list(verified_facts or [])[:4],
            background_sources=[] if eff_freeform else list(tactical_facts or [])[:5],
            max_locked=7,
            max_background=4,
        )

        lines.append(
            "LƯU Ý CUỐI (không dùng làm tiêu đề H2): Bảo toàn 100% số liệu/tỷ số/mốc phút từ nguồn, "
            "câu <= 32 từ, đoạn < 105 từ, mọi câu kết thúc trọn vẹn bằng dấu chấm."
        )

        if corrective_feedback:
            lines.append("")
            lines.append("SỬA LỖI TỪ LẦN NHÁP TRƯỚC:")
            for err in corrective_feedback[:4]:
                lines.append(f"- {err}")

        lines.append("")
        lines.append(
            'Trả về DUY NHẤT JSON hợp lệ gồm 4 khóa: "title" (48-68 ký tự), "summary_bullets" (mảng 3 câu), '
            '"sections" (mảng 3 object {"heading": "...", "body": "..."}), "court_tip" (22-45 từ trọn câu).'
        )
        return "\n".join(lines)

    def validate_generated_article(
        self,
        article: Dict[str, Any],
        *,
        mode: str = "AI_TOPIC",
        topic: str = "",
        fact_bullets: Optional[Sequence[str]] = None,
        verified_facts: Optional[Union[Sequence[str], str]] = None,
        fact_sheet: Optional[Dict[str, Any]] = None,
        recent_articles: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
        recent_fingerprints: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
        min_auto_publish_score: int = 85,
        length: str = "standard",
    ) -> Dict[str, Any]:
        return evaluate_article_quality_gate(
            article,
            mode=mode,
            topic=topic,
            fact_bullets=fact_bullets,
            verified_facts=verified_facts,
            fact_sheet=fact_sheet,
            recent_articles=recent_articles,
            recent_fingerprints=recent_fingerprints,
            min_auto_publish_score=min_auto_publish_score,
            length=length,
        )

    def _prepare_editorial_context(
        self,
        *,
        mode: str,
        sport_type: str,
        topic: str,
        fact_bullets: Optional[List[str]] = None,
        verified_facts: Optional[Union[List[str], str]] = None,
        fact_sheet: Optional[Dict[str, Any]] = None,
        category: Optional[str] = None,
        tone: str = "magazine",
        length: str = "standard",
        editorial_mode: Optional[str] = None,
        tactical_facts: Optional[Sequence[str]] = None,
        editorial_context_packet: Optional[Dict[str, Any]] = None,
        allow_score_claims: Optional[bool] = None,
        must_include: Optional[Any] = None,
        avoid_points: Optional[Any] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        freeform_mode: Optional[bool] = None,
    ) -> Dict[str, Any]:
        norm_mode = str(mode or "AI_TOPIC").strip().upper()
        if norm_mode not in VALID_MODES:
            raise ValueError(
                f"Nguồn gốc/chế độ bài viết '{mode}' không được hỗ trợ cho bộ sinh AI. "
                f"Chỉ chấp nhận bài gốc AI: {', '.join(VALID_MODES)}."
            )

        # Kiểm tra tường lửa mạng nội bộ trước mọi lời gọi Local Ollama (0% Cloud LLM API)
        self._verify_local_ollama_firewall()

        ctx_pkt = editorial_context_packet if isinstance(editorial_context_packet, dict) else None
        effective_freeform_mode = bool(
            freeform_mode
            if freeform_mode is not None
            else (bool(ctx_pkt.get("freeform_mode", False)) if ctx_pkt is not None else False)
        )
        effective_allow_scores: Optional[bool] = (
            bool(allow_score_claims)
            if allow_score_claims is not None
            else (bool(ctx_pkt.get("allow_score_claims", False)) if ctx_pkt is not None else None)
        )

        sheet = fact_sheet if isinstance(fact_sheet, dict) else None
        norm_sport = normalize_sport_type(sport_type or (sheet.get("sport_type") if sheet else None))
        clean_topic = _clean_text(topic or (sheet.get("title") if sheet else ""))
        if not clean_topic:
            raise ValueError("Chủ đề bài viết (topic) không được để trống.")

        clean_facts = _parse_facts_input(fact_bullets)
        if sheet:
            sheet_facts = _parse_facts_input(sheet.get("facts_bullets") or sheet.get("fact_bullets"))
            for sf in sheet_facts:
                if sf not in clean_facts:
                    clean_facts.append(sf)
        clean_verified = _parse_facts_input(verified_facts)
        clean_tactical: List[str] = [] if effective_freeform_mode else (_parse_facts_input(tactical_facts) if tactical_facts else [])
        if ctx_pkt:
            for ctx_f in _parse_facts_input(ctx_pkt.get("structured_fact_sheet")):
                if ctx_f not in clean_facts and ctx_f not in clean_tactical:
                    if effective_allow_scores is True and any(
                        tok in ctx_f.lower() for tok in ("kết quả", "diễn biến", "kiểm soát bóng", "cú sút", "phút")
                    ):
                        clean_facts.append(ctx_f)
                    elif not effective_freeform_mode:
                        clean_tactical.append(ctx_f)
            if not effective_freeform_mode:
                for trf in _parse_facts_input(ctx_pkt.get("tactical_rag_facts")):
                    if trf not in clean_tactical and trf not in clean_facts:
                        clean_tactical.append(trf)

        effective_topic_intent = (
            str(ctx_pkt.get("topic_intent") or "").strip().upper()
            if ctx_pkt and ctx_pkt.get("topic_intent")
            else (
                "EVENT_PROMO"
                if norm_mode in ("AI_EVENT", "AI_EVENT_BRIEF")
                else (
                    "DAILY_MATCHDAY"
                    if editorial_mode == EDITORIAL_MODE_TODAY
                    else (
                        "TACTICAL_PREVIEW"
                        if editorial_mode == EDITORIAL_MODE_TACTICAL
                        else ("GENERAL_EDITORIAL" if effective_freeform_mode else "TECHNIQUE_GUIDE")
                    )
                )
            )
        )
        resolved_category = _infer_category(
            norm_mode,
            clean_topic,
            category or (sheet.get("category") if sheet else None),
            topic_intent=effective_topic_intent,
        )
        lookup_facts_dict = ctx_pkt.get("lookup_facts") if (ctx_pkt and isinstance(ctx_pkt.get("lookup_facts"), dict)) else None
        qu_dict = ctx_pkt.get("query_understanding") if (ctx_pkt and isinstance(ctx_pkt.get("query_understanding"), dict)) else None
        lookup_fact_lines, lookup_corpus_bits = _format_lookup_facts_lines(
            effective_topic_intent,
            lookup_facts_dict,
            qu_dict,
        )
        for lk_ln in lookup_fact_lines:
            if lk_ln not in clean_facts:
                clean_facts.insert(0, lk_ln)

        effective_must_include = _parse_editorial_constraints_list(
            list(_parse_editorial_constraints_list(ctx_pkt.get("must_include") if ctx_pkt else None, max_items=6))
            + _parse_editorial_constraints_list(must_include, max_items=6),
            max_items=6,
        )
        effective_avoid_points = _parse_editorial_constraints_list(
            list(_parse_editorial_constraints_list(ctx_pkt.get("avoid_points") if ctx_pkt else None, max_items=6))
            + _parse_editorial_constraints_list(avoid_points, max_items=6),
            max_items=6,
        )

        source_corpus_for_lock, _ = _collect_source_corpus(
            clean_topic,
            clean_facts + lookup_corpus_bits + effective_must_include,
            clean_verified + clean_tactical,
            sheet,
        )

        effective_mandatory_points: List[str] = []
        seen_mand: Set[str] = set()
        for p in list((ctx_pkt.get("mandatory_points") or []) if ctx_pkt else []) + effective_must_include:
            cp = _clean_text(p)
            np = _strip_accents_lower(cp)
            if cp and np not in seen_mand:
                seen_mand.add(np)
                effective_mandatory_points.append(cp)

        effective_editorial_angle = _normalize_editorial_angle(editorial_angle, ctx_pkt)
        effective_temporal_focus = _clean_text(temporal_focus or (ctx_pkt.get("temporal_focus") if ctx_pkt else None))
        is_pro_match = _is_pro_match_context(clean_topic, ctx_pkt, clean_facts)
        persona_context_packet: Dict[str, Any] = dict(ctx_pkt) if ctx_pkt else {}
        persona_context_packet.setdefault("topic_intent", effective_topic_intent)
        persona_context_packet["sport_type"] = norm_sport
        persona_context_packet["allow_score_claims"] = bool(effective_allow_scores is True)
        persona_context_packet["freeform_mode"] = effective_freeform_mode
        if effective_freeform_mode:
            persona_context_packet["dynamic_h2_outline"] = []
            persona_context_packet.pop("tactical_rag_facts", None)
            persona_context_packet.pop("structured_fact_sheet", None)
            persona_context_packet.pop("narrative_insight", None)
            persona_context_packet.pop("turning_point", None)
        if effective_must_include:
            persona_context_packet["must_include"] = list(effective_must_include)
        if effective_avoid_points:
            persona_context_packet["avoid_points"] = list(effective_avoid_points)
        if effective_mandatory_points:
            persona_context_packet["mandatory_points"] = list(effective_mandatory_points)
        if effective_editorial_angle:
            persona_context_packet["editorial_angle"] = effective_editorial_angle
        if effective_temporal_focus:
            persona_context_packet["temporal_focus"] = effective_temporal_focus

        system_prompt_effective = _build_editorial_system_prompt(
            persona_context_packet,
            section_mode=False,
            freeform_mode=effective_freeform_mode,
        )
        match_tel_for_check = (
            ctx_pkt.get("match_telemetry")
            if (ctx_pkt and isinstance(ctx_pkt.get("match_telemetry"), dict))
            else None
        )
        if effective_allow_scores is False:
            system_prompt_effective = (
                system_prompt_effective
                + "\n\nKHÓA CỨNG CHỐNG BỊA TỶ SỐ: TUYỆT ĐỐI KHÔNG viết bất kỳ tỷ số chung cuộc (VD: 2-1, 3-0, 1-1) "
                "hay mốc phút ghi bàn (VD: phút 29, 48', 51') khi không có dữ liệu tỷ số thật trong nguồn."
            )
        elif effective_allow_scores is True and match_tel_for_check is not None:
            recap_sys_lines, _ = _format_verified_match_recap_lines(match_tel_for_check)
            system_prompt_effective = (
                system_prompt_effective
                + "\n\nDỮ KIỆN TRẬN ĐẤU XÁC THỰC BẮT BUỘC TUÂN THỦ 100%:\n"
                + "\n".join(recap_sys_lines)
                + "\nTUYỆT ĐỐI KHÔNG đảo ngược đội thắng, KHÔNG bịa mốc phút ngoài danh sách trên và dùng thì đã kết thúc!"
            )

        norm_tone = str(tone or "magazine").strip().lower()
        if norm_tone not in VALID_TONES:
            norm_tone = "magazine"

        norm_length = str(length or "standard").strip().lower()
        if norm_length not in VALID_LENGTHS:
            norm_length = "standard"

        len_cfg = LENGTH_CONFIG[norm_length]
        target_sec_count = int(len_cfg["section_count"])

        return {
            "norm_mode": norm_mode,
            "ctx_pkt": ctx_pkt,
            "effective_allow_scores": effective_allow_scores,
            "sheet": sheet,
            "norm_sport": norm_sport,
            "clean_topic": clean_topic,
            "resolved_category": resolved_category,
            "clean_facts": clean_facts,
            "clean_verified": clean_verified,
            "clean_tactical": clean_tactical,
            "effective_topic_intent": effective_topic_intent,
            "lookup_fact_lines": lookup_fact_lines,
            "lookup_corpus_bits": lookup_corpus_bits,
            "source_corpus_for_lock": source_corpus_for_lock,
            "effective_mandatory_points": effective_mandatory_points,
            "effective_must_include": effective_must_include,
            "effective_avoid_points": effective_avoid_points,
            "effective_editorial_angle": effective_editorial_angle,
            "effective_temporal_focus": effective_temporal_focus,
            "effective_freeform_mode": effective_freeform_mode,
            "is_pro_match": is_pro_match,
            "persona_context_packet": persona_context_packet,
            "system_prompt_effective": system_prompt_effective,
            "match_tel_for_check": match_tel_for_check,
            "norm_tone": norm_tone,
            "norm_length": norm_length,
            "len_cfg": len_cfg,
            "target_sec_count": target_sec_count,
        }

    async def generate_outline_only(
        self,
        *,
        mode: str = "AI_TOPIC",
        sport_type: str = "Bóng đá",
        category: Optional[str] = None,
        topic: str = "",
        fact_bullets: Optional[List[str]] = None,
        verified_facts: Optional[Union[List[str], str]] = None,
        tone: str = "magazine",
        length: str = "standard",
        model_override: Optional[str] = None,
        effective_focus_keyword: Optional[str] = None,
        lsi_keywords: Optional[Sequence[str]] = None,
        editorial_mode: Optional[str] = None,
        typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
        tactical_facts: Optional[Sequence[str]] = None,
        editorial_context_packet: Optional[Dict[str, Any]] = None,
        allow_score_claims: Optional[bool] = None,
        must_include: Optional[Any] = None,
        avoid_points: Optional[Any] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        freeform_mode: Optional[bool] = None,
        deep_reasoning: bool = False,
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Chỉ chạy bước lập dàn ý (Step 4a, ~6–12s, 0 sinh nội dung body) để Admin duyệt/sửa trước khi viết bài.
        """
        t0 = time.perf_counter()
        prep = self._prepare_editorial_context(
            mode=mode,
            sport_type=sport_type,
            topic=topic,
            fact_bullets=fact_bullets,
            verified_facts=verified_facts,
            category=category,
            tone=tone,
            length=length,
            editorial_mode=editorial_mode,
            tactical_facts=tactical_facts,
            editorial_context_packet=editorial_context_packet,
            allow_score_claims=allow_score_claims,
            must_include=must_include,
            avoid_points=avoid_points,
            editorial_angle=editorial_angle,
            temporal_focus=temporal_focus,
            freeform_mode=freeform_mode,
        )
        norm_mode = prep["norm_mode"]
        norm_sport = prep["norm_sport"]
        clean_topic = prep["clean_topic"]
        resolved_category = prep["resolved_category"]
        clean_facts = prep["clean_facts"]
        clean_verified = prep["clean_verified"]
        clean_tactical = prep["clean_tactical"]
        effective_topic_intent = prep["effective_topic_intent"]
        lookup_fact_lines = prep["lookup_fact_lines"]
        source_corpus_for_lock = prep["source_corpus_for_lock"]
        effective_must_include = prep["effective_must_include"]
        effective_avoid_points = prep["effective_avoid_points"]
        effective_editorial_angle = prep["effective_editorial_angle"]
        effective_temporal_focus = prep["effective_temporal_focus"]
        effective_freeform_mode = bool(prep.get("effective_freeform_mode", False))
        is_pro_match = prep["is_pro_match"]
        persona_context_packet = prep["persona_context_packet"]
        system_prompt_effective = prep["system_prompt_effective"]
        effective_allow_scores = prep["effective_allow_scores"]
        match_tel_for_check = prep["match_tel_for_check"]
        norm_tone = prep["norm_tone"]
        norm_length = prep["norm_length"]
        target_sec_count = prep["target_sec_count"]

        target_model, keep_alive = await self._resolve_editorial_model(model_override)
        report_progress(request_id, {"stage": "OUTLINE", "section_index": 0, "total_sections": target_sec_count})

        outline_res: Optional[Dict[str, Any]] = None
        outline_feedback: Optional[List[str]] = None
        for attempt in range(2):
            cand_out = await self.generate_outline(
                mode=norm_mode,
                sport_type=norm_sport,
                category=resolved_category,
                topic=clean_topic,
                fact_bullets=clean_facts,
                verified_facts=clean_verified,
                tactical_facts=clean_tactical,
                lookup_fact_lines=lookup_fact_lines,
                tone=norm_tone,
                length=norm_length,
                target_model=target_model,
                keep_alive=keep_alive,
                system_prompt_effective=system_prompt_effective,
                effective_focus_keyword=effective_focus_keyword,
                lsi_keywords=lsi_keywords,
                editorial_mode=editorial_mode,
                editorial_context_packet=persona_context_packet,
                allow_score_claims=effective_allow_scores,
                corrective_feedback=outline_feedback,
                attempt_idx=attempt,
                must_include=effective_must_include,
                avoid_points=effective_avoid_points,
                editorial_angle=effective_editorial_angle,
                temporal_focus=effective_temporal_focus,
                freeform_mode=effective_freeform_mode,
                deep_reasoning=bool(deep_reasoning),
            )
            if cand_out.get("ok") and "single_shot_payload" in cand_out:
                norm_single = _normalize_article_payload(cand_out["single_shot_payload"])
                if norm_single:
                    outline_res = {
                        "ok": True,
                        "title": norm_single.get("title") or clean_topic[:66],
                        "summary_bullets": list(norm_single.get("summary_bullets") or []),
                        "outline": [
                            {"heading": str(s.get("heading") or ""), "key_points": []}
                            for s in (norm_single.get("sections") or [])[:target_sec_count]
                            if str(s.get("heading") or "").strip()
                        ],
                    }
                    break
            if cand_out.get("ok"):
                outline_res = cand_out
                break
            outline_feedback = [str(cand_out.get("error") or "Không thể lập dàn ý bằng AI Local.")]
            if cand_out.get("raw_is_none") and attempt >= 0:
                # If Ollama failed cleanly on offline/unreachable, skip extra wait in outline-only mode
                break
            if attempt == 0 and self.section_yield_seconds > 0:
                await asyncio.sleep(self.section_yield_seconds)

        used_fallback = False
        ai_model_used = target_model
        if outline_res is None:
            used_fallback = True
            ai_model_used = "deterministic-editorial-fallback"
            dyn_h2_res = [] if effective_freeform_mode else [
                _clean_text(h) for h in ((persona_context_packet.get("dynamic_h2_outline") or [])) if _clean_text(h)
            ]
            fb_items = self._build_default_outline_headings(
                topic_intent=effective_topic_intent,
                sport_type=norm_sport,
                topic=clean_topic,
                target_count=target_sec_count,
                dynamic_h2_outline=dyn_h2_res,
                is_pro_match=is_pro_match,
                freeform_mode=effective_freeform_mode,
            )
            fb_title = clean_topic[:68]
            if effective_allow_scores is True and match_tel_for_check is not None:
                _, v_lead = _format_verified_match_recap_lines(match_tel_for_check)
                ht_r = _clean_text(match_tel_for_check.get("home_team"))
                at_r = _clean_text(match_tel_for_check.get("away_team"))
                hs_r = match_tel_for_check.get("home_score")
                as_r = match_tel_for_check.get("away_score")
                if ht_r and at_r and hs_r is not None and as_r is not None:
                    fb_title = f"{ht_r} {hs_r}-{as_r} {at_r}: Bước ngoặt định đoạt trận cầu"
                fb_bullets = [v_lead] if v_lead else []
            else:
                fb_bullets = list(lookup_fact_lines[:2] or clean_facts[:2])
            outline_res = {
                "ok": True,
                "title": fb_title,
                "summary_bullets": fb_bullets,
                "outline": fb_items,
            }

        def _polish_line(raw_s: str, *, is_heading: bool) -> str:
            cleaned = _strip_prompt_leak_tokens(
                _clean_text_cliches_and_typos(
                    str(raw_s or ""),
                    typo_corrections=typo_corrections,
                    preserve_paragraphs=False,
                ),
                is_heading=is_heading,
            )
            if effective_allow_scores is False and cleaned:
                cleaned = _strip_fabricated_scores_and_minutes(cleaned, source_corpus_for_lock, preserve_paragraphs=False)
            if effective_topic_intent in ("MATCH_RECAP", "LAST_RESULT") and cleaned:
                cleaned = _fix_match_recap_future_tense(cleaned)
            return _clean_text(cleaned)

        out_title = _compress_headline_cleanly(
            _polish_line(str(outline_res.get("title") or clean_topic[:68]), is_heading=True) or clean_topic[:68],
            focus_keyword=effective_focus_keyword,
            match_telemetry=match_tel_for_check if effective_allow_scores is True else None,
            topic_intent=effective_topic_intent,
            max_len=66,
        )
        out_bullets = [
            _ensure_complete_vietnamese_sentence(_polish_line(b, is_heading=False), norm_sport, is_court_tip=False)
            for b in (outline_res.get("summary_bullets") or [])
            if _polish_line(b, is_heading=False)
        ][:3]
        all_pad = clean_facts + clean_verified + clean_tactical
        while len(out_bullets) < 3:
            if all_pad and len(out_bullets) < len(all_pad):
                out_bullets.append(
                    _ensure_complete_vietnamese_sentence(all_pad[len(out_bullets)], norm_sport, is_court_tip=False)
                )
            elif effective_topic_intent == "CLUB_STORY":
                out_bullets.append("Bản sắc lối chơi, dấu ấn lịch sử và sức sống người hâm mộ làm nên sức hút của câu lạc bộ.")
            elif effective_topic_intent == "GENERAL_EDITORIAL" or effective_freeform_mode:
                out_bullets.append("Bức tranh toàn cảnh với những góc nhìn thực tiễn, giàu chiều sâu xoay quanh chủ đề bài viết.")
            else:
                out_bullets.append(f"Góc nhìn chuyên môn thiết thực dành cho cộng đồng {norm_sport} tại SPORTY.")

        clean_outline: List[Dict[str, Any]] = []
        for item in (outline_res.get("outline") or [])[:target_sec_count]:
            if not isinstance(item, dict):
                continue
            hd = _polish_line(str(item.get("heading") or ""), is_heading=True)
            if not hd:
                continue
            kps = [
                _polish_line(str(kp), is_heading=False)
                for kp in (item.get("key_points") or [])
                if _polish_line(str(kp), is_heading=False)
            ][:3]
            clean_outline.append({"heading": hd, "key_points": kps})

        report_progress(
            request_id,
            {
                "stage": "DONE",
                "section_index": len(clean_outline),
                "total_sections": len(clean_outline) or target_sec_count,
                "partial_title": out_title,
                "partial_summary_bullets": list(out_bullets),
                "partial_sections": [],
            },
        )
        eff_kw_str = str(effective_focus_keyword or "").strip()
        return {
            "ok": len(clean_outline) >= 2,
            "title": out_title,
            "summary_bullets": out_bullets,
            "outline": clean_outline,
            "sport_type": norm_sport,
            "category": resolved_category,
            "topic_intent": effective_topic_intent,
            "editorial_angle": effective_editorial_angle,
            "temporal_focus": effective_temporal_focus,
            "freeform_mode": effective_freeform_mode,
            "deep_reasoning": bool(deep_reasoning),
            "focus_keyword": eff_kw_str,
            "effective_focus_keyword": eff_kw_str,
            "ai_model_used": ai_model_used,
            "used_fallback": used_fallback,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        }

    async def generate_article(
        self,
        *,
        mode: str,
        sport_type: str,
        topic: str,
        fact_bullets: Optional[List[str]] = None,
        verified_facts: Optional[Union[List[str], str]] = None,
        fact_sheet: Optional[Dict[str, Any]] = None,
        category: Optional[str] = None,
        recent_articles: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
        recent_fingerprints: Optional[Sequence[Union[str, Dict[str, Any]]]] = None,
        min_auto_publish_score: int = 85,
        tone: str = "magazine",
        length: str = "standard",
        model_override: Optional[str] = None,
        cta_url: Optional[str] = None,
        cta_label: Optional[str] = None,
        allow_deterministic_fallback: bool = True,
        effective_focus_keyword: Optional[str] = None,
        lsi_keywords: Optional[Sequence[str]] = None,
        editorial_mode: Optional[str] = None,
        typo_corrections: Optional[Sequence[Dict[str, str]]] = None,
        tactical_facts: Optional[Sequence[str]] = None,
        editorial_context_packet: Optional[Dict[str, Any]] = None,
        allow_score_claims: Optional[bool] = None,
        custom_outline: Optional[Any] = None,
        custom_title: Optional[str] = None,
        custom_summary_bullets: Optional[Any] = None,
        must_include: Optional[Any] = None,
        avoid_points: Optional[Any] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        freeform_mode: Optional[bool] = None,
        deep_reasoning: bool = False,
        request_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        prep = self._prepare_editorial_context(
            mode=mode,
            sport_type=sport_type,
            topic=topic,
            fact_bullets=fact_bullets,
            verified_facts=verified_facts,
            fact_sheet=fact_sheet,
            category=category,
            tone=tone,
            length=length,
            editorial_mode=editorial_mode,
            tactical_facts=tactical_facts,
            editorial_context_packet=editorial_context_packet,
            allow_score_claims=allow_score_claims,
            must_include=must_include,
            avoid_points=avoid_points,
            editorial_angle=editorial_angle,
            temporal_focus=temporal_focus,
            freeform_mode=freeform_mode,
        )
        norm_mode = prep["norm_mode"]
        ctx_pkt = prep["ctx_pkt"]
        effective_allow_scores = prep["effective_allow_scores"]
        sheet = prep["sheet"]
        norm_sport = prep["norm_sport"]
        clean_topic = prep["clean_topic"]
        resolved_category = prep["resolved_category"]
        clean_facts = prep["clean_facts"]
        clean_verified = prep["clean_verified"]
        clean_tactical = prep["clean_tactical"]
        effective_topic_intent = prep["effective_topic_intent"]
        lookup_fact_lines = prep["lookup_fact_lines"]
        lookup_corpus_bits = prep["lookup_corpus_bits"]
        source_corpus_for_lock = prep["source_corpus_for_lock"]
        effective_mandatory_points = prep["effective_mandatory_points"]
        effective_must_include = prep["effective_must_include"]
        effective_avoid_points = prep["effective_avoid_points"]
        effective_editorial_angle = prep["effective_editorial_angle"]
        effective_temporal_focus = prep["effective_temporal_focus"]
        effective_freeform_mode = bool(prep.get("effective_freeform_mode", False))
        is_pro_match = prep["is_pro_match"]
        persona_context_packet = prep["persona_context_packet"]
        system_prompt_effective = prep["system_prompt_effective"]
        match_tel_for_check = prep["match_tel_for_check"]
        norm_tone = prep["norm_tone"]
        norm_length = prep["norm_length"]
        len_cfg = prep["len_cfg"]

        normalized_custom_outline = _normalize_custom_outline(custom_outline)
        has_custom_outline = len(normalized_custom_outline) >= 2
        clean_custom_title = _clean_text(custom_title)
        clean_custom_bullets = _normalize_custom_summary_bullets(custom_summary_bullets)
        target_sec_count = len(normalized_custom_outline) if has_custom_outline else prep["target_sec_count"]
        target_model, keep_alive = await self._resolve_editorial_model(model_override)

        chosen_article: Optional[Dict[str, Any]] = None
        chosen_gate: Optional[Dict[str, Any]] = None
        chosen_citation_err_count: int = 999
        last_failure_reasons: List[str] = []
        used_fallback = False
        used_single_shot_compat = False
        ai_model_used = target_model

        # =====================================================================
        # STAGE 4 SECTION-BY-SECTION GENERATION PIPELINE
        # 1) generate_outline (skipped if Admin already locked custom_outline + title + bullets)
        # 2) generate_section(i) -> 3) generate_court_tip
        # Polite GPU Lock: release _article_gen_lock + await asyncio.sleep(1.5) between EVERY Ollama call!
        # (Also cleanly preserves single-shot mock-client retry contract for unit tests.)
        # =====================================================================
        outline_res: Optional[Dict[str, Any]] = None
        if has_custom_outline and clean_custom_title and clean_custom_bullets:
            outline_res = {
                "ok": True,
                "title": clean_custom_title,
                "summary_bullets": clean_custom_bullets,
                "outline": [dict(x) for x in normalized_custom_outline],
            }
        else:
            report_progress(request_id, {"stage": "OUTLINE", "section_index": 0, "total_sections": target_sec_count})
            outline_feedback: Optional[List[str]] = None
            max_outline_attempts = 3

            # If outline JSON was malformed/truncated while Ollama IS reachable (non-None on some attempt or reachable ping),
            # synthesize clean outline headings from packet.dynamic_h2_outline and still run Ollama generate_section!
            # (Preserve deterministic fallback when Ollama itself returned None on every attempt / offline.)
            any_outline_non_none = False
            for attempt in range(max_outline_attempts):
                cand_out = await self.generate_outline(
                    mode=norm_mode,
                    sport_type=norm_sport,
                    category=resolved_category,
                    topic=clean_topic,
                    fact_bullets=clean_facts,
                    verified_facts=clean_verified,
                    tactical_facts=clean_tactical,
                    lookup_fact_lines=lookup_fact_lines,
                    tone=norm_tone,
                    length=norm_length,
                    target_model=target_model,
                    keep_alive=keep_alive,
                    system_prompt_effective=system_prompt_effective,
                    effective_focus_keyword=effective_focus_keyword,
                    lsi_keywords=lsi_keywords,
                    editorial_mode=editorial_mode,
                    editorial_context_packet=persona_context_packet,
                    allow_score_claims=effective_allow_scores,
                    corrective_feedback=outline_feedback,
                    attempt_idx=attempt,
                    must_include=effective_must_include,
                    avoid_points=effective_avoid_points,
                    custom_outline_items=normalized_custom_outline if has_custom_outline else None,
                    editorial_angle=effective_editorial_angle,
                    temporal_focus=effective_temporal_focus,
                    freeform_mode=effective_freeform_mode,
                    deep_reasoning=bool(deep_reasoning),
                )
                if not cand_out.get("raw_is_none"):
                    any_outline_non_none = True

                # Single-shot full-article mock path (preserves test_local_ai_article_generator retry/lock contract)
                if cand_out.get("ok") and "single_shot_payload" in cand_out:
                    used_single_shot_compat = True
                    normalized = _normalize_article_payload(cand_out["single_shot_payload"])
                    if not normalized:
                        last_failure_reasons = ["Ollama không trả về JSON hợp lệ theo schema bài báo."]
                        outline_feedback = last_failure_reasons
                        if attempt < max_outline_attempts - 1:
                            await asyncio.sleep(self.retry_yield_seconds)
                        continue
                    normalized["sport_type"] = norm_sport
                    normalized = _post_clean_generated_article(
                        normalized,
                        sport_type=norm_sport,
                        typo_corrections=typo_corrections,
                        strip_chatbot_leakage=False,
                        repair_dangling=False,
                        allow_score_claims=effective_allow_scores,
                        source_corpus=source_corpus_for_lock,
                    )
                    gate = evaluate_article_quality_gate(
                        normalized,
                        mode=norm_mode,
                        topic=clean_topic,
                        fact_bullets=clean_facts + lookup_corpus_bits,
                        verified_facts=clean_verified + clean_tactical,
                        fact_sheet=sheet,
                        recent_articles=recent_articles,
                        recent_fingerprints=recent_fingerprints,
                        min_auto_publish_score=min_auto_publish_score,
                        length=norm_length,
                    )
                    fabricated_score_hits: List[str] = []
                    missing_match_citations: List[str] = []
                    if effective_allow_scores is False:
                        draft_blob = "\n".join(
                            [str(normalized.get("title") or "")]
                            + [str(b) for b in (normalized.get("summary_bullets") or [])]
                            + [f"{s.get('heading', '')} {s.get('body', '')}" for s in (normalized.get("sections") or [])]
                            + [str(normalized.get("court_tip") or "")]
                        )
                        fabricated_score_hits = _detect_fabricated_scores_or_minutes(draft_blob, source_corpus_for_lock)
                    elif effective_allow_scores is True and match_tel_for_check is not None:
                        missing_match_citations = _validate_required_match_citations(normalized, match_tel_for_check)

                    cur_cite_errs = len(fabricated_score_hits) + len(missing_match_citations)
                    if gate["passed"]:
                        if (
                            chosen_gate is None
                            or cur_cite_errs < chosen_citation_err_count
                            or (cur_cite_errs == chosen_citation_err_count and gate["quality_score"] > chosen_gate["quality_score"])
                        ):
                            chosen_article = normalized
                            chosen_gate = gate
                            chosen_citation_err_count = cur_cite_errs
                    if gate["auto_publish_eligible"] and not fabricated_score_hits and not missing_match_citations:
                        chosen_article = normalized
                        chosen_gate = gate
                        chosen_citation_err_count = 0
                        break
                    feedback = list(gate["hard_errors"])
                    if fabricated_score_hits:
                        feedback.append(f"Xóa NGAY tỷ số/mốc phút tự bịa ({', '.join(fabricated_score_hits[:4])}).")
                    if missing_match_citations:
                        feedback.extend(missing_match_citations[:3])
                    outline_feedback = feedback or ["Sửa lỗi vi phạm cổng kiểm duyệt."]
                    last_failure_reasons = list(outline_feedback)
                    if attempt < max_outline_attempts - 1:
                        await asyncio.sleep(self.retry_yield_seconds)
                    continue

                if cand_out.get("ok"):
                    outline_res = cand_out
                    break

                last_failure_reasons = [str(cand_out.get("error") or "Không thể lập dàn ý bằng AI Local.")]
                outline_feedback = list(last_failure_reasons)
                if cand_out.get("raw_is_none") and attempt >= 1:
                    break
                if attempt < max_outline_attempts - 1:
                    await asyncio.sleep(self.section_yield_seconds)

            if outline_res is None and chosen_article is None and not used_single_shot_compat and any_outline_non_none:
                # Ollama IS alive but outline JSON still failed validation: build clean deterministic outline and run Ollama sections!
                dyn_h2_res = [] if effective_freeform_mode else [
                    _clean_text(h) for h in ((persona_context_packet.get("dynamic_h2_outline") or [])) if _clean_text(h)
                ]
                fallback_outline_items = (
                    [dict(x) for x in normalized_custom_outline]
                    if has_custom_outline
                    else self._build_default_outline_headings(
                        topic_intent=effective_topic_intent,
                        sport_type=norm_sport,
                        topic=clean_topic,
                        target_count=target_sec_count,
                        dynamic_h2_outline=dyn_h2_res,
                        is_pro_match=is_pro_match,
                        freeform_mode=effective_freeform_mode,
                    )
                )
                rescued_title = clean_custom_title or clean_topic[:66]
                if not clean_custom_title and effective_allow_scores is True and match_tel_for_check is not None:
                    _, v_lead = _format_verified_match_recap_lines(match_tel_for_check)
                    ht_r = _clean_text(match_tel_for_check.get("home_team"))
                    at_r = _clean_text(match_tel_for_check.get("away_team"))
                    hs_r = match_tel_for_check.get("home_score")
                    as_r = match_tel_for_check.get("away_score")
                    if ht_r and at_r and hs_r is not None and as_r is not None:
                        rescued_title = f"{ht_r} {hs_r}-{as_r} {at_r}: Bước ngoặt định đoạt trận cầu"
                    rescued_bullets = clean_custom_bullets or ([v_lead] if v_lead else [])
                else:
                    rescued_bullets = clean_custom_bullets or list(lookup_fact_lines[:2] or clean_facts[:2])
                outline_res = {
                    "ok": True,
                    "title": rescued_title,
                    "summary_bullets": rescued_bullets,
                    "outline": fallback_outline_items,
                }

            if outline_res is not None and has_custom_outline:
                outline_res["outline"] = [dict(x) for x in normalized_custom_outline]
                if clean_custom_title:
                    outline_res["title"] = clean_custom_title
                if clean_custom_bullets:
                    outline_res["summary_bullets"] = list(clean_custom_bullets)

        # Proceed with section-by-section synthesis when outline succeeded
        if outline_res is not None and chosen_article is None:
            out_title = _clean_text(outline_res.get("title"))
            out_bullets = [
                _ensure_complete_vietnamese_sentence(b, norm_sport, is_court_tip=False)
                for b in (outline_res.get("summary_bullets") or [])
                if _clean_text(b)
            ][:3]
            all_src_facts_for_pad = clean_facts + clean_verified + clean_tactical
            while len(out_bullets) < 3:
                if all_src_facts_for_pad and len(out_bullets) < len(all_src_facts_for_pad):
                    out_bullets.append(
                        _ensure_complete_vietnamese_sentence(all_src_facts_for_pad[len(out_bullets)], norm_sport, is_court_tip=False)
                    )
                elif effective_topic_intent == "CLUB_STORY":
                    out_bullets.append("Bản sắc lối chơi, dấu ấn lịch sử và sức sống người hâm mộ tạo nên sức hút của câu lạc bộ.")
                elif effective_topic_intent == "GENERAL_EDITORIAL" or effective_freeform_mode:
                    out_bullets.append("Bức tranh toàn cảnh với những góc nhìn thực tiễn, giàu chiều sâu xoay quanh chủ đề bài viết.")
                else:
                    out_bullets.append(f"Góc nhìn chuyên môn thiết thực dành cho cộng đồng {norm_sport} tại SPORTY.")

            outline_items: List[Dict[str, Any]] = (
                [dict(x) for x in normalized_custom_outline]
                if has_custom_outline
                else list(outline_res.get("outline") or [])
            )
            total_sec = len(outline_items)
            report_progress(
                request_id,
                {
                    "stage": "OUTLINE",
                    "section_index": 0,
                    "total_sections": total_sec,
                    "partial_title": out_title,
                    "partial_summary_bullets": list(out_bullets),
                    "partial_sections": [],
                },
            )

            # Distribute facts across sections: separate locked query/source facts from supporting background RAG facts
            def _facts_for_section(s_i: int) -> Tuple[List[str], List[str]]:
                locked_bucket: List[str] = []
                bg_bucket: List[str] = []
                if s_i == 0:
                    locked_bucket.extend(lookup_fact_lines[:4])
                    locked_bucket.extend(clean_facts[:4])
                    if effective_allow_scores is True and match_tel_for_check is not None:
                        recap_l, _ = _format_verified_match_recap_lines(match_tel_for_check)
                        locked_bucket.extend(recap_l)
                    bg_bucket.extend(clean_tactical[:2])
                elif s_i == 1:
                    if effective_allow_scores is True and match_tel_for_check is not None:
                        recap_l, _ = _format_verified_match_recap_lines(match_tel_for_check)
                        locked_bucket.extend(recap_l)
                    locked_bucket.extend(clean_facts[2:6] or clean_facts[:3])
                    locked_bucket.extend(clean_verified[:3])
                    if lookup_fact_lines:
                        locked_bucket.append(lookup_fact_lines[0])
                    if ctx_pkt and ctx_pkt.get("narrative_insight"):
                        bg_bucket.append(str(ctx_pkt["narrative_insight"])[:220])
                    if ctx_pkt and ctx_pkt.get("turning_point"):
                        bg_bucket.append(f"Bước ngoặt: {ctx_pkt['turning_point']}")
                    bg_bucket.extend(clean_tactical[:3])
                elif s_i == total_sec - 1:
                    locked_bucket.extend(clean_verified[-2:] if clean_verified else [])
                    if lookup_fact_lines:
                        locked_bucket.append(lookup_fact_lines[0])
                    if not locked_bucket and clean_facts:
                        locked_bucket.extend(clean_facts[-2:])
                    bg_bucket.extend(clean_tactical[-3:] if clean_tactical else [])
                else:
                    locked_bucket.extend(clean_verified[:3])
                    if lookup_fact_lines:
                        locked_bucket.append(lookup_fact_lines[0])
                    if not locked_bucket and clean_facts:
                        locked_bucket.extend(clean_facts[:3])
                    bg_bucket.extend(clean_tactical[:4])

                if effective_freeform_mode:
                    bg_bucket = []

                seen_b: Set[str] = set()

                def _dedup_bucket(items: List[str], limit: int) -> List[str]:
                    out_list: List[str] = []
                    for item_f in items:
                        cf = _clean_text(item_f)[:240]
                        nf = _strip_accents_lower(cf)
                        if cf and nf not in seen_b:
                            seen_b.add(nf)
                            out_list.append(cf)
                            if len(out_list) >= limit:
                                break
                    return out_list

                return _dedup_bucket(locked_bucket, 5), _dedup_bucket(bg_bucket, 4)

            built_sections: List[Dict[str, str]] = []
            prev_summaries: List[str] = []
            prior_body_sents: List[str] = []

            for s_idx, sec_plan in enumerate(outline_items):
                # Polite GPU lock release + short yield between EVERY Ollama call
                if self.section_yield_seconds > 0:
                    await asyncio.sleep(self.section_yield_seconds)
                report_progress(
                    request_id,
                    {"stage": "SECTION", "section_index": s_idx + 1, "total_sections": total_sec},
                )
                sec_locked, sec_bg = _facts_for_section(s_idx)
                sec_mem, anti_reps = _extract_section_memory_and_repeats(
                    out_title,
                    out_bullets,
                    built_sections,
                    focus_keyword=effective_focus_keyword,
                    locked_corpus=source_corpus_for_lock,
                )
                sec_out = await self.generate_section(
                    section_index=s_idx,
                    total_sections=total_sec,
                    section_item=sec_plan,
                    article_title=out_title,
                    summary_bullets=out_bullets if s_idx < 2 else out_bullets[:1],
                    prev_summaries=prev_summaries,
                    section_facts=sec_locked,
                    background_facts=sec_bg,
                    sport_type=norm_sport,
                    category=resolved_category,
                    tone=norm_tone,
                    length=norm_length,
                    target_model=target_model,
                    keep_alive=keep_alive,
                    persona_context_packet=persona_context_packet,
                    editorial_angle=effective_editorial_angle,
                    temporal_focus=effective_temporal_focus,
                    section_memory=sec_mem,
                    anti_repeat_phrases=anti_reps,
                    effective_focus_keyword=effective_focus_keyword,
                    lsi_keywords=lsi_keywords,
                    allow_score_claims=effective_allow_scores,
                    source_corpus_for_lock=source_corpus_for_lock,
                    typo_corrections=typo_corrections,
                    prior_body_sentences=prior_body_sents,
                    used_headings=[bs["heading"] for bs in built_sections],
                    must_include=effective_must_include,
                    avoid_points=effective_avoid_points,
                    preserve_custom_heading=has_custom_outline,
                    freeform_mode=effective_freeform_mode,
                )
                built_sections.append(sec_out)
                report_progress(
                    request_id,
                    {
                        "stage": "SECTION",
                        "section_index": s_idx + 1,
                        "total_sections": total_sec,
                        "partial_title": out_title,
                        "partial_summary_bullets": list(out_bullets),
                        "partial_sections": [
                            {"heading": str(bs.get("heading") or ""), "body": str(bs.get("body") or "")}
                            for bs in built_sections
                            if isinstance(bs, dict)
                        ],
                    },
                )
                sec_body_txt = sec_out.get("body") or ""
                if sec_body_txt:
                    sec_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", sec_body_txt.replace("\n\n", " ")) if s.strip()]
                    prior_body_sents.extend(sec_sents)
                    first_s = sec_sents[0] if sec_sents else sec_body_txt[:120]
                    one_liner = " ".join(first_s.split()[:22])
                    prev_summaries.append(f"Mục {s_idx + 1} ({sec_out['heading']}): {one_liner}")

            # Step 4c: Generate tailored 22-45 word court_tip (unified num_ctx=2560 + anti-repeat)
            if self.section_yield_seconds > 0:
                await asyncio.sleep(self.section_yield_seconds)
            report_progress(
                request_id,
                {"stage": "COURT_TIP", "section_index": total_sec, "total_sections": total_sec},
            )
            _, final_anti_reps = _extract_section_memory_and_repeats(
                out_title,
                out_bullets,
                built_sections,
                focus_keyword=effective_focus_keyword,
                locked_corpus=source_corpus_for_lock,
            )
            gen_tip = await self.generate_court_tip(
                article_title=out_title,
                sport_type=norm_sport,
                topic=clean_topic,
                target_model=target_model,
                keep_alive=keep_alive,
                allow_score_claims=effective_allow_scores,
                source_corpus_for_lock=source_corpus_for_lock,
                typo_corrections=typo_corrections,
                avoid_points=effective_avoid_points,
                anti_repeat_phrases=final_anti_reps,
                topic_intent=effective_topic_intent,
                freeform_mode=effective_freeform_mode,
            )

            non_empty_secs = [s for s in built_sections if _clean_multiline_body(s.get("body"))]
            if len(non_empty_secs) >= 2:
                chosen_article = {
                    "title": out_title,
                    "sport_type": norm_sport,
                    "summary_bullets": out_bullets,
                    "sections": built_sections,
                    "court_tip": gen_tip,
                    "practical_tip": gen_tip,
                }
            else:
                last_failure_reasons.append("Các mục H2 sinh ra bị trống hoặc không hợp lệ.")

        if chosen_article is None:
            if not allow_deterministic_fallback:
                report_progress(request_id, {"stage": "DONE", "section_index": 0, "total_sections": target_sec_count})
                reason = "; ".join(last_failure_reasons) or "Ollama local đang offline hoặc không thể sinh bài đạt chuẩn."
                raise RuntimeError(f"Không thể sáng tác bài báo bằng AI Local: {reason}")

            used_fallback = True
            ai_model_used = "deterministic-editorial-fallback"
            chosen_article = _synthesize_deterministic_fallback(
                mode=norm_mode,
                sport_type=norm_sport,
                topic=clean_topic,
                fact_bullets=clean_facts + clean_verified + clean_tactical,
                tone=norm_tone,
            )
            chosen_article["sport_type"] = norm_sport
            chosen_article = _post_clean_generated_article(
                chosen_article,
                sport_type=norm_sport,
                typo_corrections=typo_corrections,
                allow_score_claims=effective_allow_scores,
                source_corpus=source_corpus_for_lock,
            )
            chosen_gate = evaluate_article_quality_gate(
                chosen_article,
                mode=norm_mode,
                topic=clean_topic,
                fact_bullets=clean_facts + lookup_corpus_bits,
                verified_facts=clean_verified + clean_tactical,
                fact_sheet=sheet,
                recent_articles=recent_articles,
                recent_fingerprints=recent_fingerprints,
                min_auto_publish_score=min_auto_publish_score,
                length="short",
            )
            fallback_warn = (
                "Bài viết được tạo bằng khung biên tập dự phòng cục bộ do Ollama tạm bận/offline hoặc chưa đạt cổng kiểm duyệt — "
                "cần Admin rà soát hoặc bấm sinh lại bằng AI Local."
            )
            chosen_gate["warnings"] = [fallback_warn] + [
                w for w in chosen_gate.get("warnings", []) if w != fallback_warn
            ]
            chosen_gate["quality_warnings"] = list(chosen_gate["warnings"])
            chosen_gate["quality_score"] = min(80, int(chosen_gate.get("quality_score", 80)))
            chosen_gate["auto_publish_eligible"] = False
            chosen_gate["recommended_status"] = "NEEDS_REVIEW"

        # Final deterministic polish guaranteeing 0 typos, 0 banned clichés, 0 prompt-leaks,
        # 0 fabricated scores (when locked), verified match facts preserved (without Sapo-into-H2 copy!), and complete sentences
        chosen_article = _post_clean_generated_article(
            chosen_article,
            sport_type=norm_sport,
            typo_corrections=typo_corrections,
            allow_score_claims=effective_allow_scores,
            source_corpus=source_corpus_for_lock,
            topic_intent=effective_topic_intent,
            focus_keyword=effective_focus_keyword,
            match_telemetry=match_tel_for_check,
            freeform_mode=effective_freeform_mode,
        )
        if effective_allow_scores is True and match_tel_for_check is not None:
            chosen_article = _ensure_verified_match_facts_present(chosen_article, match_tel_for_check)
        if not used_fallback:
            chosen_article = _diversify_overused_ngrams(
                chosen_article,
                focus_keyword=effective_focus_keyword,
                locked_corpus="",
            )

        # =====================================================================
        # STAGE 4 AUDIT + AUTOMATIC WEAK/OFFENDING SECTION REWRITE (MAX 1 PASS PER SECTION, GPU-POLITE)
        # =====================================================================
        report_progress(
            request_id,
            {
                "stage": "AUDIT",
                "section_index": len(chosen_article.get("sections") or []),
                "total_sections": len(chosen_article.get("sections") or []) or target_sec_count,
                "partial_title": str(chosen_article.get("title") or ""),
                "partial_summary_bullets": list(chosen_article.get("summary_bullets") or []),
                "partial_sections": chosen_article.get("sections") or [],
            },
        )
        if not used_fallback and isinstance(chosen_article.get("sections"), list) and chosen_article["sections"]:
            try:
                from app.extensions.google_news_and_spell_auditor import (
                    apply_deterministic_audit_fixes as _apply_det_fixes,
                    audit_article_fast_cpu as _audit_fast_cpu,
                )

                heal_locked_str = "\n".join(clean_facts + clean_verified)
                pre_heal_audit = _audit_fast_cpu(
                    title=_clean_text(chosen_article.get("title")),
                    sport_type=norm_sport,
                    category=resolved_category,
                    summary_bullets=chosen_article.get("summary_bullets") or [],
                    sections=chosen_article.get("sections") or [],
                    court_tip=_clean_text(chosen_article.get("court_tip") or ""),
                    locked_facts=heal_locked_str,
                    recent_articles=recent_articles if isinstance(recent_articles, list) else None,
                    focus_keyword=effective_focus_keyword,
                    prompt=clean_topic,
                    min_pass_score=min_auto_publish_score,
                    match_facts=match_tel_for_check,
                    context_packet=persona_context_packet,
                    mandatory_points=effective_mandatory_points or None,
                    topic_intent=effective_topic_intent,
                    allow_score_claims=effective_allow_scores,
                    length=norm_length,
                )
                pre_issues = pre_heal_audit.get("issues") or []
                sec_count = len(chosen_article["sections"])

                rewrite_reasons_by_idx: Dict[int, List[str]] = {}
                for s_i, sec_obj in enumerate(chosen_article["sections"]):
                    s_body_raw = _clean_multiline_body(sec_obj.get("body") or "")
                    s_wc = len(s_body_raw.split()) if s_body_raw else 0
                    s_paras = [p.strip() for p in re.split(r"\n{2,}", s_body_raw) if p.strip()] if s_body_raw else []
                    if s_wc == 0:
                        rewrite_reasons_by_idx.setdefault(s_i, []).append(
                            f"Mục H2 #{s_i + 1} đang bị trống sau khi gỡ câu sai sự thật — cần viết mới đầy đủ {len_cfg['section_words']} từ trong 2–3 đoạn văn."
                        )
                    elif (not used_single_shot_compat) and norm_length != "short" and (s_wc < 90 or len(s_paras) < 2):
                        rewrite_reasons_by_idx.setdefault(s_i, []).append(
                            f"Mục H2 #{s_i + 1} còn mỏng ({s_wc} từ, {len(s_paras)} đoạn) — bắt buộc mở rộng đạt {len_cfg['section_words']} từ và chia rõ 2–3 đoạn văn bằng \\n\\n."
                        )

                for iss in pre_issues:
                    s_idx_iss = iss.get("section_index")
                    if not (isinstance(s_idx_iss, int) and 0 <= s_idx_iss < sec_count):
                        continue
                    if iss.get("category") in ("FACT_CHECK", "SPELLING") and iss.get("severity") == "error":
                        rewrite_reasons_by_idx.setdefault(s_idx_iss, []).append(
                            str(iss.get("reason") or iss.get("badge_label") or "")
                        )
                    elif iss.get("sub_type") == "MISSING_MANDATORY_POINT":
                        rewrite_reasons_by_idx.setdefault(s_idx_iss, []).append(
                            str(iss.get("reason") or iss.get("badge_label") or "")
                        )

                for offending_idx in sorted(rewrite_reasons_by_idx.keys()):
                    heal_reasons = [r for r in rewrite_reasons_by_idx[offending_idx] if r][:3]
                    if not heal_reasons:
                        continue
                    # GPU lock is ALREADY released — politely yield 1.5s to Booking Chatbot before each surgical rewrite
                    if self.section_yield_seconds > 0:
                        await asyncio.sleep(self.section_yield_seconds)
                    target_sec = chosen_article["sections"][offending_idx]
                    old_body = _clean_multiline_body(target_sec.get("body") or "")
                    old_wc = len(old_body.split()) if old_body else 0
                    old_paras = len([p for p in re.split(r"\n{2,}", old_body) if p.strip()]) if old_body else 0
                    heal_instr = (
                        "Khắc phục triệt để các vấn đề biên tập sau trong duy nhất mục H2 này: "
                        + " ; ".join(heal_reasons)
                        + ". Tuyệt đối KHÔNG chép lại câu từ Sapo hay các mục H2 khác."
                    )
                    if effective_mandatory_points:
                        heal_instr += f" Trọng tâm bắt buộc: {', '.join(effective_mandatory_points)}."
                    healed = await self.rewrite_single_h2_section(
                        article_title=_clean_text(chosen_article.get("title")),
                        sport_type=norm_sport,
                        category=resolved_category,
                        section_index=offending_idx,
                        current_heading=str(target_sec.get("heading") or ""),
                        current_body=old_body,
                        editorial_instruction=heal_instr,
                        focus_keyword=effective_focus_keyword,
                        locked_facts=heal_locked_str,
                        summary_bullets=chosen_article.get("summary_bullets") or [],
                        sections=chosen_article.get("sections") or [],
                        court_tip=_clean_text(chosen_article.get("court_tip") or ""),
                        tone=norm_tone,
                        model_override=target_model,
                        match_facts=match_tel_for_check,
                        context_packet=persona_context_packet,
                        topic_intent=effective_topic_intent,
                        editorial_angle=effective_editorial_angle,
                        temporal_focus=effective_temporal_focus,
                        allow_score_claims=effective_allow_scores,
                        mandatory_points=effective_mandatory_points or None,
                        recent_articles=recent_articles if isinstance(recent_articles, list) else None,
                        min_pass_score=min_auto_publish_score,
                        target_words=int(len_cfg.get("section_target_words") or 150),
                        length=norm_length,
                    )
                    new_h = (
                        str(target_sec.get("heading") or "").strip()
                        if has_custom_outline
                        else str(healed.get("heading") or "").strip()
                    )
                    new_b = _clean_multiline_body(healed.get("body") or "")
                    new_wc = len(new_b.split()) if new_b else 0
                    new_paras = len([p for p in re.split(r"\n{2,}", new_b) if p.strip()]) if new_b else 0
                    post_audit = healed.get("audit") or {}
                    pre_err_cnt = sum(
                        1 for i in pre_issues if i.get("category") in ("FACT_CHECK", "SPELLING") and i.get("severity") == "error"
                    )
                    post_err_cnt = sum(
                        1 for i in (post_audit.get("issues") or [])
                        if i.get("category") in ("FACT_CHECK", "SPELLING") and i.get("severity") == "error"
                    )
                    pre_mp_cnt = sum(1 for i in pre_issues if i.get("sub_type") == "MISSING_MANDATORY_POINT")
                    post_mp_cnt = sum(
                        1 for i in (post_audit.get("issues") or [])
                        if i.get("sub_type") == "MISSING_MANDATORY_POINT"
                    )
                    improved_depth = (old_wc == 0 and new_wc >= 40) or (old_wc < 90 and new_wc > old_wc + 15) or (old_paras < 2 and new_paras >= 2 and new_wc >= old_wc)
                    improved_facts = (post_err_cnt < pre_err_cnt) or (post_err_cnt <= pre_err_cnt and post_mp_cnt < pre_mp_cnt)
                    if new_h and new_b and (improved_depth or improved_facts):
                        updated_secs = list(chosen_article["sections"])
                        updated_secs[offending_idx] = {"heading": new_h, "body": new_b}
                        chosen_article = {**chosen_article, "sections": updated_secs}
                        chosen_article = _post_clean_generated_article(
                            chosen_article,
                            sport_type=norm_sport,
                            typo_corrections=typo_corrections,
                            allow_score_claims=effective_allow_scores,
                            source_corpus=source_corpus_for_lock,
                            topic_intent=effective_topic_intent,
                            freeform_mode=effective_freeform_mode,
                        )
                        if effective_allow_scores is True and match_tel_for_check is not None:
                            chosen_article = _ensure_verified_match_facts_present(chosen_article, match_tel_for_check)

                # Final deterministic Fact-Lock, Goal-Role, Possession, Dedup & Spelling safety sweep
                for _det_pass in range(2):
                    det_chk = _audit_fast_cpu(
                        title=_clean_text(chosen_article.get("title")),
                        sport_type=norm_sport,
                        category=resolved_category,
                        summary_bullets=chosen_article.get("summary_bullets") or [],
                        sections=chosen_article.get("sections") or [],
                        court_tip=_clean_text(chosen_article.get("court_tip") or ""),
                        locked_facts=heal_locked_str,
                        recent_articles=recent_articles if isinstance(recent_articles, list) else None,
                        focus_keyword=effective_focus_keyword,
                        prompt=clean_topic,
                        min_pass_score=min_auto_publish_score,
                        match_facts=match_tel_for_check,
                        context_packet=persona_context_packet,
                        mandatory_points=effective_mandatory_points or None,
                        topic_intent=effective_topic_intent,
                        allow_score_claims=effective_allow_scores,
                        length=norm_length,
                    )
                    sweep_issues = [
                        iss for iss in (det_chk.get("issues") or [])
                        if (
                            iss.get("sub_type") in (
                                "FABRICATED_GOAL_MINUTE",
                                "WINNER_INVERSION",
                                "WRONG_SCORELINE",
                                "WRONG_GOAL_ROLE",
                                "POSSESSION_DIRECTION",
                                "FABRICATED_ACHIEVEMENT",
                                "DUPLICATE_SENTENCE",
                                "FABRICATED_SCORE_OFFLINE",
                                "FABRICATED_MINUTE_OFFLINE",
                                "MATCH_RECAP_FUTURE_TENSE",
                            )
                            or iss.get("category") in ("SPELLING", "READABILITY")
                        )
                        and iss.get("exact_text")
                    ]
                    if not sweep_issues:
                        break
                    swept, swept_n = _apply_det_fixes(
                        title=_clean_text(chosen_article.get("title")),
                        summary_bullets=chosen_article.get("summary_bullets") or [],
                        sections=chosen_article.get("sections") or [],
                        court_tip=_clean_text(chosen_article.get("court_tip") or ""),
                        cta_url="/fields",
                        audit={"issues": sweep_issues},
                    )
                    if swept_n <= 0:
                        break

                    def _tidy_punct(s_in: str) -> str:
                        paras_in = re.split(r"\n{2,}", str(s_in or ""))
                        cleaned_ps: List[str] = []
                        for p_i in paras_in:
                            s_out = re.sub(r"\s+([,.;:!?])", r"\1", p_i)
                            s_out = re.sub(r"[,;:]\s*([.!?])", r"\1", s_out)
                            s_out = re.sub(r"[ \t]{2,}", " ", s_out).strip()
                            if s_out:
                                cleaned_ps.append(s_out)
                        return "\n\n".join(cleaned_ps)

                    chosen_article = {
                        **chosen_article,
                        "title": _tidy_punct(swept.get("title") or chosen_article.get("title")),
                        "summary_bullets": [_tidy_punct(b) for b in (swept.get("summary_bullets") or chosen_article.get("summary_bullets") or [])],
                        "sections": [
                            {"heading": _tidy_punct(s.get("heading")), "body": _tidy_punct(s.get("body"))}
                            for s in (swept.get("sections") or chosen_article.get("sections") or [])
                        ],
                        "court_tip": _tidy_punct(swept.get("court_tip") or chosen_article.get("court_tip")),
                    }
            except Exception as heal_exc:
                logger.warning("[LocalArticleGenerator] Surgical auto-heal skipped: %s", heal_exc)

        if not used_fallback:
            chosen_article = _diversify_overused_ngrams(
                chosen_article,
                focus_keyword=effective_focus_keyword,
                locked_corpus="",
            )

        raw_final_title = clean_custom_title if (has_custom_outline and clean_custom_title and not used_fallback) else _clean_text(chosen_article["title"])
        title = _compress_headline_cleanly(
            raw_final_title,
            focus_keyword=effective_focus_keyword,
            match_telemetry=match_tel_for_check if effective_allow_scores is True else None,
            topic_intent=effective_topic_intent,
            max_len=66,
        ) or raw_final_title
        bullets = [
            _ensure_complete_vietnamese_sentence(b, norm_sport, is_court_tip=False)
            for b in chosen_article.get("summary_bullets", [])
            if _clean_text(b)
        ][:3]
        all_source_facts = clean_facts + clean_verified + clean_tactical
        while len(bullets) < 3:
            if all_source_facts and len(bullets) < len(all_source_facts):
                bullets.append(_ensure_complete_vietnamese_sentence(all_source_facts[len(bullets)], norm_sport, is_court_tip=False))
            elif effective_topic_intent == "CLUB_STORY":
                bullets.append("Bản sắc lối chơi, dấu ấn lịch sử và sức sống người hâm mộ tạo nên sức hút của câu lạc bộ.")
            elif effective_topic_intent == "GENERAL_EDITORIAL" or effective_freeform_mode:
                bullets.append("Bức tranh toàn cảnh với những góc nhìn thực tiễn, giàu chiều sâu xoay quanh chủ đề bài viết.")
            else:
                bullets.append(f"Góc nhìn thực tế dành cho cộng đồng người chơi {norm_sport} tại SPORTY.")

        sections = [
            {
                "heading": (
                    normalized_custom_outline[idx_s]["heading"]
                    if (has_custom_outline and not used_fallback and idx_s < len(normalized_custom_outline))
                    else _clean_text(sec["heading"])
                ),
                "body": self._ensure_two_paragraphs_if_dense(
                    _strip_chatbot_leakage_sentences(_clean_multiline_body(sec["body"])) or _clean_multiline_body(sec["body"])
                ),
            }
            for idx_s, sec in enumerate(chosen_article.get("sections", []))
            if _clean_text(sec.get("heading")) and _clean_multiline_body(sec.get("body"))
        ]
        tip_text = _ensure_complete_vietnamese_sentence(
            chosen_article.get("court_tip") or chosen_article.get("practical_tip") or "",
            norm_sport,
            is_court_tip=True,
            topic_intent=effective_topic_intent,
            freeform_mode=effective_freeform_mode,
        )
        if not used_fallback:
            final_div = _diversify_overused_ngrams(
                {
                    "title": title,
                    "summary_bullets": bullets,
                    "sections": sections,
                    "court_tip": tip_text,
                },
                focus_keyword=effective_focus_keyword,
                locked_corpus="",
            )
            bullets = list(final_div.get("summary_bullets") or bullets)
            sections = [
                {
                    "heading": (
                        normalized_custom_outline[idx_s]["heading"]
                        if (has_custom_outline and idx_s < len(normalized_custom_outline))
                        else sec_d["heading"]
                    ),
                    "body": sec_d["body"],
                }
                for idx_s, sec_d in enumerate(final_div.get("sections") or sections)
            ]
            tip_text = str(final_div.get("court_tip") or tip_text)

            # Final safety net: if an unforeseen 3/4-gram STILL triggers REPEATED_PHRASE in the auditor,
            # paraphrase 1-2 sentences (sections tail -> court_tip -> bullets tail) via compact JSON call (~2s/sent)
            # so repeat_count drops cleanly to 0 without altering facts or numbers.
            try:
                from app.extensions.google_news_and_spell_auditor import audit_article_fast_cpu as _audit_rep_chk

                rep_budget_calls = 0
                for _pass_r in range(3):
                    if rep_budget_calls >= 4:
                        break
                    chk_rep_audit = _audit_rep_chk(
                        title=title,
                        sport_type=norm_sport,
                        category=resolved_category,
                        summary_bullets=bullets,
                        sections=sections,
                        court_tip=tip_text,
                        locked_facts="\n".join(clean_facts + clean_verified),
                        focus_keyword=effective_focus_keyword,
                        prompt=clean_topic,
                        min_pass_score=min_auto_publish_score,
                        match_facts=match_tel_for_check,
                        context_packet=persona_context_packet,
                        topic_intent=effective_topic_intent,
                        allow_score_claims=effective_allow_scores,
                        length=norm_length,
                    )
                    rep_list = [
                        iss for iss in (chk_rep_audit.get("issues") or [])
                        if iss.get("sub_type") == "REPEATED_PHRASE" and _clean_text(iss.get("exact_text"))
                    ]
                    if not rep_list:
                        break
                    made_rep_fix = False
                    for r_iss in rep_list[:2]:
                        if rep_budget_calls >= 4:
                            break
                        exact_p = _clean_text(r_iss.get("exact_text"))
                        p_toks = _NGRAM_TOK_RE.findall(exact_p.lower())
                        if len(p_toks) < 3:
                            continue
                        pat_rep_p = re.compile(
                            r"(?<![A-Za-zÀ-ỹ0-9])" + r"[\s'\"“”‘’()–-]+".join(re.escape(tk) for tk in p_toks) + r"(?![A-Za-zÀ-ỹ0-9])",
                            re.IGNORECASE,
                        )
                        # Build ordered candidate occurrences: non-digit body -> digit body -> tip -> non-digit bullets -> digit bullets -> non-custom headings
                        cands_loc: List[Tuple[int, str, int, str]] = []
                        for idx_back in range(len(sections) - 1, -1, -1):
                            b_str = str(sections[idx_back].get("body") or "")
                            for para_part in reversed(b_str.split("\n\n")):
                                for s_cand in reversed(re.split(r"(?<=[.!?])\s+", para_part)):
                                    s_clean_c = s_cand.strip()
                                    if s_clean_c and pat_rep_p.search(s_clean_c):
                                        prio = 1 if re.search(r"\d", s_clean_c) else 0
                                        cands_loc.append((prio, "sec", idx_back, s_clean_c))
                        if tip_text and pat_rep_p.search(tip_text):
                            cands_loc.append((3 if re.search(r"\d", tip_text) else 2, "tip", 0, tip_text))
                        for idx_bb in range(len(bullets) - 1, -1, -1):
                            b_txt_c = str(bullets[idx_bb] or "")
                            if b_txt_c and pat_rep_p.search(b_txt_c):
                                cands_loc.append((5 if re.search(r"\d", b_txt_c) else 4, "bullet", idx_bb, b_txt_c))
                        if not has_custom_outline:
                            for idx_hh in range(len(sections) - 1, -1, -1):
                                h_txt_c = str(sections[idx_hh].get("heading") or "")
                                if h_txt_c and pat_rep_p.search(h_txt_c):
                                    cands_loc.append((6, "sec_h", idx_hh, h_txt_c))
                        cands_loc.sort(key=lambda item: item[0])
                        for _, loc_kind, loc_idx, orig_sent in cands_loc:
                            if rep_budget_calls >= 4:
                                break
                            req_nums = re.findall(r"\d+", orig_sent)
                            masked_sent = pat_rep_p.sub("___", orig_sent)
                            rep_budget_calls += 1
                            paraphrased_raw = await self._call_ollama_json_polite(
                                prompt=(
                                    'Điền cụm từ tiếng Việt tự nhiên vào chỗ trống "___" sao cho đúng ngữ cảnh thể thao và trôi chảy '
                                    '(giữ nguyên mọi tên riêng, tỷ số, phút ghi bàn và số liệu; TUYỆT ĐỐI không viết ký tự "___"):\n'
                                    f'Câu cần hoàn thiện: "{masked_sent}"\n'
                                    'Ví dụ định dạng: câu "Đội bóng ___ trước đối thủ" -> {"sentence": "Đội bóng kiểm soát thế trận trước đối thủ."}\n'
                                    'CHỈ trả về JSON đúng 1 khóa "sentence":'
                                ),
                                system_prompt='Bạn là Biên tập viên báo thể thao SPORTY. CHỈ trả về JSON hợp lệ gồm đúng 1 khóa "sentence".',
                                temperature=0.35,
                                num_ctx=2560,
                                num_predict=120,
                                repeat_penalty=1.18,
                                timeout_override=20.0,
                                target_model=target_model,
                                keep_alive=keep_alive,
                            )
                            if not isinstance(paraphrased_raw, dict):
                                continue
                            new_sent = _clean_vietnamese_sport_slips_and_fragments(
                                _strip_prompt_leak_tokens(
                                    _clean_text_cliches_and_typos(
                                        str(paraphrased_raw.get("sentence") or ""),
                                        typo_corrections=typo_corrections,
                                        preserve_paragraphs=False,
                                    ),
                                    is_heading=(loc_kind == "sec_h"),
                                ),
                                sport_type=norm_sport,
                                preserve_paragraphs=False,
                            )
                            if effective_allow_scores is False and new_sent:
                                new_sent = _strip_fabricated_scores_and_minutes(new_sent, source_corpus_for_lock, preserve_paragraphs=False)
                            if loc_kind == "sec_h":
                                new_sent = _clean_text(new_sent).rstrip(".!? ")
                                min_w_ok = 3
                            elif new_sent:
                                new_sent = _ensure_complete_vietnamese_sentence(
                                    new_sent,
                                    norm_sport,
                                    is_court_tip=(loc_kind == "tip"),
                                    topic_intent=effective_topic_intent,
                                    freeform_mode=effective_freeform_mode,
                                )
                                min_w_ok = 6
                            else:
                                min_w_ok = 6
                            if (
                                not new_sent
                                or len(new_sent.split()) < min_w_ok
                                or (loc_kind == "sec_h" and len(new_sent) > 86)
                                or "___" in new_sent
                                or pat_rep_p.search(new_sent)
                                or _CJK_REGEX.search(new_sent)
                                or _CYRILLIC_REGEX.search(new_sent)
                                or _EXTERNAL_URL_RE.search(new_sent)
                                or (req_nums and any(rn not in new_sent for rn in req_nums))
                            ):
                                continue
                            if loc_kind == "sec" and orig_sent in sections[loc_idx]["body"]:
                                sections[loc_idx]["body"] = sections[loc_idx]["body"].replace(orig_sent, new_sent, 1)
                                made_rep_fix = True
                                break
                            elif loc_kind == "tip":
                                tip_text = new_sent
                                made_rep_fix = True
                                break
                            elif loc_kind == "bullet":
                                bullets[loc_idx] = new_sent
                                made_rep_fix = True
                                break
                            elif loc_kind == "sec_h":
                                sections[loc_idx]["heading"] = new_sent
                                made_rep_fix = True
                                break
                    if not made_rep_fix:
                        break
            except Exception as rep_net_exc:
                logger.debug("[LocalArticleGenerator] Final repeat safety-net skipped: %s", rep_net_exc)

        # Re-evaluate 5-layer quality gate on the final assembled article when not fallback
        if not used_fallback:
            chosen_gate = evaluate_article_quality_gate(
                {
                    "title": title,
                    "sport_type": norm_sport,
                    "summary_bullets": bullets,
                    "sections": sections,
                    "court_tip": tip_text,
                },
                mode=norm_mode,
                topic=clean_topic,
                fact_bullets=clean_facts + lookup_corpus_bits,
                verified_facts=clean_verified + clean_tactical,
                fact_sheet=sheet,
                recent_articles=recent_articles,
                recent_fingerprints=recent_fingerprints,
                min_auto_publish_score=min_auto_publish_score,
                length=norm_length,
            )

        digest_content = _build_digest_content(sections, tip_text)
        word_count = len(digest_content.split())
        body_word_count = sum(len(s["body"].split()) for s in sections)
        reading_time_min = max(2, int(round(word_count / 200.0)))
        semantic_fp = compute_semantic_fingerprint(title, bullets, norm_sport, resolved_category, sections)

        default_cta_url, default_cta_label = _default_cta_for_sport(norm_sport, norm_mode)
        sheet_cta_url = sheet.get("cta_url") if sheet else None
        sheet_cta_label = sheet.get("cta_label") if sheet else None
        final_cta_url = sanitize_internal_cta_url(cta_url or sheet_cta_url, fallback=default_cta_url, strict=False)
        final_cta_label = _clean_text(cta_label or sheet_cta_label) or default_cta_label

        gate_score = int(chosen_gate.get("quality_score", 80) if chosen_gate else 80)
        gate_warnings = list(chosen_gate.get("warnings", []) if chosen_gate else [])
        gate_critical = list(chosen_gate.get("critical_errors", []) if chosen_gate else [])
        gate_sim = float(chosen_gate.get("similarity_score", 0.0) if chosen_gate else 0.0)
        gate_matched = chosen_gate.get("matched_slug") if chosen_gate else None
        gate_breakdown = dict(chosen_gate.get("breakdown", {}) if chosen_gate else {})
        gate_auto_ok = bool(chosen_gate.get("auto_publish_eligible", False) if chosen_gate else False) and not used_fallback
        recommended_status = "PUBLISHED" if gate_auto_ok else "NEEDS_REVIEW"

        report_progress(
            request_id,
            {
                "stage": "DONE",
                "section_index": len(sections),
                "total_sections": len(sections) or target_sec_count,
                "partial_title": title,
                "partial_summary_bullets": list(bullets),
                "partial_sections": sections,
            },
        )

        return {
            "title": title,
            "sport_type": norm_sport,
            "category": resolved_category,
            "summary_bullets": bullets,
            "sections": sections,
            "court_tip": tip_text,
            "practical_tip": tip_text,
            "digest_content": digest_content,
            "reading_time_min": reading_time_min,
            "word_count": word_count,
            "body_word_count": body_word_count,
            "editorial_angle": effective_editorial_angle,
            "temporal_focus": effective_temporal_focus,
            "freeform_mode": effective_freeform_mode,
            "deep_reasoning": bool(deep_reasoning),
            "ai_model_used": ai_model_used,
            "used_fallback": used_fallback,
            "quality_score": gate_score,
            "breakdown": gate_breakdown,
            "quality_warnings": gate_warnings,
            "critical_errors": gate_critical,
            "recommended_status": recommended_status,
            "auto_publish_eligible": gate_auto_ok,
            "similarity_score": gate_sim,
            "max_similarity": gate_sim,
            "matched_slug": gate_matched,
            "semantic_fingerprint": semantic_fp,
            "author_label": DEFAULT_AUTHOR_LABEL,
            "cta_url": final_cta_url,
            "cta_label": final_cta_label,
        }

    async def rewrite_single_h2_section(
        self,
        *,
        article_title: str = "",
        sport_type: str = "Bóng đá",
        category: str = "Cẩm nang kỹ thuật",
        section_index: int = 0,
        current_heading: str = "",
        current_body: str = "",
        editorial_instruction: str = "",
        focus_keyword: Optional[str] = None,
        locked_facts: Optional[Union[Sequence[str], str]] = None,
        summary_bullets: Optional[Sequence[str]] = None,
        sections: Optional[Sequence[Dict[str, str]]] = None,
        court_tip: str = "",
        cta_label: str = "",
        cta_url: str = "",
        tone: str = "magazine",
        model_override: Optional[str] = None,
        match_facts: Optional[Dict[str, Any]] = None,
        context_packet: Optional[Dict[str, Any]] = None,
        topic_intent: Optional[str] = None,
        editorial_angle: Optional[str] = None,
        temporal_focus: Optional[str] = None,
        allow_score_claims: Optional[bool] = None,
        mandatory_points: Optional[Sequence[str]] = None,
        recent_articles: Optional[List[Dict[str, Any]]] = None,
        min_pass_score: int = 85,
        target_words: Optional[int] = None,
        length: str = "standard",
        freeform_mode: Optional[bool] = None,
        deep_reasoning: bool = False,
    ) -> Dict[str, Any]:
        """
        Stage 3/3 Surgical Single-H2 Section Rewriter (`num_predict=360`, polite `_article_gen_lock`):
        Biên tập lại DUY NHẤT mục H2 ở vị trí `section_index` theo phong cách Nhà báo Thể thao 10 năm kinh nghiệm,
        khóa cứng dữ kiện/thì động từ và KHÔNG làm thay đổi các mục H2 khác, Sapo hay ảnh bìa tùy chỉnh.
        Trả về `{ heading, body, audit, used_ollama, ai_model_used, elapsed_ms }`.
        """
        from app.extensions.google_news_and_spell_auditor import (
            apply_deterministic_audit_fixes,
            audit_article_fast_cpu,
        )

        t0 = time.perf_counter()
        self._verify_local_ollama_firewall()

        norm_sport = normalize_sport_type(sport_type or "Bóng đá")
        norm_cat = normalize_category(category or "Cẩm nang kỹ thuật")
        clean_title = _clean_text(article_title)
        clean_instr = _clean_text(editorial_instruction)
        cur_h = _clean_text(current_heading)
        cur_b = _clean_multiline_body(current_body)
        clean_focus = _clean_text(focus_keyword) if focus_keyword else ""

        facts_list = _parse_facts_input(locked_facts)
        locked_str = "\n".join(facts_list)

        pkt = context_packet if isinstance(context_packet, dict) else {}
        eff_freeform = bool(freeform_mode if freeform_mode is not None else pkt.get("freeform_mode", False))
        eff_intent = (
            str(topic_intent).strip().upper()
            if topic_intent and str(topic_intent).strip()
            else (str(pkt.get("topic_intent") or "").strip().upper() or ("GENERAL_EDITORIAL" if eff_freeform else "TECHNIQUE_GUIDE"))
        )
        eff_allow: Optional[bool] = (
            bool(allow_score_claims)
            if allow_score_claims is not None
            else (bool(pkt["allow_score_claims"]) if "allow_score_claims" in pkt and pkt["allow_score_claims"] is not None else None)
        )
        eff_match = (
            match_facts
            if isinstance(match_facts, dict) and match_facts
            else (pkt.get("match_telemetry") if isinstance(pkt.get("match_telemetry"), dict) else None)
        )
        eff_mandatory: List[str] = []
        if mandatory_points is not None:
            eff_mandatory = [_clean_text(x) for x in mandatory_points if _clean_text(x)]
        elif isinstance(pkt.get("mandatory_points"), (list, tuple)):
            eff_mandatory = [_clean_text(x) for x in pkt["mandatory_points"] if _clean_text(x)]

        eff_angle = _normalize_editorial_angle(editorial_angle, pkt)
        eff_temporal = _clean_text(temporal_focus or pkt.get("temporal_focus"))
        is_pro_rw = _is_pro_match_context(clean_title, pkt, facts_list)
        tactical_angle = any(tok in _strip_accents_lower(eff_angle) for tok in ("chien thuat", "loi choi", "so do"))
        lexicon = SPORT_JOURNALIST_LEXICON.get(norm_sport) or SPORT_JOURNALIST_LEXICON["Thể thao chung"]
        intent_rules = get_intent_editorial_rules(eff_intent, bool(eff_allow is True))

        if eff_intent == "CLUB_STORY":
            lex_or_narrative = (
                f"- THUẬT NGỮ {norm_sport.upper()} (dùng tự nhiên khi phân tích lối chơi): {', '.join(lexicon[:5])}."
                if tactical_angle
                else "- NGÔN NGỮ BÁO CHÍ: Tiếng Việt tự nhiên, giàu cảm xúc câu chuyện, bối cảnh giải đấu, sân nhà và khát vọng cống hiến; KHÔNG gượng ép thuật ngữ chiến thuật khô cứng ('cự ly ba tuyến') hoặc bài tập phong trào."
            )
            orientation_line = "- ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB/Đội tuyển / Bản sắc & Lộ trình thể thao. Bám sát TIÊU ĐỀ và GÓC VIẾT trước."
        elif eff_intent == "GENERAL_EDITORIAL" or eff_freeform:
            lex_or_narrative = (
                "- NGÔN NGỮ BÁO CHÍ: Tiếng Việt tự nhiên, giàu thông tin và khách quan theo đúng bản chất chủ đề; "
                "KHÔNG gượng ép bài tập phong trào, thuật ngữ chiến thuật khô cứng hay lời mời đặt sân SPORTY khi bài không yêu cầu."
            )
            orientation_line = (
                "- ĐỊNH HƯỚNG: "
                + (
                    "Chế độ viết tự do theo chủ đề & góc viết biên tập viên chọn (không phụ thuộc khung RAG cứng)."
                    if eff_freeform
                    else "Chuyên đề mở / Lịch sử / Phong trào / Sức khỏe thể thao."
                )
            )
        else:
            lex_or_narrative = f"- THUẬT NGỮ {norm_sport.upper()} ĐÍCH THỰC: {', '.join(lexicon[:8])}."
            orientation_line = f"- ĐỊNH HƯỚNG: {intent_rules['rules_prompt']}"

        sys_lines: List[str] = [
            "Bạn là Cây bút bình luận & Biên Tập Viên Thể Thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY.",
            "NHIỆM VỤ: Biên tập lại DUY NHẤT 1 mục H2 (`heading` + `body`) sắc nét, giàu chuyên môn thể thao tiếng Việt chuẩn Google News.",
            lex_or_narrative,
            orientation_line,
            "- VĂN PHONG: Viết 2 đoạn văn ngắn gọn (< 100 từ mỗi đoạn, phân cách bằng \\n\\n), mỗi câu <= 32 từ, kết thúc trọn câu bằng dấu chấm.",
            "- TUYỆT ĐỐI CẤM: giọng chatbot CSKH, link http/https ngoài, ký tự CJK/Cyrillic, từ ghép dịch máy vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực').",
            'CHỈ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown): {"heading": "...", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
        ]
        if clean_instr:
            sys_lines.append(
                "- CHỈ THỊ BIÊN TẬP BẮT BUỘC: Thực hiện rõ nét, xuyên suốt và trực diện yêu cầu chỉnh sửa từ Biên tập viên trong từng đoạn văn mới."
            )
        if is_pro_rw and eff_intent in ("MATCH_RECAP", "LAST_RESULT"):
            sys_lines.append(
                "- TRẬN ĐẤU CHUYÊN NGHIỆP: Giữ góc nhìn bình luận chuyên nghiệp; KHÔNG gượng ép bài tập hay đặt sân phong trào SPORTY."
            )
        if eff_allow is False:
            sys_lines.append(
                "- KHÓA CHỐNG BỊA TỶ SỐ: TUYỆT ĐỐI KHÔNG tự bịa tỷ số chung cuộc hay mốc phút ghi bàn."
            )
        elif eff_allow is True and isinstance(eff_match, dict):
            recap_lines, _ = _format_verified_match_recap_lines(eff_match)
            if recap_lines:
                sys_lines.append("- DỮ KIỆN TRẬN ĐẤU XÁC THỰC: " + " ".join(recap_lines))
        sec_sys_prompt = "\n".join(sys_lines)

        tone_desc = TONE_INSTRUCTIONS.get(str(tone or "magazine").strip().lower(), TONE_INSTRUCTIONS["magazine"])
        user_lines: List[str] = [
            f"BỘ MÔN: {norm_sport} | CHUYÊN MỤC: {norm_cat}",
            f"GIỌNG VĂN: {tone_desc}",
        ]
        if clean_title:
            user_lines.append(f"TIÊU ĐỀ BÀI BÁO: {clean_title}")
        if clean_instr:
            user_lines.append(f"YÊU CẦU CHỈNH SỬA TRỰC TIẾP TỪ BIÊN TẬP VIÊN (ƯU TIÊN CAO NHẤT — BẮT BUỘC THỰC HIỆN): {clean_instr}")
        if eff_freeform:
            user_lines.append("CHẾ ĐỘ VIẾT TỰ DO (FREEFORM): Viết tự nhiên theo chủ đề & chỉ thị biên tập, KHÔNG gượng ép bài tập phong trào hay dữ kiện RAG.")
        if eff_allow is False:
            user_lines.append("KHÓA CHỐNG BỊA TỶ SỐ: TUYỆT ĐỐI KHÔNG tự thêm tỷ số hay mốc phút ghi bàn.")
        if eff_temporal:
            user_lines.append(f"MỐC THỜI GIAN / CHU KỲ TRỌNG TÂM: {eff_temporal}")
        if eff_angle:
            user_lines.append(f"GÓC VIẾT / TRỌNG TÂM NGƯỜI DÙNG CHỌN: {eff_angle}")
        if clean_focus:
            user_lines.append(f"TỪ KHÓA SEO CHÍNH: {clean_focus}")

        # Share sibling H2 headings so this rewrite fits smoothly without repeating adjacent sections
        sibling_headings: List[str] = []
        for idx_s, sec_s in enumerate(sections or []):
            if idx_s == section_index or not isinstance(sec_s, dict):
                continue
            sh = _clean_text(sec_s.get("heading") or sec_s.get("title"))
            if sh:
                sibling_headings.append(f"Mục {idx_s + 1}: {sh}")
        if sibling_headings:
            user_lines.append(f"CÁC MỤC H2 KHÁC TRONG BÀI (KHÔNG lặp nội dung): {' | '.join(sibling_headings[:4])}")
        if summary_bullets:
            sapo_preview = " | ".join(_clean_text(b)[:110] for b in list(summary_bullets)[:3] if _clean_text(b))
            if sapo_preview:
                user_lines.append(f"SAPO ĐÃ VIẾT (KHÔNG chép lại nguyên văn): {sapo_preview}")

        if eff_mandatory:
            user_lines.append(f"TRỌNG TÂM BẮT BUỘC PHÂN TÍCH: {', '.join(eff_mandatory)}")
        if cur_h:
            user_lines.append(f"TIÊU ĐỀ MỤC H2 HIỆN TẠI (Mục #{section_index + 1}): {cur_h}")
        if cur_b:
            user_lines.append(f"NỘI DUNG MỤC H2 HIỆN TẠI:\n{cur_b[:1200]}")
        if facts_list:
            user_lines.append("DỮ KIỆN KHÓA BẮT BUỘC TUÂN THỦ:")
            for f_item in facts_list[:8]:
                user_lines.append(f"- {f_item}")
        eff_target_w = max(110, min(220, int(target_words))) if target_words else 150
        lo_w = max(110, eff_target_w - 25)
        hi_w = min(210, eff_target_w + 30)
        style_tail = (
            "giàu chiều sâu câu chuyện và bám sát góc viết đã chọn"
            if (eff_intent in ("CLUB_STORY", "GENERAL_EDITORIAL") or eff_freeform) and not tactical_angle
            else "giàu thuật ngữ chuyên môn thể thao"
        )
        user_lines.append(
            f"Hãy viết lại và mở rộng mục H2 này thật sắc sảo, {style_tail} thành 2 hoặc 3 đoạn văn "
            f"(tổng {lo_w}–{hi_w} từ, mỗi đoạn 55–85 từ, ngăn bằng \\n\\n, KHÔNG lặp Sapo hay bịa thành tích) "
            'và CHỈ xuất JSON hợp lệ dạng {"heading": "...", "body": "..."}.'
        )

        target_model, keep_alive = await self._resolve_editorial_model(model_override)
        raw_json = None
        # POLITE GPU LOCK: hold _article_gen_lock ONLY for a single compact call (num_ctx <= 2560),
        # yielding 1.5s if a retry is needed.
        for rw_attempt in range(2):
            use_cot_rw = bool(deep_reasoning) and rw_attempt == 0
            eff_rw_sys = (
                sec_sys_prompt.replace(
                    '{"heading": "...", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
                    '{"reasoning_note": "<1 câu ngắn <= 22 từ định hướng giọng văn trước khi viết>", "heading": "...", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
                )
                if use_cot_rw
                else sec_sys_prompt
            )
            req_predict = (640 if use_cot_rw else 560) if rw_attempt == 0 else 640
            req_temp = float(EDITORIAL_DECODING_OPTIONS["temperature"]) if rw_attempt == 0 else 0.24
            raw_json = await self._call_ollama_json_polite(
                prompt="\n".join(user_lines),
                system_prompt=eff_rw_sys,
                temperature=req_temp,
                num_ctx=2560,
                num_predict=req_predict,
                repeat_penalty=float(EDITORIAL_DECODING_OPTIONS["repeat_penalty"]),
                timeout_override=55.0,
                target_model=target_model,
                keep_alive=keep_alive,
                think=False,
            )
            if isinstance(raw_json, dict) and len(str(raw_json.get("body") or raw_json.get("content") or "").split()) >= 18:
                break
            if rw_attempt == 0 and self.section_yield_seconds > 0:
                await asyncio.sleep(self.section_yield_seconds)

        used_ollama = False
        out_heading = cur_h or f"Điểm nhấn chuyên môn {norm_sport}"
        out_body = cur_b

        if isinstance(raw_json, dict):
            cand_h = _strip_prompt_leak_tokens(_clean_text(raw_json.get("heading") or raw_json.get("title") or ""), is_heading=True)
            cand_b = _strip_prompt_leak_tokens(_clean_multiline_body(raw_json.get("body") or raw_json.get("content") or ""), is_heading=False)
            if (
                cand_b
                and len(cand_b.split()) >= 18
                and not _EXTERNAL_URL_RE.search(cand_b)
                and not _CJK_REGEX.search(cand_b)
                and not _CYRILLIC_REGEX.search(cand_b)
            ):
                if cand_h and not _is_prompt_header_echo_heading(cand_h):
                    out_heading = cand_h
                out_body = cand_b
                used_ollama = True

        if not out_body:
            focus_clause = f" với trọng tâm {clean_instr or clean_focus or norm_sport}"
            fact_clause = " ".join(facts_list[:2]) if facts_list else f"Phân tích chuyên môn sâu về {norm_sport}{focus_clause}."
            out_body = (
                f"{fact_clause} Những chi tiết chiến thuật này cho thấy tầm quan trọng của cự ly đội hình, "
                f"nhịp chuyển đổi trạng thái và khả năng kiểm soát không gian trên sân.\n\n"
                f"Khi áp dụng thực tế tại cụm sân SPORTY, người chơi {norm_sport} nên duy trì sự chủ động ở từng pha xử lý "
                f"và phối hợp ăn ý cùng đồng đội để tạo lợi thế bền vững."
            )

        # Deterministic SPELLING, cliché, anti-fabrication & completed-match tense cleanup on rewritten section
        out_heading = _strip_prompt_leak_tokens(
            _clean_text_cliches_and_typos(out_heading, preserve_paragraphs=False),
            is_heading=True,
        ) or (cur_h or f"Phân tích chuyên môn {norm_sport}")
        out_body = _strip_prompt_leak_tokens(
            _clean_text_cliches_and_typos(out_body, preserve_paragraphs=True),
            is_heading=False,
        )
        out_body = _strip_chatbot_leakage_sentences(out_body) or out_body
        if eff_allow is False:
            out_heading = _strip_fabricated_scores_and_minutes(out_heading, locked_str, preserve_paragraphs=False)
            out_body = _strip_fabricated_scores_and_minutes(out_body, locked_str, preserve_paragraphs=True)
        if eff_intent in ("MATCH_RECAP", "LAST_RESULT"):
            out_heading = _fix_match_recap_future_tense(out_heading)
            out_body = _fix_match_recap_future_tense(out_body)
        # Anti-duplication against Sapo & sibling sections + ensure 2 paragraphs if dense
        ref_dedup: List[str] = list(summary_bullets or [])
        for idx_sib, sec_sib in enumerate(sections or []):
            if idx_sib != section_index and isinstance(sec_sib, dict):
                sib_b = str(sec_sib.get("body") or sec_sib.get("content") or "")
                if sib_b:
                    ref_dedup.extend(s.strip() for s in re.split(r"(?<=[.!?])\s+", sib_b.replace("\n\n", " ")) if s.strip())
        deduped_body = _strip_duplicate_sentences_against_references(out_body, ref_dedup)
        if deduped_body:
            out_body = deduped_body
        out_body = self._ensure_two_paragraphs_if_dense(out_body)
        if out_body and out_body[-1] not in ".!?\"”')":
            out_body = out_body.rstrip(",;:-– ") + "."

        # Run targeted deterministic SPELLING / READABILITY / TENSE sweep ONLY on this rewritten section
        sec_only_audit = audit_article_fast_cpu(
            title=clean_title or out_heading,
            sport_type=norm_sport,
            category=norm_cat,
            sections=[{"heading": out_heading, "body": out_body}],
            locked_facts=locked_str,
            focus_keyword=clean_focus or None,
            match_facts=eff_match,
            context_packet=pkt or None,
            topic_intent=eff_intent,
            allow_score_claims=eff_allow,
            length="short",
        )
        sec_fixable_issues = [
            iss for iss in (sec_only_audit.get("issues") or [])
            if str(iss.get("field") or "").startswith("section_0_")
            and iss.get("type") in ("SPELLING", "READABILITY", "GOOGLE_NEWS_STYLE")
        ]
        if sec_fixable_issues:
            sec_fixed, _ = apply_deterministic_audit_fixes(
                title=clean_title or out_heading,
                summary_bullets=[],
                sections=[{"heading": out_heading, "body": out_body}],
                court_tip="",
                cta_url="/fields",
                audit={"issues": sec_fixable_issues},
            )
            if sec_fixed.get("sections"):
                out_heading = sec_fixed["sections"][0].get("heading") or out_heading
                out_body = sec_fixed["sections"][0].get("body") or out_body

        # Splice rewritten section ONLY at `section_index` to compute accurate full-article live audit
        merged_sections: List[Dict[str, str]] = [
            {
                "heading": _clean_text(s.get("heading") or s.get("title") or ""),
                "body": _clean_multiline_body(s.get("body") or s.get("content") or ""),
            }
            for s in (sections or [])
            if isinstance(s, dict)
        ]
        if 0 <= section_index < len(merged_sections):
            merged_sections[section_index] = {"heading": out_heading, "body": out_body}
        else:
            merged_sections = [{"heading": out_heading, "body": out_body}]

        full_audit = audit_article_fast_cpu(
            title=clean_title or out_heading,
            sport_type=norm_sport,
            category=norm_cat,
            summary_bullets=list(summary_bullets or []),
            sections=merged_sections,
            court_tip=_clean_text(court_tip),
            cta_label=_clean_text(cta_label),
            cta_url=str(cta_url or ""),
            locked_facts=locked_str,
            recent_articles=recent_articles,
            focus_keyword=clean_focus or None,
            min_pass_score=min_pass_score,
            match_facts=eff_match,
            context_packet=pkt or None,
            mandatory_points=eff_mandatory or None,
            topic_intent=eff_intent,
            allow_score_claims=eff_allow,
            length=length,
        )

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return {
            "heading": out_heading,
            "body": out_body,
            "audit": full_audit,
            "used_ollama": used_ollama,
            "freeform_mode": eff_freeform,
            "deep_reasoning": bool(deep_reasoning),
            "ai_model_used": target_model if used_ollama else "deterministic-section-fallback",
            "elapsed_ms": elapsed_ms,
        }


local_article_generator = LocalArticleGenerator()


async def rewrite_single_h2_section(**kwargs: Any) -> Dict[str, Any]:
    """Module-level convenience wrapper delegating to `local_article_generator.rewrite_single_h2_section(...)`."""
    return await local_article_generator.rewrite_single_h2_section(**kwargs)
