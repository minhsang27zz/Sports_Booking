"""
SPORTY - Google News & Vietnamese Spell Auditor + Local Ollama Optimizer
File: services/4-ai-service/app/extensions/google_news_and_spell_auditor.py

Chế độ kiểm duyệt 2 tầng 100% nội bộ (0% Internet ngoài, VRAM < 3.5GB):
1. `audit_article_fast_cpu(...)` — 100% CPU (< 30ms, 0% GPU VRAM):
   - SPELLING: Kiểm tra chính tả tiếng Việt + Telex/VNI + thanh điệu kép + từ điển lỗi hay gặp
     + Levenshtein == 1 cho thuật ngữ thể thao cốt lõi + Whitelist rộng (0 dương tính giả).
   - EEAT_TITLE / GOOGLE_NEWS_STYLE / FACT_MISMATCH: Kiểm tra độ dài tiêu đề Google News (45-70 ký tự),
     chống giật tít clickbait, chuẩn 5W1H đối chiếu `locked_facts` (ngày dd/mm, cơ sở SPORTY),
     chặn giọng Chatbot đặt sân và đối chiếu tiền VNĐ / % / voucher / SĐT.
   - READABILITY: Phát hiện đoạn văn > 120 từ kèm gợi ý tự ngắt đoạn chuẩn ranh giới câu (`p1 + "\\n\\n" + p2`)
     và câu đơn > 40 từ.
   - SEO_KEYWORDS & COPYRIGHT: Tự trích xuất 2-3 từ khóa SEO + mật độ tối ưu (0.8%-3.0%),
     chặn link ngoài (internal CTA `/...`), chống sao chép & khử trùng lặp ngữ nghĩa CPU TF-IDF (< 0.72)
     so với 50 bài gần nhất.
2. `optimize_article_with_ollama(...)` — Chế độ AI_OPTIMIZE:
   - Áp dụng tất cả bản sửa tất định (SPELLING, READABILITY, EEAT_TITLE, internal CTA),
   - Sau đó gọi Local Ollama (`sporty-editorial-writer:latest` qua khóa GPU lịch sự `_article_gen_lock`,
     chung GGUF VRAM < 3.5GB, 0% Internet ngoài) để trau chuốt văn phong Google News trong khi khóa cứng `locked_facts`,
   - Tự kiểm định lại bằng `audit_article_fast_cpu(...)` trước khi trả kết quả.
"""

from __future__ import annotations

import difflib
import hashlib
import logging
import re
import unicodedata
from collections import Counter, OrderedDict
from functools import lru_cache
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple, Union

from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

from app.booking_agent.ollama_client import ollama_client
from app.extensions.internal_event_harvester import (
    assert_internal_only_url,
    normalize_category,
    normalize_sport_type,
    sanitize_internal_cta_url,
)
from app.extensions.local_article_generator import (
    BANNED_CLICHES,
    BLOCKED_SPAM_PHRASES,
    CHATBOT_LEAKAGE_PHRASES,
    DEFAULT_EDITORIAL_MODEL,
    LENGTH_CONFIG,
    SEMANTIC_DEDUP_THRESHOLD,
    TITLE_DEDUP_THRESHOLD,
    _CJK_REGEX,
    _CYRILLIC_REGEX,
    _EXTERNAL_PRESS_RE,
    _EXTERNAL_URL_RE,
    _VIETNAMESE_DIACRITIC_CHARS,
    _VN_PHONE_CLAIM_RE,
    _article_gen_lock,
    _clean_text,
    _ensure_complete_vietnamese_sentence,
    _extract_explicit_dates,
    _extract_monetary_values,
    _extract_percentages,
    _extract_voucher_codes,
    _is_truncated_vietnamese_text,
    _normalize_article_payload,
    _normalize_fingerprint_tokens,
    _parse_facts_input,
    _strip_accents_lower,
    compute_semantic_fingerprint,
    compute_semantic_similarity_and_fingerprint,
    local_article_generator,
)
from app.extensions.sports_entity_normalizer import (
    detect_sport_in_cta_label,
    detect_sport_in_cta_url,
    get_default_cta_for_sport,
    get_kb_canonical_vocab,
    get_kb_latin_canonical_words,
    get_kb_strict_typo_map,
    normalize_prompt_and_extract_seo_plan,
)
from app.extensions.live_match_stats_adapter import extract_inline_match_facts_from_text

logger = logging.getLogger("sporty_google_news_auditor")

# =============================================================================
# CONSTANTS: WHITELIST, TYPO DICTIONARY, VIETNAMESE PHONOTACTICS & STYLE RULES
# =============================================================================

_COMBINING_TONE_MARKS: Set[str] = {
    "\u0300",  # huyền (grave)
    "\u0301",  # sắc (acute)
    "\u0309",  # hỏi (hook above)
    "\u0303",  # ngã (tilde)
    "\u0323",  # nặng (dot below)
}
_COMBINING_VOWEL_MODS: Set[str] = {
    "\u0302",  # â, ê, ô
    "\u0306",  # ă
    "\u031b",  # ơ, ư
}

# Thuật ngữ thể thao & thương hiệu cốt lõi (kiểm tra Levenshtein == 1)
CORE_SPORTS_TERMS: Tuple[str, ...] = (
    "Pickleball",
    "Badminton",
    "Tennis",
    "SPORTY",
    "Matchmaking",
    "VietQR",
    "Kitchen",
    "Volley",
    "Tournament",
    "Futsal",
    "Backhand",
    "Forehand",
    "Topspin",
    "Footwork",
)

# Danh sách trắng rộng (0 dương tính giả cho bài viết thể thao & kỹ thuật chuẩn)
WHITELIST_TERMS: frozenset[str] = frozenset({
    # Brand & SPORTY ecosystem
    "sporty", "sport", "sports", "vietqr", "matchmaking", "leaderboard", "elo", "dupr", "nvz",
    "checkin", "check-in", "checkout", "check-out", "voucher", "booking", "app", "online", "offline",
    "vip", "pro", "master", "masters", "mini", "open", "cup", "club", "mvp", "fairplay", "fair-play",
    "early", "bird", "flash", "sale", "combo", "promo", "code", "bonus", "perk", "perks", "slot", "slots",
    "off-peak", "offpeak", "peak", "prime", "qr", "gps", "led", "webp", "png", "jpg", "jpeg",
    "ai", "local", "ollama", "cpu", "gpu", "vram", "seo", "google", "news", "readability", "eeat", "e-e-a-t",
    "serp", "blog", "post", "feed", "page", "link", "url", "api", "json", "html", "pdf", "wifi",
    # Sports & federations
    "pickleball", "badminton", "tennis", "football", "soccer", "futsal", "basketball", "volleyball",
    "fiba", "fifa", "bwf", "itf", "atp", "wta", "uefa", "afc", "vff", "aff", "nba", "vba", "sea", "asean",
    # Techniques, court, equipment & fitness
    "kitchen", "dink", "volley", "non-volley", "two-bounce", "double-bounce", "bounce", "third", "shot",
    "backhand", "forehand", "smash", "drop", "slice", "serve", "topspin", "spin", "drive", "lob",
    "footwork", "warm-up", "warmup", "cool-down", "cooldown", "split", "step", "lunge", "lunges",
    "reset", "hands", "battle", "erne", "stacking", "switching", "poach", "clear", "lift", "flick", "push",
    "pressing", "counter", "tiki-taka", "wingback", "striker", "keeper", "scanning", "layup", "dunk",
    "rebound", "assist", "steal", "fadeaway", "crossover", "box-out", "pick-and-roll", "screen",
    "turf", "tf", "fg", "ag", "ic", "sg", "mg", "indoor", "outdoor", "court", "courts", "acrylic", "pvc",
    "carbon", "raw", "kevlar", "graphite", "nylon", "latex", "pu", "eva", "tpu", "mesh", "foam", "gel",
    "paddle", "racket", "racquet", "grip", "overgrip", "string", "stringing", "tension", "sweet", "spot",
    "even", "balance", "head", "heavy", "stiff", "medium", "soft", "hard", "pop", "control", "power",
    "hiit", "cardio", "core", "plank", "squat", "squats", "burpee", "rotator", "cuff", "pronation",
    "supination", "elbow", "ankle", "knee", "hamstring", "stretch", "stretching", "recovery", "hydration",
    "electrolyte", "protein", "carb", "carbs", "omega", "vitamin", "fitness", "gym", "yoga", "sprint",
    # Measurements, categories & abbreviations
    "3u", "4u", "5u", "2u", "g4", "g5", "u17", "u19", "u21", "u23", "3x3", "5x5", "5v5", "7v7", "11v11",
    "1v1", "2v2", "v1", "v2", "v3", "h2", "h3", "2d", "3d", "4k", "hd", "lbs", "lb", "kg", "cm", "mm", "oz",
    "vnd", "vn", "hcm", "tphcm", "tp", "hn", "dn", "q1", "q2", "q3", "q4", "q5", "q6", "q7", "q8", "q9",
    "q10", "q11", "q12", "am", "pm", "vs", "ok", "etc", "max", "min", "top", "hot", "new", "best", "pro",
    "co2", "o2", "b1", "b6", "b12", "iso", "spf", "uv",
    # Common safe English words & sports brands that can appear legitimately in VN sports articles
    "game", "games", "set", "sets", "match", "matches", "point", "points", "score", "team", "teams",
    "player", "players", "coach", "fans", "fan", "rank", "ranking", "level", "skill", "skills", "drill",
    "drills", "zone", "transition", "line", "lines", "net", "ball", "shoe", "shoes", "gear", "kit",
    "review", "reviews", "preview", "view", "views", "follow", "flow", "slow", "low", "now", "how",
    "new", "few", "row", "raw", "law", "draw", "show", "grow", "know", "crew", "view", "win", "wins",
    "winner", "full", "free", "fair", "play", "off", "fit", "fast", "first", "half", "self", "staff",
    "golf", "surf", "brief", "chief", "roof", "proof", "stiff", "stuff", "quiz", "jazz", "buzz", "zero",
    "size", "prize", "zoom", "box", "mix", "fix", "flex", "extra", "smart", "safe", "live", "time",
    "weekend", "morning", "night", "summer", "winter", "season", "league", "series", "tour", "final",
    "semi", "quarter", "round", "robin", "knockout", "group", "bracket", "seed", "tiebreak", "deuce",
    "ace", "fault", "let", "fly", "double", "single", "mixed", "duo", "solo", "squad", "pack", "pass",
    "silver", "gold", "platinum", "diamond", "standard", "basic", "premium", "classic", "modern",
    "auto", "manual", "hybrid", "sync", "quick", "ready", "start", "event", "events", "festival", "fest",
    "guide", "tip", "tips", "faq", "rule", "rules", "fact", "facts", "data", "stat", "stats", "info",
    "media", "brand", "store", "shop", "cafe", "lounge", "locker", "parking", "arena", "stadium",
    "center", "centre", "complex", "park", "hub", "studio", "challenge", "championship", "champion",
    "community", "friendly", "all-star", "allstar", "super", "mega", "ultra", "plus", "lite", "micro",
    "yonex", "lining", "li-ning", "victor", "mizuno", "asics", "nike", "adidas", "puma", "wilson",
    "babolat", "head", "joola", "selkirk", "franklin", "crbn", "paddletek", "gearbox", "engage", "diadem",
    "molten", "spalding", "mikasa", "kamito", "wika", "jogarbola", "zocker", "decathlon", "artengo",
    "momo", "zalopay", "vnpay", "napas", "zalo", "facebook", "youtube", "tiktok", "instagram", "strava",
    # Proper Vietnamese highland / ethnic names with 'k' coda or non-standard clusters
    "đắk", "lắk", "đăk", "lăk", "krông", "pleiku", "kon", "tum", "buôn",
})

# Các cụm từ lỗi chính tả tiếng Việt & thể thao phổ biến (so khớp NFC không phân biệt hoa/thường, KHÔNG bỏ dấu)
COMMON_VN_TYPOS: Dict[str, str] = {
    # Sports & brand common typos
    "picklebal": "Pickleball",
    "pickeball": "Pickleball",
    "pikleball": "Pickleball",
    "pickleballl": "Pickleball",
    "badmiton": "Badminton",
    "badmintion": "Badminton",
    "tenis": "Tennis",
    "tenniss": "Tennis",
    "matchmakin": "Matchmaking",
    "tournamnet": "Tournament",
    "turnament": "Tournament",
    "vietrq": "VietQR",
    # Multi-word & accented VN typos
    "khai truong": "khai trương",
    "thi đấú": "thi đấu",
    "thi dau": "thi đấu",
    "chống trựơt": "chống trượt",
    "chong truot": "chống trượt",
    "cầu lồng": "cầu lông",
    "cau long": "cầu lông",
    "bóng rỗ": "bóng rổ",
    "bong ro": "bóng rổ",
    "bóng da": "bóng đá",
    "bong da": "bóng đá",
    "khuyen mai": "khuyến mãi",
    "khuyến mai": "khuyến mãi",
    "giai dau": "giải đấu",
    "giải đấú": "giải đấu",
    "dat san": "đặt sân",
    "đặt san": "đặt sân",
    "vo dich": "vô địch",
    "chuyen nghiep": "chuyên nghiệp",
    "the thao": "thể thao",
    "quoc te": "quốc tế",
    "thoi gian": "thời gian",
    "chuan bi": "chuẩn bị",
    "doi ngu": "đội ngũ",
    "khach hang": "khách hàng",
    "uu dai": "ưu đãi",
    "mien phi": "miễn phí",
    "tieu chuan": "tiêu chuẩn",
    "ky thuat": "kỹ thuật",
    "chien thuat": "chiến thuật",
    "cong dong": "cộng đồng",
    "dang ky": "đăng ký",
    "su kien": "sự kiện",
    "tap luyen": "tập luyện",
    "chan thuong": "chấn thương",
    "khoi dong": "khởi động",
    "dinh duong": "dinh dưỡng",
    "the luc": "thể lực",
    "san bai": "sân bãi",
    "dung cu": "dụng cụ",
    "van dong vien": "vận động viên",
    "truc tuyen": "trực tuyến",
    "trai nghiem": "trải nghiệm",
    "chat luong": "chất lượng",
    "phat trien": "phát triển",
    "co so": "cơ sở",
    "he thong": "hệ thống",
    "thu duc": "Thủ Đức",
    "san choi": "sân chơi",
    "luat choi": "luật chơi",
    # Single-word corrupted diacritics
    "trựơt": "trượt",
    "đấú": "đấu",
    "nướć": "nước",
    "bướć": "bước",
    "đượć": "được",
}

# Compile ALL typo dictionary entries (VN typos + static KB entity typos) into ONE fast single-pass regex
_TYPO_LOOKUP_NORM: Dict[str, str] = {
    re.sub(r"\s+", " ", k.lower()).strip(): v
    for k, v in COMMON_VN_TYPOS.items()
}
_KB_STRICT_TYPO_MAP_NORM: Dict[str, str] = {
    re.sub(r"\s+", " ", k.lower()).strip(): v
    for k, v in get_kb_strict_typo_map().items()
}
for _kb_wrong, _kb_right in _KB_STRICT_TYPO_MAP_NORM.items():
    _TYPO_LOOKUP_NORM.setdefault(_kb_wrong, _kb_right)
_KB_STRICT_TYPO_KEYS: frozenset[str] = frozenset(_KB_STRICT_TYPO_MAP_NORM.keys())
_TYPO_SINGLE_WORDS: frozenset[str] = frozenset(k for k in _TYPO_LOOKUP_NORM if " " not in k and "-" not in k)
_TYPO_MULTI_PHRASES: Tuple[str, ...] = tuple(k for k in _TYPO_LOOKUP_NORM if " " in k or "-" in k)

_TYPO_ALT_PARTS: List[str] = [
    re.escape(wrong).replace(r"\ ", r"\s+")
    for wrong in sorted(_TYPO_LOOKUP_NORM.keys(), key=lambda k: (-len(k), k))
]
_COMBINED_TYPO_RE: re.Pattern[str] = re.compile(
    rf"(?<![\wÀ-ỹ])(?:{'|'.join(_TYPO_ALT_PARTS)})(?![\wÀ-ỹ])",
    re.IGNORECASE,
)

# Fabricated Sino-Vietnamese LLM compounds & machine-translation calques -> severity="error", category="SPELLING"
FABRICATED_COMPOUND_CALQUES: Dict[str, str] = {
    "ghi bàn từ các vị trí không thường trực": "dứt điểm bất ngờ từ tuyến hai",
    "các vị trí không thường trực": "các mũi nhọn băng lên từ tuyến hai",
    "vị trí không thường trực": "các mũi nhọn băng lên từ tuyến hai",
    "đội hình đáng ngưỡng chấp": "chiều sâu đội hình giàu sức cạnh tranh",
    "cuộc so đấu chiến thắng": "bản lĩnh định đoạt chiến thắng",
    "so đấu chiến thắng": "định đoạt chiến thắng",
    "đáng ngưỡng chấp": "giàu sức cạnh tranh",
    "cuộc so đấu": "cuộc so tài",
    "ngưỡng chấp": "tranh chấp quyết liệt",
    "kịch trạng": "thế trận kịch tính",
    "so đấu": "so tài",
    "phản kích trạng": "thế phản công nhanh",
    "đỉnh cấp đối quyết": "màn so tài đỉnh cao",
    "tấn công hình thái": "thế trận tấn công",
    "chiến đấu lực": "sức chiến đấu",
    "kỹ thuật hóa cao": "kỹ thuật chuẩn xác",
}
_COMPOUND_CALQUE_LOOKUP: Dict[str, str] = {
    re.sub(r"\s+", " ", k.lower()).strip(): v
    for k, v in FABRICATED_COMPOUND_CALQUES.items()
}
_COMPOUND_KEYS_TUPLE: Tuple[str, ...] = tuple(_COMPOUND_CALQUE_LOOKUP.keys())
_COMPOUND_ALT_PARTS: List[str] = [
    re.escape(k).replace(r"\ ", r"\s+")
    for k in sorted(_COMPOUND_CALQUE_LOOKUP.keys(), key=lambda s: (-len(s), s))
]
_COMBINED_COMPOUND_RE: re.Pattern[str] = re.compile(
    rf"(?<![\wÀ-ỹ])(?:{'|'.join(_COMPOUND_ALT_PARTS)})(?![\wÀ-ỹ])",
    re.IGNORECASE,
)

# Cliché stems monitored for >= 3 repetitions across an article (GOOGLE_NEWS_STYLE warning)
_CLICHE_STEM_SYNONYMS: Dict[str, Tuple[str, ...]] = {
    "bữa tiệc": ("màn so tài", "cuộc tranh tài", "trận đấu giàu cảm xúc"),
    "hứa hẹn mang đến": ("mở ra nhiều điểm nhấn về", "tạo nên nhịp độ giàu sức sống với"),
    "cuộc đối đầu đẳng cấp": ("màn chạm trán giàu toan tính", "cuộc so kè cân não"),
    "trận cầu đỉnh cao": ("màn so tài tâm điểm", "cuộc đối đầu giàu nhịp độ"),
    "mãn nhãn": ("giàu cảm xúc", "sắc nét"),
}
_CLICHE_STEM_PATTERNS: Dict[str, re.Pattern[str]] = {
    stem: re.compile(rf"(?<![\wÀ-ỹ]){re.escape(stem)}(?![\wÀ-ỹ])", re.IGNORECASE)
    for stem in _CLICHE_STEM_SYNONYMS
}

# Sport-specific technical terminology sets for E-E-A-T depth audit (accent-stripped lower)
_SPORT_TECHNICAL_TERMS: Dict[str, Tuple[str, ...]] = {
    "Bóng đá": (
        "pressing", "gegenpressing", "phan cong", "cu ly doi hinh", "so do", "2-3-1", "4-3-3",
        "4-2-3-1", "3-2-5", "chuyen trang thai", "tuyen giua", "hanh lang bien", "hanh lang trong",
        "half-space", "trung ve", "tien ve", "tien dao", "hau ve bien", "viet vi", "dinh tf",
        "co nhan tao", "tinh huong co dinh", "phat goc", "thu mon", "kiem soat bong",
        "phong ngu khu vuc", "boc lot", "futsal", "fixo", "pivot", "san 7", "san 5",
    ),
    "Pickleball": (
        "dink", "kitchen", "nvz", "non-volley", "volley", "third shot", "hai nhip nay",
        "two-bounce", "paddle", "vot", "giao bong", "danh doi", "bat luoi", "drop shot",
        "drive", "lob", "reset", "san cung", "mat san", "luoi", "co tay", "16mm", "14mm", "carbon",
    ),
    "Cầu lông": (
        "smash", "dap cau", "bo nho", "drop shot", "phong cau", "clear", "buoc tach chan",
        "split step", "footwork", "cang cuoc", "lbs", "tham pvc", "bwf", "cau long doi",
        "len luoi", "phan tat", "drive", "backhand", "forehand", "pronation", "3u", "4u",
    ),
    "Tennis": (
        "serve", "volley", "topspin", "slice", "backhand", "forehand", "giao bong",
        "tra giao bong", "len luoi", "tiebreak", "deuce", "san cung", "san dat nen",
        "grand slam", "footwork", "split step", "baseline", "semi-western", "acrylic",
    ),
    "Bóng rổ": (
        "pick and roll", "yem tro", "3x3", "5x5", "fiba", "rebound", "layup", "nem ro",
        "nem 3 diem", "phong thu kem nguoi", "phong thu khu vuc", "switch", "spacing",
        "dan bong", "crossover", "box-out", "assist", "steal", "shot clock", "cat ro",
    ),
}
_SPORT_TECH_PATTERNS: Dict[str, re.Pattern[str]] = {
    sp: re.compile(
        rf"(?<![a-z0-9])(?:{'|'.join(re.escape(t) for t in sorted(terms, key=len, reverse=True))})(?![a-z0-9])"
    )
    for sp, terms in _SPORT_TECHNICAL_TERMS.items()
}

# Pre-bucketed length maps for O(1)-bucket Levenshtein==1 lookups
_CORE_TERMS_BY_LEN: Dict[int, List[Tuple[str, str]]] = {}
for _ct in CORE_SPORTS_TERMS:
    _CORE_TERMS_BY_LEN.setdefault(len(_ct), []).append((_ct.lower(), _ct))

# Extend whitelist with canonical KB entity vocabulary (clubs/leagues/terms -> 0 false positives)
_KB_VOCAB = get_kb_canonical_vocab()
_KB_LATIN_CANON = get_kb_latin_canonical_words()
_KB_LATIN_BY_LEN: Dict[int, List[Tuple[str, str]]] = {}
for _kb_low_w, (_kb_canon_w, _) in _KB_LATIN_CANON.items():
    _KB_LATIN_BY_LEN.setdefault(len(_kb_low_w), []).append((_kb_low_w, _kb_canon_w))
WHITELIST_TERMS = WHITELIST_TERMS | _KB_VOCAB | frozenset({
    "liverpool", "chelsea", "arsenal", "barcelona", "madrid", "bayern", "munich", "manchester",
    "united", "city", "premier", "champions", "gegenpressing", "anfield", "stamford", "bridge",
    "emirates", "etihad", "bernabeu", "allianz", "trafford", "masia", "bundesliga", "wimbledon",
    "roland", "garros", "australian", "fiba", "shot", "clock", "spacing", "switch", "screen",
    "pronation", "semi-western", "baseline", "acrylic", "dinking", "dropshot", "fixo", "pivot", "ala",
    "old", "theatre", "dreams", "devils", "stretford", "busby", "ferguson", "cantona", "rooney",
    "beckham", "giggs", "scholes", "charlton", "treble", "heritage", "academy", "derby",
    "camp", "nou", "san", "siro", "legend", "glory", "asian", "carrington",
    "chạy", "bộ", "học", "đường", "tuyển", "nữ",
    "marathon", "jogging", "trail", "pace", "cadence", "endurance",
    "olympic", "olympics", "thomas", "uber", "sudirman", "poona", "battledore", "shuttlecock",
    "seagames", "women", "female", "golden", "school", "running", "runner", "runners",
    "garmin", "coros", "world",
    "mobility", "flexibility", "aerobic", "anaerobic", "vo2", "bpm", "tempo",
    "interval", "intervals", "pilates", "calisthenics", "strides",
})

# LRU cache for pre-fitted CPU TF-IDF recent-article corpora (keeps FAST_CPU < 10ms!)
_DEDUP_CORPUS_CACHE: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_DEDUP_CORPUS_CACHE_MAX = 8

_CANONICAL_CASING_TERMS: Set[str] = {
    "Pickleball", "Badminton", "Tennis", "SPORTY", "Matchmaking", "VietQR",
    "Kitchen", "Volley", "Tournament", "Futsal", "Thủ Đức",
    "Liverpool", "Chelsea", "Arsenal", "Manchester United", "Manchester City",
    "Tottenham Hotspur", "Newcastle United", "Aston Villa", "Real Madrid",
    "Barcelona", "Atletico Madrid", "Bayern Munich", "Borussia Dortmund",
    "Bayer Leverkusen", "Inter Milan", "AC Milan", "Juventus", "Napoli",
    "Paris Saint-Germain", "Premier League", "Champions League", "Europa League",
    "La Liga", "Serie A", "Bundesliga", "V-League", "ASEAN Cup", "Gegenpressing",
    "DUPR", "Paddle Carbon", "BWF", "Smash", "Drop Shot", "ATP", "Serve & Volley",
    "Tie-break", "Topspin", "Grand Slam", "NBA", "FIBA 3x3", "Pick and Roll",
    "Third Shot Drop", "Dink",
}

# Vietnamese syllable validation (valid onsets & codas)
_VN_VALID_ONSETS: Tuple[str, ...] = (
    "ngh", "ng", "nh", "ch", "gh", "gi", "kh", "ph", "qu", "th", "tr", "kr",
    "b", "c", "d", "đ", "g", "h", "k", "l", "m", "n", "p", "r", "s", "t", "v", "x",
    "",
)
_VN_VALID_CODAS: frozenset[str] = frozenset({"", "c", "ch", "m", "n", "ng", "nh", "p", "t", "k"})
_VN_BASE_VOWELS: frozenset[str] = frozenset("aăâeêioôơuưy")

# Clickbait & chatbot leak phrases
_CLICKBAIT_PHRASES: Tuple[str, ...] = (
    "cực sốc",
    "chấn động",
    "không thể tin nổi",
    "gây bão mạng",
    "bật ngửa",
    "choáng váng",
    "sốc toàn tập",
)
_EXTRA_CHATBOT_PHRASES: Tuple[str, ...] = (
    "inbox shop",
    "em tư vấn",
    "ib shop",
    "nhắn tin cho em",
    "em hỗ trợ",
)
_ALL_CHATBOT_PHRASES: Tuple[str, ...] = tuple(dict.fromkeys(CHATBOT_LEAKAGE_PHRASES + _EXTRA_CHATBOT_PHRASES))

# Pre-compiled clickbait, chatbot, foreign-script & token regexes (zero per-request re.compile)
_CLICKBAIT_COMPILED: Tuple[Tuple[str, str, re.Pattern[str], re.Pattern[str]], ...] = tuple(
    (
        cb,
        _strip_accents_lower(cb),
        re.compile(rf"(?<![\wÀ-ỹ]){re.escape(cb)}(?![\wÀ-ỹ])", re.IGNORECASE),
        re.compile(rf"(?<![a-z0-9]){re.escape(_strip_accents_lower(cb))}(?![a-z0-9])", re.IGNORECASE),
    )
    for cb in _CLICKBAIT_PHRASES
)
_COMBINED_CLICKBAIT_NO_ACC_RE = re.compile(
    rf"(?<![a-z0-9])(?:{'|'.join(re.escape(x[1]) for x in _CLICKBAIT_COMPILED)})(?![a-z0-9])"
)
_IMPACT_SHOCK_BEFORE_RE = re.compile(
    r"(?:giam(?:\s+(?:thieu|bot|nhe|toi\s+da))?|hap\s+thu|han\s+che|chong|tranh|phan\s+tan|khu)\s+(?:luc\s+|tac\s+dong\s+)?$"
)
_IMPACT_SHOCK_AFTER_RE = re.compile(
    r"^\s+(?:len|xuong|vao|toi|den|cho|cua|khop|xuong|bap|got|co|cot\s+song|ban\s+chan|dau\s+goi|mat\s+ca|co\s+the|khi\s+tiep\s+dat)\b"
)


def _is_exempt_clickbait_occurrence(cb_no: str, src_text: str, start: int, end: int) -> bool:
    """Exempt neutral biomechanical impact-shock uses of 'chấn động' (e.g. 'giảm chấn động cho xương khớp')."""
    if cb_no != "chan dong":
        return False
    before_no = _strip_accents_lower(src_text[max(0, start - 30):start])
    after_no = _strip_accents_lower(src_text[end:min(len(src_text), end + 30)])
    return bool(_IMPACT_SHOCK_BEFORE_RE.search(before_no) or _IMPACT_SHOCK_AFTER_RE.search(after_no))
_CHATBOT_COMPILED: Tuple[Tuple[str, str, Tuple[str, ...], re.Pattern[str], re.Pattern[str]], ...] = tuple(
    (
        ph,
        _strip_accents_lower(ph),
        tuple(_strip_accents_lower(ph).split()),
        re.compile(rf"(?<![a-z0-9]){re.escape(_strip_accents_lower(ph))}(?![a-z0-9])"),
        re.compile(rf"(?<![\wÀ-ỹ]){re.escape(ph)}(?![\wÀ-ỹ])", re.IGNORECASE),
    )
    for ph in _ALL_CHATBOT_PHRASES
)
_COMBINED_CHATBOT_NO_ACC_RE = re.compile(
    rf"(?<![a-z0-9])(?:{'|'.join(re.escape(x[1]) for x in _CHATBOT_COMPILED)})(?![a-z0-9])"
)
_FOREIGN_SCRIPT_RE = re.compile(
    r"[^\s]*(?:[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff\ufffd])[^\s]*"
)
_VNI_TOKEN_RE = re.compile(r"[A-Za-zÀ-ỹ]{2,}[1-9]")
_VNI_END_RE = re.compile(r"[À-ỹ][1-9]$")
_ALPHA_WORD_RE = re.compile(r"[A-Za-zÀ-ỹ]+")
_WORD_NUM_RE = re.compile(r"[A-Za-zÀ-ỹ0-9]+")
_MULTI_PUNCT_RE = re.compile(r"[!?]{2,}")
_MISPLACED_FIRST_VOWEL_CHARS: frozenset[str] = frozenset(
    "ừứửữựìíỉĩịùúủũụỳýỷỹỵỪỨỬỮỰÌÍỈĨỊÙÚỦŨỤỲÝỶỸỴ"
)

# Known SPORTY branch extractor regex
_SPORTY_BRANCH_RE = re.compile(
    r"\b(SPORTY\s+(?:Cơ\s+sở\s+)?(?:Thủ\s+Đức|Quận\s+\d+|Tân\s+Bình|Bình\s+Thạnh|Phú\s+Nhuận|Gò\s+Vấp|Tân\s+Phú|Bình\s+Tân|Hà\s+Nội|Đà\s+Nẵng|TP\.?\s*HCM|Cần\s+Thơ|Hải\s+Phòng))\b",
    re.IGNORECASE,
)
_GENERIC_BRANCH_RE = re.compile(
    r"\b(?:Cơ\s+sở|Chi\s+nhánh|Cụm\s+sân)\s+(?:SPORTY\s+)?(Thủ\s+Đức|Quận\s+\d+|Tân\s+Bình|Bình\s+Thạnh|Phú\s+Nhuận|Gò\s+Vấp|Tân\s+Phú|Hà\s+Nội|Đà\s+Nẵng)\b",
    re.IGNORECASE,
)

# Mask markdown links/images, internal paths, and inline code before spell-scanning
_MASK_PATTERNS: Tuple[re.Pattern[str], ...] = (
    re.compile(r"!\[[^\]]*\]\([^)]+\)"),
    re.compile(r"\]\([^)]+\)"),
    re.compile(r"https?://[^\s\"'<>)]+", re.IGNORECASE),
    re.compile(r"(?:^|(?<=[\s(\"'`]))/(?:api|fields|tournaments|matchmaking|news|uploads|booking)[/\w.?=&%-]*", re.IGNORECASE),
    re.compile(r"`[^`]+`"),
)

_TOKEN_RE = re.compile(r"[A-Za-zÀ-ỹ0-9]+(?:-[A-Za-zÀ-ỹ0-9]+)*")
_VN_STOPWORDS_KW: frozenset[str] = frozenset({
    "và", "của", "các", "cho", "với", "trong", "được", "một", "những", "tại",
    "từ", "này", "khi", "để", "là", "có", "không", "cũng", "như", "về", "trên",
    "bạn", "cùng", "theo", "sẽ", "đã", "đang", "rất", "hơn", "nhất", "giúp",
    "nên", "thì", "hay", "hoặc", "nhưng", "vì", "do", "nếu", "mà", "qua", "lại",
    "ra", "vào", "đến", "mỗi", "người", "cách", "làm", "nhiều", "ít", "hãy",
    "ngày", "tháng", "năm", "mới", "ngay", "tốt", "chuẩn", "hiệu", "quả",
})

# Map internal issue types to the 6 unified frontend/backend categories
_TYPE_TO_UNIFIED_CATEGORY: Dict[str, str] = {
    "SPELLING": "SPELLING",
    "FACT_MISMATCH": "FACT_CHECK",
    "FACT_CHECK": "FACT_CHECK",
    "GOOGLE_NEWS_STYLE": "GOOGLE_NEWS_STYLE",
    "GOOGLE_SEO": "GOOGLE_SEO",
    "SEO_KEYWORDS": "GOOGLE_SEO",
    "READABILITY": "READABILITY",
    "EEAT_TITLE": "EEAT",
    "EEAT": "EEAT",
    "COURT_TIP": "GOOGLE_NEWS_STYLE",
    "CTA_MISMATCH": "EEAT",
    "COPYRIGHT": "EEAT",
}

_DEFAULT_EXPERT_COURT_TIPS: Dict[str, str] = {
    "Pickleball": (
        "Hãy dành 8–10 phút khởi động khớp cổ tay, gối và tập Dink mềm trong khu vực Kitchen. "
        "Nên mang giày sân cứng bám tốt để hạn chế lật cổ chân khi thi đấu tại SPORTY."
    ),
    "Cầu lông": (
        "Dành 10 phút làm nóng khớp vai, cổ tay và tập bước tách chân trước mỗi set đấu. "
        "Chọn giày đế cao su bám thảm PVC giúp bảo vệ đầu gối khi lên lưới tại SPORTY."
    ),
    "Bóng đá": (
        "Khởi động động 10 phút với các bài xoay cổ chân và nâng cao đùi trước giờ bóng lăn. "
        "Nên chọn giày đinh TF phù hợp mặt cỏ nhân tạo để giảm nguy cơ căng cơ tại SPORTY."
    ),
    "Tennis": (
        "Làm nóng kỹ khớp vai, khuỷu tay và bổ sung nước điện giải mỗi 15–20 phút giữa các game. "
        "Giữ nhịp thở ổn định giúp duy trì cảm giác bóng bền bỉ trên sân cứng SPORTY."
    ),
    "Bóng rổ": (
        "Khởi động kỹ cổ chân, đầu gối bằng các bước chùng chân trước khi vào trận đấu. "
        "Ưu tiên giày bóng rổ có đệm giảm chấn tốt để bảo vệ khớp khi bật nhảy tại SPORTY."
    ),
    "Thể thao chung": (
        "Dành 8–10 phút khởi động toàn thân, bổ sung đủ nước điện giải và giãn cơ nhẹ sau trận. "
        "Duy trì lịch vận động đều đặn giúp phục hồi thể lực nhanh và tránh chấn thương cùng SPORTY."
    ),
}

_UPPERCASE_ALLOW_ACRONYMS: frozenset[str] = frozenset({
    "SPORTY", "VIP", "ELO", "DUPR", "NVZ", "BWF", "ITF", "ATP", "WTA", "FIBA", "FIFA",
    "UEFA", "AFC", "VFF", "AFF", "NBA", "VBA", "LED", "QR", "GPS", "AI", "MVP", "SEO",
    "VND", "VNĐ", "HCM", "VN", "TP.HCM", "HIIT", "PVC", "TF", "FG", "AG", "IC", "PU",
    "5W1H", "E-E-A-T", "PRO", "CUP", "OPEN", "HOT", "LIVE", "FREE", "NEW", "TOP",
})

# =============================================================================
# STAGE 3/3 PRE-COMPILED PATTERNS: STRICT TIMELINE, TENSE & MANDATORY-POINT LOCK
# =============================================================================

