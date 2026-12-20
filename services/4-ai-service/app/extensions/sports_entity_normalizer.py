"""
SPORTY - Offline Sports Entity KB Normalizer, SEO Plan Extractor & Internal CTA Sync
File: services/4-ai-service/app/extensions/sports_entity_normalizer.py

100% Pure Local CPU (< 5ms, 0% GPU VRAM, 0% External Internet):
- Re-exports `INTERNAL_ALLOWED_HOSTS` & `assert_internal_only_url(url)` firewall.
- Exports `get_default_cta_for_sport(sport_type)` with exact `/fields?sport=...` query params
  matching `frontend/src/pages/FieldList.jsx` for all 5 SPORTY sports + general fallback.
- Loads static local KB `services/4-ai-service/data/sports_entities_kb.json`.
- Provides `normalize_prompt_and_extract_seo_plan(...)`:
  * Exact alias/typo & `difflib.SequenceMatcher` (>= 0.84 for Latin terms >= 6 chars) entity
    correction with Vietnamese common-word safelist (zero corruption of valid Vietnamese words).
  * Extracts accurate `effective_focus_keyword` from prompt or explicit focus keyword (NEVER
    falling back to dropdown `sport_type` when prompt already has a topic).
  * Infers `inferred_sport_type` across all 5 SPORTY sports.
  * Classifies 4 offline `editorial_mode` values:
    `USER_FACT_DRIVEN`, `INTERNAL_MATCHDAY_TODAY`, `TACTICAL_ENTITY_ANALYSIS`,
    `EVERGREEN_SKILL_AND_TOPIC`.
"""

from __future__ import annotations

import difflib
import json
import logging
import re
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import parse_qs, unquote, urlsplit

from app.extensions.internal_event_harvester import (
    INTERNAL_ALLOWED_HOSTS,
    assert_internal_only_url,
    normalize_sport_type,
)

logger = logging.getLogger("sporty_entity_normalizer")

SERVICE_ROOT = Path(__file__).resolve().parents[2]
SPORTS_ENTITIES_KB_PATH = SERVICE_ROOT / "data" / "sports_entities_kb.json"

# Exact 1-to-1 parity with `frontend/src/pages/FieldList.jsx` (`searchParams.get('sport')` ->
# `normalizeSportKey` -> `mapSportParamToCategoryId`: football->soccer, badminton->badminton,
# tennis->tennis, basketball->basketball, pickleball->pickleball).
DEFAULT_SPORT_CTA_MAP: Dict[str, Dict[str, str]] = {
    "Bóng đá": {
        "cta_label": "Đặt sân Bóng đá SPORTY ngay",
        "cta_url": "/fields?sport=football",
    },
    "Cầu lông": {
        "cta_label": "Đặt sân Cầu lông SPORTY ngay",
        "cta_url": "/fields?sport=badminton",
    },
    "Pickleball": {
        "cta_label": "Đặt sân Pickleball SPORTY ngay",
        "cta_url": "/fields?sport=pickleball",
    },
    "Tennis": {
        "cta_label": "Đặt sân Tennis SPORTY ngay",
        "cta_url": "/fields?sport=tennis",
    },
    "Bóng rổ": {
        "cta_label": "Đặt sân Bóng rổ SPORTY ngay",
        "cta_url": "/fields?sport=basketball",
    },
    "Thể thao chung": {
        "cta_label": "Khám phá & đặt sân thể thao SPORTY",
        "cta_url": "/fields",
    },
}

EDITORIAL_MODE_USER_FACT = "USER_FACT_DRIVEN"
EDITORIAL_MODE_TODAY = "INTERNAL_MATCHDAY_TODAY"
EDITORIAL_MODE_TACTICAL = "TACTICAL_ENTITY_ANALYSIS"
EDITORIAL_MODE_EVERGREEN = "EVERGREEN_SKILL_AND_TOPIC"

INTENT_MATCH_ANALYSIS = "MATCH_ANALYSIS"
INTENT_DAILY_ROUNDUP = "DAILY_ROUNDUP"
INTENT_SKILL_OR_GEAR_GUIDE = "SKILL_OR_GEAR_GUIDE"
INTENT_EVENT_OR_PROMO = "EVENT_OR_PROMO"

_GENERIC_SPORT_NAMES_NO_ACC: frozenset[str] = frozenset({
    "bong da", "cau long", "pickleball", "tennis", "bong ro", "the thao chung",
    "football", "soccer", "badminton", "basketball",
})

_EVENT_PROMO_CUE_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"giai\s+dau|khai\s+truong|uu\s+dai|khuyen\s+mai|voucher|giam\s+gia|"
    r"su\s+kien|dang\s+ky|le\s+phi|giai\s+thuong|cup\s+sporty|sporty\s+open|open\s+20\d{2}"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# Valid Vietnamese words (accent-stripped / lowercase) & common English sports/editorial words
# that MUST NEVER be fuzzy-rewritten by SequenceMatcher.
_FUZZY_SAFELIST: frozenset[str] = frozenset({
    # Common Vietnamese words >= 6 ASCII chars if unaccented
    "chuyen", "truong", "thuong", "phuong", "khuong", "nguoi", "duong", "huong", "luong",
    "cuong", "tuong", "vuong", "xuong", "nhuong", "chuong", "quang", "thang", "trong",
    "khong", "nhung", "chung", "phong", "tranh", "thanh", "nhanh", "chinh", "khanh",
    "chien", "thien", "khien", "nhien", "trien", "quyen", "tuyen", "duyen", "huyen",
    "nghiem", "nghien", "nghiep", "chiem", "chuan", "khoang", "thoang", "hoang",
    "ngang", "nghieng", "thuoc", "truoc", "nguoc", "buoc", "duoc", "nuoc", "cuoc",
    "thiet", "nhiet", "chiến", "chuyển", "trường", "thường", "phường", "người",
    # Common valid English / sports terms >= 6 chars
    "football", "soccer", "badminton", "tennis", "basketball", "pickleball", "futsal",
    "kitchen", "volley", "topspin", "backhand", "forehand", "footwork", "matchday",
    "matchmaking", "tournament", "championship", "champion", "league", "premier",
    "champions", "europa", "bundesliga", "striker", "midfield", "defender", "keeper",
    "goalkeeper", "winger", "pressing", "counter", "tactics", "tactical", "strategy",
    "training", "workout", "warmup", "cooldown", "stretch", "stretching", "recovery",
    "fitness", "cardio", "injury", "prevention", "nutrition", "hydration", "electrolyte",
    "protein", "racket", "racquet", "paddle", "carbon", "graphite", "string", "tension",
    "indoor", "outdoor", "acrylic", "surface", "stadium", "complex", "booking",
    "voucher", "discount", "weekend", "morning", "evening", "tonight", "schedule",
    "player", "players", "double", "doubles", "single", "singles", "rebound",
    "assist", "screen", "switch", "spacing", "crossover", "fadeaway", "dribble",
    "tiebreak", "online", "offline", "local", "sporty", "google", "article", "review",
    "preview", "anfield", "stamford", "emirates", "etihad", "bernabeu", "allianz",
    "trafford", "england", "europe", "vietnam", "madrid", "munich", "london",
    "manchester", "united", "barcelona", "liverpool", "chelsea", "arsenal", "bayern",
    "gegenpressing", "wimbledon", "roland", "garros", "australian", "tottenham",
    "hotspur", "newcastle", "atletico", "borussia", "dortmund", "leverkusen",
    "juventus", "napoli", "germain", "nerazzurri", "rossoneri", "bianconeri",
    "blaugrana", "gunners", "citizens", "magpies", "villans", "parisiens",
})

# Proper Latin club/league/sport words that should be capitalized cleanly in normalized prompts
_PROPER_LATIN_CAP_WORDS: frozenset[str] = frozenset({
    "liverpool", "chelsea", "arsenal", "barcelona", "madrid", "bayern", "munich",
    "manchester", "united", "tottenham", "hotspur", "newcastle", "aston", "villa",
    "atletico", "borussia", "dortmund", "bayer", "leverkusen", "inter", "milan",
    "juventus", "napoli", "paris", "germain", "premier", "champions", "europa",
    "bundesliga", "pickleball", "tennis", "badminton", "wimbledon", "topspin",
    "gegenpressing", "futsal",
})

# Temporal cues for INTERNAL_MATCHDAY_TODAY (matched on accent-stripped lowercase prompt)
_TODAY_TEMPORAL_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"hom\s+nay|toi\s+nay|dem\s+nay|sang\s+nay|chieu\s+nay|trua\s+nay|"
    r"cuoi\s+tuan\s+nay|tuan\s+nay|ngay\s+hom\s+nay|lich\s+(?:thi\s+dau|da|san|choi)\s+hom\s+nay|"
    r"keo\s+hom\s+nay|cap\s+keo\s+hom\s+nay|ra\s+san\s+hom\s+nay"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# Matchup pattern ("A vs B", "A đấu với B", "A đối đầu B")
_MATCHUP_RE = re.compile(
    r"\b([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,28}?)\s+(?:vs\.?|v\.s\.?|đấu\s+với|đối\s+đầu|chạm\s+trán)\s+([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,28})\b",
    re.IGNORECASE,
)
_YEAR_SEASON_TOKEN_RE = re.compile(
    r"\b(?:(?:asian\s+cup|world\s+cup|asean\s+cup|aff\s+cup|sea\s+games|euro|v-league|champions\s+league|premier\s+league)\s+20[2-3]\d(?:/\d{2,4})?|20[2-3]\d(?:\s*[-/]\s*(?:20)?[2-3]\d)?)\b",
    re.IGNORECASE,
)
_SUBJECTIVE_FAN_STORY_FILLER_RE = re.compile(
    r"(?:\b(?:đội\s+bóng|doi\s+bong|clb|câu\s+lạc\s+bộ|cau\s+lac\s+bo|đội\s+tuyển|doi\s+tuyen|niềm\s+tự\s+hào|niem\s+tu\s+hao)\s+"
    r"(?:mà\s+|ma\s+)?(?:tôi|toi)\s+(?:yêu(?:\s+thích)?|yeu(?:\s+thich)?|mến|men|thích|thich|thần\s+tượng|than\s+tuong)|"
    r"\b(?:đội\s+bóng|doi\s+bong|clb|câu\s+lạc\s+bộ|cau\s+lac\s+bo)\s+(?:yêu\s+thích|yeu\s+thich)(?:\s+(?:của\s+tôi|cua\s+toi))?|"
    r"\b(?:mãi|mai)\s+(?:yêu|yeu|tự\s+hào|tu\s+hao|trong\s+tim)|"
    r"\b(?:tôi|toi)\s+(?:yêu|yeu|mến|men|thích|thich)\b)",
    re.IGNORECASE,
)


