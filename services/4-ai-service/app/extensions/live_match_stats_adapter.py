"""
SPORTY - 3-Tier Offline-Safe Match Telemetry & Fact Adapter (Stage 2/3)
File: services/4-ai-service/app/extensions/live_match_stats_adapter.py

Kiến trúc 3 tầng phân giải dữ kiện trận đấu & ngày thi đấu (0% sao chép bài báo, Air-Gap Safe):
- Tier A (`extract_inline_match_facts_from_text`): 100% CPU Offline (< 2ms)
  * Trích xuất tỷ số, diễn biến bàn thắng/thẻ đỏ theo phút (`Salah 29'`, `Jackson 48'`, `Jones 51'`,
    `45+2'`, `pen`, `OG`, `thẻ đỏ`) và thông số cầm bóng/dứt điểm từ prompt Admin nhập trực tiếp
    (cả tiếng Việt phong trào lẫn CLB quốc tế).
- Tier B (`resolve_internal_sporty_matchday`): 100% Nội bộ SPORTY (tuân thủ `assert_internal_only_url`)
  * Gọi `internal_event_harvester` để lấy giải đấu đang mở, kèo giao lưu Matchmaking và khung giờ sân đẹp hôm nay.
- Tier C (`fetch_espn_match_telemetry` / `sanitize_espn_scoreboard_payload`): Pure-Scalar JSON Telemetry (Online-Optional)
  * CHỈ kích hoạt khi `os.getenv("SPORTY_OFFLINE_ONLY", "0") != "1"`, bộ môn `Bóng đá`,
    `topic_intent` thuộc `("MATCH_RECAP", "TACTICAL_PREVIEW", "DAILY_MATCHDAY")` và Tier A không có tỷ số.
  * Đọc duy nhất JSON cấu trúc từ `site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard` & `/summary`
    với timeout cứng 2.5s, RAM cache 30 phút.
  * Strict Scalar Telemetry Sanitizer: trích xuất DUY NHẤT các trường vô hướng & danh từ sự kiện,
    tước bỏ 100% URL ngoài, logo/ảnh ngoài và văn xuôi mô tả.
  * Zero-Crash Offline Fallback: bắt trọn mọi lỗi mạng/DNS/socket và trả về `None` trong < 50ms (0 ngoại lệ).
"""

from __future__ import annotations

import datetime
import logging
import os
import re
import ssl
import time
import unicodedata
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx
try:
    import httpcore  # noqa: F401  # pre-import so first air-gapped AsyncClient fallback stays < 10ms
except Exception:
    pass

from app.extensions.internal_event_harvester import (
    internal_event_harvester,
    normalize_sport_type,
)

logger = logging.getLogger("sporty_live_match_stats_adapter")

VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
UTC_TZ = datetime.timezone.utc

# Tier C strict structured JSON API allowlist (NEVER HTML pages, NEVER news articles)
TIER_C_ALLOWED_HOST = "site.api.espn.com"
TIER_C_HARD_TIMEOUT_SECONDS = 2.5
TIER_C_CACHE_TTL_SECONDS = 1800.0  # 30-minute RAM cache

ESPN_LEAGUE_MAP: Dict[str, str] = {
    "eng.1": "Ngoại hạng Anh (Premier League)",
    "uefa.champions": "UEFA Champions League",
    "esp.1": "La Liga",
    "ita.1": "Serie A",
    "ger.1": "Bundesliga",
    "fra.1": "Ligue 1",
    "uefa.europa": "UEFA Europa League",
    "vie.1": "V-League 1",
}

ESPN_LEAGUE_ORDER: Tuple[str, ...] = (
    "eng.1",
    "uefa.champions",
    "esp.1",
    "ita.1",
    "ger.1",
    "fra.1",
    "uefa.europa",
    "vie.1",
)

# Priority league hints per well-known club so pair queries hit the exact league first
_CLUB_PRIMARY_LEAGUES: Dict[str, Tuple[str, ...]] = {
    "liverpool": ("eng.1", "uefa.champions", "uefa.europa"),
    "chelsea": ("eng.1", "uefa.champions", "uefa.europa"),
    "arsenal": ("eng.1", "uefa.champions"),
    "manchester united": ("eng.1", "uefa.europa", "uefa.champions"),
    "manchester city": ("eng.1", "uefa.champions"),
    "tottenham hotspur": ("eng.1", "uefa.europa", "uefa.champions"),
    "newcastle united": ("eng.1", "uefa.champions"),
    "aston villa": ("eng.1", "uefa.champions"),
    "real madrid": ("esp.1", "uefa.champions"),
    "barcelona": ("esp.1", "uefa.champions"),
    "atletico madrid": ("esp.1", "uefa.champions"),
    "bayern munich": ("ger.1", "uefa.champions"),
    "borussia dortmund": ("ger.1", "uefa.champions"),
    "bayer leverkusen": ("ger.1", "uefa.champions"),
    "inter milan": ("ita.1", "uefa.champions"),
    "ac milan": ("ita.1", "uefa.champions"),
    "juventus": ("ita.1", "uefa.champions"),
    "napoli": ("ita.1", "uefa.champions"),
    "paris saint-germain": ("fra.1", "uefa.champions"),
}

# Lightweight player-to-club hints to improve inline timeline team attribution
_KNOWN_PLAYER_CLUB_HINTS: Dict[str, str] = {
    "salah": "Liverpool",
    "mo salah": "Liverpool",
    "mohamed salah": "Liverpool",
    "jones": "Liverpool",
    "curtis jones": "Liverpool",
    "van dijk": "Liverpool",
    "diaz": "Liverpool",
    "luis diaz": "Liverpool",
    "gakpo": "Liverpool",
    "nunez": "Liverpool",
    "jota": "Liverpool",
    "szoboszlai": "Liverpool",
    "mac allister": "Liverpool",
    "alexander-arnold": "Liverpool",
    "jackson": "Chelsea",
    "nicolas jackson": "Chelsea",
    "palmer": "Chelsea",
    "cole palmer": "Chelsea",
    "madueke": "Chelsea",
    "nkunku": "Chelsea",
    "enzo": "Chelsea",
    "caicedo": "Chelsea",
    "neto": "Chelsea",
    "saka": "Arsenal",
    "odegaard": "Arsenal",
    "havertz": "Arsenal",
    "rice": "Arsenal",
    "martinelli": "Arsenal",
    "trossard": "Arsenal",
    "haaland": "Manchester City",
    "foden": "Manchester City",
    "de bruyne": "Manchester City",
    "rodri": "Manchester City",
    "bruno fernandes": "Manchester United",
    "rashford": "Manchester United",
    "garnacho": "Manchester United",
    "hojlund": "Manchester United",
    "son": "Tottenham Hotspur",
    "maddison": "Tottenham Hotspur",
    "vinicius": "Real Madrid",
    "bellingham": "Real Madrid",
    "mbappe": "Real Madrid",
    "rodrygo": "Real Madrid",
    "yamal": "Barcelona",
    "lewandowski": "Barcelona",
    "raphinha": "Barcelona",
    "pedri": "Barcelona",
    "kane": "Bayern Munich",
    "musiala": "Bayern Munich",
    "lautaro": "Inter Milan",
}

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

# Patterns for sanitizing external URLs / domains / image filenames out of scalar telemetry
_URL_OR_IMAGE_RE = re.compile(
    r"(?:https?://[^\s\"'<>]+|//[^\s\"'<>]+|\b[a-z0-9.-]*espn(?:cdn)?\.com[^\s\"'<>]*|\S+\.(?:png|jpe?g|gif|svg|webp)(?:\?\S*)?)",
    re.IGNORECASE,
)

# Leading editorial prefixes before team names in inline match prompts
_INLINE_PREFIX_STRIP_RE = re.compile(
    r"^(?:(?:hãy\s+)?(?:viết\s+bài|soạn\s+bài|tóm\s+tắt|phân\s+tích|nhận\s+định|tường\s+thuật|bình\s+luận|tổng\s+hợp)\s+)*"
    r"(?:(?:chi\s+tiết|nhanh)\s+)?"
    r"(?:(?:diễn\s+biến|kết\s+quả|tỷ\s+số|tỉ\s+số)\s+)?"
    r"(?:(?:trận\s+đấu|trận\s+cầu|trận)\s+)?"
    r"(?:(?:giữa|của|về)\s+)?",
    re.IGNORECASE,
)

_SCORE_SKIP_AFTER = (
    "phut", "gio", "giay", "ngay", "tuan", "thang", "nam", "tuoi", "nguoi",
    "doi", "buoc", "cm", "mm", "kg", "km", "lbs", "lb", "oz", "inch", "m ",
    "%", "h ", "diem",
)
_SCORE_SKIP_BEFORE = ("so do", "tu", "khoang", "tam", "cu ly", "muc", "trong luong", "luat", "san")

# Inline scoreline regexes
_VERB_SCORE_RE = re.compile(
    r"(?P<team_a>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)\s+"
    r"(?P<verb>thắng|thang|vượt\s+qua|vuot\s+qua|đánh\s+bại|danh\s+bai|hạ\s+gục|ha\s+guc|hòa|hoa|thua)\s+"
    r"(?P<team_b>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)\s+"
    r"(?:(?:với\s+)?(?:tỷ\s+số|tỉ\s+số|ty\s+so|ti\s+so)\s+)?"
    r"(?P<sa>\d{1,2})\s*[-–:]\s*(?P<sb>\d{1,2})(?![-\d/:])",
    re.IGNORECASE,
)

_DIRECT_SCORE_RE = re.compile(
    r"(?P<team_a>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)\s+"
    r"(?P<sa>\d{1,2})\s*[-–]\s*(?P<sb>\d{1,2})\s+"
    r"(?P<team_b>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)(?=$|[,;:|()\n]|\s+(?:tại|ở|vòng|với|khi|nhưng|cầm|kiểm|sút|dứt|phạt|thẻ|nhấn|lưu|yêu))",
    re.IGNORECASE,
)