_MATCH_RECAP_FUTURE_TENSE_MAP: Dict[str, str] = {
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
_MATCH_RECAP_FUTURE_TENSE_RE: re.Pattern[str] = re.compile(
    r"(?<![\wÀ-ỹ])(?:"
    + "|".join(
        re.escape(k).replace(r"\ ", r"\s+")
        for k in sorted(_MATCH_RECAP_FUTURE_TENSE_MAP.keys(), key=lambda s: (-len(s), s))
    )
    + r")(?![\wÀ-ỹ])",
    re.IGNORECASE,
)

# Gate A / Gate B scoreline detectors (excludes 3-part formations like 4-3-3, 4-2-3-1, 2-3-1 via boundary lookaround)
_SCORE_VERB_PATTERN = (
    r"(?:thắng(?:\s+đậm|\s+lợi|\s+sát\s+nút|\s+kịch\s+tính|\s+nhẹ|\s+nhàng)?|"
    r"hạ(?:\s+gục)?|đánh\s+bại|vượt\s+qua|thua(?:\s+đau|\s+đậm|\s+sát\s+nút)?|"
    r"hòa(?:\s+nhau)?|tỷ\s+số|tỉ\s+số|chung\s+cuộc|đè\s+bẹp|vùi\s+dập|kết\s+quả)"
)
_GATE_SCORE_VERB_RE: re.Pattern[str] = re.compile(
    rf"{_SCORE_VERB_PATTERN}[^.!?\n]{{0,42}}?(?<![/\d:-])\b(\d{{1,2}})\s*[-–:]\s*(\d{{1,2}})\b(?![/\d:-])",
    re.IGNORECASE,
)
_GATE_SCORE_BEFORE_MIN_RE: re.Pattern[str] = re.compile(
    r"(?<![/\d:-])\b(\d{1,2})\s*[-–]\s*(\d{1,2})\b(?![/\d:-])[^.!?\n]{0,28}?"
    r"(?:(?:ở|vào|tại)\s+phút|phút(?:\s+thứ)?\s+\d{1,3}|\b\d{1,3}(?:\+\d{1,2})?['’])",
    re.IGNORECASE,
)
_GATE_DIRECT_TEAM_SCORE_RE: re.Pattern[str] = re.compile(
    r"\b([A-ZÀ-Ỹ][A-Za-zÀ-ỹ.]{1,20}(?:\s+[A-ZÀ-Ỹ][A-Za-zÀ-ỹ.]{1,18})?)\s+"
    r"(?<![/\d:-])(\d{1,2})\s*[-–]\s*(\d{1,2})(?![/\d:-])\s+"
    r"([A-ZÀ-Ỹ][A-Za-zÀ-ỹ.]{1,20}(?:\s+[A-ZÀ-Ỹ][A-Za-zÀ-ỹ.]{1,18})?)\b"
)
# Goal/event minute claim detector (matches "phút 89", "ở phút thứ 75", "89'", "45+2'"; NEVER matches "90 phút", "10 phút")
_GOAL_MINUTE_CLAIM_RE: re.Pattern[str] = re.compile(
    r"(?:(?:ở|vào|tại|đến)\s+)?(?:phút(?:\s+thứ)?\s+(\d{1,3})(?:\+(\d{1,2}))?(?![a-zA-ZÀ-ỹ0-9])|"
    r"(?<![\d.,])(\d{1,3})(?:\+(\d{1,2}))?['’](?![a-zA-ZÀ-ỹ0-9]))",
    re.IGNORECASE,
)
_STANDALONE_LOCKED_MINUTE_RE: re.Pattern[str] = re.compile(
    r"(?:phút(?:\s+thứ)?\s+(\d{1,3})(?:\+(\d{1,2}))?(?![a-zA-ZÀ-ỹ0-9])|"
    r"(?<![\d.,])(\d{1,3})(?:\+(\d{1,2}))?['’](?![a-zA-ZÀ-ỹ0-9]))",
    re.IGNORECASE,
)
_SCORE_CONTEXT_SAFE_TOKENS: Tuple[str, ...] = (
    "so do", "doi hinh", "zone", "khu vuc", "san 5", "san 7", "5-7", "1-3 san",
    "duong chuyen", "buoc", "nhip", "buoi", "ngay", "tuan", "thang", "nam",
    "gio", "giay", "cm", "mm", "kg", "lbs", "inch", "gam", "gram", "oz", "m ",
    "khoang", "tu ", "phan san", "do cao", "do day", "trong luong", "muc cang",
)
_INTERIM_SCORE_CUES: Tuple[str, ...] = (
    "hiep 1", "hiep mot", "hiep dau", "mo ty so", "mo ti so", "go hoa",
    "san bang", "tam dan", "dan truoc", "rut ngan", "nang ty so len", "nang ti so len",
)
_SCORING_EVENT_CONTEXT_CUES: Tuple[str, ...] = (
    "ghi ban", "an dinh", "lap cong", "mo ty so", "mo ti so", "go hoa",
    "san bang", "sut tung", "dut diem", "danh dau", "phat den", "penalty",
    "the do", "ban thang", "nang ty so", "rut ngan", "tai lap", "sut phat",
)
_DURATION_MINUTE_EXCLUSION_CUES: Tuple[str, ...] = (
    "het phut", "den het", "suot", "tron ven", "ket thuc", "khoi dong",
    "gian co", "hiep dau", "nghi giua", "tu phut 1",
)
_MANDATORY_CORE_STOPWORDS: frozenset[str] = frozenset({
    "va", "cua", "cac", "cho", "voi", "trong", "duoc", "mot", "nhung", "tai",
    "tu", "nay", "khi", "de", "la", "co", "khong", "cung", "nhu", "ve", "tren",
    "kha", "nang", "cach", "van", "diem", "yeu", "to", "phan", "tich", "nhan",
    "manh", "luu", "cau", "tap", "trung", "neu", "bat", "bai", "viet", "can",
    "phai", "ban", "linh", "su", "tinh", "do", "rat", "nhieu", "hon", "nhat",
    "o", "tai", "vao", "ra", "qua", "lai", "theo", "hay", "hoac", "nhung",
})

# Stage 4: Lookup intents, goal-role patterns, possession-direction & fabricated-achievement patterns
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

_GOAL_ROLE_SPECS: Tuple[Tuple[str, re.Pattern[str], str], ...] = (
    (
        "OPEN",
        re.compile(
            r"(?:mở\s+t[ỷỉ]\s+số|khai\s+thông\s+thế\s+bế\s+tắc|ghi\s+bàn\s+thắng\s+đầu\s+tiên)",
            re.IGNORECASE,
        ),
        "mở tỷ số",
    ),
    (
        "EQUALIZE",
        re.compile(
            r"(?:gỡ\s+hòa|san\s+bằng\s+(?:t[ỷỉ]\s+số|cách\s+biệt))",
            re.IGNORECASE,
        ),
        "gỡ hòa",
    ),
    (
        "DECIDE",
        re.compile(
            r"(?:ấn\s+định\s+(?:t[ỷỉ]\s+số|chiến\s+thắng|thắng\s+lợi|kết\s+quả|\d\s*[-–]\s*\d)|ghi\s+bàn\s+ấn\s+định)",
            re.IGNORECASE,
        ),
        "ấn định tỷ số",
    ),
    (
        "EXTEND",
        re.compile(
            r"(?:nhân\s+đôi\s+cách\s+biệt|nới\s+rộng\s+cách\s+biệt|nâng\s+t[ỷỉ]\s+số)",
            re.IGNORECASE,
        ),
        "nâng tỷ số",
    ),
    (
        "REDUCE",
        re.compile(
            r"(?:rút\s+ngắn\s+(?:t[ỷỉ]\s+số|cách\s+biệt))",
            re.IGNORECASE,
        ),
        "rút ngắn tỷ số",
    ),
)

_POSSESSION_DOMINANT_PAT = (
    r"(?:(?:kiểm\s+soát\s+bóng|cầm\s+bóng)\s+(?:nhiều\s+hơn|vượt\s+trội(?:\s+hơn)?|áp\s+đảo(?:\s+hơn)?|"
    r"hiệu\s+quả\s+hơn|tốt\s+hơn|chủ\s+động\s+hơn|nhỉnh\s+hơn|lấn\s+lướt|với\s+t[ỷỉ]\s+lệ\s+cao\s+hơn)"
    r"|(?:chiếm\s+ưu\s+thế|áp\s+đảo|vượt\s+trội|lấn\s+lướt)\s+(?:về\s+)?(?:t[ỷỉ]\s+lệ\s+)?(?:kiểm\s+soát\s+bóng|cầm\s+bóng))"
)
_POSSESSION_DOMINANT_RE: re.Pattern[str] = re.compile(_POSSESSION_DOMINANT_PAT, re.IGNORECASE)
_POSSESSION_SELF_CONTRA_RE: re.Pattern[str] = re.compile(
    rf"\b([A-ZÀ-Ỹ][A-Za-zÀ-ỹ]+(?:\s+[A-ZÀ-Ỹ][A-Za-zÀ-ỹ]+)?)\b[^.!?;,\n]{{0,24}}?"
    rf"({_POSSESSION_DOMINANT_PAT})[^.!?;,\n]{{0,28}}?\b(\d{{1,2}})\s*%",
    re.IGNORECASE,
)
_POSSESSION_NEG_PREFIX_RE: re.Pattern[str] = re.compile(
    r"(?:không|chưa|chẳng|ít|dù\s+không|tuy\s+không)\s*$",
    re.IGNORECASE,
)
_FABRICATED_ACHIEVEMENT_RE: re.Pattern[str] = re.compile(
    r"(?<![\wÀ-ỹ])(?:"
    r"(?:lập|phá|tạo|thiết\s+lập|ghi\s+dấu)\s+kỷ\s+lục(?:\s+mới|\s+lịch\s+sử)?"
    r"|lần\s+đầu\s+tiên\s+trong\s+lịch\s+sử"
    r"|chưa\s+từng\s+có\s+trong\s+lịch\s+sử"
    r"|đi\s+vào\s+lịch\s+sử(?:\s+giải\s+đấu|\s+bóng\s+đá)?"
    r"|vô\s+tiền\s+khoáng\s+hậu"
    r"|kỷ\s+lục\s+(?:vô\s+tiền\s+khoáng\s+hậu|chưa\s+từng\s+có|mọi\s+thời\s+đại)"
    r")(?![\wÀ-ỹ])",
    re.IGNORECASE,
)
_CLAUSE_SPLIT_RE: re.Pattern[str] = re.compile(
    r"[.!?;,\n]+|\b(?:trước\s+khi|sau\s+khi|nhưng|trong\s+khi|còn|rồi)\b|\bvà\s+(?=[A-ZÀ-Ỹ])",
    re.IGNORECASE,
)


def _compute_timeline_goal_roles(
    home_team: str,
    away_team: str,
    home_score: int,
    away_score: int,
    timeline_events: Sequence[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    """
    Tính vai trò chuẩn xác theo trục thời gian của từng bàn thắng (`OPEN`, `EQUALIZE`, `DECIDE`, `EXTEND`, `REDUCE`).
    """
    goals: List[Dict[str, Any]] = []
    for ev in (timeline_events or []):
        if not isinstance(ev, dict):
            continue
        kind = str(ev.get("event_kind") or "GOAL").upper()
        if kind == "RED_CARD":
            continue
        m_num = ev.get("minute")
        if m_num is None:
            continue
        p_name = _clean_text(ev.get("player_name") or ev.get("player"))
        if not p_name:
            continue
        goals.append({
            "minute": int(m_num),
            "extra_minute": int(ev.get("extra_minute") or 0),
            "minute_display": _clean_text(ev.get("minute_display")) or f"{int(m_num)}'",
            "player_name": p_name,
            "surname": p_name.split()[-1],
            "team_name": _clean_text(ev.get("team_name")),
            "event_kind": kind,
        })
    goals.sort(key=lambda g: (g["minute"], g["extra_minute"]))
    if not goals:
        return []

    ht_low = _strip_accents_lower(home_team)
    at_low = _strip_accents_lower(away_team)
    h_run = 0
    a_run = 0
    total_goals = len(goals)
    all_have_teams = bool(ht_low and at_low) and all(
        bool(g["team_name"])
        and (
            _strip_accents_lower(g["team_name"]) in ht_low
            or ht_low in _strip_accents_lower(g["team_name"])
            or _strip_accents_lower(g["team_name"]) in at_low
            or at_low in _strip_accents_lower(g["team_name"])
        )
        for g in goals
    )

    annotated: List[Dict[str, Any]] = []
    for idx, g in enumerate(goals):
        is_first = idx == 0
        is_last = idx == total_goals - 1
        role = "GOAL"
        canonical_vi = "ghi bàn"
        forbidden_roles: Set[str] = set()

        if all_have_teams:
            prev_diff = h_run - a_run
            tn_low = _strip_accents_lower(g["team_name"])
            is_home_goal = (tn_low == ht_low or tn_low in ht_low or ht_low in tn_low)
            if is_home_goal:
                h_run += 1
            else:
                a_run += 1
            after_diff = h_run - a_run
            if is_first:
                role = "OPEN"
                canonical_vi = "mở tỷ số"
                forbidden_roles = {"EQUALIZE", "EXTEND", "REDUCE"}
                if total_goals > 1:
                    forbidden_roles.add("DECIDE")
            elif h_run == a_run:
                role = "EQUALIZE"
                canonical_vi = "gỡ hòa"
                forbidden_roles = {"OPEN", "DECIDE", "EXTEND", "REDUCE"}
            elif is_last and (
                (home_score > away_score and is_home_goal and h_run > a_run)
                or (away_score > home_score and (not is_home_goal) and a_run > h_run)
            ):
                role = "DECIDE"
                canonical_vi = "ấn định tỷ số"
                forbidden_roles = {"OPEN", "EQUALIZE", "REDUCE"}
            elif abs(after_diff) < abs(prev_diff):
                role = "REDUCE"
                canonical_vi = "rút ngắn tỷ số"
                forbidden_roles = {"OPEN", "EQUALIZE", "DECIDE", "EXTEND"}
            else:
                role = "EXTEND"
                canonical_vi = "nâng tỷ số"
                forbidden_roles = {"OPEN", "EQUALIZE", "REDUCE"}
        else:
            if is_first:
                role = "OPEN"
                canonical_vi = "mở tỷ số"
                forbidden_roles = {"EQUALIZE", "EXTEND", "REDUCE"}
                if total_goals > 1:
                    forbidden_roles.add("DECIDE")
            else:
                forbidden_roles = {"OPEN"}
                if is_last and home_score != away_score:
                    role = "DECIDE"
                    canonical_vi = "ấn định tỷ số"
                    forbidden_roles.add("EQUALIZE")
                else:
                    role = "FOLLOWUP"
                    canonical_vi = "ghi bàn"

        annotated.append({
            **g,
            "role": role,
            "canonical_vi": canonical_vi,
            "forbidden_roles": forbidden_roles,
            "score_after": f"{h_run}-{a_run}" if all_have_teams else "",
        })
    return annotated


def _extract_possession_pair(
    eff_match: Optional[Dict[str, Any]],
    raw_locked: str,
    prompt: Optional[str],
) -> Optional[Tuple[str, int, str, int]]:
    """
    Trả về `(higher_team, higher_pct, lower_team, lower_pct)` nếu có thông số cầm bóng chênh lệch >= 4%.
    Đọc từ `eff_match.team_stats` hoặc tự rút trích từ `locked_facts` / `prompt`.
    """
    ht = _clean_text((eff_match or {}).get("home_team"))
    at = _clean_text((eff_match or {}).get("away_team"))
    stats = (eff_match or {}).get("team_stats") if isinstance((eff_match or {}).get("team_stats"), dict) else {}
    hp = stats.get("home_possession_pct")
    ap = stats.get("away_possession_pct")

    if (hp is None or ap is None) and ht and at:
        src_blob = f"{raw_locked or ''} {prompt or ''}"
        for team_cand, is_home in ((ht, True), (at, False)):
            m_p = re.search(
                rf"\b{re.escape(team_cand)}\b[^.!?\n]{{0,24}}?(?:cầm\s+bóng|kiểm\s+soát\s+bóng)[^.!?\n]{{0,18}}?(\d{{1,2}})\s*%",
                src_blob,
                re.IGNORECASE,
            )
            if m_p:
                pv = int(m_p.group(1))
                if 15 <= pv <= 85:
                    if is_home:
                        hp, ap = pv, 100 - pv
                    else:
                        ap, hp = pv, 100 - pv
                    break
        if hp is None or ap is None:
            m_pair = re.search(
                rf"\b{re.escape(ht)}\b[^.!?\n]{{0,18}}?(\d{{1,2}})\s*%\s*[-–:]\s*(\d{{1,2}})\s*%[^.!?\n]{{0,18}}?\b{re.escape(at)}\b",
                src_blob,
                re.IGNORECASE,
            )
            if m_pair:
                hp_c, ap_c = int(m_pair.group(1)), int(m_pair.group(2))
                if 95 <= (hp_c + ap_c) <= 105:
                    hp, ap = hp_c, ap_c

    if ht and at and hp is not None and ap is not None:
        h_i, a_i = int(round(float(hp))), int(round(float(ap)))
        if abs(h_i - a_i) >= 4:
            if h_i > a_i:
                return (ht, h_i, at, a_i)
            return (at, a_i, ht, h_i)
    return None


def _flatten_lookup_values_to_text(obj: Any) -> str:
    """Flatten nested dict/list lookup_facts into a searchable string (< 0.2ms)."""
    parts: List[str] = []
    if isinstance(obj, dict):
        for v in obj.values():
            s = _flatten_lookup_values_to_text(v)
            if s:
                parts.append(s)
    elif isinstance(obj, (list, tuple)):
        for item in obj:
            s = _flatten_lookup_values_to_text(item)
            if s:
                parts.append(s)
    elif obj is not None:
        s = str(obj).strip()
        if s:
            parts.append(s)
    return " ".join(parts)


# =============================================================================
# HELPER FUNCTIONS: UNICODE, LEVENSHTEIN, PHONOTACTICS & PARAGRAPH SPLITTING
# =============================================================================

def _levenshtein_is_one(a: str, b: str) -> bool:
    """Fast O(n) exact check whether Levenshtein edit distance(a, b) == 1."""
    la, lb = len(a), len(b)
    if abs(la - lb) > 1 or a == b:
        return False
    if la == lb:
        diffs = 0
        for ca, cb in zip(a, b):
            if ca != cb:
                diffs += 1
                if diffs > 1:
                    return False
        return diffs == 1
    # Ensure a is shorter
    if la > lb:
        a, b = b, a
        la, lb = lb, la
    i = j = diffs = 0
    while i < la and j < lb:
        if a[i] == b[j]:
            i += 1
            j += 1
        else:
            diffs += 1
            if diffs > 1:
                return False
            j += 1
    return True


def _to_vn_title_case(text: str) -> str:
    return " ".join(w[0].upper() + w[1:] if w else w for w in text.split())


def _apply_case_like(sample: str, replacement: str) -> str:
    if not sample or not replacement:
        return replacement
    if replacement in _CANONICAL_CASING_TERMS:
        if sample.isupper() and len(sample) > 1 and replacement.upper() == "SPORTY":
            return replacement
        return replacement
    if sample.isupper() and len(sample) > 1:
        return replacement.upper()
    sample_words = [w for w in sample.split() if any(ch.isalpha() for ch in w)]
    if len(sample_words) >= 2 and all(w[0].isupper() for w in sample_words):
        return _to_vn_title_case(replacement)
    if sample[0].isupper() and replacement[0].islower():
        return replacement[0].upper() + replacement[1:]
    return replacement


_BLOCKED_SPAM_ACCENT_RE: re.Pattern[str] = re.compile(
    r"(?<![\wÀ-ỹ])(?:" + "|".join(re.escape(p) for p in BLOCKED_SPAM_PHRASES if p in ("bán độ", "cá độ")) + r")(?![\wÀ-ỹ])",
    re.IGNORECASE,
)
_BLOCKED_SPAM_NO_ACC_RE: re.Pattern[str] = re.compile(
    r"(?<![a-z0-9])(?:"
    + "|".join(re.escape(_strip_accents_lower(p)) for p in BLOCKED_SPAM_PHRASES if p not in ("bán độ", "cá độ"))
    + r")(?![a-z0-9])"
)
_CLEAN_TOKEN_CACHE: Set[str] = set()
_CLEAN_TOKEN_CACHE_MAX = 4096
_SENT_SPLIT_RE: re.Pattern[str] = re.compile(r"(?<=[.!?])\s+")
_PARA_SPLIT_RE: re.Pattern[str] = re.compile(r"\n{2,}")
_NON_WORD_SPACE_RE: re.Pattern[str] = re.compile(r"[^\w\s]")
_MULTI_SPACE_RE: re.Pattern[str] = re.compile(r"\s+")
_HAS_DIGIT_RE: re.Pattern[str] = re.compile(r"\d")
_MONEY_HINT_RE: re.Pattern[str] = re.compile(r"(?:vn[dđ]|triệu|ngàn|nghìn|000|\d\s*đ(?![a-zA-ZÀ-ỹ])|\d\s*k\b|\d\s*tr\b)", re.IGNORECASE)


@lru_cache(maxsize=64)
def _cached_seo_plan_immutable(raw_prompt: str, sport_type: str, explicit_focus_keyword: str) -> Dict[str, Any]:
    return normalize_prompt_and_extract_seo_plan(
        raw_prompt=raw_prompt,
        sport_type=sport_type or None,
        explicit_focus_keyword=explicit_focus_keyword or None,
    )

_GOAL_ROLE_ANY_RE: re.Pattern[str] = re.compile(
    r"(?:mở\s+t[ỷỉ]\s+số|khai\s+thông\s+thế\s+bế\s+tắc|ghi\s+bàn\s+thắng\s+đầu\s+tiên|"
    r"gỡ\s+hòa|san\s+bằng\s+(?:t[ỷỉ]\s+số|cách\s+biệt)|"
    r"ấn\s+định\s+(?:t[ỷỉ]\s+số|chiến\s+thắng|thắng\s+lợi|kết\s+quả|\d\s*[-–]\s*\d)|ghi\s+bàn\s+ấn\s+định|"
    r"nhân\s+đôi\s+cách\s+biệt|nới\s+rộng\s+cách\s+biệt|nâng\s+t[ỷỉ]\s+số|"
    r"rút\s+ngắn\s+(?:t[ỷỉ]\s+số|cách\s+biệt))",
    re.IGNORECASE,
)


@lru_cache(maxsize=64)
def _get_match_team_regexes(
    ht: str,
    at: str,
    winner: str,
    loser: str,
) -> Tuple[re.Pattern[str], Tuple[re.Pattern[str], ...]]:
    direct_pair_re = re.compile(
        rf"\b({re.escape(ht)}|{re.escape(at)})\s+(?<![/\d:-])(\d{{1,2}})\s*[-–:]\s*(\d{{1,2}})(?![/\d:-])\s+({re.escape(ht)}|{re.escape(at)})\b",
        re.IGNORECASE,
    )
    inv_pats: Tuple[re.Pattern[str], ...] = ()
    if winner and loser:
        inv_pats = (
            re.compile(
                rf"\b{re.escape(loser)}\b[^.!?\n]{{0,35}}?"
                rf"(?:đánh\s+bại|hạ\s+gục|hạ|vượt\s+qua|giành\s+chiến\s+thắng(?:\s+trước)?|"
                rf"chiến\s+thắng\s+trước|thắng(?:\s+đậm|\s+lợi|\s+sát\s+nút|\s+kịch\s+tính)?|"
                rf"đè\s+bẹp|vùi\s+dập)\s+(?:đội\s+|CLB\s+)?"
                rf"\b{re.escape(winner)}\b(?:\s+(?:với\s+)?(?:tỷ\s+số\s+|tỉ\s+số\s+)?\d{{1,2}}\s*[-–:]\s*\d{{1,2}})?",
                re.IGNORECASE,
            ),
            re.compile(
                rf"\b{re.escape(winner)}\b[^.!?\n]{{0,25}}?"
                rf"(?:thất\s+bại\s+trước|thua(?:\s+đau|\s+đậm|\s+sát\s+nút)?\s+(?:trước\s+)?)"
                rf"\b{re.escape(loser)}\b(?:\s+(?:với\s+)?(?:tỷ\s+số\s+|tỉ\s+số\s+)?\d{{1,2}}\s*[-–:]\s*\d{{1,2}})?",
                re.IGNORECASE,
            ),
            re.compile(
                rf"\b{re.escape(loser)}\b[^.!?\n]{{0,28}}?"
                rf"(?:giành\s+trọn\s+3\s+điểm|khải\s+hoàn|ra\s+về\s+với\s+chiến\s+thắng|giữ\s+lại\s+chiến\s+thắng)",
                re.IGNORECASE,
            ),
        )
    return direct_pair_re, inv_pats


@lru_cache(maxsize=64)
def _get_possession_regexes(lower_team: str, higher_pct: int) -> Tuple[re.Pattern[str], re.Pattern[str]]:
    low_dom_re = re.compile(
        rf"\b{re.escape(lower_team)}\b[^.!?;,\n]{{0,32}}?({_POSSESSION_DOMINANT_PAT})"
        rf"(?:[^.!?;,\n]{{0,24}}?\b\d{{1,2}}\s*%(?:\s*[-–:]\s*\d{{1,2}}\s*%)?)?",
        re.IGNORECASE,
    )
    swap_pct_re = re.compile(
        rf"\b{re.escape(lower_team)}\b[^.!?;,\n]{{0,24}}?(?:cầm\s+bóng|kiểm\s+soát\s+bóng)[^.!?;,\n]{{0,18}}?\b{higher_pct}\s*%",
        re.IGNORECASE,
    )
    return low_dom_re, swap_pct_re


@lru_cache(maxsize=128)
def _get_surname_regex(surname: str) -> re.Pattern[str]:
    return re.compile(rf"\b{re.escape(surname)}\b", re.IGNORECASE)


def _mask_non_prose_spans(text: str) -> str:
    """Replace URLs, internal paths, and markdown image/link targets with equal-length spaces."""
    if not text:
        return ""
    # Fast path: none of _MASK_PATTERNS can match if none of these trigger chars appear
    if "http" not in text and "HTTP" not in text and "/" not in text and "[" not in text and "@" not in text and "`" not in text:
        return text
    chars: Optional[List[str]] = None
    for pat in _MASK_PATTERNS:
        for m in pat.finditer(text):
            if chars is None:
                chars = list(text)
            for idx in range(m.start(), m.end()):
                chars[idx] = " "
    return "".join(chars) if chars is not None else text


@lru_cache(maxsize=4096)
def _strip_tones_keep_vowel_mods(word: str) -> str:
    """Strip only tone marks (sắc/huyền/hỏi/ngã/nặng), keeping ă/â/ê/ô/ơ/ư and đ."""
    if word.isascii():
        return word.lower()
    nfd = unicodedata.normalize("NFD", word.lower())
    filtered = "".join(ch for ch in nfd if ch not in _COMBINING_TONE_MARKS)
    return unicodedata.normalize("NFC", filtered)


@lru_cache(maxsize=4096)
def _count_tone_marks(word: str) -> int:
    if word.isascii():
        return 0
    nfd = unicodedata.normalize("NFD", word)
    return sum(1 for ch in nfd if ch in _COMBINING_TONE_MARKS)


@lru_cache(maxsize=4096)
def _split_vn_syllable(word: str) -> Optional[Tuple[str, str, str]]:
    """
    Attempt to parse a lowercase toneless-but-mod-preserved word into (onset, vowel_nucleus, coda).
    Returns None if it does not conform to Vietnamese syllable structure.
    """
    w = _strip_tones_keep_vowel_mods(word)
    if not w:
        return None
    # Reject invalid letters in native VN words
    if any(ch in "fjwz" for ch in w):
        return None
    if not all(ch.isalpha() for ch in w):
        return None

    onset = ""
    rest = w
    for cand in _VN_VALID_ONSETS:
        if cand and w.startswith(cand):
            # Special case: 'gi' before another vowel vs 'gi' as 'g' + 'i' (e.g. 'gì', 'gìn')
            if cand == "gi" and (len(w) == 2 or (len(w) > 2 and w[2] not in _VN_BASE_VOWELS)):
                onset = "g"
                rest = w[1:]
            else:
                onset = cand
                rest = w[len(cand):]
            break

    if not rest:
        return None

    # Extract contiguous vowel nucleus
    v_end = 0
    while v_end < len(rest) and rest[v_end] in _VN_BASE_VOWELS:
        v_end += 1
    vowels = rest[:v_end]
    coda = rest[v_end:]

    if not vowels or len(vowels) > 3:
        return None
    if coda not in _VN_VALID_CODAS:
        return None
    # 'q' without 'u' is invalid
    if "q" in onset and onset != "qu":
        return None
    return (onset, vowels, coda)


@lru_cache(maxsize=4096)
def _is_valid_vn_syllable(word: str) -> bool:
    return _split_vn_syllable(word) is not None


def _fix_double_tone_word(word: str) -> str:
    """Fix words with >= 2 combining tone marks (e.g., 'đấú' -> 'đấu', 'cầù' -> 'cầu')."""
    nfd = unicodedata.normalize("NFD", word)
    out: List[str] = []
    tone_kept = False
    for ch in nfd:
        if ch in _COMBINING_TONE_MARKS:
            if not tone_kept:
                out.append(ch)
                tone_kept = True
        else:
            out.append(ch)
    return unicodedata.normalize("NFC", "".join(out))


@lru_cache(maxsize=4096)
def _check_misplaced_vn_tone(word: str) -> Optional[str]:
    """
    Detect misplaced Vietnamese tone marks on diphthongs with coda:
    e.g., 'trựơt' -> 'trượt', 'nứơc' -> 'nước', 'tìên' -> 'tiền', 'cùôc' -> 'cuộc'.
    """
    # Fast O(len) bail-out: misplaced tone on (ươ, iê, uô, yê) requires an accented ư/i/u/y
    if not any(ch in _MISPLACED_FIRST_VOWEL_CHARS for ch in word):
        return None
    if _count_tone_marks(word) != 1:
        return None
    nfd = unicodedata.normalize("NFD", word)
    # Build list of (base_char, vowel_mods, tone_mark) per character cluster
    clusters: List[List[str]] = []
    for ch in nfd:
        if unicodedata.category(ch) == "Mn" and clusters:
            clusters[-1].append(ch)
        else:
            clusters.append([ch])

    def _cluster_base(cl: List[str]) -> str:
        mod = "".join(c for c in cl[1:] if c in _COMBINING_VOWEL_MODS)
        return unicodedata.normalize("NFC", cl[0].lower() + mod)

    def _cluster_tone(cl: List[str]) -> Optional[str]:
        for c in cl[1:]:
            if c in _COMBINING_TONE_MARKS:
                return c
        return None

    # Pair rules where tone MUST sit on the second vowel when followed by a coda (or always for ươ/iê/uô/yê)
    second_vowel_pairs = {("ư", "ơ"), ("i", "ê"), ("u", "ô"), ("y", "ê")}
    for idx in range(len(clusters) - 1):
        b1 = _cluster_base(clusters[idx])
        b2 = _cluster_base(clusters[idx + 1])
        t1 = _cluster_tone(clusters[idx])
        t2 = _cluster_tone(clusters[idx + 1])
        if (b1, b2) in second_vowel_pairs and t1 is not None and t2 is None:
            # Move tone t1 from clusters[idx] to clusters[idx + 1]
            new_clusters = [list(c) for c in clusters]
            new_clusters[idx] = [c for c in new_clusters[idx] if c != t1]
            new_clusters[idx + 1].append(t1)
            fixed = unicodedata.normalize("NFC", "".join("".join(c) for c in new_clusters))
            if fixed != word:
                return fixed
    return None


def _has_vn_diacritic(word: str) -> bool:
    if word.isascii():
        return False
    return any(ch in _VIETNAMESE_DIACRITIC_CHARS for ch in word)


def _split_long_paragraph(para: str, max_words: int = 115) -> str:
    """
    Split a long paragraph (> 120 words) cleanly at sentence boundaries (`. `, `! `, `? `)
    closest to the midpoint so every resulting paragraph stays < 120 words when sentences allow.
    """
    clean = para.strip()
    words = clean.split()
    if len(words) <= 120:
        return clean

    sentences = [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean) if s.strip()]
    if len(sentences) >= 2:
        # Target number of chunks so each chunk is balanced and < max_words
        target_chunks = max(2, (len(words) + max_words - 1) // max_words)

        def _split_sentences_balanced(sents: List[str], k: int) -> List[str]:
            if k <= 1 or len(sents) <= 1:
                return [" ".join(sents)]
            s_counts = [len(s.split()) for s in sents]
            total_w = sum(s_counts)
            ideal_first = total_w / k
            best_idx = 1
            best_diff = float("inf")
            acc = 0
            for idx in range(1, len(sents)):
                acc += s_counts[idx - 1]
                # Require remaining sentences >= k - 1
                if len(sents) - idx < k - 1:
                    break
                # Strongly prefer keeping first chunk <= 118 words
                penalty = 1000 if acc > 118 else 0
                diff = abs(acc - ideal_first) + penalty
                if diff < best_diff:
                    best_diff = diff
                    best_idx = idx
            first_part = " ".join(sents[:best_idx])
            rest_parts = _split_sentences_balanced(sents[best_idx:], k - 1)
            return [first_part] + rest_parts

        chunks = _split_sentences_balanced(sentences, target_chunks)
        # Safety pass: if any chunk is still > 120 words and has >= 2 sentences, split once more
        final_chunks: List[str] = []
        for ch in chunks:
            if len(ch.split()) > 120:
                sub_sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", ch) if s.strip()]
                if len(sub_sents) >= 2:
                    final_chunks.extend(_split_sentences_balanced(sub_sents, 2))
                    continue
            final_chunks.append(ch)
        return "\n\n".join(final_chunks)

    # Fallback when paragraph has NO sentence punctuation at all: split at `, ` / `; ` near midpoint
    clauses = [c.strip() for c in re.split(r"(?<=[,;])\s+", clean) if c.strip()]
    if len(clauses) >= 2:
        total_w = len(words)
        mid = total_w / 2.0
        best_idx = 1
        best_diff = float("inf")
        acc = 0
        for idx in range(1, len(clauses)):
            acc += len(clauses[idx - 1].split())
            diff = abs(acc - mid)
            if diff < best_diff:
                best_diff = diff
                best_idx = idx
        p1 = " ".join(clauses[:best_idx]).rstrip(",;") + "."
        p2 = " ".join(clauses[best_idx:])
        if p2 and p2[0].islower():
            p2 = p2[0].upper() + p2[1:]
        return f"{p1}\n\n{p2}"

    # Final fallback: word midpoint
    mid_w = len(words) // 2
    p1 = " ".join(words[:mid_w])
    p2 = " ".join(words[mid_w:])
    return f"{p1}\n\n{p2}"


def _split_long_sentence(sent: str, max_words: int = 35) -> str:
    """
    Tách câu dài (> 35 từ) thành 2 (hoặc nhiều hơn nếu > 70 từ) câu ngắn <= 35 từ
    tại ranh giới dấu phẩy / liên từ tự nhiên gần trung điểm nhất.
    """
    clean = sent.strip()
    words = clean.split()
    if len(words) <= max_words:
        return clean

    mid_char = len(clean) // 2

    def _finalize_pair(left_raw: str, right_raw: str) -> str:
        left = left_raw.rstrip(",;: ") + "."
        right = right_raw.strip()
        if right:
            right = right[0].upper() + right[1:]
        # Recursively guarantee every resulting sentence stays <= max_words
        if len(left.split()) > max_words:
            left = _split_long_sentence(left, max_words=max_words)
        if right and len(right.split()) > max_words:
            right = _split_long_sentence(right, max_words=max_words)
        return f"{left} {right}".strip()

    # Pass 1: Preferred Vietnamese midpoint comma + conjunction boundaries
    best_match = None
    best_dist = float("inf")
    comma_conj_re = re.compile(
        r"(?:;\s+|,\s+(?:cùng\s+với|hứa\s+hẹn\s+mang\s+đến|mà\s+còn|đồng\s+thời|tuy\s+nhiên|"
        r"khiến|giúp|qua\s+đó|từ\s+đó|trong\s+khi|nhưng|nên|vì\s+vậy|và)\s+|,\s+)",
        flags=re.IGNORECASE,
    )
    for m in comma_conj_re.finditer(clean):
        pos = m.start()
        left_w = len(clean[:pos].split())
        right_w = len(clean[m.end():].split())
        if left_w >= 8 and right_w >= 8 and left_w <= max_words and right_w <= max_words:
            dist = abs(pos - mid_char)
            if dist < best_dist:
                best_dist = dist
                best_match = m
    if best_match:
        delim = best_match.group(0).strip().lstrip(",;").strip().lower()
        tail = clean[best_match.end():].strip()
        if delim in ("giúp", "khiến"):
            right = f"Điều này {delim} {tail}"
        elif delim == "hứa hẹn mang đến":
            right = f"Điều này hứa hẹn mang đến {tail}"
        elif delim == "mà còn":
            right = f"Bên cạnh đó, điều này còn {tail}"
        elif delim in ("cùng với", "đồng thời", "tuy nhiên", "qua đó", "từ đó", "trong khi"):
            right = f"{delim} {tail}"
        elif delim in ("nhưng", "vì vậy"):
            right = f"{delim} {tail}"
        elif delim == "nên":
            right = f"Vì vậy, {tail}"
        else:
            right = tail
        return _finalize_pair(clean[:best_match.start()], right)

    # Pass 2: Natural Vietnamese conjunction boundaries without comma
    best_match = None
    best_dist = float("inf")
    bare_conj_re = re.compile(
        r"\s+(?:cùng\s+với|hứa\s+hẹn\s+mang\s+đến|mà\s+còn|đồng\s+thời|tuy\s+nhiên|khiến|"
        r"nhờ\s+đó|qua\s+đó|từ\s+đó|ngoài\s+ra|bên\s+cạnh\s+đó|dành\s+cho|bảo\s+đảm|nhằm|để|giúp|mang\s+lại|và)\s+",
        flags=re.IGNORECASE,
    )
    for m in bare_conj_re.finditer(clean):
        pos = m.start()
        left_w = len(clean[:pos].split())
        right_w = len(clean[m.end():].split())
        if left_w >= 8 and right_w >= 8 and left_w <= max_words and right_w <= max_words:
            dist = abs(pos - mid_char)
            if dist < best_dist:
                best_dist = dist
                best_match = m
    if best_match:
        conj = best_match.group(0).strip().lower()
        tail = clean[best_match.end():].strip()
        if conj == "và":
            right = tail
        elif conj in ("giúp", "khiến", "mang lại", "bảo đảm", "nhằm", "để", "hứa hẹn mang đến"):
            right = f"Điều này {conj} {tail}"
        elif conj == "mà còn":
            right = f"Bên cạnh đó, còn {tail}"
        elif conj == "dành cho":
            right = f"Hoạt động dành cho {tail}"
        else:
            right = f"{conj} {tail}"
        return _finalize_pair(clean[:best_match.start()], right)

    # Pass 3: Guaranteed clean word-midpoint split (both halves <= max_words)
    mid_w = len(words) // 2
    left_str = " ".join(words[:mid_w])
    right_str = " ".join(words[mid_w:])
    return _finalize_pair(left_str, right_str)


_TITLE_DANGLING_MULTI_SUFFIXES: Tuple[str, ...] = (
    "dẫn đến", "dẫn tới", "mang lại", "tạo nên", "hướng tới", "hướng đến",
    "dành cho", "trước khi", "sau khi", "đối với", "nhằm giúp", "cũng như",
    "cùng với", "bên cạnh", "tạo ra", "mở ra", "đưa ra", "giành được", "đạt được",
)
_TITLE_DANGLING_SINGLE_WORDS: frozenset[str] = frozenset({
    "của", "với", "cho", "và", "hay", "hoặc", "nhưng", "vì", "bởi", "khi",
    "nếu", "mà", "tại", "trong", "trên", "về", "để", "khiến", "giúp",
    "giành", "tạo", "mang", "nhận", "cùng", "bằng", "từ", "đến", "tới",
    "vào", "làm", "là", "bị", "được", "sẽ", "đang", "đã", "như", "theo",
})
_TITLE_TRUNCATED_COMPOUND_RE: re.Pattern[str] = re.compile(
    r"\s+(?:dẫn\s+đến|dẫn\s+tới|mang\s+lại|tạo\s+nên|hướng\s+tới|hướng\s+đến|"
    r"giành\s+được|đạt\s+được|cùng\s+với|đối\s+với)\s+"
    r"(?:chiến|thành|kết|quyết|thắng|lợi|trận|bước|cơ|chức|danh|mục|tương)\s*$",
    re.IGNORECASE,
)
_FOOTBALL_VERB_SLIP_RE: re.Pattern[str] = re.compile(
    r"\bsau\s+khi\s+đánh\b(?!\s+(?:đầu|bại|chặn|gót|lạc|giá|mất|dấu|rơi|bật|lừa|thức|cắp|đố|bóng\s+(?:bổng|ghế)|ghế\s+dự\s+bị|tên\s+tuổi))(?:\s+(?:bóng|trái\s+bóng))?",
    re.IGNORECASE,
)
_FRAGMENT_OPENER_RE: re.Pattern[str] = re.compile(
    r"(?:^|(?<=[.!?]\s)|(?<=\n))(Thể\s+hiện\s+rõ\s+[^\s.!?\n]+(?:\s+[^\s.!?\n]+)?)"
)
_FRAGMENT_OPENER_PREDICATE_RE: re.Pattern[str] = re.compile(
    r"\b(?:là|chính\s+là|giúp|cho\s+thấy|sẽ\s+tạo|mang\s+lại)\b",
    re.IGNORECASE,
)


def _clean_dangling_title_tail(text: str) -> str:
    """Strip dangling prepositions, connectors, or truncated half-compounds from the end of a headline."""
    cur = _clean_text(text).rstrip(" ,;:-–—•|(")
    if not cur:
        return ""
    m_comp = _TITLE_TRUNCATED_COMPOUND_RE.search(cur)
    if m_comp:
        cand = cur[:m_comp.start()].rstrip(" ,;:-–—•|(")
        if len(cand.split()) >= 3:
            cur = cand
    for _ in range(3):
        stripped = False
        for suf in _TITLE_DANGLING_MULTI_SUFFIXES:
            m_suf = re.search(rf"\s+{re.escape(suf)}\s*$", cur, re.IGNORECASE)
            if m_suf:
                cand = cur[:m_suf.start()].rstrip(" ,;:-–—•|(")
                if len(cand.split()) >= 3:
                    cur = cand
                    stripped = True
                    break
        if stripped:
            continue
        parts = cur.split()
        if len(parts) >= 4:
            last_w = parts[-1].lower()
            if last_w in _TITLE_DANGLING_SINGLE_WORDS and not (last_w == "cùng" and cur.lower().endswith("vô cùng")):
                cur = " ".join(parts[:-1]).rstrip(" ,;:-–—•|(")
                continue
        break
    return cur


def _trim_at_word_boundary(text: str, max_chars: int, ellipsis: str = "") -> str:
    t = _clean_text(text)
    if len(t) <= max_chars:
        return t
    budget = max(10, max_chars - len(ellipsis))
    cut = t[:budget]
    if " " in cut:
        cut = cut.rsplit(" ", 1)[0]
    cut = cut.rstrip(" ,;:-•|(")
    if not ellipsis:
        cleaned = _clean_dangling_title_tail(cut)
        if cleaned and len(cleaned.split()) >= 3:
            cut = cleaned
    return f"{cut}{ellipsis}"


def _slugify_serp(title: str) -> str:
    base = _strip_accents_lower(title)
    slug = re.sub(r"[^a-z0-9]+", "-", base).strip("-")
    if not slug:
        return "tin-the-thao-sporty"
    return slug[:72].rstrip("-")


def _extract_branch_from_text(text: str) -> Optional[str]:
    if not text:
        return None
    m = _SPORTY_BRANCH_RE.search(text)
    if m:
        raw = re.sub(r"\s+", " ", m.group(1)).strip()
        # Normalize 'SPORTY Cơ sở Thủ Đức' -> 'SPORTY Thủ Đức' for concise SEO keyword
        compact = re.sub(r"\bSPORTY\s+Cơ\s+sở\s+", "SPORTY ", raw, flags=re.IGNORECASE)
        return compact
    m2 = _GENERIC_BRANCH_RE.search(text)
    if m2:
        loc = re.sub(r"\s+", " ", m2.group(1)).strip()
        return f"SPORTY {loc}"
    return None


def _declickbait_title(raw_title: str) -> str:
    """Strip sensationalist clickbait phrases, normalize >40% ALL CAPS, collapse !!!/???, trim <= 66 chars."""
    text = str(raw_title or "").strip()
    if not text:
        return ""
    # Strip clickbait phrases (with optional surrounding punctuation/colon), preserving biomechanical 'chấn động'
    for cb, cb_no, _, _ in _CLICKBAIT_COMPILED:
        pat_strip = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(cb)}(?![\wÀ-ỹ])\s*[!:–-]*\s*", re.IGNORECASE)
        src_snap = text
        text = pat_strip.sub(
            lambda m, _c=cb_no, _s=src_snap: m.group(0) if _is_exempt_clickbait_occurrence(_c, _s, m.start(), m.end()) else "",
            text,
        )
    text = re.sub(r"[!?]{2,}", "", text)
    text = re.sub(r"\s+", " ", text).strip(" :–-!?.")
    if not text:
        return _trim_at_word_boundary(raw_title, 66)

    # Normalize ALL CAPS words (> 40%) while preserving SPORTY & sports acronyms
    words = text.split()
    alpha_words = [w for w in re.findall(r"[A-Za-zÀ-ỹ]+", text) if len(w) >= 2]
    non_acr = [w for w in alpha_words if w.upper() not in _UPPERCASE_ALLOW_ACRONYMS]
    caps = [w for w in non_acr if w.isupper()]
    if len(non_acr) >= 3 and (len(caps) / len(non_acr)) > 0.40:
        rebuilt: List[str] = []
        for idx_w, w in enumerate(words):
            bare = re.sub(r"[^\wÀ-ỹ-]", "", w)
            if bare.upper() in _UPPERCASE_ALLOW_ACRONYMS:
                rebuilt.append(w)
            elif idx_w == 0:
                rebuilt.append(w[0].upper() + w[1:].lower() if len(w) > 1 else w)
            else:
                rebuilt.append(w.lower() if w.isupper() and len(bare) >= 2 else w)
        text = " ".join(rebuilt)
    elif text[0].islower():
        text = text[0].upper() + text[1:]

    if len(text) > 68:
        text = _trim_at_word_boundary(text, 66)
    return text


def _extract_auto_keywords(
    *,
    title: str,
    sport_type: str,
    locked_facts: str,
    full_text: str,
    target_keywords: Optional[List[str]] = None,
    focus_keyword: Optional[str] = None,
) -> List[str]:
    clean_focus = _clean_text(focus_keyword) if focus_keyword else ""
    if target_keywords:
        cleaned = [_clean_text(k) for k in target_keywords if _clean_text(k)]
        if clean_focus and not any(_strip_accents_lower(k) == _strip_accents_lower(clean_focus) for k in cleaned):
            cleaned.insert(0, clean_focus)
        if cleaned:
            return cleaned[:3]

    keywords: List[str] = []
    seen_low: Set[str] = set()

    def _add_kw(kw: Optional[str]) -> None:
        if not kw:
            return
        ck = _clean_text(kw)
        if not ck or len(ck) < 2:
            return
        low = _strip_accents_lower(ck)
        if low not in seen_low:
            seen_low.add(low)
            keywords.append(ck)

    if clean_focus:
        _add_kw(clean_focus)

    norm_sport = normalize_sport_type(sport_type) if sport_type else ""
    if norm_sport and norm_sport != "Thể thao chung":
        _add_kw(norm_sport)
    else:
        # Infer sport keyword from title/body if sport_type empty or general
        low_all = _strip_accents_lower(f"{title} {full_text}")
        for cand in ("Pickleball", "Cầu lông", "Bóng đá", "Tennis", "Bóng rổ"):
            if _strip_accents_lower(cand) in low_all:
                _add_kw(cand)
                break

    branch = _extract_branch_from_text(f"{title}\n{locked_facts}\n{full_text}")
    if branch:
        _add_kw(branch)
    elif "sporty" in _strip_accents_lower(full_text):
        _add_kw("SPORTY")

    # Add a strong 2-word topic phrase from title if < 2 keywords so far
    if len(keywords) < 2 and title:
        title_words = [
            w for w in re.findall(r"[A-Za-zÀ-ỹ]+", title)
            if len(w) >= 2 and w.lower() not in _VN_STOPWORDS_KW
        ]
        for idx in range(len(title_words) - 1):
            pair = f"{title_words[idx]} {title_words[idx + 1]}"
            low_pair = _strip_accents_lower(pair)
            if not any(low_pair in existing or existing in low_pair for existing in seen_low):
                _add_kw(pair)
                if len(keywords) >= 3:
                    break

    if not keywords:
        _add_kw("SPORTY")
    return keywords[:3]


def _compute_keyword_density(full_text: str, keywords: Sequence[str], total_words: int) -> float:
    if total_words <= 0 or not keywords:
        return 0.0
    low_text = unicodedata.normalize("NFC", full_text).lower()
    low_no_acc = _strip_accents_lower(full_text)
    total_hits = 0
    for kw in keywords:
        kw_low = unicodedata.normalize("NFC", kw).lower().strip()
        kw_no = _strip_accents_lower(kw).strip()
        if not kw_no:
            continue
        pat_acc = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(kw_low)}(?![\wÀ-ỹ])")
        hits = len(pat_acc.findall(low_text))
        if hits == 0 and kw_no != kw_low:
            pat_no = re.compile(rf"(?<![a-z0-9]){re.escape(kw_no)}(?![a-z0-9])")
            hits = len(pat_no.findall(low_no_acc))
        total_hits += hits
    return round(min(25.0, (total_hits / total_words) * 100.0), 1)


def _fast_cpu_semantic_similarity(
    candidate: Dict[str, Any],
    recent_articles: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """
    Ultra-fast CPU TF-IDF semantic deduplication (< 2ms warm, < 18ms cold) matching the exact
    `0.45 * word(1,2) + 0.55 * char_wb(3,5)` cosine similarity rubric of `local_article_generator.py`.
    Caches pre-fitted TF-IDF corpus matrices keyed by the 50-article fingerprint digest.
    """
    cand_title = _clean_text(candidate.get("title"))
    cand_fp = compute_semantic_fingerprint(
        title=cand_title,
        summary_bullets=candidate.get("summary_bullets") or [],
        sport_type=_clean_text(candidate.get("sport_type")),
        category=_clean_text(candidate.get("category")),
        sections=candidate.get("sections") or [],
    )
    if not cand_fp or not recent_articles:
        return {
            "semantic_fingerprint": cand_fp,
            "similarity_score": 0.0,
            "title_similarity": 0.0,
            "matched_slug": None,
            "is_duplicate": False,
        }

    recent_slice = list(recent_articles)[:50]
    raw_key_parts: List[str] = []
    for item in recent_slice:
        if isinstance(item, dict):
            raw_key_parts.append(
                f"{item.get('slug') or ''}|{item.get('semantic_fingerprint') or ''}|{item.get('title') or ''}"
            )
        elif isinstance(item, str):
            raw_key_parts.append(item[:200])
    if not raw_key_parts:
        return {
            "semantic_fingerprint": cand_fp,
            "similarity_score": 0.0,
            "title_similarity": 0.0,
            "matched_slug": None,
            "is_duplicate": False,
        }

    cache_key = hashlib.blake2b("\x1f".join(raw_key_parts).encode("utf-8"), digest_size=12).hexdigest()
    entry = _DEDUP_CORPUS_CACHE.get(cache_key)
    if entry is not None:
        _DEDUP_CORPUS_CACHE.move_to_end(cache_key)
    else:
        fps: List[str] = []
        slugs: List[Optional[str]] = []
        titles: List[str] = []
        for item in recent_slice:
            if isinstance(item, dict):
                slug = str(item.get("slug") or "").strip() or None
                t_val = _clean_text(item.get("title"))
                fp_raw = _clean_text(item.get("semantic_fingerprint"))
                fp_norm = _normalize_fingerprint_tokens(fp_raw) if fp_raw else compute_semantic_fingerprint(
                    title=t_val,
                    summary_bullets=item.get("summary_bullets") or [],
                    sport_type=_clean_text(item.get("sport_type")),
                    category=_clean_text(item.get("category")),
                    sections=item.get("sections") or [],
                )
                if fp_norm:
                    fps.append(fp_norm)
                    slugs.append(slug)
                    titles.append(_normalize_fingerprint_tokens(t_val) if t_val else "")
            elif isinstance(item, str) and _clean_text(item):
                norm_s = _normalize_fingerprint_tokens(item)
                if norm_s:
                    fps.append(norm_s)
                    slugs.append(None)
                    titles.append("")

        if not fps:
            return {
                "semantic_fingerprint": cand_fp,
                "similarity_score": 0.0,
                "title_similarity": 0.0,
                "matched_slug": None,
                "is_duplicate": False,
            }

        vec_w = TfidfVectorizer(ngram_range=(1, 2), min_df=1)
        vec_c = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=1)
        try:
            mat_w = vec_w.fit_transform(fps)
        except ValueError:
            vec_w, mat_w = None, None
        try:
            mat_c = vec_c.fit_transform(fps)
        except ValueError:
            vec_c, mat_c = None, None

        valid_title_pairs = [(i, t) for i, t in enumerate(titles) if t]
        t_vec_w = t_mat_w = t_vec_c = t_mat_c = None
        t_orig_indices: List[int] = []
        t_corpus: List[str] = []
        if valid_title_pairs:
            t_orig_indices = [i for i, _ in valid_title_pairs]
            t_corpus = [t for _, t in valid_title_pairs]
            try:
                t_vec_w = TfidfVectorizer(ngram_range=(1, 2), min_df=1)
                t_mat_w = t_vec_w.fit_transform(t_corpus)
            except ValueError:
                t_vec_w, t_mat_w = None, None
            try:
                t_vec_c = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=1)
                t_mat_c = t_vec_c.fit_transform(t_corpus)
            except ValueError:
                t_vec_c, t_mat_c = None, None

        entry = {
            "fps": fps,
            "slugs": slugs,
            "vec_w": vec_w,
            "mat_w_T": mat_w.T.tocsr() if mat_w is not None else None,
            "vec_c": vec_c,
            "mat_c_T": mat_c.T.tocsr() if mat_c is not None else None,
            "t_orig_indices": t_orig_indices,
            "t_corpus": t_corpus,
            "t_vec_w": t_vec_w,
            "t_mat_w_T": t_mat_w.T.tocsr() if t_mat_w is not None else None,
            "t_vec_c": t_vec_c,
            "t_mat_c_T": t_mat_c.T.tocsr() if t_mat_c is not None else None,
        }
        _DEDUP_CORPUS_CACHE[cache_key] = entry
        while len(_DEDUP_CORPUS_CACHE) > _DEDUP_CORPUS_CACHE_MAX:
            _DEDUP_CORPUS_CACHE.popitem(last=False)

    n = len(entry["fps"])
    cand_low = cand_fp.lower()
    w_sims = [0.0] * n
    c_sims = [0.0] * n
    if entry["vec_w"] is not None and entry["mat_w_T"] is not None:
        w_sims = (entry["vec_w"].transform([cand_low]) @ entry["mat_w_T"]).toarray().ravel().tolist()
    if entry["vec_c"] is not None and entry["mat_c_T"] is not None:
        c_sims = (entry["vec_c"].transform([cand_low]) @ entry["mat_c_T"]).toarray().ravel().tolist()

    blended = [
        1.0 if cand_low == entry["fps"][i] else round(min(1.0, max(0.0, 0.45 * w_sims[i] + 0.55 * c_sims[i])), 4)
        for i in range(n)
    ]
    best_idx = max(range(n), key=lambda i: blended[i])
    best_sim = blended[best_idx]
    matched_slug = entry["slugs"][best_idx]

    best_title_sim = 0.0
    cand_title_norm = _normalize_fingerprint_tokens(cand_title) if cand_title else ""
    if cand_title_norm and entry["t_corpus"]:
        tn = len(entry["t_corpus"])
        tw_sims = [0.0] * tn
        tc_sims = [0.0] * tn
        if entry["t_vec_w"] is not None and entry["t_mat_w_T"] is not None:
            tw_sims = (entry["t_vec_w"].transform([cand_title_norm]) @ entry["t_mat_w_T"]).toarray().ravel().tolist()
        if entry["t_vec_c"] is not None and entry["t_mat_c_T"] is not None:
            tc_sims = (entry["t_vec_c"].transform([cand_title_norm]) @ entry["t_mat_c_T"]).toarray().ravel().tolist()
        t_blended = [
            1.0 if cand_title_norm == entry["t_corpus"][j] else round(min(1.0, max(0.0, 0.45 * tw_sims[j] + 0.55 * tc_sims[j])), 4)
            for j in range(tn)
        ]
        t_best_pos = max(range(tn), key=lambda j: t_blended[j])
        best_title_sim = t_blended[t_best_pos]
        if best_title_sim >= TITLE_DEDUP_THRESHOLD and best_sim < SEMANTIC_DEDUP_THRESHOLD:
            orig_i = entry["t_orig_indices"][t_best_pos]
            matched_slug = entry["slugs"][orig_i] or matched_slug

    is_dup = (best_sim >= SEMANTIC_DEDUP_THRESHOLD) or (best_title_sim >= TITLE_DEDUP_THRESHOLD)
    return {
        "semantic_fingerprint": cand_fp,
        "similarity_score": round(best_sim, 4),
        "title_similarity": round(best_title_sim, 4),
        "matched_slug": matched_slug if (best_sim > 0.0 or best_title_sim > 0.0) else None,
        "is_duplicate": bool(is_dup),
    }