def strip_subjective_fan_story_filler(text: str, *, anchor_entity: Optional[str] = None) -> str:
    """Strip first-person fan story filler when an anchor club/team entity remains intact."""
    clean = _clean_spaces(text).strip(" :–-,.")
    if not clean or not _SUBJECTIVE_FAN_STORY_FILLER_RE.search(clean):
        return clean
    candidate = _clean_spaces(_SUBJECTIVE_FAN_STORY_FILLER_RE.sub(" ", clean)).strip(" :–-,.")
    if not candidate:
        return clean
    if anchor_entity:
        anchor_fold = _strip_accents_lower(anchor_entity)
        if anchor_fold and anchor_fold not in _strip_accents_lower(candidate):
            return clean
    return candidate

# Leading editorial instruction prefixes stripped when extracting core SEO focus keyword (longest-first)
_LEADING_COMMAND_PREFIXES: Tuple[re.Pattern[str], ...] = (
    re.compile(r"^(?:hãy\s+)?viết\s+(?:một\s+)?bài\s+(?:phóng\s+sự\s+)?(?:báo\s+)?(?:thể\s+thao\s+)?(?:chuẩn\s+google\s+news\s+)?(?:chuyên\s+sâu\s+)?(?:ngắn\s+)?(?:về|cho|với\s+chủ\s+đề)\s+", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?viết\s+(?:một\s+)?bài\s+(?:báo\s+|viết\s+)?(?:phân\s+tích|nhận\s+định|tóm\s+tắt|hướng\s+dẫn|chia\s+sẻ|tổng\s+hợp|cẩm\s+nang|giới\s+thiệu)\s+(?:chi\s+tiết\s+)?(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?(?:viết\s+bài\s+báo|viết\s+bài|soạn\s+bài|tạo\s+bài\s+viết|lập\s+bài\s+viết|cho\s+tôi\s+bài\s+viết|giúp\s+tôi\s+viết\s+bài)\s+(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?tóm\s+tắt\s+(?:chi\s+tiết\s+)?diễn\s+biến\s+trận\s+đấu\s+(?:giữa\s+|của\s+|về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?tóm\s+tắt\s+(?:chi\s+tiết\s+)?diễn\s+biến\s+trận\s+(?:giữa\s+|của\s+|về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?tóm\s+tắt\s+(?:chi\s+tiết\s+)?diễn\s+biến\s+(?:giữa\s+|của\s+|về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?tóm\s+tắt\s+(?:chi\s+tiết\s+)?trận\s+(?:đấu\s+)?(?:giữa\s+|của\s+|về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?tóm\s+tắt\s+(?:chi\s+tiết\s+)?(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?(?:nhận\s+định|phân\s+tích|bình\s+luận)\s+(?:chi\s+tiết\s+|chuyên\s+sâu\s+)?trận\s+(?:đấu\s+)?(?:giữa\s+|của\s+|về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?(?:phân\s+tích|nhận\s+định|tổng\s+hợp|cập\s+nhật|giới\s+thiệu)\s+(?:chi\s+tiết\s+|chuyên\s+sâu\s+)?(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?chia\s+sẻ\s+(?:kinh\s+nghiệm|bí\s+quyết|chi\s+tiết)\s+(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?chia\s+sẻ\s+(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:hãy\s+)?hướng\s+dẫn\s+(?:chi\s+tiết\s+|cách\s+)?(?:về\s+)?", re.IGNORECASE),
    re.compile(r"^(?:cho\s+(?:tôi|mình)\s+hỏi\s+|xin\s+hỏi\s+|làm\s+sao\s+(?:để\s+)?|làm\s+thế\s+nào\s+(?:để\s+)?|cách\s+nào\s+(?:để\s+)?|bằng\s+cách\s+nào\s+(?:để\s+)?)", re.IGNORECASE),
)

_TRAILING_FILLER_WORDS: frozenset[str] = frozenset({
    "và", "của", "với", "cho", "về", "tại", "ở", "trong", "trên", "từ", "đến",
    "để", "khi", "nếu", "mà", "nhưng", "hoặc", "hay", "là", "các", "những", "một",
    "không", "có", "bị", "được", "theo", "cùng", "nhằm", "giúp", "nêu", "tổng", "ngày",
})

# Concrete user-fact detectors (money, %, explicit dates, times, voucher codes, match scorelines)
_FACT_MONEY_RE = re.compile(
    r"(?<!\d)(?:\d{1,3}(?:[.,]\d{3})+\s*(?:vnđ|vnd|đồng|đ)|\d+(?:[.,]\d+)?\s*(?:triệu|trieu|tr|nghìn|ngàn|k)(?:\s*(?:vnđ|vnd|đồng|đ))?)(?![a-zA-ZÀ-ỹ])",
    re.IGNORECASE,
)
_FACT_PCT_RE = re.compile(r"(?<!\d)\d+(?:[.,]\d+)?\s*%")
_FACT_DATE_RE = re.compile(r"(?<!\d)(\d{1,2})/(\d{1,2})(?:/(\d{2,4}))?(?!\d)")
_FACT_TIME_RE = re.compile(r"(?<!\d)(\d{1,2})\s*(?::|h)\s*(\d{2})(?!\d)", re.IGNORECASE)
_FACT_VOUCHER_RE = re.compile(r"\b(?=[A-Z0-9]{5,16}\b)(?=[A-Z0-9]*[A-Z]{2,})(?=[A-Z0-9]*\d{1,})[A-Z0-9]+\b")
_FACT_SCORE_RE = re.compile(r"(?<![/\d:-])\b(\d{1,2})\s*[-–]\s*(\d{1,2})\b(?![/\d:-])")
_SAFE_ACRONYMS_FACTS: frozenset[str] = frozenset({
    "SPORTY", "BWF", "FIBA", "FIFA", "UEFA", "ATP", "WTA", "ITF", "NBA", "VBA", "NVZ", "ELO", "DUPR",
    "3U", "4U", "5U", "3X3", "5X5", "5V5", "7V7", "11V11", "U17", "U19", "U21", "U23", "H2", "H3",
})

# Explicit sport keyword indicators (accent-stripped)
_SPORT_INDICATORS: Tuple[Tuple[str, Tuple[str, ...]], ...] = (
    ("Pickleball", ("pickleball", "picklebal", "pickeball", "pikleball", "pickelball", "dink", "non-volley", "non volley", "kitchen", "third shot", "two-bounce", "paddle", "dupr")),
    ("Cầu lông", ("cau long", "badminton", "badmiton", "bwf", "dap cau", "phong cau", "cang cuoc", "vot cau long", "tham pvc", "tham san bwf")),
    ("Tennis", ("tennis", "tenis", "quan vot", "topspin", "grand slam", "wimbledon", "roland garros", "us open", "australian open", "serve & volley", "serve and volley", "tie-break", "tiebreak", "baseline", "atp")),
    ("Bóng rổ", ("bong ro", "basketball", "basketbal", "pick and roll", "pick & roll", "fiba", "nba", "rebound", "layup", "nem 3 diem", "3x3", "5x5", "shot clock")),
    ("Bóng đá", ("bong da", "da bong", "da banh", "bong phui", "da phui", "san co nhan tao", "football", "soccer", "futsal", "san 7", "san 5", "san phui", "co nhan tao", "gegenpressing", "viet vi", "dinh tf", "premier league", "premiere league", "primier league", "champions league", "europa league", "la liga", "serie a", "bundesliga", "v-league", "vleague", "asean cup")),
)

_QUAN_VOT_NON_TENNIS_RAW_RE = re.compile(
    r"(?:b[ảa]o\s+qu[ảa]n|qu[ảa]n\s+v[ợơ]t|c[áa]n\s+v[ợơ]t|b[ọo]c\s+v[ợơ]t|v[ệe]\s+sinh\s+v[ợơ]t|qu[ấa]n\s+c[áa]n\s+v[ợơ]t)",
    re.IGNORECASE,
)
_QUAN_VOT_FOLLOWING_RACKET_SPORT_RE = re.compile(
    r"\bquan\s+vot\s+(?:pickleball|picklebal|pickeball|cau\s+long|badminton|bong\s+ban|squash)\b",
    re.IGNORECASE,
)


def is_valid_quan_vot_tennis_context(raw_text: str, start: int = 0, end: Optional[int] = None) -> bool:
    """Reject 'quan vot' homonyms when raw text refers to racket care ('bảo quản vợt pickleball/cầu lông')."""
    raw_nfc = unicodedata.normalize("NFC", str(raw_text or ""))
    no_acc = _strip_accents_lower(raw_nfc)
    if end is None:
        m = re.search(r"\bquan\s+vot\b", no_acc)
        if not m:
            return False
        start, end = m.start(), m.end()
    win_raw = raw_nfc[max(0, start - 16):min(len(raw_nfc), end + 28)]
    win_no = no_acc[max(0, start - 16):min(len(no_acc), end + 28)]
    if _QUAN_VOT_NON_TENNIS_RAW_RE.search(win_raw):
        return False
    if _QUAN_VOT_FOLLOWING_RACKET_SPORT_RE.search(win_no):
        return False
    return True

_SPORT_INDICATORS_RE: Tuple[Tuple[str, re.Pattern[str]], ...] = tuple(
    (
        sp,
        re.compile(rf"(?<![a-z0-9])(?:{'|'.join(re.escape(h) for h in sorted(hints, key=len, reverse=True))})(?![a-z0-9])"),
    )
    for sp, hints in _SPORT_INDICATORS
)

# Module-level cached KB & compiled lookup indices
_KB_CACHE: Optional[List[Dict[str, Any]]] = None
_KB_INDEX_CACHE: Optional[Dict[str, Any]] = None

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


def _clean_spaces(text: str) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def get_default_cta_for_sport(sport_type: Optional[str]) -> Dict[str, str]:
    """
    Trả về cặp CTA mặc định (`{cta_label, cta_url}`) đồng bộ 1-1 với bộ lọc `?sport=` của
    `frontend/src/pages/FieldList.jsx` cho cả 5 bộ môn SPORTY và `Thể thao chung`.
    """
    canon = normalize_sport_type(sport_type)
    entry = DEFAULT_SPORT_CTA_MAP.get(canon) or DEFAULT_SPORT_CTA_MAP["Thể thao chung"]
    return {
        "cta_label": entry["cta_label"],
        "cta_url": entry["cta_url"],
    }


def detect_sport_in_cta_url(cta_url: Optional[str]) -> Optional[str]:
    """Phát hiện bộ môn cụ thể được nêu trong `cta_url` (hỗ trợ cả `?sport=football` lẫn `?sport=B%C3%B3ng%20%C4%91%C3%A1`)."""
    raw = str(cta_url or "").strip()
    if not raw:
        return None
    try:
        parsed = urlsplit(raw)
        qs = parse_qs(parsed.query)
        sport_vals = qs.get("sport") or qs.get("type") or []
        for sv in sport_vals:
            decoded = unquote(sv).strip()
            norm = normalize_sport_type(decoded)
            if norm != "Thể thao chung":
                return norm
        # Also inspect path segment e.g. `/fields/soccer` or `/fields/badminton`
        path_low = unquote(parsed.path or "").lower()
        for part in path_low.split("/"):
            if part in ("soccer", "football", "badminton", "pickleball", "tennis", "basketball"):
                norm = normalize_sport_type(part)
                if norm != "Thể thao chung":
                    return norm
    except Exception:
        return None
    return None


def detect_sport_in_cta_label(cta_label: Optional[str]) -> Optional[str]:
    """Phát hiện bộ môn cụ thể được nêu trong `cta_label` (VD: 'Đặt sân Pickleball SPORTY ngay' -> 'Pickleball')."""
    raw = str(cta_label or "").strip()
    if not raw:
        return None
    norm = normalize_sport_type(raw)
    return norm if norm != "Thể thao chung" else None


_AMBIGUOUS_SHORT_ALIASES: frozenset[str] = frozenset({"mu", "m.u", "m.u.", "mc"})

_MU_RAW_TOKEN_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])(?:m\.u|mu)(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)
_MC_RAW_TOKEN_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])mc(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)
_DT_NU_VN_RAW_TOKEN_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ0-9])(?:(?:đội\s+tuyển|doi\s+tuyen|tuyển|tuyen|đt|dt)\s+(?:(?:bóng\s+đá|bong\s+da)\s+)?(?:nữ|nu)\s+(?:(?:bóng\s+đá|bong\s+da)\s+)?(?:việt\s+nam|viet\s+nam|vn)|đt\s*nữ\s*(?:việt\s+nam|vn))(?![A-Za-zÀ-ỹ0-9])",
    re.IGNORECASE,
)
_U23_VN_RAW_TOKEN_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ0-9])(?:(?:đội\s+tuyển|doi\s+tuyen|tuyển|tuyen|đt|dt)\s+)?u23\s+(?:bóng\s+đá\s+|bong\s+da\s+)?(?:việt\s+nam|viet\s+nam|vn)(?![A-Za-zÀ-ỹ0-9])",
    re.IGNORECASE,
)
_U22_VN_RAW_TOKEN_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ0-9])(?:(?:đội\s+tuyển|doi\s+tuyen|tuyển|tuyen|đt|dt)\s+)?u22\s+(?:bóng\s+đá\s+|bong\s+da\s+)?(?:việt\s+nam|viet\s+nam|vn)(?![A-Za-zÀ-ỹ0-9])",
    re.IGNORECASE,
)
_DTVN_RAW_TOKEN_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ0-9])(?:đtvn|dtvn|(?:đội\s+tuyển|doi\s+tuyen|tuyển|tuyen|đt|dt)\s+(?:bóng\s+đá\s+|bong\s+da\s+)?(?:việt\s+nam|viet\s+nam|vn))(?![A-Za-zÀ-ỹ0-9])",
    re.IGNORECASE,
)
_PSG_RAW_TOKEN_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])psg(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)
_BARCA_RAW_TOKEN_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])bar[cç]a(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)