_VS_SCORE_RE = re.compile(
    r"(?P<team_a>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)\s+(?:vs\.?|đấu\s+với|đối\s+đầu|gặp)\s+"
    r"(?P<team_b>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,32}?)\s*[:,(\s]+(?:(?:tỷ\s+số|tỉ\s+số)\s+)?"
    r"(?P<sa>\d{1,2})\s*[-–]\s*(?P<sb>\d{1,2})(?![-\d/:])",
    re.IGNORECASE,
)

# Timeline event patterns: "Salah 29'", "Bellingham 45+2' (pen)", "thẻ đỏ Caicedo 72'", "Salah phút 29"
_TIMELINE_EVENT_RE = re.compile(
    r"(?P<pre_red>(?:thẻ\s+đỏ|the\s+do|red\s+card)\s+)?"
    r"(?P<player>[A-ZÀ-Ỹ][A-Za-zÀ-ỹ'.\-]+(?:\s+[A-ZÀ-Ỹ][A-Za-zÀ-ỹ'.\-]+){0,2})\s*"
    r"(?:\(\s*)?(?:phút\s+|phut\s+)?"
    r"(?P<minute>\d{1,3})(?:\+(?P<extra>\d{1,2}))?(?:'|’|\s*phút|\s*phut|\s*\))"
    r"(?:\s*\((?P<paren_tag>[^)]{1,24})\)|\s+(?P<inline_tag>pen(?:alty)?|phạt\s+đền|og|phản\s+lưới|thẻ\s+đỏ|red\s+card))?",
    re.IGNORECASE,
)

_POSSESSION_SINGLE_RE = re.compile(
    r"(?P<team>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,28}?)\s+"
    r"(?:cầm\s+bóng|cam\s+bong|kiểm\s+soát\s+bóng|kiem\s+soat\s+bong|possession)\s*"
    r"(?:đến\s+|tới\s+|tận\s+|đạt\s+|khoảng\s+)?(?P<pct>\d{1,2}(?:[.,]\d)?)\s*%",
    re.IGNORECASE,
)

_POSSESSION_PAIR_RE = re.compile(
    r"(?:cầm\s+bóng|cam\s+bong|kiểm\s+soát\s+bóng|kiem\s+soat\s+bóng|possession)\s*[:=]?\s*"
    r"(?P<p1>\d{1,2}(?:[.,]\d)?)\s*%?\s*[-–/vs]+\s*(?P<p2>\d{1,2}(?:[.,]\d)?)\s*%",
    re.IGNORECASE,
)

_SHOTS_SINGLE_RE = re.compile(
    r"(?P<team>[A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,28}?)\s+"
    r"(?:sút|dứt\s+điểm|tung\s+ra)\s+(?P<total>\d{1,2})\s*(?:cú|lần|pha|quả|cú\s+sút)?"
    r"(?:\s*\(?\s*(?P<sot>\d{1,2})\s*(?:trúng\s+đích|trúng\s+khung\s+thành|on\s+target)\s*\)?)?",
    re.IGNORECASE,
)

_SHOTS_PAIR_RE = re.compile(
    r"(?:tổng\s+cú\s+sút|số\s+cú\s+sút|dứt\s+điểm|shots)\s*[:=]?\s*(?P<s1>\d{1,2})\s*[-–/]\s*(?P<s2>\d{1,2})",
    re.IGNORECASE,
)

_SOT_PAIR_RE = re.compile(
    r"(?:trúng\s+đích|sút\s+trúng\s+đích|shots\s+on\s+target)\s*[:=]?\s*(?P<s1>\d{1,2})\s*[-–/]\s*(?P<s2>\d{1,2})",
    re.IGNORECASE,
)

# 30-minute RAM cache for Tier C ESPN scoreboard & summary JSON
_ESPN_RAM_CACHE: Dict[str, Tuple[float, Any]] = {}
# Cached verified TLS context avoids Windows ~180ms certifi reload per AsyncClient()
_TIER_C_SSL_CONTEXT: ssl.SSLContext = ssl.create_default_context()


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


def _scrub_external_urls(val: Any) -> Any:
    """Recursively strip any external URL / image filename / ESPN domain from scalar telemetry."""
    if isinstance(val, str):
        cleaned = _URL_OR_IMAGE_RE.sub("", val)
        return re.sub(r"\s+", " ", cleaned).strip()
    if isinstance(val, list):
        return [_scrub_external_urls(x) for x in val]
    if isinstance(val, dict):
        return {k: _scrub_external_urls(v) for k, v in val.items()}
    return val


def is_offline_only_mode() -> bool:
    """True when `SPORTY_OFFLINE_ONLY` is explicitly enabled (`1`/`true`/`yes`/`on`)."""
    return os.getenv("SPORTY_OFFLINE_ONLY", "0").strip().lower() in ("1", "true", "yes", "on")


def _clean_team_candidate(raw_team: str) -> str:
    s = _clean_text(raw_team).strip(" ,;:-–|()[]\"'")
    # Iteratively strip leading editorial instructions ("tóm tắt diễn biến", "trận đấu giữa", ...)
    for _ in range(3):
        stripped = _INLINE_PREFIX_STRIP_RE.sub("", s).strip(" ,;:-–|()[]\"'")
        if stripped and stripped != s:
            s = stripped
        else:
            break
    # Keep at most 4 words for a clean team name
    words = s.split()
    if len(words) > 4:
        # Prefer rightmost 2-3 words if preceded by lowercase Vietnamese phrasing
        trimmed: List[str] = []
        for w in reversed(words):
            if w[0].isupper() or w.upper() in ("FC", "AC", "AS", "SC", "CF", "PSG", "CLB", "U23", "U21", "U19"):
                trimmed.append(w)
                if len(trimmed) >= 3:
                    break
            elif trimmed:
                break
        if trimmed:
            s = " ".join(reversed(trimmed))
        else:
            s = " ".join(words[-3:])
    return s.strip(" ,;:-–|()[]\"'")


def _team_matches(candidate: str, target_team: str) -> bool:
    c_fold = _fold_vn(candidate)
    t_fold = _fold_vn(target_team)
    if not c_fold or not t_fold:
        return False
    if c_fold == t_fold or c_fold in t_fold or t_fold in c_fold:
        return True
    c_tokens = {w for w in c_fold.split() if len(w) >= 3 and w not in ("fc", "clb", "the", "united", "city")}
    t_tokens = {w for w in t_fold.split() if len(w) >= 3 and w not in ("fc", "clb", "the", "united", "city")}
    return bool(c_tokens and t_tokens and (c_tokens & t_tokens))


def _is_valid_score_context(text: str, start: int, end: int, sa: int, sb: int) -> bool:
    if not (0 <= sa <= 25 and 0 <= sb <= 25):
        return False
    # Reject 3-part tactical formations like 2-3-1 or 4-3-3
    if end < len(text) and text[end] in ("-", "–"):
        return False
    if start > 0 and text[start - 1] in ("-", "–"):
        return False
    before = _fold_vn(text[max(0, start - 20):start])
    after = _fold_vn(text[end:min(len(text), end + 20)])
    if any(after.startswith(tok) for tok in _SCORE_SKIP_AFTER):
        return False
    if any(before.endswith(tok) for tok in _SCORE_SKIP_BEFORE):
        return False
    return True


def _infer_player_team(player: str, home_team: str, away_team: str, raw_tag: str = "") -> str:
    tag_fold = _fold_vn(raw_tag)
    if tag_fold:
        if _team_matches(tag_fold, home_team):
            return home_team
        if _team_matches(tag_fold, away_team):
            return away_team
    p_fold = _fold_vn(player)
    hinted_club = _KNOWN_PLAYER_CLUB_HINTS.get(p_fold)
    if not hinted_club and " " in p_fold:
        hinted_club = _KNOWN_PLAYER_CLUB_HINTS.get(p_fold.split()[-1])
    if hinted_club:
        if _team_matches(hinted_club, home_team):
            return home_team
        if _team_matches(hinted_club, away_team):
            return away_team
    return ""


# =============================================================================
# TIER A: 100% OFFLINE INLINE MATCH FACTS & TIMELINE PARSER (< 2ms CPU)
# =============================================================================