# =============================================================================
# MAIN FAST CPU AUDITOR (< 30ms, 0% GPU VRAM)
# =============================================================================

def _coerce_sapo_bullets(
    summary_bullets: Optional[Union[List[str], str]],
    sapo: Optional[str] = None,
) -> List[str]:
    """Normalize summary_bullets (list or string) and optional unified sapo string cleanly."""
    if isinstance(summary_bullets, list):
        items = [unicodedata.normalize("NFC", str(b or "")).strip() for b in summary_bullets]
        if any(items):
            return items
    elif isinstance(summary_bullets, str) and summary_bullets.strip():
        lines = [
            unicodedata.normalize("NFC", ln.strip().lstrip("-•*").strip())
            for ln in summary_bullets.replace("\r\n", "\n").splitlines()
            if ln.strip()
        ]
        if lines:
            return lines
    if isinstance(sapo, str) and sapo.strip():
        lines = [
            unicodedata.normalize("NFC", ln.strip().lstrip("-•*").strip())
            for ln in sapo.replace("\r\n", "\n").splitlines()
            if ln.strip()
        ]
        if lines:
            return lines
    return []


def _extract_section_index(field_name: str) -> Optional[int]:
    m = re.match(r"^section_(\d+)(?:_(?:heading|body))?$", str(field_name or "").strip())
    if m:
        try:
            return int(m.group(1))
        except Exception:
            return None
    return None


_NON_SCORE_BEFORE_RE: re.Pattern[str] = re.compile(
    r"(?:^|\s)(?:so\s+do|doi\s+hinh|zone|khu\s+vuc|phong\s+thu|san|tu|khoang|tam|"
    r"phan|cu\s+ly|do\s+cao|do\s+day|trong\s+luong|muc\s+cang|co\s+can|chu\s+vi|khung\s+gio|phut)\s*$"
)
_NON_SCORE_AFTER_RE: re.Pattern[str] = re.compile(
    r"^\s*(?:zone|khu\s+vuc|san\b|phan\s+san|duong\s+chuyen|phut\b|gio\b|giay\b|ngay\b|tuan\b|"
    r"thang\b|nam\b|buoi\b|nguoi\b|doi\b|buoc\b|nhip\b|lan\b|cm\b|mm\b|kg\b|lbs\b|lb\b|"
    r"oz\b|inch\b|gam\b|gram\b|m(?:\b|\s)|%|°)"
)


def _is_non_score_context(text: str, start: int, end: int, sa: int, sb: int) -> bool:
    """Return True if `(sa, sb)` is a formation, tactical zone, court size or numeric range rather than a scoreline."""
    if not (0 <= sa <= 25 and 0 <= sb <= 25):
        return True
    if start > 0 and text[start - 1] in ("-", "–", "/", ":"):
        return True
    if end < len(text) and text[end] in ("-", "–", "/", ":"):
        return True
    before = _strip_accents_lower(text[max(0, start - 22):start])
    after = _strip_accents_lower(text[end:min(len(text), end + 18)])
    if _NON_SCORE_BEFORE_RE.search(before):
        return True
    if _NON_SCORE_AFTER_RE.search(after):
        return True
    return False


def _extract_match_facts_from_locked_text(raw_text: str) -> Optional[Dict[str, Any]]:
    """
    Auto-extract inline match score & event minutes from `locked_facts` (handles multi-sentence formats
    like `"Kết quả: Liverpool 2-1 Chelsea. Ghi bàn: Salah 29', Jackson 48', Jones 51'."`
    AND player-less minute lists like `"Liverpool 2-1 Chelsea (29', 48', 51')"`).
    """
    txt = unicodedata.normalize("NFC", str(raw_text or "")).strip()
    if not txt:
        return None
    # Pre-split sentence boundaries & strip leading label prefixes so inline extractor parses cleanly
    normalized_lines: List[str] = []
    for raw_ln in re.split(r"[\r\n]+|\.\s+", txt):
        ln = raw_ln.strip(" .;-•*")
        if not ln:
            continue
        ln_clean = re.sub(
            r"^(?:kết\s+quả(?:\s+xác\s+thực)?(?:\s+trận\s+đấu)?|trận\s+đấu|tỷ\s+số|tỉ\s+số|diễn\s+biến(?:\s+mốc\s+phút)?|ghi\s+bàn)\s*(?:\([^)]*\))?\s*[:\-]\s*",
            "",
            ln,
            flags=re.IGNORECASE,
        ).strip()
        if ln_clean:
            normalized_lines.append(ln_clean)
    joined = "\n".join(normalized_lines)
    parsed = extract_inline_match_facts_from_text(joined)
    if parsed is None:
        for cand_ln in normalized_lines:
            parsed = extract_inline_match_facts_from_text(cand_ln)
            if parsed is not None:
                break
    # Collect any explicit event minutes (`29'`, `48'`, `51'`, `phút 29`) from the full text
    extra_minutes: List[Dict[str, Any]] = []
    seen_mins: Set[int] = set()
    if parsed is not None:
        for ev in (parsed.get("timeline_events") or []):
            if isinstance(ev, dict) and ev.get("minute") is not None:
                seen_mins.add(int(ev["minute"]))
    for mm in _STANDALONE_LOCKED_MINUTE_RE.finditer(txt):
        m_str = mm.group(1) or mm.group(3)
        ex_str = mm.group(2) or mm.group(4)
        if not m_str:
            continue
        m_val = int(m_str)
        if 1 <= m_val <= 125 and m_val not in seen_mins:
            seen_mins.add(m_val)
            ex_val = int(ex_str) if ex_str else 0
            extra_minutes.append({
                "minute": m_val,
                "extra_minute": ex_val,
                "minute_display": f"{m_val}+{ex_val}'" if ex_val else f"{m_val}'",
                "player": "",
                "player_name": "",
                "team_name": "",
                "event_kind": "GOAL",
            })
    if parsed is not None:
        if extra_minutes:
            merged_events = list(parsed.get("timeline_events") or []) + extra_minutes
            merged_events.sort(key=lambda e: (int(e.get("minute") or 0), int(e.get("extra_minute") or 0)))
            parsed["timeline_events"] = merged_events
            parsed["key_events"] = list(merged_events)
        return parsed
    if extra_minutes:
        return {
            "source": "LOCKED_TIMELINE_ONLY",
            "home_team": "",
            "away_team": "",
            "home_score": None,
            "away_score": None,
            "timeline_events": extra_minutes,
            "key_events": list(extra_minutes),
        }
    return None


def _resolve_stage3_audit_context(
    *,
    locked_facts: str = "",
    prompt: Optional[str] = None,
    match_facts: Optional[Dict[str, Any]] = None,
    context_packet: Optional[Dict[str, Any]] = None,
    topic_intent: Optional[str] = None,
    allow_score_claims: Optional[bool] = None,
    mandatory_points: Optional[Sequence[str]] = None,
) -> Tuple[Optional[Dict[str, Any]], Optional[str], Optional[bool], List[str]]:
    pkt = context_packet if isinstance(context_packet, dict) else {}
    qu_pkt = pkt.get("query_understanding") if isinstance(pkt.get("query_understanding"), dict) else {}

    eff_intent: Optional[str] = (
        str(topic_intent).strip().upper()
        if topic_intent and str(topic_intent).strip()
        else (
            str(pkt.get("topic_intent")).strip().upper()
            if pkt.get("topic_intent")
            else (str(qu_pkt.get("intent")).strip().upper() if qu_pkt.get("intent") else None)
        )
    )
    eff_allow: Optional[bool] = (
        bool(allow_score_claims)
        if allow_score_claims is not None
        else (bool(pkt["allow_score_claims"]) if "allow_score_claims" in pkt and pkt["allow_score_claims"] is not None else None)
    )

    eff_match: Optional[Dict[str, Any]] = None
    if isinstance(match_facts, dict) and match_facts:
        eff_match = dict(match_facts)
    elif isinstance(pkt.get("match_telemetry"), dict) and pkt.get("match_telemetry"):
        eff_match = dict(pkt["match_telemetry"])
    elif isinstance(pkt.get("match_facts"), dict) and pkt.get("match_facts"):
        eff_match = dict(pkt["match_facts"])

    # Auto-extract inline match timeline from locked_facts (or prompt) when match_facts wasn't explicitly passed
    if eff_match is None and eff_allow is not False:
        if locked_facts and str(locked_facts).strip():
            eff_match = _extract_match_facts_from_locked_text(locked_facts)
        if eff_match is None and prompt and str(prompt).strip():
            cand_p = _extract_match_facts_from_locked_text(prompt)
            if cand_p and cand_p.get("home_score") is not None and cand_p.get("away_score") is not None:
                eff_match = cand_p
    elif eff_match is not None and not (eff_match.get("timeline_events") or eff_match.get("key_events")) and locked_facts:
        # Enrich match_facts with any explicit timeline minutes from locked_facts
        extra_lf = _extract_match_facts_from_locked_text(locked_facts)
        if extra_lf and (extra_lf.get("timeline_events") or extra_lf.get("key_events")):
            eff_match["timeline_events"] = list(extra_lf.get("timeline_events") or extra_lf.get("key_events") or [])

    if eff_allow is None and eff_match is not None:
        if (
            (eff_match.get("home_score") is not None and eff_match.get("away_score") is not None)
            or bool(eff_match.get("timeline_events") or eff_match.get("key_events"))
        ):
            eff_allow = True
            if eff_intent is None:
                eff_intent = "MATCH_RECAP"

    if eff_intent is None and bool(pkt.get("freeform_mode")):
        eff_intent = "GENERAL_EDITORIAL"

    eff_mandatory: List[str] = []
    if mandatory_points is not None:
        if isinstance(mandatory_points, str):
            eff_mandatory = [_clean_text(x) for x in re.split(r"[\r\n;|]+", mandatory_points) if _clean_text(x)]
        else:
            eff_mandatory = [_clean_text(x) for x in mandatory_points if _clean_text(x)]
    elif isinstance(pkt.get("mandatory_points"), (list, tuple)):
        eff_mandatory = [_clean_text(x) for x in pkt["mandatory_points"] if _clean_text(x)]
    if mandatory_points is None and pkt.get("must_include"):
        raw_mi = pkt.get("must_include")
        mi_items = (
            [_clean_text(x) for x in re.split(r"[\r\n;,]+", raw_mi) if _clean_text(x)]
            if isinstance(raw_mi, str)
            else ([_clean_text(x) for x in raw_mi if _clean_text(x)] if isinstance(raw_mi, (list, tuple)) else [])
        )
        seen_m = {_strip_accents_lower(m) for m in eff_mandatory}
        for mi in mi_items:
            mk = _strip_accents_lower(mi)
            if mk and mk not in seen_m:
                seen_m.add(mk)
                eff_mandatory.append(mi)

    return eff_match, eff_intent, eff_allow, eff_mandatory


def _compute_valid_interim_score_pairs(
    home_team: str,
    away_team: str,
    home_score: int,
    away_score: int,
    timeline_events: Sequence[Dict[str, Any]],
) -> Set[Tuple[int, int]]:
    pairs: Set[Tuple[int, int]] = {(home_score, away_score), (away_score, home_score)}
    ht_low = _strip_accents_lower(home_team)
    at_low = _strip_accents_lower(away_team)
    h_acc = 0
    a_acc = 0
    traced_any = False
    for ev in timeline_events:
        if not isinstance(ev, dict):
            continue
        kind = str(ev.get("event_kind") or "GOAL").upper()
        if kind == "RED_CARD":
            continue
        tn = _strip_accents_lower(str(ev.get("team_name") or ""))
        if tn and (tn == ht_low or tn in ht_low or ht_low in tn):
            h_acc += 1
            traced_any = True
            pairs.add((h_acc, a_acc))
            pairs.add((a_acc, h_acc))
        elif tn and (tn == at_low or tn in at_low or at_low in tn):
            a_acc += 1
            traced_any = True
            pairs.add((h_acc, a_acc))
            pairs.add((a_acc, h_acc))
    if not traced_any:
        # Allow any monotonic progression strictly bounded by final score (e.g. 1-0, 1-1 for 2-1)
        for hi in range(0, home_score + 1):
            for ai in range(0, away_score + 1):
                if (hi, ai) != (0, 0):
                    pairs.add((hi, ai))
                    pairs.add((ai, hi))
    return pairs