_MU_FOOT_TECH_FOLLOW_RE = re.compile(
    r"\bm\.?u\s+(?:ban\s+chan|chinh\s+dien|chan|ngoai|trong|giay|tay|rua|cung|mem|bao\s+hiem|luoi\s+trai|noi|the\s+thao|chong\s+nang)\b",
    re.IGNORECASE,
)
_MU_FOOT_TECH_PRECEDE_FOLD_RE = re.compile(
    r"\b(?:sut|dut\s+diem|chich|vay|phat|xuong|chinh\s+dien|tiep\s+xuc|cham(?:\s+bong)?|chiec|cai)\s+m\.?u\b",
    re.IGNORECASE,
)
# Distinguish "bằng/phần/lòng mu" (instep) from valid club phrases like "bảng MU" or "phán MU"
_MU_FOOT_TECH_PRECEDE_RAW_RE = re.compile(
    r"(?<![A-Za-zÀ-ỹ0-9])(?:b[ằa]ng|ph[ầa]n|l[òo]ng|đ[áa]\s+b[ằa]ng|s[úu]t\s+b[ằa]ng)\s+m\.?u(?![A-Za-zÀ-ỹ0-9])",
    re.IGNORECASE,
)
_MU_WINDOW_INSTEP_RE = re.compile(
    r"\b(?:ban\s+chan|mu\s+ban\s+chan|sut\s+mu|mu\s+chinh\s+dien|xuong\s+mu|mu\s+chan|phan\s+mu|long\s+mu|chinh\s+dien\s+mu|khoa\s+co\s+chan|chan\s+tru)\b",
    re.IGNORECASE,
)
_ALL_CAPS_TECH_GUARD_RE = re.compile(
    r"\b(?:ky\s+thuat|sut|ban\s+chan|co\s+chan|chan\s+tru|dut\s+diem|cua\s+long|dat\s+long|bao\s+hiem)\b",
    re.IGNORECASE,
)
_MC_NON_CLUB_CTX_RE = re.compile(
    r"\b(?:mc\s+(?:su\s+kien|dan\s+chuong\s+trinh|khai\s+mac|chuong\s+trinh|tiec|gala|le\s+trao\s+giai|hoi\s+truong|chuyen\s+nghiep)|(?:lam|thue|tuyen|vai\s+tro)\s+mc)\b",
    re.IGNORECASE,
)
_REAL_NON_CLUB_RE = re.compile(r"\breal\s+(?:time|estate|life)\b", re.IGNORECASE)
_VILLA_NON_CLUB_RE = re.compile(r"\b(?:biet\s+thu|resort|khach\s+san)\s+villa\b", re.IGNORECASE)

_CLUB_CONTEXT_CUES_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"doi\s+bong|clb|cau\s+lac\s+bo|quy\s+do|man\s+do|man\s+xanh|old\s+trafford|etihad|"
    r"ngoai\s+hang|premier|champions|europa|c1|c2|fa\s+cup|carabao|la\s+liga|serie\s+a|bundesliga|ligue\s+1|"
    r"hlv|huan\s+luyen\s+vien|cau\s+thu|doi\s+hinh|so\s+do|chien\s+thuat|loi\s+choi|ban\s+sac|phong\s+do|"
    r"pressing|phan\s+cong|chuyen\s+trang\s+thai|tuyen\s+giua|hang\s+thu|hang\s+cong|"
    r"tien\s+dao|tien\s+ve|hau\s+ve|thu\s+mon|mua\s+giai|vong\s+dau|vong|tran\s+dau|tran|"
    r"doi\s+dau|cham\s+tran|so\s+tai|dai\s+chien|nhan\s+dinh|phan\s+tich|binh\s+luan|du\s+doan|"
    r"yeu\s+thich|toi\s+yeu|chung\s+ta\s+yeu|co\s+vu|ham\s+mo|yeu\s+men|fan|co\s+dong\s+vien|"
    r"lich\s+thi\s+dau|lich\s+da|bang\s+xep\s+hang|bxh|xep\s+thu|dung\s+thu|"
    r"ket\s+qua|ti\s+so|ty\s+so|gap\s+ai|da\s+voi|dau\s+voi|vs\.?|thang|thua|hoa|"
    r"chuyen\s+nhuong|chan\s+thuong|vo\s+dich|top\s+\d+|cup|"
    r"arsenal|liverpool|chelsea|tottenham|newcastle|aston\s+villa|manchester|real\s+madrid|barcelona|bayern|psg"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

_CLUB_INTENTS_FOR_MU: frozenset[str] = frozenset({
    "TACTICAL_PREVIEW", "MATCH_RECAP", "NEXT_FIXTURE", "LAST_RESULT",
    "FIXTURE_LIST", "STANDINGS", "HEAD_TO_HEAD", "INJURY_NEWS",
    "TRANSFER_NEWS", "PLAYER_FORM",
})


def is_mu_foot_technique_context(
    text: str,
    start: Optional[int] = None,
    end: Optional[int] = None,
) -> bool:
    """
    Trả về True nếu `"mu"` trong `text` (hoặc tại khoảng `[start:end]`) nằm cạnh thuật ngữ
    kỹ thuật đá bóng bằng mu bàn chân / giải phẫu / mũ nón (tuyệt đối KHÔNG phải Manchester United).
    """
    raw = unicodedata.normalize("NFC", str(text or ""))
    if not raw:
        return False
    if start is not None and end is not None:
        win_raw = raw[max(0, start - 32):min(len(raw), end + 32)]
    else:
        win_raw = raw
    win_fold = _strip_accents_lower(win_raw)
    if (
        _MU_FOOT_TECH_FOLLOW_RE.search(win_fold)
        or _MU_FOOT_TECH_PRECEDE_FOLD_RE.search(win_fold)
        or _MU_FOOT_TECH_PRECEDE_RAW_RE.search(win_raw)
        or _MU_WINDOW_INSTEP_RE.search(win_fold)
    ):
        return True
    if start is None or end is None:
        # Full-text check when no specific span is passed
        full_fold = _strip_accents_lower(raw)
        if _MU_WINDOW_INSTEP_RE.search(full_fold):
            return True
    return False


