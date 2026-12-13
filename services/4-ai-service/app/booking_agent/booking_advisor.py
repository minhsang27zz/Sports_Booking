"""
SPORTY AI Booking Concierge - Consultative Recommendation Engine (Pillar 3).
File: services/4-ai-service/app/booking_agent/booking_advisor.py

Strict ZERO-HALLUCINATION contract:
- Every field, branch, price, discount %, voucher code, weather metric, rating,
  booking history, facility alert, and matchmaking post comes strictly from live
  microservices (5001, 5002) or existing AI engines (weather_service,
  demand_predictor, review_sentiment_alert_engine).
- Graceful degradation on empty/failed upstream calls; never invents data.
"""

from __future__ import annotations

import asyncio
from collections import Counter
import datetime
import os
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional, Tuple

# Offline Air-Gapped Guard: ensure local HF/Transformers cache never attempts external downloads on startup
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")

import httpx

from app.demand_forecasting.predictor import demand_predictor
from app.dynamic_pricing.weather_service import weather_service
from app.extensions.review_sentiment_alert import review_sentiment_alert_engine

try:
    from app.database.connection import get_connection
except Exception:  # pragma: no cover
    get_connection = None  # type: ignore


IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
BOOKING_DB_NAME = os.getenv("BOOKING_DB_NAME", "sporty_booking_db").strip()

DEFAULT_BRANCH_IDS: Tuple[int, ...] = (1, 2, 3)

CANONICAL_SPORT_KEYS: Tuple[str, ...] = (
    "football",
    "badminton",
    "tennis",
    "basketball",
    "pickleball",
    "volleyball",
)

SPORT_KEY_TO_VN: Dict[str, str] = {
    "football": "Bóng đá",
    "badminton": "Cầu lông",
    "tennis": "Tennis",
    "basketball": "Bóng rổ",
    "pickleball": "Pickleball",
    "volleyball": "Bóng chuyền",
}

SPORT_ALIASES: Dict[str, Tuple[str, ...]] = {
    "football": ("bong da", "da banh", "da bong", "futsal", "football", "soccer", "san bong"),
    "badminton": ("cau long", "danh cau", "cau lnog", "cau logn", "badminton"),
    "tennis": ("tennis", "quan vot"),
    "basketball": ("bong ro", "san ro", "basketball"),
    "pickleball": ("pickleball", "pikleball", "pickle"),
    "volleyball": ("bong chuyen", "volleyball"),
}

OUTDOOR_SPORT_KEYS = frozenset({"football", "tennis"})

INDOOR_KEYWORDS: Tuple[str, ...] = (
    "cau long",
    "badminton",
    "bong ro",
    "basketball",
    "trong nha",
    "mai che",
    "indoor",
)

OUTDOOR_EXCLUSION_KEYWORDS: Tuple[str, ...] = (
    "ngoai troi",
    "outdoor",
)

CANCELLED_STATUSES = frozenset({
    "cancelled",
    "canceled",
    "da huy",
    "het han",
    "expired",
})

BRANCH_ALIAS_MAP: Dict[str, Tuple[str, ...]] = {
    "quan 1": ("quan 1", "q1", "q.1", "district 1"),
    "quan 7": ("quan 7", "q7", "q.7", "district 7"),
    "thu duc": ("thu duc", "td", "tp thu duc", "tp. thu duc"),
}

BRANCH_KEY_TO_ID: Dict[str, int] = {
    "quan 1": 1,
    "quan 7": 2,
    "thu duc": 3,
}

BRANCH_ID_TO_DISPLAY: Dict[int, str] = {
    1: "SPORTY Quận 1",
    2: "SPORTY Quận 7",
    3: "SPORTY Thủ Đức",
}

LIVE_TOURNAMENT_STATUSES = frozenset({"REGISTRATION_OPEN", "UPCOMING"})

# Bounded per-session tournament cross-sell tracker:
# session_key -> { tournament_slug: monotonic_timestamp }
_CROSS_SELL_SESSION_SEEN: Dict[str, Dict[str, float]] = {}
_CROSS_SELL_TTL_SECONDS: float = 3600.0
_CROSS_SELL_MAX_SESSIONS: int = 2000


def _prune_cross_sell_tracker(now: Optional[float] = None) -> None:
    """Evicts expired tournament cross-sell entries and caps total tracked sessions."""
    ts = time.monotonic() if now is None else float(now)
    expired_sessions: List[str] = []
    for skey, slugs_map in list(_CROSS_SELL_SESSION_SEEN.items()):
        fresh = {slug: seen_at for slug, seen_at in slugs_map.items() if (ts - seen_at) < _CROSS_SELL_TTL_SECONDS}
        if fresh:
            _CROSS_SELL_SESSION_SEEN[skey] = fresh
        else:
            expired_sessions.append(skey)
    for skey in expired_sessions:
        _CROSS_SELL_SESSION_SEEN.pop(skey, None)

    if len(_CROSS_SELL_SESSION_SEEN) > _CROSS_SELL_MAX_SESSIONS:
        ordered = sorted(
            _CROSS_SELL_SESSION_SEEN.items(),
            key=lambda kv: max(kv[1].values()) if kv[1] else 0.0,
        )
        overflow = len(_CROSS_SELL_SESSION_SEEN) - _CROSS_SELL_MAX_SESSIONS
        for skey, _ in ordered[:overflow]:
            _CROSS_SELL_SESSION_SEEN.pop(skey, None)


def _resolve_cross_sell_session_key(
    session_id: Optional[str],
    user_id: Optional[int] = None,
) -> Optional[str]:
    clean_sid = str(session_id or "").strip()
    if clean_sid:
        return f"sid:{clean_sid}"
    uid = _safe_int(user_id)
    if uid is not None and uid > 0:
        return f"uid:{uid}"
    return None


def has_seen_tournament_cross_sell(
    session_id: Optional[str],
    slug: str,
    *,
    user_id: Optional[int] = None,
    history_texts: Optional[List[str]] = None,
) -> bool:
    """
    Returns True if `(session_key, tournament_slug)` was already suggested in this session
    (either via bounded in-memory TTL tracker OR conversation history scan for `/events/{slug}`).
    """
    clean_slug = str(slug or "").strip().lower()
    if not clean_slug:
        return True

    now = time.monotonic()
    _prune_cross_sell_tracker(now)

    skey = _resolve_cross_sell_session_key(session_id, user_id)
    if skey:
        seen_map = _CROSS_SELL_SESSION_SEEN.get(skey)
        if seen_map and clean_slug in seen_map and (now - seen_map[clean_slug]) < _CROSS_SELL_TTL_SECONDS:
            return True

    if history_texts:
        marker = f"/events/{clean_slug}"
        for msg in history_texts:
            if marker in str(msg or "").lower():
                return True
    return False


def mark_tournament_cross_sell_seen(
    session_id: Optional[str],
    slug: str,
    *,
    user_id: Optional[int] = None,
) -> None:
    """Records `(session_key, tournament_slug)` in the bounded TTL tracker."""
    clean_slug = str(slug or "").strip().lower()
    skey = _resolve_cross_sell_session_key(session_id, user_id)
    if not clean_slug or not skey:
        return
    now = time.monotonic()
    _prune_cross_sell_tracker(now)
    bucket = _CROSS_SELL_SESSION_SEEN.setdefault(skey, {})
    bucket[clean_slug] = now
    if len(_CROSS_SELL_SESSION_SEEN) > _CROSS_SELL_MAX_SESSIONS:
        _prune_cross_sell_tracker(now)


def clear_cross_sell_tracker(session_id: Optional[str] = None, user_id: Optional[int] = None) -> None:
    """Clears one session or the entire cross-sell tracker (useful in automated tests)."""
    if session_id is None and user_id is None:
        _CROSS_SELL_SESSION_SEEN.clear()
        return
    skey = _resolve_cross_sell_session_key(session_id, user_id)
    if skey:
        _CROSS_SELL_SESSION_SEEN.pop(skey, None)


def _format_event_datetime_vn(raw_dt: Any) -> Optional[str]:
    """Formats ISO/SQL datetime cleanly as `dd/mm/yyyy HH:MM` (or `dd/mm/yyyy`) without hallucination."""
    if not raw_dt:
        return None
    s = str(raw_dt).strip()
    if not s:
        return None
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?", s)
    if m:
        yyyy, mm, dd, hh, mi = m.groups()
        if hh is not None and mi is not None:
            return f"{dd}/{mm}/{yyyy} {hh}:{mi}"
        return f"{dd}/{mm}/{yyyy}"
    return s


def _format_vnd_compact(value: float | int) -> str:
    return f"{int(round(float(value or 0))):,}".replace(",", ".") + "đ"


def detect_tournament_intent(message: str) -> Dict[str, Any]:
    """
    Deterministic, 0% GPU Vietnamese NLU detector for `check_tournaments`.
    Recognizes questions about upcoming/open tournaments, competitions, entry fees,
    early bird discounts, prize pools, rules, remaining slots, or explicit `/events/{slug}`.
    Carefully excludes private tournament deposit policies and regular court booking queries.
    """
    raw = str(message or "")
    norm = _normalize_text(raw)

    slug_match = re.search(r"/events/([a-z0-9][a-z0-9-]{1,119})", raw.lower())
    slug = slug_match.group(1) if slug_match else None

    sport_type = _sport_to_key(norm)
    if sport_type == "all":
        sport_type = None

    branch: Optional[str] = None
    branch_id: Optional[int] = None
    for canonical, aliases in BRANCH_ALIAS_MAP.items():
        if any(_contains_phrase(norm, alias) for alias in aliases):
            branch = canonical
            branch_id = BRANCH_KEY_TO_ID.get(canonical)
            break

    want_rules = bool(re.search(r"\b(?:the le|dieu le|the thuc|hinh thuc thi dau|quy dinh giai)\b", norm))
    want_prize = bool(re.search(r"\b(?:giai thuong|tong giai thuong|co cau giai thuong|phan thuong|prize)\b", norm))
    want_early_bird = bool(re.search(r"\b(?:early\s*bird|dang ky som|uu dai som|giam gia som)\b", norm))
    want_fee = bool(re.search(r"\b(?:le phi|phi tham gia|phi dang ky|dong phi)\b", norm))
    want_slots = bool(re.search(r"\b(?:con suat|bao nhieu suat|het suat|suat dang ky|suat tham gia|con cho dang ky)\b", norm))

    # Exclude private-event rental policy FAQ questions ("chính sách đặt cọc tổ chức giải đấu")
    is_private_org_policy = bool(
        re.search(
            r"\b(?:dat coc giai|chinh sach (?:dat coc|to chuc) giai|tu to chuc giai|thue nguyen cum san|quy dinh to chuc giai)\b",
            norm,
        )
    )
    if is_private_org_policy and not slug:
        return {
            "is_tournament_query": False,
            "sport_type": sport_type,
            "branch": branch,
            "branch_id": branch_id,
            "slug": None,
            "want_rules": want_rules,
            "want_prize": want_prize,
            "want_early_bird": want_early_bird,
            "want_fee": want_fee,
            "want_slots": want_slots,
        }

    # Explicit tournament / cup / competition cues (avoiding false positives like "giải đáp", "giải phóng", "giải thích")
    has_tournament_noun = bool(
        re.search(
            r"\b(?:"
            r"giai\s+(?:dau|bong da|cau long|tennis|quan vot|bong ro|pickleball|bong chuyen|"
            r"phong trao|mo rong|giao huu|cuoi tuan|the thao|nao|sap toi|dang mo|thuong|"
            r"o|tai|quan|q\s*[17]|thu duc|moi|vo dich|tranh cup)|"
            r"co\s+giai\b|"
            r"tranh\s+cup|"
            r"cup\s+(?:cuoi tuan|mo rong|bong da|cau long|tennis|bong ro|pickleball|sporty|"
            r"phong trao|giao huu|quan|thu duc|nao|sap toi|dang mo|mua|xuan|he|thu|dong|tu hung)|"
            r"tournament|"
            r"su kien giai|"
            r"cong dang ky|"
            r"mo dang ky|"
            r"lich thi dau"
            r")\b",
            norm,
        )
    )

    is_query = bool(
        slug
        or has_tournament_noun
        or want_fee
        or want_early_bird
        or want_prize
        or want_slots
        or want_rules
    )

    return {
        "is_tournament_query": is_query,
        "sport_type": sport_type,
        "branch": branch,
        "branch_id": branch_id,
        "slug": slug,
        "want_rules": want_rules,
        "want_prize": want_prize,
        "want_early_bird": want_early_bird,
        "want_fee": want_fee,
        "want_slots": want_slots,
    }