def audit_match_timeline_and_tense(
    *,
    field_entries: Optional[Sequence[Tuple[str, str]]] = None,
    title: str = "",
    summary_bullets: Optional[Sequence[str]] = None,
    sections: Optional[Sequence[Dict[str, str]]] = None,
    court_tip: str = "",
    locked_facts: str = "",
    prompt: Optional[str] = None,
    match_facts: Optional[Dict[str, Any]] = None,
    context_packet: Optional[Dict[str, Any]] = None,
    topic_intent: Optional[str] = None,
    allow_score_claims: Optional[bool] = None,
    mandatory_points: Optional[Sequence[str]] = None,
    resolved_ctx: Optional[Tuple[Optional[Dict[str, Any]], Optional[str], Optional[bool], List[str]]] = None,
    field_low_no: Optional[Dict[str, str]] = None,
) -> List[Dict[str, Any]]:
    """
    Stage 3/3 Strict Timeline, Score Direction, Completed-Match Tense & Mandatory-Point Fact-Lock
    (< 5ms CPU, 0% VRAM):
      - Gate A (`allow_score_claims == False`): Catch fabricated scorelines & goal minutes -> FACT_CHECK error.
      - Gate B (`allow_score_claims == True`): Enforce exact score, winner direction & timeline event minutes -> FACT_CHECK error.
      - Gate C (`topic_intent == "MATCH_RECAP"`): Flag future-prediction phrases -> GOOGLE_NEWS_STYLE warning with past-tense fix.
      - Mandatory Points Coverage: Flag missing mandatory editorial focus points -> EEAT warning.
    """
    entries: List[Tuple[str, str]] = []
    if field_entries is not None:
        entries = [(str(fid), unicodedata.normalize("NFC", str(ftxt or ""))) for fid, ftxt in field_entries if str(ftxt or "").strip()]
    else:
        if title and str(title).strip():
            entries.append(("title", unicodedata.normalize("NFC", str(title).strip())))
        for idx, b in enumerate(summary_bullets or []):
            sb = unicodedata.normalize("NFC", str(b or "").strip())
            if sb:
                entries.append((f"summary_{idx}", sb))
        for idx, sec in enumerate(sections or []):
            if not isinstance(sec, dict):
                continue
            sh = unicodedata.normalize("NFC", str(sec.get("heading") or sec.get("title") or "").strip())
            sb = unicodedata.normalize("NFC", str(sec.get("body") or sec.get("content") or "").strip())
            if sh:
                entries.append((f"section_{idx}_heading", sh))
            if sb:
                entries.append((f"section_{idx}_body", sb))
        if court_tip and str(court_tip).strip():
            entries.append(("court_tip", unicodedata.normalize("NFC", str(court_tip).strip())))

    if not entries:
        return []

    raw_locked = unicodedata.normalize("NFC", str(locked_facts or "")).strip()
    if resolved_ctx is not None:
        eff_match, eff_intent, eff_allow, eff_mandatory = resolved_ctx
    else:
        eff_match, eff_intent, eff_allow, eff_mandatory = _resolve_stage3_audit_context(
            locked_facts=raw_locked,
            prompt=prompt,
            match_facts=match_facts,
            context_packet=context_packet,
            topic_intent=topic_intent,
            allow_score_claims=allow_score_claims,
            mandatory_points=mandatory_points,
        )

    findings: List[Dict[str, Any]] = []
    seen_keys: Set[Tuple[str, str, str, str]] = set()

    def _add(
        *,
        prefix: str,
        issue_type: str,
        category: str,
        severity: str,
        field: str,
        exact_text: str,
        replacement: str,
        reason: str,
        badge_label: Optional[str] = None,
        action_label: str = "Sửa nhanh",
        sub_type: Optional[str] = None,
    ) -> None:
        k = (category, sub_type or "", field, exact_text)
        if k in seen_keys:
            return
        seen_keys.add(k)
        item: Dict[str, Any] = {
            "prefix": prefix,
            "issue_type": issue_type,
            "category": category,
            "severity": severity,
            "field": field,
            "target_field": field,
            "section_index": _extract_section_index(field),
            "exact_text": exact_text,
            "replacement": replacement,
            "suggestion_text": replacement,
            "reason": reason,
            "badge_label": badge_label or reason,
            "action_label": action_label,
        }
        if sub_type:
            item["sub_type"] = sub_type
        findings.append(item)

    # -------------------------------------------------------------------------
    # GATE A: allow_score_claims is False — Anti-Score-Fabrication Lock
    # -------------------------------------------------------------------------
    if eff_allow is False:
        locked_low = raw_locked.lower()
        locked_score_pairs: Set[Tuple[int, int]] = set()
        for m_ls in re.finditer(r"(?<![/\d:-])\b(\d{1,2})\s*[-–:]\s*(\d{1,2})\b(?![/\d:-])", raw_locked):
            a_l, b_l = int(m_ls.group(1)), int(m_ls.group(2))
            locked_score_pairs.add((a_l, b_l))
            locked_score_pairs.add((b_l, a_l))
        locked_mins: Set[int] = set()
        for m_lm in _STANDALONE_LOCKED_MINUTE_RE.finditer(raw_locked):
            ms = m_lm.group(1) or m_lm.group(3)
            if ms:
                locked_mins.add(int(ms))

        gate_a_reason = "Phát hiện tỉ số / diễn biến phút thi đấu chưa được xác thực trong dữ kiện gốc."

        for field_id, text in entries:
            flagged_spans: List[Tuple[int, int]] = []

            def _ov_a(s: int, e: int) -> bool:
                return any(not (e <= fs or s >= fe) for fs, fe in flagged_spans)

            # A1. Scoreline with victory/score verb OR followed by match minute
            for pat_sc in (_GATE_SCORE_VERB_RE, _GATE_SCORE_BEFORE_MIN_RE):
                for m in pat_sc.finditer(text):
                    sa, sb = int(m.group(1)), int(m.group(2))
                    if (sa, sb) in locked_score_pairs:
                        continue
                    if _is_non_score_context(text, m.start(1), m.end(2), sa, sb):
                        continue
                    s_pos, e_pos = m.span()
                    if _ov_a(s_pos, e_pos):
                        continue
                    flagged_spans.append((s_pos, e_pos))
                    _add(
                        prefix="fact",
                        issue_type="FACT_CHECK",
                        category="FACT_CHECK",
                        severity="error",
                        field=field_id,
                        exact_text=m.group(0).strip(),
                        replacement="",
                        reason=gate_a_reason,
                        badge_label=f"{gate_a_reason} ('{m.group(0).strip()}')",
                        action_label="Xóa tỉ số bịa",
                        sub_type="FABRICATED_SCORE_OFFLINE",
                    )

            # A2. Direct "TeamA 3-1 TeamB" scorelines
            for m in _GATE_DIRECT_TEAM_SCORE_RE.finditer(text):
                sa, sb = int(m.group(2)), int(m.group(3))
                if (sa, sb) in locked_score_pairs:
                    continue
                if _is_non_score_context(text, m.start(2), m.end(3), sa, sb):
                    continue
                if _ov_a(m.start(), m.end()):
                    continue
                flagged_spans.append((m.start(), m.end()))
                _add(
                    prefix="fact",
                    issue_type="FACT_CHECK",
                    category="FACT_CHECK",
                    severity="error",
                    field=field_id,
                    exact_text=m.group(0).strip(),
                    replacement="",
                    reason=gate_a_reason,
                    badge_label=f"{gate_a_reason} ('{m.group(0).strip()}')",
                    action_label="Xóa tỉ số bịa",
                    sub_type="FABRICATED_SCORE_OFFLINE",
                )

            # A3. Fabricated goal minutes ("ở phút 75", "phút thứ 89", "29'", "45+2'")
            for m in _GOAL_MINUTE_CLAIM_RE.finditer(text):
                m_str = m.group(1) or m.group(3)
                if not m_str:
                    continue
                m_val = int(m_str)
                if not (1 <= m_val <= 125) or m_val in locked_mins:
                    continue
                tok = m.group(0).strip()
                if tok.lower() in locked_low:
                    continue
                if _ov_a(m.start(), m.end()):
                    continue
                ctx_before = _strip_accents_lower(text[max(0, m.start() - 28):m.start()])
                ctx_after = _strip_accents_lower(text[m.end():min(len(text), m.end() + 28)])
                ctx_win = f"{ctx_before} {ctx_after}"
                # Exclude equipment inch/feet markings or pure end-of-half duration expressions
                if any(u in ctx_win for u in ("inch", "feet", "chieu cao", "can vot", "luoi")):
                    continue
                if m_val in (45, 90) and any(d in ctx_before for d in _DURATION_MINUTE_EXCLUSION_CUES):
                    if not any(sc in ctx_win for sc in _SCORING_EVENT_CONTEXT_CUES):
                        continue
                flagged_spans.append((m.start(), m.end()))
                _add(
                    prefix="fact",
                    issue_type="FACT_CHECK",
                    category="FACT_CHECK",
                    severity="error",
                    field=field_id,
                    exact_text=tok,
                    replacement="",
                    reason=gate_a_reason,
                    badge_label=f"{gate_a_reason} ('{tok}')",
                    action_label="Xóa phút tự bịa",
                    sub_type="FABRICATED_MINUTE_OFFLINE",
                )

    # -------------------------------------------------------------------------
    # GATE B: allow_score_claims is True — Exact Score, Winner Direction & Minute Lock
    # -------------------------------------------------------------------------
    if eff_allow is True and isinstance(eff_match, dict):
        ht = _clean_text(eff_match.get("home_team"))
        at = _clean_text(eff_match.get("away_team"))
        hs_raw = eff_match.get("home_score")
        as_raw = eff_match.get("away_score")
        has_full_score = bool(ht and at and hs_raw is not None and as_raw is not None)

        hs = int(hs_raw) if has_full_score else 0
        as_ = int(as_raw) if has_full_score else 0
        winner = ht if (has_full_score and hs > as_) else (at if (has_full_score and as_ > hs) else "")
        loser = at if (has_full_score and hs > as_) else (ht if (has_full_score and as_ > hs) else "")
        winner_score_str = f"{max(hs, as_)}-{min(hs, as_)}" if has_full_score else ""
        canonical_score_str = f"{ht} {hs}-{as_} {at}" if has_full_score else ""

        events = eff_match.get("timeline_events") or eff_match.get("key_events") or []
        valid_interim = (
            _compute_valid_interim_score_pairs(ht, at, hs, as_, events)
            if has_full_score
            else set()
        )

        # Collect valid event minutes from timeline_events + locked_facts
        valid_minutes: Set[int] = set()
        valid_displays: List[str] = []
        seen_disp: Set[int] = set()
        for ev in events:
            if not isinstance(ev, dict):
                continue
            m_num = ev.get("minute")
            if m_num is not None:
                mi = int(m_num)
                valid_minutes.add(mi)
                if mi not in seen_disp:
                    seen_disp.add(mi)
                    disp = _clean_text(ev.get("minute_display")) or f"{mi}'"
                    valid_displays.append(disp)
        if raw_locked:
            for ml in _STANDALONE_LOCKED_MINUTE_RE.finditer(raw_locked):
                ms = ml.group(1) or ml.group(3)
                if ms:
                    mi = int(ms)
                    if 1 <= mi <= 125:
                        valid_minutes.add(mi)
                        if mi not in seen_disp:
                            seen_disp.add(mi)
                            valid_displays.append(f"{mi}'")

        # Build cached winner-inversion, direct-team-score & Stage 4 goal-role specs ONCE per audit call
        inv_patterns: Tuple[re.Pattern[str], ...] = ()
        direct_pair_re: Optional[re.Pattern[str]] = None
        goal_roles: List[Dict[str, Any]] = []
        all_surnames_low: List[str] = []
        goal_role_pats: Dict[str, re.Pattern[str]] = {}
        if has_full_score:
            direct_pair_re, inv_patterns = _get_match_team_regexes(ht, at, winner, loser)
            if events:
                goal_roles = _compute_timeline_goal_roles(ht, at, hs, as_, events)
                all_surnames_low = [g["surname"].lower() for g in goal_roles if g.get("surname")]
                for g in goal_roles:
                    sn = g.get("surname") or ""
                    if sn and len(sn) >= 3 and sn.lower() not in goal_role_pats:
                        goal_role_pats[sn.lower()] = _get_surname_regex(sn)

        winner_low = winner.lower() if winner else ""
        loser_low = loser.lower() if loser else ""
        for field_id, text in entries:
            text_low = text.lower()
            has_dig = bool(_HAS_DIGIT_RE.search(text))
            has_score_sep = has_dig and ("-" in text or "–" in text or ":" in text)
            flagged_b_spans: List[Tuple[int, int]] = []

            def _ov_b(s: int, e: int) -> bool:
                if not flagged_b_spans:
                    return False
                return any(not (e <= fs or s >= fe) for fs, fe in flagged_b_spans)

            # B1. Inverted winner check (skip fast if loser not even mentioned in field)
            if has_full_score and winner and loser and (loser_low in text_low):
                canonical_win_phrase = f"{winner} đánh bại {loser} {winner_score_str}"
                for inv_re in inv_patterns:
                    for m in inv_re.finditer(text):
                        if _ov_b(m.start(), m.end()):
                            continue
                        flagged_b_spans.append((m.start(), m.end()))
                        exact_inv = m.group(0).strip()
                        inv_reason = (
                            f"Sai lệch đội thắng so với dữ kiện gốc ({canonical_score_str}): "
                            f"phát hiện '{exact_inv}', thực tế {winner} thắng {loser} {winner_score_str}."
                        )
                        _add(
                            prefix="fact",
                            issue_type="FACT_CHECK",
                            category="FACT_CHECK",
                            severity="error",
                            field=field_id,
                            exact_text=exact_inv,
                            replacement=canonical_win_phrase,
                            reason=inv_reason,
                            badge_label=inv_reason,
                            action_label="Khôi phục đội thắng",
                            sub_type="WINNER_INVERSION",
                        )

            # B2. Direct "Team1 sa-sb Team2" exact score & order lock
            if has_full_score and has_score_sep and direct_pair_re is not None:
                for m in direct_pair_re.finditer(text):
                    if _ov_b(m.start(), m.end()):
                        continue
                    t1, sa, sb, t2 = m.group(1), int(m.group(2)), int(m.group(3)), m.group(4)
                    if _strip_accents_lower(t1) == _strip_accents_lower(t2):
                        continue
                    t1_is_home = _strip_accents_lower(t1) == _strip_accents_lower(ht)
                    expected = (hs, as_) if t1_is_home else (as_, hs)
                    if (sa, sb) != expected:
                        ctx_before = _strip_accents_lower(text[max(0, m.start() - 32):m.start()])
                        if (sa, sb) in valid_interim and any(cue in ctx_before for cue in _INTERIM_SCORE_CUES):
                            continue
                        flagged_b_spans.append((m.start(), m.end()))
                        exact_sc = m.group(0).strip()
                        sc_reason = (
                            f"Sai lệch tỷ số so với dữ kiện gốc ({canonical_score_str}): "
                            f"phát hiện '{exact_sc}'."
                        )
                        _add(
                            prefix="fact",
                            issue_type="FACT_CHECK",
                            category="FACT_CHECK",
                            severity="error",
                            field=field_id,
                            exact_text=exact_sc,
                            replacement=canonical_score_str,
                            reason=sc_reason,
                            badge_label=sc_reason,
                            action_label="Khớp tỷ số gốc",
                            sub_type="WRONG_SCORELINE",
                        )

            # B3. Verb-framed scorelines ("thắng đậm 4-0", "tỷ số 3-1", "vượt qua ... 2-0")
            if has_full_score and has_score_sep:
                for m in _GATE_SCORE_VERB_RE.finditer(text):
                    if _ov_b(m.start(), m.end()):
                        continue
                    sa, sb = int(m.group(1)), int(m.group(2))
                    if _is_non_score_context(text, m.start(1), m.end(2), sa, sb):
                        continue
                    if (sa, sb) in {(hs, as_), (as_, hs)}:
                        continue
                    ctx_before = _strip_accents_lower(text[max(0, m.start() - 28):m.end()])
                    if (sa, sb) in valid_interim and any(cue in ctx_before for cue in _INTERIM_SCORE_CUES):
                        continue
                    flagged_b_spans.append((m.start(), m.end()))
                    exact_sc_phrase = m.group(0).strip()
                    raw_score_pair = text[m.start(1):m.end(2)]
                    fixed_phrase = exact_sc_phrase.replace(raw_score_pair, winner_score_str, 1)
                    sc_reason = (
                        f"Sai lệch tỷ số so với dữ kiện gốc ({canonical_score_str}): "
                        f"phát hiện '{raw_score_pair}', tỷ số đúng là {winner_score_str}."
                    )
                    _add(
                        prefix="fact",
                        issue_type="FACT_CHECK",
                        category="FACT_CHECK",
                        severity="error",
                        field=field_id,
                        exact_text=exact_sc_phrase,
                        replacement=fixed_phrase,
                        reason=sc_reason,
                        badge_label=sc_reason,
                        action_label=f"Sửa thành {winner_score_str}",
                        sub_type="WRONG_SCORELINE",
                    )

            # B4. Goal / event minute lock against valid timeline_events
            if valid_minutes and has_dig and ("phút" in text_low or "'" in text or "’" in text):
                valid_list_str = ", ".join(valid_displays)
                for m in _GOAL_MINUTE_CLAIM_RE.finditer(text):
                    m_str = m.group(1) or m.group(3)
                    if not m_str:
                        continue
                    m_val = int(m_str)
                    if not (1 <= m_val <= 125) or m_val in valid_minutes:
                        continue
                    ctx_before = _strip_accents_lower(text[max(0, m.start() - 30):m.start()])
                    ctx_after = _strip_accents_lower(text[m.end():min(len(text), m.end() + 28)])
                    ctx_win = f"{ctx_before} {ctx_after}"
                    if any(u in ctx_win for u in ("inch", "feet", "chieu cao", "can vot", "luoi")):
                        continue
                    if m_val in (45, 90) and any(d in ctx_before for d in _DURATION_MINUTE_EXCLUSION_CUES):
                        if not any(sc in ctx_win for sc in _SCORING_EVENT_CONTEXT_CUES):
                            continue
                    exact_min = m.group(0).strip()
                    min_reason = (
                        f"Phát hiện mốc phút '{exact_min}' không tồn tại trong dữ kiện diễn biến gốc "
                        f"(các mốc hợp lệ: {valid_list_str})."
                    )
                    _add(
                        prefix="fact",
                        issue_type="FACT_CHECK",
                        category="FACT_CHECK",
                        severity="error",
                        field=field_id,
                        exact_text=exact_min,
                        replacement="",
                        reason=min_reason,
                        badge_label=min_reason,
                        action_label="Xóa mốc phút sai",
                        sub_type="FABRICATED_GOAL_MINUTE",
                    )

            # B5 (Stage 4). Goal-role consistency lock (mở tỷ số / gỡ hòa / ấn định) vs chronological timeline
            if goal_roles and _GOAL_ROLE_ANY_RE.search(text):
                for clause in _CLAUSE_SPLIT_RE.split(text):
                    cl = clause.strip()
                    if len(cl) < 8 or not _GOAL_ROLE_ANY_RE.search(cl):
                        continue
                    cl_low = cl.lower()
                    for g in goal_roles:
                        if not g["forbidden_roles"]:
                            continue
                        s_name = g["surname"]
                        s_low = s_name.lower()
                        if not s_name or len(s_name) < 3 or s_low not in cl_low:
                            continue
                        p_pat = goal_role_pats.get(s_low)
                        if p_pat is None:
                            continue
                        for role_code, role_re, _ in _GOAL_ROLE_SPECS:
                            if role_code not in g["forbidden_roles"]:
                                continue
                            for m_r in role_re.finditer(cl):
                                best_p: Optional[re.Match[str]] = None
                                best_dist = 999
                                for m_p in p_pat.finditer(cl):
                                    if m_p.end() <= m_r.start():
                                        between = cl[m_p.end():m_r.start()]
                                        dist = len(between)
                                    elif m_r.end() <= m_p.start():
                                        between = cl[m_r.end():m_p.start()]
                                        # Role-before-player in Vietnamese is only genitive ("bàn mở tỷ số của Jackson", "pha gỡ hòa từ Salah")
                                        if not re.search(r"\b(?:của|do|từ)\b", between, re.IGNORECASE):
                                            continue
                                        dist = len(between)
                                    else:
                                        continue
                                    if dist > 42:
                                        continue
                                    bet_low = between.lower()
                                    if any(
                                        other_s != s_low and other_s in bet_low and goal_role_pats[other_s].search(bet_low)
                                        for other_s in all_surnames_low
                                        if other_s in goal_role_pats
                                    ):
                                        continue
                                    if dist < best_dist:
                                        best_dist = dist
                                        best_p = m_p
                                if best_p is None:
                                    continue
                                span_start = min(best_p.start(), m_r.start())
                                span_end = max(best_p.end(), m_r.end())
                                exact_role_span = cl[span_start:span_end].strip()
                                if not exact_role_span or exact_role_span not in text:
                                    exact_role_span = m_r.group(0).strip()
                                wrong_phrase = m_r.group(0)
                                fixed_role_phrase = _apply_case_like(wrong_phrase, g["canonical_vi"])
                                rep_span = exact_role_span.replace(wrong_phrase, fixed_role_phrase, 1)
                                role_reason = (
                                    f"Sai vai trò bàn thắng theo diễn biến: '{exact_role_span}' — "
                                    f"thực tế {g['player_name']} ({g['minute_display']}) là bàn {g['canonical_vi']}."
                                )
                                _add(
                                    prefix="fact",
                                    issue_type="FACT_CHECK",
                                    category="FACT_CHECK",
                                    severity="error",
                                    field=field_id,
                                    exact_text=exact_role_span,
                                    replacement=rep_span,
                                    reason=role_reason,
                                    badge_label=role_reason,
                                    action_label=f"Sửa thành '{g['canonical_vi']}'",
                                    sub_type="WRONG_GOAL_ROLE",
                                )

    # -------------------------------------------------------------------------
    # GATE B6 (Stage 4): Possession-direction lock (compiled ONCE per call)
    # -------------------------------------------------------------------------
    poss_info = _extract_possession_pair(eff_match, raw_locked, prompt)
    low_dom_re: Optional[re.Pattern[str]] = None
    swap_pct_re: Optional[re.Pattern[str]] = None
    if poss_info is not None:
        higher_team, higher_pct, lower_team, lower_pct = poss_info
        low_dom_re, swap_pct_re = _get_possession_regexes(lower_team, higher_pct)

    for field_id, text in entries:
        if "bóng" not in text.lower():
            continue
        poss_spans: List[Tuple[int, int]] = []

        def _ov_p(s: int, e: int) -> bool:
            return any(not (e <= fs or s >= fe) for fs, fe in poss_spans)

        if poss_info is not None and low_dom_re is not None and swap_pct_re is not None:
            higher_team, higher_pct, lower_team, lower_pct = poss_info
            for m in low_dom_re.finditer(text):
                if _ov_p(m.start(), m.end()):
                    continue
                prefix_ctx = text[max(0, m.start() - 18):m.start()]
                inner_pre = text[m.start():m.start(1)]
                if _POSSESSION_NEG_PREFIX_RE.search(prefix_ctx) or _POSSESSION_NEG_PREFIX_RE.search(inner_pre):
                    continue
                poss_spans.append((m.start(), m.end()))
                exact_p = m.group(0).strip()
                rep_p = re.sub(
                    rf"\b{re.escape(lower_team)}\b",
                    higher_team,
                    exact_p,
                    count=1,
                    flags=re.IGNORECASE,
                )
                rep_p = re.sub(rf"\b{lower_pct}\s*%", f"{higher_pct}%", rep_p, count=1)
                poss_reason = (
                    f"Sai chiều kiểm soát bóng: '{exact_p}' — thực tế {higher_team} cầm bóng nhiều hơn "
                    f"({higher_pct}% so với {lower_pct}% của {lower_team})."
                )
                _add(
                    prefix="fact",
                    issue_type="FACT_CHECK",
                    category="FACT_CHECK",
                    severity="error",
                    field=field_id,
                    exact_text=exact_p,
                    replacement=rep_p,
                    reason=poss_reason,
                    badge_label=poss_reason,
                    action_label="Đảo đúng chiều cầm bóng",
                    sub_type="POSSESSION_DIRECTION",
                )

            for m in swap_pct_re.finditer(text):
                if _ov_p(m.start(), m.end()):
                    continue
                poss_spans.append((m.start(), m.end()))
                exact_sp = m.group(0).strip()
                rep_sp = re.sub(rf"\b{re.escape(lower_team)}\b", higher_team, exact_sp, count=1, flags=re.IGNORECASE)
                poss_reason = (
                    f"Sai đội cầm bóng {higher_pct}%: '{exact_sp}' — thực tế {higher_team} cầm bóng {higher_pct}% "
                    f"({lower_team} chỉ {lower_pct}%)."
                )
                _add(
                    prefix="fact",
                    issue_type="FACT_CHECK",
                    category="FACT_CHECK",
                    severity="error",
                    field=field_id,
                    exact_text=exact_sp,
                    replacement=rep_sp,
                    reason=poss_reason,
                    badge_label=poss_reason,
                    action_label="Đảo đúng đội cầm bóng",
                    sub_type="POSSESSION_DIRECTION",
                )

        # Check 3: Self-contradictory dominant possession claim paired with < 50% (even without team_stats)
        if "%" in text:
            for m in _POSSESSION_SELF_CONTRA_RE.finditer(text):
                if _ov_p(m.start(), m.end()):
                    continue
                pct_val = int(m.group(3))
                if not (10 <= pct_val < 50):
                    continue
                prefix_ctx = text[max(0, m.start() - 18):m.start()]
                inner_pre = text[m.start():m.start(2)]
                if _POSSESSION_NEG_PREFIX_RE.search(prefix_ctx) or _POSSESSION_NEG_PREFIX_RE.search(inner_pre):
                    continue
                poss_spans.append((m.start(), m.end()))
                exact_sc = m.group(0).strip()
                if poss_info is not None:
                    h_t, h_p, l_t, l_p = poss_info
                    rep_sc = f"{h_t} kiểm soát bóng nhiều hơn ({h_p}% so với {l_p}%)"
                else:
                    rep_sc = exact_sc.replace(m.group(2), "chơi hiệu quả dù chỉ cầm bóng", 1)
                poss_reason = (
                    f"Mâu thuẫn chiều kiểm soát bóng: '{exact_sc}' — tỷ lệ {pct_val}% (< 50%) không thể mô tả là kiểm soát bóng nhiều/hiệu quả hơn."
                )
                _add(
                    prefix="fact",
                    issue_type="FACT_CHECK",
                    category="FACT_CHECK",
                    severity="error",
                    field=field_id,
                    exact_text=exact_sc,
                    replacement=rep_sc,
                    reason=poss_reason,
                    badge_label=poss_reason,
                    action_label="Sửa chiều cầm bóng",
                    sub_type="POSSESSION_DIRECTION",
                )

    # -------------------------------------------------------------------------
    # GATE B7 (Stage 4): Fabricated achievements ("lập kỷ lục", "lần đầu tiên trong lịch sử") not in facts
    # -------------------------------------------------------------------------
    pkt_dict = context_packet if isinstance(context_packet, dict) else {}
    ach_source_no: Optional[str] = None

    for field_id, text in entries:
        t_low_ach = text.lower()
        if "lục" not in t_low_ach and "lịch sử" not in t_low_ach and "khoáng hậu" not in t_low_ach:
            continue
        for m in _FABRICATED_ACHIEVEMENT_RE.finditer(text):
            if ach_source_no is None:
                ach_source_parts: List[str] = [raw_locked, str(prompt or "")]
                if isinstance(pkt_dict.get("structured_fact_sheet"), (list, tuple)):
                    ach_source_parts.extend(str(x) for x in pkt_dict["structured_fact_sheet"] if x)
                if pkt_dict.get("lookup_facts"):
                    ach_source_parts.append(_flatten_lookup_values_to_text(pkt_dict["lookup_facts"]))
                ach_source_no = _strip_accents_lower(" ".join(ach_source_parts))
            exact_ach = m.group(0).strip()
            if _strip_accents_lower(exact_ach) in ach_source_no:
                continue
            ach_reason = (
                f"Nghi ngờ bịa thành tích '{exact_ach}' không có trong dữ kiện nguồn — "
                "cần xóa hoặc bổ sung nguồn xác thực."
            )
            _add(
                prefix="fact",
                issue_type="FACT_CHECK",
                category="FACT_CHECK",
                severity="warning",
                field=field_id,
                exact_text=exact_ach,
                replacement="",
                reason=ach_reason,
                badge_label=ach_reason,
                action_label="Xóa cụm bịa thành tích",
                sub_type="FABRICATED_ACHIEVEMENT",
            )

    # -------------------------------------------------------------------------
    # GATE B8 (Stage 4): LOOKUP intent article must state the asked fact -> error FACT_CHECK
    # -------------------------------------------------------------------------
    if eff_intent in _LOOKUP_INTENTS_SET:
        full_no_lookup = _strip_accents_lower(" ".join(txt for _, txt in entries))
        full_raw_lookup = " ".join(txt for _, txt in entries)
        lookup_facts = pkt_dict.get("lookup_facts") if isinstance(pkt_dict.get("lookup_facts"), dict) else {}
        qu_dict = pkt_dict.get("query_understanding") if isinstance(pkt_dict.get("query_understanding"), dict) else {}
        slots_dict = (
            qu_dict.get("slots")
            if isinstance(qu_dict.get("slots"), dict)
            else (pkt_dict.get("query_slots") if isinstance(pkt_dict.get("query_slots"), dict) else {})
        )
        team_q = _clean_text(slots_dict.get("team"))
        opp_q = _clean_text(slots_dict.get("opponent") or lookup_facts.get("opponent"))
        asked_f = str(slots_dict.get("asked_field") or "").strip().lower()
        target_lk_field = (
            "section_0_body"
            if any(fid == "section_0_body" for fid, _ in entries)
            else ("summary_0" if any(fid == "summary_0" for fid, _ in entries) else "title")
        )

        # Unpack nested fixture dict if present
        fix_obj = (
            lookup_facts.get("next_fixture")
            or lookup_facts.get("last_result")
            or lookup_facts.get("fixture")
            or (lookup_facts if (lookup_facts.get("home_team") and lookup_facts.get("away_team")) else None)
        )
        if not isinstance(fix_obj, dict):
            fix_obj = {}

        if not opp_q and fix_obj.get("home_team") and fix_obj.get("away_team"):
            f_ht = _clean_text(fix_obj.get("home_team"))
            f_at = _clean_text(fix_obj.get("away_team"))
            if team_q and _strip_accents_lower(team_q) in _strip_accents_lower(f_ht):
                opp_q = f_at
            elif team_q and _strip_accents_lower(team_q) in _strip_accents_lower(f_at):
                opp_q = f_ht
            else:
                opp_q = f_at

        kickoff_val = _clean_text(lookup_facts.get("kickoff_vn") or fix_obj.get("kickoff_vn"))
        missing_lk_items: List[str] = []

        if eff_intent == "NEXT_FIXTURE":
            if opp_q:
                if _strip_accents_lower(opp_q) not in full_no_lookup:
                    missing_lk_items.append(f"đối thủ '{opp_q}'")
            elif asked_f in ("opponent", "") and team_q:
                # No lookup_facts provided: verify at least some opponent is named after matchup cues
                opp_cue_m = re.search(
                    r"(?:gặp|chạm\s+trán|đối\s+đầu|tiếp\s+đón|làm\s+khách(?:\s+trên\s+sân)?|vs\.?)\s+([A-ZÀ-Ỹ][A-Za-zÀ-ỹ]+(?:\s+[A-ZÀ-Ỹ][A-Za-zÀ-ỹ]+)?)",
                    full_raw_lookup,
                )
                if not opp_cue_m or _strip_accents_lower(opp_cue_m.group(1)) == _strip_accents_lower(team_q):
                    missing_lk_items.append("tên đối thủ ở trận tiếp theo")
            if kickoff_val:
                # Extract HH:MM and DD/MM from ISO 'YYYY-MM-DDTHH:MM:SS+07:00' or Vietnamese format
                m_iso = re.search(r"(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}:\d{2})", kickoff_val)
                time_ok = False
                if m_iso:
                    dd, mm, hhmm = m_iso.group(3), m_iso.group(2), m_iso.group(4)
                    dd_i, mm_i = str(int(dd)), str(int(mm))
                    date_variants = (f"{dd}/{mm}", f"{dd_i}/{mm_i}", f"{dd}/{mm_i}", f"{dd_i}/{mm}", f"{dd}-{mm}")
                    time_ok = (hhmm in full_raw_lookup) or any(dv in full_raw_lookup for dv in date_variants)
                else:
                    time_ok = _strip_accents_lower(kickoff_val) in full_no_lookup
                if not time_ok:
                    missing_lk_items.append(f"thời gian thi đấu '{kickoff_val}'")
        elif eff_intent == "LAST_RESULT":
            if opp_q and _strip_accents_lower(opp_q) not in full_no_lookup:
                missing_lk_items.append(f"đối thủ '{opp_q}'")
            hs_lk = fix_obj.get("home_score") if fix_obj.get("home_score") is not None else (eff_match or {}).get("home_score")
            as_lk = fix_obj.get("away_score") if fix_obj.get("away_score") is not None else (eff_match or {}).get("away_score")
            if hs_lk is not None and as_lk is not None:
                h_i, a_i = int(hs_lk), int(as_lk)
                if not re.search(rf"(?<!\d)(?:{h_i}\s*[-–:]\s*{a_i}|{a_i}\s*[-–:]\s*{h_i})(?!\d)", full_raw_lookup):
                    missing_lk_items.append(f"tỷ số '{h_i}-{a_i}'")
            elif asked_f in ("score", "result", ""):
                if not re.search(r"(?<!\d)\d{1,2}\s*[-–:]\s*\d{1,2}(?!\d)", full_raw_lookup):
                    missing_lk_items.append("tỷ số trận gần nhất")
        elif eff_intent == "FIXTURE_LIST":
            fx_list = lookup_facts.get("fixtures") if isinstance(lookup_facts.get("fixtures"), list) else []
            if fx_list:
                any_fx_hit = False
                for fx in fx_list[:6]:
                    if not isinstance(fx, dict):
                        continue
                    for k_t in ("home_team", "away_team"):
                        t_v = _clean_text(fx.get(k_t))
                        if t_v and _strip_accents_lower(t_v) != _strip_accents_lower(team_q) and _strip_accents_lower(t_v) in full_no_lookup:
                            any_fx_hit = True
                            break
                    if any_fx_hit:
                        break
                if not any_fx_hit:
                    missing_lk_items.append("các cặp đấu cụ thể trong danh sách lịch thi đấu")
        elif eff_intent == "STANDINGS":
            st_rows = (
                lookup_facts.get("standings_rows")
                or (lookup_facts.get("standings") or {}).get("rows")
                or lookup_facts.get("rows")
                or []
            )
            target_row = lookup_facts.get("team_standing") if isinstance(lookup_facts.get("team_standing"), dict) else None
            if target_row is None and isinstance(st_rows, list) and team_q:
                for row in st_rows:
                    if isinstance(row, dict) and _strip_accents_lower(team_q) in _strip_accents_lower(str(row.get("team") or "")):
                        target_row = row
                        break
            rank_val = (target_row or {}).get("rank") or lookup_facts.get("rank")
            pts_val = (target_row or {}).get("points") or lookup_facts.get("points")
            if rank_val is not None:
                r_s = str(int(rank_val))
                has_rank = bool(
                    re.search(rf"(?:thu|hang|vi\s+tri|top|#)\s*{re.escape(r_s)}(?!\d)", full_no_lookup)
                    or (pts_val is not None and re.search(rf"\b{re.escape(str(int(pts_val)))}\s*diem\b", full_no_lookup))
                )
                if not has_rank:
                    missing_lk_items.append(f"thứ hạng #{r_s} trên bảng xếp hạng")
            elif asked_f == "rank" and not re.search(r"(?:thu|hang|vi\s+tri|top)\s*\d+", full_no_lookup):
                missing_lk_items.append("thứ hạng trên bảng xếp hạng")
        elif eff_intent == "HEAD_TO_HEAD":
            if team_q and _strip_accents_lower(team_q) not in full_no_lookup:
                missing_lk_items.append(f"đội '{team_q}'")
            if opp_q and _strip_accents_lower(opp_q) not in full_no_lookup:
                missing_lk_items.append(f"đối thủ '{opp_q}'")
        else:
            # INJURY_NEWS / TRANSFER_NEWS / PLAYER_FORM
            if team_q and _strip_accents_lower(team_q) not in full_no_lookup:
                missing_lk_items.append(f"đối tượng được hỏi '{team_q}'")
            admin_facts = lookup_facts.get("admin_supplied_facts") or lookup_facts.get("manual_notes") or lookup_facts.get("notes")
            if admin_facts:
                af_txt = _flatten_lookup_values_to_text(admin_facts)
                af_toks = [
                    t for t in re.findall(r"[a-z0-9]{3,}", _strip_accents_lower(af_txt))
                    if t not in _MANDATORY_CORE_STOPWORDS
                ][:6]
                if af_toks and not any(t in full_no_lookup for t in af_toks):
                    missing_lk_items.append("dữ kiện cốt lõi được yêu cầu tra cứu")

        if missing_lk_items:
            lk_reason = (
                f"Bài tra cứu ({eff_intent}) chưa nêu rõ thông tin người đọc hỏi: "
                f"{', '.join(missing_lk_items)}."
            )
            _add(
                prefix="fact",
                issue_type="FACT_CHECK",
                category="FACT_CHECK",
                severity="error",
                field=target_lk_field,
                exact_text="",
                replacement="",
                reason=lk_reason,
                badge_label=lk_reason,
                action_label="✨ Viết lại mục",
                sub_type="LOOKUP_MISSING_ASKED_FIELD",
            )

    # -------------------------------------------------------------------------
    # GATE C: topic_intent == "MATCH_RECAP" — Completed-Match Tense Lock
    # -------------------------------------------------------------------------
    if eff_intent == "MATCH_RECAP":
        tense_reason = "Bài tường thuật trận đấu đã kết thúc không dùng từ dự đoán tương lai."
        joined_tense_low = "\n".join(txt for _, txt in entries).lower()
        if any(k in joined_tense_low for k in _MATCH_RECAP_FUTURE_TENSE_MAP):
            for field_id, text in entries:
                for m in _MATCH_RECAP_FUTURE_TENSE_RE.finditer(text):
                    exact_ft = m.group(0)
                    norm_k = _MULTI_SPACE_RE.sub(" ", exact_ft.lower()).strip()
                    base_rep = _MATCH_RECAP_FUTURE_TENSE_MAP.get(norm_k, "đã mang lại")
                    rep_past = _apply_case_like(exact_ft, base_rep)
                    _add(
                        prefix="style",
                        issue_type="GOOGLE_NEWS_STYLE",
                        category="GOOGLE_NEWS_STYLE",
                        severity="warning",
                        field=field_id,
                        exact_text=exact_ft,
                        replacement=rep_past,
                        reason=tense_reason,
                        badge_label=f"{tense_reason} ('{exact_ft}' → '{rep_past}')",
                        action_label="Đổi thì quá khứ",
                        sub_type="MATCH_RECAP_FUTURE_TENSE",
                    )

    # -------------------------------------------------------------------------
    # MANDATORY POINTS COVERAGE CHECK (EEAT warning)
    # -------------------------------------------------------------------------
    if eff_mandatory:
        if field_low_no:
            full_blob_no = " ".join(field_low_no.values())
        else:
            full_blob_no = _strip_accents_lower(" ".join(txt for _, txt in entries))
        has_sec_1 = any(fid == "section_1_body" for fid, _ in entries)
        has_sec_0 = any(fid == "section_0_body" for fid, _ in entries)
        target_mp_field = "section_1_body" if has_sec_1 else ("section_0_body" if has_sec_0 else "title")

        for mp in eff_mandatory:
            mp_clean = _clean_text(mp)
            if not mp_clean:
                continue
            mp_no = _strip_accents_lower(mp_clean)
            if mp_no in full_blob_no:
                continue
            raw_toks = [t for t in re.findall(r"[a-z0-9-]+", mp_no) if len(t) >= 2]
            core_toks = [t for t in raw_toks if t not in _MANDATORY_CORE_STOPWORDS]
            if not core_toks:
                core_toks = raw_toks
            if not core_toks:
                continue
            hits = sum(1 for tok in core_toks if re.search(rf"(?<![a-z0-9]){re.escape(tok)}(?![a-z0-9])", full_blob_no))
            if len(core_toks) <= 2:
                covered = hits == len(core_toks)
            else:
                need = max(2, int((len(core_toks) * 0.6) + 0.999))
                covered = hits >= need
            if not covered:
                mp_reason = (
                    f"Thiếu trọng tâm bắt buộc theo yêu cầu biên tập: '{mp_clean}' — "
                    "nên bổ sung phân tích rõ nội dung này trong mục H2."
                )
                _add(
                    prefix="eeat",
                    issue_type="EEAT",
                    category="EEAT",
                    severity="warning",
                    field=target_mp_field,
                    exact_text="",
                    replacement="",
                    reason=mp_reason,
                    badge_label=mp_reason,
                    action_label="Bổ sung trọng tâm",
                    sub_type="MISSING_MANDATORY_POINT",
                )

    return findings