def extract_inline_match_facts_from_text(text: str) -> Optional[Dict[str, Any]]:
    """
    Tier A (100% Offline CPU < 2ms): Trích xuất trực tiếp tỷ số, mốc phút ghi bàn/thẻ đỏ
    và thông số cầm bóng/dứt điểm khi Admin nhập thẳng trong Prompt hoặc Locked Facts.

    Ví dụ:
      - "Liverpool 2-1 Chelsea, Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57%"
      - "FC Thủ Đức thắng FC Bình Thạnh 3-2"
    Trả về `None` nếu văn bản không chứa tỷ số thực tế.
    """
    raw = unicodedata.normalize("NFC", str(text or "")).strip()
    if not raw:
        return None

    # Isolate the main match clause before `|` for cleaner team extraction, while scanning full text for events/stats
    primary_segment = raw.split("|", 1)[0].strip()

    home_team = ""
    away_team = ""
    home_score: Optional[int] = None
    away_score: Optional[int] = None

    # 1. Try explicit Vietnamese verb scoreline ("FC Thủ Đức thắng FC Bình Thạnh 3-2")
    m_verb = _VERB_SCORE_RE.search(primary_segment)
    if m_verb:
        sa, sb = int(m_verb.group("sa")), int(m_verb.group("sb"))
        if _is_valid_score_context(primary_segment, m_verb.start("sa"), m_verb.end("sb"), sa, sb):
            home_team = _clean_team_candidate(m_verb.group("team_a"))
            away_team = _clean_team_candidate(m_verb.group("team_b"))
            verb_f = _fold_vn(m_verb.group("verb"))
            if "thua" in verb_f and sa > sb:
                home_score, away_score = sb, sa
            elif any(v in verb_f for v in ("thang", "vuot qua", "danh bai", "ha guc")) and sa < sb:
                home_score, away_score = sb, sa
            else:
                home_score, away_score = sa, sb

    # 2. Try direct "TeamA 2-1 TeamB"
    if home_score is None:
        for m_dir in _DIRECT_SCORE_RE.finditer(primary_segment):
            sa, sb = int(m_dir.group("sa")), int(m_dir.group("sb"))
            if not _is_valid_score_context(primary_segment, m_dir.start("sa"), m_dir.end("sb"), sa, sb):
                continue
            cand_a = _clean_team_candidate(m_dir.group("team_a"))
            cand_b = _clean_team_candidate(m_dir.group("team_b"))
            if len(cand_a) >= 2 and len(cand_b) >= 2:
                home_team, away_team = cand_a, cand_b
                home_score, away_score = sa, sb
                break

    # 3. Try "TeamA vs TeamB: 2-1"
    if home_score is None:
        m_vs = _VS_SCORE_RE.search(primary_segment)
        if m_vs:
            sa, sb = int(m_vs.group("sa")), int(m_vs.group("sb"))
            if _is_valid_score_context(primary_segment, m_vs.start("sa"), m_vs.end("sb"), sa, sb):
                home_team = _clean_team_candidate(m_vs.group("team_a"))
                away_team = _clean_team_candidate(m_vs.group("team_b"))
                home_score, away_score = sa, sb

    if home_score is None or away_score is None or not home_team or not away_team:
        return None

    # Extract timeline events ("Salah 29'", "Jackson 48'", "Jones 51'", "Bellingham 45+2' pen", "thẻ đỏ Caicedo 72'")
    timeline_events: List[Dict[str, Any]] = []
    seen_events: Set[Tuple[int, int, str]] = set()
    _non_player_tokens = {
        "phut", "hiep", "ban", "thang", "ty", "so", "cam", "bong", "sut", "phat", "goc",
        "the", "do", "vang", "tom", "tat", "dien", "bien", "tran", "dau", "chung", "cuoc",
    }

    for m_ev in _TIMELINE_EVENT_RE.finditer(raw):
        player = _clean_text(m_ev.group("player")).strip(" ,;:-–()")
        p_fold = _fold_vn(player)
        if not player or p_fold in _non_player_tokens:
            continue
        # Strip accidental leading team/command words attached before player name
        if _team_matches(player, home_team) or _team_matches(player, away_team):
            continue
        minute = int(m_ev.group("minute"))
        extra = int(m_ev.group("extra")) if m_ev.group("extra") else 0
        if not (1 <= minute <= 130):
            continue
        minute_display = f"{minute}+{extra}'" if extra > 0 else f"{minute}'"

        pre_red = _fold_vn(m_ev.group("pre_red") or "")
        tag_raw = _clean_text(m_ev.group("paren_tag") or m_ev.group("inline_tag") or "")
        tag_fold = _fold_vn(tag_raw)

        if pre_red or "the do" in tag_fold or "red" in tag_fold:
            event_kind = "RED_CARD"
        elif "og" in tag_fold.split() or "phan luoi" in tag_fold or "own" in tag_fold:
            event_kind = "OWN_GOAL"
        elif "pen" in tag_fold or "phat den" in tag_fold or tag_fold == "p":
            event_kind = "PENALTY_GOAL"
        else:
            event_kind = "GOAL"

        team_name = _infer_player_team(player, home_team, away_team, tag_raw)
        dedup_key = (minute, extra, p_fold)
        if dedup_key in seen_events:
            continue
        seen_events.add(dedup_key)
        timeline_events.append({
            "minute": minute,
            "extra_minute": extra,
            "minute_display": minute_display,
            "player": player,
            "player_name": player,
            "team_name": team_name,
            "event_kind": event_kind,
        })

    timeline_events.sort(key=lambda e: (int(e["minute"]), int(e["extra_minute"])))

    # If goal count matches total score and all but one team are identified, fill missing team_name cleanly
    goal_events = [e for e in timeline_events if e["event_kind"] in ("GOAL", "PENALTY_GOAL", "OWN_GOAL")]
    if len(goal_events) == (home_score + away_score):
        known_home = sum(1 for e in goal_events if e["team_name"] == home_team)
        known_away = sum(1 for e in goal_events if e["team_name"] == away_team)
        unknown_goals = [e for e in goal_events if not e["team_name"]]
        if unknown_goals:
            if known_home == home_score and (known_away + len(unknown_goals)) == away_score:
                for e in unknown_goals:
                    e["team_name"] = away_team
            elif known_away == away_score and (known_home + len(unknown_goals)) == home_score:
                for e in unknown_goals:
                    e["team_name"] = home_team

    # Extract team_stats (possession %, shots, shots on target)
    team_stats: Dict[str, Any] = {}

    m_pos_pair = _POSSESSION_PAIR_RE.search(raw)
    if m_pos_pair:
        p1 = round(float(m_pos_pair.group("p1").replace(",", ".")), 1)
        p2 = round(float(m_pos_pair.group("p2").replace(",", ".")), 1)
        if 1 <= p1 <= 99 and 1 <= p2 <= 99:
            p1_v = int(p1) if p1.is_integer() else p1
            p2_v = int(p2) if p2.is_integer() else p2
            team_stats["home_possession_pct"] = p1_v
            team_stats["away_possession_pct"] = p2_v
            team_stats["possession_pct"] = {home_team: p1_v, away_team: p2_v}

    if "home_possession_pct" not in team_stats:
        for m_pos in _POSSESSION_SINGLE_RE.finditer(raw):
            t_cand = _clean_team_candidate(m_pos.group("team"))
            pct_f = round(float(m_pos.group("pct").replace(",", ".")), 1)
            if not (1 <= pct_f <= 99):
                continue
            opp_f = round(100.0 - pct_f, 1)
            pct_v = int(pct_f) if pct_f.is_integer() else pct_f
            opp_v = int(opp_f) if opp_f.is_integer() else opp_f
            if _team_matches(t_cand, away_team) and not _team_matches(t_cand, home_team):
                team_stats["home_possession_pct"] = opp_v
                team_stats["away_possession_pct"] = pct_v
                team_stats["possession_pct"] = {home_team: opp_v, away_team: pct_v}
                break
            if _team_matches(t_cand, home_team):
                team_stats["home_possession_pct"] = pct_v
                team_stats["away_possession_pct"] = opp_v
                team_stats["possession_pct"] = {home_team: pct_v, away_team: opp_v}
                break

    m_shots_pair = _SHOTS_PAIR_RE.search(raw)
    if m_shots_pair:
        team_stats["home_total_shots"] = int(m_shots_pair.group("s1"))
        team_stats["away_total_shots"] = int(m_shots_pair.group("s2"))
        team_stats["total_shots"] = {
            home_team: team_stats["home_total_shots"],
            away_team: team_stats["away_total_shots"],
        }

    m_sot_pair = _SOT_PAIR_RE.search(raw)
    if m_sot_pair:
        team_stats["home_shots_on_target"] = int(m_sot_pair.group("s1"))
        team_stats["away_shots_on_target"] = int(m_sot_pair.group("s2"))
        team_stats["shots_on_target"] = {
            home_team: team_stats["home_shots_on_target"],
            away_team: team_stats["away_shots_on_target"],
        }

    for m_sh in _SHOTS_SINGLE_RE.finditer(raw):
        t_cand = _clean_team_candidate(m_sh.group("team"))
        tot_i = int(m_sh.group("total"))
        sot_i = int(m_sh.group("sot")) if m_sh.group("sot") else None
        if _team_matches(t_cand, home_team):
            team_stats["home_total_shots"] = tot_i
            if sot_i is not None:
                team_stats["home_shots_on_target"] = sot_i
        elif _team_matches(t_cand, away_team):
            team_stats["away_total_shots"] = tot_i
            if sot_i is not None:
                team_stats["away_shots_on_target"] = sot_i

    if "home_total_shots" in team_stats and "away_total_shots" in team_stats:
        team_stats["total_shots"] = {
            home_team: team_stats["home_total_shots"],
            away_team: team_stats["away_total_shots"],
        }
    if "home_shots_on_target" in team_stats and "away_shots_on_target" in team_stats:
        team_stats["shots_on_target"] = {
            home_team: team_stats["home_shots_on_target"],
            away_team: team_stats["away_shots_on_target"],
        }

    return {
        "source": "USER_INLINE_TIMELINE",
        "league_name_vi": "",
        "kickoff_vn": "",
        "match_status": "FINISHED",
        "home_team": home_team,
        "away_team": away_team,
        "home_score": home_score,
        "away_score": away_score,
        "halftime_score": None,
        "timeline_events": timeline_events,
        "key_events": list(timeline_events),
        "team_stats": team_stats,
        "venue_name": "",
    }


# =============================================================================
# TIER B: 100% INTERNAL SPORTY MATCHDAY RESOLVER
# =============================================================================


async def resolve_internal_sporty_matchday(
    sport_type: str = "Bóng đá",
    timeout_seconds: float = 1.4,
) -> Dict[str, Any]:
    """
    Tier B (100% Nội bộ SPORTY): Thu thập giải đấu SPORTY đang mở, kèo giao lưu Matchmaking,
    ưu đãi & tình trạng sân trống hôm nay thông qua `internal_event_harvester` (tuân thủ `assert_internal_only_url`).
    """
    norm_sport = normalize_sport_type(sport_type)
    try:
        ctx = await internal_event_harvester.harvest_today_internal_matchday_context(
            sport_type=norm_sport,
            timeout_seconds=timeout_seconds,
        )
        return dict(ctx or {})
    except Exception as exc:
        logger.debug("[LiveMatchStatsAdapter] Tier B internal fallback (%s): %s", norm_sport, exc)
        now_vn = datetime.datetime.now(VIETNAM_TZ)
        today_display = now_vn.strftime("%d/%m/%Y")
        return {
            "date_vn": today_display,
            "date_iso": now_vn.strftime("%Y-%m-%d"),
            "sport_type": norm_sport,
            "tournaments_count": 0,
            "open_matches_count": 0,
            "promos_count": 0,
            "available_fields_count": 0,
            "total_open_slots": 0,
            "available_slots_summary": "Khung giờ hoạt động SPORTY 06:00–22:00 hàng ngày",
            "has_db_events": False,
            "facts": [
                f"Hệ thống sân SPORTY ngày {today_display} mở cửa 06:00–22:00 phục vụ cộng đồng {norm_sport}.",
            ],
            "source": "internal_sporty_offline_today",
        }