def is_mu_club_context(
    raw_text: str,
    start: int,
    end: int,
    *,
    sport_type: Optional[str] = None,
    intent: Optional[str] = None,
    entities: Optional[Sequence[str]] = None,
) -> bool:
    """
    Kiểm tra an toàn ngữ cảnh cho `"MU"` / `"Mu"` / `"mu"` / `"M.U"`:
    - Chặn cứng nếu sát cạnh từ khóa mu bàn chân / sút mu / xương mu / phần mu / lòng mu / chính diện mu / mũ.
    - Chấp nhận `"MU"`/`"M.U"` viết hoa (trừ câu toàn chữ hoa mang nghĩa kỹ thuật sút mu),
      và chấp nhận `"Mu"`/`"mu"` khi có ngữ cảnh CLB/bóng đá/người hâm mộ (`đội bóng`, `tôi yêu`, `vs`, ...).
    """
    raw = unicodedata.normalize("NFC", str(raw_text or ""))
    if not raw or start < 0 or end > len(raw):
        return False
    if is_mu_foot_technique_context(raw, start, end):
        return False

    tok = raw[start:end]
    full_fold = _strip_accents_lower(raw)

    # Guard against whole-prompt ALL CAPS technique strings without explicit club context
    if raw.isupper() and _ALL_CAPS_TECH_GUARD_RE.search(full_fold) and not _CLUB_CONTEXT_CUES_RE.search(full_fold):
        return False

    if tok == "MU" or "." in tok:
        return True

    ent_folds = {_strip_accents_lower(str(e)) for e in (entities or []) if str(e).strip()}
    if "manchester united" in ent_folds:
        return True
    if intent and str(intent).strip().upper() in _CLUB_INTENTS_FOR_MU:
        return True
    if _CLUB_CONTEXT_CUES_RE.search(full_fold):
        return True
    return False


def is_mc_club_context(
    raw_text: str,
    start: int,
    end: int,
    *,
    sport_type: Optional[str] = None,
    intent: Optional[str] = None,
    entities: Optional[Sequence[str]] = None,
) -> bool:
    """Kiểm tra ngữ cảnh `"MC"` / `"mc"` -> Manchester City (loại trừ MC dẫn chương trình / sự kiện)."""
    raw = unicodedata.normalize("NFC", str(raw_text or ""))
    if not raw or start < 0 or end > len(raw):
        return False
    win_raw = raw[max(0, start - 28):min(len(raw), end + 32)]
    if _MC_NON_CLUB_CTX_RE.search(_strip_accents_lower(win_raw)):
        return False
    tok = raw[start:end]
    if tok == "MC" and not raw.isupper():
        return True
    ent_folds = {_strip_accents_lower(str(e)) for e in (entities or []) if str(e).strip()}
    if "manchester city" in ent_folds:
        return True
    if intent and str(intent).strip().upper() in _CLUB_INTENTS_FOR_MU:
        return True
    return bool(_CLUB_CONTEXT_CUES_RE.search(_strip_accents_lower(raw)))