_STORY_KW_QUALIFIER_RE: re.Pattern[str] = re.compile(
    r"\b(?:doi\s+bong\s+toi\s+yeu|vi\s+sao\s+toi\s+yeu|toi\s+yeu|cua\s+toi|"
    r"cam\s+nhan\s+ve|cau\s+chuyen\s+ve|cau\s+chuyen|chan\s+dung|"
    r"hanh\s+trinh\s+va\s+ban\s+sac|ban\s+sac\s+cua)\b",
    re.IGNORECASE,
)


_OPEN_KW_FILLER_TOKENS: frozenset[str] = frozenset({
    "mon", "ve", "cua", "tai", "o", "cho", "voi", "va", "trong", "khi",
    "nhung", "cac", "nhieu", "hien", "nay", "se", "dang", "duoc", "la",
    "bi", "den", "tu", "qua", "mot", "theo",
})


def _extract_story_core_keyword(clean_focus_kw: str) -> str:
    """Strip club-story affection qualifiers (e.g. 'đội bóng tôi yêu') to recover the core entity keyword."""
    kw_no = _strip_accents_lower(clean_focus_kw)
    if not kw_no:
        return ""
    core_kw = _MULTI_SPACE_RE.sub(" ", _STORY_KW_QUALIFIER_RE.sub(" ", kw_no)).strip()
    core_kw = re.sub(r"^(?:ve|cua)\s+|\s+(?:ve|cua)$", "", core_kw).strip()
    if not core_kw or core_kw == kw_no or len(core_kw) < 2 or core_kw in {
        "bong da", "cau long", "pickleball", "tennis", "bong ro", "the thao chung",
    }:
        return ""
    return core_kw