def _normalize_text(text: Any) -> str:
    raw = str(text or "")
    nfd = unicodedata.normalize("NFD", raw.lower().replace("đ", "d"))
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn").strip()


def _contains_phrase(normalized_text: str, phrase: str) -> bool:
    if not normalized_text or not phrase:
        return False
    return bool(re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", normalized_text))


def _sport_to_key(raw: Optional[str]) -> Optional[str]:
    norm = _normalize_text(raw)
    if not norm:
        return None
    if norm in ("all", "tat ca", "moi mon"):
        return "all"
    for key, aliases in SPORT_ALIASES.items():
        if norm == key or any(_contains_phrase(norm, alias) or alias in norm for alias in aliases):
            return key
    return None


def _sport_to_vn(raw: Optional[str]) -> Optional[str]:
    if not raw or not str(raw).strip():
        return None
    key = _sport_to_key(raw)
    if key and key in SPORT_KEY_TO_VN:
        return SPORT_KEY_TO_VN[key]
    cleaned = str(raw).strip()
    return cleaned[:1].upper() + cleaned[1:]


def _format_vnd(value: float | int) -> str:
    return f"{int(round(float(value or 0))):,}".replace(",", ".") + " đ"


def _safe_int(value: Any) -> Optional[int]:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return None


def _safe_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    try:
        val = float(value)
        return val if val == val else None  # reject NaN
    except (TypeError, ValueError):
        return None


def _has_rain_risk(weather: Optional[Dict[str, Any]]) -> bool:
    if not isinstance(weather, dict):
        return False
    if bool(weather.get("is_raining")):
        return True
    prob = _safe_float(weather.get("rain_probability"))
    return prob is not None and prob >= 60.0


def _parse_hhmm_to_minutes(raw: Optional[str]) -> Optional[int]:
    if not raw:
        return None
    s = str(raw).strip()
    m = re.search(r"(\d{1,2})(?::(\d{2}))?", s)
    if not m:
        return None
    hour = int(m.group(1))
    minute = int(m.group(2) or 0)
    if hour == 24 and minute == 0:
        return 24 * 60
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return hour * 60 + minute


def _parse_time_windows(window_str: Optional[str]) -> List[Tuple[int, int]]:
    if not window_str:
        return []
    s = str(window_str).strip()
    if not s or _normalize_text(s) in ("all", "tat ca", "00:00-24:00"):
        return []
    windows: List[Tuple[int, int]] = []
    for seg in re.split(r"[,;]", s):
        m = re.search(
            r"(\d{1,2}(?::\d{2})?)\s*[-–~]\s*(\d{1,2}(?::\d{2})?)",
            seg.strip(),
        )
        if not m:
            continue
        start_min = _parse_hhmm_to_minutes(m.group(1))
        end_min = _parse_hhmm_to_minutes(m.group(2))
        if start_min is not None and end_min is not None and end_min > start_min:
            windows.append((start_min, end_min))
    return windows


def _slot_matches_time_window(slot_time: Optional[str], window_str: Optional[str]) -> bool:
    if not slot_time or not window_str:
        return True
    windows = _parse_time_windows(window_str)
    if not windows:
        return True
    # Extract start time from either "15:00" or "15:00-17:00"
    start_part = str(slot_time).split("-")[0].strip()
    slot_min = _parse_hhmm_to_minutes(start_part)
    if slot_min is None:
        return True
    return any(w_start <= slot_min < w_end for w_start, w_end in windows)


def _parse_string_list(raw: Any) -> List[str]:
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(item).strip() for item in raw if str(item or "").strip()]
    s = str(raw).strip()
    if not s:
        return []
    if s.startswith("["):
        try:
            import json

            parsed = json.loads(s)
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item or "").strip()]
        except Exception:
            pass
    return [part.strip() for part in re.split(r"[,;|]", s) if part.strip()]


def _extract_list_payload(payload: Any, keys: Tuple[str, ...] = ("data", "banners")) -> List[Dict[str, Any]]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for k in keys:
            val = payload.get(k)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
    return []


def _extract_match_time_slot(item: Dict[str, Any]) -> Optional[str]:
    play_time = str(item.get("play_time") or "").strip()
    if play_time:
        # Format from MatchmakingService: "19:00 - 20:30 • 13/11/2026"
        slot_part = play_time.split("•")[0].strip()
        if re.search(r"\d{1,2}:\d{2}", slot_part):
            return slot_part
    raw_time = str(item.get("match_time") or "").strip()
    if not raw_time:
        return None
    if "T" in raw_time:
        raw_time = raw_time.split("T", 1)[1]
    m = re.match(r"(\d{2}:\d{2})", raw_time)
    return m.group(1) if m else None


def _branch_matches_filter(branch_filter: str, branch_name: Optional[str], branch_id: Optional[int] = None) -> bool:
    flt_norm = _normalize_text(branch_filter)
    if not flt_norm:
        return True
    flt_int = _safe_int(flt_norm)
    if flt_int is not None and branch_id is not None and flt_int == branch_id:
        return True
    name_norm = _normalize_text(branch_name)
    if not name_norm:
        return False
    if flt_norm in name_norm or name_norm in flt_norm:
        return True
    for canonical, aliases in BRANCH_ALIAS_MAP.items():
        if any(_contains_phrase(flt_norm, a) or flt_norm == a for a in aliases):
            if _contains_phrase(name_norm, canonical) or any(_contains_phrase(name_norm, a) for a in aliases):
                return True
    return False


def _infer_branch_id_from_name(branch_name: Optional[str]) -> int:
    norm = _normalize_text(branch_name)
    if "quan 7" in norm or "q7" in norm:
        return 2
    if "thu duc" in norm:
        return 3
    return 1


def _fetch_user_bookings_from_db(user_id: int) -> Optional[List[Dict[str, Any]]]:
    """Read-only parameterized fallback when 5002 /api/auth/bookings omits user_id scoping."""
    if get_connection is None:
        return None
    conn = None
    try:
        conn = get_connection(BOOKING_DB_NAME)
        if not conn:
            return None
        with conn.cursor(as_dict=True) as cursor:
            cursor.execute(
                """
                SELECT TOP 30
                    id, user_id, field_id, field_name, branch_name,
                    booking_status, status, payment_status, created_at
                FROM dbo.bookings
                WHERE user_id = %s
                ORDER BY created_at DESC
                """,
                (int(user_id),),
            )
            rows = cursor.fetchall() or []
            return [dict(r) for r in rows]
    except Exception:
        return None
    finally:
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass


class BookingAdvisor:
    """
    Consultative Recommendation Engine for SPORTY AI Booking Concierge.
    Integrates live Catalog, Reviews, Promotions, Matchmaking, WeatherService,
    ML DemandPredictor, and ReviewSentimentAlertEngine with strict zero-hallucination guarantees.
    """

    def __init__(
        self,
        *,
        catalog_url: Optional[str] = None,
        booking_url: Optional[str] = None,
        cache_ttl_seconds: float = 60.0,
    ) -> None:
        self.catalog_url = (catalog_url or IDENTITY_SERVICE_URL).rstrip("/")
        self.booking_url = (booking_url or BOOKING_SERVICE_URL).rstrip("/")
        self.cache_ttl_seconds = float(cache_ttl_seconds)

        self._catalog_cache: Optional[Tuple[float, Dict[str, Any]]] = None
        self._ratings_cache: Optional[Tuple[float, Dict[int, Dict[str, Any]]]] = None

    def clear_cache(self) -> None:
        """Clears in-memory TTL caches (useful for testing or live catalog refreshes)."""
        self._catalog_cache = None
        self._ratings_cache = None

    # ------------------------------------------------------------------
    # 1. Catalog Summary
    # ------------------------------------------------------------------
    async def get_catalog_summary(self) -> Dict[str, Any]:
        """
        Fetches active fields and branches from Identity/Catalog service (60s TTL cache).
        Returns ONLY sports actually present in active fields.
        """
        now = time.monotonic()
        if self._catalog_cache and (now - self._catalog_cache[0]) < self.cache_ttl_seconds:
            return self._catalog_cache[1]

        raw_fields: List[Dict[str, Any]] = []
        raw_branches: List[Dict[str, Any]] = []
        fetched_any = False

        async def _get_json(client: httpx.AsyncClient, url: str) -> Any:
            try:
                resp = await client.get(url)
                if resp.status_code == 200:
                    return resp.json()
            except Exception:
                return None
            return None

        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                fields_payload, branches_payload = await asyncio.gather(
                    _get_json(client, f"{self.catalog_url}/api/fields"),
                    _get_json(client, f"{self.catalog_url}/api/branches"),
                )
            if fields_payload is not None:
                raw_fields = _extract_list_payload(fields_payload, ("data",))
                fetched_any = True
            if branches_payload is not None:
                raw_branches = _extract_list_payload(branches_payload, ("data",))
                fetched_any = True
        except Exception:
            pass

        active_fields = [
            row
            for row in raw_fields
            if str(row.get("status", "active")).strip().lower() == "active"
        ]
        active_branches = [
            row
            for row in raw_branches
            if str(row.get("status", "active")).strip().lower() == "active"
        ]

        fields_by_id: Dict[int, Dict[str, Any]] = {}
        found_keys: List[str] = []
        found_custom_vn: List[str] = []

        for field in active_fields:
            fid = _safe_int(field.get("id"))
            if fid is not None:
                fields_by_id[fid] = field
            raw_type = field.get("type") or field.get("sport_type") or ""
            key = _sport_to_key(raw_type) or _sport_to_key(field.get("name"))
            if key and key != "all":
                if key not in found_keys:
                    found_keys.append(key)
            else:
                vn = _sport_to_vn(raw_type)
                if vn and vn not in found_custom_vn:
                    found_custom_vn.append(vn)

        ordered_keys = [k for k in CANONICAL_SPORT_KEYS if k in found_keys]
        ordered_keys.extend(k for k in found_keys if k not in ordered_keys)

        supported_sports = [SPORT_KEY_TO_VN.get(k, k) for k in ordered_keys]
        for custom in found_custom_vn:
            if custom not in supported_sports:
                supported_sports.append(custom)

        summary = {
            "fields": active_fields,
            "fields_by_id": fields_by_id,
            "branches": active_branches,
            "supported_sports": supported_sports,
            "supported_sport_keys": ordered_keys,
        }

        if fetched_any:
            self._catalog_cache = (now, summary)
        return summary

    # ------------------------------------------------------------------
    # 2. Facility Alerts Map
    # ------------------------------------------------------------------
    async def get_facility_alerts_map(self) -> Dict[int, Dict[str, Any]]:
        """
        Queries review_sentiment_alert_engine for active facility alerts and maps:
        field_id -> {"severity": "CRITICAL_ALERT" | "WARNING", "aspect": ..., "summary": ...}.
        """
        alerts_map: Dict[int, Dict[str, Any]] = {}
        try:
            alerts = review_sentiment_alert_engine.generate_facility_alerts()
            if not isinstance(alerts, list):
                return {}
            severity_rank = {"CRITICAL_ALERT": 2, "WARNING": 1}
            for item in alerts:
                if not isinstance(item, dict):
                    continue
                if str(item.get("status", "active")).lower() != "active":
                    continue
                fid = _safe_int(item.get("field_id"))
                if fid is None:
                    continue
                severity = str(item.get("severity") or "WARNING").upper()
                if severity not in severity_rank:
                    continue
                aspect = str(item.get("aspect") or "").strip() or "facility"
                aspect_vn = str(item.get("aspect_vn") or aspect).strip()
                neg_count = _safe_int(item.get("negative_reviews_count")) or 0
                if severity == "CRITICAL_ALERT":
                    summary = (
                        f"Cảnh báo bảo trì ({aspect_vn}): ghi nhận {neg_count} phản hồi tiêu cực gần đây — "
                        "hệ thống không ưu tiên đề xuất sân này."
                    )
                else:
                    summary = f"Lưu ý cơ sở vật chất ({aspect_vn}): có {neg_count} phản hồi cần theo dõi gần đây."

                existing = alerts_map.get(fid)
                if existing and severity_rank.get(existing["severity"], 0) >= severity_rank[severity]:
                    continue
                alerts_map[fid] = {
                    "severity": severity,
                    "aspect": aspect,
                    "aspect_vn": aspect_vn,
                    "negative_reviews_count": neg_count,
                    "summary": summary,
                }
        except Exception:
            return {}
        return alerts_map

    # ------------------------------------------------------------------
    # 3. Field Ratings Map
    # ------------------------------------------------------------------
    async def get_field_ratings_map(self) -> Dict[int, Dict[str, Any]]:
        """
        Aggregates real reviews from GET {IDENTITY_SERVICE_URL}/api/reviews (cached ~60s)
        into field_id -> {"avg_rating": float, "review_count": int} ONLY for reviewed fields.
        """
        now = time.monotonic()
        if self._ratings_cache and (now - self._ratings_cache[0]) < self.cache_ttl_seconds:
            return self._ratings_cache[1]

        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                resp = await client.get(f"{self.catalog_url}/api/reviews")
                if resp.status_code != 200:
                    return {}
                rows = _extract_list_payload(resp.json(), ("data",))
        except Exception:
            return {}

        buckets: Dict[int, List[float]] = {}
        for row in rows:
            fid = _safe_int(row.get("field_id") or row.get("fieldId"))
            rating = _safe_float(row.get("rating"))
            if fid is None or rating is None or not (1.0 <= rating <= 5.0):
                continue
            buckets.setdefault(fid, []).append(rating)

        ratings_map: Dict[int, Dict[str, Any]] = {
            fid: {
                "avg_rating": round(sum(vals) / len(vals), 1),
                "review_count": len(vals),
            }
            for fid, vals in buckets.items()
            if vals
        }
        self._ratings_cache = (now, ratings_map)
        return ratings_map

    # ------------------------------------------------------------------
    # 4. Indoor / Covered Detection
    # ------------------------------------------------------------------
    def is_indoor_field(self, field_meta: Optional[Dict[str, Any]]) -> bool:
        """
        Detects indoor/covered courts strictly from real field name/type/description:
        matches cầu lông, badminton, bóng rổ, trong nhà, mái che, indoor;
        explicitly excludes ngoài trời / outdoor.
        """
        if not isinstance(field_meta, dict) or not field_meta:
            return False

        combined = _normalize_text(
            " ".join(
                str(field_meta.get(k) or "")
                for k in ("name", "fieldName", "type", "sport_type", "description")
            )
        )
        if any(excl in combined for excl in OUTDOOR_EXCLUSION_KEYWORDS):
            return False
        if isinstance(field_meta.get("is_indoor"), bool) and field_meta["is_indoor"]:
            return True
        return any(kw in combined for kw in INDOOR_KEYWORDS)

    # ------------------------------------------------------------------
    # 5. Weather Advisory
    # ------------------------------------------------------------------
    async def get_weather_advisory(
        self,
        branch_id: Optional[int] = None,
        sport: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Fetches real/cached weather from weather_service for requested branch (or branches 1, 2, 3).
        """
        target_ids = [int(branch_id)] if branch_id is not None else list(DEFAULT_BRANCH_IDS)

        async def _fetch_branch(bid: int) -> Tuple[int, Optional[Dict[str, Any]]]:
            try:
                data = await weather_service.get_weather(bid)
                return bid, data if isinstance(data, dict) else None
            except Exception:
                return bid, None

        pairs = await asyncio.gather(*(_fetch_branch(bid) for bid in target_ids))
        branches: Dict[int, Dict[str, Any]] = {bid: w for bid, w in pairs if w is not None}

        primary: Optional[Dict[str, Any]] = None
        if branch_id is not None:
            primary = branches.get(int(branch_id))
        elif branches:
            rainy_candidates = [w for w in branches.values() if _has_rain_risk(w)]
            if rainy_candidates:
                primary = max(
                    rainy_candidates,
                    key=lambda w: (bool(w.get("is_raining")), _safe_float(w.get("rain_probability")) or 0.0),
                )
            else:
                primary = branches.get(1) or next(iter(branches.values()))

        sport_key = _sport_to_key(sport)
        outdoor_sport = sport_key in OUTDOOR_SPORT_KEYS
        is_rain_risk = _has_rain_risk(primary)
        recommend_indoor = bool(is_rain_risk and outdoor_sport)

        warning_text: Optional[str] = None
        if is_rain_risk and primary:
            bname = primary.get("branch_name") or f"Chi nhánh #{primary.get('branch_id', '')}"
            desc = primary.get("weather_description") or "có khả năng mưa"
            rain_prob = _safe_int(primary.get("rain_probability"))
            prob_txt = f" (xác suất mưa {rain_prob}%)" if rain_prob is not None else ""
            if recommend_indoor:
                warning_text = (
                    f"Cảnh báo mưa tại {bname}: {desc}{prob_txt}. "
                    "Môn ngoài trời có thể bị ảnh hưởng — bạn nên ưu tiên sân có mái che hoặc chuyển sang sân trong nhà."
                )
            else:
                warning_text = (
                    f"Cảnh báo thời tiết tại {bname}: {desc}{prob_txt}. "
                    "Các sân ngoài trời có thể bị ảnh hưởng bởi mưa."
                )

        return {
            "branches": branches,
            "primary": primary,
            "is_rain_risk": is_rain_risk,
            "outdoor_sport": outdoor_sport,
            "warning_text": warning_text,
            "recommend_indoor": recommend_indoor,
        }

    # ------------------------------------------------------------------
    # 6. Multi-Factor Scoring & Enrichment
    # ------------------------------------------------------------------
    async def score_and_enrich_options(
        self,
        options: List[Dict[str, Any]],
        fields_by_id: Dict[int, Dict[str, Any]],
        criteria: Dict[str, Any],
        *,
        indoor_pref: Optional[bool] = None,
        preferred_field_ids: Optional[List[int]] = None,
    ) -> List[Dict[str, Any]]:
        """
        Scores, sorts, and enriches 2-booking-service quote options using ONLY real signals:
        pricing/dynamic discount, ML occupancy, real reviews, real facility alerts, branch weather,
        indoor preference, and user history tie-breaker.
        Preserves all required quote keys without mutating input dicts.
        """
        if not options:
            return []

        criteria = criteria or {}
        fields_lookup: Dict[int, Dict[str, Any]] = {}
        for k, v in (fields_by_id or {}).items():
            ik = _safe_int(k)
            if ik is not None and isinstance(v, dict):
                fields_lookup[ik] = v

        ratings_map, alerts_map = await asyncio.gather(
            self.get_field_ratings_map(),
            self.get_facility_alerts_map(),
        )

        # Resolve branch_id per option and fetch branch weather once per unique branch
        option_branch_ids: List[int] = []
        unique_branch_ids: List[int] = []
        for opt in options:
            fid = _safe_int(opt.get("fieldId"))
            fmeta = fields_lookup.get(fid) if fid is not None else None
            bid = _safe_int(fmeta.get("branch_id")) if isinstance(fmeta, dict) else None
            if bid is None:
                sb = opt.get("slotBreakdown")
                if isinstance(sb, list) and sb and isinstance(sb[0], dict):
                    bid = _safe_int(sb[0].get("branchId") or sb[0].get("branch_id"))
            if bid is None:
                bid = _infer_branch_id_from_name(opt.get("branchName"))
            option_branch_ids.append(bid)
            if bid not in unique_branch_ids:
                unique_branch_ids.append(bid)

        async def _safe_weather(bid: int) -> Tuple[int, Optional[Dict[str, Any]]]:
            try:
                w = await weather_service.get_weather(bid)
                return bid, w if isinstance(w, dict) else None
            except Exception:
                return bid, None

        weather_pairs = await asyncio.gather(*(_safe_weather(bid) for bid in unique_branch_ids))
        weather_by_branch: Dict[int, Dict[str, Any]] = {
            bid: w for bid, w in weather_pairs if w is not None
        }

        totals = [float(_safe_float(o.get("total")) or 0.0) for o in options]
        min_total = min(totals) if totals else 0.0
        max_total = max(totals) if totals else 0.0

        pref_id_set = {
            fid for x in (preferred_field_ids or []) if (fid := _safe_int(x)) is not None
        }
        any_rain_risk = any(_has_rain_risk(w) for w in weather_by_branch.values())

        enriched_list: List[Dict[str, Any]] = []

        for idx, opt in enumerate(options):
            item = dict(opt)  # shallow copy — never mutates original quote dict
            fid = _safe_int(item.get("fieldId"))
            fmeta = fields_lookup.get(fid) if fid is not None else None
            if not fmeta:
                fmeta = {
                    "id": fid,
                    "name": item.get("fieldName") or "",
                    "type": criteria.get("sport") or "",
                    "description": "",
                }

            # Base total vs effective total & dynamic discount
            slot_breakdown = item.get("slotBreakdown")
            total_val = _safe_float(item.get("total"))
            if isinstance(slot_breakdown, list) and slot_breakdown:
                base_sum = sum(
                    float(
                        _safe_float(s.get("basePrice"))
                        or _safe_float(s.get("effectivePrice"))
                        or _safe_float(s.get("finalSlotPrice"))
                        or 0.0
                    )
                    for s in slot_breakdown
                    if isinstance(s, dict)
                )
                eff_sum = sum(
                    float(
                        _safe_float(s.get("finalSlotPrice"))
                        or _safe_float(s.get("effectivePrice"))
                        or _safe_float(s.get("basePrice"))
                        or 0.0
                    )
                    for s in slot_breakdown
                    if isinstance(s, dict)
                )
                if total_val is None or total_val <= 0:
                    total_val = eff_sum
                base_total_val = base_sum if base_sum > 0 else total_val
            else:
                total_val = float(total_val or 0.0)
                base_total_val = total_val

            base_total = int(round(base_total_val))
            discount_percent = (
                max(0, int(round((1.0 - (total_val / base_total_val)) * 100.0)))
                if base_total_val > 0 and total_val < base_total_val
                else 0
            )

            # Indoor detection
            is_indoor = self.is_indoor_field(fmeta)

            # Weather context
            bid = option_branch_ids[idx]
            branch_weather = weather_by_branch.get(bid)
            weather_cond = (branch_weather or {}).get("weather_condition", "sunny")
            temp_c = _safe_float((branch_weather or {}).get("temperature_c")) or 31.0
            rain_risk = _has_rain_risk(branch_weather)

            # ML occupancy context (persist_to_db=False)
            date_str = str(item.get("date") or criteria.get("date") or datetime.date.today().isoformat())[:10]
            start_str = str(item.get("startTime") or criteria.get("start") or "18:00")
            hour_match = re.match(r"(\d{1,2})", start_str)
            start_hour = int(hour_match.group(1)) if hour_match else 18
            start_hour = max(6, min(22, start_hour))

            occupancy_rate: Optional[float] = None
            demand_level: Optional[str] = None
            if fid is not None:
                try:
                    pred = demand_predictor.predict_slot(
                        fid,
                        date_str,
                        start_hour,
                        weather=weather_cond,
                        temperature=temp_c,
                        persist_to_db=False,
                    )
                    if isinstance(pred, dict):
                        occupancy_rate = _safe_float(pred.get("occupancy_rate"))
                        demand_level = pred.get("demand_level")
                except Exception:
                    occupancy_rate = None
                    demand_level = None

            # Real rating & facility alert
            rating_entry = ratings_map.get(fid) if fid is not None else None
            rating = rating_entry["avg_rating"] if rating_entry else None
            review_count = rating_entry["review_count"] if rating_entry else 0

            alert_entry = alerts_map.get(fid) if fid is not None else None
            alert_severity = alert_entry["severity"] if alert_entry else None
            facility_warning = alert_entry["summary"] if alert_entry else None

            weather_warning: Optional[str] = None
            if rain_risk and not is_indoor:
                bname = (branch_weather or {}).get("branch_name") or item.get("branchName") or f"chi nhánh #{bid}"
                rain_prob = _safe_int((branch_weather or {}).get("rain_probability"))
                prob_txt = f" ({rain_prob}% mưa)" if rain_prob is not None else ""
                weather_warning = (
                    f"Khu vực {bname} có nguy cơ mưa{prob_txt}; sân ngoài trời có thể bị ảnh hưởng."
                )

            # Multi-factor advisor_score (base = 50.0)
            score = 50.0

            # 1) Price competitiveness & dynamic discount
            if max_total > min_total:
                score += 15.0 * (max_total - total_val) / (max_total - min_total)
            else:
                score += 8.0
            if discount_percent > 0:
                score += min(10.0, discount_percent * 0.4)

            # 2) Real user rating
            if rating is not None:
                score += ((rating - 3.0) / 2.0) * 12.0 + min(3.0, review_count * 0.5)

            # 3) Indoor preference match
            if indoor_pref is True:
                score += 15.0 if is_indoor else -10.0
            elif indoor_pref is False:
                score += 10.0 if not is_indoor else -5.0

            # 4) Lower occupancy slightly boosts score (easier booking / quieter slot)
            if occupancy_rate is not None:
                clamped_occ = max(0.0, min(1.0, occupancy_rate))
                score += (1.0 - clamped_occ) * 6.0

            # 5) Facility alert penalties
            if alert_severity == "CRITICAL_ALERT":
                score -= 50.0
            elif alert_severity == "WARNING":
                score -= 10.0

            # 6) Rain risk on outdoor field (-20) & modest shelter bonus (+5) for indoor/covered in rain
            if rain_risk and not is_indoor:
                score -= 20.0
            elif any_rain_risk and is_indoor:
                score += 5.0

            # 7) User history tie-breaker
            is_user_preferred = fid is not None and fid in pref_id_set
            if is_user_preferred:
                score += 5.0

            advisor_score = round(score, 2)

            # Grounded reason components (ONLY real signals)
            reasons: List[str] = []
            if discount_percent > 0:
                reasons.append(f"giá ưu đãi -{discount_percent}% so với giá gốc")
            elif len(options) > 1 and total_val == min_total:
                reasons.append("giá tốt nhất trong danh sách")
            if is_indoor:
                reasons.append("có mái che / trong nhà")
            if rating is not None:
                reasons.append(f"đánh giá thực tế {rating:.1f}★ ({review_count} lượt)")
            if is_user_preferred:
                reasons.append("sân bạn từng đặt trước đây")
            if occupancy_rate is not None and occupancy_rate < 0.40:
                reasons.append("khung giờ thoáng, dễ giữ chỗ")
            if weather_warning:
                reasons.append("có lưu ý nguy cơ mưa cho sân ngoài trời")
            if alert_severity == "CRITICAL_ALERT":
                reasons.append("đang có cảnh báo bảo trì cần lưu ý")
            elif alert_severity == "WARNING":
                reasons.append("có ghi nhận cần kiểm tra cơ sở vật chất")

            advisor_reason = (
                reasons[0][:1].upper() + reasons[0][1:] + ("; " + "; ".join(reasons[1:3]) if len(reasons) > 1 else "")
                if reasons
                else f"Sân trống đúng khung giờ {item.get('startTime', '')}–{item.get('endTime', '')}"
            )

            item.update(
                {
                    "advisor_score": advisor_score,
                    "recommended": False,
                    "is_indoor": is_indoor,
                    "base_total": base_total,
                    "discount_percent": discount_percent,
                    "rating": rating,
                    "review_count": review_count,
                    "occupancy_rate": occupancy_rate,
                    "demand_level": demand_level,
                    "weather_warning": weather_warning,
                    "facility_warning": facility_warning,
                    "facility_alert_severity": alert_severity,
                    "advisor_reason": advisor_reason,
                    "badges": [],
                }
            )
            enriched_list.append(item)

        # Sort descending by advisor_score, then cheaper total, then fieldId
        enriched_list.sort(
            key=lambda o: (
                -float(o["advisor_score"]),
                float(_safe_float(o.get("total")) or 0.0),
                _safe_int(o.get("fieldId")) or 0,
            )
        )

        # Mark top non-CRITICAL option as recommended
        for item in enriched_list:
            if item.get("facility_alert_severity") != "CRITICAL_ALERT":
                item["recommended"] = True
                break

        # Finalize clean badges grounded ONLY in real signals
        for item in enriched_list:
            badges: List[str] = []
            if item["recommended"]:
                badges.append("Khuyên chọn")
            if item["discount_percent"] > 0:
                badges.append(f"Giá ưu đãi -{item['discount_percent']}%")
            if item["is_indoor"]:
                badges.append("Có mái che")
            if item["rating"] is not None:
                badges.append(f"Đánh giá {item['rating']:.1f}★")
            if item["weather_warning"]:
                badges.append("Cảnh báo thời tiết")
            if item["facility_warning"]:
                badges.append("Lưu ý bảo trì")
            item["badges"] = badges

        return enriched_list

    # ------------------------------------------------------------------
    # 7. Real Available Promotions (strictly real discount vouchers) & Events
    # ------------------------------------------------------------------
    async def get_available_promotions(
        self,
        *,
        sport: Optional[str] = None,
        branch_id: Optional[int] = None,
        slot_time: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Queries 2-booking-service /api/promotions/available and /api/promotions/active-banners,
        deduplicates and filters strictly to currently valid PROMOTION discount vouchers
        (campaign_type == 'PROMOTION' AND discount > 0 AND lifecycle == 'ACTIVE').
        NEVER returns 0% TOURNAMENT/COMPETITION/EVENT/ANNOUNCEMENT banners or UPCOMING_TEASER
        campaigns as discount vouchers. Never invents codes.
        """
        avail_rows: List[Dict[str, Any]] = []
        banner_rows: List[Dict[str, Any]] = []

        async def _get_json(client: httpx.AsyncClient, url: str) -> Any:
            try:
                resp = await client.get(url)
                if resp.status_code == 200:
                    return resp.json()
            except Exception:
                return None
            return None

        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                avail_payload, banners_payload = await asyncio.gather(
                    _get_json(client, f"{self.booking_url}/api/promotions/available"),
                    _get_json(client, f"{self.booking_url}/api/promotions/active-banners"),
                )
            if avail_payload is not None:
                avail_rows = _extract_list_payload(avail_payload, ("data",))
            if banners_payload is not None:
                banner_rows = _extract_list_payload(banners_payload, ("banners", "data"))
        except Exception:
            return []

        # Map branch_id -> real branch name from catalog (cached 60s)
        branch_name_by_id: Dict[int, str] = {}
        try:
            catalog = await self.get_catalog_summary()
            for b in catalog.get("branches", []):
                bid = _safe_int(b.get("id"))
                if bid is not None and b.get("name"):
                    branch_name_by_id[bid] = str(b["name"])
        except Exception:
            pass

        merged_by_code: Dict[str, Dict[str, Any]] = {}
        non_promo_types = {"TOURNAMENT", "COMPETITION", "EVENT", "ANNOUNCEMENT"}

        def _ingest(row: Dict[str, Any], from_banner: bool = False) -> None:
            raw_code = row.get("voucherCode") or row.get("voucher_code") or row.get("code")
            code = str(raw_code or "").strip().upper()
            if not code:
                return
            if row.get("is_active") is False:
                return

            # Distinguish real PROMOTION discount vouchers from TOURNAMENT/COMPETITION/EVENT/ANNOUNCEMENT banners
            campaign_type = str(
                row.get("campaignType") or row.get("campaign_type") or "PROMOTION"
            ).strip().upper()
            if campaign_type in non_promo_types or campaign_type != "PROMOTION":
                return

            display_status = str(
                row.get("displayStatus") or row.get("display_status") or ""
            ).strip().upper()
            if display_status == "UPCOMING_TEASER":
                return

            lifecycle = str(row.get("lifecycleStatus") or row.get("lifecycle_status") or "ACTIVE").upper()
            if lifecycle != "ACTIVE":
                return
            usage_limit = _safe_int(row.get("usageLimit") if row.get("usageLimit") is not None else row.get("usage_limit"))
            used_count = _safe_int(row.get("usedCount") if row.get("usedCount") is not None else row.get("used_count")) or 0
            remaining = _safe_int(row.get("remainingCount") if row.get("remainingCount") is not None else row.get("remaining_count"))
            if remaining is not None and remaining <= 0:
                return
            if usage_limit is not None and usage_limit > 0 and used_count >= usage_limit:
                return

            disc_pct = _safe_float(
                row.get("discountPercent")
                if row.get("discountPercent") is not None
                else row.get("discount_percent")
                if row.get("discount_percent") is not None
                else row.get("discount_percentage")
            )
            if disc_pct is not None and disc_pct <= 0:
                disc_pct = None

            disc_amt = _safe_float(
                row.get("maxDiscountAmount")
                if row.get("maxDiscountAmount") is not None
                else row.get("max_discount_amount")
                if row.get("max_discount_amount") is not None
                else row.get("max_discount")
            )
            if disc_amt is not None and disc_amt <= 0:
                disc_amt = None

            # Require actual monetary/percentage discount so 0% announcements never leak as vouchers
            if disc_pct is None and disc_amt is None:
                return

            row_branch_id = _safe_int(
                row.get("branchId") if row.get("branchId") is not None else row.get("branch_id")
            )
            row_branch_name = (
                str(row.get("branchName") or row.get("branch_name") or "").strip()
                or (branch_name_by_id.get(row_branch_id) if row_branch_id is not None else None)
                or ("Toàn hệ thống SPORTY" if row_branch_id is None else None)
            )

            raw_sports = row.get("sportTypes") if row.get("sportTypes") is not None else row.get("sport_types_json")
            sport_list = _parse_string_list(raw_sports)
            sport_vn_list: List[str] = []
            sport_key_list: List[str] = []
            for sp in sport_list:
                sk = _sport_to_key(sp)
                if sk:
                    if sk not in sport_key_list:
                        sport_key_list.append(sk)
                    vn = SPORT_KEY_TO_VN.get(sk, sp) if sk != "all" else "Tất cả"
                else:
                    vn = _sport_to_vn(sp) or sp
                if vn not in sport_vn_list:
                    sport_vn_list.append(vn)

            time_window = str(
                row.get("applicableTimeWindow") or row.get("applicable_time_window") or ""
            ).strip() or None

            raw_perks = (
                row.get("bonusPerks")
                if row.get("bonusPerks") is not None
                else row.get("bonus_perks")
                if row.get("bonus_perks") is not None
                else row.get("bonus_perks_json")
            )
            bonus_perks = _parse_string_list(raw_perks)

            title = str(
                row.get("campaignTitle")
                or row.get("campaign_title")
                or row.get("bannerHeadline")
                or row.get("banner_headline")
                or row.get("description")
                or code
            ).strip()

            existing = merged_by_code.get(code)
            if not existing:
                merged_by_code[code] = {
                    "code": code,
                    "title": title,
                    "campaign_type": "PROMOTION",
                    "discount_percent": disc_pct,
                    "discount_amount": disc_amt,
                    "branch_id": row_branch_id,
                    "branch_name": row_branch_name,
                    "time_window": time_window,
                    "sport_types": ", ".join(sport_vn_list) if sport_vn_list else None,
                    "_sport_keys": sport_key_list,
                    "bonus_perks": bonus_perks,
                }
            else:
                if from_banner and title:
                    existing["title"] = title
                if existing["discount_percent"] is None and disc_pct is not None:
                    existing["discount_percent"] = disc_pct
                if existing["discount_amount"] is None and disc_amt is not None:
                    existing["discount_amount"] = disc_amt
                if existing["branch_id"] is None and row_branch_id is not None:
                    existing["branch_id"] = row_branch_id
                if (not existing["branch_name"] or existing["branch_name"] == "Toàn hệ thống SPORTY") and row_branch_name:
                    existing["branch_name"] = row_branch_name
                if not existing["time_window"] and time_window:
                    existing["time_window"] = time_window
                if not existing["sport_types"] and sport_vn_list:
                    existing["sport_types"] = ", ".join(sport_vn_list)
                    existing["_sport_keys"] = sport_key_list
                if bonus_perks and not existing["bonus_perks"]:
                    existing["bonus_perks"] = bonus_perks

        for r in avail_rows:
            _ingest(r, from_banner=False)
        for r in banner_rows:
            _ingest(r, from_banner=True)

        req_sport_key = _sport_to_key(sport) if sport else None
        req_branch_id = _safe_int(branch_id) if branch_id is not None else None

        filtered: List[Dict[str, Any]] = []
        for entry in merged_by_code.values():
            entry_bid = entry.get("branch_id")
            if req_branch_id is not None and entry_bid is not None and entry_bid != req_branch_id:
                continue

            entry_skeys = entry.get("_sport_keys") or []
            if req_sport_key and req_sport_key != "all" and entry_skeys:
                if "all" not in entry_skeys and req_sport_key not in entry_skeys:
                    continue

            if slot_time and entry.get("time_window"):
                if not _slot_matches_time_window(slot_time, entry["time_window"]):
                    continue

            filtered.append(
                {
                    "code": entry["code"],
                    "title": entry["title"],
                    "campaign_type": "PROMOTION",
                    "discount_percent": entry["discount_percent"],
                    "discount_amount": entry["discount_amount"],
                    "branch_name": entry["branch_name"],
                    "time_window": entry["time_window"],
                    "sport_types": entry["sport_types"],
                    "bonus_perks": list(entry["bonus_perks"]),
                }
            )

        filtered.sort(
            key=lambda p: (
                -(p["discount_percent"] or 0.0),
                -(p["discount_amount"] or 0.0),
                p["code"],
            )
        )
        return filtered

    async def get_active_events_and_tournaments(
        self,
        *,
        sport: Optional[str] = None,
        branch_id: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """
        Queries 2-booking-service /api/promotions/active-banners for live & UPCOMING_TEASER
        non-voucher announcements (TOURNAMENT, COMPETITION, EVENT, ANNOUNCEMENT) so the
        concierge can mention upcoming tournaments/events cleanly without presenting them as coupons.
        """
        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                resp = await client.get(f"{self.booking_url}/api/promotions/active-banners")
                if resp.status_code != 200:
                    return []
                banner_rows = _extract_list_payload(resp.json(), ("banners", "data"))
        except Exception:
            return []

        req_sport_key = _sport_to_key(sport) if sport else None
        req_branch_id = _safe_int(branch_id) if branch_id is not None else None
        event_types = {"TOURNAMENT", "COMPETITION", "EVENT", "ANNOUNCEMENT"}
        events: List[Dict[str, Any]] = []

        for row in banner_rows:
            ctype = str(row.get("campaignType") or row.get("campaign_type") or "PROMOTION").strip().upper()
            if ctype not in event_types:
                continue

            row_bid = _safe_int(row.get("branchId") if row.get("branchId") is not None else row.get("branch_id"))
            if req_branch_id is not None and row_bid is not None and row_bid != req_branch_id:
                continue

            raw_sports = row.get("sportTypes") if row.get("sportTypes") is not None else row.get("sport_types_json")
            sport_list = _parse_string_list(raw_sports)
            sport_keys = [sk for sp in sport_list if (sk := _sport_to_key(sp))]
            if req_sport_key and req_sport_key != "all" and sport_keys:
                if "all" not in sport_keys and req_sport_key not in sport_keys:
                    continue

            events.append(
                {
                    "campaign_code": row.get("campaignCode") or row.get("campaign_code"),
                    "campaign_type": ctype,
                    "display_status": str(row.get("displayStatus") or row.get("display_status") or "ACTIVE").upper(),
                    "title": str(
                        row.get("campaignTitle")
                        or row.get("campaign_title")
                        or row.get("bannerHeadline")
                        or row.get("banner_headline")
                        or ""
                    ).strip(),
                    "subtext": str(row.get("bannerSubtext") or row.get("banner_subtext") or "").strip(),
                    "branch_id": row_bid,
                    "branch_name": row.get("branchName") or row.get("branch_name") or "Toàn hệ thống SPORTY",
                    "sport_types": ", ".join(sport_list) if sport_list else None,
                    "start_at": row.get("startAt") or row.get("start_at"),
                    "end_at": row.get("endAt") or row.get("end_at"),
                    "teaser_start_at": row.get("teaserStartAt") or row.get("teaser_start_at"),
                    "cta_label": row.get("ctaLabel") or row.get("cta_label"),
                    "cta_url": row.get("ctaUrl") or row.get("cta_url"),
                    "event_metadata": row.get("eventMetadata") or row.get("event_metadata") or {},
                    "priority": _safe_int(row.get("priority")) or 50,
                }
            )

        events.sort(key=lambda e: (-(e.get("priority") or 50), str(e.get("start_at") or "")))
        return events

    # ------------------------------------------------------------------
    # 7.5. Live Tournaments Tool (Zero Hallucination) & Contextual Cross-Sell
    # ------------------------------------------------------------------
    @staticmethod
    def _normalize_live_tournament(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Normalizes a single tournament payload strictly from real 2-booking-service fields."""
        if not isinstance(row, dict):
            return None
        status = str(row.get("status") or "").strip().upper()
        if status not in LIVE_TOURNAMENT_STATUSES:
            return None

        slug = str(row.get("slug") or "").strip()
        title = str(row.get("title") or "").strip()
        if not slug or not title:
            return None

        raw_sport = row.get("sport_type") if row.get("sport_type") is not None else row.get("sportType")
        sport_key = _sport_to_key(raw_sport)
        sport_vn = _sport_to_vn(raw_sport) or str(raw_sport or "").strip()

        row_bid = _safe_int(row.get("branch_id") if row.get("branch_id") is not None else row.get("branchId"))
        row_bname = (
            str(row.get("branch_name") or row.get("branchName") or "").strip()
            or (BRANCH_ID_TO_DISPLAY.get(row_bid) if row_bid is not None else None)
            or "SPORTY"
        )

        entry_fee = _safe_float(row.get("entry_fee") if row.get("entry_fee") is not None else row.get("entryFee"))
        if entry_fee is None:
            entry_fee = 0.0
        early_bird_fee = _safe_float(
            row.get("early_bird_fee") if row.get("early_bird_fee") is not None else row.get("earlyBirdFee")
        )
        early_bird_deadline = row.get("early_bird_deadline") or row.get("earlyBirdDeadline")
        raw_eb_active = (
            row.get("is_early_bird_active")
            if row.get("is_early_bird_active") is not None
            else row.get("isEarlyBirdActive")
        )
        is_early_bird_active = bool(raw_eb_active) and early_bird_fee is not None

        eff_fee = _safe_float(
            row.get("effective_entry_fee")
            if row.get("effective_entry_fee") is not None
            else row.get("effectiveEntryFee")
        )
        if eff_fee is None:
            eff_fee = early_bird_fee if is_early_bird_active and early_bird_fee is not None else entry_fee

        max_p = _safe_int(
            row.get("max_participants") if row.get("max_participants") is not None else row.get("maxParticipants")
        )
        min_p = _safe_int(
            row.get("min_participants") if row.get("min_participants") is not None else row.get("minParticipants")
        )
        confirmed = _safe_int(
            row.get("confirmed_count") if row.get("confirmed_count") is not None else row.get("confirmedCount")
        ) or 0
        holding = _safe_int(
            row.get("holding_count") if row.get("holding_count") is not None else row.get("holdingCount")
        ) or 0
        rem_slots = _safe_int(
            row.get("remaining_slots") if row.get("remaining_slots") is not None else row.get("remainingSlots")
        )
        if rem_slots is None and max_p is not None:
            rem_slots = max(0, max_p - confirmed - holding)

        prize_text = str(row.get("prize_pool_text") or row.get("prizePoolText") or "").strip() or None
        rules_md = str(row.get("rules_markdown") or row.get("rulesMarkdown") or "").strip() or None
        schedule_sum = str(row.get("schedule_summary") or row.get("scheduleSummary") or "").strip() or None

        return {
            "id": _safe_int(row.get("id")),
            "slug": slug,
            "title": title,
            "subtitle": str(row.get("subtitle") or "").strip() or None,
            "status": status,
            "event_type": str(row.get("event_type") or row.get("eventType") or "TOURNAMENT").strip().upper(),
            "sport_type": sport_vn,
            "sport_key": sport_key,
            "branch_id": row_bid,
            "branch_name": row_bname,
            "format": str(row.get("format") or "").strip().upper() or None,
            "entry_fee": int(round(entry_fee)),
            "early_bird_fee": int(round(early_bird_fee)) if early_bird_fee is not None else None,
            "early_bird_deadline": early_bird_deadline,
            "is_early_bird_active": is_early_bird_active,
            "effective_entry_fee": int(round(eff_fee)),
            "prize_pool_text": prize_text,
            "min_participants": min_p,
            "max_participants": max_p,
            "confirmed_count": confirmed,
            "holding_count": holding,
            "remaining_slots": rem_slots,
            "team_size": _safe_int(row.get("team_size") if row.get("team_size") is not None else row.get("teamSize")),
            "registration_open_at": row.get("registration_open_at") or row.get("registrationOpenAt"),
            "registration_deadline": row.get("registration_deadline") or row.get("registrationDeadline"),
            "event_start_at": row.get("event_start_at") or row.get("eventStartAt"),
            "event_end_at": row.get("event_end_at") or row.get("eventEndAt"),
            "rules_markdown": rules_md,
            "schedule_summary": schedule_sum,
            "detail_url": f"/events/{slug}",
        }

    async def get_live_tournaments(
        self,
        sport_type: Optional[str] = None,
        branch_id: Optional[int] = None,
        slug: Optional[str] = None,
        *,
        branch: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Real Data Tool (Zero Hallucination):
        Queries `GET {BOOKING_SERVICE_URL}/api/tournaments` (and `/api/tournaments/{slug}`
        when `slug` is provided), filtering strictly to `status IN ('REGISTRATION_OPEN', 'UPCOMING')`.
        Never fabricates tournaments, fees, slots, or URLs.
        """
        clean_slug = str(slug or "").strip()
        req_sport_key = _sport_to_key(sport_type) if sport_type else None
        if req_sport_key == "all":
            req_sport_key = None
        req_bid = _safe_int(branch_id) if branch_id is not None else None
        if req_bid is None and branch:
            norm_br = _normalize_text(branch)
            for canonical, aliases in BRANCH_ALIAS_MAP.items():
                if any(_contains_phrase(norm_br, a) or norm_br == a for a in aliases):
                    req_bid = BRANCH_KEY_TO_ID.get(canonical)
                    break

        raw_rows: List[Dict[str, Any]] = []
        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                if clean_slug:
                    resp = await client.get(f"{self.booking_url}/api/tournaments/{clean_slug}")
                    if resp.status_code == 200:
                        payload = resp.json()
                        if isinstance(payload, dict):
                            item = payload.get("tournament") or payload.get("data")
                            if isinstance(item, dict):
                                raw_rows = [item]
                            elif payload.get("slug") and payload.get("title"):
                                raw_rows = [payload]
                else:
                    resp = await client.get(f"{self.booking_url}/api/tournaments")
                    if resp.status_code == 200:
                        raw_rows = _extract_list_payload(resp.json(), ("tournaments", "data"))
        except Exception:
            return []

        results: List[Dict[str, Any]] = []
        for row in raw_rows:
            norm_item = self._normalize_live_tournament(row)
            if not norm_item:
                continue
            if not clean_slug:
                if req_sport_key and norm_item.get("sport_key") != req_sport_key:
                    continue
                if req_bid is not None and norm_item.get("branch_id") != req_bid:
                    continue
                elif branch and req_bid is None:
                    if not _branch_matches_filter(branch, norm_item.get("branch_name"), norm_item.get("branch_id")):
                        continue
            results.append(norm_item)

        results.sort(
            key=lambda t: (
                0 if t["status"] == "REGISTRATION_OPEN" else 1,
                0 if (t.get("remaining_slots") or 0) > 0 else 1,
                str(t.get("event_start_at") or ""),
                t.get("id") or 0,
            )
        )
        return results

    async def resolve_tournaments_for_query(
        self,
        query_info: Dict[str, Any],
        user_message: str = "",
    ) -> List[Dict[str, Any]]:
        """
        Resolves live tournaments for a user's `check_tournaments` question.
        When a specific slug is asked OR a single tournament title clearly matches the query,
        queries `/api/tournaments/{slug}` for complete, authoritative detail (including rules).
        """
        slug = query_info.get("slug")
        sport_type = query_info.get("sport_type")
        branch_id = query_info.get("branch_id")
        branch = query_info.get("branch")

        if slug:
            return await self.get_live_tournaments(slug=slug)

        tournaments = await self.get_live_tournaments(
            sport_type=sport_type,
            branch_id=branch_id,
            branch=branch,
        )
        if not tournaments:
            return []

        # Narrow to specific tournament if user referenced distinctive words from its title
        norm_msg = _normalize_text(user_message)
        stop_words = {
            "giai", "dau", "cup", "sporty", "the", "le", "thuong", "phi", "con", "suat",
            "khong", "nao", "sap", "toi", "bao", "nhieu", "dang", "ky", "som", "giam",
            "quan", "thu", "duc", "bong", "da", "cau", "long", "tennis", "ro", "pickleball",
        }
        matched_specific: List[Dict[str, Any]] = []
        for t in tournaments:
            t_norm = _normalize_text(t.get("title") or "")
            t_tokens = [tok for tok in re.findall(r"[a-z0-9]+", t_norm) if len(tok) >= 3 and tok not in stop_words]
            if t_tokens:
                hits = sum(1 for tok in t_tokens if _contains_phrase(norm_msg, tok))
                if hits >= 2 or (len(t_tokens) == 1 and hits == 1):
                    matched_specific.append(t)

        chosen = matched_specific if matched_specific else tournaments
        if len(chosen) == 1 and (matched_specific or query_info.get("want_rules")):
            detailed = await self.get_live_tournaments(slug=chosen[0]["slug"])
            if detailed:
                return detailed
        return chosen

    def format_tournaments_reply(
        self,
        tournaments: List[Dict[str, Any]],
        *,
        user_message: str = "",
        sport_type: Optional[str] = None,
        branch_id: Optional[int] = None,
        branch_name: Optional[str] = None,
        want_rules: bool = False,
        want_early_bird: bool = False,
        want_prize: bool = False,
    ) -> str:
        """
        Formats a 100% Zero-Hallucination Vietnamese reply strictly from real API fields.
        When no matching tournament exists, honestly reports absence and invites user to `/events`.
        """
        if not tournaments:
            sport_vn = _sport_to_vn(sport_type) if sport_type else None
            b_disp = (
                str(branch_name).strip()
                if branch_name
                else (BRANCH_ID_TO_DISPLAY.get(_safe_int(branch_id)) if branch_id is not None else None)
            )
            scope_parts: List[str] = []
            if sport_vn:
                scope_parts.append(f"môn **{sport_vn}**")
            if b_disp:
                scope_parts.append(f"tại **{b_disp}**")
            scope_txt = (" " + " ".join(scope_parts)) if scope_parts else ""
            return (
                f"Hiện tại SPORTY chưa có giải đấu{scope_txt} nào đang mở đăng ký hoặc sắp diễn ra. "
                "Bạn có thể ghé trang **/events** để theo dõi lịch giải mới nhất và bật thông báo sớm ngay khi có giải nhé!"
            )

        lines: List[str] = ["🏆 **Giải đấu đang mở đăng ký & sắp diễn ra tại SPORTY:**"]
        for t in tournaments[:5]:
            status_lbl = "Đang mở đăng ký" if t.get("status") == "REGISTRATION_OPEN" else "Sắp mở đăng ký"
            bname = t.get("branch_name") or "SPORTY"
            start_fmt = _format_event_datetime_vn(t.get("event_start_at"))
            eff_fee = t.get("effective_entry_fee")
            base_fee = t.get("entry_fee")
            eb_fee = t.get("early_bird_fee")
            eb_active = bool(t.get("is_early_bird_active"))
            eb_deadline_fmt = _format_event_datetime_vn(t.get("early_bird_deadline"))

            block: List[str] = [f"\n• **{t['title']}** ({status_lbl})"]
            meta_bits = [f"📍 {bname}"]
            if t.get("sport_type"):
                meta_bits.append(f"🏅 {t['sport_type']}")
            if start_fmt:
                meta_bits.append(f"📅 Khởi tranh: **{start_fmt}**")
            block.append("  " + " • ".join(meta_bits))

            # Fee & Early Bird highlight strictly from real API fields
            if eff_fee is not None:
                if int(eff_fee) <= 0:
                    fee_line = "  💰 Lệ phí: **Miễn phí tham dự**"
                else:
                    fee_line = f"  💰 Lệ phí hiện hành: **{_format_vnd_compact(eff_fee)}**"
                    if eb_active and eb_fee is not None:
                        savings = (int(base_fee) - int(eb_fee)) if (base_fee is not None and int(base_fee) > int(eb_fee)) else 0
                        eb_bits = [f"Ưu đãi Early Bird **{_format_vnd_compact(eb_fee)}**"]
                        if savings > 0:
                            eb_bits.append(f"giảm {_format_vnd_compact(savings)} so với giá gốc {_format_vnd_compact(base_fee)}")
                        if eb_deadline_fmt:
                            eb_bits.append(f"đến {eb_deadline_fmt}")
                        fee_line += f" ({', '.join(eb_bits)})"
                    elif want_early_bird and eb_fee is not None and base_fee is not None and int(base_fee) > int(eb_fee):
                        dl_note = f" (hạn {eb_deadline_fmt})" if eb_deadline_fmt else ""
                        fee_line += f" (Early Bird {_format_vnd_compact(eb_fee)}{dl_note} hiện đã hết hạn áp dụng)"
                block.append(fee_line)

            # Slots count strictly from real confirmed_count / max_participants / remaining_slots
            max_p = t.get("max_participants")
            confirmed = int(t.get("confirmed_count") or 0)
            rem = t.get("remaining_slots")
            if max_p is not None and rem is not None:
                block.append(f"  👥 Suất tham gia: **{confirmed}/{max_p}** đội đã xác nhận — còn **{rem}** suất trống")
            elif rem is not None:
                block.append(f"  👥 Còn **{rem}** suất trống")

            # Prize pool strictly when present
            if t.get("prize_pool_text"):
                block.append(f"  🎁 Giải thưởng: **{t['prize_pool_text']}**")

            # Rules excerpt strictly when requested and present in API
            if want_rules and t.get("rules_markdown"):
                raw_rules = re.sub(r"\s+", " ", str(t["rules_markdown"])).strip()
                excerpt = (raw_rules[:237].rstrip() + "...") if len(raw_rules) > 240 else raw_rules
                block.append(f"  📜 Thể lệ: {excerpt}")
            elif want_rules and not t.get("rules_markdown"):
                block.append("  📜 Thể lệ chi tiết được niêm yết trực tiếp trên trang sự kiện.")

            block.append(f"  🔗 Xem chi tiết & đăng ký: /events/{t['slug']}")
            lines.append("\n".join(block))

        return "\n".join(lines)

    async def get_contextual_tournament_cross_sell(
        self,
        *,
        session_id: Optional[str],
        sport_type: Optional[str],
        branch_id: Optional[int] = None,
        branch_name: Optional[str] = None,
        user_id: Optional[int] = None,
        history_texts: Optional[List[str]] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        Non-Intrusive Contextual Cross-Sell (MAX 1x per `(session_id, tournament_slug)`):
        Finds a live matching `REGISTRATION_OPEN` or `UPCOMING` tournament for `sport_type`
        (and optional `branch_id` / `branch_name`), checks both `_CROSS_SELL_SESSION_SEEN` (TTL)
        and `history_texts`, marks it seen, and returns at most 1 concise natural sentence.
        """
        if not sport_type:
            return None

        tournaments = await self.get_live_tournaments(
            sport_type=sport_type,
            branch_id=branch_id,
            branch=branch_name,
        )
        if not tournaments:
            return None

        # Pick first matching open/upcoming tournament not yet seen in this session
        chosen: Optional[Dict[str, Any]] = None
        for t in tournaments:
            if t["status"] == "REGISTRATION_OPEN" and t.get("remaining_slots") is not None and int(t["remaining_slots"]) <= 0:
                continue
            if has_seen_tournament_cross_sell(
                session_id,
                t["slug"],
                user_id=user_id,
                history_texts=history_texts,
            ):
                continue
            chosen = t
            break

        if not chosen:
            return None

        mark_tournament_cross_sell_seen(session_id, chosen["slug"], user_id=user_id)

        b_label = chosen.get("branch_name") or "SPORTY"
        verb = "đang mở đăng ký" if chosen["status"] == "REGISTRATION_OPEN" else "sắp tổ chức"
        detail_bits: List[str] = []
        if chosen.get("prize_pool_text"):
            detail_bits.append(str(chosen["prize_pool_text"]))
        if chosen.get("remaining_slots") is not None:
            detail_bits.append(f"còn {int(chosen['remaining_slots'])} suất")
        detail_txt = f" ({', '.join(detail_bits)})" if detail_bits else ""

        sentence = (
            f"💡 Nhân tiện, {b_label} {verb} **{chosen['title']}**{detail_txt} "
            f"— bạn xem chi tiết tại /events/{chosen['slug']} nhé!"
        )
        return {
            "slug": chosen["slug"],
            "title": chosen["title"],
            "branch_name": b_label,
            "remaining_slots": chosen.get("remaining_slots"),
            "detail_url": f"/events/{chosen['slug']}",
            "sentence": sentence,
            "tournament": chosen,
        }

    # ------------------------------------------------------------------
    # 8. User Personalization
    # ------------------------------------------------------------------
    async def get_user_personalization(
        self,
        user_id: Optional[int],
        token: Optional[str],
    ) -> Dict[str, Any]:
        """
        Loads real booking history and sport profile for an authenticated user.
        Returns empty defaults for guests or when upstream calls fail.
        """
        empty = {
            "has_history": False,
            "preferred_sport": None,
            "preferred_branch": None,
            "recent_field_ids": [],
            "sport_profile": None,
        }
        uid = _safe_int(user_id)
        if not uid or not token or not str(token).strip():
            return empty

        headers = {"Authorization": f"Bearer {str(token).strip()}"}

        async def _get_json(client: httpx.AsyncClient, url: str) -> Any:
            try:
                resp = await client.get(url, headers=headers)
                if resp.status_code == 200:
                    return resp.json()
            except Exception:
                return None
            return None

        bookings_payload: Any = None
        profile_payload: Any = None
        catalog_summary: Dict[str, Any] = {}

        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                bookings_payload, profile_payload, catalog_summary = await asyncio.gather(
                    _get_json(client, f"{self.booking_url}/api/auth/bookings"),
                    _get_json(client, f"{self.catalog_url}/api/users/{uid}/sport-profile"),
                    self.get_catalog_summary(),
                )
        except Exception:
            pass

        sport_profile: Optional[Dict[str, Any]] = None
        if isinstance(profile_payload, dict) and isinstance(profile_payload.get("data"), dict):
            sport_profile = profile_payload["data"]
        elif isinstance(profile_payload, dict) and profile_payload.get("id"):
            sport_profile = profile_payload

        raw_bookings = _extract_list_payload(bookings_payload, ("data",))

        # Ensure strict per-user scoping:
        # 5002 /api/auth/bookings may omit user_id; if so, query sporty_booking_db scoped by user_id
        user_bookings: List[Dict[str, Any]] = []
        has_explicit_user_id = any(
            ("user_id" in b or "userId" in b) for b in raw_bookings
        )
        if has_explicit_user_id:
            user_bookings = [
                b for b in raw_bookings
                if _safe_int(b.get("user_id") if "user_id" in b else b.get("userId")) == uid
            ]
        else:
            db_rows = await asyncio.to_thread(_fetch_user_bookings_from_db, uid)
            if db_rows is not None:
                user_bookings = db_rows
            elif raw_bookings and sport_profile:
                # Safe fallback only if rows carry matching username/customer_name
                uname = _normalize_text(sport_profile.get("username"))
                fname = _normalize_text(sport_profile.get("name"))
                user_bookings = [
                    b for b in raw_bookings
                    if (
                        uname and _normalize_text(b.get("username")) == uname
                    ) or (
                        fname and _normalize_text(b.get("customer_name")) == fname
                    )
                ]

        # Exclude cancelled/expired bookings from preference analysis
        valid_bookings = [
            b
            for b in user_bookings
            if _normalize_text(b.get("status")) not in CANCELLED_STATUSES
            and _normalize_text(b.get("booking_status")) not in CANCELLED_STATUSES
            and _normalize_text(b.get("payment_status")) not in CANCELLED_STATUSES
        ]

        fields_by_id: Dict[int, Dict[str, Any]] = catalog_summary.get("fields_by_id") or {}
        field_by_norm_name: Dict[str, Dict[str, Any]] = {
            _normalize_text(f.get("name")): f
            for f in (catalog_summary.get("fields") or [])
            if f.get("name")
        }

        sport_counter: Counter[str] = Counter()
        branch_counter: Counter[str] = Counter()
        recent_field_ids: List[int] = []

        for b in valid_bookings:
            fid = _safe_int(b.get("field_id") or b.get("fieldId"))
            fname = str(b.get("field_name") or b.get("fieldName") or "").strip()
            field_meta = fields_by_id.get(fid) if fid is not None else None
            if field_meta is None and fname:
                field_meta = field_by_norm_name.get(_normalize_text(fname))
                if field_meta is not None and fid is None:
                    fid = _safe_int(field_meta.get("id"))

            if fid is not None and fid not in recent_field_ids and len(recent_field_ids) < 5:
                recent_field_ids.append(fid)

            skey = (
                _sport_to_key(field_meta.get("type")) if isinstance(field_meta, dict) else None
            ) or _sport_to_key(fname)
            if skey and skey != "all":
                sport_counter[skey] += 1

            bname = str(b.get("branch_name") or b.get("branchName") or "").strip()
            if not bname and isinstance(field_meta, dict):
                bname = str(field_meta.get("branch_name") or "").strip()
            if bname:
                branch_counter[bname] += 1

        has_history = len(valid_bookings) > 0
        preferred_sport: Optional[str] = (
            sport_counter.most_common(1)[0][0] if sport_counter else None
        )
        preferred_branch: Optional[str] = (
            branch_counter.most_common(1)[0][0] if branch_counter else None
        )

        # If no booking history yet, fall back to real sport_profile favorite_sports
        if not preferred_sport and isinstance(sport_profile, dict):
            fav_raw = sport_profile.get("favorite_sports") or sport_profile.get("sport_types")
            for sp in _parse_string_list(fav_raw):
                sk = _sport_to_key(sp)
                if sk and sk != "all":
                    preferred_sport = sk
                    break

        return {
            "has_history": has_history,
            "preferred_sport": preferred_sport,
            "preferred_sport_vn": SPORT_KEY_TO_VN.get(preferred_sport) if preferred_sport else None,
            "preferred_branch": preferred_branch,
            "recent_field_ids": recent_field_ids,
            "booking_count": len(valid_bookings),
            "sport_profile": sport_profile,
        }

    # ------------------------------------------------------------------
    # 9. Open Matchmaking Lookup
    # ------------------------------------------------------------------
    async def find_open_matchmaking(
        self,
        *,
        sport: Optional[str] = None,
        branch: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Queries GET {IDENTITY_SERVICE_URL}/api/matchmaking, filters strictly open matches
        matching optional sport/branch, and returns top 5 real open kèo.
        """
        try:
            async with httpx.AsyncClient(timeout=4.0, trust_env=False) as client:
                resp = await client.get(f"{self.catalog_url}/api/matchmaking")
                if resp.status_code != 200:
                    return []
                rows = _extract_list_payload(resp.json(), ("data",))
        except Exception:
            return []

        req_sport_key = _sport_to_key(sport) if sport else None
        results: List[Dict[str, Any]] = []

        for row in rows:
            status = str(row.get("status") or "").strip().lower()
            if status != "open":
                continue

            cur_players = _safe_int(row.get("current_players")) or 0
            req_players = _safe_int(row.get("required_players") or row.get("max_players")) or 0
            if req_players > 0 and cur_players >= req_players:
                continue

            row_sport_key = _sport_to_key(row.get("sport_type"))
            if req_sport_key and req_sport_key != "all":
                if row_sport_key != req_sport_key:
                    continue

            row_branch_name = str(row.get("branch_name") or "").strip() or None
            row_branch_id = _safe_int(row.get("branch_id"))
            if branch:
                if not _branch_matches_filter(branch, row_branch_name, row_branch_id):
                    continue

            match_id = _safe_int(row.get("id"))
            if match_id is None:
                continue

            raw_date = str(row.get("match_date") or "").strip()
            match_date = raw_date[:10] if len(raw_date) >= 10 else (raw_date or None)
            time_slot = _extract_match_time_slot(row)
            split_price = _safe_float(row.get("split_price_per_player"))

            results.append(
                {
                    "id": match_id,
                    "title": str(row.get("title") or "").strip(),
                    "sport_type": _sport_to_vn(row.get("sport_type")) or str(row.get("sport_type") or ""),
                    "field_name": str(row.get("field_name") or "").strip() or None,
                    "branch_name": row_branch_name,
                    "match_date": match_date,
                    "time_slot": time_slot,
                    "current_players": cur_players,
                    "required_players": req_players,
                    "split_price_per_player": int(round(split_price)) if split_price is not None else None,
                }
            )
            if len(results) >= 5:
                break

        return results

    # ------------------------------------------------------------------
    # 10. Concise Comparison Summary
    # ------------------------------------------------------------------
    def build_compare_summary(self, options: List[Dict[str, Any]]) -> str:
        """
        Builds a concise, clear Vietnamese comparison grounded ONLY in data present in `options`.
        """
        if not options:
            return (
                "Hiện chưa có danh sách sân để so sánh. "
                "Bạn hãy cho mình biết môn thể thao, ngày và khung giờ muốn chơi để mình tra cứu giúp nhé."
            )

        lines: List[str] = ["**So sánh nhanh các sân đang gợi ý:**"]
        rec_idx: Optional[int] = None
        rec_opt: Optional[Dict[str, Any]] = None
        cheapest_idx: Optional[int] = None
        cheapest_val: Optional[float] = None

        for idx, opt in enumerate(options[:5], start=1):
            name = str(opt.get("fieldName") or f"Sân #{opt.get('fieldId', idx)}")
            branch = str(opt.get("branchName") or "").strip()
            start_t = str(opt.get("startTime") or "").strip()
            end_t = str(opt.get("endTime") or "").strip()
            total_val = _safe_float(opt.get("total"))
            base_val = _safe_float(opt.get("base_total"))
            disc_pct = _safe_int(opt.get("discount_percent")) or 0
            is_indoor = opt.get("is_indoor")
            rating = _safe_float(opt.get("rating"))
            review_count = _safe_int(opt.get("review_count")) or 0
            recommended = bool(opt.get("recommended"))
            weather_warn = opt.get("weather_warning")
            facility_warn = opt.get("facility_warning")
            alert_sev = opt.get("facility_alert_severity")

            if recommended and rec_opt is None:
                rec_idx, rec_opt = idx, opt
            if total_val is not None and alert_sev != "CRITICAL_ALERT":
                if cheapest_val is None or total_val < cheapest_val:
                    cheapest_val = total_val
                    cheapest_idx = idx

            parts: List[str] = []
            if total_val is not None:
                price_str = f"**{_format_vnd(total_val)}**"
                if base_val is not None and base_val > total_val:
                    pct_txt = f" (-{disc_pct}%)" if disc_pct > 0 else ""
                    price_str += f" (giá gốc {_format_vnd(base_val)}{pct_txt})"
                parts.append(price_str)

            if isinstance(is_indoor, bool):
                parts.append("có mái che / trong nhà" if is_indoor else "sân ngoài trời")

            if rating is not None:
                rc_txt = f" ({review_count} đánh giá)" if review_count > 0 else ""
                parts.append(f"đánh giá {rating:.1f}★{rc_txt}")

            header = f"{idx}. **{name}**"
            if branch:
                header += f" ({branch})"
            if start_t and end_t:
                header += f" • {start_t}–{end_t}"
            if recommended:
                header += " • **Khuyên chọn**"

            line = f"{header}: " + ", ".join(parts) if parts else header
            warnings = [w for w in (weather_warn, facility_warn) if w]
            if warnings:
                line += f" — Lưu ý: {' '.join(warnings)}"
            lines.append(line)

        if rec_opt is not None and rec_idx is not None:
            rec_name = rec_opt.get("fieldName") or f"Sân số {rec_idx}"
            rec_reason = str(rec_opt.get("advisor_reason") or "").strip()
            rec_line = f"\n**Đề xuất ưu tiên:** Chọn **sân số {rec_idx} ({rec_name})**"
            if rec_reason:
                rec_line += f" vì {rec_reason[0].lower() + rec_reason[1:] if len(rec_reason) > 1 else rec_reason}"
            rec_line = rec_line.rstrip(".") + "."
            if cheapest_idx is not None and cheapest_idx != rec_idx and cheapest_val is not None:
                rec_line += f" Nếu ưu tiên giá thấp nhất, **sân số {cheapest_idx}** đang có tổng giá {_format_vnd(cheapest_val)}."
            lines.append(rec_line)
        else:
            lines.append(
                "\nLưu ý: Các sân trong danh sách hiện đều có cảnh báo bảo trì; bạn có thể cân nhắc đổi chi nhánh hoặc khung giờ khác."
            )

        return "\n".join(lines)

    # ------------------------------------------------------------------
    # 11. Contextual Quick-Reply Suggestions
    # ------------------------------------------------------------------
    def build_context_suggestions(self, state: Optional[Dict[str, Any]]) -> List[str]:
        """
        Returns 3–4 contextual Vietnamese quick-reply chips tailored to the current conversation step.
        Grounded in real `supported_sports` when provided (never suggests unsupported sports).
        """
        st = state if isinstance(state, dict) else {}
        intent = str(st.get("intent") or "").strip().lower()
        has_options = bool(st.get("has_options"))
        has_proposal = bool(st.get("has_proposal"))
        has_hold = bool(st.get("has_hold"))
        rain_risk = bool(st.get("rain_risk"))
        over_budget = bool(st.get("over_budget"))
        has_vouchers = bool(st.get("has_vouchers"))
        supported_sports = [
            str(s).strip()
            for s in (st.get("supported_sports") or [])
            if isinstance(s, str) and s.strip()
        ]
        criteria = st.get("criteria") if isinstance(st.get("criteria"), dict) else {}
        has_sport = bool(criteria.get("sport"))
        has_branch = bool(criteria.get("branch"))

        chips: List[str] = []

        def _add(label: str) -> None:
            clean = label.strip()
            if clean and clean not in chips:
                chips.append(clean)

        if has_hold:
            _add("Hủy giữ chỗ")
            _add("Xem mã giảm giá hôm nay")
            _add("Chính sách hủy và hoàn tiền")
            _add("Tìm thêm khung giờ khác")
        elif has_proposal:
            _add("Xác nhận giữ chỗ")
            _add("Thử sân khác")
            if has_vouchers:
                _add("Xem mã giảm giá áp dụng")
            else:
                _add("Đổi khung giờ khác")
            if rain_risk:
                _add("Kiểm tra sân có mái che")
            else:
                _add("Chính sách giữ chỗ 10 phút")
        elif over_budget:
            _add("Tìm khung giờ thấp điểm rẻ hơn")
            _add("Bỏ giới hạn ngân sách")
            _add("Xem mã giảm giá hôm nay")
            _add("Đổi sang chi nhánh khác")
        elif has_options:
            _add("So sánh các sân vừa gợi ý")
            _add("Chọn sân số 1")
            if rain_risk:
                _add("Ưu tiên sân có mái che")
            elif has_vouchers:
                _add("Xem mã giảm giá hôm nay")
            else:
                _add("Tìm sân rẻ hơn")
            _add("Đổi khung giờ khác")
        elif intent == "check_promotions":
            if supported_sports:
                _add(f"Tìm sân {supported_sports[0]} tối nay")
            else:
                _add("Tìm sân trống tối nay")
            _add("Tìm sân rẻ nhất hôm nay")
            _add("Chính sách áp dụng voucher")
            _add("Kiểm tra thời tiết hôm nay")
        elif intent == "weather_check" or rain_risk:
            _add("Tìm sân có mái che tối nay")
            indoor_sport = next(
                (s for s in supported_sports if _sport_to_key(s) in ("badminton", "basketball")),
                None,
            )
            if indoor_sport:
                _add(f"Tìm sân {indoor_sport} tối nay")
            else:
                _add("Tìm sân trong nhà hôm nay")
            _add("Xem mã giảm giá hôm nay")
            _add("Tìm kèo ghép đội")
        elif intent == "check_tournaments":
            if supported_sports:
                _add(f"Tìm sân {supported_sports[0]} tối nay")
            else:
                _add("Tìm sân trống tối nay")
            _add("Xem thể lệ và giải thưởng")
            _add("Xem mã giảm giá hôm nay")
            _add("Tìm kèo ghép đội")
        elif intent == "matchmaking_hint":
            if supported_sports:
                _add(f"Tìm sân {supported_sports[0]} tối nay")
            else:
                _add("Tìm sân trống tối nay")
            _add("Xem mã giảm giá hôm nay")
            _add("Chính sách đặt sân SPORTY")
            _add("Kiểm tra thời tiết hôm nay")
        elif intent in ("policy", "sports"):
            _add("Tìm sân trống tối nay")
            _add("Xem mã giảm giá hôm nay")
            _add("Kiểm tra thời tiết hôm nay")
            _add("Tìm kèo ghép đội")
        elif not has_sport:
            if supported_sports:
                for sp in supported_sports[:2]:
                    _add(f"Tìm sân {sp} tối nay")
            else:
                _add("Tìm sân trống tối nay")
                _add("Xem bảng giá thuê sân")
            _add("Xem mã giảm giá hôm nay")
            _add("Tìm kèo ghép đội")
        else:
            _add("Tối nay 18h-20h")
            _add("Cuối tuần buổi sáng")
            if not has_branch:
                _add("Tìm tại chi nhánh Quận 7")
            else:
                _add("Ưu tiên sân có mái che")
            _add("Xem mã giảm giá hôm nay")

        return chips[:4]


booking_advisor = BookingAdvisor()