# =============================================================================
# TIER C: PURE-SCALAR SCOREBOARD JSON TELEMETRY (ONLINE-OPTIONAL, AIR-GAP SAFE)
# =============================================================================


def _parse_espn_utc_to_vn(raw_date: Any) -> Tuple[Optional[datetime.datetime], str]:
    text = str(raw_date or "").strip()
    if not text:
        return None, ""
    try:
        iso = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
        dt = datetime.datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC_TZ)
        dt_vn = dt.astimezone(VIETNAM_TZ)
        return dt_vn, dt_vn.strftime("%H:%M %d/%m/%Y")
    except Exception:
        return None, ""


def _parse_clock_minute(clock_val: Any) -> Tuple[int, int, str]:
    raw = str(clock_val or "").strip()
    if not raw:
        return 0, 0, ""
    m = re.search(r"(\d{1,3})(?:\s*\+\s*(\d{1,2}))?", raw)
    if not m:
        return 0, 0, ""
    base = int(m.group(1))
    extra = int(m.group(2)) if m.group(2) else 0
    disp = f"{base}+{extra}'" if extra > 0 else f"{base}'"
    return base, extra, disp


def _safe_int_or_float(val: Any) -> Optional[Any]:
    if val is None or val == "":
        return None
    s = str(val).strip().rstrip("%").replace(",", ".")
    try:
        f = float(s)
        return int(f) if f.is_integer() else round(f, 1)
    except Exception:
        return None


def _extract_stats_from_competitor(comp: Dict[str, Any]) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for st in (comp.get("statistics") or []):
        if not isinstance(st, dict):
            continue
        name = str(st.get("name") or st.get("abbreviation") or "").strip().lower()
        val = _safe_int_or_float(st.get("displayValue") if st.get("displayValue") is not None else st.get("value"))
        if val is None:
            continue
        if name in ("possessionpct", "possession", "ballpossession"):
            out["possession_pct"] = val
        elif name in ("totalshots", "shots", "shots_total"):
            out["total_shots"] = int(val)
        elif name in ("shotsontarget", "shots_on_target", "sot", "shotsongoal"):
            out["shots_on_target"] = int(val)
        elif name in ("woncorners", "corners", "cornerkicks"):
            out["corners"] = int(val)
    return out


def _map_espn_status(status_obj: Any) -> str:
    if not isinstance(status_obj, dict):
        return "UPCOMING"
    st_type = status_obj.get("type") if isinstance(status_obj.get("type"), dict) else status_obj
    state = str(st_type.get("state") or "").strip().lower()
    completed = bool(st_type.get("completed"))
    if completed or state == "post":
        return "FINISHED"
    if state == "in":
        return "LIVE"
    return "UPCOMING"


def _extract_key_events_from_details(
    details: Sequence[Any],
    team_id_to_name: Dict[str, str],
) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    seen: Set[Tuple[int, int, str, str]] = set()
    for d in (details or []):
        if not isinstance(d, dict):
            continue
        ev_type = d.get("type") if isinstance(d.get("type"), dict) else {}
        type_text = _fold_vn(str(ev_type.get("text") or ev_type.get("name") or d.get("typeText") or ""))
        is_red = bool(d.get("redCard")) or "red card" in type_text
        is_goal = bool(d.get("scoringPlay")) or "goal" in type_text
        if not (is_goal or is_red):
            continue

        if is_red and not is_goal:
            kind = "RED_CARD"
        elif bool(d.get("ownGoal")) or "own goal" in type_text:
            kind = "OWN_GOAL"
        elif bool(d.get("penaltyKick")) or "penalty" in type_text:
            kind = "PENALTY_GOAL"
        else:
            kind = "GOAL"

        clock = d.get("clock") if isinstance(d.get("clock"), dict) else {}
        minute, extra, m_disp = _parse_clock_minute(
            clock.get("displayValue") or clock.get("value") or d.get("minute")
        )
        if not m_disp:
            continue

        # Extract ONLY player name noun (NEVER prose text/headline/links!)
        player_name = ""
        athletes = d.get("athletesInvolved") or d.get("participants") or []
        if isinstance(athletes, list):
            for ath in athletes:
                if not isinstance(ath, dict):
                    continue
                inner = ath.get("athlete") if isinstance(ath.get("athlete"), dict) else ath
                cand = _clean_text(inner.get("displayName") or inner.get("shortName") or inner.get("fullName") or "")
                if cand:
                    player_name = _scrub_external_urls(cand)
                    break
        if not player_name:
            player_name = _scrub_external_urls(_clean_text(d.get("playerName") or d.get("player") or ""))
        if not player_name:
            continue

        team_obj = d.get("team") if isinstance(d.get("team"), dict) else {}
        tid = str(team_obj.get("id") or "").strip()
        t_name = team_id_to_name.get(tid) or _scrub_external_urls(_clean_text(team_obj.get("displayName") or team_obj.get("name") or ""))

        dedup_k = (minute, extra, _fold_vn(player_name), kind)
        if dedup_k in seen:
            continue
        seen.add(dedup_k)
        events.append({
            "minute": minute,
            "extra_minute": extra,
            "minute_display": m_disp,
            "player": player_name,
            "player_name": player_name,
            "team_name": t_name,
            "event_kind": kind,
        })

    events.sort(key=lambda e: (int(e["minute"]), int(e["extra_minute"])))
    return events