def _title_contains_focus_keyword(raw_title: str, clean_focus_kw: str) -> bool:
    """Check whether `raw_title` satisfies `clean_focus_kw` (`A vs B`, `A 2-1 B`, `<Entity> <Year>`, club story qualifiers, and clean <= 10-word open keywords)."""
    title_no = _strip_accents_lower(raw_title)
    kw_no = _strip_accents_lower(clean_focus_kw)
    if not kw_no:
        return True
    if kw_no in title_no:
        return True
    m_vs = re.match(r"^(.+?)\s+(?:vs\.?|dau\s+voi|doi\s+dau)\s+(.+?)$", kw_no)
    if m_vs:
        t1 = m_vs.group(1).strip()
        t2 = m_vs.group(2).strip()
        if t1 and t2 and t1 in title_no and t2 in title_no:
            return True
    m_sc = re.match(r"^(.+?)\s+(\d{1,2})\s*[-–]\s*(\d{1,2})\s+(.+?)$", kw_no)
    if m_sc:
        t1, sa, sb, t2 = m_sc.group(1).strip(), m_sc.group(2), m_sc.group(3), m_sc.group(4).strip()
        if t1 and t2 and t1 in title_no and t2 in title_no and (f"{sa}-{sb}" in title_no or f"{sa}–{sb}" in title_no):
            return True
    m_yr = re.match(r"^(.+?)\s+(20\d{2}(?:\s*[-/]\s*(?:20)?\d{2})?)$", kw_no)
    if m_yr:
        base_kw, yr_tok = m_yr.group(1).strip(), re.sub(r"\s+", "", m_yr.group(2))
        title_compact = re.sub(r"\s+", "", title_no)
        if base_kw and base_kw in title_no and (yr_tok in title_no or yr_tok in title_compact):
            return True
    core_kw = _extract_story_core_keyword(clean_focus_kw)
    if core_kw and core_kw in title_no:
        return True
    if not m_vs and not m_sc and not re.search(r"\b\d{1,2}\s*[-–]\s*\d{1,2}\b", kw_no):
        kw_tokens = re.findall(r"[a-z0-9]+", kw_no)
        title_tokens = re.findall(r"[a-z0-9]+", title_no)
        title_token_set = set(title_tokens)
        core_tokens = [t for t in kw_tokens if t not in _OPEN_KW_FILLER_TOKENS]
        if 2 <= len(core_tokens) <= 9 and len(kw_tokens) <= 10:
            if all(t in title_token_set for t in core_tokens):
                return True
            if len(core_tokens) >= 4:
                hits = sum(1 for t in core_tokens if t in title_token_set)
                need_hits = max(3, (len(core_tokens) * 65 + 99) // 100)
                if hits >= need_hits:
                    title_joined = " ".join(title_tokens)
                    has_core_bigram = any(
                        f"{core_tokens[idx]} {core_tokens[idx + 1]}" in title_joined
                        for idx in range(len(core_tokens) - 1)
                    )
                    if has_core_bigram:
                        return True
    return False


def audit_article_fast_cpu(
    *,
    title: str,
    sport_type: str = "",
    category: str = "",
    summary_bullets: Optional[Union[List[str], str]] = None,
    sapo: Optional[str] = None,
    sections: Optional[List[Dict[str, str]]] = None,
    court_tip: str = "",
    cta_label: str = "",
    cta_url: str = "",
    locked_facts: str = "",
    recent_articles: Optional[List[Dict[str, Any]]] = None,
    target_keywords: Optional[List[str]] = None,
    focus_keyword: Optional[str] = None,
    prompt: Optional[str] = None,
    min_pass_score: int = 85,
    match_facts: Optional[Dict[str, Any]] = None,
    context_packet: Optional[Dict[str, Any]] = None,
    mandatory_points: Optional[Sequence[str]] = None,
    topic_intent: Optional[str] = None,
    allow_score_claims: Optional[bool] = None,
    length: str = "standard",
) -> Dict[str, Any]:
    """
    Bộ kiểm tra Google News, Chính tả Tiếng Việt, Từ ghép vô nghĩa, Readability (>120w đoạn / >35w câu),
    E-E-A-T, Court Tip, CTA bộ môn, SEO & Bản quyền 100% CPU (< 30ms, 0% VRAM).
    """
    raw_title = unicodedata.normalize("NFC", str(title or "")).strip()
    raw_bullets = _coerce_sapo_bullets(summary_bullets, sapo)
    raw_sections: List[Dict[str, str]] = []
    for sec in (sections or []):
        if isinstance(sec, dict):
            raw_sections.append({
                "heading": unicodedata.normalize("NFC", str(sec.get("heading") or sec.get("title") or "")).strip(),
                "body": unicodedata.normalize("NFC", str(sec.get("body") or sec.get("content") or "")).replace("\r\n", "\n").strip(),
            })
    raw_tip = unicodedata.normalize("NFC", str(court_tip or "")).strip()
    raw_cta_label = unicodedata.normalize("NFC", str(cta_label or "")).strip()
    raw_cta = str(cta_url or "").strip()
    raw_locked = unicodedata.normalize("NFC", str(locked_facts or "")).strip()
    clean_focus_kw = unicodedata.normalize("NFC", str(focus_keyword or "")).strip()
    raw_prompt_ctx = unicodedata.normalize("NFC", str(prompt or "")).strip()

    # SEO & Entity plan (100% CPU, cached): normalizes prompt/title typos & extracts accurate effective_focus_keyword
    seo_plan = _cached_seo_plan_immutable(
        raw_prompt_ctx or raw_title,
        str(sport_type or ""),
        clean_focus_kw,
    )
    norm_sport_ctx = normalize_sport_type(sport_type) if sport_type else seo_plan["inferred_sport_type"]

    # Ordered list of (field_id, field_text) for per-field scanning
    field_entries: List[Tuple[str, str]] = []
    if raw_title:
        field_entries.append(("title", raw_title))
    for idx, b in enumerate(raw_bullets):
        if b:
            field_entries.append((f"summary_{idx}", b))
    for idx, sec in enumerate(raw_sections):
        if sec["heading"]:
            field_entries.append((f"section_{idx}_heading", sec["heading"]))
        if sec["body"]:
            field_entries.append((f"section_{idx}_body", sec["body"]))
    if raw_tip:
        field_entries.append(("court_tip", raw_tip))

    full_text = "\n".join(txt for _, txt in field_entries).strip()
    word_count = len(full_text.split()) if full_text else 0
    body_word_count = sum(len(sec["body"].split()) for sec in raw_sections if sec["body"])
    norm_length = str(length or "standard").strip().lower()
    if norm_length not in LENGTH_CONFIG:
        norm_length = "standard"
    preset_min_words = int(LENGTH_CONFIG[norm_length]["min_words"])

    issues: List[Dict[str, Any]] = []
    counters: Dict[str, int] = {
        "spell": 0,
        "read": 0,
        "eeat": 0,
        "style": 0,
        "fact": 0,
        "seo": 0,
        "copy": 0,
    }
    seen_issue_keys: Set[Tuple[str, str, str, str]] = set()

    def _emit_issue(
        *,
        prefix: str,
        issue_type: str,
        severity: str,
        field: str,
        exact_text: str,
        replacement: str,
        badge_label: str,
        action_label: str,
        category_override: Optional[str] = None,
        reason: Optional[str] = None,
        sub_type: Optional[str] = None,
        recommended_cta: Optional[Dict[str, str]] = None,
    ) -> None:
        dedup_key = (issue_type, sub_type or "", field, exact_text)
        if dedup_key in seen_issue_keys:
            return
        seen_issue_keys.add(dedup_key)
        counters[prefix] += 1
        iss_id = f"iss_{prefix}_{counters[prefix]}"
        unified_cat = category_override or _TYPE_TO_UNIFIED_CATEGORY.get(issue_type, "GOOGLE_NEWS_STYLE")
        reason_text = reason or badge_label
        payload_iss: Dict[str, Any] = {
            "issue_id": iss_id,
            "id": iss_id,
            "severity": severity,
            "category": unified_cat,
            "type": issue_type,
            "target_field": field,
            "field": field,
            "section_index": _extract_section_index(field),
            "exact_text": exact_text,
            "suggestion_text": replacement,
            "replacement": replacement,
            "reason": reason_text,
            "message": reason_text,
            "badge_label": badge_label,
            "action_label": action_label,
        }
        if sub_type:
            payload_iss["sub_type"] = sub_type
        if recommended_cta:
            payload_iss["recommended_cta"] = dict(recommended_cta)
        issues.append(payload_iss)

    # =========================================================================
    # 1. SPELLING & FABRICATED COMPOUND ENGINE (severity="error")
    # =========================================================================
    spelling_count = 0
    # Ultra-fast O(1)/C-substring pre-checks avoid running 150-alt regex NFAs when 0 dictionary hits exist (~3ms saved)
    low_full_nfc = full_text.lower() if full_text else ""
    has_any_compound = any(ck in low_full_nfc for ck in _COMPOUND_KEYS_TUPLE) if low_full_nfc else False
    if low_full_nfc:
        _full_word_set = set(_TOKEN_RE.findall(low_full_nfc))
        has_any_typo_dict = bool(_full_word_set & _TYPO_SINGLE_WORDS) or any(mp in low_full_nfc for mp in _TYPO_MULTI_PHRASES)
    else:
        has_any_typo_dict = False
    has_any_foreign = (not full_text.isascii()) and bool(_FOREIGN_SCRIPT_RE.search(full_text)) if full_text else False

    for field_id, text in field_entries:
        masked = _mask_non_prose_spans(text)
        field_low = text.lower()
        flagged_spans: List[Tuple[int, int]] = []

        def _overlaps(s: int, e: int) -> bool:
            if not flagged_spans:
                return False
            return any(not (e <= fs or s >= fe) for fs, fe in flagged_spans)

        # 1a0. Fabricated Sino-Vietnamese LLM compounds & machine-translation calques
        if has_any_compound and any(ck in field_low for ck in _COMPOUND_KEYS_TUPLE):
            for m in _COMBINED_COMPOUND_RE.finditer(masked):
                s, e = m.span()
                if _overlaps(s, e):
                    continue
                exact = text[s:e]
                norm_key = _MULTI_SPACE_RE.sub(" ", exact.lower()).strip()
                good_val = _COMPOUND_CALQUE_LOOKUP.get(norm_key)
                if not good_val:
                    continue
                suggested = _apply_case_like(exact, good_val)
                if suggested == exact:
                    continue
                flagged_spans.append((s, e))
                spelling_count += 1
                _emit_issue(
                    prefix="spell",
                    issue_type="SPELLING",
                    severity="error",
                    field=field_id,
                    exact_text=exact,
                    replacement=suggested,
                    badge_label=f"Từ ghép vô nghĩa / dịch máy: '{exact}' → Sửa thành '{suggested}'",
                    action_label="Sửa nhanh",
                )

        # 1a. Common VN & KB sports entity typo dictionary (single-pass NFC matching, per-field pre-filtered)
        if has_any_typo_dict and (
            (set(_TOKEN_RE.findall(field_low)) & _TYPO_SINGLE_WORDS)
            or any(mp in field_low for mp in _TYPO_MULTI_PHRASES)
        ):
            for m in _COMBINED_TYPO_RE.finditer(masked):
                s, e = m.span()
                if _overlaps(s, e):
                    continue
                exact = text[s:e]
                norm_key = _MULTI_SPACE_RE.sub(" ", exact.lower()).strip()
                right_val = _TYPO_LOOKUP_NORM.get(norm_key)
                if not right_val:
                    continue
                if norm_key == "bóng da":
                    after = masked[e:min(len(masked), e + 18)].lstrip().lower()
                    if after.startswith(("thật", "pu", "tổng hợp", "microfiber")):
                        continue
                suggested = _apply_case_like(exact, right_val)
                if suggested == exact:
                    continue
                flagged_spans.append((s, e))
                spelling_count += 1
                if norm_key in _KB_STRICT_TYPO_KEYS:
                    typo_msg = f"Sai chính tả tên thể thao/thực thể '{suggested}': '{exact}' → Sửa thành '{suggested}'"
                else:
                    typo_msg = f"Sai chính tả: '{exact}' → Sửa thành '{suggested}'"
                _emit_issue(
                    prefix="spell",
                    issue_type="SPELLING",
                    severity="error",
                    field=field_id,
                    exact_text=exact,
                    replacement=suggested,
                    badge_label=typo_msg,
                    reason=typo_msg,
                    action_label="Sửa nhanh",
                )

        # 1b. Foreign scripts (CJK / Cyrillic) & replacement char (\ufffd)
        if has_any_foreign:
            for m in _FOREIGN_SCRIPT_RE.finditer(masked):
                s, e = m.span()
                if _overlaps(s, e):
                    continue
                exact = text[s:e]
                cleaned_tok = _CJK_REGEX.sub("", _CYRILLIC_REGEX.sub("", exact)).replace("\ufffd", "")
                flagged_spans.append((s, e))
                spelling_count += 1
                _emit_issue(
                    prefix="spell",
                    issue_type="SPELLING",
                    severity="error",
                    field=field_id,
                    exact_text=exact,
                    replacement=cleaned_tok,
                    badge_label=f"Ký tự ngoại lai / lỗi mã hóa: '{exact}'",
                    action_label="Xóa ký tự lỗi",
                )

        # 1c. Per-token Vietnamese phonotactics, double tone, misplaced tone, Telex/VNI & Levenshtein==1
        for m in _TOKEN_RE.finditer(masked):
            s, e = m.span()
            if flagged_spans and _overlaps(s, e):
                continue
            tok = text[s:e]
            if tok in _CLEAN_TOKEN_CACHE:
                continue
            tok_low = tok.lower()

            # Skip pure numbers, currency/unit tokens (000đ, 120k, 16mm, 50m, 4U, 2-3-1, 2026)
            if not any(ch.isalpha() for ch in tok):
                if len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                    _CLEAN_TOKEN_CACHE.add(tok)
                continue
            if any(ch.isdigit() for ch in tok):
                # Only inspect tokens like 'đấu1', 'sân2' (Vietnamese accented word + single VNI digit)
                if not _VNI_TOKEN_RE.fullmatch(tok) or not _has_vn_diacritic(tok):
                    if len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                        _CLEAN_TOKEN_CACHE.add(tok)
                    continue
            if tok_low in WHITELIST_TERMS:
                if len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                    _CLEAN_TOKEN_CACHE.add(tok)
                continue
            # Check hyphenated parts against whitelist (e.g., Non-Volley, Warm-up, Fair-Play)
            if "-" in tok:
                parts = [p for p in tok.split("-") if p]
                if all(p.lower() in WHITELIST_TERMS or p.isdigit() or _is_valid_vn_syllable(p) for p in parts):
                    if len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                        _CLEAN_TOKEN_CACHE.add(tok)
                    continue

            # (i) Double tone mark on a Vietnamese word (e.g., 'đấú', 'cầù')
            if "-" not in tok and _count_tone_marks(tok) >= 2:
                fixed = _fix_double_tone_word(tok)
                flagged_spans.append((s, e))
                spelling_count += 1
                _emit_issue(
                    prefix="spell",
                    issue_type="SPELLING",
                    severity="error",
                    field=field_id,
                    exact_text=tok,
                    replacement=fixed,
                    badge_label=f"Sai dấu thanh điệu kép: '{tok}' → Sửa thành '{fixed}'",
                    action_label="Sửa nhanh",
                )
                continue

            # (ii) Misplaced tone mark on ươ/iê/uô/yê (e.g., 'trựơt' -> 'trượt', 'nứơc' -> 'nước')
            if "-" not in tok and _has_vn_diacritic(tok):
                misplaced_fix = _check_misplaced_vn_tone(tok)
                if misplaced_fix:
                    flagged_spans.append((s, e))
                    spelling_count += 1
                    _emit_issue(
                        prefix="spell",
                        issue_type="SPELLING",
                        severity="error",
                        field=field_id,
                        exact_text=tok,
                        replacement=misplaced_fix,
                        badge_label=f"Sai vị trí dấu tiếng Việt: '{tok}' → Sửa thành '{misplaced_fix}'",
                        action_label="Sửa nhanh",
                    )
                    continue

            # (iii) Vietnamese accented word with Telex/VNI leak or broken syllable
            if "-" not in tok and _has_vn_diacritic(tok):
                # Dangling VNI digit at end of accented word (e.g., 'đấu1', 'sân2')
                if _VNI_END_RE.search(tok):
                    fixed = tok[:-1]
                    flagged_spans.append((s, e))
                    spelling_count += 1
                    _emit_issue(
                        prefix="spell",
                        issue_type="SPELLING",
                        severity="error",
                        field=field_id,
                        exact_text=tok,
                        replacement=fixed,
                        badge_label=f"Lỗi gõ VNI: '{tok}' → Sửa thành '{fixed}'",
                        action_label="Sửa nhanh",
                    )
                    continue

                # Accented word containing w/f/j/z (100% Telex typo)
                if any(ch in "fjwz" for ch in tok_low):
                    fixed = re.sub(r"[fjwzFJWZ]+", "", tok)
                    flagged_spans.append((s, e))
                    spelling_count += 1
                    _emit_issue(
                        prefix="spell",
                        issue_type="SPELLING",
                        severity="error",
                        field=field_id,
                        exact_text=tok,
                        replacement=fixed or tok,
                        badge_label=f"Lỗi gõ Telex: '{tok}' → Sửa thành '{fixed or tok}'",
                        action_label="Sửa nhanh",
                    )
                    continue

                # Invalid Vietnamese syllable (e.g., trailing Telex tone key 'đấus', 'bóngr', 'chiếnn')
                if not _is_valid_vn_syllable(tok):
                    candidate = tok
                    if len(tok) >= 3 and tok_low[-1] in "sfrxjwz" and _is_valid_vn_syllable(tok[:-1]):
                        candidate = tok[:-1]
                    elif len(tok) >= 3 and tok_low[-1] == tok_low[-2] and _is_valid_vn_syllable(tok[:-1]):
                        candidate = tok[:-1]
                    if candidate != tok:
                        flagged_spans.append((s, e))
                        spelling_count += 1
                        _emit_issue(
                            prefix="spell",
                            issue_type="SPELLING",
                            severity="error",
                            field=field_id,
                            exact_text=tok,
                            replacement=candidate,
                            badge_label=f"Sai chính tả (lỗi gõ phím): '{tok}' → Sửa thành '{candidate}'",
                            action_label="Sửa nhanh",
                        )
                    else:
                        flagged_spans.append((s, e))
                        spelling_count += 1
                        _emit_issue(
                            prefix="spell",
                            issue_type="SPELLING",
                            severity="error",
                            field=field_id,
                            exact_text=tok,
                            replacement=tok,
                            badge_label=f"Từ tiếng Việt không hợp lệ: '{tok}' — Cần rà soát lại",
                            action_label="Kiểm tra",
                        )
                elif len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                    _CLEAN_TOKEN_CACHE.add(tok)
                continue

            # (iv) Pure-ASCII tokens: Levenshtein == 1 vs CORE_SPORTS_TERMS + dangling Telex f/j/w/z
            if tok.isascii() and tok.isalpha() and len(tok) >= 3:
                # Skip short all-caps acronyms (<= 4 chars)
                if tok.isupper() and len(tok) <= 4:
                    continue

                # Levenshtein == 1 against core sports terms & KB Latin entity names (length-bucketed O(1))
                tok_len = len(tok)
                if tok_len >= 5 and not _is_valid_vn_syllable(tok):
                    matched_core = None
                    for cand_len in (tok_len - 1, tok_len, tok_len + 1):
                        for core_low, core_term in _CORE_TERMS_BY_LEN.get(cand_len, ()):
                            if _levenshtein_is_one(tok_low, core_low):
                                matched_core = core_term
                                break
                        if matched_core:
                            break
                    if not matched_core and tok_len >= 6:
                        for cand_len in (tok_len - 1, tok_len, tok_len + 1):
                            for kb_low, kb_canon_word in _KB_LATIN_BY_LEN.get(cand_len, ()):
                                if _levenshtein_is_one(tok_low, kb_low):
                                    matched_core = kb_canon_word
                                    break
                            if matched_core:
                                break
                    if matched_core:
                        flagged_spans.append((s, e))
                        spelling_count += 1
                        _emit_issue(
                            prefix="spell",
                            issue_type="SPELLING",
                            severity="error",
                            field=field_id,
                            exact_text=tok,
                            replacement=matched_core,
                            badge_label=f"Sai chính tả: '{tok}' → Sửa thành '{matched_core}'",
                            action_label="Sửa nhanh",
                        )
                        continue

                # Pure-ASCII dangling Telex leak (e.g., 'sanf', 'tapj', 'truotj', 'datj', 'choiw', 'buocw')
                if tok_low[-1] in "fjwz" and not tok.isupper():
                    stem = tok[:-1]
                    parsed_stem = _split_vn_syllable(stem)
                    if parsed_stem is not None:
                        _, s_vowels, s_coda = parsed_stem
                        is_telex_leak = False
                        if tok_low[-1] in "jz":
                            is_telex_leak = len(stem) >= 2
                        elif tok_low[-1] in "fw":
                            # Require Vietnamese coda (c/ch/m/n/ng/nh/p/t) or 2+ vowel cluster (choiw, dauf, ngayf)
                            is_telex_leak = (bool(s_coda) and s_coda != "k") or len(s_vowels) >= 2
                        if is_telex_leak:
                            flagged_spans.append((s, e))
                            spelling_count += 1
                            _emit_issue(
                                prefix="spell",
                                issue_type="SPELLING",
                                severity="error",
                                field=field_id,
                                exact_text=tok,
                                replacement=stem,
                                badge_label=f"Lỗi gõ Telex: '{tok}' → Sửa thành '{stem}'",
                                action_label="Sửa nhanh",
                            )
                            continue
            if len(_CLEAN_TOKEN_CACHE) < _CLEAN_TOKEN_CACHE_MAX:
                _CLEAN_TOKEN_CACHE.add(tok)

    # =========================================================================
    # 2. EEAT_TITLE, GOOGLE_NEWS_STYLE, GOOGLE_SEO (TITLE) & FACT_CHECK
    # =========================================================================
    style_warning_count = 0
    eeat_warning_count = 0
    fact_error_count = 0
    chatbot_error_count = 0
    seo_warning_count = 0

    # 2a. Clickbait / Sensationalism + Title length (Google News optimal 45-68 chars)
    title_len = len(raw_title)
    is_title_truncated = title_len > 68
    title_has_clickbait = False

    # Precompute accent-stripped lowercase per field ONCE for clickbait/chatbot/EEAT checks
    field_low_no: Dict[str, str] = {fid: _strip_accents_lower(ftxt) for fid, ftxt in field_entries}
    full_low_no_all = "\n".join(field_low_no.values())

    if raw_title:
        title_alpha_words = [w for w in _ALPHA_WORD_RE.findall(raw_title) if len(w) >= 2]
        non_acronym_words = [w for w in title_alpha_words if w.upper() not in _UPPERCASE_ALLOW_ACRONYMS]
        all_caps_words = [w for w in non_acronym_words if w.isupper()]
        has_all_caps = len(non_acronym_words) >= 4 and (len(all_caps_words) / len(non_acronym_words)) > 0.40
        has_multi_punct = bool(_MULTI_PUNCT_RE.search(raw_title))
        low_title_no = field_low_no.get("title", "")
        matched_title_cb: List[str] = []
        if _COMBINED_CLICKBAIT_NO_ACC_RE.search(low_title_no):
            for cb, cb_no, pat_cb, pat_cb_no in _CLICKBAIT_COMPILED:
                has_real_hit = any(
                    not _is_exempt_clickbait_occurrence(cb_no, raw_title, m.start(), m.end())
                    for m in pat_cb.finditer(raw_title)
                )
                if not has_real_hit:
                    has_real_hit = any(
                        not _is_exempt_clickbait_occurrence(cb_no, low_title_no, m.start(), m.end())
                        for m in pat_cb_no.finditer(low_title_no)
                    )
                if has_real_hit:
                    matched_title_cb.append(cb)

        clean_title_sug = raw_title
        if has_all_caps or has_multi_punct or matched_title_cb:
            title_has_clickbait = True
            clean_title_sug = _declickbait_title(raw_title)
            # Also apply any spelling typo fixes already known on title so 1-click patch is spotless
            for sp_iss in issues:
                if sp_iss["field"] == "title" and sp_iss["type"] == "SPELLING" and sp_iss["exact_text"]:
                    clean_title_sug = re.sub(
                        rf"(?<![\wÀ-ỹ]){re.escape(sp_iss['exact_text'])}(?![\wÀ-ỹ])",
                        lambda _: sp_iss["replacement"],
                        clean_title_sug,
                    )
            reasons_cb: List[str] = []
            if matched_title_cb:
                reasons_cb.append(f"cụm từ giật tít '{matched_title_cb[0]}'")
            if has_multi_punct:
                reasons_cb.append("dấu câu '!!!'/'???'")
            if has_all_caps:
                reasons_cb.append("lạm dụng chữ IN HOA (>40%)")
            cb_reason = (
                f"Tiêu đề mang sắc thái clickbait ({', '.join(reasons_cb)}) — "
                "Google News ưu tiên tiêu đề khách quan, chuẩn báo chí trong 45–68 ký tự."
            )
            style_warning_count += 1
            _emit_issue(
                prefix="style",
                issue_type="GOOGLE_NEWS_STYLE",
                severity="warning",
                field="title",
                exact_text=raw_title,
                replacement=clean_title_sug,
                badge_label=cb_reason,
                reason=cb_reason,
                category_override="GOOGLE_NEWS_STYLE",
                action_label="Chuẩn hóa tiêu đề",
            )

        if title_len > 68:
            shortened = _trim_at_word_boundary(clean_title_sug if title_has_clickbait else raw_title, 66)
            seo_warning_count += 1
            len_reason = f"Tiêu đề dài {title_len} ký tự (> 68) sẽ bị cắt dấu '...' trên Google SERP. Khuyên rút gọn <= 66 ký tự."
            _emit_issue(
                prefix="seo",
                issue_type="GOOGLE_SEO",
                severity="warning",
                field="title",
                exact_text=raw_title,
                replacement=shortened,
                badge_label=len_reason,
                reason=len_reason,
                category_override="GOOGLE_SEO",
                action_label="Rút gọn <= 66 ký tự",
            )
        elif not title_has_clickbait:
            cleaned_dangling = _clean_dangling_title_tail(raw_title)
            has_trailing_punct = bool(re.search(r"[,;:\-–—]\s*$", raw_title))
            if (cleaned_dangling and cleaned_dangling != raw_title and len(cleaned_dangling.split()) >= 3) or has_trailing_punct:
                fixed_dangling = (cleaned_dangling or raw_title).rstrip(" ,;:-–—•|(")
                if fixed_dangling and fixed_dangling != raw_title:
                    style_warning_count += 1
                    dang_reason = (
                        "Tiêu đề H1 bị cắt cụt hoặc kết thúc lửng lơ bằng giới từ/từ nối — "
                        "cần hoàn thiện thành tiêu đề trọn nghĩa 48–66 ký tự."
                    )
                    _emit_issue(
                        prefix="style",
                        issue_type="GOOGLE_NEWS_STYLE",
                        severity="warning",
                        field="title",
                        exact_text=raw_title,
                        replacement=fixed_dangling,
                        badge_label=dang_reason,
                        reason=dang_reason,
                        category_override="GOOGLE_NEWS_STYLE",
                        action_label="Hoàn thiện tiêu đề",
                        sub_type="DANGLING_TITLE",
                    )
        if 0 < title_len < 30 and not title_has_clickbait:
            norm_sp = normalize_sport_type(sport_type) if sport_type else ""
            suffix = (
                f" cùng {norm_sp} SPORTY"
                if (norm_sp and norm_sp != "Thể thao chung" and norm_sp.lower() not in raw_title.lower())
                else " trên hệ thống SPORTY"
            )
            enriched = _trim_at_word_boundary(f"{raw_title.rstrip('.!?:')}{suffix}", 66)
            seo_warning_count += 1
            short_reason = f"Tiêu đề hơi ngắn ({title_len} ký tự). Google News khuyên 45–68 ký tự đủ ngữ cảnh 5W1H."
            _emit_issue(
                prefix="seo",
                issue_type="GOOGLE_SEO",
                severity="warning",
                field="title",
                exact_text=raw_title,
                replacement=enriched,
                badge_label=short_reason,
                reason=short_reason,
                category_override="GOOGLE_SEO",
                action_label="Áp dụng",
            )

        # Check focus_keyword presence in title (ignore bare generic sport dropdown name)
        _clean_focus_no_acc = _strip_accents_lower(clean_focus_kw) if clean_focus_kw else ""
        _clean_focus_is_generic = _clean_focus_no_acc in {
            "bong da", "cau long", "pickleball", "tennis", "bong ro", "the thao chung",
        }
        if clean_focus_kw and not _clean_focus_is_generic and not title_has_clickbait:
            if not _title_contains_focus_keyword(raw_title, clean_focus_kw):
                seo_warning_count += 1
                kw_title_sug = _trim_at_word_boundary(f"{clean_focus_kw}: {raw_title}", 66)
                kw_reason = f"Tiêu đề chưa chứa từ khóa SEO chính '{clean_focus_kw}' — nên đưa từ khóa chính vào tiêu đề Google News."
                _emit_issue(
                    prefix="seo",
                    issue_type="GOOGLE_SEO",
                    severity="warning",
                    field="title",
                    exact_text=raw_title,
                    replacement=kw_title_sug,
                    badge_label=kw_reason,
                    reason=kw_reason,
                    category_override="GOOGLE_SEO",
                    action_label="Chèn từ khóa",
                )

    # Clickbait phrases in non-title fields (body / bullets / court_tip) — single full-text pre-check
    if full_low_no_all and _COMBINED_CLICKBAIT_NO_ACC_RE.search(full_low_no_all):
        for field_id, text in field_entries:
            if field_id == "title":
                continue
            low_no = field_low_no[field_id]
            if not _COMBINED_CLICKBAIT_NO_ACC_RE.search(low_no):
                continue
            for cb, cb_no, pat_cb, pat_cb_no in _CLICKBAIT_COMPILED:
                m_cb = next(
                    (
                        m
                        for m in pat_cb.finditer(text)
                        if not _is_exempt_clickbait_occurrence(cb_no, text, m.start(), m.end())
                    ),
                    None,
                )
                if m_cb:
                    exact_cb = m_cb.group(0)
                    style_warning_count += 1
                    _emit_issue(
                        prefix="style",
                        issue_type="GOOGLE_NEWS_STYLE",
                        severity="warning",
                        field=field_id,
                        exact_text=exact_cb,
                        replacement="nổi bật",
                        badge_label=f"Từ ngữ giật tít clickbait: '{exact_cb}' — Google News ưu tiên ngôn ngữ khách quan",
                        category_override="GOOGLE_NEWS_STYLE",
                        action_label="Thay từ chuẩn",
                    )
                elif pat_cb_no.search(low_no):
                    m_cb2 = next(
                        (
                            m
                            for m in pat_cb_no.finditer(text)
                            if not _is_exempt_clickbait_occurrence(cb_no, text, m.start(), m.end())
                        ),
                        None,
                    )
                    if m_cb2:
                        style_warning_count += 1
                        _emit_issue(
                            prefix="style",
                            issue_type="GOOGLE_NEWS_STYLE",
                            severity="warning",
                            field=field_id,
                            exact_text=m_cb2.group(0),
                            replacement="nổi bật",
                            badge_label=f"Từ ngữ giật tít clickbait: '{m_cb2.group(0)}'",
                            category_override="GOOGLE_NEWS_STYLE",
                            action_label="Thay từ chuẩn",
                        )

    # 2c. 5W1H / EEAT_TITLE check against locked_facts (date dd/mm or SPORTY branch missing in title)
    if raw_locked and raw_title and not title_has_clickbait:
        title_words = raw_title.split()
        tail_count = min(4, max(1, len(title_words)))
        tail_exact = " ".join(title_words[-tail_count:])
        tail_clean = tail_exact.rstrip(" .!?;:")

        locked_dates = _extract_explicit_dates(raw_locked)
        title_dates = {dm for _, dm in _extract_explicit_dates(raw_title)}
        missing_date_str: Optional[str] = None
        for _, (dd, mm) in locked_dates:
            if (dd, mm) not in title_dates:
                missing_date_str = f"{dd:02d}/{mm:02d}"
                break

        locked_branch = _extract_branch_from_text(raw_locked)
        missing_branch_str: Optional[str] = None
        if locked_branch:
            if _strip_accents_lower(locked_branch) not in _strip_accents_lower(raw_title):
                loc_part = re.sub(r"^SPORTY\s+", "", locked_branch, flags=re.IGNORECASE).strip()
                if _strip_accents_lower(loc_part) not in _strip_accents_lower(raw_title):
                    missing_branch_str = locked_branch

        if missing_date_str:
            eeat_warning_count += 1
            _emit_issue(
                prefix="eeat",
                issue_type="EEAT_TITLE",
                severity="warning",
                field="title",
                exact_text=tail_exact,
                replacement=f"{tail_clean} ngày {missing_date_str}",
                badge_label=f"Tăng điểm E-E-A-T (5W1H): Tiêu đề nên bổ sung 'ngày {missing_date_str}' theo dữ kiện khóa",
                category_override="EEAT",
                action_label="Áp dụng",
            )
        elif missing_branch_str:
            eeat_warning_count += 1
            _emit_issue(
                prefix="eeat",
                issue_type="EEAT_TITLE",
                severity="warning",
                field="title",
                exact_text=tail_exact,
                replacement=f"{tail_clean} tại {missing_branch_str}",
                badge_label=f"Tăng điểm E-E-A-T (5W1H): Tiêu đề nên nêu địa điểm '{missing_branch_str}'",
                category_override="EEAT",
                action_label="Áp dụng",
            )

    # 2d. Chatbot voice leak detection (severity="error") — single full-text pre-check
    if full_low_no_all and _COMBINED_CHATBOT_NO_ACC_RE.search(full_low_no_all):
        for field_id, text in field_entries:
            low_no = field_low_no[field_id]
            if not _COMBINED_CHATBOT_NO_ACC_RE.search(low_no):
                continue
            word_iter = None
            for phrase, p_no, tokens_p, pat_no, pat_acc in _CHATBOT_COMPILED:
                if not pat_no.search(low_no):
                    continue
                m_hit = pat_acc.search(text)
                if not m_hit:
                    if word_iter is None:
                        word_iter = list(re.finditer(r"[\wÀ-ỹ/]+", text))
                    n_tok = len(tokens_p)
                    for idx_w in range(len(word_iter) - n_tok + 1):
                        cand_seq = tuple(_strip_accents_lower(word_iter[idx_w + k].group(0)) for k in range(n_tok))
                        if cand_seq == tokens_p:
                            ph_acc_toks = tuple(phrase.lower().split())
                            cand_orig_toks = tuple(word_iter[idx_w + k].group(0).lower() for k in range(n_tok))
                            # Prevent distinct consonant 'đ' (e.g. 'đá Anh') from falsely matching 'd' (e.g. 'dạ anh')
                            if len(ph_acc_toks) == n_tok and any(
                                co.startswith("đ") and po.startswith("d")
                                for co, po in zip(cand_orig_toks, ph_acc_toks)
                            ):
                                continue
                            s_pos = word_iter[idx_w].start()
                            e_pos = word_iter[idx_w + n_tok - 1].end()
                            exact_chat = text[s_pos:e_pos]
                            chatbot_error_count += 1
                            _emit_issue(
                                prefix="style",
                                issue_type="GOOGLE_NEWS_STYLE",
                                severity="error",
                                field=field_id,
                                exact_text=exact_chat,
                                replacement="",
                                badge_label=f"Rò rỉ giọng Chatbot: '{exact_chat}' — Cần giữ văn phong báo chí SPORTY",
                                category_override="GOOGLE_NEWS_STYLE",
                                action_label="Xóa câu lỗi",
                            )
                            break
                else:
                    exact_chat = m_hit.group(0)
                    chatbot_error_count += 1
                    _emit_issue(
                        prefix="style",
                        issue_type="GOOGLE_NEWS_STYLE",
                        severity="error",
                        field=field_id,
                        exact_text=exact_chat,
                        replacement="",
                        badge_label=f"Rò rỉ giọng Chatbot: '{exact_chat}' — Cần giữ văn phong báo chí SPORTY",
                        category_override="GOOGLE_NEWS_STYLE",
                        action_label="Xóa câu lỗi",
                    )

    # 2d2. Football verb slips ('sau khi đánh ...' -> 'sau khi dứt điểm/sút ...') & subjectless 'Thể hiện rõ ...' fragments
    for field_id, text in field_entries:
        if field_id == "title":
            continue
        if norm_sport_ctx == "Bóng đá" and "đánh" in text.lower():
            for m_vb in _FOOTBALL_VERB_SLIP_RE.finditer(text):
                exact_vb = m_vb.group(0)
                if re.search(r"\b(?:trái\s+)?bóng$", exact_vb, re.IGNORECASE):
                    rep_vb = re.sub(r"\bđánh\b", "sút", exact_vb, count=1, flags=re.IGNORECASE)
                else:
                    rep_vb = _apply_case_like(exact_vb, "sau khi dứt điểm")
                style_warning_count += 1
                vb_reason = f"Lỗi dùng động từ sai bộ môn Bóng đá: '{exact_vb}' → Sửa thành '{rep_vb}'."
                _emit_issue(
                    prefix="style",
                    issue_type="GOOGLE_NEWS_STYLE",
                    severity="warning",
                    field=field_id,
                    exact_text=exact_vb,
                    replacement=rep_vb,
                    badge_label=vb_reason,
                    reason=vb_reason,
                    category_override="GOOGLE_NEWS_STYLE",
                    action_label="Sửa động từ bóng đá",
                    sub_type="FOOTBALL_VERB_SLIP",
                )
        if "Thể hiện rõ" in text:
            for m_frag in _FRAGMENT_OPENER_RE.finditer(text):
                exact_frag = m_frag.group(1)
                sent_end = len(text)
                for sep_ch in (".", "!", "?", "\n"):
                    pos_s = text.find(sep_ch, m_frag.start(1))
                    if pos_s != -1 and pos_s < sent_end:
                        sent_end = pos_s
                full_sent = text[m_frag.start(1):sent_end]
                if _FRAGMENT_OPENER_PREDICATE_RE.search(full_sent):
                    continue
                rep_frag = f"Thực tế {exact_frag[0].lower()}{exact_frag[1:]}"
                style_warning_count += 1
                frag_reason = f"Câu mở đầu thiếu chủ ngữ ('{exact_frag}...') — nên bổ sung chủ ngữ hoàn chỉnh."
                _emit_issue(
                    prefix="style",
                    issue_type="GOOGLE_NEWS_STYLE",
                    severity="warning",
                    field=field_id,
                    exact_text=exact_frag,
                    replacement=rep_frag,
                    badge_label=frag_reason,
                    reason=frag_reason,
                    category_override="GOOGLE_NEWS_STYLE",
                    action_label="Bổ sung chủ ngữ",
                    sub_type="FRAGMENT_OPENER",
                )

    # 2e. FACT_CHECK vs locked_facts (money, %, voucher codes) + VN Phone PII block
    for field_id, text in field_entries:
        if "0" not in text:
            continue
        for pm in _VN_PHONE_CLAIM_RE.finditer(text):
            ph = pm.group(0)
            fact_error_count += 1
            _emit_issue(
                prefix="fact",
                issue_type="FACT_MISMATCH",
                severity="error",
                field=field_id,
                exact_text=ph,
                replacement="",
                badge_label=f"Chặn lọt SĐT cá nhân: '{ph}' — Google News & SPORTY cấm công khai SĐT trong bài viết",
                category_override="FACT_CHECK",
                action_label="Xóa SĐT",
            )

    # Resolve Stage 3 match context early so complementary possession % (e.g. 57% -> 43%) is grounded in FACT_CHECK
    _s3_match, _s3_intent, _s3_allow, _s3_mandatory = _resolve_stage3_audit_context(
        locked_facts=raw_locked,
        prompt=raw_prompt_ctx or None,
        match_facts=match_facts,
        context_packet=context_packet,
        topic_intent=topic_intent,
        allow_score_claims=allow_score_claims,
        mandatory_points=mandatory_points,
    )

    if raw_locked:
        locked_money = _extract_monetary_values(raw_locked)
        locked_money_vals = {val for _, val in locked_money}
        locked_pct = _extract_percentages(raw_locked)
        locked_pct_vals = {val for _, val in locked_pct}
        if isinstance(_s3_match, dict):
            t_stats = _s3_match.get("team_stats")
            if isinstance(t_stats, dict):
                for pk in ("home_possession_pct", "away_possession_pct"):
                    pv = t_stats.get(pk)
                    if isinstance(pv, (int, float)):
                        locked_pct_vals.add(round(float(pv), 2))
        if isinstance(context_packet, dict):
            for sf_item in (context_packet.get("structured_fact_sheet") or []):
                sf_s = str(sf_item or "")
                if "%" in sf_s:
                    for _, pv in _extract_percentages(sf_s):
                        locked_pct_vals.add(pv)
        locked_no_acc_pct = _strip_accents_lower(raw_locked)
        if any(k in locked_no_acc_pct for k in ("cam bong", "kiem soat bong", "possession")):
            for _, pv in list(locked_pct):
                if 1.0 <= pv <= 99.0:
                    locked_pct_vals.add(round(100.0 - pv, 2))
        locked_vouchers = _extract_voucher_codes(raw_locked)
        locked_voucher_set = set(locked_vouchers)
        locked_upper = raw_locked.upper()

        for field_id, text in field_entries:
            if not _HAS_DIGIT_RE.search(text):
                continue
            if _MONEY_HINT_RE.search(text):
                for raw_m, val_m in _extract_monetary_values(text):
                    if val_m not in locked_money_vals:
                        rep = locked_money[0][0] if len(locked_money) == 1 else ""
                        fact_error_count += 1
                        _emit_issue(
                            prefix="fact",
                            issue_type="FACT_MISMATCH",
                            severity="error",
                            field=field_id,
                            exact_text=raw_m,
                            replacement=rep,
                            badge_label=(
                                f"Lệch dữ kiện tiền tệ: '{raw_m}' không khớp dữ kiện khóa"
                                + (f" ('{rep}')" if rep else "")
                            ),
                            category_override="FACT_CHECK",
                            action_label="Khớp dữ kiện" if rep else "Xóa số liệu lệch",
                        )

            if "%" in text:
                for raw_p, val_p in _extract_percentages(text):
                    if val_p not in locked_pct_vals:
                        rep = locked_pct[0][0] if len(locked_pct) == 1 else ""
                        fact_error_count += 1
                        _emit_issue(
                            prefix="fact",
                            issue_type="FACT_MISMATCH",
                            severity="error",
                            field=field_id,
                            exact_text=raw_p,
                            replacement=rep,
                            badge_label=(
                                f"Lệch dữ kiện phần trăm: '{raw_p}' không có trong dữ kiện khóa"
                                + (f" ('{rep}')" if rep else "")
                            ),
                            category_override="FACT_CHECK",
                            action_label="Khớp dữ kiện" if rep else "Xóa số liệu lệch",
                        )

            for code in _extract_voucher_codes(text):
                if code not in locked_voucher_set and code.upper() not in locked_upper:
                    rep = locked_vouchers[0] if len(locked_vouchers) == 1 else ""
                    fact_error_count += 1
                    _emit_issue(
                        prefix="fact",
                        issue_type="FACT_MISMATCH",
                        severity="error",
                        field=field_id,
                        exact_text=code,
                        replacement=rep,
                        badge_label=(
                            f"Lệch mã ưu đãi/voucher: '{code}' không có trong dữ kiện khóa"
                            + (f" ('{rep}')" if rep else "")
                        ),
                        category_override="FACT_CHECK",
                        action_label="Khớp mã chuẩn" if rep else "Xóa mã lệch",
                    )

    # 2f. Court Tip completeness (severity="error" if truncated) & missing Court Tip (warning)
    court_tip_error_count = 0
    cta_mismatch_error_count = 0
    missing_court_tip = len(raw_tip) == 0

    if raw_tip and _is_truncated_vietnamese_text(raw_tip, is_court_tip=True):
        repaired_tip = _ensure_complete_vietnamese_sentence(raw_tip, norm_sport_ctx, is_court_tip=True)
        court_tip_error_count += 1
        trunc_reason = (
            "Mẹo ra sân (Court Tip) bị cắt cụt hoặc thiếu dấu kết câu — "
            "cần hoàn thiện thành lời khuyên trọn vẹn 22–45 từ."
        )
        _emit_issue(
            prefix="style",
            issue_type="COURT_TIP",
            severity="error",
            field="court_tip",
            exact_text=raw_tip,
            replacement=repaired_tip,
            badge_label=trunc_reason,
            reason=trunc_reason,
            category_override="GOOGLE_NEWS_STYLE",
            action_label="Sửa mẹo ra sân",
        )
    elif missing_court_tip and (raw_title or raw_sections):
        suggested_tip = _DEFAULT_EXPERT_COURT_TIPS.get(norm_sport_ctx, _DEFAULT_EXPERT_COURT_TIPS["Thể thao chung"])
        eeat_warning_count += 1
        tip_reason = "Thiếu Mẹo ra sân / Lời khuyên chuyên gia (Court Tip) — yếu tố E-E-A-T tăng tính độc quyền Google News."
        _emit_issue(
            prefix="eeat",
            issue_type="EEAT",
            severity="warning",
            field="court_tip",
            exact_text=raw_tip,
            replacement=suggested_tip,
            badge_label=tip_reason,
            reason=tip_reason,
            category_override="EEAT",
            action_label="✨ Thêm mẹo ra sân",
        )

    # 2g. Mismatched Sport CTA check (`cta` + `cta_label`/`cta_url` vs article `sport_type`) -> severity="error"
    if norm_sport_ctx in ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ"):
        default_cta_for_art = get_default_cta_for_sport(norm_sport_ctx)
        cta_url_sport = detect_sport_in_cta_url(raw_cta) if raw_cta else None
        cta_lbl_sport = detect_sport_in_cta_label(raw_cta_label) if raw_cta_label else None
        url_mismatch = bool(cta_url_sport and cta_url_sport != norm_sport_ctx)
        lbl_mismatch = bool(cta_lbl_sport and cta_lbl_sport != norm_sport_ctx)
        if url_mismatch or lbl_mismatch:
            cta_mismatch_error_count += 1
            wrong_sport = cta_url_sport or cta_lbl_sport
            unified_cta_exact = (
                f"{raw_cta_label} ({raw_cta})"
                if (raw_cta_label and raw_cta)
                else (raw_cta_label or raw_cta)
            )
            unified_cta_rep = f"{default_cta_for_art['cta_label']} ({default_cta_for_art['cta_url']})"
            unified_cta_reason = (
                f"CTA đặt sân lệch bộ môn ('{wrong_sport}' ≠ '{norm_sport_ctx}') — "
                f"cần đồng bộ thành '{default_cta_for_art['cta_label']}' ({default_cta_for_art['cta_url']})."
            )
            _emit_issue(
                prefix="eeat",
                issue_type="CTA_MISMATCH",
                severity="error",
                field="cta",
                exact_text=unified_cta_exact,
                replacement=unified_cta_rep,
                badge_label=unified_cta_reason,
                reason=unified_cta_reason,
                category_override="EEAT",
                action_label="Đồng bộ CTA bộ môn",
                recommended_cta=default_cta_for_art,
            )
        if url_mismatch:
            cta_url_reason = (
                f"Đường dẫn CTA lệch bộ môn ('{cta_url_sport}' ≠ '{norm_sport_ctx}') — "
                f"cần đồng bộ về '{default_cta_for_art['cta_url']}'."
            )
            _emit_issue(
                prefix="eeat",
                issue_type="CTA_MISMATCH",
                severity="error",
                field="cta_url",
                exact_text=raw_cta,
                replacement=default_cta_for_art["cta_url"],
                badge_label=cta_url_reason,
                reason=cta_url_reason,
                category_override="EEAT",
                action_label="Đồng bộ CTA bộ môn",
                recommended_cta=default_cta_for_art,
            )
        if lbl_mismatch:
            cta_lbl_reason = (
                f"Nhãn nút CTA lệch bộ môn ('{cta_lbl_sport}' ≠ '{norm_sport_ctx}') — "
                f"cần đồng bộ thành '{default_cta_for_art['cta_label']}'."
            )
            _emit_issue(
                prefix="eeat",
                issue_type="CTA_MISMATCH",
                severity="error",
                field="cta_label",
                exact_text=raw_cta_label,
                replacement=default_cta_for_art["cta_label"],
                badge_label=cta_lbl_reason,
                reason=cta_lbl_reason,
                category_override="EEAT",
                action_label="Đồng bộ CTA bộ môn",
                recommended_cta=default_cta_for_art,
            )

    # 2h. E-E-A-T Sport Technical Depth check (< 2 distinct sport technical terms -> warning)
    # Skip for CLUB_STORY, GENERAL_EDITORIAL, or freeform_mode (open/narrative stories should not force drill/tactical jargon).
    if (
        word_count >= 80
        and norm_sport_ctx in _SPORT_TECH_PATTERNS
        and _s3_intent not in ("CLUB_STORY", "GENERAL_EDITORIAL")
        and not (isinstance(context_packet, dict) and context_packet.get("freeform_mode"))
    ):
        low_no_all = "\n".join(field_low_no.values())
        tech_hits = {m.group(0) for m in _SPORT_TECH_PATTERNS[norm_sport_ctx].finditer(low_no_all)}
        if len(tech_hits) < 2:
            eeat_warning_count += 1
            depth_reason = (
                f"Chiều sâu chuyên môn E-E-A-T còn mỏng ({len(tech_hits)}/2 thuật ngữ kỹ thuật {norm_sport_ctx}) — "
                "nên bổ sung phân tích kỹ thuật hoặc chiến thuật đặc trưng của bộ môn."
            )
            target_depth_field = "section_0_body" if raw_sections else "title"
            _emit_issue(
                prefix="eeat",
                issue_type="EEAT",
                severity="warning",
                field=target_depth_field,
                exact_text="",
                replacement="",
                badge_label=depth_reason,
                reason=depth_reason,
                category_override="EEAT",
                action_label="Bổ sung chuyên môn",
            )

    # 2i. Stage 3/3 Strict Match Timeline, Winner Direction, Completed-Match Tense & Mandatory-Point Lock
    timeline_tense_findings = audit_match_timeline_and_tense(
        field_entries=field_entries,
        locked_facts=raw_locked,
        prompt=raw_prompt_ctx or None,
        match_facts=match_facts,
        context_packet=context_packet,
        topic_intent=topic_intent,
        allow_score_claims=allow_score_claims,
        mandatory_points=mandatory_points,
        resolved_ctx=(_s3_match, _s3_intent, _s3_allow, _s3_mandatory),
        field_low_no=field_low_no,
    )
    for tf_iss in timeline_tense_findings:
        tf_cat = str(tf_iss.get("category") or "FACT_CHECK")
        tf_sev = str(tf_iss.get("severity") or "error")
        if tf_cat == "FACT_CHECK" and tf_sev == "error":
            fact_error_count += 1
        elif tf_cat == "FACT_CHECK" and tf_sev == "warning":
            eeat_warning_count += 1
        elif tf_cat == "GOOGLE_NEWS_STYLE" and tf_sev == "warning":
            style_warning_count += 1
        elif tf_cat == "EEAT" and tf_sev == "warning":
            eeat_warning_count += 1
        _emit_issue(
            prefix=str(tf_iss.get("prefix") or "fact"),
            issue_type=str(tf_iss.get("issue_type") or tf_cat),
            severity=tf_sev,
            field=str(tf_iss.get("field") or "title"),
            exact_text=str(tf_iss.get("exact_text") or ""),
            replacement=str(tf_iss.get("replacement") or ""),
            badge_label=str(tf_iss.get("badge_label") or tf_iss.get("reason") or ""),
            reason=str(tf_iss.get("reason") or ""),
            category_override=tf_cat,
            action_label=str(tf_iss.get("action_label") or "Sửa nhanh"),
            sub_type=tf_iss.get("sub_type"),
        )

    # 2j. Stage 4 Length, Short-Section & Duplicate-Sentence Checks (CPU < 3ms)
    seo_error_count = 0
    short_sections: List[Dict[str, int]] = []
    shortest_sec_idx = 0
    shortest_sec_words = 10**9
    for sec_idx, sec in enumerate(raw_sections):
        s_body = sec["body"]
        s_words = len(s_body.split()) if s_body else 0
        s_paras = [p.strip() for p in re.split(r"\n{2,}", s_body) if p.strip()] if s_body else []
        s_sents = [st.strip() for st in re.split(r"(?<=[.!?])\s+", s_body) if st.strip()] if s_body else []
        if s_words < shortest_sec_words:
            shortest_sec_words = s_words
            shortest_sec_idx = sec_idx
        if s_words < 90 or len(s_sents) <= 1:
            short_sections.append({
                "section_index": sec_idx,
                "word_count": s_words,
                "paragraph_count": len(s_paras),
                "sentence_count": len(s_sents),
            })
            if norm_length != "short" and word_count > 0:
                seo_warning_count += 1
                sec_short_reason = (
                    f"Mục H2 #{sec_idx + 1} quá ngắn ({s_words} từ, {len(s_sents)} câu — "
                    "chuẩn báo chí >= 90 từ và >= 2 đoạn văn)."
                )
                _emit_issue(
                    prefix="seo",
                    issue_type="GOOGLE_SEO",
                    severity="warning",
                    field=f"section_{sec_idx}_body",
                    exact_text="",
                    replacement="",
                    badge_label=sec_short_reason,
                    reason=sec_short_reason,
                    category_override="GOOGLE_SEO",
                    action_label="✨ Viết lại mục",
                    sub_type="SHORT_SECTION",
                )

    shortest_target_field = f"section_{shortest_sec_idx}_body" if raw_sections else "title"
    if word_count > 0 and norm_length != "short":
        if body_word_count < 300:
            seo_error_count += 1
            thin_reason = (
                f"Thân bài quá mỏng ({body_word_count} từ < 300 từ — Thin Content). "
                f"Google News yêu cầu thân bài >= {preset_min_words} từ cho chế độ '{norm_length}'."
            )
            _emit_issue(
                prefix="seo",
                issue_type="GOOGLE_SEO",
                severity="error",
                field=shortest_target_field,
                exact_text="",
                replacement="",
                badge_label=thin_reason,
                reason=thin_reason,
                category_override="GOOGLE_SEO",
                action_label="✍️ AI viết dài thêm",
                sub_type="THIN_CONTENT_BODY",
            )
        elif body_word_count < preset_min_words:
            seo_warning_count += 1
            below_reason = (
                f"Độ dài thân bài chưa đạt ngưỡng ({body_word_count}/{preset_min_words} từ cho chế độ '{norm_length}'). "
                "Nên mở rộng thêm các mục ngắn."
            )
            _emit_issue(
                prefix="seo",
                issue_type="GOOGLE_SEO",
                severity="warning",
                field=shortest_target_field,
                exact_text="",
                replacement="",
                badge_label=below_reason,
                reason=below_reason,
                category_override="GOOGLE_SEO",
                action_label="✍️ AI viết dài thêm",
                sub_type="BELOW_MIN_WORDS",
            )

    # Duplicate sentence detector (>= 85% similarity): Sapo <-> Section body OR across/within sections
    duplicate_sentence_count = 0
    sapo_sent_records: List[Tuple[str, str, str, Set[str]]] = []
    for b_idx, b_txt in enumerate(raw_bullets):
        for s_raw in _SENT_SPLIT_RE.split(b_txt):
            s_clean = s_raw.strip()
            if len(s_clean) < 28 or len(s_clean.split()) < 6:
                continue
            s_norm = _MULTI_SPACE_RE.sub(" ", _NON_WORD_SPACE_RE.sub(" ", _strip_accents_lower(s_clean))).strip()
            if s_norm:
                sapo_sent_records.append((f"summary_{b_idx}", s_clean, s_norm, set(s_norm.split())))

    body_sent_records: List[Tuple[int, str, str, str, Set[str]]] = []
    for s_idx, sec in enumerate(raw_sections):
        if not sec["body"]:
            continue
        f_id = f"section_{s_idx}_body"
        for para in _PARA_SPLIT_RE.split(sec["body"]):
            for s_raw in _SENT_SPLIT_RE.split(para):
                s_clean = s_raw.strip()
                if len(s_clean) < 28 or len(s_clean.split()) < 6:
                    continue
                s_norm = _MULTI_SPACE_RE.sub(" ", _NON_WORD_SPACE_RE.sub(" ", _strip_accents_lower(s_clean))).strip()
                if s_norm:
                    body_sent_records.append((s_idx, f_id, s_clean, s_norm, set(s_norm.split())))

    def _is_sent_dup(n1: str, t1: Set[str], n2: str, t2: Set[str]) -> bool:
        if n1 == n2:
            return True
        l1, l2 = len(n1), len(n2)
        if (l1 if l1 < l2 else l2) * 100 < 72 * (l2 if l1 < l2 else l1):
            return False
        if not t1 or not t2:
            return False
        # Avoid allocating union set: |A & B| / |A | B| >= 0.52  <=>  152 * |A & B| >= 52 * (|A| + |B|)
        inter_n = len(t1 & t2)
        if 152 * inter_n < 52 * (len(t1) + len(t2)):
            return False
        return difflib.SequenceMatcher(None, n1, n2).ratio() >= 0.85

    flagged_dup_body_keys: Set[Tuple[str, str]] = set()
    # (a) Sapo <-> Section body duplicates
    for s_idx, f_id, b_sent, b_norm, b_toks in body_sent_records:
        for sapo_fid, _, sp_norm, sp_toks in sapo_sent_records:
            if _is_sent_dup(b_norm, b_toks, sp_norm, sp_toks):
                dk = (f_id, b_sent)
                if dk not in flagged_dup_body_keys:
                    flagged_dup_body_keys.add(dk)
                    duplicate_sentence_count += 1
                    style_warning_count += 1
                    dup_reason = (
                        f"Phát hiện câu trong Mục H2 #{s_idx + 1} trùng lặp (>= 85%) với đoạn Sapo ({sapo_fid}) — "
                        "cần xóa hoặc viết lại bằng góc phân tích mới."
                    )
                    _emit_issue(
                        prefix="style",
                        issue_type="GOOGLE_NEWS_STYLE",
                        severity="warning",
                        field=f_id,
                        exact_text=b_sent,
                        replacement="",
                        badge_label=dup_reason,
                        reason=dup_reason,
                        category_override="GOOGLE_NEWS_STYLE",
                        action_label="Xóa câu trùng",
                        sub_type="DUPLICATE_SENTENCE",
                    )
                break

    # (b) Cross-section / intra-section duplicate sentences
    for i_rec in range(len(body_sent_records)):
        s_i, f_i, sent_i, norm_i, toks_i = body_sent_records[i_rec]
        for j_rec in range(i_rec + 1, len(body_sent_records)):
            s_j, f_j, sent_j, norm_j, toks_j = body_sent_records[j_rec]
            dk_j = (f_j, sent_j)
            if dk_j in flagged_dup_body_keys:
                continue
            if _is_sent_dup(norm_i, toks_i, norm_j, toks_j):
                flagged_dup_body_keys.add(dk_j)
                duplicate_sentence_count += 1
                style_warning_count += 1
                dup_reason = (
                    f"Phát hiện câu trùng lặp (>= 85%) giữa Mục H2 #{s_i + 1} và Mục H2 #{s_j + 1} — "
                    "cần xóa hoặc diễn đạt lại để tránh lặp nội dung."
                )
                _emit_issue(
                    prefix="style",
                    issue_type="GOOGLE_NEWS_STYLE",
                    severity="warning",
                    field=f_j,
                    exact_text=sent_j,
                    replacement="",
                    badge_label=dup_reason,
                    reason=dup_reason,
                    category_override="GOOGLE_NEWS_STYLE",
                    action_label="Xóa câu trùng",
                    sub_type="DUPLICATE_SENTENCE",
                )

    # =========================================================================
    # 3. READABILITY (severity="warning"): Paragraph > 120 words vs Sentence > 35 words
    # =========================================================================
    long_para_count = 0
    long_sent_count = 0

    for sec_idx, sec in enumerate(raw_sections):
        body = sec["body"]
        if not body:
            continue
        field_id = f"section_{sec_idx}_body"
        paragraphs = [p.strip() for p in re.split(r"\n{2,}", body) if p.strip()]
        for para in paragraphs:
            p_words = len(para.split())
            if p_words > 120:
                split_rep = _split_long_paragraph(para)
                long_para_count += 1
                para_msg = f"Đoạn văn dài ({p_words} từ > 120 từ). Google News khuyên < 120 từ để tăng điểm Readability."
                _emit_issue(
                    prefix="read",
                    issue_type="READABILITY",
                    severity="warning",
                    field=field_id,
                    exact_text=para,
                    replacement=split_rep,
                    badge_label=para_msg,
                    reason=para_msg,
                    category_override="READABILITY",
                    action_label="Tự ngắt đoạn",
                    sub_type="LONG_PARAGRAPH",
                )
            else:
                sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", para) if s.strip()]
                for sent in sents:
                    sw = len(sent.split())
                    if sw > 35:
                        split_sent = _split_long_sentence(sent, max_words=35)
                        # Also apply KB typo fixes inside the 2-sentence split suggestion so 1-click split never keeps e.g. 'Livepool'
                        if _COMBINED_TYPO_RE.search(split_sent):
                            def _fix_typo_in_split(m_t: re.Match[str]) -> str:
                                nk = re.sub(r"\s+", " ", m_t.group(0).lower()).strip()
                                rv = _TYPO_LOOKUP_NORM.get(nk)
                                return _apply_case_like(m_t.group(0), rv) if rv else m_t.group(0)
                            split_sent = _COMBINED_TYPO_RE.sub(_fix_typo_in_split, split_sent)
                        long_sent_count += 1
                        sent_msg = f"Câu văn dài ({sw} từ > 35 từ). Google News khuyên tách thành 2 câu ngắn dễ đọc."
                        _emit_issue(
                            prefix="read",
                            issue_type="READABILITY",
                            severity="warning",
                            field=field_id,
                            exact_text=sent,
                            replacement=split_sent,
                            badge_label=sent_msg,
                            reason=sent_msg,
                            category_override="READABILITY",
                            action_label="Tự ngắt câu",
                            sub_type="LONG_SENTENCE",
                        )

    readability_fixable = long_para_count + long_sent_count

    # =========================================================================
    # 4. SEO_KEYWORDS, CLICHE N-GRAM REPETITION, SAPO META & COPYRIGHT
    # =========================================================================
    auto_keywords = _extract_auto_keywords(
        title=raw_title,
        sport_type=sport_type,
        locked_facts=raw_locked,
        full_text=full_text,
        target_keywords=target_keywords,
        focus_keyword=clean_focus_kw or None,
    )
    # Determine accurate measured_focus_keyword (NEVER fall back to bare dropdown sport_type
    # when explicit focus_keyword, prompt, or specific title matchup/entity is present!)
    plan_eff_kw = str(seo_plan.get("effective_focus_keyword") or "").strip()
    has_specific_title_topic = bool(
        re.search(r"\b(?:vs\.?|v\.s\.?|đấu\s+với|đối\s+đầu)\b", raw_title, re.IGNORECASE)
        or any(
            ent_name.lower() not in {"bóng đá", "cầu lông", "pickleball", "tennis", "bóng rổ", "thể thao chung"}
            for ent_name in (seo_plan.get("matched_entities") or [])
        )
        or seo_plan.get("editorial_mode") == "INTERNAL_MATCHDAY_TODAY"
    )
    if clean_focus_kw and _strip_accents_lower(clean_focus_kw) not in {
        "bong da", "cau long", "pickleball", "tennis", "bong ro", "the thao chung",
    }:
        measured_focus_kw = plan_eff_kw or clean_focus_kw
        use_single_focus_density = True
    elif raw_prompt_ctx and plan_eff_kw:
        measured_focus_kw = plan_eff_kw
        use_single_focus_density = True
    elif has_specific_title_topic and plan_eff_kw and len(plan_eff_kw.split()) <= 10:
        measured_focus_kw = plan_eff_kw
        use_single_focus_density = True
    else:
        measured_focus_kw = auto_keywords[0] if auto_keywords else (plan_eff_kw or norm_sport_ctx)
        use_single_focus_density = False

    keywords = list(auto_keywords)
    if measured_focus_kw and not any(_strip_accents_lower(k) == _strip_accents_lower(measured_focus_kw) for k in keywords):
        keywords.insert(0, measured_focus_kw)
    keywords = keywords[:3]

    density_target_kws = [measured_focus_kw] if use_single_focus_density else keywords
    density_pct = _compute_keyword_density(full_text, density_target_kws, word_count)
    if density_pct == 0.0 and use_single_focus_density and measured_focus_kw:
        kw_core = _extract_story_core_keyword(measured_focus_kw)
        if kw_core:
            density_pct = _compute_keyword_density(full_text, [kw_core], word_count)
        if density_pct == 0.0:
            kw_toks = re.findall(r"[a-z0-9]+", _strip_accents_lower(measured_focus_kw))
            core_toks = [t for t in kw_toks if t not in _OPEN_KW_FILLER_TOKENS]
            if 2 <= len(core_toks) <= 9 and len(core_toks) < len(kw_toks):
                density_pct = _compute_keyword_density(full_text, [" ".join(core_toks)], word_count)
            if density_pct == 0.0 and len(core_toks) >= 4:
                core_head = " ".join(core_toks[:4])
                if core_head not in {"bong da", "cau long", "pickleball", "tennis", "bong ro", "the thao chung"}:
                    density_pct = _compute_keyword_density(full_text, [core_head], word_count)
    is_density_optimal = 0.8 <= density_pct <= 2.5
    is_keyword_stuffed = word_count >= 60 and density_pct > 2.8

    # 4.0 Cliché stem repetition (>= 3x, e.g. 5x "bữa tiệc") & sliding 3/4-gram repetition
    flagged_cliche_stems: Set[str] = set()
    readability_fields: Set[str] = {
        str(i.get("field") or "") for i in issues if i.get("category") == "READABILITY"
    }
    for stem, syn_list in _CLICHE_STEM_SYNONYMS.items():
        if stem not in low_full_nfc:
            continue
        pat_stem = _CLICHE_STEM_PATTERNS[stem]
        total_stem_hits = len(pat_stem.findall(low_full_nfc))
        if total_stem_hits >= 3:
            flagged_cliche_stems.add(stem)
            # Collect fields containing this cliché, preferring non-readability body/summary fields first
            # so 1-pass fixes drop repetitions to <= 2 without disturbing long-sentence exact_text spans.
            hit_fields: List[Tuple[int, int, str, str]] = []
            for fid, ftxt in field_entries:
                hits_f = list(pat_stem.finditer(ftxt))
                if not hits_f:
                    continue
                priority = (
                    2 if fid == "title" else (1 if fid in readability_fields else 0)
                )
                hit_fields.append((priority, -len(hits_f), fid, hits_f[0].group(0)))
            hit_fields.sort()
            excess_to_fix = min(3, max(1, total_stem_hits - 2))
            emitted_for_stem = 0
            for idx_hf, (_, _, target_f, exact_stem) in enumerate(hit_fields):
                if emitted_for_stem >= excess_to_fix:
                    break
                syn_choice = syn_list[idx_hf % len(syn_list)]
                rep_syn = _apply_case_like(exact_stem, syn_choice)
                if emitted_for_stem == 0:
                    style_warning_count += 1
                cliche_msg = (
                    f"Lặp cụm từ sáo rỗng '{exact_stem}' ({total_stem_hits} lần) — "
                    f"Google News khuyên thay bằng từ đồng nghĩa tự nhiên như '{rep_syn}'."
                )
                _emit_issue(
                    prefix="style",
                    issue_type="GOOGLE_NEWS_STYLE",
                    severity="warning",
                    field=target_f,
                    exact_text=exact_stem,
                    replacement=rep_syn,
                    badge_label=cliche_msg,
                    reason=cliche_msg,
                    category_override="GOOGLE_NEWS_STYLE",
                    action_label="Đổi từ đồng nghĩa",
                )
                emitted_for_stem += 1

    # Sliding 3-gram & 4-gram repetition check (clause-scoped tuple Counter; skips proper entities & avoids cross-sentence artifacts)
    if word_count >= 60:
        tri_counts: Counter[Tuple[str, str, str]] = Counter()
        field_toks_cache: List[Tuple[str, List[str], List[str]]] = []
        for fid, ftxt in field_entries:
            for clause in re.split(r"[.!?\n]+", ftxt):
                toks_orig = _WORD_NUM_RE.findall(clause)
                if len(toks_orig) < 3:
                    continue
                toks_low = [t.lower() for t in toks_orig]
                field_toks_cache.append((fid, toks_orig, toks_low))
                tri_counts.update(zip(toks_low, toks_low[1:], toks_low[2:]))

        hot_tris = {g for g, c in tri_counts.items() if c >= 3}
        raw_rep_grams: List[Tuple[str, int]] = []
        ngram_first_field: Dict[str, Tuple[str, str]] = {}
        if hot_tris:
            quad_counts: Counter[Tuple[str, str, str, str]] = Counter()
            first_tri_loc: Dict[Tuple[str, str, str], Tuple[str, str]] = {}
            first_quad_loc: Dict[Tuple[str, str, str, str], Tuple[str, str]] = {}
            for fid, toks_orig, toks_low in field_toks_cache:
                n_toks = len(toks_low)
                for idx_t in range(n_toks - 2):
                    tri = (toks_low[idx_t], toks_low[idx_t + 1], toks_low[idx_t + 2])
                    if tri not in hot_tris:
                        continue
                    if tri not in first_tri_loc:
                        first_tri_loc[tri] = (fid, " ".join(toks_orig[idx_t:idx_t + 3]))
                    if idx_t + 3 < n_toks:
                        quad = (tri[0], tri[1], tri[2], toks_low[idx_t + 3])
                        quad_counts[quad] += 1
                        if quad not in first_quad_loc:
                            first_quad_loc[quad] = (fid, " ".join(toks_orig[idx_t:idx_t + 4]))
            for q_tup, q_cnt in quad_counts.items():
                if q_cnt >= 3:
                    g_str = " ".join(q_tup)
                    raw_rep_grams.append((g_str, q_cnt))
                    ngram_first_field[g_str] = first_quad_loc[q_tup]
            for t_tup in hot_tris:
                g_str = " ".join(t_tup)
                raw_rep_grams.append((g_str, tri_counts[t_tup]))
                ngram_first_field[g_str] = first_tri_loc[t_tup]
        rep_grams: List[Tuple[str, int]] = []
        if raw_rep_grams:
            focus_no_acc = _strip_accents_lower(measured_focus_kw)
            locked_no_acc = _strip_accents_lower(raw_locked)
            pkt_entity_phrases_no: List[str] = []
            if isinstance(context_packet, dict):
                qu_e = context_packet.get("query_understanding") if isinstance(context_packet.get("query_understanding"), dict) else {}
                sl_e = qu_e.get("slots") if isinstance(qu_e.get("slots"), dict) else {}
                for ent_cand in (
                    list(context_packet.get("matched_entities") or [])
                    + [sl_e.get("team"), sl_e.get("opponent"), sl_e.get("competition"), context_packet.get("effective_focus_keyword")]
                ):
                    ec_no = _strip_accents_lower(str(ent_cand or ""))
                    if ec_no and len(ec_no.split()) >= 2:
                        pkt_entity_phrases_no.append(ec_no)
            flagged_typo_lows: Set[str] = {
                str(i.get("exact_text") or "").lower()
                for i in issues
                if i.get("category") == "SPELLING" and i.get("exact_text")
            }
            for gram_low, c in raw_rep_grams:
                parts = gram_low.split()
                if sum(1 for w in parts if w not in _VN_STOPWORDS_KW and len(w) >= 2) < 2:
                    continue
                if flagged_cliche_stems and any(st in gram_low for st in flagged_cliche_stems):
                    continue
                if flagged_typo_lows and any(ft in gram_low for ft in flagged_typo_lows):
                    continue
                gram_no = _strip_accents_lower(gram_low)
                if not is_keyword_stuffed and focus_no_acc and (gram_no in focus_no_acc or focus_no_acc in gram_no):
                    continue
                if not is_keyword_stuffed and any(gram_no in ep or ep in gram_no for ep in pkt_entity_phrases_no):
                    continue
                if locked_no_acc and gram_no in locked_no_acc:
                    continue
                rep_grams.append((gram_low, c))
            rep_grams.sort(key=lambda kv: (-kv[1], -len(kv[0])))

        # Keep at most 2 non-overlapping top repeated 3/4-grams
        field_text_map = dict(field_entries) if rep_grams else {}
        emitted_grams: List[str] = []
        for gram_low, g_cnt in rep_grams:
            g_tok_set = set(gram_low.split())
            if any(
                gram_low in eg or eg in gram_low or len(g_tok_set & set(eg.split())) >= 2
                for eg in emitted_grams
            ):
                continue
            emitted_grams.append(gram_low)
            fid, exact_g = ngram_first_field[gram_low]
            # Verify exact_g literally appears in field text
            field_txt_ref = field_text_map.get(fid, "")
            if exact_g not in field_txt_ref:
                m_g = re.search(re.escape(gram_low).replace(r"\ ", r"\s+"), field_txt_ref, re.IGNORECASE)
                if m_g:
                    exact_g = m_g.group(0)
                else:
                    continue
            style_warning_count += 1
            ng_msg = (
                f"Lặp cụm từ '{exact_g}' ({g_cnt} lần) — Google News ưu tiên diễn đạt đa dạng, tránh lặp câu chữ máy móc."
            )
            _emit_issue(
                prefix="style",
                issue_type="GOOGLE_NEWS_STYLE",
                severity="warning",
                field=fid,
                exact_text=exact_g,
                replacement="",
                badge_label=ng_msg,
                reason=ng_msg,
                category_override="GOOGLE_NEWS_STYLE",
                action_label="Rút gọn cụm lặp",
                sub_type="REPEATED_PHRASE",
            )
            if len(emitted_grams) >= 2:
                break

    non_empty_bullets = [b for b in raw_bullets if b]
    valid_sections = [s for s in raw_sections if s["heading"] or s["body"]]

    # Build Google SERP Preview early so Sapo/Meta length (120-160 chars) can be audited cleanly
    serp_title = _trim_at_word_boundary(raw_title, 65, "...") if raw_title else "Tiêu đề bài báo thể thao SPORTY"
    serp_url = f"https://sporty.vn/news/{_slugify_serp(raw_title)}"
    desc_source = ""
    if non_empty_bullets:
        desc_source = non_empty_bullets[0]
        if len(desc_source) < 120 and len(non_empty_bullets) > 1:
            desc_source = f"{desc_source.rstrip('.')} — {non_empty_bullets[1]}"
        if len(desc_source) < 120 and len(non_empty_bullets) > 2:
            desc_source = f"{desc_source.rstrip('.')} — {non_empty_bullets[2]}"
    elif valid_sections and valid_sections[0]["body"]:
        desc_source = valid_sections[0]["body"]
    elif raw_tip:
        desc_source = raw_tip
    else:
        desc_source = "Tạp chí Thể thao SPORTY — Cẩm nang kỹ thuật, giải đấu và nhịp đập cộng đồng thể thao."
    serp_desc = _trim_at_word_boundary(desc_source, 158, "...")
    sapo_len = len(serp_desc)

    if is_keyword_stuffed:
        seo_warning_count += 1
        stuff_kw = density_target_kws[0] if density_target_kws else "từ khóa"
        # Build 1-click replacement trimming excess keyword repetitions in the densest section
        stuff_field = "section_0_body" if valid_sections else "title"
        stuff_exact = stuff_kw
        stuff_rep = "chủ đề này" if "vs" not in stuff_kw.lower() else "cuộc đối đầu này"
        pat_kw = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(stuff_kw)}(?![\wÀ-ỹ])", re.IGNORECASE)
        best_sec_idx = None
        best_sec_hits = 0
        for s_i, sec_obj in enumerate(raw_sections):
            cnt_s = len(pat_kw.findall(sec_obj["body"]))
            if cnt_s > best_sec_hits:
                best_sec_hits = cnt_s
                best_sec_idx = s_i
        if best_sec_idx is not None and best_sec_hits >= 2:
            sec_body_orig = raw_sections[best_sec_idx]["body"]
            seen_occ = {"n": 0}
            def _trim_excess_kw(m: re.Match[str]) -> str:
                seen_occ["n"] += 1
                if seen_occ["n"] <= 1:
                    return m.group(0)
                return _apply_case_like(m.group(0), stuff_rep)
            trimmed_body = pat_kw.sub(_trim_excess_kw, sec_body_orig)
            if trimmed_body != sec_body_orig:
                stuff_field = f"section_{best_sec_idx}_body"
                stuff_exact = sec_body_orig
                stuff_rep = trimmed_body

        stuff_reason = (
            f"Mật độ từ khóa '{stuff_kw}' đạt {density_pct:.1f}% (> 2.8%) — "
            "cảnh báo nhồi nhét từ khóa (keyword stuffing; chuẩn Google SEO 1.0%–2.5%)."
        )
        _emit_issue(
            prefix="seo",
            issue_type="GOOGLE_SEO",
            severity="warning",
            field=stuff_field,
            exact_text=stuff_exact,
            replacement=stuff_rep,
            badge_label=stuff_reason,
            reason=stuff_reason,
            category_override="GOOGLE_SEO",
            action_label="Giảm lặp từ khóa",
        )

    has_unified_sapo = len(non_empty_bullets) >= 1 and len(desc_source) >= 100
    if word_count >= 50 and (len(non_empty_bullets) == 0 or (len(non_empty_bullets) < 3 and not has_unified_sapo)):
        seo_warning_count += 1
        sapo_reason = (
            "Bài báo chưa có đoạn tóm tắt (Sapo / Meta Description chuẩn Google News khuyên 120–160 ký tự)."
            if len(non_empty_bullets) == 0
            else f"Sapo / Tóm tắt hơi ngắn ({len(desc_source)} ký tự; chuẩn Google News khuyên 120–160 ký tự hoặc 3 ý gọn)."
        )
        _emit_issue(
            prefix="seo",
            issue_type="GOOGLE_SEO",
            severity="warning",
            field="summary_0",
            exact_text=non_empty_bullets[0] if non_empty_bullets else "",
            replacement=non_empty_bullets[0] if non_empty_bullets else f"Tổng hợp thông tin trọng tâm về {raw_title or 'thể thao SPORTY'}.",
            badge_label=sapo_reason,
            reason=sapo_reason,
            category_override="GOOGLE_SEO",
            action_label="Bổ sung tóm tắt",
        )
    elif word_count >= 50 and sapo_len < 120 and non_empty_bullets:
        seo_warning_count += 1
        meta_reason = f"Mô tả Sapo / Meta Description hơi ngắn ({sapo_len} ký tự; chuẩn Google SERP khuyên 120–160 ký tự)."
        _emit_issue(
            prefix="seo",
            issue_type="GOOGLE_SEO",
            severity="info",
            field="summary_0",
            exact_text=non_empty_bullets[0],
            replacement=f"{non_empty_bullets[0].rstrip('.')} — cập nhật chi tiết lịch sân và hoạt động cộng đồng trên hệ thống SPORTY.",
            badge_label=meta_reason,
            reason=meta_reason,
            category_override="GOOGLE_SEO",
            action_label="Mở rộng Sapo",
        )

    # 4a. Internal CTA URL check
    copyright_error_count = 0
    if raw_cta:
        try:
            sanitize_internal_cta_url(raw_cta, strict=True)
        except ValueError:
            copyright_error_count += 1
            _emit_issue(
                prefix="copy",
                issue_type="COPYRIGHT",
                severity="error",
                field="cta_url",
                exact_text=raw_cta,
                replacement="/fields",
                badge_label="Liên kết ngoài bị cấm: CTA chỉ chấp nhận đường dẫn nội bộ SPORTY bắt đầu bằng '/'",
                category_override="EEAT",
                action_label="Đổi về /fields",
            )

    # 4b. External URLs / external press / spam across all text fields (full-text pre-checks)
    has_any_http = "http" in full_text or "HTTP" in full_text
    has_any_press = bool(_EXTERNAL_PRESS_RE.search(full_low_no_all)) if full_low_no_all else False
    has_any_spam_no = bool(_BLOCKED_SPAM_NO_ACC_RE.search(full_low_no_all)) if full_low_no_all else False
    has_any_spam_acc = ("độ" in low_full_nfc) and bool(_BLOCKED_SPAM_ACCENT_RE.search(low_full_nfc))
    if has_any_http or has_any_press or has_any_spam_no or has_any_spam_acc:
        for field_id, text in field_entries:
            if has_any_http and ("http" in text or "HTTP" in text):
                for url_m in _EXTERNAL_URL_RE.finditer(text):
                    u_str = url_m.group(0)
                    copyright_error_count += 1
                    _emit_issue(
                        prefix="copy",
                        issue_type="COPYRIGHT",
                        severity="error",
                        field=field_id,
                        exact_text=u_str,
                        replacement="",
                        badge_label=f"Cấm liên kết ngoài trong nội dung: '{u_str}'",
                        category_override="EEAT",
                        action_label="Xóa liên kết ngoài",
                    )

            low_no = field_low_no.get(field_id) or _strip_accents_lower(text)
            if has_any_press:
                press_m = _EXTERNAL_PRESS_RE.search(low_no)
                if press_m:
                    exact_p = press_m.group(0)
                    orig_m = re.search(re.escape(exact_p), text, flags=re.IGNORECASE)
                    exact_display = orig_m.group(0) if orig_m else exact_p
                    copyright_error_count += 1
                    _emit_issue(
                        prefix="copy",
                        issue_type="COPYRIGHT",
                        severity="error",
                        field=field_id,
                        exact_text=exact_display,
                        replacement="",
                        badge_label=f"Vi phạm bản quyền nội bộ: phát hiện trích dẫn báo ngoài '{exact_display}'",
                        category_override="EEAT",
                        action_label="Xóa nguồn ngoài",
                    )

            if has_any_spam_no:
                for m_sp in _BLOCKED_SPAM_NO_ACC_RE.finditer(low_no):
                    exact_sp = text[m_sp.start():m_sp.end()] if m_sp.end() <= len(text) else m_sp.group(0)
                    copyright_error_count += 1
                    _emit_issue(
                        prefix="copy",
                        issue_type="COPYRIGHT",
                        severity="error",
                        field=field_id,
                        exact_text=exact_sp,
                        replacement="",
                        badge_label=f"Từ khóa vi phạm chính sách Google News / SPORTY: '{exact_sp}'",
                        category_override="EEAT",
                        action_label="Xóa từ cấm",
                    )
            if has_any_spam_acc and "độ" in text.lower():
                for m_sp in _BLOCKED_SPAM_ACCENT_RE.finditer(text.lower()):
                    exact_sp = text[m_sp.start():m_sp.end()] if m_sp.end() <= len(text) else m_sp.group(0)
                    copyright_error_count += 1
                    _emit_issue(
                        prefix="copy",
                        issue_type="COPYRIGHT",
                        severity="error",
                        field=field_id,
                        exact_text=exact_sp,
                        replacement="",
                        badge_label=f"Từ khóa vi phạm chính sách Google News / SPORTY: '{exact_sp}'",
                        category_override="EEAT",
                        action_label="Xóa từ cấm",
                    )

    # 4c. CPU TF-IDF semantic deduplication (< 2ms cached) against up to 50 recent articles
    sim_score = 0.0
    title_sim = 0.0
    matched_slug: Optional[str] = None
    is_duplicate = False
    dup_err_delta = 0
    if recent_articles and (raw_title or valid_sections):
        sim_res = _fast_cpu_semantic_similarity(
            {
                "sport_type": sport_type,
                "category": category,
                "title": raw_title,
                "summary_bullets": non_empty_bullets,
                "sections": valid_sections,
            },
            recent_articles[:50],
        )
        sim_score = float(sim_res.get("similarity_score") or 0.0)
        title_sim = float(sim_res.get("title_similarity") or 0.0)
        matched_slug = sim_res.get("matched_slug")
        is_duplicate = bool(sim_res.get("is_duplicate"))
        if is_duplicate:
            copyright_error_count += 1
            pct_dup = int(round(max(sim_score, title_sim) * 100))
            _dup_before = len(issues)
            _emit_issue(
                prefix="copy",
                issue_type="COPYRIGHT",
                severity="error",
                field="title",
                exact_text=raw_title or "Nội dung bài viết",
                replacement="",
                badge_label=(
                    f"Cảnh báo trùng lặp ngữ nghĩa ({pct_dup}%) với bài '{matched_slug or 'đã đăng'}' "
                    f"(ngưỡng < {int(SEMANTIC_DEDUP_THRESHOLD * 100)}%)"
                ),
                category_override="EEAT",
                action_label="Đổi góc viết",
                sub_type="SEMANTIC_DUPLICATE",
            )
            if len(issues) > _dup_before:
                dup_err_delta = 1

    # =========================================================================
    # 5. UNIFIED 4x25 COMPONENT SCORING (0..100), STRICT ZERO-FAKE-95 CEILING, CHECKLIST & SERP
    # =========================================================================
    nb = len(non_empty_bullets)
    ns = len(valid_sections)

    # Component 1: spelling_and_facts (0..25)
    comp_spelling_and_facts = max(0, min(25, 25 - spelling_count * 8 - fact_error_count * 12))

    # Component 2: news_journalism_5w1h (0..25) — scales honestly with real body depth
    if not raw_title:
        c2_title = 0
    elif 45 <= title_len <= 68 and not title_has_clickbait:
        c2_title = 10
    elif 30 <= title_len <= 80 and not title_has_clickbait:
        c2_title = 8
    else:
        c2_title = 5
    has_full_sapo = (nb >= 3 and sapo_len >= 100) or (nb >= 1 and len(desc_source) >= 100)
    c2_sapo = 8 if has_full_sapo else (6 if nb >= 3 else (5 if nb == 2 else (4 if (nb == 1 and len(desc_source) >= 50) else (3 if nb == 1 else 0))))
    c2_style = max(0, 7 - style_warning_count * 5 - chatbot_error_count * 7)
    comp_news_journalism_5w1h = max(0, min(25, c2_title + c2_sapo + c2_style - (8 if chatbot_error_count > 0 else 0)))
    if norm_length != "short":
        if body_word_count < 180:
            comp_news_journalism_5w1h = min(comp_news_journalism_5w1h, 12)
        elif body_word_count < 300:
            comp_news_journalism_5w1h = min(comp_news_journalism_5w1h, 16)
        elif body_word_count < preset_min_words:
            comp_news_journalism_5w1h = min(comp_news_journalism_5w1h, 22)

    # Component 3: google_seo_readability (0..25) — scales honestly with real body length & section depth
    if norm_length == "short":
        c3_h2 = 7 if ns >= 3 else (5 if ns == 2 else (3 if ns == 1 else 0))
        if 150 <= body_word_count <= 600:
            c3_words = 6
        elif 90 <= body_word_count < 150 or body_word_count > 600:
            c3_words = 4
        elif 50 <= body_word_count < 90:
            c3_words = 2
        else:
            c3_words = 0
        c3_read = max(0, 7 - long_para_count * 6 - long_sent_count * 5)
    else:
        c3_h2 = 7 if (ns >= 4 or (ns >= 3 and body_word_count >= preset_min_words)) else (5 if ns == 3 else (3 if ns == 2 else (1 if ns == 1 else 0)))
        if preset_min_words <= body_word_count <= 1400:
            c3_words = 6
        elif 350 <= body_word_count < preset_min_words or body_word_count > 1400:
            c3_words = 4
        elif 300 <= body_word_count < 350:
            c3_words = 2
        elif 180 <= body_word_count < 300:
            c3_words = 1
        else:
            c3_words = 0
        c3_read = max(0, 7 - long_para_count * 6 - long_sent_count * 5 - len(short_sections) * 2)
    if is_density_optimal:
        c3_seo = 5
    elif 0.4 <= density_pct <= 2.8 and word_count >= 50:
        c3_seo = 4
    elif keywords and word_count > 0:
        c3_seo = 2
    else:
        c3_seo = 0
    if norm_length != "short" and body_word_count < 250:
        c3_seo = min(c3_seo, 2)
    if clean_focus_kw and raw_title and not _title_contains_focus_keyword(raw_title, clean_focus_kw):
        c3_seo = max(0, c3_seo - 2)
    comp_seo_readability = max(0, min(25, c3_h2 + c3_words + c3_read + c3_seo))

    # Component 4: eeat_and_originality (0..25)
    c4_tip = 7 if (len(raw_tip) >= 15 and court_tip_error_count == 0) else (3 if (len(raw_tip) >= 10 and court_tip_error_count == 0) else 0)
    c4_penalties = (
        (3 if any(i["type"] == "EEAT_TITLE" for i in issues) else 0)
        + eeat_warning_count * 3
        + court_tip_error_count * 10
        + cta_mismatch_error_count * 10
    )

    error_count = sum(1 for iss in issues if iss["severity"] == "error")
    warning_count = sum(1 for iss in issues if iss["severity"] == "warning")
    info_count = sum(1 for iss in issues if iss["severity"] == "info")
    has_critical_errors = error_count > 0

    _raw_c1 = comp_spelling_and_facts
    _raw_c2 = comp_news_journalism_5w1h
    _raw_c3 = comp_seo_readability

    def _compute_score_breakdown(
        dup_flag: bool,
        copy_err_cnt: int,
        err_cnt: int,
    ) -> Tuple[int, Dict[str, int]]:
        c4_internal_v = 10 if (copy_err_cnt == 0 and cta_mismatch_error_count == 0) else 0
        c4_novelty_v = 8 if not dup_flag else 0
        comp_c4_v = max(0, min(25, c4_tip + c4_internal_v + c4_novelty_v - c4_penalties))
        if copy_err_cnt > 0:
            comp_c4_v = min(comp_c4_v, 5)

        # STRICT ZERO-FAKE-95/100 CEILING:
        # Whenever >= 1 critical error exists (SPELLING, FACT_MISMATCH, truncated court_tip, mismatched CTA, COPYRIGHT),
        # enforce -12/error, -6/warning, -2/info ceiling AND hard-cap total score <= 74 while keeping
        # sum(component_scores) == score EXACTLY!
        c_list = [
            ["spelling_and_facts", _raw_c1],
            ["eeat_and_originality", comp_c4_v],
            ["news_journalism_5w1h", _raw_c2],
            ["google_seo_readability", _raw_c3],
        ]
        raw_t = sum(v for _, v in c_list)
        if err_cnt > 0:
            s_cap = max(0, min(74, 100 - err_cnt * 12 - warning_count * 6 - info_count * 2))
            if raw_t > s_cap:
                excess = raw_t - s_cap
                # Distribute deduction cleanly across components while keeping each in 0..25
                for item_c in c_list:
                    if excess <= 0:
                        break
                    take = min(item_c[1], excess)
                    item_c[1] -= take
                    excess -= take
        c_map = dict(c_list)
        total_v = max(0, min(100, int(sum(c_map.values()))))
        return total_v, c_map

    score, comp_map = _compute_score_breakdown(is_duplicate, copyright_error_count, error_count)
    comp_spelling_and_facts = comp_map["spelling_and_facts"]
    comp_news_journalism_5w1h = comp_map["news_journalism_5w1h"]
    comp_seo_readability = comp_map["google_seo_readability"]
    comp_eeat_originality = comp_map["eeat_and_originality"]

    if is_duplicate:
        duplicate_match_slug = str(matched_slug or "")
        duplicate_similarity_pct = int(round(max(sim_score, title_sim) * 100))
        no_dup_score, _ = _compute_score_breakdown(
            False,
            max(0, copyright_error_count - 1),
            max(0, error_count - dup_err_delta),
        )
        duplicate_penalty = max(0, int(no_dup_score - score))
        writing_quality_score = max(0, min(100, int(no_dup_score)))
        for iss_d in issues:
            if iss_d.get("sub_type") == "SEMANTIC_DUPLICATE":
                iss_d["matched_slug"] = duplicate_match_slug
                iss_d["duplicate_penalty"] = duplicate_penalty
                iss_d["similarity_pct"] = duplicate_similarity_pct
    else:
        duplicate_match_slug = ""
        duplicate_similarity_pct = 0
        duplicate_penalty = 0
        writing_quality_score = score

    threshold = max(0, min(100, int(min_pass_score)))
    passed_google_standard = (score >= threshold) and (not has_critical_errors)

    if passed_google_standard:
        status_label = "ĐẠT TIÊU CHUẨN GOOGLE NEWS"
    elif has_critical_errors or score < 75:
        status_label = "CẦN SỬA LỖI TRƯỚC KHI ĐĂNG"
    else:
        status_label = "CẦN TỐI ƯU THÊM"

    # Build 5 interactive checklist rows (100% backward-compatible + explicit `passed` & `label`)
    spell_ok = spelling_count == 0
    spell_summary = (
        "✓ Chính tả tiếng Việt chuẩn"
        if spell_ok
        else f"✕ Phát hiện {spelling_count} lỗi chính tả / từ vựng cần sửa"
    )

    total_eeat_errors = fact_error_count + chatbot_error_count + court_tip_error_count + cta_mismatch_error_count
    total_eeat_warnings = eeat_warning_count + style_warning_count
    eeat_ok = (total_eeat_errors == 0) and (total_eeat_warnings == 0)
    if eeat_ok:
        eeat_summary = "Độ độc quyền & E-E-A-T: Đầy đủ dữ kiện thực tế từ SPORTY"
    elif total_eeat_errors > 0:
        eeat_summary = f"Độ độc quyền & E-E-A-T: {total_eeat_errors} lỗi nghiêm trọng (dữ kiện / CTA / Mẹo ra sân) cần sửa"
    else:
        eeat_summary = f"Độ độc quyền & E-E-A-T: {total_eeat_warnings} gợi ý tối ưu 5W1H / văn phong chuẩn Google News"

    read_ok = (
        readability_fixable == 0
        and (word_count == 0 or norm_length == "short" or (body_word_count >= preset_min_words and not short_sections))
    )
    if readability_fixable == 0:
        if word_count == 0 or norm_length == "short" or (body_word_count >= preset_min_words and not short_sections):
            read_summary = "Độ dễ đọc (Readability): Đoạn văn mạch lạc, chuẩn hiển thị Google News"
        else:
            read_summary = (
                f"Độ dễ đọc (Readability): Thân bài {body_word_count}/{preset_min_words} từ"
                + (f", {len(short_sections)} mục H2 ngắn (< 90 từ)" if short_sections else "")
            )
    elif long_para_count > 0 and long_sent_count > 0:
        read_summary = f"Độ dễ đọc (Readability): {long_para_count} đoạn văn dài (>120 từ) & {long_sent_count} câu văn dài (>35 từ)"
    elif long_para_count > 0:
        read_summary = f"Độ dễ đọc (Readability): {long_para_count} đoạn văn dài (>120 từ)"
    else:
        read_summary = f"Độ dễ đọc (Readability): {long_sent_count} câu văn dài (>35 từ)"

    kw_quoted = ", ".join(f"'{k}'" for k in keywords)
    seo_struct_missing: List[str] = []
    if nb == 0:
        seo_struct_missing.append("thiếu tóm tắt (Sapo)")
    elif nb < 3 and not has_unified_sapo:
        seo_struct_missing.append(f"thiếu {3 - nb} ý tóm tắt")
    if ns < 2:
        seo_struct_missing.append("cần >= 2 mục H2")
    if is_keyword_stuffed:
        seo_struct_missing.append("nhồi từ khóa >2.8%")
    if seo_error_count > 0:
        seo_struct_missing.append(f"thân bài mỏng ({body_word_count}/{preset_min_words} từ)")
    elif norm_length != "short" and word_count > 0 and body_word_count < preset_min_words:
        seo_struct_missing.append(f"chưa đủ {preset_min_words} từ ({body_word_count} từ)")
    seo_ok = is_density_optimal and not seo_struct_missing and not is_title_truncated and seo_error_count == 0
    seo_summary = f"Từ khóa Google SEO: '{measured_focus_kw}' (Mật độ {density_pct:.1f}%)"
    if seo_struct_missing:
        seo_summary += f" • {', '.join(seo_struct_missing)}"

    copy_ok = copyright_error_count == 0
    if copy_ok:
        copy_summary = "Bản quyền: 100% Nội dung nội bộ, không trùng lặp"
    elif is_duplicate:
        copy_summary = (
            f"Bản quyền: Trùng lặp ngữ nghĩa ({duplicate_similarity_pct}%) với bài '{duplicate_match_slug or 'gần đây'}'"
            + (f" (-{duplicate_penalty}đ)" if duplicate_penalty > 0 else "")
        )
    else:
        copy_summary = f"Bản quyền: Phát hiện {copyright_error_count} liên kết ngoài / nội dung vi phạm cần gỡ"

    return {
        "score": score,
        "google_readiness_score": score,
        "writing_quality_score": writing_quality_score,
        "duplicate_match_slug": duplicate_match_slug,
        "duplicate_similarity_pct": duplicate_similarity_pct,
        "duplicate_penalty": duplicate_penalty,
        "component_scores": {
            "spelling_and_facts": comp_spelling_and_facts,
            "news_journalism_5w1h": comp_news_journalism_5w1h,
            "google_seo_readability": comp_seo_readability,
            "eeat_and_originality": comp_eeat_originality,
        },
        "passed_google_standard": passed_google_standard,
        "has_critical_errors": has_critical_errors,
        "spelling_error_count": int(spelling_count),
        "long_sentence_count": int(long_sent_count),
        "long_paragraph_count": int(long_para_count),
        "error_count": int(error_count),
        "warning_count": int(warning_count),
        "info_count": int(info_count),
        "status_label": status_label,
        "word_count": word_count,
        "body_word_count": body_word_count,
        "min_words": preset_min_words,
        "length_preset": norm_length,
        "short_sections": short_sections,
        "duplicate_sentence_count": int(duplicate_sentence_count),
        "measured_focus_keyword": measured_focus_kw,
        "effective_focus_keyword": measured_focus_kw,
        "keyword_density_pct": density_pct,
        "typo_corrections": list(seo_plan.get("typo_corrections") or []),
        "editorial_mode": str(seo_plan.get("editorial_mode") or "EVERGREEN_SKILL_AND_TOPIC"),
        "intent_type": str(seo_plan.get("intent_type") or "SKILL_OR_GEAR_GUIDE"),
        "topic_intent": _s3_intent,
        "lsi_keywords": list(seo_plan.get("lsi_keywords") or []),
        "inferred_sport_type": str(seo_plan.get("inferred_sport_type") or norm_sport_ctx),
        "keyword_stats": {
            "focus_keyword": measured_focus_kw or None,
            "measured_focus_keyword": measured_focus_kw or None,
            "effective_focus_keyword": measured_focus_kw or None,
            "keywords": keywords,
            "density_pct": density_pct,
            "is_optimal": is_density_optimal,
        },
        "checklist": {
            "spelling": {
                "ok": spell_ok,
                "passed": spell_ok,
                "summary": spell_summary,
                "label": spell_summary,
                "fixable_count": spelling_count,
            },
            "eeat": {
                "ok": eeat_ok,
                "passed": eeat_ok,
                "summary": eeat_summary,
                "label": eeat_summary,
                "fixable_count": total_eeat_warnings + total_eeat_errors,
            },
            "readability": {
                "ok": read_ok,
                "passed": read_ok,
                "summary": read_summary,
                "label": read_summary,
                "fixable_count": readability_fixable,
            },
            "seo_keywords": {
                "ok": seo_ok,
                "passed": seo_ok,
                "summary": seo_summary,
                "label": seo_summary,
                "fixable_count": seo_warning_count,
            },
            "copyright": {
                "ok": copy_ok,
                "passed": copy_ok,
                "summary": copy_summary,
                "label": copy_summary,
                "fixable_count": copyright_error_count,
                "similarity_score": round(sim_score, 4),
                "title_similarity": round(title_sim, 4),
                "matched_slug": matched_slug,
                "similarity_pct": duplicate_similarity_pct,
                "duplicate_penalty": duplicate_penalty,
            },
        },
        "issues": issues,
        "serp_preview": {
            "title": serp_title,
            "slug_url": serp_url,
            "url": serp_url,
            "meta_description": serp_desc,
            "description": serp_desc,
            "is_title_truncated": is_title_truncated,
            "title_length": title_len,
            "meta_length": sapo_len,
        },
    }