_STATIC_SHORTHAND_SPECS: Tuple[Tuple[re.Pattern[str], str], ...] = (
    (_DT_NU_VN_RAW_TOKEN_RE, "Đội tuyển nữ Việt Nam"),
    (_U23_VN_RAW_TOKEN_RE, "U23 Việt Nam"),
    (_U22_VN_RAW_TOKEN_RE, "U22 Việt Nam"),
    (_DTVN_RAW_TOKEN_RE, "Đội tuyển Việt Nam"),
    (_BARCA_RAW_TOKEN_RE, "Barcelona"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])(?:man\s+utd|manutd|man\s+united|man\s+đỏ)(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "Manchester United"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])(?:man\s+city|mancity|man\s+xanh)(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "Manchester City"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])v\.?\s*league(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "V-League"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])grandslam(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "Grand Slam"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])dropshot(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "Drop Shot"),
    (re.compile(r"(?<![A-Za-zÀ-ỹ0-9])serve\s+and\s+volley(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE), "Serve & Volley"),
)


def expand_contextual_club_shorthands(
    text: str,
    *,
    sport_type: Optional[str] = None,
    intent: Optional[str] = None,
    entities: Optional[Sequence[str]] = None,
) -> str:
    """
    Mở rộng viết tắt phổ biến của fan Việt Nam thành tên CLB/đội tuyển chuẩn trong prompt/truy vấn
    một cách an toàn theo ngữ cảnh (KHÔNG ghi vào `typo_corrections` vì đây là alias hợp lệ):
    - `MU`/`Mu`/`mu`/`M.U` -> `Manchester United` (chỉ khi vượt qua strict homonym guard)
    - `MC`/`Mc`/`mc` -> `Manchester City` (chỉ khi không phải MC sự kiện)
    - `Barca`/`Barça` -> `Barcelona`, `PSG` -> `Paris Saint-Germain`, `ĐTVN` -> `Đội tuyển Việt Nam`
    """
    out = unicodedata.normalize("NFC", str(text or "")).strip()
    if not out:
        return ""

    def _skip_parenthetical_dup(s: str, start: int, canon: str) -> bool:
        before = s[max(0, start - len(canon) - 4):start].lower()
        return canon.lower() in before and before.rstrip().endswith(("(", "[", "-", "/"))

    # 1. Context-checked MU -> Manchester United
    def _sub_mu(m: re.Match[str]) -> str:
        s = m.string
        if _skip_parenthetical_dup(s, m.start(), "Manchester United"):
            return m.group(0)
        if is_mu_club_context(s, m.start(), m.end(), sport_type=sport_type, intent=intent, entities=entities):
            return "Manchester United"
        return m.group(0)

    out = _MU_RAW_TOKEN_RE.sub(_sub_mu, out)

    # 2. Context-checked MC -> Manchester City
    def _sub_mc(m: re.Match[str]) -> str:
        s = m.string
        if _skip_parenthetical_dup(s, m.start(), "Manchester City"):
            return m.group(0)
        if is_mc_club_context(s, m.start(), m.end(), sport_type=sport_type, intent=intent, entities=entities):
            return "Manchester City"
        return m.group(0)

    out = _MC_RAW_TOKEN_RE.sub(_sub_mc, out)

    # 3. PSG -> Paris Saint-Germain (avoid parenthetical duplicate)
    def _sub_psg(m: re.Match[str]) -> str:
        s = m.string
        if _skip_parenthetical_dup(s, m.start(), "Paris Saint-Germain"):
            return m.group(0)
        tok = m.group(0)
        if tok.isupper() or _CLUB_CONTEXT_CUES_RE.search(_strip_accents_lower(s)) or (
            intent and str(intent).strip().upper() in _CLUB_INTENTS_FOR_MU
        ) or len(s.split()) <= 8:
            return "Paris Saint-Germain"
        return tok

    out = _PSG_RAW_TOKEN_RE.sub(_sub_psg, out)

    # 4. Unambiguous Vietnamese fan shorthands (ĐTVN, Barca, Man Utd, Man City...)
    for pat, canon in _STATIC_SHORTHAND_SPECS:
        def _sub_static(m: re.Match[str], target: str = canon) -> str:
            if _skip_parenthetical_dup(m.string, m.start(), target):
                return m.group(0)
            return target
        out = pat.sub(_sub_static, out)

    return _clean_spaces(out)


def load_sports_entities_kb(force_reload: bool = False) -> List[Dict[str, Any]]:
    """Đọc và cache tĩnh kho tri thức thực thể thể thao `data/sports_entities_kb.json` trên CPU (< 1ms cached)."""
    global _KB_CACHE, _KB_INDEX_CACHE
    if _KB_CACHE is not None and not force_reload:
        return _KB_CACHE

    if not SPORTS_ENTITIES_KB_PATH.is_file():
        logger.warning("[SportsEntityNormalizer] KB file not found: %s", SPORTS_ENTITIES_KB_PATH)
        _KB_CACHE = []
        _KB_INDEX_CACHE = None
        return _KB_CACHE

    try:
        raw_obj = json.loads(SPORTS_ENTITIES_KB_PATH.read_text(encoding="utf-8"))
        if isinstance(raw_obj, dict) and isinstance(raw_obj.get("entities"), list):
            entities = [e for e in raw_obj["entities"] if isinstance(e, dict) and e.get("canonical_name")]
        elif isinstance(raw_obj, list):
            entities = [e for e in raw_obj if isinstance(e, dict) and e.get("canonical_name")]
        else:
            entities = []
    except Exception as exc:
        logger.error("[SportsEntityNormalizer] Failed to parse KB JSON: %s", exc)
        entities = []

    _KB_CACHE = entities
    _KB_INDEX_CACHE = None
    return _KB_CACHE


def _build_kb_indices() -> Dict[str, Any]:
    global _KB_INDEX_CACHE
    if _KB_INDEX_CACHE is not None:
        return _KB_INDEX_CACHE

    entities = load_sports_entities_kb()
    # 1. strict_typo_map: genuine misspellings -> (canonical_name, entity)
    # 2. prompt_replace_map: typos + Latin short aliases (like barca/mancity/manutd/livepool/picklebal) -> (canonical_name, entity)
    # 3. alias_lookup: all aliases & canonical names (accent-stripped lower) -> entity (for entity detection)
    # 4. latin_canon_words: single-word Latin canonical names & proper tokens >= 6 chars -> (canonical_word, canonical_name, entity, is_single_word)
    strict_typo_map: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    prompt_replace_map: Dict[str, Tuple[str, Dict[str, Any]]] = {}
    alias_lookup: Dict[str, Dict[str, Any]] = {}
    latin_canon_words: Dict[str, Tuple[str, str, Dict[str, Any]]] = {}
    single_word_latin_canon: Dict[str, Tuple[str, str, Dict[str, Any]]] = {}
    proper_latin_cap_map: Dict[str, str] = {}
    canonical_vocab: Set[str] = set()

    # Prompt-level club/sport shorthand aliases that expand cleanly without being flagged as typos
    _PROMPT_SHORTHAND_REPLACE: Set[str] = set()

    for ent in entities:
        canon = str(ent.get("canonical_name") or "").strip()
        if not canon:
            continue
        canon_low = unicodedata.normalize("NFC", canon).lower()
        canon_no = _strip_accents_lower(canon)
        alias_lookup[canon_no] = ent

        # Valid aliases MUST NEVER be flagged as spelling typos
        valid_aliases_raw = [str(x).strip() for x in (ent.get("valid_aliases") or []) if str(x).strip()]
        valid_alias_set: Set[str] = {unicodedata.normalize("NFC", va).lower() for va in valid_aliases_raw}
        for va in valid_aliases_raw:
            va_no = _strip_accents_lower(va)
            if va_no not in _AMBIGUOUS_SHORT_ALIASES:
                alias_lookup[va_no] = ent
            for tok in re.findall(r"[A-Za-zÀ-ỹ0-9]+(?:-[A-Za-zÀ-ỹ0-9]+)*", va):
                if tok.isalpha():
                    canonical_vocab.add(tok.lower())

        # Record canonical tokens for whitelist, proper capitalization & Latin fuzzy matching
        canon_tokens = re.findall(r"[A-Za-zÀ-ỹ0-9]+(?:-[A-Za-zÀ-ỹ0-9]+)*", canon)
        is_single_word_ascii = (len(canon_tokens) == 1 and canon.isascii() and canon.isalpha())
        for tok in canon_tokens:
            canonical_vocab.add(tok.lower())
            if tok.isascii() and tok.isalpha():
                if tok[0].isupper() and tok.lower() in _PROPER_LATIN_CAP_WORDS:
                    proper_latin_cap_map[tok.lower()] = tok
                if len(tok) >= 6:
                    latin_canon_words[tok.lower()] = (tok, canon, ent)
                    if is_single_word_ascii:
                        single_word_latin_canon[tok.lower()] = (tok, canon, ent)
        for lsi in ent.get("lsi_keywords") or []:
            for tok in re.findall(r"[A-Za-zÀ-ỹ0-9]+(?:-[A-Za-zÀ-ỹ0-9]+)*", str(lsi)):
                if tok.isascii() and tok.isalpha():
                    canonical_vocab.add(tok.lower())

        # Strict typos from BOTH Stage 1/3 `typo_variants` AND legacy `strict_typos`
        # (used in BOTH prompt normalization AND auditor SPELLING errors; skip valid_aliases)
        strict_list: List[str] = []
        for field_key in ("typo_variants", "strict_typos"):
            for x in (ent.get(field_key) or []):
                xs = str(x).strip()
                if xs and xs not in strict_list:
                    strict_list.append(xs)
        for typo in strict_list:
            t_low = unicodedata.normalize("NFC", typo).lower()
            if t_low != canon_low and t_low not in valid_alias_set:
                strict_typo_map[t_low] = (canon, ent)
                prompt_replace_map[t_low] = (canon, ent)
                alias_lookup[_strip_accents_lower(typo)] = ent

        # All aliases_and_typos (for entity matching + selective prompt normalization; skip valid_aliases from typo map)
        for alias in (ent.get("aliases_and_typos") or []):
            a_str = str(alias).strip()
            if not a_str:
                continue
            a_low = unicodedata.normalize("NFC", a_str).lower()
            a_no = _strip_accents_lower(a_str)
            if a_no not in _AMBIGUOUS_SHORT_ALIASES:
                alias_lookup[a_no] = ent

            if a_low == canon_low:
                continue
            if a_low in _PROMPT_SHORTHAND_REPLACE:
                prompt_replace_map.setdefault(a_low, (canon, ent))
            if a_low in valid_alias_set:
                continue
            # Auto-classify ASCII spelling distortions near canonical name as typos too
            if a_str.isascii() and canon.isascii() and len(a_low) >= 5:
                sim = difflib.SequenceMatcher(None, a_low, canon_low).ratio()
                if sim >= 0.76 and a_low not in _FUZZY_SAFELIST:
                    strict_typo_map.setdefault(a_low, (canon, ent))
                    prompt_replace_map.setdefault(a_low, (canon, ent))

    # Compile single-pass regexes (longest keys first)
    def _compile_map_regex(keys: Sequence[str]) -> Optional[re.Pattern[str]]:
        if not keys:
            return None
        ordered = sorted(keys, key=lambda k: (-len(k), k))
        parts = [re.escape(k).replace(r"\ ", r"\s+") for k in ordered]
        return re.compile(rf"(?<![\wÀ-ỹ])(?:{'|'.join(parts)})(?![\wÀ-ỹ])", re.IGNORECASE)

    _KB_INDEX_CACHE = {
        "strict_typo_map": strict_typo_map,
        "strict_typo_re": _compile_map_regex(list(strict_typo_map.keys())),
        "prompt_replace_map": prompt_replace_map,
        "prompt_replace_re": _compile_map_regex(list(prompt_replace_map.keys())),
        "alias_lookup": alias_lookup,
        "alias_re": _compile_map_regex(list(alias_lookup.keys())),
        "latin_canon_words": latin_canon_words,
        "single_word_latin_canon": single_word_latin_canon,
        "proper_latin_cap_map": proper_latin_cap_map,
        "canonical_vocab": frozenset(canonical_vocab),
    }
    return _KB_INDEX_CACHE


def get_kb_strict_typo_map() -> Dict[str, str]:
    """Trả về từ điển lỗi chính tả thực thể thể thao (`wrong_lower -> canonical_name`) từ KB tĩnh."""
    idx = _build_kb_indices()
    return {k: v[0] for k, v in idx["strict_typo_map"].items()}


def get_kb_canonical_vocab() -> frozenset[str]:
    """Trả về tập từ vựng chuẩn (club/league/technique Latin terms) để whitelist trong Spell Auditor."""
    return _build_kb_indices()["canonical_vocab"]


def get_kb_latin_canonical_words() -> Dict[str, Tuple[str, str]]:
    """Trả về ánh xạ `word_lower -> (canonical_word, canonical_entity_name)` cho kiểm tra gần đúng."""
    idx = _build_kb_indices()
    return {k: (v[0], v[1]) for k, v in idx["latin_canon_words"].items()}


def _apply_entity_corrections(text: str, *, include_shorthands: bool = True) -> Tuple[str, List[Dict[str, str]]]:
    """
    Chuẩn hóa chính tả tên CLB, giải đấu, thuật ngữ thể thao trong chuỗi đầu vào (100% CPU < 2ms):
    1. Khớp từ điển `typo_variants` / `strict_typos` / `aliases_and_typos` từ `sports_entities_kb.json`
       (bỏ qua `valid_aliases` khỏi lỗi chính tả).
    2. Khớp mờ `difflib.SequenceMatcher` (`0.86 <= ratio < 1.0`) cho từ Latin không dấu `>= 6` ký tự
       so với `canonical_name` đơn từ (kèm safelist tiếng Việt).
    3. Chuẩn hóa viết hoa đúng cho tên riêng CLB/giải đấu khi khớp không phân biệt hoa/thường.
    """
    raw = unicodedata.normalize("NFC", str(text or "")).strip()
    if not raw:
        return "", []

    idx = _build_kb_indices()
    rep_map = idx["prompt_replace_map"] if include_shorthands else idx["strict_typo_map"]
    rep_re = idx["prompt_replace_re"] if include_shorthands else idx["strict_typo_re"]
    single_latin = idx["single_word_latin_canon"]
    latin_words = idx["latin_canon_words"]
    proper_cap_map = idx["proper_latin_cap_map"]

    corrections: List[Dict[str, str]] = []
    seen_corr: Set[Tuple[str, str]] = set()

    def _record(frm: str, to: str, canon_name: str) -> None:
        key = (frm.lower(), to.lower())
        if frm != to and key not in seen_corr:
            seen_corr.add(key)
            corrections.append({
                "original": frm,
                "corrected": to,
                "from": frm,
                "to": to,
                "canonical_name": canon_name,
            })

    # Pass 1: Dictionary exact typo/alias replacement (longest-first)
    out = raw
    if rep_re is not None:
        def _sub_dict(m: re.Match[str]) -> str:
            matched = m.group(0)
            norm_k = re.sub(r"\s+", " ", matched.lower()).strip()
            entry = rep_map.get(norm_k)
            if not entry:
                return matched
            canon_name = entry[0]
            if norm_k == "quan vot" and not is_valid_quan_vot_tennis_context(out, m.start(), m.end()):
                return matched
            # Preserve Vietnamese lowercase sentence style for common unaccented sport typos when mid-sentence
            # unless canonical is a proper Latin/brand name (Liverpool, Pickleball, Premier League, etc.)
            if not canon_name.isascii() and matched.islower() and m.start() > 0:
                target = canon_name.lower()
            else:
                target = canon_name
            _record(matched, target, canon_name)
            return target

        out = rep_re.sub(_sub_dict, out)

    # Pass 2: Proper-noun capitalization & Fuzzy SequenceMatcher (0.86 <= ratio < 1.0)
    # for non-accented Latin tokens >= 6 chars vs single-word canonical_name (strict Vietnamese safelist!)
    if latin_words or proper_cap_map:
        fuzzy_targets = single_latin or latin_words

        def _sub_fuzzy(m: re.Match[str]) -> str:
            tok = m.group(0)
            if not (tok.isascii() and tok.isalpha()):
                return tok
            tok_low = tok.lower()
            # Exact lowercase match for a proper Latin club/league/sport name (e.g. "arsenal" -> "Arsenal")
            if tok_low in proper_cap_map:
                canon_cap = proper_cap_map[tok_low]
                if tok != canon_cap and tok.islower():
                    return canon_cap
                return tok

            if len(tok) < 6 or tok_low in _FUZZY_SAFELIST or tok_low in latin_words:
                return tok

            best_ratio = 0.0
            best_target: Optional[Tuple[str, str]] = None
            for cand_low, (canon_word, canon_name, _) in fuzzy_targets.items():
                if abs(len(cand_low) - len(tok_low)) > 2:
                    continue
                ratio = difflib.SequenceMatcher(None, tok_low, cand_low).ratio()
                if ratio > best_ratio:
                    best_ratio = ratio
                    best_target = (canon_word, canon_name)

            if best_target is not None and 0.86 <= best_ratio < 1.0:
                canon_word, canon_name = best_target
                _record(tok, canon_word, canon_name)
                return canon_word
            return tok

        out = re.sub(r"\b[A-Za-z]{4,}\b", _sub_fuzzy, out)

    if include_shorthands:
        out = expand_contextual_club_shorthands(out)

    return _clean_spaces(out), corrections


def _match_kb_entities(text: str) -> List[Dict[str, Any]]:
    """Tìm tất cả thực thể KB khớp trong văn bản đã chuẩn hóa (ưu tiên thứ tự xuất hiện, không trùng)."""
    if not text:
        return []
    idx = _build_kb_indices()
    alias_re = idx["alias_re"]
    alias_lookup = idx["alias_lookup"]
    if alias_re is None:
        return []

    raw_nfc = unicodedata.normalize("NFC", str(text))
    no_acc = _strip_accents_lower(raw_nfc)
    hits: List[Tuple[int, Dict[str, Any]]] = []
    seen_canon: Set[str] = set()

    def _add_hit(pos: int, ent: Optional[Dict[str, Any]]) -> None:
        if not ent:
            return
        cname = str(ent.get("canonical_name") or "")
        if cname and cname not in seen_canon:
            seen_canon.add(cname)
            hits.append((pos, ent))

    for m in alias_re.finditer(no_acc):
        key = re.sub(r"\s+", " ", m.group(0).lower()).strip()
        if key == "quan vot" and not is_valid_quan_vot_tennis_context(raw_nfc, m.start(), m.end()):
            continue
        if key == "real" and _REAL_NON_CLUB_RE.search(no_acc[max(0, m.start() - 2):m.end() + 10]):
            continue
        if key == "villa" and _VILLA_NON_CLUB_RE.search(no_acc[max(0, m.start() - 14):m.end() + 4]):
            continue
        _add_hit(m.start(), alias_lookup.get(key))

    # Context-guarded short club shorthands (MU, MC) when caller passes unexpanded text
    if "Manchester United" not in seen_canon:
        for m_mu in _MU_RAW_TOKEN_RE.finditer(raw_nfc):
            if is_mu_club_context(raw_nfc, m_mu.start(), m_mu.end()):
                _add_hit(m_mu.start(), alias_lookup.get("manchester united"))
                break
    if "Manchester City" not in seen_canon:
        for m_mc in _MC_RAW_TOKEN_RE.finditer(raw_nfc):
            if is_mc_club_context(raw_nfc, m_mc.start(), m_mc.end()):
                _add_hit(m_mc.start(), alias_lookup.get("manchester city"))
                break

    hits.sort(key=lambda pair: pair[0])
    return [ent for _, ent in hits]


def _infer_sport_from_prompt(
    normalized_prompt: str,
    matched_entities: List[Dict[str, Any]],
    fallback_sport_type: Optional[str] = None,
) -> Tuple[str, bool]:
    """
    Suy luận bộ môn chuẩn SPORTY từ thực thể KB và từ khóa trong prompt.
    Trả về `(inferred_sport_type, sport_detected_from_prompt)`.
    """
    # 1. Prioritize specific KB entities (clubs, leagues, techniques, equipment, surfaces, sports)
    sport_votes: Dict[str, int] = {}
    kind_weight = {"club": 4, "league": 4, "technique": 3, "equipment": 3, "tactic": 3, "sport": 2, "health": 0}
    type_weight = {"CLUB": 4, "LEAGUE": 4, "SURFACE": 3, "TECHNIQUE": 3}
    for ent in matched_entities:
        sp = normalize_sport_type(ent.get("sport_type"))
        ek = str(ent.get("entity_kind") or "").lower()
        et = str(ent.get("entity_type") or "").upper()
        w = kind_weight.get(ek, type_weight.get(et, 2))
        if sp != "Thể thao chung" and w > 0:
            sport_votes[sp] = sport_votes.get(sp, 0) + w

    if sport_votes:
        best_sport = max(sport_votes.items(), key=lambda kv: kv[1])[0]
        return best_sport, True

    # 2. Scan explicit Vietnamese/English sport indicators (pre-compiled per sport)
    low_no = _strip_accents_lower(normalized_prompt)
    for canon_sport, pat in _SPORT_INDICATORS_RE:
        for m_ind in pat.finditer(low_no):
            if m_ind.group(0) == "quan vot" and not is_valid_quan_vot_tennis_context(normalized_prompt, m_ind.start(), m_ind.end()):
                continue
            return canon_sport, True

    # 3. Fallback to caller-provided sport_type dropdown if valid
    if fallback_sport_type and str(fallback_sport_type).strip():
        return normalize_sport_type(fallback_sport_type), False
    return "Thể thao chung", False


def _extract_auto_locked_facts(normalized_prompt: str) -> List[str]:
    """
    Trích xuất các sự kiện / con số cụ thể do Admin cung cấp trực tiếp trong prompt
    (tỷ số trận đấu, tiền VNĐ, phần trăm %, ngày dd/mm, khung giờ HH:MM, mã voucher).
    Bỏ qua các thuật ngữ kỹ thuật chung như 'sân 7 người', '3x3', '16mm', '4U'.
    """
    text = str(normalized_prompt or "").strip()
    if not text:
        return []

    facts: List[str] = []
    seen: Set[str] = set()

    def _add(item: str) -> None:
        clean = _clean_spaces(item)
        if clean and clean.lower() not in seen:
            seen.add(clean.lower())
            facts.append(clean)

    # 1. Monetary amounts
    for m in _FACT_MONEY_RE.finditer(text):
        _add(f"Mức tiền / giải thưởng theo yêu cầu: {m.group(0).strip()}")

    # 2. Percentages
    for m in _FACT_PCT_RE.finditer(text):
        _add(f"Tỷ lệ ưu đãi / số liệu: {m.group(0).strip()}")

    # 3. Explicit dates (dd/mm or dd/mm/yyyy), skipping fractions like 3/4
    for m in _FACT_DATE_RE.finditer(text):
        d_i, m_i, y_s = int(m.group(1)), int(m.group(2)), m.group(3)
        if not (1 <= d_i <= 31 and 1 <= m_i <= 12):
            continue
        if not y_s and d_i <= 10 and m_i <= 10:
            before = _strip_accents_lower(text[max(0, m.start() - 12):m.start()])
            if "ngay" not in before and "hom" not in before:
                continue
        _add(f"Mốc thời gian / ngày diễn ra: {m.group(0).strip()}")

    # 4. Explicit clock times (19:00, 18h30)
    for m in _FACT_TIME_RE.finditer(text):
        hh, mm = int(m.group(1)), int(m.group(2))
        if 0 <= hh <= 23 and 0 <= mm <= 59:
            _add(f"Khung giờ cụ thể: {hh:02d}:{mm:02d}")

    # 5. Voucher codes (uppercase alpha+digit >= 5 chars, excluding sports acronyms)
    for m in _FACT_VOUCHER_RE.finditer(text):
        code = m.group(0).strip()
        if code in _SAFE_ACRONYMS_FACTS or re.fullmatch(r"[A-Z]{1,2}\d{1,2}", code):
            continue
        _add(f"Mã ưu đãi / voucher: {code}")

    # 6. Concrete match scorelines (e.g. "2-1", "3-0", "21-18") excluding ranges like "5-7 phút" or "2-3-1"
    score_skip_after = ("phut", "gio", "ngay", "tuan", "thang", "nam", "nguoi", "doi", "buoc", "tu", "cm", "mm", "kg", "m ", "lbs", "h")
    score_skip_before = ("so do", "tu", "khoang", "tam", "san", "gom", "nhom")
    for m in _FACT_SCORE_RE.finditer(text):
        a, b = int(m.group(1)), int(m.group(2))
        if not (0 <= a <= 30 and 0 <= b <= 30):
            continue
        before = _strip_accents_lower(text[max(0, m.start() - 18):m.start()]).rstrip()
        after = _strip_accents_lower(text[m.end():min(len(text), m.end() + 18)]).lstrip()
        if any(after.startswith(tok) for tok in score_skip_after):
            continue
        if any(before.endswith(tok) for tok in score_skip_before):
            continue
        # Ensure it's not part of a 3-number tactical formation like 2-3-1 or 4-3-3
        if m.end() < len(text) and text[m.end()] in ("-", "–"):
            continue
        if m.start() > 0 and text[m.start() - 1] in ("-", "–"):
            continue
        score_hint_ctx = _strip_accents_lower(text[max(0, m.start() - 32):min(len(text), m.end() + 32)])
        if any(h in score_hint_ctx for h in ("ty so", "ti so", "thang", "thua", "hoa", "vs", "chung cuoc", "ket qua", "set", "van")) or a > b or a == 0 or b == 0:
            _add(f"Tỷ số trận đấu: {m.group(0).strip()}")

    return facts


def _extract_focus_keyword_from_prompt(
    normalized_prompt: str,
    matched_entities: List[Dict[str, Any]],
    explicit_focus_keyword: Optional[str] = None,
    sport_type: Optional[str] = None,
) -> str:
    """
    Trích xuất `effective_focus_keyword` chuẩn SEO từ Prompt hoặc `explicit_focus_keyword`:
    - Nếu Admin cung cấp `explicit_focus_keyword`: chuẩn hóa chính tả & dùng trực tiếp,
      TRỪ KHI giá trị đó chỉ trùng tên bộ môn chung chung (`"Bóng đá"`, `"Pickleball"`, ...)
      trong khi `normalized_prompt` đã có chủ đề cụ thể hơn!
    - Nếu prompt không có động từ ra lệnh và <= 6 từ: giữ nguyên toàn bộ `normalized_prompt`
      (VD: "Liverpool vs Chelsea", "bóng đá hôm nay", "cách chọn vợt cầu lông").
    - Nếu dài hơn hoặc có động từ ra lệnh ("hãy viết bài", "tóm tắt diễn biến trận đấu của",
      "nhận định trận", "phân tích trận", "hướng dẫn cách"...):
      bóc bỏ tiền tố lệnh và trích cụm chủ đề cốt lõi 2–6 từ (không bao giờ rơi về tên
      dropdown bộ môn chung chung khi prompt đã có chủ đề!).
    """
    core = _clean_spaces(normalized_prompt).strip(" \"'“”.,;:!?-")
    if explicit_focus_keyword and str(explicit_focus_keyword).strip():
        norm_explicit, _ = _apply_entity_corrections(str(explicit_focus_keyword).strip(), include_shorthands=True)
        if norm_explicit and not is_mu_foot_technique_context(normalized_prompt):
            ent_names = [str(e.get("canonical_name")) for e in matched_entities if e.get("canonical_name")]
            norm_explicit = expand_contextual_club_shorthands(norm_explicit, sport_type=sport_type, entities=ent_names)
        if norm_explicit:
            exp_no = _strip_accents_lower(norm_explicit)
            sport_no = _strip_accents_lower(sport_type or "")
            core_no = _strip_accents_lower(core)
            is_merely_sport_name = (
                exp_no in _GENERIC_SPORT_NAMES_NO_ACC
                or (sport_no and exp_no == sport_no)
            )
            prompt_has_real_topic = bool(core and core_no != exp_no and (len(core.split()) >= 2 or len(matched_entities) >= 1))
            if not (is_merely_sport_name and prompt_has_real_topic):
                return norm_explicit

    if not core:
        return ""

    # Strip leading editorial command verbs iteratively
    stripped = core
    for _ in range(3):
        changed = False
        for pat in _LEADING_COMMAND_PREFIXES:
            m = pat.match(stripped)
            if m and len(stripped[m.end():].strip()) >= 4:
                stripped = stripped[m.end():].strip(" :–-,.")
                changed = True
                break
        if not changed:
            break

    # Explicit club/league matchup ("Liverpool vs Chelsea ...") always yields the clean "A vs B" focus keyword
    club_names = [
        str(e.get("canonical_name"))
        for e in matched_entities
        if str(e.get("entity_type") or "").upper() in ("CLUB", "LEAGUE")
        or str(e.get("entity_kind") or "").lower() in ("club", "league")
    ]
    club_only_names = [
        str(e.get("canonical_name"))
        for e in matched_entities
        if str(e.get("entity_type") or "").upper() == "CLUB"
        or str(e.get("entity_kind") or "").lower() == "club"
    ]
    m_matchup = _MATCHUP_RE.search(stripped)
    if m_matchup:
        if len(club_names) >= 2:
            return f"{club_names[0]} vs {club_names[1]}"

    if len(club_names) == 1:
        stripped = strip_subjective_fan_story_filler(stripped, anchor_entity=club_names[0])

    words = stripped.split()
    if len(words) <= 6:
        return stripped

    if m_matchup:
        side_a = _clean_spaces(m_matchup.group(1)).split()[-2:]
        side_b = _clean_spaces(m_matchup.group(2)).split()[:2]
        cand_vs = f"{' '.join(side_a)} vs {' '.join(side_b)}"
        if 3 <= len(cand_vs.split()) <= 6:
            return cand_vs

    # Split on clause punctuation / secondary modifiers to isolate the lead topic clause
    lead_clause = re.split(
        r"[,;:|–—]|(?:\s+(?:nêu\s+bật|tập\s+trung|kèm\s+theo|với\s+tổng|tổng\s+giải\s+thưởng|từ\s+ngày|ngày\s+\d|nhằm|giúp\s+người)\s+)",
        stripped,
        maxsplit=1,
        flags=re.IGNORECASE,
    )[0].strip()
    lead_words = lead_clause.split()
    max_lead = 7 if not club_names else 6
    if 2 <= len(lead_words) <= max_lead:
        while len(lead_words) > 2 and lead_words[-1].lower() in _TRAILING_FILLER_WORDS:
            lead_words.pop()
        return " ".join(lead_words)

    # For 7+ word topic phrases: retain primary club + year/season BEFORE collapsing club + league pairs
    entity_pairs = [
        str(e.get("canonical_name"))
        for e in matched_entities
        if str(e.get("entity_type") or "").upper() in ("CLUB", "LEAGUE")
        or str(e.get("entity_kind") or "").lower() in ("club", "league")
    ]
    m_yr_stripped = _YEAR_SEASON_TOKEN_RE.search(stripped)
    if m_yr_stripped and len(club_only_names) == 1:
        yr_only_m = re.search(r"20[2-3]\d(?:\s*[-/]\s*(?:20)?[2-3]\d)?", m_yr_stripped.group(0))
        yr_tok = _clean_spaces(yr_only_m.group(0) if yr_only_m else m_yr_stripped.group(0))
        ent_words = club_only_names[0].split()
        yr_words = yr_tok.split()
        if yr_words and len(ent_words) + len(yr_words) <= 7:
            return " ".join(ent_words + yr_words)

    if len(entity_pairs) >= 2:
        joined_pair = f"{entity_pairs[0]} {entity_pairs[1]}"
        if 2 <= len(joined_pair.split()) <= 6:
            return joined_pair

    _compound_head_pairs: frozenset[Tuple[str, str]] = frozenset({
        ("vuon", "len"), ("the", "gioi"), ("hoc", "duong"), ("viet", "nam"),
        ("phong", "trao"), ("truyen", "cam"), ("cam", "hung"), ("bong", "da"),
        ("cau", "long"), ("bong", "ro"), ("the", "thao"), ("hien", "nay"),
        ("buoi", "sang"), ("phat", "trien"), ("quoc", "te"), ("tinh", "than"),
        ("ban", "sac"), ("ky", "thuat"), ("chien", "thuat"), ("lich", "su"),
        ("bong", "phui"), ("da", "bong"), ("trai", "tay"), ("thuan", "tay"),
        ("cu", "danh"), ("dung", "cach"), ("cai", "thien"), ("buoi", "toi"),
    })
    _dangling_aux_tails: frozenset[str] = frozenset({
        "se", "la", "dang", "van", "sap", "can", "phai", "nen", "vi", "de",
        "rat", "qua", "tai", "ve", "cua", "cho", "voi", "va", "ma", "nhung",
        "duoc", "nhieu", "hon", "cung", "trong", "tren", "truoc", "sau", "khi",
    })

    base_words = lead_words if len(lead_words) >= 2 else words
    selected = list(base_words[:6])
    # Extend clean multi-word topic clauses containing "trước và sau khi <subject>" up to 8-9 words without dangling tail
    if (
        len(base_words) > 6
        and (
            _strip_accents_lower(selected[-1]) in ("truoc", "sau", "khi", "va", "cua", "trong", "cho", "da", "bong", "tay")
            or _strip_accents_lower(selected[-2]) in ("truoc", "sau", "khi", "va")
        )
    ):
        for w in base_words[6:10]:
            selected.append(w)
            wf = _strip_accents_lower(w)
            if wf in ("phui", "toi", "ngay", "tap", "dau", "san", "nam"):
                break
        if (
            len(selected) > 8
            and _strip_accents_lower(selected[2]) == "truoc"
            and _strip_accents_lower(selected[3]) == "va"
            and _strip_accents_lower(selected[4]) == "sau"
        ):
            # Condense "dinh dưỡng trước và sau khi đá bóng phủi" (9w) -> "dinh dưỡng khi đá bóng phủi" (6w, clean & accurate)
            selected = list(selected[:2]) + list(selected[5:])
        while len(selected) > 4 and _strip_accents_lower(selected[-1]) in ("buoi", "trong", "tai", "cua", "va", "khi"):
            selected.pop()
        # Keep open technique/health focus keywords concise (<= 8 words) by omitting optional location preposition "trong"
        if len(selected) > 8:
            compact_prep = [w for w in selected if _strip_accents_lower(w) != "trong"]
            if 5 <= len(compact_prep) <= 8:
                selected = compact_prep
    elif len(base_words) > 6 and selected[-1].lower() in ("chuẩn", "trình", "đối", "phối", "chuyển", "kiểm", "phòng"):
        selected.pop()

    # Prevent clipping inside 2-syllable Vietnamese compounds or ending on dangling auxiliaries
    while len(selected) > 2:
        if len(selected) < len(base_words):
            tail_pair = (_strip_accents_lower(selected[-1]), _strip_accents_lower(base_words[len(selected)]))
            if tail_pair in _compound_head_pairs:
                if not club_names and len(selected) + 1 <= 7 and (
                    len(selected) + 1 == len(base_words)
                    or (_strip_accents_lower(selected[-1]), _strip_accents_lower(base_words[len(selected)])) == ("the", "gioi")
                ):
                    selected.append(base_words[len(selected)])
                    continue
                selected.pop()
                continue
        if len(selected) > 3 and (
            selected[-1].lower() in _TRAILING_FILLER_WORDS
            or _strip_accents_lower(selected[-1]) in _dangling_aux_tails
        ):
            selected.pop()
            continue
        break

    if len(entity_pairs) == 1:
        primary_ent = entity_pairs[0]
        ent_fold = _strip_accents_lower(primary_ent)
        ent_words = primary_ent.split()
        # Condense "<Team> <Year/Season> <predicate clutter...>" cleanly (e.g. "đội tuyển vn 2027 sẽ vươn lên" -> "Đội tuyển Việt Nam 2027")
        m_yr = _YEAR_SEASON_TOKEN_RE.search(stripped)
        if m_yr:
            yr_tok = _clean_spaces(m_yr.group(0))
            yr_words = yr_tok.split()
            if yr_words and len(ent_words) + len(yr_words) <= 7:
                return " ".join(ent_words + yr_words)

        sel_fold = _strip_accents_lower(" ".join(selected))
        if ent_fold and ent_fold in _strip_accents_lower(stripped) and ent_fold not in sel_fold:
            # Drop connector words ("và", "của", "về", "cho", "tại") before truncation so the entity survives
            compact = [w for w in base_words if _strip_accents_lower(w) not in ("cua", "ve", "cho", "tai")]
            if ent_fold in _strip_accents_lower(" ".join(compact[:6])):
                selected = compact[:6]
            else:
                head_slots = max(1, 6 - len(ent_words))
                head_keep = [w for w in selected[:head_slots] if _strip_accents_lower(w) not in ("va", "cua", "ve", "cho", "tai")]
                selected = (head_keep or selected[:head_slots]) + ent_words
        if m_yr:
            yr_tok = _clean_spaces(m_yr.group(0))
            yr_fold = _strip_accents_lower(yr_tok)
            cur_fold = _strip_accents_lower(" ".join(selected))
            if yr_fold and yr_fold not in cur_fold:
                yr_words = yr_tok.split()
                if len(ent_words) + len(yr_words) <= 6:
                    selected = ent_words + yr_words
                elif len(selected) + len(yr_words) <= 6:
                    selected = list(selected) + yr_words
                else:
                    keep_n = max(1, 6 - len(yr_words))
                    selected = list(selected[:keep_n]) + yr_words
    return " ".join(selected)


def normalize_prompt_and_extract_seo_plan(
    raw_prompt: str,
    sport_type: Optional[str] = None,
    explicit_focus_keyword: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Chuẩn hóa prompt & lập kế hoạch biên tập + SEO 100% CPU (< 5ms, 0% VRAM, 0% Internet):
    Trả về:
    - `raw_prompt`, `normalized_prompt`
    - `typo_corrections`: `[{from, to, canonical_name}]`
    - `effective_focus_keyword`
    - `inferred_sport_type`, `sport_detected_from_prompt`
    - `editorial_mode`: `USER_FACT_DRIVEN | INTERNAL_MATCHDAY_TODAY | TACTICAL_ENTITY_ANALYSIS | EVERGREEN_SKILL_AND_TOPIC`
    - `matched_entities`: list of canonical names
    - `verified_tactical_facts`: list of timeless verified KB facts
    - `lsi_keywords`: list of domain semantic keywords
    - `auto_locked_facts`: list of concrete numbers/facts extracted from prompt
    - `default_cta`: `{cta_label, cta_url}` synced to `inferred_sport_type`
    """
    raw_str = unicodedata.normalize("NFC", str(raw_prompt or "")).strip()
    norm_prompt, prompt_corrections = _apply_entity_corrections(raw_str, include_shorthands=True)

    # Also capture corrections from explicit_focus_keyword if provided
    explicit_corrections: List[Dict[str, str]] = []
    if explicit_focus_keyword and str(explicit_focus_keyword).strip():
        _, explicit_corrections = _apply_entity_corrections(str(explicit_focus_keyword).strip(), include_shorthands=True)

    typo_corrections: List[Dict[str, str]] = list(prompt_corrections)
    seen_pairs = {(c["from"].lower(), c["to"].lower()) for c in typo_corrections}
    for ec in explicit_corrections:
        pk = (ec["from"].lower(), ec["to"].lower())
        if pk not in seen_pairs:
            seen_pairs.add(pk)
            typo_corrections.append(ec)

    matched_entities = _match_kb_entities(f"{norm_prompt} {explicit_focus_keyword or ''}".strip())
    inferred_sport, sport_detected = _infer_sport_from_prompt(
        norm_prompt,
        matched_entities,
        fallback_sport_type=sport_type,
    )

    effective_focus_kw = _extract_focus_keyword_from_prompt(
        norm_prompt,
        matched_entities,
        explicit_focus_keyword=explicit_focus_keyword,
        sport_type=sport_type or inferred_sport,
    )

    # Stage 4 Query Understanding: never keep a raw Vietnamese question as effective_focus_keyword
    extra_query_lsi: List[str] = []
    try:
        from app.extensions.newsroom_query_understanding import (
            detect_vietnamese_question,
            rewrite_prompt_keyword_if_question,
        )

        exp_clean = _clean_spaces(str(explicit_focus_keyword or ""))
        exp_no = _strip_accents_lower(exp_clean)
        sport_no = _strip_accents_lower(sport_type or inferred_sport or "")
        exp_is_non_question_topic = bool(
            exp_clean
            and exp_no not in _GENERIC_SPORT_NAMES_NO_ACC
            and (not sport_no or exp_no != sport_no)
            and not detect_vietnamese_question(exp_clean)
        )
        if not exp_is_non_question_topic:
            rewritten_kw, rewritten_lsi, was_rewritten = rewrite_prompt_keyword_if_question(
                norm_prompt,
                sport_type=inferred_sport if inferred_sport != "Thể thao chung" else sport_type,
                fallback_focus_keyword=effective_focus_kw,
            )
            if was_rewritten and rewritten_kw:
                effective_focus_kw = rewritten_kw
                extra_query_lsi = list(rewritten_lsi or [])
    except Exception:
        pass

    auto_locked_facts = _extract_auto_locked_facts(norm_prompt)

    # Classify 4 offline editorial modes & 4 Stage 1/3 intent_type values
    norm_prompt_no_acc = _strip_accents_lower(norm_prompt)
    has_today_cue = bool(_TODAY_TEMPORAL_RE.search(norm_prompt_no_acc))
    has_event_promo_cue = bool(_EVENT_PROMO_CUE_RE.search(norm_prompt_no_acc))
    has_club_or_league = any(
        str(e.get("entity_type") or "").upper() in ("CLUB", "LEAGUE")
        or str(e.get("entity_kind") or "").lower() in ("club", "league")
        for e in matched_entities
    )
    has_matchup = bool(_MATCHUP_RE.search(norm_prompt))

    if auto_locked_facts:
        editorial_mode = EDITORIAL_MODE_USER_FACT
    elif has_today_cue:
        editorial_mode = EDITORIAL_MODE_TODAY
    elif has_club_or_league or has_matchup:
        editorial_mode = EDITORIAL_MODE_TACTICAL
    else:
        editorial_mode = EDITORIAL_MODE_EVERGREEN

    if has_today_cue:
        intent_type = INTENT_DAILY_ROUNDUP
    elif has_matchup or (has_club_or_league and not has_event_promo_cue and not auto_locked_facts):
        intent_type = INTENT_MATCH_ANALYSIS
    elif auto_locked_facts or has_event_promo_cue:
        intent_type = INTENT_EVENT_OR_PROMO
    else:
        intent_type = INTENT_SKILL_OR_GEAR_GUIDE

    # Aggregate verified tactical facts & LSI keywords from matched entities (plus sport KB fallback)
    verified_tactical_facts: List[str] = []
    lsi_keywords: List[str] = []
    seen_facts: Set[str] = set()
    seen_lsi: Set[str] = set()

    for q_lsi in extra_query_lsi:
        kc = _clean_spaces(str(q_lsi))
        if kc and kc.lower() not in seen_lsi:
            seen_lsi.add(kc.lower())
            lsi_keywords.append(kc)

    def _collect_from_entity(ent: Dict[str, Any]) -> None:
        for f in ent.get("verified_tactical_facts") or []:
            fc = _clean_spaces(str(f))
            if fc and fc.lower() not in seen_facts:
                seen_facts.add(fc.lower())
                verified_tactical_facts.append(fc)
        for kw in ent.get("lsi_keywords") or []:
            kc = _clean_spaces(str(kw))
            if kc and kc.lower() not in seen_lsi:
                seen_lsi.add(kc.lower())
                lsi_keywords.append(kc)

    for ent in matched_entities:
        _collect_from_entity(ent)

    # If no specific entity facts matched, pull sport-level KB baseline facts
    if not verified_tactical_facts and inferred_sport != "Thể thao chung":
        for ent in load_sports_entities_kb():
            if ent.get("canonical_name") == inferred_sport:
                _collect_from_entity(ent)
                break

    capped_facts = verified_tactical_facts[:8]
    return {
        "raw_prompt": raw_str,
        "normalized_prompt": norm_prompt,
        "typo_corrections": typo_corrections,
        "effective_focus_keyword": effective_focus_kw,
        "inferred_sport_type": inferred_sport,
        "sport_detected_from_prompt": sport_detected,
        "editorial_mode": editorial_mode,
        "intent_type": intent_type,
        "matched_entities": [str(e.get("canonical_name")) for e in matched_entities],
        "verified_tactical_facts": capped_facts,
        "entity_facts": list(capped_facts),
        "lsi_keywords": lsi_keywords[:10],
        "auto_locked_facts": auto_locked_facts,
        "default_cta": get_default_cta_for_sport(inferred_sport),
    }


__all__ = [
    "INTERNAL_ALLOWED_HOSTS",
    "DEFAULT_SPORT_CTA_MAP",
    "EDITORIAL_MODE_USER_FACT",
    "EDITORIAL_MODE_TODAY",
    "EDITORIAL_MODE_TACTICAL",
    "EDITORIAL_MODE_EVERGREEN",
    "INTENT_MATCH_ANALYSIS",
    "INTENT_DAILY_ROUNDUP",
    "INTENT_SKILL_OR_GEAR_GUIDE",
    "INTENT_EVENT_OR_PROMO",
    "assert_internal_only_url",
    "get_default_cta_for_sport",
    "detect_sport_in_cta_url",
    "detect_sport_in_cta_label",
    "is_mu_foot_technique_context",
    "is_mu_club_context",
    "is_mc_club_context",
    "expand_contextual_club_shorthands",
    "load_sports_entities_kb",
    "get_kb_strict_typo_map",
    "get_kb_canonical_vocab",
    "get_kb_latin_canonical_words",
    "normalize_prompt_and_extract_seo_plan",
]