def _sanitize_single_espn_event(
    event_obj: Dict[str, Any],
    summary_payload: Optional[Dict[str, Any]] = None,
    league_name_vi: str = "",
) -> Optional[Dict[str, Any]]:
    if not isinstance(event_obj, dict):
        return None
    comps = event_obj.get("competitions") or []
    comp = comps[0] if (isinstance(comps, list) and comps and isinstance(comps[0], dict)) else event_obj
    competitors = comp.get("competitors") or []
    if not isinstance(competitors, list) or len(competitors) < 2:
        return None

    home_comp = next((c for c in competitors if isinstance(c, dict) and str(c.get("homeAway") or "").lower() == "home"), competitors[0])
    away_comp = next((c for c in competitors if isinstance(c, dict) and str(c.get("homeAway") or "").lower() == "away"), competitors[1])
    if not isinstance(home_comp, dict) or not isinstance(away_comp, dict):
        return None

    home_t_obj = home_comp.get("team") if isinstance(home_comp.get("team"), dict) else {}
    away_t_obj = away_comp.get("team") if isinstance(away_comp.get("team"), dict) else {}
    home_team = _scrub_external_urls(_clean_text(home_t_obj.get("displayName") or home_t_obj.get("shortDisplayName") or home_t_obj.get("name") or ""))
    away_team = _scrub_external_urls(_clean_text(away_t_obj.get("displayName") or away_t_obj.get("shortDisplayName") or away_t_obj.get("name") or ""))
    if not home_team or not away_team:
        return None

    team_id_to_name: Dict[str, str] = {}
    if home_t_obj.get("id") is not None:
        team_id_to_name[str(home_t_obj["id"])] = home_team
    if away_t_obj.get("id") is not None:
        team_id_to_name[str(away_t_obj["id"])] = away_team

    match_status = _map_espn_status(comp.get("status") or event_obj.get("status"))
    dt_vn, kickoff_vn = _parse_espn_utc_to_vn(comp.get("date") or event_obj.get("date"))

    home_score: Optional[int] = None
    away_score: Optional[int] = None
    if match_status in ("FINISHED", "LIVE"):
        hs = _safe_int_or_float(home_comp.get("score"))
        as_ = _safe_int_or_float(away_comp.get("score"))
        home_score = int(hs) if hs is not None else None
        away_score = int(as_) if as_ is not None else None

    # Halftime score from linescores if present
    halftime_score: Optional[str] = None
    h_lines = home_comp.get("linescores") or []
    a_lines = away_comp.get("linescores") or []
    if isinstance(h_lines, list) and isinstance(a_lines, list) and h_lines and a_lines:
        h1 = _safe_int_or_float(h_lines[0].get("value") if isinstance(h_lines[0], dict) else None)
        a1 = _safe_int_or_float(a_lines[0].get("value") if isinstance(a_lines[0], dict) else None)
        if h1 is not None and a1 is not None:
            halftime_score = f"{int(h1)}-{int(a1)}"

    # Venue name (scalar noun ONLY; never address URLs/images)
    venue_obj = comp.get("venue") if isinstance(comp.get("venue"), dict) else {}
    venue_name = _scrub_external_urls(_clean_text(venue_obj.get("fullName") or venue_obj.get("name") or ""))

    # Team stats from competition competitors + summary boxscore
    home_st = _extract_stats_from_competitor(home_comp)
    away_st = _extract_stats_from_competitor(away_comp)

    raw_details: List[Any] = list(comp.get("details") or [])

    if isinstance(summary_payload, dict):
        # Merge scalar stats from summary.boxscore.teams
        box = summary_payload.get("boxscore") if isinstance(summary_payload.get("boxscore"), dict) else {}
        for bt in (box.get("teams") or []):
            if not isinstance(bt, dict):
                continue
            bt_team = bt.get("team") if isinstance(bt.get("team"), dict) else {}
            bt_id = str(bt_team.get("id") or "").strip()
            bt_name = _clean_text(bt_team.get("displayName") or bt_team.get("name") or "")
            parsed_st = _extract_stats_from_competitor(bt)
            if (bt_id and bt_id == str(home_t_obj.get("id") or "")) or _team_matches(bt_name, home_team):
                home_st.update(parsed_st)
            elif (bt_id and bt_id == str(away_t_obj.get("id") or "")) or _team_matches(bt_name, away_team):
                away_st.update(parsed_st)

        # Merge keyEvents from summary (scalar athlete/minute/type ONLY, zero commentary prose!)
        if isinstance(summary_payload.get("keyEvents"), list):
            raw_details.extend(summary_payload["keyEvents"])

        # Fallback venue from summary.gameInfo.venue
        if not venue_name:
            gi = summary_payload.get("gameInfo") if isinstance(summary_payload.get("gameInfo"), dict) else {}
            gv = gi.get("venue") if isinstance(gi.get("venue"), dict) else {}
            venue_name = _scrub_external_urls(_clean_text(gv.get("fullName") or gv.get("name") or ""))

        # Fallback header details if summary carries updated status/score
        hdr = summary_payload.get("header") if isinstance(summary_payload.get("header"), dict) else {}
        hdr_comps = hdr.get("competitions") or []
        if isinstance(hdr_comps, list) and hdr_comps and isinstance(hdr_comps[0], dict):
            hc0 = hdr_comps[0]
            if isinstance(hc0.get("details"), list):
                raw_details.extend(hc0["details"])

    key_events = _extract_key_events_from_details(raw_details, team_id_to_name)

    # Assemble clean scalar team_stats
    team_stats: Dict[str, Any] = {}
    if "possession_pct" in home_st or "possession_pct" in away_st:
        hp = home_st.get("possession_pct")
        ap = away_st.get("possession_pct")
        if hp is not None and ap is None:
            ap = round(100.0 - float(hp), 1)
            ap = int(ap) if float(ap).is_integer() else ap
        elif ap is not None and hp is None:
            hp = round(100.0 - float(ap), 1)
            hp = int(hp) if float(hp).is_integer() else hp
        if hp is not None and ap is not None:
            team_stats["home_possession_pct"] = hp
            team_stats["away_possession_pct"] = ap
            team_stats["possession_pct"] = {home_team: hp, away_team: ap}

    if "total_shots" in home_st or "total_shots" in away_st:
        hs_t = home_st.get("total_shots")
        as_t = away_st.get("total_shots")
        if hs_t is not None:
            team_stats["home_total_shots"] = int(hs_t)
        if as_t is not None:
            team_stats["away_total_shots"] = int(as_t)
        if hs_t is not None and as_t is not None:
            team_stats["total_shots"] = {home_team: int(hs_t), away_team: int(as_t)}

    if "shots_on_target" in home_st or "shots_on_target" in away_st:
        hs_o = home_st.get("shots_on_target")
        as_o = away_st.get("shots_on_target")
        if hs_o is not None:
            team_stats["home_shots_on_target"] = int(hs_o)
        if as_o is not None:
            team_stats["away_shots_on_target"] = int(as_o)
        if hs_o is not None and as_o is not None:
            team_stats["shots_on_target"] = {home_team: int(hs_o), away_team: int(as_o)}

    if "corners" in home_st or "corners" in away_st:
        hc_n = home_st.get("corners")
        ac_n = away_st.get("corners")
        if hc_n is not None:
            team_stats["home_corners"] = int(hc_n)
        if ac_n is not None:
            team_stats["away_corners"] = int(ac_n)
        if hc_n is not None and ac_n is not None:
            team_stats["corners"] = {home_team: int(hc_n), away_team: int(ac_n)}

    event_id_raw = re.sub(r"[^A-Za-z0-9_-]", "", str(event_obj.get("id") or ""))

    sanitized = {
        "source": "LIVE_MATCH_TELEMETRY",
        "event_id": event_id_raw,
        "league_name_vi": _scrub_external_urls(league_name_vi),
        "kickoff_vn": kickoff_vn,
        "kickoff_iso_vn": dt_vn.strftime("%Y-%m-%dT%H:%M:%S") if dt_vn else "",
        "match_status": match_status,
        "home_team": home_team,
        "away_team": away_team,
        "home_score": home_score,
        "away_score": away_score,
        "halftime_score": halftime_score,
        "key_events": key_events,
        "timeline_events": list(key_events),
        "team_stats": team_stats,
        "venue_name": venue_name,
    }
    return _scrub_external_urls(sanitized)


def sanitize_espn_scoreboard_payload(
    raw_payload: Any,
    summary_payload: Optional[Dict[str, Any]] = None,
    *,
    league_slug: Optional[str] = None,
    target_teams: Optional[Sequence[str]] = None,
) -> Dict[str, Any]:
    """
    Strict Scalar Telemetry Sanitizer:
    - Chuyển đổi JSON scoreboard (+ summary tùy chọn) sang cấu trúc số liệu vô hướng sạch 100%.
    - Tước bỏ TUYỆT ĐỐI mọi đường dẫn ngoài (`http://`, `https://`, logo `.png`/`.jpg`, `espn.com`),
      bài viết, mô tả tiếng Anh, bình luận văn xuôi.
    - Trả về dict chứa các trường của trận chính (`league_name_vi`, `kickoff_vn`, `match_status`,
      `home_team`, `away_team`, `home_score`, `away_score`, `halftime_score`, `key_events`,
      `timeline_events`, `team_stats`, `venue_name`) cùng danh sách `matches`.
    """
    if not isinstance(raw_payload, dict):
        return {"matches": [], "league_name_vi": "", "key_events": [], "timeline_events": [], "team_stats": {}}

    # Determine Vietnamese league name cleanly
    resolved_league_vi = ""
    if league_slug and league_slug in ESPN_LEAGUE_MAP:
        resolved_league_vi = ESPN_LEAGUE_MAP[league_slug]
    else:
        leagues = raw_payload.get("leagues") or []
        if isinstance(leagues, list) and leagues and isinstance(leagues[0], dict):
            lg0 = leagues[0]
            slug_in = str(lg0.get("slug") or "").strip().lower()
            resolved_league_vi = ESPN_LEAGUE_MAP.get(slug_in) or _scrub_external_urls(
                _clean_text(lg0.get("name") or lg0.get("abbreviation") or "")
            )

    raw_events = raw_payload.get("events")
    if isinstance(raw_events, list):
        event_list = [e for e in raw_events if isinstance(e, dict)]
    elif "competitions" in raw_payload or "competitors" in raw_payload:
        event_list = [raw_payload]
    elif isinstance(summary_payload, dict) and isinstance(summary_payload.get("header"), dict):
        event_list = [summary_payload["header"]]
    else:
        event_list = []

    sanitized_matches: List[Dict[str, Any]] = []
    for idx, ev in enumerate(event_list):
        # Attach summary_payload when single event or matching event_id
        ev_summary: Optional[Dict[str, Any]] = None
        if isinstance(summary_payload, dict):
            if len(event_list) == 1:
                ev_summary = summary_payload
            else:
                sum_id = str((summary_payload.get("header") or {}).get("id") or summary_payload.get("id") or "")
                if sum_id and sum_id == str(ev.get("id") or ""):
                    ev_summary = summary_payload
                elif idx == 0 and not sum_id:
                    ev_summary = summary_payload
        item = _sanitize_single_espn_event(ev, summary_payload=ev_summary, league_name_vi=resolved_league_vi)
        if item:
            sanitized_matches.append(item)

    # Select primary match (prefer matching target_teams if specified)
    primary: Optional[Dict[str, Any]] = None
    if target_teams and len(target_teams) >= 2:
        t1, t2 = str(target_teams[0]), str(target_teams[1])
        for m in sanitized_matches:
            if (
                (_team_matches(m["home_team"], t1) and _team_matches(m["away_team"], t2))
                or (_team_matches(m["home_team"], t2) and _team_matches(m["away_team"], t1))
            ):
                primary = m
                break
    elif target_teams and len(target_teams) == 1:
        t1 = str(target_teams[0])
        for m in sanitized_matches:
            if _team_matches(m["home_team"], t1) or _team_matches(m["away_team"], t1):
                primary = m
                break

    if primary is None and sanitized_matches:
        primary = sanitized_matches[0]

    result: Dict[str, Any] = {
        "source": "LIVE_MATCH_TELEMETRY",
        "league_name_vi": primary["league_name_vi"] if primary else _scrub_external_urls(resolved_league_vi),
        "kickoff_vn": primary["kickoff_vn"] if primary else "",
        "kickoff_iso_vn": primary["kickoff_iso_vn"] if primary else "",
        "match_status": primary["match_status"] if primary else "",
        "home_team": primary["home_team"] if primary else "",
        "away_team": primary["away_team"] if primary else "",
        "home_score": primary["home_score"] if primary else None,
        "away_score": primary["away_score"] if primary else None,
        "halftime_score": primary["halftime_score"] if primary else None,
        "key_events": list(primary["key_events"]) if primary else [],
        "timeline_events": list(primary["timeline_events"]) if primary else [],
        "team_stats": dict(primary["team_stats"]) if primary else {},
        "venue_name": primary["venue_name"] if primary else "",
        "matches": sanitized_matches,
    }
    return _scrub_external_urls(result)


def _assert_tier_c_espn_url(url: str) -> str:
    parsed = urlsplit(str(url or "").strip())
    if parsed.scheme != "https" or (parsed.hostname or "").lower() != TIER_C_ALLOWED_HOST:
        raise ValueError("TIER_C_ONLY_ESPN_STRUCTURED_JSON_ALLOWED")
    if not parsed.path.startswith(("/apis/site/v2/sports/soccer/", "/apis/v2/sports/soccer/")):
        raise ValueError("TIER_C_ONLY_SOCCER_SCOREBOARD_ALLOWED")
    if not (
        parsed.path.endswith("/scoreboard")
        or parsed.path.endswith("/summary")
        or parsed.path.endswith("/standings")
    ):
        raise ValueError("TIER_C_ONLY_SOCCER_SCOREBOARD_ALLOWED")
    return url