# =============================================================================
# DETERMINISTIC FIX APPLICATOR & LOCAL OLLAMA AI_OPTIMIZE MODE
# =============================================================================

def apply_deterministic_audit_fixes(
    *,
    title: str,
    summary_bullets: List[str],
    sections: List[Dict[str, str]],
    court_tip: str,
    cta_url: str,
    cta_label: str = "",
    audit: Dict[str, Any],
) -> Tuple[Dict[str, Any], int]:
    """
    Áp dụng tất định toàn bộ bản sửa chính tả (SPELLING), ngắt đoạn/ngắt câu (READABILITY),
    mẹo ra sân (COURT_TIP), đồng bộ CTA (CTA_MISMATCH), bổ sung tiêu đề 5W1H (EEAT_TITLE),
    loại bỏ clickbait/chatbot leak và chuẩn hóa CTA nội bộ.
    """
    new_title = str(title or "").strip()
    new_bullets = [str(b or "").strip() for b in (summary_bullets or [])]
    new_sections = [
        {"heading": str(s.get("heading") or "").strip(), "body": str(s.get("body") or "").replace("\r\n", "\n").strip()}
        for s in (sections or [])
        if isinstance(s, dict)
    ]
    new_tip = str(court_tip or "").strip()
    new_cta = sanitize_internal_cta_url(cta_url, fallback="/fields", strict=False) if cta_url else ""
    new_cta_label = str(cta_label or "").strip()

    applied = 0

    def _replace_in_str(source: str, exact: str, rep: str, is_spelling: bool = False) -> Tuple[str, bool]:
        if not exact or exact not in source:
            return source, False
        if rep == "":
            updated = source.replace(exact, "", 1)
            updated = re.sub(r"[ \t]{2,}", " ", updated).strip()
            return updated, True
        if is_spelling:
            pat = re.compile(rf"(?<![\wÀ-ỹ]){re.escape(exact)}(?![\wÀ-ỹ])")
            updated, count = pat.subn(lambda _: rep, source)
            return (updated, True) if count > 0 else (source, False)
        return source.replace(exact, rep, 1), True

    # Apply READABILITY paragraph/sentence splits & whole-title GOOGLE_NEWS_STYLE/GOOGLE_SEO FIRST
    priority_order = (
        "READABILITY",
        "GOOGLE_NEWS_STYLE",
        "GOOGLE_SEO",
        "SPELLING",
        "COURT_TIP",
        "CTA_MISMATCH",
        "EEAT",
        "EEAT_TITLE",
        "FACT_CHECK",
        "FACT_MISMATCH",
    )
    sorted_issues = sorted(
        audit.get("issues") or [],
        key=lambda x: priority_order.index(x.get("type")) if x.get("type") in priority_order else 99,
    )

    for iss in sorted_issues:
        itype = iss.get("type")
        field = str(iss.get("target_field") or iss.get("field") or "")
        exact = str(iss.get("exact_text") or "")
        rep = str(
            iss.get("suggestion_text")
            if iss.get("suggestion_text") is not None
            else (iss.get("replacement") if iss.get("replacement") is not None else "")
        )
        # Allow inserting missing court_tip (or empty summary_0) when exact == "" and rep != ""
        if not exact:
            if field == "court_tip" and rep and not new_tip:
                new_tip = rep
                applied += 1
            elif field == "summary_0" and rep and not new_bullets:
                new_bullets.append(rep)
                applied += 1
            continue
        if exact == rep:
            continue
        # Only auto-apply safe replacements (never delete mid-sentence repeated n-grams blindly)
        if itype == "COPYRIGHT" and field != "cta_url":
            continue
        if iss.get("sub_type") == "REPEATED_PHRASE" and not rep:
            continue
        if itype == "EEAT_TITLE" and len(new_title) + max(0, len(rep) - len(exact)) > 92:
            continue

        is_spell = itype == "SPELLING"
        changed = False
        if field == "title":
            new_title, changed = _replace_in_str(new_title, exact, rep, is_spelling=is_spell)
        elif field.startswith("summary_"):
            try:
                idx = int(field.split("_", 1)[1])
                if 0 <= idx < len(new_bullets):
                    new_bullets[idx], changed = _replace_in_str(new_bullets[idx], exact, rep, is_spelling=is_spell)
            except Exception:
                pass
        elif field.startswith("section_") and field.endswith("_heading"):
            try:
                idx = int(field.split("_")[1])
                if 0 <= idx < len(new_sections):
                    new_sections[idx]["heading"], changed = _replace_in_str(new_sections[idx]["heading"], exact, rep, is_spelling=is_spell)
            except Exception:
                pass
        elif field.startswith("section_") and field.endswith("_body"):
            try:
                idx = int(field.split("_")[1])
                if 0 <= idx < len(new_sections):
                    new_sections[idx]["body"], changed = _replace_in_str(new_sections[idx]["body"], exact, rep, is_spelling=is_spell)
            except Exception:
                pass
        elif field == "court_tip":
            if itype == "COURT_TIP" and rep:
                new_tip = rep
                changed = True
            else:
                new_tip, changed = _replace_in_str(new_tip, exact, rep, is_spelling=is_spell)
        elif field == "cta":
            rec_cta = iss.get("recommended_cta")
            if isinstance(rec_cta, dict):
                rec_url = str(rec_cta.get("cta_url") or "").strip()
                rec_lbl = str(rec_cta.get("cta_label") or "").strip()
                if rec_url.startswith("/") and rec_url != new_cta:
                    new_cta = rec_url
                    changed = True
                if rec_lbl and rec_lbl != new_cta_label:
                    new_cta_label = rec_lbl
                    changed = True
        elif field == "cta_url" and rep.startswith("/"):
            new_cta = rep
            changed = True
        elif field == "cta_label" and rep:
            new_cta_label = rep
            changed = True

        if changed:
            applied += 1

    # Defense-in-depth: guarantee no >120-word paragraph and no >35-word sentence survive in any section body
    for sec in new_sections:
        body = sec.get("body") or ""
        if not body:
            continue
        paras = [p.strip() for p in re.split(r"\n{2,}", body) if p.strip()]
        rebuilt: List[str] = []
        sec_changed = False
        for para in paras:
            if len(para.split()) > 120:
                split_p = _split_long_paragraph(para)
                if split_p != para:
                    rebuilt.append(split_p)
                    sec_changed = True
                    applied += 1
                    continue
            sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", para) if s.strip()]
            rebuilt_sents: List[str] = []
            para_sent_changed = False
            for s_txt in sents:
                if len(s_txt.split()) > 35:
                    sp_s = _split_long_sentence(s_txt, max_words=35)
                    if sp_s != s_txt:
                        rebuilt_sents.append(sp_s)
                        para_sent_changed = True
                        applied += 1
                        continue
                rebuilt_sents.append(s_txt)
            if para_sent_changed:
                rebuilt.append(" ".join(rebuilt_sents))
                sec_changed = True
            else:
                rebuilt.append(para)
        if sec_changed:
            sec["body"] = "\n\n".join(rebuilt)

    return (
        {
            "title": new_title,
            "summary_bullets": new_bullets,
            "sections": new_sections,
            "court_tip": new_tip,
            "cta_url": new_cta,
            "cta_label": new_cta_label,
        },
        applied,
    )


_OPTIMIZE_SYSTEM_PROMPT = """Bạn là Tổng Biên Tập Google News của Tạp chí Thể thao SPORTY (100% tiếng Việt chuẩn mực).
NHIỆM VỤ: Tối ưu hóa bản thảo bài báo để đạt điểm Google News >= 95/100:
1. Sửa sạch mọi lỗi chính tả tiếng Việt, lỗi dấu thanh điệu, lỗi gõ Telex/VNI và lỗi thuật ngữ thể thao.
2. Tiêu đề 45-70 ký tự, rõ ràng theo nguyên tắc 5W1H, khách quan, tuyệt đối không giật tít clickbait.
3. Mỗi đoạn văn trong từng mục H2 PHẢI < 120 từ (ngắt đoạn rõ bằng hai dấu xuống dòng `\\n\\n` nếu cần), mỗi câu mạch lạc < 40 từ.
4. BẢO TOÀN TUYỆT ĐỐI 100% các con số, ngày tháng, giá tiền, phần trăm, mã voucher, tên cơ sở trong DỮ KIỆN KHÓA (LOCKED FACTS); KHÔNG tự bịa thêm số liệu mới.
5. CẤM giọng chatbot đặt sân, CẤM đường link http/https ngoài, CẤM trích dẫn báo mạng ngoài.
CHỈ trả về DUY NHẤT một JSON object hợp lệ (không markdown):
{
  "title": "...",
  "summary_bullets": ["...", "...", "..."],
  "sections": [{"heading": "...", "body": "..."}],
  "court_tip": "..."
}"""


async def optimize_article_with_ollama(
    *,
    title: str,
    sport_type: str = "",
    category: str = "",
    summary_bullets: Optional[Union[List[str], str]] = None,
    sapo: Optional[str] = None,
    sections: Optional[List[Dict[str, str]]] = None,
    court_tip: str = "",
    cta_label: str = "",
    cta_url: str = "",
    locked_facts: str = "",
    recent_articles: Optional[List[Dict[str, Any]]] = None,
    target_keywords: Optional[List[str]] = None,
    focus_keyword: Optional[str] = None,
    prompt: Optional[str] = None,
    min_pass_score: int = 85,
    match_facts: Optional[Dict[str, Any]] = None,
    context_packet: Optional[Dict[str, Any]] = None,
    mandatory_points: Optional[Sequence[str]] = None,
    topic_intent: Optional[str] = None,
    allow_score_claims: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Chế độ `AI_OPTIMIZE`:
    1. Áp dụng ngay toàn bộ bản sửa tất định (SPELLING, READABILITY, COURT_TIP, CTA_MISMATCH, EEAT_TITLE, internal CTA).
    2. Gọi Local Ollama (`sporty-editorial-writer:latest` qua khóa GPU lịch sự `_article_gen_lock`,
       chung GGUF < 3.5GB VRAM, 0% Internet) để tối ưu tiêu đề 5W1H & các đoạn còn cảnh báo,
       khóa chặt `locked_facts`.
    3. Kiểm định lại bằng `audit_article_fast_cpu` và chọn phiên bản có chất lượng cao nhất & 0 lệch sự thật.
    """
    norm_sport = normalize_sport_type(sport_type) if sport_type else "Thể thao chung"
    norm_cat = normalize_category(category) if category else "Cẩm nang kỹ thuật"
    clean_bullets = [b for b in _coerce_sapo_bullets(summary_bullets, sapo) if b]
    clean_sections = [
        {
            "heading": str(s.get("heading") or s.get("title") or "").strip(),
            "body": str(s.get("body") or s.get("content") or "").replace("\r\n", "\n").strip(),
        }
        for s in (sections or [])
        if isinstance(s, dict) and (str(s.get("heading") or "").strip() or str(s.get("body") or "").strip())
    ]
    clean_tip = str(court_tip or "").strip()
    clean_cta_label = str(cta_label or "").strip()
    safe_cta = sanitize_internal_cta_url(cta_url, fallback="/fields", strict=False) if cta_url else "/fields"

    initial_audit = audit_article_fast_cpu(
        title=title,
        sport_type=norm_sport,
        category=norm_cat,
        summary_bullets=clean_bullets,
        sections=clean_sections,
        court_tip=clean_tip,
        cta_label=clean_cta_label,
        cta_url=safe_cta,
        locked_facts=locked_facts,
        recent_articles=recent_articles,
        target_keywords=target_keywords,
        focus_keyword=focus_keyword,
        prompt=prompt,
        min_pass_score=min_pass_score,
        match_facts=match_facts,
        context_packet=context_packet,
        mandatory_points=mandatory_points,
        topic_intent=topic_intent,
        allow_score_claims=allow_score_claims,
    )

    det_draft, fixes_applied = apply_deterministic_audit_fixes(
        title=title,
        summary_bullets=clean_bullets,
        sections=clean_sections,
        court_tip=clean_tip,
        cta_label=clean_cta_label,
        cta_url=safe_cta,
        audit=initial_audit,
    )
    det_draft["sport_type"] = norm_sport
    det_draft["category"] = norm_cat

    det_audit = audit_article_fast_cpu(
        title=det_draft["title"],
        sport_type=norm_sport,
        category=norm_cat,
        summary_bullets=det_draft["summary_bullets"],
        sections=det_draft["sections"],
        court_tip=det_draft["court_tip"],
        cta_label=det_draft.get("cta_label", clean_cta_label),
        cta_url=det_draft["cta_url"],
        locked_facts=locked_facts,
        recent_articles=recent_articles,
        target_keywords=target_keywords,
        focus_keyword=focus_keyword,
        prompt=prompt,
        min_pass_score=min_pass_score,
        match_facts=match_facts,
        context_packet=context_packet,
        mandatory_points=mandatory_points,
        topic_intent=topic_intent,
        allow_score_claims=allow_score_claims,
    )

    # Pass 2 deterministic polish if chained issues (e.g. EEAT_TITLE after clickbait removal) unlocked
    if det_audit.get("score", 0) < 92 and (det_audit.get("issues") or []):
        det_draft_2, extra_det_2 = apply_deterministic_audit_fixes(
            title=det_draft["title"],
            summary_bullets=det_draft["summary_bullets"],
            sections=det_draft["sections"],
            court_tip=det_draft["court_tip"],
            cta_label=det_draft.get("cta_label", clean_cta_label),
            cta_url=det_draft["cta_url"],
            audit=det_audit,
        )
        if extra_det_2 > 0:
            det_draft_2["sport_type"] = norm_sport
            det_draft_2["category"] = norm_cat
            det_audit_2 = audit_article_fast_cpu(
                title=det_draft_2["title"],
                sport_type=norm_sport,
                category=norm_cat,
                summary_bullets=det_draft_2["summary_bullets"],
                sections=det_draft_2["sections"],
                court_tip=det_draft_2["court_tip"],
                cta_label=det_draft_2.get("cta_label", clean_cta_label),
                cta_url=det_draft_2["cta_url"],
                locked_facts=locked_facts,
                recent_articles=recent_articles,
                target_keywords=target_keywords,
                focus_keyword=focus_keyword,
                prompt=prompt,
                min_pass_score=min_pass_score,
                match_facts=match_facts,
                context_packet=context_packet,
                mandatory_points=mandatory_points,
                topic_intent=topic_intent,
                allow_score_claims=allow_score_claims,
            )
            if det_audit_2.get("score", 0) >= det_audit.get("score", 0):
                det_draft = det_draft_2
                det_audit = det_audit_2
                fixes_applied += extra_det_2

    # Invoke Local Ollama ONLY if deterministic CPU fixes did not yet reach target >= 85 with 0 critical errors
    used_ollama = False
    chosen_draft = det_draft
    chosen_audit = det_audit
    model_used = "deterministic-cpu-optimizer"

    target_pass = max(85, int(min_pass_score))
    needs_ollama_polish = (
        int(det_audit.get("score", 0)) < target_pass
        or bool(det_audit.get("has_critical_errors"))
    )

    raw_json = None
    target_model = DEFAULT_EDITORIAL_MODEL
    if needs_ollama_polish:
        # Local Ollama Polish via polite _article_gen_lock (0% External Internet)
        assert_internal_only_url(str(getattr(ollama_client, "base_url", "")))
        target_model, keep_alive = await local_article_generator._resolve_editorial_model(None)

        flagged_notes = [
            f"- [{iss.get('type')}] {iss.get('badge_label')}"
            for iss in (det_audit.get("issues") or [])[:8]
        ]
        facts_list = _parse_facts_input(locked_facts)

        prompt_lines: List[str] = [
            f"BỘ MÔN: {norm_sport} | CHUYÊN MỤC: {norm_cat}",
            f"TIÊU ĐỀ HIỆN TẠI: {det_draft['title']}",
            "TÓM TẮT 30 GIÂY:",
        ]
        _opt_intent = str(topic_intent or "").strip().upper()
        if _opt_intent == "CLUB_STORY":
            prompt_lines.insert(1, "ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB / Cảm nhận thể thao (giữ mạch kể chuyện bản sắc & cảm xúc, không ép nhồi thuật ngữ chiến thuật/bài tập).")
        elif _opt_intent == "GENERAL_EDITORIAL":
            prompt_lines.insert(1, "ĐỊNH HƯỚNG: Bài viết tự do / Tổng hợp chuyên đề (bám sát chủ đề & ngữ cảnh bài viết, không ép nhồi thuật ngữ kỹ thuật hay giáo án sân bãi).")
        for i, b in enumerate(det_draft["summary_bullets"][:3], start=1):
            prompt_lines.append(f"{i}. {b}")
        prompt_lines.append("CÁC MỤC H2 HIỆN TẠI:")
        for i, sec in enumerate(det_draft["sections"], start=1):
            prompt_lines.append(f"## {i}. {sec['heading']}\n{sec['body']}")
        if det_draft["court_tip"]:
            prompt_lines.append(f"MẸO RA SÂN: {det_draft['court_tip']}")

        if facts_list:
            prompt_lines.append("\nDỮ KIỆN KHÓA BẮT BUỘC GIỮ NGUYÊN (LOCKED FACTS):")
            for f_item in facts_list:
                prompt_lines.append(f"- {f_item}")

        if flagged_notes:
            prompt_lines.append("\nCÁC ĐIỂM CẦN TỐI ƯU THÊM:")
            prompt_lines.extend(flagged_notes)
        else:
            prompt_lines.append(
                "\nBản thảo đã khá tốt — hãy trau chuốt câu chữ sắc nét hơn theo văn phong Tạp chí Thể thao Google News, "
                "giữ tiêu đề 45-70 ký tự và các đoạn văn ngắn < 110 từ."
            )

        user_prompt = "\n".join(prompt_lines)

        async with _article_gen_lock:
            try:
                raw_json = await ollama_client.generate_json(
                    prompt=user_prompt,
                    system_prompt=_OPTIMIZE_SYSTEM_PROMPT,
                    temperature=0.25,
                    num_ctx=2560,
                    num_predict=1024,
                    repeat_penalty=1.12,
                    timeout_override=55.0,
                    model_override=target_model,
                    keep_alive=keep_alive,
                )
            except Exception as exc:
                logger.warning("[GoogleNewsAuditor] AI_OPTIMIZE Ollama warning: %s", exc)
                raw_json = None

    if isinstance(raw_json, dict):
        # Preserve paragraph breaks (\n\n) inside sections while normalizing structure
        ol_title = _clean_text(raw_json.get("title")) or det_draft["title"]
        ol_bullets_raw = raw_json.get("summary_bullets") or det_draft["summary_bullets"]
        ol_bullets = [_clean_text(b) for b in ol_bullets_raw if _clean_text(b)][:3] if isinstance(ol_bullets_raw, list) else det_draft["summary_bullets"]
        if len(ol_bullets) < 3 and det_draft["summary_bullets"]:
            ol_bullets = (ol_bullets + det_draft["summary_bullets"])[:3]

        ol_sections: List[Dict[str, str]] = []
        raw_ol_secs = raw_json.get("sections")
        if isinstance(raw_ol_secs, list):
            for sec in raw_ol_secs:
                if not isinstance(sec, dict):
                    continue
                h = _clean_text(sec.get("heading") or sec.get("title"))
                raw_b = str(sec.get("body") or sec.get("content") or "").replace("\r\n", "\n").strip()
                # Normalize spaces within lines while keeping \n\n paragraph breaks
                paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", raw_b) if p.strip()]
                b = "\n\n".join(paras)
                if h and b:
                    ol_sections.append({"heading": h, "body": b})
        if not ol_sections:
            norm_payload = _normalize_article_payload(raw_json)
            if norm_payload and norm_payload.get("sections"):
                ol_sections = norm_payload["sections"]
            else:
                ol_sections = det_draft["sections"]

        ol_tip = _clean_text(raw_json.get("court_tip") or raw_json.get("practical_tip")) or det_draft["court_tip"]

        # Run a quick deterministic polish pass on Ollama output too (zero typos / zero >120w paras)
        eff_cta_url = det_draft.get("cta_url") or safe_cta
        eff_cta_lbl = det_draft.get("cta_label", clean_cta_label)
        pre_ol_audit = audit_article_fast_cpu(
            title=ol_title,
            sport_type=norm_sport,
            category=norm_cat,
            summary_bullets=ol_bullets,
            sections=ol_sections,
            court_tip=ol_tip,
            cta_label=eff_cta_lbl,
            cta_url=eff_cta_url,
            locked_facts=locked_facts,
            recent_articles=recent_articles,
            target_keywords=target_keywords,
            focus_keyword=focus_keyword,
            prompt=prompt,
            min_pass_score=min_pass_score,
            match_facts=match_facts,
            context_packet=context_packet,
            mandatory_points=mandatory_points,
            topic_intent=topic_intent,
            allow_score_claims=allow_score_claims,
        )
        ol_fixed, extra_fixes = apply_deterministic_audit_fixes(
            title=ol_title,
            summary_bullets=ol_bullets,
            sections=ol_sections,
            court_tip=ol_tip,
            cta_label=eff_cta_lbl,
            cta_url=eff_cta_url,
            audit=pre_ol_audit,
        )
        ol_fixed["sport_type"] = norm_sport
        ol_fixed["category"] = norm_cat
        ol_audit = audit_article_fast_cpu(
            title=ol_fixed["title"],
            sport_type=norm_sport,
            category=norm_cat,
            summary_bullets=ol_fixed["summary_bullets"],
            sections=ol_fixed["sections"],
            court_tip=ol_fixed["court_tip"],
            cta_label=ol_fixed.get("cta_label", eff_cta_lbl),
            cta_url=ol_fixed["cta_url"],
            locked_facts=locked_facts,
            recent_articles=recent_articles,
            target_keywords=target_keywords,
            focus_keyword=focus_keyword,
            prompt=prompt,
            min_pass_score=min_pass_score,
            match_facts=match_facts,
            context_packet=context_packet,
            mandatory_points=mandatory_points,
            topic_intent=topic_intent,
            allow_score_claims=allow_score_claims,
        )

        det_errors = sum(1 for x in (det_audit.get("issues") or []) if x.get("severity") == "error")
        ol_errors = sum(1 for x in (ol_audit.get("issues") or []) if x.get("severity") == "error")
        ol_has_fact_or_copy_err = any(
            x.get("type") in ("FACT_MISMATCH", "FACT_CHECK", "COPYRIGHT") for x in (ol_audit.get("issues") or [])
        )
        min_ok_words = max(60, int(det_audit.get("word_count", 0) * 0.55))

        if (
            not ol_has_fact_or_copy_err
            and ol_errors <= det_errors
            and ol_audit.get("word_count", 0) >= min_ok_words
            and ol_audit.get("score", 0) >= det_audit.get("score", 0) - 3
        ):
            chosen_draft = ol_fixed
            chosen_audit = ol_audit
            used_ollama = True
            model_used = target_model
            fixes_applied += extra_fixes

    chosen_draft = dict(chosen_draft)
    chosen_draft["sapo"] = "\n".join(chosen_draft.get("summary_bullets") or [])

    return {
        "optimized_draft": chosen_draft,
        "audit": chosen_audit,
        "used_ollama": used_ollama,
        "ai_model_used": model_used,
        "deterministic_fixes_applied": fixes_applied,
    }


# =============================================================================
# TIER 2: DEEP_AI JOURNALISTIC AUDIT & TARGETED PATCHES + SINGLE_SECTION REWRITE
# =============================================================================

_DEEP_AUDIT_SYSTEM_PROMPT = """Bạn là Tổng Biên Tập Google News & Biên Tập Viên Thể Thao Cao Cấp của SPORTY.
NHIỆM VỤ: Đánh giá sâu 5W1H phần mở đầu (tiêu đề + tóm tắt 30 giây), mạch văn báo chí các mục H2 và chất lượng E-E-A-T của bài báo.
QUY TẮC BẮT BUỘC:
1. Chỉ đề xuất tối đa 4 bản vá chất lượng cao trong mảng `deep_issues`.
2. Mỗi phần tử `exact_text` PHẢI SAO CHÉP NGUYÊN VĂN 100% một cụm từ/câu đang CÓ THẬT trong đúng `target_field` của bài viết gốc (không bịa câu không tồn tại).
3. `suggestion_text` phải bằng tiếng Việt chuẩn dấu, sắc nét, khách quan theo chuẩn Google News, TUYỆT ĐỐI bảo toàn 100% số liệu trong DỮ KIỆN KHÓA (không bịa giá tiền/ngày/mã voucher mới), không link http/https ngoài, không giọng chatbot.
4. `category` chỉ nhận 1 trong 6 giá trị: "SPELLING", "FACT_CHECK", "GOOGLE_NEWS_STYLE", "GOOGLE_SEO", "READABILITY", "EEAT".
5. `severity` chỉ nhận "warning" hoặc "info".
6. `target_field` chỉ nhận: "title", "summary_0", "summary_1", "summary_2", "section_0_heading", "section_0_body", "section_1_heading", "section_1_body", "section_2_heading", "section_2_body", "court_tip".

CHỈ trả về DUY NHẤT JSON hợp lệ (không markdown):
{
  "deep_issues": [
    {
      "severity": "warning",
      "category": "GOOGLE_NEWS_STYLE",
      "target_field": "title",
      "exact_text": "cụm nguyên văn có thật trong target_field",
      "suggestion_text": "phiên bản biên tập sắc nét hơn",
      "reason": "Giải thích ngắn gọn theo tiêu chuẩn báo chí 5W1H / Google News"
    }
  ]
}"""

_ALLOWED_DEEP_CATEGORIES: frozenset[str] = frozenset({
    "SPELLING",
    "FACT_CHECK",
    "GOOGLE_NEWS_STYLE",
    "GOOGLE_SEO",
    "READABILITY",
    "EEAT",
})


async def audit_and_suggest_deep_ollama(
    *,
    title: str,
    sport_type: str = "",
    category: str = "",
    summary_bullets: Optional[Union[List[str], str]] = None,
    sapo: Optional[str] = None,
    sections: Optional[List[Dict[str, str]]] = None,
    court_tip: str = "",
    cta_label: str = "",
    cta_url: str = "",
    locked_facts: str = "",
    recent_articles: Optional[List[Dict[str, Any]]] = None,
    target_keywords: Optional[List[str]] = None,
    focus_keyword: Optional[str] = None,
    prompt: Optional[str] = None,
    min_pass_score: int = 85,
    match_facts: Optional[Dict[str, Any]] = None,
    context_packet: Optional[Dict[str, Any]] = None,
    mandatory_points: Optional[Sequence[str]] = None,
    topic_intent: Optional[str] = None,
    allow_score_claims: Optional[bool] = None,
) -> Dict[str, Any]:
    """
    Chế độ `DEEP_AI` (Tầng 2):
    1. Chạy `audit_article_fast_cpu` (Tầng 1) để lấy toàn bộ lỗi xác định + điểm 4x25.
    2. Gọi Local Ollama (`sporty-editorial-writer:latest` qua khóa GPU lịch sự `_article_gen_lock`,
       chung GGUF < 3.5GB VRAM, 0% Internet ngoài) để rà soát sâu 5W1H + mạch văn báo chí H2.
    3. Xác thực nghiêm ngặt từng bản vá LLM (`exact_text` phải tồn tại thật trong `target_field`,
       0 URL ngoài, 0 CJK/Cyrillic, 0 lệch `locked_facts`) rồi gộp sạch vào `audit["issues"]`.
    4. Tạo `optimized_draft` sẵn sàng áp dụng 1 chạm.
    """
    norm_sport = normalize_sport_type(sport_type) if sport_type else "Thể thao chung"
    norm_cat = normalize_category(category) if category else "Cẩm nang kỹ thuật"
    clean_bullets = _coerce_sapo_bullets(summary_bullets, sapo)
    clean_sections = [
        {
            "heading": str(s.get("heading") or s.get("title") or "").strip(),
            "body": str(s.get("body") or s.get("content") or "").replace("\r\n", "\n").strip(),
        }
        for s in (sections or [])
        if isinstance(s, dict)
    ]
    clean_tip = str(court_tip or "").strip()
    clean_cta_label = str(cta_label or "").strip()
    safe_cta = sanitize_internal_cta_url(cta_url, fallback="/fields", strict=False) if cta_url else "/fields"

    base_audit = audit_article_fast_cpu(
        title=title,
        sport_type=norm_sport,
        category=norm_cat,
        summary_bullets=clean_bullets,
        sections=clean_sections,
        court_tip=clean_tip,
        cta_label=clean_cta_label,
        cta_url=safe_cta,
        locked_facts=locked_facts,
        recent_articles=recent_articles,
        target_keywords=target_keywords,
        focus_keyword=focus_keyword,
        prompt=prompt,
        min_pass_score=min_pass_score,
        match_facts=match_facts,
        context_packet=context_packet,
        mandatory_points=mandatory_points,
        topic_intent=topic_intent,
        allow_score_claims=allow_score_claims,
    )

    # Map field_id -> current exact text to strictly verify LLM `exact_text`
    field_map: Dict[str, str] = {"title": str(title or "").strip(), "court_tip": clean_tip}
    for idx, b in enumerate(clean_bullets):
        field_map[f"summary_{idx}"] = b
    for idx, sec in enumerate(clean_sections):
        field_map[f"section_{idx}_heading"] = sec["heading"]
        field_map[f"section_{idx}_body"] = sec["body"]

    # Local Ollama firewall + polite GPU lock (0% External Internet)
    assert_internal_only_url(str(getattr(ollama_client, "base_url", "")))
    target_model, keep_alive = await local_article_generator._resolve_editorial_model(None)

    facts_list = _parse_facts_input(locked_facts)
    prompt_lines: List[str] = [
        f"BỘ MÔN: {norm_sport} | CHUYÊN MỤC: {norm_cat}",
        f"TỪ KHÓA SEO CHÍNH: {focus_keyword or ', '.join(base_audit['keyword_stats'].get('keywords') or [])}",
        f"[title]: {field_map['title']}",
    ]
    _deep_intent = str(topic_intent or "").strip().upper()
    if _deep_intent == "CLUB_STORY":
        prompt_lines.insert(1, "ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB / Cảm nhận thể thao (tôn trọng giọng kể chuyện bản sắc & cảm xúc CLB, không đòi hỏi thuật ngữ bài tập/chiến thuật).")
    elif _deep_intent == "GENERAL_EDITORIAL":
        prompt_lines.insert(1, "ĐỊNH HƯỚNG: Bài viết tự do / Tổng hợp chuyên đề (tôn trọng mạch văn tổng hợp/lịch sử/cộng đồng theo chủ đề, không đòi hỏi thuật ngữ bài tập/chiến thuật).")
    for idx, b in enumerate(clean_bullets[:3]):
        if b:
            prompt_lines.append(f"[summary_{idx}]: {b}")
    for idx, sec in enumerate(clean_sections[:4]):
        if sec["heading"]:
            prompt_lines.append(f"[section_{idx}_heading]: {sec['heading']}")
        if sec["body"]:
            prompt_lines.append(f"[section_{idx}_body]: {sec['body'][:900]}")
    if clean_tip:
        prompt_lines.append(f"[court_tip]: {clean_tip}")
    if facts_list:
        prompt_lines.append("\nDỮ KIỆN KHÓA BẮT BUỘC BẢO TOÀN:")
        for f_item in facts_list:
            prompt_lines.append(f"- {f_item}")
    prompt_lines.append(
        "\nHãy đánh giá 5W1H, mạch báo chí H2, SEO Google News và trả về tối đa 4 đề xuất `deep_issues` "
        "với `exact_text` trích nguyên văn từ đúng field ở trên."
    )

    raw_json = None
    async with _article_gen_lock:
        try:
            raw_json = await ollama_client.generate_json(
                prompt="\n".join(prompt_lines),
                system_prompt=_DEEP_AUDIT_SYSTEM_PROMPT,
                temperature=0.25,
                num_ctx=2560,
                num_predict=768,
                repeat_penalty=1.12,
                timeout_override=55.0,
                model_override=target_model,
                keep_alive=keep_alive,
            )
        except Exception as exc:
            logger.warning("[GoogleNewsAuditor] DEEP_AI Ollama warning: %s", exc)
            raw_json = None

    used_ollama = isinstance(raw_json, dict)
    verified_deep_issues: List[Dict[str, Any]] = []
    existing_keys: Set[Tuple[str, str]] = {
        (str(i.get("target_field") or i.get("field") or ""), str(i.get("exact_text") or ""))
        for i in (base_audit.get("issues") or [])
    }

    locked_money_vals = {val for _, val in _extract_monetary_values(locked_facts)} if locked_facts else set()
    locked_pct_vals = {val for _, val in _extract_percentages(locked_facts)} if locked_facts else set()
    locked_voucher_set = set(_extract_voucher_codes(locked_facts)) if locked_facts else set()

    if isinstance(raw_json, dict):
        raw_list = raw_json.get("deep_issues") or raw_json.get("issues") or []
        if isinstance(raw_list, list):
            deep_idx = 0
            for item in raw_list[:6]:
                if not isinstance(item, dict):
                    continue
                t_field = str(item.get("target_field") or item.get("field") or "").strip()
                # Normalize minor LLM field aliases (e.g., 'section_0' -> 'section_0_body', 'summary' -> 'summary_0')
                if t_field not in field_map:
                    if re.fullmatch(r"section_\d+", t_field) and f"{t_field}_body" in field_map:
                        t_field = f"{t_field}_body"
                    elif t_field == "summary" and "summary_0" in field_map:
                        t_field = "summary_0"
                exact = str(item.get("exact_text") or "").strip()
                sug = str(item.get("suggestion_text") or item.get("replacement") or "").strip()
                reason = _clean_text(item.get("reason") or item.get("badge_label") or "")
                cat_raw = str(item.get("category") or "GOOGLE_NEWS_STYLE").strip().upper()
                sev_raw = str(item.get("severity") or "info").strip().lower()

                if t_field not in field_map:
                    continue
                field_content = field_map[t_field]
                if not exact or len(exact) < 4:
                    continue
                # CRITICAL GUARD: exact_text MUST genuinely exist in target_field (try case-insensitive recovery of exact slice)
                if exact not in field_content:
                    m_ci = re.search(re.escape(exact), field_content, flags=re.IGNORECASE)
                    if m_ci:
                        exact = field_content[m_ci.start():m_ci.end()]
                    else:
                        continue
                if not sug or sug == exact:
                    continue
                if (t_field, exact) in existing_keys:
                    continue
                # Guard against external URLs, CJK/Cyrillic, or chatbot voice in LLM suggestion
                if _EXTERNAL_URL_RE.search(sug) or _CJK_REGEX.search(sug) or _CYRILLIC_REGEX.search(sug) or "\ufffd" in sug:
                    continue
                # Guard against invented numbers/vouchers contradicting locked_facts
                if locked_facts:
                    if any(v not in locked_money_vals for _, v in _extract_monetary_values(sug)):
                        continue
                    if any(v not in locked_pct_vals for _, v in _extract_percentages(sug)):
                        continue
                    if any(c not in locked_voucher_set and c.upper() not in locked_facts.upper() for c in _extract_voucher_codes(sug)):
                        continue

                cat_norm = cat_raw if cat_raw in _ALLOWED_DEEP_CATEGORIES else "GOOGLE_NEWS_STYLE"
                sev_norm = sev_raw if sev_raw in ("warning", "info") else "info"
                deep_idx += 1
                iss_id = f"iss_deep_{deep_idx}"
                badge = reason or f"Gợi ý biên tập sâu ({cat_norm}): nâng chất lượng câu văn chuẩn Google News"
                verified_deep_issues.append({
                    "issue_id": iss_id,
                    "id": iss_id,
                    "severity": sev_norm,
                    "category": cat_norm,
                    "type": cat_norm,
                    "target_field": t_field,
                    "field": t_field,
                    "section_index": _extract_section_index(t_field),
                    "exact_text": exact,
                    "suggestion_text": sug,
                    "replacement": sug,
                    "reason": badge,
                    "message": badge,
                    "badge_label": badge,
                    "action_label": "🪄 Áp dụng gợi ý AI",
                    "source": "DEEP_AI",
                })
                existing_keys.add((t_field, exact))
                if len(verified_deep_issues) >= 4:
                    break

    merged_audit = dict(base_audit)
    merged_audit["issues"] = list(base_audit.get("issues") or []) + verified_deep_issues

    # Build ready-to-apply optimized_draft (deterministic CPU fixes + verified DEEP_AI patches)
    optimized_draft, fixes_applied = apply_deterministic_audit_fixes(
        title=title,
        summary_bullets=clean_bullets,
        sections=clean_sections,
        court_tip=clean_tip,
        cta_label=clean_cta_label,
        cta_url=safe_cta,
        audit=merged_audit,
    )
    optimized_draft["sport_type"] = norm_sport
    optimized_draft["category"] = norm_cat
    optimized_draft["sapo"] = "\n".join(optimized_draft.get("summary_bullets") or [])

    return {
        "audit": merged_audit,
        "optimized_draft": optimized_draft,
        "used_ollama": used_ollama,
        "ai_model_used": target_model if used_ollama else "deterministic-cpu-auditor",
        "deep_issues_count": len(verified_deep_issues),
        "deterministic_fixes_applied": fixes_applied,
    }


_SINGLE_SECTION_SYSTEM_PROMPT = """Bạn là Biên Tập Viên Thể Thao của Tạp chí SPORTY (100% tiếng Việt chuẩn Google News).
NHIỆM VỤ: Viết mới hoặc biên tập lại DUY NHẤT 1 mục H2 (`heading` + `body`) theo yêu cầu của Admin.
QUY TẮC BẮT BUỘC:
1. Viết tiếng Việt chuẩn dấu 100%, không sai chính tả, không ký tự ngoại lai, không giọng chatbot đặt sân, không link http/https ngoài.
2. Mỗi đoạn văn trong `body` PHẢI ngắn gọn (< 110 từ), phân tách đoạn bằng hai dấu xuống dòng `\\n\\n`, mỗi câu mạch lạc <= 36 từ.
3. TUYỆT ĐỐI bảo toàn 100% số liệu trong DỮ KIỆN KHÓA (LOCKED FACTS); không tự bịa số tiền, %, ngày tháng hay mã voucher mới.
4. Lồng ghép tự nhiên từ khóa SEO chính (nếu có) 1-2 lần.
CHỈ trả về DUY NHẤT một JSON object hợp lệ (không markdown):
{
  "heading": "Tiêu đề mục H2 súc tích, hấp dẫn",
  "body": "Đoạn 1 ngắn gọn (< 110 từ)...\\n\\nĐoạn 2 ngắn gọn (< 110 từ)..."
}"""


async def rewrite_single_section_with_ollama(
    *,
    prompt: str,
    sport_type: str = "Bóng đá",
    category: str = "Cẩm nang kỹ thuật",
    current_section_heading: str = "",
    current_section_body: str = "",
    focus_keyword: Optional[str] = None,
    locked_facts: str = "",
    tone: str = "magazine",
    article_title: str = "",
    topic_intent: Optional[str] = None,
    editorial_angle: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Viết lại duy nhất 1 mục H2 (`target_scope="SINGLE_SECTION"`) qua Local Ollama
    (`sporty-editorial-writer:latest`, khóa GPU lịch sự `_article_gen_lock`, 0% Internet ngoài,
    KHÔNG chạm vào ảnh bìa bài viết).
    """
    norm_sport = normalize_sport_type(sport_type) if sport_type else "Thể thao chung"
    norm_cat = normalize_category(category) if category else "Cẩm nang kỹ thuật"
    clean_prompt = _clean_text(prompt)
    cur_h = _clean_text(current_section_heading)
    cur_b = str(current_section_body or "").replace("\r\n", "\n").strip()
    clean_focus = _clean_text(focus_keyword) if focus_keyword else ""
    facts_list = _parse_facts_input(locked_facts)

    assert_internal_only_url(str(getattr(ollama_client, "base_url", "")))
    target_model, keep_alive = await local_article_generator._resolve_editorial_model(None)

    tone_note = {
        "magazine": "Văn phong Tạp chí Thể thao chuyên nghiệp, sắc nét, khách quan.",
        "hype": "Văn phong sôi động, giàu năng lượng cộng đồng nhưng chuẩn báo chí, không phóng đại.",
        "beginner": "Văn phong Cẩm nang gần gũi, dễ hiểu, hướng dẫn thực hành rõ từng bước.",
    }.get(str(tone or "magazine").strip().lower(), "Văn phong Tạp chí Thể thao chuyên nghiệp, chuẩn Google News.")

    lines: List[str] = [
        f"BỘ MÔN: {norm_sport} | CHUYÊN MỤC: {norm_cat}",
        f"GIỌNG VĂN: {tone_note}",
    ]
    _rw_intent = str(topic_intent or "").strip().upper()
    if _rw_intent == "CLUB_STORY":
        lines.append("ĐỊNH HƯỚNG: Chân dung & Câu chuyện CLB / Cảm nhận thể thao (tập trung bản sắc, ký ức và cảm xúc; không ép bài tập hay thuật ngữ chiến thuật khô cứng).")
    elif _rw_intent == "GENERAL_EDITORIAL":
        lines.append("ĐỊNH HƯỚNG: Bài viết tự do / Tổng hợp chuyên đề (viết tự nhiên theo đúng chủ đề, không ép thuật ngữ kỹ thuật hay giáo án luyện tập).")
    if editorial_angle and str(editorial_angle).strip():
        lines.append(f"GÓC VIẾT / TRỌNG TÂM NGƯỜI DÙNG CHỌN: {_clean_text(editorial_angle)}")
    if article_title:
        lines.append(f"TIÊU ĐỀ BÀI BÁO: {_clean_text(article_title)}")
    if clean_focus:
        lines.append(f"TỪ KHÓA SEO CHÍNH: {clean_focus}")
    if clean_prompt:
        lines.append(f"YÊU CẦU BIÊN TẬP TỪ ADMIN: {clean_prompt}")
    if cur_h:
        lines.append(f"TIÊU ĐỀ MỤC H2 HIỆN TẠI: {cur_h}")
    if cur_b:
        lines.append(f"NỘI DUNG MỤC H2 HIỆN TẠI:\n{cur_b[:1400]}")
    if facts_list:
        lines.append("\nDỮ KIỆN KHÓA BẮT BUỘC TUÂN THỦ (LOCKED FACTS):")
        for f_item in facts_list:
            lines.append(f"- {f_item}")
    lines.append("\nHãy biên tập lại mục H2 trên thành 2 đoạn văn ngắn gọn (< 110 từ mỗi đoạn, ngăn bằng \\n\\n) và trả về JSON.")

    raw_json = None
    async with _article_gen_lock:
        try:
            raw_json = await ollama_client.generate_json(
                prompt="\n".join(lines),
                system_prompt=_SINGLE_SECTION_SYSTEM_PROMPT,
                temperature=0.35,
                num_ctx=2048,
                num_predict=640,
                repeat_penalty=1.15,
                timeout_override=55.0,
                model_override=target_model,
                keep_alive=keep_alive,
            )
        except Exception as exc:
            logger.warning("[GoogleNewsAuditor] SINGLE_SECTION Ollama warning: %s", exc)
            raw_json = None

    used_ollama = False
    out_heading = cur_h or clean_prompt[:90] or f"Điểm nhấn chuyên môn {norm_sport}"
    out_body = cur_b

    if isinstance(raw_json, dict):
        cand_h = _clean_text(raw_json.get("heading") or raw_json.get("title") or "")
        cand_b_raw = str(raw_json.get("body") or raw_json.get("content") or "").replace("\r\n", "\n").strip()
        paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", cand_b_raw) if p.strip()]
        cand_b = "\n\n".join(paras)
        if cand_b and len(cand_b.split()) >= 15 and not _EXTERNAL_URL_RE.search(cand_b) and not _CJK_REGEX.search(cand_b):
            out_heading = cand_h or out_heading
            out_body = cand_b
            used_ollama = True

    if not out_body:
        fact_sentence = " ".join(facts_list[:2]) if facts_list else f"Nội dung chuyên sâu xoay quanh {clean_prompt or norm_sport}."
        kw_note = f" với trọng tâm {clean_focus}" if clean_focus else ""
        out_body = (
            f"{fact_sentence} Đây là góc nhìn thực tế dành cho cộng đồng người chơi {norm_sport}{kw_note} tại SPORTY.\n\n"
            f"Người chơi có thể áp dụng ngay các nguyên tắc này trong buổi tập hàng tuần để nâng cao phong độ ổn định và duy trì tinh thần thi đấu tích cực."
        )

    # Guarantee zero typos & zero >120w paragraphs in rewritten section
    sec_audit = audit_article_fast_cpu(
        title=article_title or out_heading,
        sport_type=norm_sport,
        category=norm_cat,
        sections=[{"heading": out_heading, "body": out_body}],
        locked_facts=locked_facts,
        focus_keyword=clean_focus or None,
        topic_intent=topic_intent,
    )
    fixed_sec, _ = apply_deterministic_audit_fixes(
        title=article_title or out_heading,
        summary_bullets=[],
        sections=[{"heading": out_heading, "body": out_body}],
        court_tip="",
        cta_url="/fields",
        audit=sec_audit,
    )
    final_section = fixed_sec["sections"][0] if fixed_sec["sections"] else {"heading": out_heading, "body": out_body}

    return {
        "section": final_section,
        "used_ollama": used_ollama,
        "ai_model_used": target_model if used_ollama else "deterministic-section-fallback",
    }