def _cache_get(key: str) -> Optional[Any]:
    item = _ESPN_RAM_CACHE.get(key)
    if not item:
        return None
    ts, payload = item
    if (time.monotonic() - ts) > TIER_C_CACHE_TTL_SECONDS:
        _ESPN_RAM_CACHE.pop(key, None)
        return None
    return payload


def _cache_set(key: str, payload: Any) -> None:
    if len(_ESPN_RAM_CACHE) > 256:
        cutoff = time.monotonic() - TIER_C_CACHE_TTL_SECONDS
        for k in [k for k, (ts, _) in _ESPN_RAM_CACHE.items() if ts < cutoff]:
            _ESPN_RAM_CACHE.pop(k, None)
    _ESPN_RAM_CACHE[key] = (time.monotonic(), payload)


def clear_tier_c_cache() -> None:
    """Clear the 30-minute Tier C RAM cache."""
    _ESPN_RAM_CACHE.clear()


def _prioritize_leagues_for_teams(teams: Sequence[str]) -> List[str]:
    ordered: List[str] = []
    for t in teams:
        t_fold = _fold_vn(t)
        for club_key, leagues in _CLUB_PRIMARY_LEAGUES.items():
            if club_key in t_fold or t_fold in club_key:
                for lg in leagues:
                    if lg not in ordered:
                        ordered.append(lg)
    for lg in ESPN_LEAGUE_ORDER:
        if lg not in ordered:
            ordered.append(lg)
    return ordered


async def fetch_espn_match_telemetry(
    *,
    topic_intent: str,
    sport_type: str = "Bóng đá",
    target_teams: Optional[Sequence[str]] = None,
    timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
) -> Optional[Dict[str, Any]]:
    """
    Tier C (Online-Optional, Air-Gap Safe):
    - Chỉ chạy khi `SPORTY_OFFLINE_ONLY != "1"`, `sport_type == "Bóng đá"`, và `topic_intent` thuộc
      `("MATCH_RECAP", "TACTICAL_PREVIEW", "DAILY_MATCHDAY")`.
    - Đọc JSON scoreboard/summary từ `site.api.espn.com` (timeout cứng <= 2.5s, RAM cache 30 phút).
    - Zero-Crash Offline Fallback: bắt trọn MỌI ngoại lệ mạng/DNS/socket và thoát lập tức trong < 50ms
      (short-circuit ngay sau lỗi kết nối đầu tiên), trả về `None` để tầng trên fallback về `LOCAL_OFFLINE_KB`.
    """
    if is_offline_only_mode():
        return None
    if normalize_sport_type(sport_type) != "Bóng đá":
        return None
    intent_up = str(topic_intent or "").strip().upper()
    if intent_up not in ("MATCH_RECAP", "TACTICAL_PREVIEW", "DAILY_MATCHDAY"):
        return None

    teams_clean = [_clean_text(t) for t in (target_teams or []) if _clean_text(t)]
    now_vn = datetime.datetime.now(VIETNAM_TZ)
    hard_timeout = min(TIER_C_HARD_TIMEOUT_SECONDS, max(0.4, float(timeout_seconds)))

    try:
        http_timeout = httpx.Timeout(hard_timeout, connect=min(1.5, hard_timeout))
        async with httpx.AsyncClient(
            timeout=http_timeout,
            follow_redirects=False,
            verify=_TIER_C_SSL_CONTEXT,
            trust_env=False,
        ) as client:

            async def _get_cached_json(url: str) -> Tuple[Optional[Dict[str, Any]], bool]:
                """Returns `(json_payload_or_none, network_failed_flag)`."""
                safe_url = _assert_tier_c_espn_url(url)
                cached = _cache_get(safe_url)
                if cached is not None:
                    return cached, False
                try:
                    resp = await client.get(safe_url, headers={"Accept": "application/json"})
                    if resp.status_code == 200:
                        data = resp.json()
                        if isinstance(data, dict):
                            _cache_set(safe_url, data)
                            return data, False
                    return None, False
                except (httpx.ConnectError, httpx.ConnectTimeout, OSError):
                    return None, True
                except Exception:
                    return None, True

            # Case 1: Daily Matchday ("bóng đá hôm nay"): 00:00 today -> 05:30 tomorrow (VN time)
            if intent_up == "DAILY_MATCHDAY" and not teams_clean:
                window_start = now_vn.replace(hour=0, minute=0, second=0, microsecond=0)
                window_end = (window_start + datetime.timedelta(days=1)).replace(hour=5, minute=30, second=0, microsecond=0)
                date_range = f"{window_start.strftime('%Y%m%d')}-{window_end.strftime('%Y%m%d')}"
                collected_matches: List[Dict[str, Any]] = []

                for lg in ESPN_LEAGUE_ORDER[:5]:
                    url = f"https://{TIER_C_ALLOWED_HOST}/apis/site/v2/sports/soccer/{lg}/scoreboard?dates={date_range}"
                    payload, net_failed = await _get_cached_json(url)
                    if net_failed:
                        return None
                    if not payload:
                        continue
                    sanitized = sanitize_espn_scoreboard_payload(payload, league_slug=lg)
                    for m in sanitized.get("matches") or []:
                        iso_vn = m.get("kickoff_iso_vn") or ""
                        if not iso_vn:
                            continue
                        try:
                            dt_m = datetime.datetime.fromisoformat(iso_vn).replace(tzinfo=VIETNAM_TZ)
                            if window_start <= dt_m <= window_end:
                                collected_matches.append(m)
                        except Exception:
                            continue

                if not collected_matches:
                    return None
                collected_matches.sort(key=lambda m: m.get("kickoff_iso_vn") or "")
                first = collected_matches[0]
                return _scrub_external_urls({
                    **first,
                    "matches": collected_matches[:12],
                    "daily_window_vn": f"{window_start.strftime('%H:%M %d/%m/%Y')} – {window_end.strftime('%H:%M %d/%m/%Y')}",
                })

            # Case 2: Pair A vs B (or single club): 14 days back + 3 days forward
            if not teams_clean:
                return None

            start_d = (now_vn - datetime.timedelta(days=14)).strftime("%Y%m%d")
            end_d = (now_vn + datetime.timedelta(days=3)).strftime("%Y%m%d")
            date_range = f"{start_d}-{end_d}"
            leagues_to_check = _prioritize_leagues_for_teams(teams_clean)[:4]

            candidates: List[Tuple[str, Dict[str, Any]]] = []
            for lg in leagues_to_check:
                url = f"https://{TIER_C_ALLOWED_HOST}/apis/site/v2/sports/soccer/{lg}/scoreboard?dates={date_range}"
                payload, net_failed = await _get_cached_json(url)
                if net_failed:
                    return None
                if not payload:
                    continue
                sanitized = sanitize_espn_scoreboard_payload(payload, league_slug=lg, target_teams=teams_clean)
                for m in sanitized.get("matches") or []:
                    if len(teams_clean) >= 2:
                        if (
                            (_team_matches(m["home_team"], teams_clean[0]) and _team_matches(m["away_team"], teams_clean[1]))
                            or (_team_matches(m["home_team"], teams_clean[1]) and _team_matches(m["away_team"], teams_clean[0]))
                        ):
                            candidates.append((lg, m))
                    else:
                        if _team_matches(m["home_team"], teams_clean[0]) or _team_matches(m["away_team"], teams_clean[0]):
                            candidates.append((lg, m))
                if candidates:
                    break

            if not candidates:
                return None

            # MATCH_RECAP prefers FINISHED; TACTICAL_PREVIEW prefers UPCOMING
            preferred_status = "FINISHED" if intent_up == "MATCH_RECAP" else "UPCOMING"
            chosen_lg, chosen_match = candidates[0]
            for lg, m in candidates:
                if m.get("match_status") == preferred_status:
                    chosen_lg, chosen_match = lg, m
                    break

            # Fetch detailed scalar summary (possession/shots/keyEvents) for the chosen event if FINISHED/LIVE
            ev_id = str(chosen_match.get("event_id") or "").strip()
            if ev_id and chosen_match.get("match_status") in ("FINISHED", "LIVE"):
                sum_url = f"https://{TIER_C_ALLOWED_HOST}/apis/site/v2/sports/soccer/{chosen_lg}/summary?event={ev_id}"
                sum_payload, _ = await _get_cached_json(sum_url)
                if sum_payload:
                    enriched = sanitize_espn_scoreboard_payload(
                        {"events": [{"id": ev_id, "competitions": (sum_payload.get("header") or {}).get("competitions") or []}]},
                        summary_payload=sum_payload,
                        league_slug=chosen_lg,
                        target_teams=teams_clean,
                    )
                    if enriched.get("home_team") and enriched.get("away_team"):
                        # Keep kickoff_vn/score from scoreboard if summary header omitted any
                        if enriched.get("home_score") is None:
                            enriched["home_score"] = chosen_match.get("home_score")
                            enriched["away_score"] = chosen_match.get("away_score")
                        if not enriched.get("kickoff_vn"):
                            enriched["kickoff_vn"] = chosen_match.get("kickoff_vn")
                            enriched["kickoff_iso_vn"] = chosen_match.get("kickoff_iso_vn")
                        if not enriched.get("key_events") and chosen_match.get("key_events"):
                            enriched["key_events"] = list(chosen_match["key_events"])
                            enriched["timeline_events"] = list(chosen_match["timeline_events"])
                        return _scrub_external_urls(enriched)

            return _scrub_external_urls(chosen_match)
    except Exception as exc:
        logger.debug("[LiveMatchStatsAdapter] Tier C zero-crash offline fallback: %s", exc)
        return None


# =============================================================================
# STAGE 4: FIXTURE PROVIDER INTERFACE + LOCAL STORE SYNC (AIR-GAP SAFE)
# =============================================================================


def _standing_stat_int(stats_map: Dict[str, Any], *keys: str) -> Optional[int]:
    for k in keys:
        if k in stats_map and stats_map[k] is not None:
            v = _safe_int_or_float(stats_map[k])
            if v is not None:
                return int(v)
    return None


def sanitize_espn_standings_payload(
    raw_payload: Any,
    *,
    league_slug: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Strict Scalar Standings Sanitizer:
    - Trích xuất DUY NHẤT các trường số liệu bảng xếp hạng (rank, team, played, won, drawn, lost,
      goals_for, goals_against, goal_diff, points, group).
    - Tước bỏ TUYỆT ĐỐI mọi URL ngoài, logo/ảnh, mô tả văn xuôi.
    """
    comp_name = ESPN_LEAGUE_MAP.get(league_slug or "") or ""
    empty = {
        "league_slug": league_slug or "",
        "competition": _scrub_external_urls(comp_name),
        "season": None,
        "rows": [],
    }
    if not isinstance(raw_payload, dict):
        return empty

    if not comp_name:
        comp_name = _scrub_external_urls(
            _clean_text(raw_payload.get("name") or raw_payload.get("abbreviation") or league_slug or "")
        )

    season_val: Optional[str] = None
    groups: List[Tuple[str, List[Dict[str, Any]]]] = []
    children = raw_payload.get("children")
    if isinstance(children, list) and children:
        multi = len(children) > 1
        for ch in children:
            if not isinstance(ch, dict):
                continue
            st = ch.get("standings") if isinstance(ch.get("standings"), dict) else {}
            if not season_val:
                sv = st.get("seasonDisplayName") or st.get("season")
                if sv is not None:
                    season_val = re.sub(r"[^0-9/\-]", "", str(sv))[:20] or None
            entries = st.get("entries") if isinstance(st.get("entries"), list) else []
            gname = _scrub_external_urls(_clean_text(ch.get("name") or "")) if multi else ""
            if entries:
                groups.append((gname, entries))
    elif isinstance(raw_payload.get("standings"), dict):
        st = raw_payload["standings"]
        sv = st.get("seasonDisplayName") or st.get("season")
        if sv is not None:
            season_val = re.sub(r"[^0-9/\-]", "", str(sv))[:20] or None
        entries = st.get("entries") if isinstance(st.get("entries"), list) else []
        if entries:
            groups.append(("", entries))
    elif isinstance(raw_payload.get("entries"), list):
        groups.append(("", raw_payload["entries"]))
    elif isinstance(raw_payload.get("rows"), list):
        groups.append(("", raw_payload["rows"]))

    rows: List[Dict[str, Any]] = []
    for gname, entries in groups:
        for idx, ent in enumerate(entries):
            if not isinstance(ent, dict):
                continue
            if isinstance(ent.get("team"), dict):
                t_obj = ent["team"]
                team_raw = t_obj.get("displayName") or t_obj.get("shortDisplayName") or t_obj.get("name") or ""
            else:
                team_raw = ent.get("team") or ""
            team = _scrub_external_urls(_clean_text(team_raw))
            if not team:
                continue

            stats_map: Dict[str, Any] = {}
            for st_item in (ent.get("stats") or []):
                if not isinstance(st_item, dict):
                    continue
                sk = str(st_item.get("name") or st_item.get("shortDisplayName") or st_item.get("abbreviation") or "").strip().lower()
                if not sk:
                    continue
                val = st_item.get("value") if st_item.get("value") is not None else st_item.get("displayValue")
                stats_map[sk] = val

            # Also support already-flat dict rows
            for flat_k in ("rank", "played", "won", "drawn", "lost", "goals_for", "goals_against", "goal_diff", "points"):
                if flat_k in ent and flat_k not in stats_map:
                    stats_map[flat_k] = ent[flat_k]

            rank = _standing_stat_int(stats_map, "rank") or (idx + 1)
            row: Dict[str, Any] = {
                "rank": rank,
                "team": team,
                "played": _standing_stat_int(stats_map, "gamesplayed", "played", "gp"),
                "won": _standing_stat_int(stats_map, "wins", "won", "w"),
                "drawn": _standing_stat_int(stats_map, "ties", "draws", "drawn", "d"),
                "lost": _standing_stat_int(stats_map, "losses", "lost", "l"),
                "goals_for": _standing_stat_int(stats_map, "pointsfor", "goalsfor", "gf", "goals_for"),
                "goals_against": _standing_stat_int(stats_map, "pointsagainst", "goalsagainst", "ga", "goals_against"),
                "goal_diff": _standing_stat_int(stats_map, "pointdifferential", "goaldifferential", "goal_diff", "gd"),
                "points": _standing_stat_int(stats_map, "points", "pts"),
            }
            if gname:
                row["group"] = gname
            rows.append(row)

    rows.sort(key=lambda r: (str(r.get("group") or ""), int(r.get("rank") or 0)))
    return _scrub_external_urls({
        "league_slug": league_slug or "",
        "competition": comp_name,
        "season": season_val,
        "rows": rows,
    })


class FixtureProvider:
    """
    Giao diện nguồn số liệu lịch thi đấu / bảng xếp hạng có thể hoán đổi.
    Cho phép cắm thêm nhà cung cấp có API key chính thức sau này mà không sửa store hay caller.
    """

    name: str = "base"

    async def fetch_fixtures(
        self,
        league: str,
        date_from: datetime.date,
        date_to: datetime.date,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        raise NotImplementedError

    async def fetch_standings(
        self,
        league: str,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        raise NotImplementedError


class TierCScoreboardFixtureProvider(FixtureProvider):
    """Nguồn số liệu mặc định dùng duy nhất Tier C structured JSON allowlist host + URL guard + timeout cứng."""

    name: str = "tier_c_scoreboard_json"

    async def _fetch_json(
        self,
        url: str,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        if is_offline_only_mode():
            return None, "OFFLINE_ONLY"
        safe_url = _assert_tier_c_espn_url(url)
        hard_timeout = min(TIER_C_HARD_TIMEOUT_SECONDS, max(0.4, float(timeout_seconds)))
        try:
            http_timeout = httpx.Timeout(hard_timeout, connect=min(1.5, hard_timeout))
            async with httpx.AsyncClient(
                timeout=http_timeout,
                follow_redirects=False,
                verify=_TIER_C_SSL_CONTEXT,
                trust_env=False,
            ) as client:
                resp = await client.get(safe_url, headers={"Accept": "application/json"})
                if resp.status_code != 200:
                    return None, f"HTTP_{resp.status_code}"
                try:
                    data = resp.json()
                except Exception:
                    return None, "INVALID_JSON"
                if not isinstance(data, dict):
                    return None, "INVALID_JSON"
                return data, None
        except httpx.TimeoutException:
            return None, "TIMEOUT"
        except (httpx.ConnectError, httpx.ConnectTimeout, OSError):
            return None, "NETWORK_ERROR"
        except Exception:
            return None, "NETWORK_ERROR"

    async def fetch_fixtures(
        self,
        league: str,
        date_from: datetime.date,
        date_to: datetime.date,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        slug = re.sub(r"[^a-z0-9._-]", "", str(league or "").strip().lower())
        if not slug:
            return None, "INVALID_LEAGUE"
        date_range = f"{date_from.strftime('%Y%m%d')}-{date_to.strftime('%Y%m%d')}"
        url = f"https://{TIER_C_ALLOWED_HOST}/apis/site/v2/sports/soccer/{slug}/scoreboard?dates={date_range}&limit=200"
        return await self._fetch_json(url, timeout_seconds=timeout_seconds)

    async def fetch_standings(
        self,
        league: str,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        slug = re.sub(r"[^a-z0-9._-]", "", str(league or "").strip().lower())
        if not slug:
            return None, "INVALID_LEAGUE"
        url = f"https://{TIER_C_ALLOWED_HOST}/apis/v2/sports/soccer/{slug}/standings"
        return await self._fetch_json(url, timeout_seconds=timeout_seconds)


class StaticPayloadFixtureProvider(FixtureProvider):
    """Provider tĩnh nhận sẵn payload JSON mẫu (dùng cho kiểm thử offline & nạp payload mẫu)."""

    name: str = "static_payload"

    def __init__(
        self,
        fixtures_by_league: Optional[Dict[str, Dict[str, Any]]] = None,
        standings_by_league: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        self._fixtures = dict(fixtures_by_league or {})
        self._standings = dict(standings_by_league or {})

    async def fetch_fixtures(
        self,
        league: str,
        date_from: datetime.date,
        date_to: datetime.date,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        if league in self._fixtures:
            return self._fixtures[league], None
        return None, "NO_FIXTURE_PAYLOAD"

    async def fetch_standings(
        self,
        league: str,
        *,
        timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        if league in self._standings:
            return self._standings[league], None
        return None, "NO_STANDINGS_PAYLOAD"


_DEFAULT_FIXTURE_PROVIDER: FixtureProvider = TierCScoreboardFixtureProvider()


def get_default_fixture_provider() -> FixtureProvider:
    return _DEFAULT_FIXTURE_PROVIDER


def set_default_fixture_provider(provider: FixtureProvider) -> None:
    global _DEFAULT_FIXTURE_PROVIDER
    _DEFAULT_FIXTURE_PROVIDER = provider


async def sync_league_fixtures(
    league_slug: str,
    days_back: int = 7,
    days_forward: int = 21,
    *,
    provider: Optional[FixtureProvider] = None,
    raw_payload: Optional[Dict[str, Any]] = None,
    timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
) -> Dict[str, Any]:
    """
    Đồng bộ lịch thi đấu & kết quả 1 giải vào `sports_fixtures_store`.
    - Tôn trọng `SPORTY_OFFLINE_ONLY=1` (trừ khi truyền `raw_payload` trực tiếp cho unit test).
    - Khi lỗi mạng / HTTP 403 / timeout: kết thúc êm, giữ nguyên dữ liệu DB hiện có.
    - 100% qua `sanitize_espn_scoreboard_payload` -> 0 URL / logo / văn xuôi trong DB.
    """
    from app.extensions import sports_fixtures_store

    slug = str(league_slug or "").strip().lower()
    comp_name = ESPN_LEAGUE_MAP.get(slug, slug)
    base_res: Dict[str, Any] = {
        "success": False,
        "league_slug": slug,
        "competition": comp_name,
        "fetched": 0,
        "inserted": 0,
        "updated": 0,
        "skipped": 0,
        "error": None,
    }
    if not slug:
        base_res["error"] = "INVALID_LEAGUE"
        return base_res

    payload = raw_payload
    if payload is None:
        active_provider = provider or _DEFAULT_FIXTURE_PROVIDER
        if isinstance(active_provider, TierCScoreboardFixtureProvider) and is_offline_only_mode():
            base_res["error"] = "OFFLINE_ONLY"
            return base_res
        today_vn = datetime.datetime.now(VIETNAM_TZ).date()
        d_from = today_vn - datetime.timedelta(days=max(0, int(days_back)))
        d_to = today_vn + datetime.timedelta(days=max(0, int(days_forward)))
        try:
            payload, err = await active_provider.fetch_fixtures(
                slug, d_from, d_to, timeout_seconds=timeout_seconds
            )
        except Exception as exc:
            logger.debug("[FixturesSync] provider error (%s): %s", slug, exc)
            payload, err = None, "NETWORK_ERROR"
        if err or not isinstance(payload, dict):
            base_res["error"] = err or "EMPTY_RESPONSE"
            return base_res

    sanitized = sanitize_espn_scoreboard_payload(payload, league_slug=slug)
    matches = list(sanitized.get("matches") or [])
    season_obj = payload.get("season") if isinstance(payload.get("season"), dict) else {}
    season_str = re.sub(r"[^0-9/\-]", "", str(season_obj.get("year") or ""))[:20] or None

    write_res = sports_fixtures_store.upsert_synced_fixtures(
        matches,
        league_slug=slug,
        season=season_str,
    )
    base_res.update({
        "success": True,
        "fetched": len(matches),
        "inserted": int(write_res.get("inserted", 0)),
        "updated": int(write_res.get("updated", 0)),
        "skipped": int(write_res.get("skipped", 0)),
        "error": None,
    })
    return base_res


async def sync_league_standings(
    league_slug: str,
    *,
    provider: Optional[FixtureProvider] = None,
    raw_payload: Optional[Dict[str, Any]] = None,
    timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
) -> Dict[str, Any]:
    """
    Đồng bộ bảng xếp hạng 1 giải vào `sports_fixtures_store`.
    - Tôn trọng `SPORTY_OFFLINE_ONLY=1` (trừ khi truyền `raw_payload` trực tiếp).
    - Khi lỗi mạng / HTTP 403 / payload rỗng: giữ nguyên dữ liệu DB hiện có.
    """
    from app.extensions import sports_fixtures_store

    slug = str(league_slug or "").strip().lower()
    comp_name = ESPN_LEAGUE_MAP.get(slug, slug)
    base_res: Dict[str, Any] = {
        "success": False,
        "league_slug": slug,
        "competition": comp_name,
        "rows_count": 0,
        "error": None,
    }
    if not slug:
        base_res["error"] = "INVALID_LEAGUE"
        return base_res

    payload = raw_payload
    if payload is None:
        active_provider = provider or _DEFAULT_FIXTURE_PROVIDER
        if isinstance(active_provider, TierCScoreboardFixtureProvider) and is_offline_only_mode():
            base_res["error"] = "OFFLINE_ONLY"
            return base_res
        try:
            payload, err = await active_provider.fetch_standings(slug, timeout_seconds=timeout_seconds)
        except Exception as exc:
            logger.debug("[StandingsSync] provider error (%s): %s", slug, exc)
            payload, err = None, "NETWORK_ERROR"
        if err or not isinstance(payload, dict):
            base_res["error"] = err or "EMPTY_RESPONSE"
            return base_res

    sanitized = sanitize_espn_standings_payload(payload, league_slug=slug)
    rows = list(sanitized.get("rows") or [])
    if not rows:
        base_res["error"] = "EMPTY_STANDINGS"
        return base_res

    written = sports_fixtures_store.replace_standings(
        sanitized.get("competition") or comp_name,
        rows,
        season=sanitized.get("season"),
        league_slug=slug,
    )
    base_res.update({
        "success": True,
        "competition": sanitized.get("competition") or comp_name,
        "rows_count": written,
        "error": None,
    })
    return base_res


async def sync_all_leagues(
    *,
    leagues: Optional[Sequence[str]] = None,
    days_back: int = 7,
    days_forward: int = 21,
    include_standings: bool = True,
    provider: Optional[FixtureProvider] = None,
    timeout_seconds: float = TIER_C_HARD_TIMEOUT_SECONDS,
) -> Dict[str, Any]:
    """
    Đồng bộ toàn bộ các giải trong `ESPN_LEAGUE_MAP` (mặc định 8 giải).
    - Rút ngắn ngay khi gặp `OFFLINE_ONLY`, `NETWORK_ERROR`, `TIMEOUT` hoặc `HTTP_403` để không treo scheduler.
    - Ghi nhận trạng thái (`last_error`, `last_success_at`) vào `sports_fixtures_store` và luôn giữ dữ liệu cũ khi lỗi.
    """
    from app.extensions import sports_fixtures_store

    active_provider = provider or _DEFAULT_FIXTURE_PROVIDER
    target_leagues = [str(lg).strip().lower() for lg in (leagues or ESPN_LEAGUE_ORDER) if str(lg).strip()]
    per_league: Dict[str, Dict[str, Any]] = {}
    total_inserted = 0
    total_updated = 0
    total_standings_rows = 0
    synced_leagues: List[str] = []
    failed_leagues: List[str] = []
    first_error: Optional[str] = None
    short_circuit_err: Optional[str] = None

    if isinstance(active_provider, TierCScoreboardFixtureProvider) and is_offline_only_mode():
        sports_fixtures_store.record_sync_result(
            success=False,
            error="OFFLINE_ONLY",
            per_league={},
            provider=active_provider.name,
        )
        return {
            "success": False,
            "offline": True,
            "provider": active_provider.name,
            "inserted": 0,
            "updated": 0,
            "standings_rows": 0,
            "synced_leagues": [],
            "failed_leagues": target_leagues,
            "error": "OFFLINE_ONLY",
            "per_league": {},
            "status": sports_fixtures_store.get_sync_status(),
        }

    for slug in target_leagues:
        if short_circuit_err is not None:
            per_league[slug] = {"fixtures_error": short_circuit_err, "standings_error": short_circuit_err if include_standings else None}
            failed_leagues.append(slug)
            continue

        fx_res = await sync_league_fixtures(
            slug,
            days_back=days_back,
            days_forward=days_forward,
            provider=active_provider,
            timeout_seconds=timeout_seconds,
        )
        entry: Dict[str, Any] = {
            "competition": fx_res["competition"],
            "fetched": fx_res["fetched"],
            "inserted": fx_res["inserted"],
            "updated": fx_res["updated"],
            "fixtures_error": fx_res["error"],
        }
        if fx_res["success"]:
            total_inserted += fx_res["inserted"]
            total_updated += fx_res["updated"]
            synced_leagues.append(slug)
        else:
            err = fx_res["error"] or "SYNC_FAILED"
            if first_error is None:
                first_error = err
            failed_leagues.append(slug)
            if err in ("OFFLINE_ONLY", "NETWORK_ERROR", "TIMEOUT", "HTTP_403"):
                short_circuit_err = err
                per_league[slug] = entry
                continue

        if include_standings:
            st_res = await sync_league_standings(
                slug,
                provider=active_provider,
                timeout_seconds=timeout_seconds,
            )
            entry["standings_rows"] = st_res["rows_count"]
            entry["standings_error"] = st_res["error"]
            if st_res["success"]:
                total_standings_rows += st_res["rows_count"]
            elif first_error is None and st_res["error"]:
                first_error = st_res["error"]
        per_league[slug] = entry

    any_ok = bool(synced_leagues) or total_standings_rows > 0
    overall_error = None if (any_ok and not failed_leagues) else first_error
    sports_fixtures_store.record_sync_result(
        success=any_ok,
        error=overall_error,
        per_league=per_league,
        provider=active_provider.name,
    )
    return {
        "success": any_ok,
        "offline": False,
        "provider": active_provider.name,
        "inserted": total_inserted,
        "updated": total_updated,
        "standings_rows": total_standings_rows,
        "synced_leagues": synced_leagues,
        "failed_leagues": failed_leagues,
        "error": overall_error,
        "per_league": per_league,
        "status": sports_fixtures_store.get_sync_status(),
    }


__all__ = [
    "ESPN_LEAGUE_MAP",
    "ESPN_LEAGUE_ORDER",
    "TIER_C_ALLOWED_HOST",
    "TIER_C_HARD_TIMEOUT_SECONDS",
    "TIER_C_CACHE_TTL_SECONDS",
    "FixtureProvider",
    "TierCScoreboardFixtureProvider",
    "StaticPayloadFixtureProvider",
    "get_default_fixture_provider",
    "set_default_fixture_provider",
    "is_offline_only_mode",
    "clear_tier_c_cache",
    "extract_inline_match_facts_from_text",
    "resolve_internal_sporty_matchday",
    "sanitize_espn_scoreboard_payload",
    "sanitize_espn_standings_payload",
    "fetch_espn_match_telemetry",
    "sync_league_fixtures",
    "sync_league_standings",
    "sync_all_leagues",
]
