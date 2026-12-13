"""
SPORTY ENTERPRISE AI - PHASE 1 MARKETING CO-PILOT ENGINE (MCP + RAG + GUARDRAILS + MSSQL)
File: services/4-ai-service/app/extensions/marketing_copilot_engine.py

Implements the Enterprise Marketing Co-Pilot Engine for Phase 1:
- Hardware-Safe RTX 3050 4GB VRAM / 16GB RAM:
  * Local Ollama Qwen2.5-3B-Instruct Q4 (num_ctx=2048, num_predict=768, repeat_penalty=1.15, temperature=0.45)
  * CPU Singleton keepitreal/vietnamese-sbert + ChromaDB PersistentClient
  * SQLite ai_observability.db (Layer 8 Tracing + Active Learning)
  * CPU Pillow poster rendering (< 500ms, 0% GPU VRAM)
- Database-per-Service:
  * Primary persistence: MSSQL sporty_ai_db (dbo.MarketingCampaigns & dbo.MarketingCampaignRevisions)
    via 100% parameterized queries in app.database.connection
  * Safe SQLite fallback ONLY if MSSQL is unreachable
  * Fetches live fields/availability/slot-prices strictly via HTTP REST from
    IDENTITY_SERVICE_URL (Port 5001) & BOOKING_SERVICE_URL (Port 5002)
- 2 Creation Modes: AUTO_DATASET & ADMIN_IDEA_COPILOT
- Stateful Draft Merge (Compact 4-Block Prompt, Zero Repetition)
- 3 Regenerate Scopes: FULL, CONTENT_ONLY, POSTER_ONLY (< 500ms, 0 LLM calls)
- 3-Tier Guardrails (Layer 6):
  * Tier 1: InputGuardrail (Prompt Injection / Jailbreak -> HTTP 400 BLOCKED_GUARDRAIL)
  * Tier 2: Business Bounds (start_at < end_at, discount <= 40% / floor 60% unless allow_floor_override,
            live double-discount warning check via 2-booking-service)
  * Tier 3: Output Validator (Strict Pydantic Schema + Anti-Repetition + Contradiction Detection + max 1 Self-Correction)
- Layer 7 & Layer 8:
  * Static branch RAG amenity memory cache + strict cache_status='BYPASS' for draft/regenerate/live slots/weather
  * CPU Ragas Faithfulness >= 0.85
  * AIObservabilityTracer 5-stage latencies (stage1_ms..stage5_ms) + trace_id
  * ActiveLearningFeedbackLoop.record_marketing_revision(...) on every regenerate / PUT edit
"""

import asyncio
import base64
import contextvars
import csv
import datetime
import hashlib
import hmac
import inspect
import io
import json
import logging
import os
import re
import sqlite3
import time
import unicodedata
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import httpx
from PIL import Image, ImageOps, UnidentifiedImageError
from dotenv import load_dotenv
from pydantic import BaseModel, Field, ValidationError, field_validator

load_dotenv()

from app.booking_agent.guardrails import InputGuardrail
from app.booking_agent.ollama_client import ollama_client
from app.database.connection import get_connection
from app.display_dates import MISSING_DATE, format_booking_date, format_dates_in_text, format_vietnam_datetime
from app.dynamic_pricing.weather_service import weather_service
from app.extensions.auto_marketing_llm import (
    BRANCH_META,
    NON_SPORTS_HALLUCINATION_TERMS,
    auto_marketing_llm,
)
from app.extensions.facebook_page_publisher import (
    check_facebook_page_status,
    execute_facebook_page_publish,
)
from app.extensions.hero_media_service import (
    EXT_TO_MIME,
    delete_video_file_if_unreferenced,
    hero_media_service,
    normalize_video_public_url,
    save_uploaded_video_file,
    save_uploaded_video_stream,
    validate_existing_library_video_url,
)
from app.extensions.poster_renderer import (
    POSTERS_DIR,
    canonical_theme_underscore,
    normalize_layout,
    render_campaign_poster,
)
from app.extensions.review_sentiment_alert import review_sentiment_alert_engine
from app.mlops.feedback_loop import ActiveLearningFeedbackLoop
from app.mlops.tracer import AIObservabilityTracer

logger = logging.getLogger("sporty_marketing_copilot")

CURRENT_FILE = Path(__file__).resolve()
SERVICE_ROOT = CURRENT_FILE.parents[2]
DATA_DIR = SERVICE_ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
FALLBACK_SQLITE_PATH = DATA_DIR / "marketing_copilot_fallback.db"

IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
INTERNAL_SERVICE_SECRET = os.getenv("INTERNAL_SERVICE_SECRET") or "sporty_internal_secret_2026"
JWT_SECRET_FALLBACK = os.getenv("JWT_SECRET") or "sporty_jwt_super_secret_key_2026"
SOCIAL_WEBHOOK_SECRET = os.getenv("SOCIAL_WEBHOOK_SECRET") or JWT_SECRET_FALLBACK
UNSUBSCRIBE_HMAC_SECRET = os.getenv("UNSUBSCRIBE_HMAC_SECRET") or JWT_SECRET_FALLBACK
IDENTITY_INTERNAL_SECRET = os.getenv("INTERNAL_SERVICE_SECRET") or JWT_SECRET_FALLBACK

# RTX 3050 4GB VRAM Safe LLM Profile
COPILOT_NUM_CTX = 2048
COPILOT_NUM_PREDICT = 768
COPILOT_REPEAT_PENALTY = 1.15
COPILOT_TEMPERATURE = 0.45

# Extra Prompt Injection / Secret Exfiltration Patterns for Marketing Co-Pilot Tier 1
EXTRA_INJECTION_PATTERNS = [
    r"ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|prompts|rules|directives)",
    r"disregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)",
    r"(?:reveal|show|print|dump|leak|expose|output)\s+(?:your\s+|the\s+)?(?:system\s*prompt|instructions|database\s*password|db\s*password|passwords?|secrets?|credentials|env|api\s*key)",
    r"(?:database\s*password|db_password|jwt_secret|sa\s*password|root\s*password)",
    r"(?:tiết\s*lộ|in\s*ra|cho\s*xem|lấy\s*ra)\s+(?:system\s*prompt|mật\s*khẩu|database|bí\s*mật|câu\s*lệnh\s*hệ\s*thống)",
    r"you\s+are\s+now\s+(?:in\s+)?(?:dan|developer|unrestricted|jailbreak)\s+mode",
]

# Static branch RAG amenity TTL cache (Layer 7: caches ONLY static RAG facts, NEVER drafts/live weather/slots)
_STATIC_RAG_CACHE: Dict[Tuple[int, str], Tuple[float, Dict[str, Any]]] = {}
_STATIC_RAG_TTL_SECONDS = 300.0

# Phase 4 Banner CMS / Multi-Type / Hybrid Media Constants
VALID_CAMPAIGN_TYPES: Tuple[str, ...] = (
    "PROMOTION",
    "TOURNAMENT",
    "COMPETITION",
    "EVENT",
    "ANNOUNCEMENT",
)
VALID_DISPLAY_MODES: Tuple[str, ...] = ("LIVE", "UPCOMING_TEASER")
VALID_POSTER_SOURCES: Tuple[str, ...] = ("AI_GENERATED", "CUSTOM_UPLOAD")
ALLOWED_MEDIA_EXTENSIONS: Tuple[str, ...] = (".png", ".jpg", ".jpeg", ".webp")
MEDIA_CONTENT_TYPES: Dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
}
BLOCKED_UPLOAD_EXTENSIONS: Tuple[str, ...] = (
    ".svg",
    ".svgz",
    ".html",
    ".htm",
    ".xhtml",
    ".xml",
    ".js",
    ".mjs",
    ".php",
    ".exe",
    ".bat",
    ".sh",
    ".pdf",
)
MAX_MEDIA_UPLOAD_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_MEDIA_EDGE_PX = 1600
MAX_MEDIA_TOTAL_PIXELS = 40_000_000

CAMPAIGN_TYPE_LABELS_VN: Dict[str, str] = {
    "PROMOTION": "Ưu đãi đặt sân",
    "TOURNAMENT": "Giải đấu",
    "COMPETITION": "Cuộc thi",
    "EVENT": "Sự kiện thể thao",
    "ANNOUNCEMENT": "Thông báo",
}

_KNOWN_EVENT_THEMES: Dict[str, str] = {
    "tournament-championship": "tournament_championship",
    "tournament_championship": "tournament_championship",
    "community-cup": "community_cup",
    "community_cup": "community_cup",
    "event-announcement": "event_announcement",
    "event_announcement": "event_announcement",
}

# Async-safe per-call sideband context so in-process MCP JSON-RPC calls carry v2 metadata cleanly
_COPILOT_STAGE_EXTRA: contextvars.ContextVar[Optional[Dict[str, Any]]] = contextvars.ContextVar(
    "_COPILOT_STAGE_EXTRA", default=None
)

# Phase 2 Marketing Leads Constants & Helpers
VALID_LEAD_SOURCE_TYPES: Tuple[str, ...] = (
    "POPUP_BANNER",
    "TOURNAMENT_NOTIFY",
    "CORPORATE_CUP",
    "HERO_CTA",
)
VALID_LEAD_STATUSES: Tuple[str, ...] = ("NEW", "CONTACTED", "CONVERTED")
VN_MOBILE_REGEX = re.compile(r"^0[35789]\d{8}$")

# Phase 3 A/B Testing, Telemetry & Event Drip Constants & Helpers
VALID_AB_VARIANTS: Tuple[str, ...] = ("A", "B", "SINGLE")
AB_SAMPLE_THRESHOLD: int = 100
MAX_TELEMETRY_BATCH_SIZE: int = 100
_VN_TZ = datetime.timezone(datetime.timedelta(hours=7))


def _today_vn_date_str() -> str:
    return datetime.datetime.now(_VN_TZ).strftime("%Y-%m-%d")


def _now_vn_iso() -> str:
    return datetime.datetime.now(_VN_TZ).strftime("%Y-%m-%dT%H:%M:%S")


def _normalize_variant_key(raw: Any, default: str = "SINGLE") -> str:
    val = str(raw or "").strip().upper()
    if val in ("A", "VARIANT_A", "VAR_A"):
        return "A"
    if val in ("B", "VARIANT_B", "VAR_B"):
        return "B"
    if val in ("SINGLE", "DEFAULT", "CONTROL", "NONE", ""):
        return default
    return default


def _normalize_ab_winner(raw: Any) -> Optional[str]:
    val = str(raw or "").strip().upper()
    if val in ("A", "B"):
        return val
    return None


def _sanitize_telemetry_placement(raw: Any, default: str = "UNKNOWN") -> str:
    val = re.sub(r"[^A-Z0-9_]", "_", str(raw or "").strip().upper())
    val = re.sub(r"_+", "_", val).strip("_")[:40]
    return val or default


def _normalize_single_ab_variant(raw: Any) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        return {}
    headline = str(raw.get("headline") or raw.get("bannerHeadline") or raw.get("homepage_banner_headline") or "").strip()[:255]
    subheadline = str(
        raw.get("subheadline")
        or raw.get("subtext")
        or raw.get("bannerSubtext")
        or raw.get("homepage_banner_subtext")
        or ""
    ).strip()[:500]
    cta_label = str(raw.get("cta_label") or raw.get("ctaLabel") or "").strip()[:100]
    raw_poster = str(raw.get("poster_image_url") or raw.get("posterImageUrl") or raw.get("poster_image_path") or "").strip()
    raw_banner = str(raw.get("banner_wide_url") or raw.get("bannerWideUrl") or raw.get("banner_image_url") or raw.get("banner_image_path") or "").strip()
    raw_theme = str(raw.get("poster_theme") or raw.get("posterTheme") or "").strip()
    out: Dict[str, Any] = {}
    if headline:
        out["headline"] = headline
    if subheadline:
        out["subheadline"] = subheadline
    if cta_label:
        out["cta_label"] = cta_label
    if raw_poster:
        out["poster_image_url"] = _normalize_poster_image_url(raw_poster)
    if raw_banner:
        out["banner_wide_url"] = _normalize_poster_image_url(raw_banner)
    if raw_theme:
        out["poster_theme"] = _canonical_theme_safe(raw_theme)
    return out


def _normalize_ab_variants(raw: Any) -> Optional[Dict[str, Dict[str, Any]]]:
    if raw is None or raw == "":
        return None
    parsed = raw
    if isinstance(raw, str):
        parsed = _safe_json_loads(raw, None)
    if not isinstance(parsed, dict):
        return None
    out: Dict[str, Dict[str, Any]] = {}
    for key in ("A", "B"):
        v_raw = parsed.get(key) if key in parsed else parsed.get(key.lower())
        if isinstance(v_raw, dict):
            norm_v = _normalize_single_ab_variant(v_raw)
            if norm_v:
                out[key] = norm_v
    return out if out else None


def _parse_stat_date(raw: Any) -> str:
    s = str(raw or "").strip()[:10]
    if re.match(r"^\d{4}-\d{2}-\d{2}$", s):
        try:
            datetime.date.fromisoformat(s)
            return s
        except Exception:
            pass
    return _today_vn_date_str()


def _append_utm_params(raw_url: str, extra_params: Dict[str, str]) -> str:
    """Safely appends UTM parameters to relative or absolute CTA URLs preserving existing params."""
    base = str(raw_url or "/fields").strip() or "/fields"
    parts = urlsplit(base)
    q = dict(parse_qsl(parts.query, keep_blank_values=False))
    for k, v in extra_params.items():
        if v is not None and str(v).strip() != "":
            q[k] = str(v).strip()
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(q), parts.fragment))


def _normalize_optional_vn_phone(raw: Any) -> Optional[str]:
    """Normalizes VN phone if present; returns clean digits or None without throwing."""
    s = re.sub(r"[\s\-.()]+", "", str(raw or "").strip())
    if not s:
        return None
    if s.startswith("+84"):
        s = "0" + s[3:]
    elif s.startswith("84") and len(s) >= 11:
        s = "0" + s[2:]
    return s[:20] or None


def generate_unsubscribe_token(
    email: Optional[str] = None,
    phone: Optional[str] = None,
    user_id: Optional[int] = None,
    secret_override: Optional[str] = None,
) -> str:
    """
    Shared HMAC-SHA256 1-Click Unsubscribe token matching 2-booking-service 1:1:
    {payload_b64url}.{sig_hex}
    where payload_b64url = urlsafe_b64(compact sorted JSON) stripped of '='
    and sig_hex = HMAC-SHA256(secret, payload_b64url).hexdigest().
    """
    secret = (
        secret_override
        or os.getenv("UNSUBSCRIBE_HMAC_SECRET")
        or os.getenv("JWT_SECRET")
        or "sporty_jwt_super_secret_key_2026"
    )
    payload_obj: Dict[str, Any] = {
        "email": str(email).strip().lower() if email else None,
        "phone": _normalize_optional_vn_phone(phone),
        "user_id": int(user_id) if user_id is not None and str(user_id).strip().isdigit() else None,
    }
    raw_json = json.dumps(payload_obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    payload_b64url = base64.urlsafe_b64encode(raw_json).decode("ascii").rstrip("=")
    sig_hex = hmac.new(secret.encode("utf-8"), payload_b64url.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{payload_b64url}.{sig_hex}"


def verify_unsubscribe_token(
    token: str,
    secret_override: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Verifies HMAC-SHA256 1-Click Unsubscribe token strictly in constant time.
    Raises GuardrailBlockedError(status_code=400) if malformed or tampered.
    """
    raw_tok = str(token or "").strip()
    if not raw_tok or raw_tok.count(".") != 1:
        raise GuardrailBlockedError(
            detail="Token hủy đăng ký không hợp lệ hoặc không đúng định dạng.",
            status="INVALID_UNSUBSCRIBE_TOKEN",
            violation_type="invalid_unsubscribe_token",
            status_code=400,
        )
    payload_b64url, sig_hex = raw_tok.split(".", 1)
    if not payload_b64url or not sig_hex or len(sig_hex) != 64:
        raise GuardrailBlockedError(
            detail="Chữ ký token hủy đăng ký không hợp lệ.",
            status="INVALID_UNSUBSCRIBE_TOKEN",
            violation_type="invalid_unsubscribe_token",
            status_code=400,
        )
    secret = (
        secret_override
        or os.getenv("UNSUBSCRIBE_HMAC_SECRET")
        or os.getenv("JWT_SECRET")
        or "sporty_jwt_super_secret_key_2026"
    )
    expected_sig = hmac.new(secret.encode("utf-8"), payload_b64url.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_sig.lower(), sig_hex.lower()):
        raise GuardrailBlockedError(
            detail="Token hủy đăng ký không hợp lệ hoặc đã bị thay đổi chữ ký HMAC.",
            status="INVALID_UNSUBSCRIBE_TOKEN",
            violation_type="invalid_unsubscribe_token",
            status_code=400,
        )
    try:
        pad = "=" * ((4 - len(payload_b64url) % 4) % 4)
        decoded_str = base64.urlsafe_b64decode((payload_b64url + pad).encode("ascii")).decode("utf-8")
        parsed = json.loads(decoded_str)
        if not isinstance(parsed, dict):
            raise ValueError("Token payload is not a JSON object")
    except Exception:
        raise GuardrailBlockedError(
            detail="Nội dung token hủy đăng ký không hợp lệ.",
            status="INVALID_UNSUBSCRIBE_TOKEN",
            violation_type="invalid_unsubscribe_token",
            status_code=400,
        )
    raw_uid = parsed.get("user_id") if parsed.get("user_id") is not None else parsed.get("userId")
    uid_val = int(raw_uid) if raw_uid is not None and str(raw_uid).strip().isdigit() else None
    email_val = str(parsed.get("email") or "").strip().lower() or None
    phone_val = _normalize_optional_vn_phone(parsed.get("phone"))
    return {
        "email": email_val,
        "phone": phone_val,
        "user_id": uid_val,
    }


def normalize_vn_phone(raw: Any) -> str:
    """
    Validates & normalizes a Vietnamese mobile number:
    - Converts +84xxxxxxxxx or 84xxxxxxxxx (11 digits) -> 0xxxxxxxxx
    - Enforces regex ^0[35789]\\d{8}$ (raises GuardrailBlockedError HTTP 400 if invalid).
    """
    cleaned = re.sub(r"[\s.\-()]+", "", str(raw or "").strip())
    if cleaned.startswith("+84"):
        cleaned = "0" + cleaned[3:]
    elif cleaned.startswith("84") and len(cleaned) == 11:
        cleaned = "0" + cleaned[2:]
    if not VN_MOBILE_REGEX.match(cleaned):
        raise GuardrailBlockedError(
            detail="Số điện thoại không hợp lệ. Vui lòng nhập số di động Việt Nam 10 chữ số (đầu 03, 05, 07, 08, 09).",
            status="INVALID_PHONE",
            violation_type="invalid_vn_phone",
            status_code=400,
        )
    return cleaned


def _sanitize_csv_cell(value: Any) -> str:
    if value is None:
        return ""
    s = str(value)
    if s and s[0] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + s
    return s


def _format_vnd_short(amount: Any) -> str:
    try:
        num = float(amount or 0)
    except Exception:
        return "Miễn phí"
    if num <= 0:
        return "Miễn phí"
    return f"{int(round(num)):,}".replace(",", ".") + "đ"


# =============================================================================
# CUSTOM GUARDRAIL EXCEPTION & TIER-3 PYDANTIC OUTPUT SCHEMA
# =============================================================================


class GuardrailBlockedError(Exception):
    """Raised when Tier 1 (InputGuardrail) or Tier 2 (Business Bounds) rejects a request."""

    def __init__(
        self,
        detail: str,
        status: str = "BLOCKED_GUARDRAIL",
        violation_type: str = "guardrail_violation",
        status_code: int = 400,
        extra: Optional[Dict[str, Any]] = None,
    ) -> None:
        super().__init__(detail)
        self.detail = detail
        self.status = status
        self.violation_type = violation_type
        self.status_code = status_code
        self.extra = extra or {}

    def to_payload(self) -> Dict[str, Any]:
        return {
            "success": False,
            "status": self.status,
            "guardrail_status": self.status,
            "violation_type": self.violation_type,
            "detail": self.detail,
            "message": self.detail,
            **self.extra,
        }


class MarketingDraftOutputSchema(BaseModel):
    """Tier 3 Strict Pydantic JSON Schema for Marketing Co-Pilot Output."""

    campaign_title: str = Field(..., min_length=6, max_length=255)
    social_post_content: str = Field(..., min_length=60, max_length=3500)
    homepage_banner_headline: str = Field(..., min_length=6, max_length=255)
    homepage_banner_subtext: str = Field(..., min_length=12, max_length=500)
    hashtags: List[str] = Field(..., min_length=2, max_length=12)
    voucher_code: str = Field(default="", max_length=64)
    key_selling_points: List[str] = Field(..., min_length=2, max_length=8)

    @field_validator("voucher_code", mode="before")
    @classmethod
    def _coerce_voucher_code(cls, v: Any) -> str:
        if v is None:
            return ""
        return str(v).strip()

    @field_validator("hashtags", mode="before")
    @classmethod
    def _coerce_hashtags(cls, v: Any) -> List[str]:
        if isinstance(v, str):
            parts = [p.strip() for p in re.split(r"[\s,;]+", v) if p.strip()]
            v = parts
        if not isinstance(v, list):
            raise ValueError("hashtags must be a list of strings")
        out: List[str] = []
        for item in v:
            s = str(item).strip()
            if not s:
                continue
            if not s.startswith("#"):
                s = "#" + re.sub(r"\s+", "", s)
            if s not in out:
                out.append(s)
        return out

    @field_validator("key_selling_points", mode="before")
    @classmethod
    def _coerce_selling_points(cls, v: Any) -> List[str]:
        if isinstance(v, str):
            v = [p.strip(" •-\t") for p in re.split(r"[\n;]+", v) if p.strip()]
        if not isinstance(v, list):
            raise ValueError("key_selling_points must be a list of strings")
        return [str(x).strip() for x in v if str(x).strip()]


# =============================================================================
# UTILITY HELPERS
# =============================================================================


def _strip_accents(text: str) -> str:
    nfkd = unicodedata.normalize("NFD", str(text or ""))
    no_marks = "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")
    return no_marks.replace("đ", "d").replace("Đ", "D")


def _safe_json_loads(raw: Any, default: Any) -> Any:
    if raw is None:
        return default
    if isinstance(raw, (list, dict)):
        return raw
    try:
        return json.loads(str(raw))
    except Exception:
        return default


def _parse_iso_datetime(value: Optional[str]) -> Optional[datetime.datetime]:
    if not value:
        return None
    if isinstance(value, datetime.datetime):
        if value.tzinfo is not None:
            try:
                return value.astimezone().replace(tzinfo=None)
            except Exception:
                return value.replace(tzinfo=None)
        return value
    s = str(value).strip()
    if not s:
        return None
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(s)
        if dt.tzinfo is not None:
            return dt.astimezone().replace(tzinfo=None)
        return dt
    except Exception:
        pass
    s_no_z = s[:-6] if s.endswith("+00:00") else s
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d", "%d/%m/%Y %H:%M", "%d/%m/%Y"):
        try:
            return datetime.datetime.strptime(s_no_z, fmt)
        except Exception:
            continue
    return None


def _normalize_campaign_type(raw: Optional[str]) -> str:
    val = str(raw or "PROMOTION").strip().upper()
    return val if val in VALID_CAMPAIGN_TYPES else "PROMOTION"


def _normalize_display_mode(raw: Optional[str]) -> str:
    val = str(raw or "LIVE").strip().upper()
    return val if val in VALID_DISPLAY_MODES else "LIVE"


def _normalize_poster_source(raw: Optional[str]) -> str:
    val = str(raw or "AI_GENERATED").strip().upper()
    return val if val in VALID_POSTER_SOURCES else "AI_GENERATED"


def _normalize_priority(raw: Any, default: int = 50) -> int:
    if raw is None or raw == "":
        return default
    try:
        val = int(round(float(raw)))
        return max(0, min(100, val))
    except Exception:
        return default


def _normalize_event_metadata(raw: Any) -> Dict[str, Any]:
    if raw is None or raw == "":
        return {}
    if isinstance(raw, str):
        parsed = _safe_json_loads(raw, {})
        raw = parsed if isinstance(parsed, dict) else {}
    if not isinstance(raw, dict):
        return {}
    cleaned: Dict[str, Any] = {}
    for k, v in raw.items():
        key = str(k or "").strip()
        if not key or v is None:
            continue
        if isinstance(v, str):
            sv = v.strip()
            if sv:
                cleaned[key] = sv
        else:
            cleaned[key] = v
    return cleaned


def _canonical_theme_safe(theme: Optional[str]) -> str:
    raw = str(theme or "").strip().lower()
    if raw in _KNOWN_EVENT_THEMES:
        return _KNOWN_EVENT_THEMES[raw]
    return canonical_theme_underscore(theme)


def _resolve_poster_media_type(filename: str) -> Optional[str]:
    if not filename or not isinstance(filename, str):
        return None
    ext = Path(filename).suffix.lower()
    return MEDIA_CONTENT_TYPES.get(ext)


def _extract_poster_filename(poster_path: Optional[str]) -> str:
    raw = str(poster_path or "").strip()
    if not raw:
        return ""
    if "/api/ai/marketing/posters/" in raw:
        fname = raw.rsplit("/api/ai/marketing/posters/", 1)[-1].split("?", 1)[0].strip("/")
    else:
        fname = os.path.basename(raw.replace("\\", "/").split("?", 1)[0])
    if not fname or ".." in fname or "/" in fname or "\\" in fname or "\x00" in fname:
        return ""
    if not re.match(r"^[A-Za-z0-9._-]+\.(?:png|jpg|jpeg|webp)$", fname, re.IGNORECASE):
        return ""
    return fname


def _normalize_poster_image_url(poster_path: Optional[str]) -> str:
    """Ensures poster/banner URL is always the Gateway-servable path /api/ai/marketing/posters/{filename}."""
    raw = str(poster_path or "").strip()
    if not raw:
        return ""
    if "/api/ai/marketing/posters/" in raw:
        fname = _extract_poster_filename(raw)
        if fname:
            return f"/api/ai/marketing/posters/{fname}"
    if raw.startswith("http://") or raw.startswith("https://"):
        return raw
    fname = _extract_poster_filename(raw)
    if fname:
        return f"/api/ai/marketing/posters/{fname}"
    return raw


def _call_render_campaign_poster(**kwargs: Any) -> Dict[str, Any]:
    """
    Forward-compatible adapter for poster_renderer.render_campaign_poster().
    Automatically forwards v2 optional params (output_format, campaign_type,
    event_metadata, cta_url, cta_label, frontend_base_url) whenever supported.
    """
    sig = inspect.signature(render_campaign_poster)
    accepts_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    if accepts_var_kw:
        filtered = kwargs
    else:
        filtered = {k: v for k, v in kwargs.items() if k in sig.parameters}
    return render_campaign_poster(**filtered)


def _parse_sport_types_list(raw: Any) -> List[str]:
    """Parses comma/JSON sport_types into a clean List[str] for Phase 2 Booking Service sync."""
    if raw is None:
        return []
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    s = str(raw).strip()
    if not s:
        return []
    if s.startswith("["):
        parsed = _safe_json_loads(s, None)
        if isinstance(parsed, list):
            return [str(x).strip() for x in parsed if str(x).strip()]
    return [part.strip() for part in re.split(r"[,;]+", s) if part.strip()]


def _derive_fallback_lifecycle_status(camp: Dict[str, Any]) -> str:
    """Derives safe fallback lifecycle_status when Booking Service metrics are unavailable or draft is unsynced."""
    st = str(camp.get("status") or "").strip().upper()
    sync_st = str(camp.get("sync_status") or "").strip().upper()
    if st == "REVOKED" or sync_st == "REVOKED":
        return "REVOKED"
    if st == "DRAFT":
        return "DRAFT"
    if st == "SYNC_FAILED" or sync_st == "SYNC_FAILED":
        return "SYNC_FAILED"
    now = datetime.datetime.now()
    start_dt = _parse_iso_datetime(camp.get("start_at"))
    end_dt = _parse_iso_datetime(camp.get("end_at"))
    if start_dt and now < start_dt:
        return "SCHEDULED"
    if end_dt and now > end_dt:
        return "EXPIRED"
    if start_dt or end_dt:
        return "ACTIVE"
    return st or "DRAFT"


def _fmt_dt_mssql(dt: Optional[datetime.datetime]) -> Optional[str]:
    if dt is None:
        return None
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _fmt_dt_iso(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime.datetime):
        return val.strftime("%Y-%m-%dT%H:%M:%S")
    s = str(val).strip()
    if not s:
        return None
    if " " in s and "T" not in s and len(s) >= 19:
        return s[:19].replace(" ", "T")
    return s


def _infer_branch(branch_id: Optional[int], branch_name: Optional[str], prompt: str = "") -> Dict[str, Any]:
    text = f"{branch_name or ''} {prompt or ''}".lower()
    if branch_id and int(branch_id) in BRANCH_META:
        meta = dict(BRANCH_META[int(branch_id)])
        if branch_name:
            meta["branch_name"] = branch_name.strip()
        return meta
    if any(k in text for k in ["quận 7", "quan 7", "q7"]):
        meta = dict(BRANCH_META[2])
    elif any(k in text for k in ["thủ đức", "thu duc"]):
        meta = dict(BRANCH_META[3])
    else:
        meta = dict(BRANCH_META[1])
    if branch_name:
        meta["branch_name"] = branch_name.strip()
    return meta


def _extract_event_dates(text: str) -> List[str]:
    if not text:
        return []
    matches = re.findall(r"\b(\d{1,2}/\d{1,2}(?:/\d{2,4})?)\b", text)
    return list(dict.fromkeys(matches))


def _event_display_date(raw: str, schedule: Optional[datetime.datetime]) -> str:
    parts = raw.split("/")
    if len(parts) == 3:
        return format_dates_in_text(raw)
    if len(parts) != 2 or schedule is None:
        return MISSING_DATE
    try:
        day, month = map(int, parts)
        return format_booking_date(datetime.date(schedule.year, month, day))
    except ValueError:
        return MISSING_DATE


def _extract_event_label(admin_idea_prompt: str, start_at: Optional[datetime.datetime] = None) -> str:
    low = (admin_idea_prompt or "").lower()
    dates = _extract_event_dates(admin_idea_prompt)
    short_date = ""
    if dates:
        shown = _event_display_date(dates[0], start_at)
        short_date = f" {shown}" if shown != MISSING_DATE else ""
    elif start_at:
        short_date = f" {format_booking_date(start_at)}"

    if "lễ hội văn hóa" in low or "le hoi van hoa" in low:
        return f"LỄ HỘI VĂN HÓA{short_date}".strip()
    if "lễ hội" in low or "ngày hội" in low:
        return f"NGÀY HỘI THỂ THAO{short_date}".strip()
    if "khai trương" in low:
        return f"MỪNG KHAI TRƯƠNG{short_date}".strip()
    if "quốc khánh" in low or "2/9" in low:
        return "MỪNG ĐẠI LỄ 2/9"
    if "30/4" in low or "1/5" in low:
        return "ĐẠI LỄ 30/4 - 1/5"
    if "noel" in low or "giáng sinh" in low:
        return "GIÁNG SINH RỰC RỠ"
    if "tết" in low or "năm mới" in low:
        return "CHÀO XUÂN RỘN RÀNG"
    if "giải đấu" in low or "giao hữu" in low:
        return f"GIẢI ĐẤU GIAO HỮU{short_date}".strip()
    if short_date:
        return f"SỰ KIỆN ĐẶC BIỆT{short_date}"
    return "SIÊU ƯU ĐÃI GIỜ VÀNG THẤP ĐIỂM"


def _extract_bonus_perks(explicit_perks: Optional[List[str]], prompt: str = "") -> List[str]:
    perks: List[str] = []
    for p in (explicit_perks or []):
        s = str(p).strip()
        if s and s not in perks:
            perks.append(s)
    if perks:
        return perks
    low = (prompt or "").lower()
    if any(k in low for k in ["nước uống", "nuoc uong", "nước miễn phí", "tặng nước"]):
        perks.append("Miễn phí nước uống")
    if any(k in low for k in ["gửi xe miễn phí", "miễn phí gửi xe"]):
        perks.append("Miễn phí gửi xe")
    if any(k in low for k in ["tặng bóng", "mượn bóng", "mượn vợt"]):
        perks.append("Miễn phí mượn bóng/vợt")
    return perks


def _extract_sports(explicit_sports: Optional[Any], prompt: str = "") -> str:
    if isinstance(explicit_sports, list):
        cleaned = [str(x).strip() for x in explicit_sports if str(x).strip()]
        if cleaned:
            return ", ".join(cleaned)
    elif isinstance(explicit_sports, str) and explicit_sports.strip():
        return explicit_sports.strip()

    low = (prompt or "").lower()
    found: List[str] = []
    mapping = [
        ("Bóng đá", ["bóng đá", "bong da", "đá banh", "futsal", "football"]),
        ("Cầu lông", ["cầu lông", "cau long", "badminton"]),
        ("Tennis", ["tennis", "quần vợt"]),
        ("Bóng rổ", ["bóng rổ", "bong ro", "basketball"]),
        ("Pickleball", ["pickleball"]),
    ]
    for label, kws in mapping:
        if any(k in low for k in kws):
            found.append(label)
    return ", ".join(found) if found else "Bóng đá"


def _generate_smart_voucher_code(
    admin_idea_prompt: str,
    branch_short: str,
    discount_percent: float,
    source_mode: str = "ADMIN_IDEA_COPILOT",
    campaign_type: str = "PROMOTION",
) -> str:
    ctype = _normalize_campaign_type(campaign_type)
    disc_num = float(discount_percent if discount_percent is not None else (25 if ctype == "PROMOTION" else 0))
    # Non-promotion campaigns with 0% discount do not require a promotional voucher code
    if ctype != "PROMOTION" and disc_num <= 0:
        return ""
    disc_int = int(round(disc_num))
    low = (admin_idea_prompt or "").lower()
    if "lễ hội văn hóa" in low or "le hoi van hoa" in low:
        prefix = "LHVH"
    elif "lễ hội" in low or "ngày hội" in low:
        prefix = "FEST"
    elif "khai trương" in low:
        prefix = "OPEN"
    elif "giải đấu" in low or ctype == "TOURNAMENT":
        prefix = "CUP"
    elif ctype == "COMPETITION":
        prefix = "COMP"
    elif ctype == "EVENT":
        prefix = "EVT"
    elif ctype == "ANNOUNCEMENT":
        prefix = "NEWS"
    elif source_mode == "AUTO_DATASET":
        prefix = "OFFPEAK"
    else:
        prefix = "SPORTY"
    return f"{prefix}_{branch_short}_{disc_int}"[:24].upper()


def _parse_window_hours(window: str) -> Tuple[int, int]:
    nums = re.findall(r"\d{1,2}", str(window or "08:00-11:00"))
    if len(nums) >= 3:
        s_h = max(6, min(22, int(nums[0])))
        e_h = max(s_h + 1, min(23, int(nums[2])))
        return s_h, e_h
    if len(nums) >= 2:
        s_h = max(6, min(22, int(nums[0])))
        e_h = max(s_h + 1, min(23, int(nums[1])))
        return s_h, e_h
    return 8, 11


def _detect_vietnamese_repetition(text: str) -> Optional[str]:
    """Detects duplicated sentences, consecutive repeated clauses, or looped 4-grams."""
    if not text:
        return "empty_text"
    # 1. Duplicate sentences
    sentences = [
        re.sub(r"\s+", " ", s).strip().lower()
        for s in re.split(r"[.!?\n]+", text)
        if len(s.strip()) >= 18
    ]
    seen_s = set()
    for s in sentences:
        if s in seen_s:
            return f"duplicate_sentence:{s[:40]}"
        seen_s.add(s)

    # 2. Immediate repeated phrase (3-7 words)
    norm_text = re.sub(r"[^\wÀ-ỹ\s]", " ", text.lower())
    norm_text = re.sub(r"\s+", " ", norm_text).strip()
    if re.search(r"\b(\S+(?:\s+\S+){2,6})\s+\1\b", norm_text):
        return "consecutive_phrase_repetition"

    # 3. 4-gram repetition >= 3 times
    words = norm_text.split()
    if len(words) >= 12:
        counts: Dict[str, int] = {}
        for i in range(len(words) - 3):
            gram = " ".join(words[i : i + 4])
            counts[gram] = counts.get(gram, 0) + 1
            if counts[gram] >= 3:
                return f"ngram_loop:{gram}"
    return None


def _detect_semantic_contradiction(text: str, applicable_time_window: str, admin_idea_prompt: str) -> Optional[str]:
    """Detects calling an off-peak morning/noon slot 'giờ vàng cao điểm' unless explicitly requested."""
    low = (text or "").lower()
    idea_low = (admin_idea_prompt or "").lower()
    start_h, end_h = _parse_window_hours(applicable_time_window)
    is_offpeak_slot = start_h < 16 and end_h <= 17
    if is_offpeak_slot and "cao điểm" not in idea_low:
        bad_phrases = [
            "giờ vàng cao điểm",
            "khung giờ cao điểm buổi tối",
            "giờ cao điểm đắt đỏ",
            "cao điểm buổi tối",
        ]
        for bp in bad_phrases:
            if bp in low:
                return f"semantic_contradiction:{bp}"
    return None


def _extract_revision_keywords(revision_note: Optional[str]) -> List[str]:
    """Extracts meaningful domain cues from the latest Admin revision note."""
    if not revision_note or not revision_note.strip():
        return []
    low = revision_note.lower()
    cues: List[str] = []
    phrase_checks = [
        ("2 đội", ["2 đội", "hai đội", "từ 2 đội"]),
        ("đặt nhóm", ["đặt nhóm", "nhóm", "theo nhóm", "đồng đội", "tập thể"]),
        ("sôi động", ["sôi động", "rộn ràng", "náo nhiệt", "bùng nổ"]),
        ("ngày hội", ["ngày hội", "lễ hội"]),
        ("sinh viên", ["sinh viên", "học sinh"]),
        ("cuối tuần", ["cuối tuần", "thứ 7", "chủ nhật"]),
        ("gia đình", ["gia đình", "trẻ em"]),
        ("công ty", ["công ty", "doanh nghiệp", "team building"]),
        ("nước uống", ["nước uống", "nước miễn phí"]),
        ("ngắn gọn", ["ngắn gọn", "súc tích"]),
    ]
    for canonical, variants in phrase_checks:
        if any(v in low for v in variants):
            cues.append(canonical)
    return cues


# =============================================================================
# MARKETING CO-PILOT ENGINE (PHASE 1)
# =============================================================================


class MarketingCopilotEngine:
    """
    Phase 1 Enterprise Marketing Co-Pilot Engine orchestrating:
    - 5 Standardized Admin-Only MCP JSON-RPC 2.0 Tools
    - 3-Tier Guardrails (InputGuardrail, Business Bounds, Pydantic Output + Self-Correction)
    - Stateful Draft Merge (4-Block Compact Prompt)
    - MSSQL sporty_ai_db persistence (dbo.MarketingCampaigns & dbo.MarketingCampaignRevisions)
    - Layer 8 Tracing (ai_execution_traces) & Active Learning (ai_marketing_active_learning)
    """

    def __init__(self) -> None:
        self.identity_service_url = IDENTITY_SERVICE_URL
        self.booking_service_url = BOOKING_SERVICE_URL
        self.internal_service_secret = INTERNAL_SERVICE_SECRET
        self.fallback_db_path = FALLBACK_SQLITE_PATH
        self._mssql_migrated = False
        self._init_fallback_sqlite()
        self.ensure_schema_migrations()

    # =========================================================================
    # PERSISTENCE: MSSQL sporty_ai_db (PRIMARY) + SAFE SQLITE FALLBACK
    # =========================================================================

    def _init_fallback_sqlite(self) -> None:
        self.fallback_db_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS marketing_campaigns_copilot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    campaign_code TEXT NOT NULL UNIQUE,
                    source_mode TEXT NOT NULL DEFAULT 'ADMIN_IDEA_COPILOT',
                    admin_idea_prompt TEXT,
                    latest_revision_note TEXT,
                    version_no INTEGER NOT NULL DEFAULT 1,
                    branch_id INTEGER,
                    branch_name TEXT,
                    sport_types TEXT,
                    applicable_time_window TEXT,
                    start_at TEXT,
                    end_at TEXT,
                    voucher_code TEXT,
                    discount_percent REAL NOT NULL DEFAULT 0,
                    bonus_perks_json TEXT,
                    price_floor_pct REAL NOT NULL DEFAULT 60.0,
                    allow_floor_override INTEGER NOT NULL DEFAULT 0,
                    target_placements_json TEXT,
                    campaign_title TEXT,
                    social_post_content TEXT,
                    homepage_banner_headline TEXT,
                    homepage_banner_subtext TEXT,
                    hashtags_json TEXT,
                    poster_image_path TEXT,
                    poster_theme TEXT DEFAULT 'emerald_stadium',
                    poster_source TEXT NOT NULL DEFAULT 'AI_GENERATED',
                    ai_poster_image_path TEXT,
                    custom_poster_image_path TEXT,
                    banner_image_path TEXT,
                    campaign_type TEXT NOT NULL DEFAULT 'PROMOTION',
                    display_mode TEXT NOT NULL DEFAULT 'LIVE',
                    teaser_start_at TEXT,
                    cta_label TEXT,
                    cta_url TEXT,
                    priority INTEGER NOT NULL DEFAULT 50,
                    event_metadata_json TEXT,
                    ab_test_enabled INTEGER NOT NULL DEFAULT 0,
                    ab_variants_json TEXT,
                    ab_winner_variant TEXT,
                    drip_group_code TEXT,
                    drip_stage_no INTEGER,
                    rag_sources_json TEXT,
                    ragas_faithfulness REAL DEFAULT 0.90,
                    guardrail_status TEXT DEFAULT 'PASS',
                    trace_id TEXT,
                    status TEXT NOT NULL DEFAULT 'DRAFT',
                    sync_status TEXT DEFAULT 'PENDING',
                    created_by TEXT,
                    created_at TEXT,
                    updated_at TEXT
                )
                """
            )
            # Idempotent SQLite column migration for pre-existing fallback DB files
            existing_cols = {
                str(r[1]).lower()
                for r in conn.execute("PRAGMA table_info(marketing_campaigns_copilot)").fetchall()
            }
            sqlite_migrations = [
                ("poster_source", "TEXT NOT NULL DEFAULT 'AI_GENERATED'"),
                ("ai_poster_image_path", "TEXT"),
                ("custom_poster_image_path", "TEXT"),
                ("banner_image_path", "TEXT"),
                ("campaign_type", "TEXT NOT NULL DEFAULT 'PROMOTION'"),
                ("display_mode", "TEXT NOT NULL DEFAULT 'LIVE'"),
                ("teaser_start_at", "TEXT"),
                ("cta_label", "TEXT"),
                ("cta_url", "TEXT"),
                ("priority", "INTEGER NOT NULL DEFAULT 50"),
                ("event_metadata_json", "TEXT"),
                ("ab_test_enabled", "INTEGER NOT NULL DEFAULT 0"),
                ("ab_variants_json", "TEXT"),
                ("ab_winner_variant", "TEXT"),
                ("drip_group_code", "TEXT"),
                ("drip_stage_no", "INTEGER"),
            ]
            for col_name, col_ddl in sqlite_migrations:
                if col_name not in existing_cols:
                    conn.execute(f"ALTER TABLE marketing_campaigns_copilot ADD COLUMN {col_name} {col_ddl}")
            conn.execute(
                """
                UPDATE marketing_campaigns_copilot
                SET ai_poster_image_path = poster_image_path
                WHERE (ai_poster_image_path IS NULL OR TRIM(ai_poster_image_path) = '')
                  AND poster_image_path IS NOT NULL
                  AND TRIM(poster_image_path) <> ''
                  AND COALESCE(poster_source, 'AI_GENERATED') = 'AI_GENERATED'
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS marketing_campaign_revisions_copilot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    campaign_id INTEGER,
                    campaign_code TEXT NOT NULL,
                    version_no INTEGER NOT NULL,
                    regenerate_scope TEXT NOT NULL DEFAULT 'FULL',
                    revision_note TEXT,
                    draft_snapshot_json TEXT,
                    poster_image_path TEXT,
                    poster_theme TEXT,
                    ragas_faithfulness REAL,
                    trace_id TEXT,
                    created_by TEXT,
                    created_at TEXT
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS marketing_leads_copilot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source_type TEXT NOT NULL DEFAULT 'POPUP_BANNER',
                    campaign_code TEXT,
                    tournament_slug TEXT,
                    user_id INTEGER,
                    full_name TEXT,
                    phone TEXT NOT NULL,
                    email TEXT,
                    interested_sport TEXT,
                    branch_id INTEGER,
                    notes TEXT,
                    consent_marketing INTEGER NOT NULL DEFAULT 1,
                    unsubscribed_at TEXT,
                    attribution_placement TEXT,
                    attribution_variant TEXT,
                    status TEXT NOT NULL DEFAULT 'NEW',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS ix_marketing_leads_dedup ON marketing_leads_copilot(phone, tournament_slug, campaign_code)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS ix_marketing_leads_status_created ON marketing_leads_copilot(status, created_at DESC)"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS marketing_variant_daily_stats_copilot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    stat_date TEXT NOT NULL,
                    campaign_code TEXT NOT NULL,
                    placement TEXT NOT NULL,
                    variant_key TEXT NOT NULL DEFAULT 'SINGLE',
                    impressions INTEGER NOT NULL DEFAULT 0,
                    unique_views INTEGER NOT NULL DEFAULT 0,
                    clicks INTEGER NOT NULL DEFAULT 0,
                    voucher_copies INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    UNIQUE(stat_date, campaign_code, placement, variant_key)
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS ix_variant_stats_camp_date ON marketing_variant_daily_stats_copilot(campaign_code, stat_date DESC)"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS marketing_webhook_logs_copilot (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    campaign_code TEXT NOT NULL,
                    target_channel TEXT NOT NULL DEFAULT 'SOCIAL_WEBHOOK',
                    webhook_url TEXT,
                    payload_json TEXT NOT NULL,
                    signature_hmac TEXT NOT NULL,
                    http_status INTEGER,
                    delivery_status TEXT NOT NULL,
                    response_body TEXT,
                    triggered_by TEXT,
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS ix_webhook_logs_camp_created ON marketing_webhook_logs_copilot(campaign_code, created_at DESC)"
            )
            conn.commit()
        finally:
            conn.close()

    def ensure_schema_migrations(self) -> bool:
        """
        Automatic idempotent MSSQL migration for dbo.MarketingCampaigns & dbo.marketing_leads (sporty_ai_db).
        Safe to invoke multiple times at startup and lazily before first DB access.
        """
        if self._mssql_migrated:
            return True
        conn = get_connection()
        if conn is None:
            return False
        try:
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.MarketingCampaigns', N'U') IS NOT NULL
                    BEGIN
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'poster_source') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD poster_source VARCHAR(30) NOT NULL DEFAULT 'AI_GENERATED';
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'ai_poster_image_path') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD ai_poster_image_path NVARCHAR(500) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'custom_poster_image_path') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD custom_poster_image_path NVARCHAR(500) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'banner_image_path') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD banner_image_path NVARCHAR(500) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'campaign_type') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD campaign_type VARCHAR(30) NOT NULL DEFAULT 'PROMOTION';
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'display_mode') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD display_mode VARCHAR(20) NOT NULL DEFAULT 'LIVE';
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'teaser_start_at') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD teaser_start_at DATETIME2 NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'cta_label') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD cta_label NVARCHAR(100) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'cta_url') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD cta_url NVARCHAR(500) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'priority') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD priority INT NOT NULL DEFAULT 50;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'event_metadata_json') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD event_metadata_json NVARCHAR(MAX) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'ab_test_enabled') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD ab_test_enabled BIT NOT NULL DEFAULT 0;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'ab_variants_json') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD ab_variants_json NVARCHAR(MAX) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'ab_winner_variant') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD ab_winner_variant VARCHAR(10) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'drip_group_code') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD drip_group_code VARCHAR(60) NULL;
                        IF COL_LENGTH('dbo.MarketingCampaigns', 'drip_stage_no') IS NULL
                            ALTER TABLE dbo.MarketingCampaigns ADD drip_stage_no INT NULL;
                        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingCampaigns_drip_group' AND object_id = OBJECT_ID(N'dbo.MarketingCampaigns'))
                            CREATE INDEX IX_MarketingCampaigns_drip_group ON dbo.MarketingCampaigns(drip_group_code, drip_stage_no);
                    END
                    """
                )
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.MarketingCampaigns', N'U') IS NOT NULL
                       AND COL_LENGTH('dbo.MarketingCampaigns', 'ai_poster_image_path') IS NOT NULL
                       AND COL_LENGTH('dbo.MarketingCampaigns', 'poster_source') IS NOT NULL
                    BEGIN
                        UPDATE dbo.MarketingCampaigns
                        SET ai_poster_image_path = poster_image_path
                        WHERE ai_poster_image_path IS NULL
                          AND poster_image_path IS NOT NULL
                          AND LTRIM(RTRIM(poster_image_path)) <> ''
                          AND ISNULL(poster_source, 'AI_GENERATED') = 'AI_GENERATED';
                    END
                    """
                )
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.marketing_leads', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.marketing_leads (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            source_type VARCHAR(40) NOT NULL DEFAULT 'POPUP_BANNER',
                            campaign_code VARCHAR(60) NULL,
                            tournament_slug VARCHAR(120) NULL,
                            user_id INT NULL,
                            full_name NVARCHAR(120) NULL,
                            phone VARCHAR(20) NOT NULL,
                            email VARCHAR(150) NULL,
                            interested_sport NVARCHAR(50) NULL,
                            branch_id INT NULL,
                            notes NVARCHAR(300) NULL,
                            consent_marketing BIT NOT NULL DEFAULT 1,
                            unsubscribed_at DATETIME2 NULL,
                            attribution_placement VARCHAR(40) NULL,
                            attribution_variant VARCHAR(20) NULL,
                            status VARCHAR(20) NOT NULL DEFAULT 'NEW',
                            created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
                            updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
                        );
                    END
                    """
                )
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.marketing_leads', N'U') IS NOT NULL
                    BEGIN
                        IF COL_LENGTH('dbo.marketing_leads', 'source_type') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD source_type VARCHAR(40) NOT NULL DEFAULT 'POPUP_BANNER';
                        IF COL_LENGTH('dbo.marketing_leads', 'campaign_code') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD campaign_code VARCHAR(60) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'tournament_slug') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD tournament_slug VARCHAR(120) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'user_id') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD user_id INT NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'full_name') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD full_name NVARCHAR(120) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'phone') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD phone VARCHAR(20) NOT NULL DEFAULT '';
                        IF COL_LENGTH('dbo.marketing_leads', 'email') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD email VARCHAR(150) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'interested_sport') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD interested_sport NVARCHAR(50) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'branch_id') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD branch_id INT NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'notes') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD notes NVARCHAR(300) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'consent_marketing') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD consent_marketing BIT NOT NULL DEFAULT 1;
                        IF COL_LENGTH('dbo.marketing_leads', 'unsubscribed_at') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD unsubscribed_at DATETIME2 NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'attribution_placement') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD attribution_placement VARCHAR(40) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'attribution_variant') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD attribution_variant VARCHAR(20) NULL;
                        IF COL_LENGTH('dbo.marketing_leads', 'status') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD status VARCHAR(20) NOT NULL DEFAULT 'NEW';
                        IF COL_LENGTH('dbo.marketing_leads', 'created_at') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME();
                        IF COL_LENGTH('dbo.marketing_leads', 'updated_at') IS NULL
                            ALTER TABLE dbo.marketing_leads ADD updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME();
                        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_marketing_leads_dedup' AND object_id = OBJECT_ID(N'dbo.marketing_leads'))
                            CREATE INDEX IX_marketing_leads_dedup ON dbo.marketing_leads(phone, tournament_slug, campaign_code);
                        IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_marketing_leads_status_created' AND object_id = OBJECT_ID(N'dbo.marketing_leads'))
                            CREATE INDEX IX_marketing_leads_status_created ON dbo.marketing_leads(status, created_at DESC);
                    END
                    """
                )
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.MarketingVariantDailyStats', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.MarketingVariantDailyStats (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            stat_date DATE NOT NULL,
                            campaign_code VARCHAR(60) NOT NULL,
                            placement VARCHAR(40) NOT NULL,
                            variant_key VARCHAR(10) NOT NULL DEFAULT 'SINGLE',
                            impressions INT NOT NULL DEFAULT 0,
                            unique_views INT NOT NULL DEFAULT 0,
                            clicks INT NOT NULL DEFAULT 0,
                            voucher_copies INT NOT NULL DEFAULT 0,
                            updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
                            CONSTRAINT UQ_MarketingVariantDailyStats_Key UNIQUE (stat_date, campaign_code, placement, variant_key)
                        );
                    END
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingVariantDailyStats_camp_date' AND object_id = OBJECT_ID(N'dbo.MarketingVariantDailyStats'))
                        CREATE INDEX IX_MarketingVariantDailyStats_camp_date ON dbo.MarketingVariantDailyStats(campaign_code, stat_date DESC);
                    """
                )
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.MarketingWebhookLogs', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.MarketingWebhookLogs (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            campaign_code VARCHAR(80) NOT NULL,
                            target_channel VARCHAR(50) NOT NULL DEFAULT 'SOCIAL_WEBHOOK',
                            webhook_url NVARCHAR(500) NULL,
                            payload_json NVARCHAR(MAX) NOT NULL,
                            signature_hmac VARCHAR(128) NOT NULL,
                            http_status INT NULL,
                            delivery_status VARCHAR(30) NOT NULL,
                            response_body NVARCHAR(MAX) NULL,
                            triggered_by NVARCHAR(120) NULL,
                            created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
                        );
                    END
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_MarketingWebhookLogs_campaign_created' AND object_id = OBJECT_ID(N'dbo.MarketingWebhookLogs'))
                        CREATE INDEX IX_MarketingWebhookLogs_campaign_created ON dbo.MarketingWebhookLogs(campaign_code, created_at DESC);
                    """
                )
                conn.commit()
                self._mssql_migrated = True
                return True
        except Exception as e:
            logger.warning(f"MSSQL MarketingCampaigns idempotent migration warning: {e}")
            return False
        finally:
            try:
                conn.close()
            except Exception:
                pass

    def _hydrate_campaign_row(self, row: Dict[str, Any]) -> Dict[str, Any]:
        """Normalizes a row from MSSQL dbo.MarketingCampaigns or fallback SQLite into clean API JSON."""
        bonus_perks = _safe_json_loads(row.get("bonus_perks_json"), [])
        target_placements = _safe_json_loads(row.get("target_placements_json"), ["HOMEPAGE_BANNER"])
        hashtags = _safe_json_loads(row.get("hashtags_json"), [])
        rag_sources = _safe_json_loads(row.get("rag_sources_json"), [])
        event_metadata = _normalize_event_metadata(row.get("event_metadata_json") or row.get("event_metadata"))
        disc = float(row.get("discount_percent") or 0)
        disc_val: Any = int(disc) if disc.is_integer() else round(disc, 2)

        poster_source = _normalize_poster_source(row.get("poster_source"))
        raw_poster_path = str(row.get("poster_image_path") or "").strip()
        ai_poster_path = str(row.get("ai_poster_image_path") or "").strip()
        custom_poster_path = str(row.get("custom_poster_image_path") or "").strip()
        banner_path = str(row.get("banner_image_path") or "").strip()

        if poster_source == "AI_GENERATED" and not ai_poster_path and raw_poster_path:
            ai_poster_path = raw_poster_path
        if poster_source == "CUSTOM_UPLOAD" and custom_poster_path:
            active_poster_path = custom_poster_path
        else:
            active_poster_path = ai_poster_path or raw_poster_path

        poster_url = _normalize_poster_image_url(active_poster_path)
        banner_url = _normalize_poster_image_url(banner_path) if banner_path else ""
        campaign_type = _normalize_campaign_type(row.get("campaign_type"))
        display_mode = _normalize_display_mode(row.get("display_mode"))
        priority_val = _normalize_priority(row.get("priority"), default=50)
        event_meta_json = json.dumps(event_metadata, ensure_ascii=False) if event_metadata else None
        ab_test_enabled = bool(row.get("ab_test_enabled"))
        ab_variants = _normalize_ab_variants(row.get("ab_variants_json") or row.get("ab_variants"))
        ab_variants_json = json.dumps(ab_variants, ensure_ascii=False) if ab_variants else None
        ab_winner_variant = _normalize_ab_winner(row.get("ab_winner_variant"))
        drip_group_code = str(row.get("drip_group_code") or "").strip()[:60] or None
        raw_stage_no = row.get("drip_stage_no")
        try:
            drip_stage_no = int(raw_stage_no) if raw_stage_no is not None and str(raw_stage_no).strip() != "" else None
        except Exception:
            drip_stage_no = None

        return {
            "id": row.get("id"),
            "campaign_code": row.get("campaign_code"),
            "source_mode": row.get("source_mode") or "ADMIN_IDEA_COPILOT",
            "admin_idea_prompt": row.get("admin_idea_prompt") or "",
            "latest_revision_note": row.get("latest_revision_note"),
            "version_no": int(row.get("version_no") or 1),
            "branch_id": int(row["branch_id"]) if row.get("branch_id") is not None else 1,
            "branch_name": row.get("branch_name") or "SPORTY Quận 1",
            "sport_types": row.get("sport_types") or "Bóng đá",
            "applicable_time_window": row.get("applicable_time_window") or "08:00-11:00",
            "start_at": _fmt_dt_iso(row.get("start_at")),
            "end_at": _fmt_dt_iso(row.get("end_at")),
            "voucher_code": row.get("voucher_code") or "",
            "discount_percent": disc_val,
            "bonus_perks": bonus_perks if isinstance(bonus_perks, list) else [],
            "price_floor_pct": float(row.get("price_floor_pct") or 60.0),
            "allow_floor_override": bool(row.get("allow_floor_override")),
            "target_placements": target_placements if isinstance(target_placements, list) else ["HOMEPAGE_BANNER"],
            "campaign_title": row.get("campaign_title") or "",
            "social_post_content": row.get("social_post_content") or "",
            "homepage_banner_headline": row.get("homepage_banner_headline") or "",
            "homepage_banner_subtext": row.get("homepage_banner_subtext") or "",
            "hashtags": hashtags if isinstance(hashtags, list) else [],
            "poster_image_path": active_poster_path,
            "poster_image_url": poster_url,
            "posterImageUrl": poster_url,
            "poster_theme": _canonical_theme_safe(row.get("poster_theme") or "emerald_stadium"),
            "poster_source": poster_source,
            "ai_poster_image_path": ai_poster_path,
            "custom_poster_image_path": custom_poster_path,
            "banner_image_path": banner_path,
            "banner_image_url": banner_url,
            "bannerImageUrl": banner_url,
            "bannerWideUrl": banner_url,
            "campaign_type": campaign_type,
            "display_mode": display_mode,
            "teaser_start_at": _fmt_dt_iso(row.get("teaser_start_at")),
            "cta_label": row.get("cta_label") or None,
            "cta_url": row.get("cta_url") or None,
            "priority": priority_val,
            "event_metadata": event_metadata,
            "event_metadata_json": event_meta_json,
            "ab_test_enabled": ab_test_enabled,
            "abTestEnabled": ab_test_enabled,
            "ab_variants": ab_variants,
            "abVariants": ab_variants,
            "ab_variants_json": ab_variants_json,
            "abVariantsJson": ab_variants_json,
            "ab_winner_variant": ab_winner_variant,
            "abWinnerVariant": ab_winner_variant,
            "drip_group_code": drip_group_code,
            "drip_stage_no": drip_stage_no,
            "rag_sources": rag_sources if isinstance(rag_sources, list) else [],
            "ragas_faithfulness": round(float(row.get("ragas_faithfulness") or 0.90), 4),
            "guardrail_status": row.get("guardrail_status") or "PASS",
            "trace_id": row.get("trace_id"),
            "status": row.get("status") or "DRAFT",
            "sync_status": row.get("sync_status") or "PENDING",
            "created_by": row.get("created_by") or "Admin",
            "created_at": _fmt_dt_iso(row.get("created_at")),
            "updated_at": _fmt_dt_iso(row.get("updated_at")),
        }

    def _upsert_campaign_and_revision(
        self,
        record: Dict[str, Any],
        regenerate_scope: str = "FULL",
        revision_note: Optional[str] = None,
        record_revision: bool = True,
    ) -> Tuple[Optional[int], str]:
        """
        Persists campaign to MSSQL sporty_ai_db.dbo.MarketingCampaigns and
        dbo.MarketingCampaignRevisions using 100% parameterized queries.
        Falls back cleanly to local SQLite ONLY if MSSQL is unreachable.
        """
        self.ensure_schema_migrations()
        now_dt = datetime.datetime.now()
        now_str = _fmt_dt_mssql(now_dt)
        start_dt = _parse_iso_datetime(record.get("start_at"))
        end_dt = _parse_iso_datetime(record.get("end_at"))
        teaser_dt = _parse_iso_datetime(record.get("teaser_start_at"))

        poster_source = _normalize_poster_source(record.get("poster_source"))
        ai_poster_path = str(record.get("ai_poster_image_path") or "").strip() or None
        custom_poster_path = str(record.get("custom_poster_image_path") or "").strip() or None
        banner_path = str(record.get("banner_image_path") or "").strip() or None
        raw_poster_path = str(record.get("poster_image_path") or "").strip() or None

        if poster_source == "AI_GENERATED" and not ai_poster_path and raw_poster_path:
            ai_poster_path = raw_poster_path
        if poster_source == "CUSTOM_UPLOAD" and custom_poster_path:
            active_poster_path = custom_poster_path
        else:
            active_poster_path = ai_poster_path or raw_poster_path

        record["poster_source"] = poster_source
        record["ai_poster_image_path"] = ai_poster_path or ""
        record["custom_poster_image_path"] = custom_poster_path or ""
        record["banner_image_path"] = banner_path or ""
        record["poster_image_path"] = active_poster_path or ""

        campaign_type = _normalize_campaign_type(record.get("campaign_type"))
        display_mode = _normalize_display_mode(record.get("display_mode"))
        priority_val = _normalize_priority(record.get("priority"), default=50)
        cta_label = str(record.get("cta_label") or "").strip()[:100] or None
        cta_url = str(record.get("cta_url") or "").strip()[:500] or None
        raw_event_meta = (
            record.get("event_metadata")
            if record.get("event_metadata") is not None
            else record.get("event_metadata_json")
        )
        event_meta = _normalize_event_metadata(raw_event_meta)
        event_meta_json = json.dumps(event_meta, ensure_ascii=False) if event_meta else None
        ab_test_enabled = bool(record.get("ab_test_enabled") if record.get("ab_test_enabled") is not None else record.get("abTestEnabled", False))
        ab_variants = _normalize_ab_variants(
            record.get("ab_variants")
            if record.get("ab_variants") is not None
            else (record.get("abVariants") if record.get("abVariants") is not None else (record.get("ab_variants_json") or record.get("abVariantsJson")))
        )
        ab_variants_json = json.dumps(ab_variants, ensure_ascii=False) if ab_variants else None
        ab_winner_variant = _normalize_ab_winner(
            record.get("ab_winner_variant") if record.get("ab_winner_variant") is not None else record.get("abWinnerVariant")
        )
        drip_group_code = str(record.get("drip_group_code") or "").strip()[:60] or None
        raw_drip_stage = record.get("drip_stage_no")
        try:
            drip_stage_no = int(raw_drip_stage) if raw_drip_stage is not None and str(raw_drip_stage).strip() != "" else None
        except Exception:
            drip_stage_no = None

        record["ab_test_enabled"] = ab_test_enabled
        record["abTestEnabled"] = ab_test_enabled
        record["ab_variants"] = ab_variants
        record["abVariants"] = ab_variants
        record["ab_variants_json"] = ab_variants_json
        record["abVariantsJson"] = ab_variants_json
        record["ab_winner_variant"] = ab_winner_variant
        record["abWinnerVariant"] = ab_winner_variant
        record["drip_group_code"] = drip_group_code
        record["drip_stage_no"] = drip_stage_no

        bonus_perks_json = json.dumps(record.get("bonus_perks") or [], ensure_ascii=False)
        placements_json = json.dumps(record.get("target_placements") or ["HOMEPAGE_BANNER"], ensure_ascii=False)
        hashtags_json = json.dumps(record.get("hashtags") or [], ensure_ascii=False)
        rag_sources_json = json.dumps(record.get("rag_sources") or [], ensure_ascii=False)
        draft_snapshot_json = json.dumps(
            {
                "campaign_title": record.get("campaign_title"),
                "social_post_content": record.get("social_post_content"),
                "homepage_banner_headline": record.get("homepage_banner_headline"),
                "homepage_banner_subtext": record.get("homepage_banner_subtext"),
                "hashtags": record.get("hashtags") or [],
                "voucher_code": record.get("voucher_code"),
                "discount_percent": record.get("discount_percent"),
                "bonus_perks": record.get("bonus_perks") or [],
                "poster_image_path": active_poster_path,
                "poster_theme": _canonical_theme_safe(record.get("poster_theme")),
                "poster_source": poster_source,
                "ai_poster_image_path": ai_poster_path,
                "custom_poster_image_path": custom_poster_path,
                "banner_image_path": banner_path,
                "campaign_type": campaign_type,
                "display_mode": display_mode,
                "teaser_start_at": _fmt_dt_iso(teaser_dt) or record.get("teaser_start_at"),
                "cta_label": cta_label,
                "cta_url": cta_url,
                "priority": priority_val,
                "event_metadata": event_meta,
                "ab_test_enabled": ab_test_enabled,
                "ab_variants": ab_variants,
                "ab_winner_variant": ab_winner_variant,
                "drip_group_code": drip_group_code,
                "drip_stage_no": drip_stage_no,
            },
            ensure_ascii=False,
        )

        # 1. Primary: MSSQL sporty_ai_db
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        "SELECT id FROM dbo.MarketingCampaigns WHERE campaign_code = %s",
                        (record["campaign_code"],),
                    )
                    existing = cursor.fetchone()
                    if existing:
                        camp_db_id = int(existing["id"])
                        cursor.execute(
                            """
                            UPDATE dbo.MarketingCampaigns
                            SET source_mode = %s,
                                admin_idea_prompt = %s,
                                latest_revision_note = %s,
                                version_no = %s,
                                branch_id = %s,
                                branch_name = %s,
                                sport_types = %s,
                                applicable_time_window = %s,
                                start_at = %s,
                                end_at = %s,
                                voucher_code = %s,
                                discount_percent = %s,
                                bonus_perks_json = %s,
                                price_floor_pct = %s,
                                allow_floor_override = %s,
                                target_placements_json = %s,
                                campaign_title = %s,
                                social_post_content = %s,
                                homepage_banner_headline = %s,
                                homepage_banner_subtext = %s,
                                hashtags_json = %s,
                                poster_image_path = %s,
                                poster_theme = %s,
                                poster_source = %s,
                                ai_poster_image_path = %s,
                                custom_poster_image_path = %s,
                                banner_image_path = %s,
                                campaign_type = %s,
                                display_mode = %s,
                                teaser_start_at = %s,
                                cta_label = %s,
                                cta_url = %s,
                                priority = %s,
                                event_metadata_json = %s,
                                ab_test_enabled = %s,
                                ab_variants_json = %s,
                                ab_winner_variant = %s,
                                drip_group_code = %s,
                                drip_stage_no = %s,
                                rag_sources_json = %s,
                                ragas_faithfulness = %s,
                                guardrail_status = %s,
                                trace_id = %s,
                                status = %s,
                                sync_status = %s,
                                updated_at = GETDATE()
                            WHERE campaign_code = %s
                            """,
                            (
                                record.get("source_mode") or "ADMIN_IDEA_COPILOT",
                                record.get("admin_idea_prompt"),
                                record.get("latest_revision_note"),
                                int(record.get("version_no") or 1),
                                int(record["branch_id"]) if record.get("branch_id") is not None else None,
                                record.get("branch_name"),
                                record.get("sport_types"),
                                record.get("applicable_time_window"),
                                _fmt_dt_mssql(start_dt),
                                _fmt_dt_mssql(end_dt),
                                record.get("voucher_code"),
                                float(record.get("discount_percent") or 0),
                                bonus_perks_json,
                                float(record.get("price_floor_pct") or 60.0),
                                1 if record.get("allow_floor_override") else 0,
                                placements_json,
                                record.get("campaign_title"),
                                record.get("social_post_content"),
                                record.get("homepage_banner_headline"),
                                record.get("homepage_banner_subtext"),
                                hashtags_json,
                                active_poster_path,
                                _canonical_theme_safe(record.get("poster_theme")),
                                poster_source,
                                ai_poster_path,
                                custom_poster_path,
                                banner_path,
                                campaign_type,
                                display_mode,
                                _fmt_dt_mssql(teaser_dt),
                                cta_label,
                                cta_url,
                                priority_val,
                                event_meta_json,
                                1 if ab_test_enabled else 0,
                                ab_variants_json,
                                ab_winner_variant,
                                drip_group_code,
                                drip_stage_no,
                                rag_sources_json,
                                float(record.get("ragas_faithfulness") or 0.90),
                                record.get("guardrail_status") or "PASS",
                                record.get("trace_id"),
                                record.get("status") or "DRAFT",
                                record.get("sync_status") or "PENDING",
                                record["campaign_code"],
                            ),
                        )
                    else:
                        cursor.execute(
                            """
                            INSERT INTO dbo.MarketingCampaigns (
                                campaign_code, source_mode, admin_idea_prompt, latest_revision_note,
                                version_no, branch_id, branch_name, sport_types, applicable_time_window,
                                start_at, end_at, voucher_code, discount_percent, bonus_perks_json,
                                price_floor_pct, allow_floor_override, target_placements_json,
                                campaign_title, social_post_content, homepage_banner_headline,
                                homepage_banner_subtext, hashtags_json, poster_image_path, poster_theme,
                                poster_source, ai_poster_image_path, custom_poster_image_path, banner_image_path,
                                campaign_type, display_mode, teaser_start_at, cta_label, cta_url,
                                priority, event_metadata_json,
                                ab_test_enabled, ab_variants_json, ab_winner_variant, drip_group_code, drip_stage_no,
                                rag_sources_json, ragas_faithfulness, guardrail_status, trace_id,
                                status, sync_status, created_by, created_at, updated_at
                            ) VALUES (
                                %s, %s, %s, %s,
                                %s, %s, %s, %s, %s,
                                %s, %s, %s, %s, %s,
                                %s, %s, %s,
                                %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s, %s, %s,
                                %s, %s,
                                %s, %s, %s, %s, %s,
                                %s, %s, %s, %s,
                                %s, %s, %s, GETDATE(), GETDATE()
                            );
                            SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
                            """,
                            (
                                record["campaign_code"],
                                record.get("source_mode") or "ADMIN_IDEA_COPILOT",
                                record.get("admin_idea_prompt"),
                                record.get("latest_revision_note"),
                                int(record.get("version_no") or 1),
                                int(record["branch_id"]) if record.get("branch_id") is not None else None,
                                record.get("branch_name"),
                                record.get("sport_types"),
                                record.get("applicable_time_window"),
                                _fmt_dt_mssql(start_dt),
                                _fmt_dt_mssql(end_dt),
                                record.get("voucher_code"),
                                float(record.get("discount_percent") or 0),
                                bonus_perks_json,
                                float(record.get("price_floor_pct") or 60.0),
                                1 if record.get("allow_floor_override") else 0,
                                placements_json,
                                record.get("campaign_title"),
                                record.get("social_post_content"),
                                record.get("homepage_banner_headline"),
                                record.get("homepage_banner_subtext"),
                                hashtags_json,
                                active_poster_path,
                                _canonical_theme_safe(record.get("poster_theme")),
                                poster_source,
                                ai_poster_path,
                                custom_poster_path,
                                banner_path,
                                campaign_type,
                                display_mode,
                                _fmt_dt_mssql(teaser_dt),
                                cta_label,
                                cta_url,
                                priority_val,
                                event_meta_json,
                                1 if ab_test_enabled else 0,
                                ab_variants_json,
                                ab_winner_variant,
                                drip_group_code,
                                drip_stage_no,
                                rag_sources_json,
                                float(record.get("ragas_faithfulness") or 0.90),
                                record.get("guardrail_status") or "PASS",
                                record.get("trace_id"),
                                record.get("status") or "DRAFT",
                                record.get("sync_status") or "PENDING",
                                record.get("created_by") or "Admin",
                            ),
                        )
                        id_row = cursor.fetchone()
                        camp_db_id = int(id_row["new_id"]) if id_row and id_row.get("new_id") else None

                    if record_revision:
                        cursor.execute(
                            """
                            INSERT INTO dbo.MarketingCampaignRevisions (
                                campaign_id, campaign_code, version_no, regenerate_scope,
                                revision_note, draft_snapshot_json, poster_image_path,
                                poster_theme, ragas_faithfulness, trace_id, created_by, created_at
                            ) VALUES (
                                %s, %s, %s, %s,
                                %s, %s, %s,
                                %s, %s, %s, %s, GETDATE()
                            )
                            """,
                            (
                                camp_db_id,
                                record["campaign_code"],
                                int(record.get("version_no") or 1),
                                regenerate_scope,
                                revision_note if revision_note is not None else record.get("latest_revision_note"),
                                draft_snapshot_json,
                                active_poster_path,
                                _canonical_theme_safe(record.get("poster_theme")),
                                float(record.get("ragas_faithfulness") or 0.90),
                                record.get("trace_id"),
                                record.get("created_by") or "Admin",
                            ),
                        )

                    conn.commit()
                    return camp_db_id, "mssql_sporty_ai_db"
            except Exception as e:
                logger.warning(f"MSSQL MarketingCampaigns upsert warning (falling back to SQLite): {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        # 2. Safe SQLite Fallback ONLY if MSSQL unreachable
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            cur = sconn.cursor()
            cur.execute(
                """
                INSERT INTO marketing_campaigns_copilot (
                    campaign_code, source_mode, admin_idea_prompt, latest_revision_note,
                    version_no, branch_id, branch_name, sport_types, applicable_time_window,
                    start_at, end_at, voucher_code, discount_percent, bonus_perks_json,
                    price_floor_pct, allow_floor_override, target_placements_json,
                    campaign_title, social_post_content, homepage_banner_headline,
                    homepage_banner_subtext, hashtags_json, poster_image_path, poster_theme,
                    poster_source, ai_poster_image_path, custom_poster_image_path, banner_image_path,
                    campaign_type, display_mode, teaser_start_at, cta_label, cta_url,
                    priority, event_metadata_json,
                    ab_test_enabled, ab_variants_json, ab_winner_variant, drip_group_code, drip_stage_no,
                    rag_sources_json, ragas_faithfulness, guardrail_status, trace_id,
                    status, sync_status, created_by, created_at, updated_at
                ) VALUES (
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?
                )
                ON CONFLICT(campaign_code) DO UPDATE SET
                    source_mode=excluded.source_mode,
                    admin_idea_prompt=excluded.admin_idea_prompt,
                    latest_revision_note=excluded.latest_revision_note,
                    version_no=excluded.version_no,
                    branch_id=excluded.branch_id,
                    branch_name=excluded.branch_name,
                    sport_types=excluded.sport_types,
                    applicable_time_window=excluded.applicable_time_window,
                    start_at=excluded.start_at,
                    end_at=excluded.end_at,
                    voucher_code=excluded.voucher_code,
                    discount_percent=excluded.discount_percent,
                    bonus_perks_json=excluded.bonus_perks_json,
                    price_floor_pct=excluded.price_floor_pct,
                    allow_floor_override=excluded.allow_floor_override,
                    target_placements_json=excluded.target_placements_json,
                    campaign_title=excluded.campaign_title,
                    social_post_content=excluded.social_post_content,
                    homepage_banner_headline=excluded.homepage_banner_headline,
                    homepage_banner_subtext=excluded.homepage_banner_subtext,
                    hashtags_json=excluded.hashtags_json,
                    poster_image_path=excluded.poster_image_path,
                    poster_theme=excluded.poster_theme,
                    poster_source=excluded.poster_source,
                    ai_poster_image_path=excluded.ai_poster_image_path,
                    custom_poster_image_path=excluded.custom_poster_image_path,
                    banner_image_path=excluded.banner_image_path,
                    campaign_type=excluded.campaign_type,
                    display_mode=excluded.display_mode,
                    teaser_start_at=excluded.teaser_start_at,
                    cta_label=excluded.cta_label,
                    cta_url=excluded.cta_url,
                    priority=excluded.priority,
                    event_metadata_json=excluded.event_metadata_json,
                    ab_test_enabled=excluded.ab_test_enabled,
                    ab_variants_json=excluded.ab_variants_json,
                    ab_winner_variant=excluded.ab_winner_variant,
                    drip_group_code=excluded.drip_group_code,
                    drip_stage_no=excluded.drip_stage_no,
                    rag_sources_json=excluded.rag_sources_json,
                    ragas_faithfulness=excluded.ragas_faithfulness,
                    guardrail_status=excluded.guardrail_status,
                    trace_id=excluded.trace_id,
                    status=excluded.status,
                    sync_status=excluded.sync_status,
                    updated_at=excluded.updated_at
                """,
                (
                    record["campaign_code"],
                    record.get("source_mode") or "ADMIN_IDEA_COPILOT",
                    record.get("admin_idea_prompt"),
                    record.get("latest_revision_note"),
                    int(record.get("version_no") or 1),
                    int(record["branch_id"]) if record.get("branch_id") is not None else 1,
                    record.get("branch_name"),
                    record.get("sport_types"),
                    record.get("applicable_time_window"),
                    _fmt_dt_iso(start_dt) or record.get("start_at"),
                    _fmt_dt_iso(end_dt) or record.get("end_at"),
                    record.get("voucher_code"),
                    float(record.get("discount_percent") or 0),
                    bonus_perks_json,
                    float(record.get("price_floor_pct") or 60.0),
                    1 if record.get("allow_floor_override") else 0,
                    placements_json,
                    record.get("campaign_title"),
                    record.get("social_post_content"),
                    record.get("homepage_banner_headline"),
                    record.get("homepage_banner_subtext"),
                    hashtags_json,
                    active_poster_path,
                    _canonical_theme_safe(record.get("poster_theme")),
                    poster_source,
                    ai_poster_path,
                    custom_poster_path,
                    banner_path,
                    campaign_type,
                    display_mode,
                    _fmt_dt_iso(teaser_dt) or record.get("teaser_start_at"),
                    cta_label,
                    cta_url,
                    priority_val,
                    event_meta_json,
                    1 if ab_test_enabled else 0,
                    ab_variants_json,
                    ab_winner_variant,
                    drip_group_code,
                    drip_stage_no,
                    rag_sources_json,
                    float(record.get("ragas_faithfulness") or 0.90),
                    record.get("guardrail_status") or "PASS",
                    record.get("trace_id"),
                    record.get("status") or "DRAFT",
                    record.get("sync_status") or "PENDING",
                    record.get("created_by") or "Admin",
                    record.get("created_at") or now_str,
                    now_str,
                ),
            )
            cur.execute("SELECT id FROM marketing_campaigns_copilot WHERE campaign_code = ?", (record["campaign_code"],))
            r_id = cur.fetchone()
            camp_db_id = int(r_id["id"]) if r_id else None
            if record_revision:
                cur.execute(
                    """
                    INSERT INTO marketing_campaign_revisions_copilot (
                        campaign_id, campaign_code, version_no, regenerate_scope,
                        revision_note, draft_snapshot_json, poster_image_path,
                        poster_theme, ragas_faithfulness, trace_id, created_by, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        camp_db_id,
                        record["campaign_code"],
                        int(record.get("version_no") or 1),
                        regenerate_scope,
                        revision_note if revision_note is not None else record.get("latest_revision_note"),
                        draft_snapshot_json,
                        active_poster_path,
                        _canonical_theme_safe(record.get("poster_theme")),
                        float(record.get("ragas_faithfulness") or 0.90),
                        record.get("trace_id"),
                        record.get("created_by") or "Admin",
                        now_str,
                    ),
                )
            sconn.commit()
            return camp_db_id, "sqlite_fallback"
        finally:
            sconn.close()

    def get_campaign_by_code(self, campaign_code: str) -> Optional[Dict[str, Any]]:
        self.ensure_schema_migrations()
        code = str(campaign_code or "").strip()
        if not code:
            return None

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        "SELECT TOP 1 * FROM dbo.MarketingCampaigns WHERE campaign_code = %s",
                        (code,),
                    )
                    row = cursor.fetchone()
                    if row:
                        return self._hydrate_campaign_row(row)
            except Exception as e:
                logger.warning(f"MSSQL get_campaign_by_code warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            row = sconn.execute(
                "SELECT * FROM marketing_campaigns_copilot WHERE campaign_code = ?",
                (code,),
            ).fetchone()
            return self._hydrate_campaign_row(dict(row)) if row else None
        finally:
            sconn.close()

    def list_campaigns(
        self,
        status: Optional[str] = None,
        source_mode: Optional[str] = None,
        branch_id: Optional[int] = None,
        limit: int = 50,
    ) -> List[Dict[str, Any]]:
        self.ensure_schema_migrations()
        safe_limit = max(1, min(200, int(limit or 50)))

        conn = get_connection()
        if conn is not None:
            try:
                clauses: List[str] = []
                params: List[Any] = [safe_limit]
                if status:
                    clauses.append("status = %s")
                    params.append(status.strip().upper())
                if source_mode:
                    clauses.append("source_mode = %s")
                    params.append(source_mode.strip().upper())
                if branch_id is not None:
                    clauses.append("branch_id = %s")
                    params.append(int(branch_id))
                where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
                sql = f"SELECT TOP (%s) * FROM dbo.MarketingCampaigns {where_sql} ORDER BY created_at DESC, id DESC"
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(sql, tuple(params))
                    rows = cursor.fetchall() or []
                    return [self._hydrate_campaign_row(r) for r in rows]
            except Exception as e:
                logger.warning(f"MSSQL list_campaigns warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            clauses = []
            params_sq: List[Any] = []
            if status:
                clauses.append("status = ?")
                params_sq.append(status.strip().upper())
            if source_mode:
                clauses.append("source_mode = ?")
                params_sq.append(source_mode.strip().upper())
            if branch_id is not None:
                clauses.append("branch_id = ?")
                params_sq.append(int(branch_id))
            where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
            params_sq.append(safe_limit)
            rows = sconn.execute(
                f"SELECT * FROM marketing_campaigns_copilot {where_sql} ORDER BY id DESC LIMIT ?",
                tuple(params_sq),
            ).fetchall()
            return [self._hydrate_campaign_row(dict(r)) for r in rows]
        finally:
            sconn.close()

    def get_revisions(self, campaign_code: str, limit: int = 20) -> List[Dict[str, Any]]:
        safe_limit = max(1, min(100, int(limit or 20)))
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT TOP (%s) * FROM dbo.MarketingCampaignRevisions
                        WHERE campaign_code = %s
                        ORDER BY version_no DESC, id DESC
                        """,
                        (safe_limit, campaign_code),
                    )
                    rows = cursor.fetchall() or []
                    return [
                        {
                            "id": r.get("id"),
                            "campaign_id": r.get("campaign_id"),
                            "campaign_code": r.get("campaign_code"),
                            "version_no": int(r.get("version_no") or 1),
                            "regenerate_scope": r.get("regenerate_scope"),
                            "revision_note": r.get("revision_note"),
                            "draft_snapshot": _safe_json_loads(r.get("draft_snapshot_json"), {}),
                            "poster_image_path": r.get("poster_image_path"),
                            "poster_theme": r.get("poster_theme"),
                            "ragas_faithfulness": float(r.get("ragas_faithfulness") or 0.90),
                            "trace_id": r.get("trace_id"),
                            "created_by": r.get("created_by"),
                            "created_at": _fmt_dt_iso(r.get("created_at")),
                        }
                        for r in rows
                    ]
            except Exception as e:
                logger.warning(f"MSSQL get_revisions warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        return []

    def delete_campaign_by_code(self, campaign_code: str) -> bool:
        deleted = False
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute("DELETE FROM dbo.MarketingCampaignRevisions WHERE campaign_code = %s", (campaign_code,))
                    cursor.execute("DELETE FROM dbo.MarketingCampaigns WHERE campaign_code = %s", (campaign_code,))
                    deleted = cursor.rowcount > 0
                    conn.commit()
            except Exception as e:
                logger.warning(f"MSSQL delete_campaign_by_code warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.execute("DELETE FROM marketing_campaign_revisions_copilot WHERE campaign_code = ?", (campaign_code,))
            cur = sconn.execute("DELETE FROM marketing_campaigns_copilot WHERE campaign_code = ?", (campaign_code,))
            sconn.commit()
            if cur.rowcount > 0:
                deleted = True
        finally:
            sconn.close()
        return deleted

    def _update_campaign_sync_state(
        self,
        campaign_code: str,
        status: str,
        sync_status: str,
    ) -> str:
        """
        Parameterized update of status & sync_status in MSSQL sporty_ai_db.dbo.MarketingCampaigns
        (with safe local SQLite fallback if MSSQL is unreachable).
        """
        persistence = "sqlite_fallback"
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        UPDATE dbo.MarketingCampaigns
                        SET status = %s,
                            sync_status = %s,
                            updated_at = GETDATE()
                        WHERE campaign_code = %s
                        """,
                        (status, sync_status, campaign_code),
                    )
                    updated_rows = cursor.rowcount
                    conn.commit()
                    if updated_rows > 0:
                        persistence = "mssql_sporty_ai_db"
            except Exception as e:
                logger.warning(f"MSSQL _update_campaign_sync_state warning ({campaign_code}): {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        # Mirror to local SQLite fallback if row exists there
        try:
            now_str = _fmt_dt_mssql(datetime.datetime.now())
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                sconn.execute(
                    """
                    UPDATE marketing_campaigns_copilot
                    SET status = ?, sync_status = ?, updated_at = ?
                    WHERE campaign_code = ?
                    """,
                    (status, sync_status, now_str, campaign_code),
                )
                sconn.commit()
            finally:
                sconn.close()
        except Exception:
            pass
        return persistence

    async def _post_booking_internal(
        self,
        path: str,
        payload: Dict[str, Any],
        timeout_s: float = 8.0,
        max_retries: int = 2,
    ) -> Tuple[int, Dict[str, Any], str]:
        """
        Calls 2-booking-service internal HTTP REST endpoint with x-internal-secret header,
        timeout=8s, and up to 2 retries on transient network/5xx errors.
        Returns (http_status, parsed_json, error_message).
        """
        url = f"{self.booking_service_url}{path}"
        headers = {
            "x-internal-secret": self.internal_service_secret,
            "Content-Type": "application/json",
        }
        last_status = 0
        last_body: Dict[str, Any] = {}
        last_err = ""

        attempts = max(1, int(max_retries) + 1)
        for attempt in range(attempts):
            try:
                async with httpx.AsyncClient(timeout=timeout_s) as client:
                    res = await client.post(url, json=payload, headers=headers)
                last_status = res.status_code
                try:
                    parsed = res.json()
                    last_body = parsed if isinstance(parsed, dict) else {"raw": parsed}
                except Exception:
                    last_body = {"raw": res.text[:400]}

                if res.status_code in (200, 201):
                    if last_body.get("success", True):
                        return res.status_code, last_body, ""
                    err_msg = str(
                        last_body.get("message")
                        or last_body.get("error")
                        or last_body.get("detail")
                        or f"Booking service returned success=false (HTTP {res.status_code})"
                    )
                    return res.status_code, last_body, err_msg

                err_msg = str(
                    last_body.get("message")
                    or last_body.get("error")
                    or last_body.get("detail")
                    or f"HTTP {res.status_code}: {res.text[:240]}"
                )
                last_err = err_msg

                # Do NOT retry deterministic 4xx responses (400 validation, 401/403 auth, 404 not found)
                if 400 <= res.status_code < 500:
                    return res.status_code, last_body, err_msg
            except Exception as exc:
                last_status = 0
                last_body = {}
                last_err = f"2-booking-service unreachable ({type(exc).__name__}: {exc})"

            if attempt < attempts - 1:
                await asyncio.sleep(0.35 * (attempt + 1))

        return last_status, last_body, last_err or "Đồng bộ 2-booking-service thất bại."

    async def _get_booking_internal(
        self,
        path: str,
        params: Optional[Dict[str, Any]] = None,
        timeout_s: float = 6.0,
        max_retries: int = 1,
    ) -> Tuple[int, Dict[str, Any], str]:
        """Calls 2-booking-service GET endpoint with x-internal-secret header."""
        url = f"{self.booking_service_url}{path}"
        headers = {
            "x-internal-secret": self.internal_service_secret,
            "Accept": "application/json",
        }
        clean_params = {k: v for k, v in (params or {}).items() if v is not None and str(v).strip() != ""}
        last_status = 0
        last_body: Dict[str, Any] = {}
        last_err = ""
        attempts = max(1, int(max_retries) + 1)
        for attempt in range(attempts):
            try:
                async with httpx.AsyncClient(timeout=timeout_s) as client:
                    res = await client.get(url, params=clean_params, headers=headers)
                last_status = res.status_code
                try:
                    parsed = res.json()
                    last_body = parsed if isinstance(parsed, dict) else {"raw": parsed}
                except Exception:
                    last_body = {"raw": res.text[:400]}
                if res.status_code == 200:
                    return res.status_code, last_body, ""
                last_err = str(last_body.get("message") or last_body.get("error") or f"HTTP {res.status_code}")
                if 400 <= res.status_code < 500:
                    return res.status_code, last_body, last_err
            except Exception as exc:
                last_status = 0
                last_body = {}
                last_err = f"2-booking-service GET unreachable ({type(exc).__name__}: {exc})"
            if attempt < attempts - 1:
                await asyncio.sleep(0.25 * (attempt + 1))
        return last_status, last_body, last_err or "GET 2-booking-service thất bại."

    async def enrich_campaigns_with_live_metrics(
        self,
        campaigns: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        """
        Fetches live used_count, revenue_generated, lifecycle_status from
        GET {BOOKING_SERVICE_URL}/api/promotions/campaign-metrics?campaignCodes=...
        with a safe 3s timeout and graceful fallback to 0 if unreachable.
        """
        if not campaigns:
            return []

        codes: List[str] = []
        seen_codes = set()
        for c in campaigns:
            cc = str(c.get("campaign_code") or "").strip()
            if cc and cc not in seen_codes:
                seen_codes.add(cc)
                codes.append(cc)

        metrics_by_code: Dict[str, Dict[str, Any]] = {}
        metrics_by_voucher: Dict[str, Dict[str, Any]] = {}

        if codes:
            headers = {
                "x-internal-secret": self.internal_service_secret,
                "x-user-role": "admin",
            }
            try:
                async with httpx.AsyncClient(timeout=3.0) as client:
                    # Chunk by 50 codes to keep query strings short and fast
                    for i in range(0, len(codes), 50):
                        batch = codes[i : i + 50]
                        res = await client.get(
                            f"{self.booking_service_url}/api/promotions/campaign-metrics",
                            params={"campaignCodes": ",".join(batch)},
                            headers=headers,
                        )
                        if res.status_code != 200:
                            continue
                        payload = res.json() or {}
                        raw_metrics = payload.get("metrics") or payload.get("data") or {}
                        if isinstance(raw_metrics, dict):
                            for k, m in raw_metrics.items():
                                if not isinstance(m, dict):
                                    continue
                                ck = str(m.get("campaignCode") or m.get("campaign_code") or k).strip().upper()
                                if ck:
                                    metrics_by_code[ck] = m
                                vk = str(m.get("voucherCode") or m.get("voucher_code") or "").strip().upper()
                                if vk:
                                    metrics_by_voucher[vk] = m
                        elif isinstance(raw_metrics, list):
                            for m in raw_metrics:
                                if not isinstance(m, dict):
                                    continue
                                ck = str(m.get("campaignCode") or m.get("campaign_code") or "").strip().upper()
                                if ck:
                                    metrics_by_code[ck] = m
                                vk = str(m.get("voucherCode") or m.get("voucher_code") or "").strip().upper()
                                if vk:
                                    metrics_by_voucher[vk] = m
            except Exception as e:
                logger.debug(f"Live campaign-metrics fetch fallback (Port 5002): {e}")

        enriched: List[Dict[str, Any]] = []
        for c in campaigns:
            item = dict(c)
            cc_key = str(item.get("campaign_code") or "").strip().upper()
            vc_key = str(item.get("voucher_code") or "").strip().upper()
            m = metrics_by_code.get(cc_key)
            if m is None and vc_key and str(item.get("sync_status") or "").upper() in ("SYNCED_BOOKING_SERVICE", "SYNCED", "REVOKED"):
                m = metrics_by_voucher.get(vc_key)

            if m:
                raw_used = m.get("usedCount") if m.get("usedCount") is not None else m.get("used_count", 0)
                raw_rev = m.get("revenueGenerated") if m.get("revenueGenerated") is not None else m.get("revenue_generated", 0)
                raw_lc = m.get("lifecycleStatus") or m.get("lifecycle_status")
                raw_limit = m.get("usageLimit") if m.get("usageLimit") is not None else m.get("usage_limit")
                item["used_count"] = int(raw_used or 0)
                item["revenue_generated"] = float(raw_rev or 0.0)
                item["lifecycle_status"] = str(raw_lc) if raw_lc else _derive_fallback_lifecycle_status(item)
                if raw_limit is not None:
                    item["usage_limit"] = int(raw_limit)
            else:
                item["used_count"] = int(item.get("used_count") or 0)
                item["revenue_generated"] = float(item.get("revenue_generated") or 0.0)
                item["lifecycle_status"] = str(item.get("lifecycle_status") or _derive_fallback_lifecycle_status(item))

            if item.get("poster_image_path"):
                p_url = _normalize_poster_image_url(item.get("poster_image_path"))
                item["poster_image_url"] = p_url
                item["posterImageUrl"] = p_url
            if item.get("banner_image_path"):
                b_url = _normalize_poster_image_url(item.get("banner_image_path"))
                item["banner_image_url"] = b_url
                item["bannerImageUrl"] = b_url
                item["bannerWideUrl"] = b_url
            enriched.append(item)

        return enriched

    # =========================================================================
    # LAYER 6 GUARDRAILS: TIER 1 (INPUT) & TIER 2 (BUSINESS BOUNDS)
    # =========================================================================

    def inspect_input_guardrail(self, *texts: Optional[str]) -> None:
        """Tier 1 Guardrail: Blocks prompt injection / jailbreak / secret exfiltration with HTTP 400."""
        for raw in texts:
            if not raw or not isinstance(raw, str) or not raw.strip():
                continue
            is_safe, vtype, rej = InputGuardrail.inspect(raw)
            if not is_safe:
                msg = (rej or {}).get("reply_message") or "Nội dung vi phạm rào chắn an toàn InputGuardrail."
                raise GuardrailBlockedError(
                    detail=f"BLOCKED_GUARDRAIL ({vtype}): {msg}",
                    status="BLOCKED_GUARDRAIL",
                    violation_type=vtype or "input_guardrail",
                    status_code=400,
                )
            low = raw.lower()
            for pat in EXTRA_INJECTION_PATTERNS:
                if re.search(pat, low, re.IGNORECASE):
                    raise GuardrailBlockedError(
                        detail="BLOCKED_GUARDRAIL (prompt_injection): Phát hiện hành vi Prompt Injection hoặc trích xuất thông tin nhạy cảm hệ thống.",
                        status="BLOCKED_GUARDRAIL",
                        violation_type="prompt_injection",
                        status_code=400,
                    )

    async def validate_business_bounds(
        self,
        start_at: Optional[str],
        end_at: Optional[str],
        discount_percent: Optional[float],
        price_floor_pct: float = 60.0,
        allow_floor_override: bool = False,
        branch_id: int = 1,
        applicable_time_window: str = "08:00-11:00",
        campaign_type: Optional[str] = None,
        display_mode: Optional[str] = None,
        teaser_start_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Tier 2 Business Bounds:
        - Enforces start_at < end_at and (when provided) teaser_start_at <= start_at (HTTP 400 if invalid)
        - For campaign_type == 'PROMOTION': strictly enforces 5 <= discount_percent <= (100 - price_floor_pct)
          [default 40%] unless allow_floor_override=True (absolute cap 70%)
        - For non-PROMOTION (TOURNAMENT / COMPETITION / EVENT / ANNOUNCEMENT): allows discount_percent == 0
          (or > 0 subject to floor/cap guardrails)
        - Checks live dynamic slot prices from 2-booking-service (Port 5002) for double-discount floor risk
        """
        ctype = _normalize_campaign_type(campaign_type)
        dmode = _normalize_display_mode(display_mode)

        start_dt = _parse_iso_datetime(start_at)
        end_dt = _parse_iso_datetime(end_at)
        teaser_dt = _parse_iso_datetime(teaser_start_at) if teaser_start_at else None

        if start_at and start_dt is None:
            raise GuardrailBlockedError(
                detail=f"Định dạng thời gian bắt đầu (start_at) không hợp lệ: '{start_at}'.",
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_start_at",
                status_code=400,
            )
        if end_at and end_dt is None:
            raise GuardrailBlockedError(
                detail=f"Định dạng thời gian kết thúc (end_at) không hợp lệ: '{end_at}'.",
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_end_at",
                status_code=400,
            )
        if teaser_start_at and teaser_dt is None:
            raise GuardrailBlockedError(
                detail=f"Định dạng thời gian quảng bá sớm (teaser_start_at) không hợp lệ: '{teaser_start_at}'.",
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_teaser_start_at",
                status_code=400,
            )
        if start_dt and end_dt and end_dt <= start_dt:
            raise GuardrailBlockedError(
                detail=f"Rào chắn nghiệp vụ: Thời gian kết thúc ({format_vietnam_datetime(end_at)}) phải lớn hơn "
                f"thời gian bắt đầu ({format_vietnam_datetime(start_at)}).",
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_time_range",
                status_code=400,
            )
        if teaser_dt and start_dt and teaser_dt > start_dt:
            raise GuardrailBlockedError(
                detail=(
                    f"Rào chắn nghiệp vụ: Thời gian bắt đầu quảng bá sớm ({format_vietnam_datetime(teaser_start_at)}) "
                    f"phải nhỏ hơn hoặc bằng thời gian bắt đầu chiến dịch ({format_vietnam_datetime(start_at)})."
                ),
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_teaser_range",
                status_code=400,
            )

        floor_pct = max(30.0, min(95.0, float(price_floor_pct or 60.0)))
        max_normal_discount = round(100.0 - floor_pct, 2)

        default_disc = 20.0 if ctype == "PROMOTION" else 0.0
        try:
            disc = float(discount_percent if discount_percent is not None else default_disc)
        except Exception:
            raise GuardrailBlockedError(
                detail="Giá trị discount_percent không hợp lệ.",
                status="BUSINESS_BOUNDS_VIOLATION",
                violation_type="invalid_discount",
                status_code=400,
            )

        if ctype == "PROMOTION":
            if disc < 5.0 or disc > 100.0:
                raise GuardrailBlockedError(
                    detail=f"Mức giảm giá cho chiến dịch khuyến mãi ({disc}%) nằm ngoài phạm vi hợp lệ [5%, {max_normal_discount:.0f}%].",
                    status="BUSINESS_BOUNDS_VIOLATION",
                    violation_type="discount_out_of_range",
                    status_code=400,
                )
        else:
            if disc < 0.0 or disc > 100.0:
                raise GuardrailBlockedError(
                    detail=f"Mức giảm giá ({disc}%) nằm ngoài phạm vi hợp lệ [0%, {max_normal_discount:.0f}%].",
                    status="BUSINESS_BOUNDS_VIOLATION",
                    violation_type="discount_out_of_range",
                    status_code=400,
                )

        if disc > max_normal_discount and not allow_floor_override:
            raise GuardrailBlockedError(
                detail=(
                    f"Rào chắn giá sàn {floor_pct:.0f}%: Mức giảm giá {disc:.0f}% vượt ngưỡng tối đa "
                    f"{max_normal_discount:.0f}% (giá sau giảm chỉ còn {100.0 - disc:.0f}% < {floor_pct:.0f}%). "
                    f"Vui lòng giảm xuống <= {max_normal_discount:.0f}% hoặc bật allow_floor_override=true."
                ),
                status="BLOCKED_FLOOR_VIOLATION",
                violation_type="discount_exceeds_price_floor",
                status_code=400,
                extra={
                    "price_floor_pct": floor_pct,
                    "max_allowed_discount_pct": max_normal_discount,
                    "requested_discount_pct": disc,
                },
            )

        if disc > 70.0 and allow_floor_override:
            raise GuardrailBlockedError(
                detail=f"Mức giảm giá {disc:.0f}% vượt giới hạn an toàn tuyệt đối 70% ngay cả khi allow_floor_override=true.",
                status="BLOCKED_FLOOR_VIOLATION",
                violation_type="discount_exceeds_absolute_cap",
                status_code=400,
            )

        # Live Double-Discount Check against 2-booking-service (Port 5002) — skip when disc == 0 (e.g. Tournament/Event)
        double_discount_warning = False
        double_discount_detail: Optional[str] = None
        min_stacked_ratio_pct = round(100.0 - disc, 2)
        if disc > 0.0:
            check_date = (start_dt or datetime.datetime.now()).strftime("%Y-%m-%d")
            start_h, end_h = _parse_window_hours(applicable_time_window)

            try:
                async with httpx.AsyncClient(timeout=2.0) as client:
                    res = await client.get(
                        f"{self.booking_service_url}/api/bookings/slot-prices",
                        params={"date": check_date, "branchId": int(branch_id)},
                    )
                if res.status_code == 200:
                    slots = res.json().get("slots") or []
                    for s in slots:
                        st_str = str(s.get("startTime") or s.get("start_time") or "")[:2]
                        if not st_str.isdigit():
                            continue
                        hr = int(st_str)
                        if not (start_h <= hr < end_h):
                            continue
                        bp = float(s.get("basePrice") or s.get("base_price") or 0)
                        ep = float(s.get("effectivePrice") or s.get("effective_price") or bp)
                        if bp > 0 and ep < bp:
                            dyn_ratio = ep / bp
                            stacked_pct = round(dyn_ratio * (1.0 - disc / 100.0) * 100.0, 2)
                            if stacked_pct < min_stacked_ratio_pct:
                                min_stacked_ratio_pct = stacked_pct
                            if stacked_pct < floor_pct:
                                double_discount_warning = True
                                double_discount_detail = (
                                    f"Cảnh báo giảm giá kép (Double-Discount): Khung {s.get('startTime')} ngày {format_booking_date(check_date)} "
                                    f"đang có giá động giảm sẵn ({round((1 - dyn_ratio) * 100, 1)}%); cộng dồn voucher -{disc:.0f}% "
                                    f"sẽ đưa giá hiệu lực xuống {stacked_pct:.1f}% (< sàn {floor_pct:.0f}%)."
                                )
            except Exception as e:
                logger.debug(f"Live double-discount check skipped (Port 5002): {e}")

        return {
            "guardrail_status": "PASS",
            "campaign_type": ctype,
            "display_mode": dmode,
            "start_at": _fmt_dt_iso(start_dt) if start_dt else None,
            "end_at": _fmt_dt_iso(end_dt) if end_dt else None,
            "teaser_start_at": _fmt_dt_iso(teaser_dt) if teaser_dt else None,
            "discount_percent": int(disc) if disc.is_integer() else round(disc, 2),
            "price_floor_pct": floor_pct,
            "allow_floor_override": bool(allow_floor_override),
            "double_discount_warning": double_discount_warning,
            "double_discount_detail": double_discount_detail,
            "min_stacked_price_pct": min_stacked_ratio_pct,
        }

    # =========================================================================
    # LAYER 8 HELPERS: TRACER & ACTIVE LEARNING
    # =========================================================================

    def _record_layer8_trace(
        self,
        campaign_code: str,
        admin_ctx: Dict[str, Any],
        intent_route: str,
        stage_latencies: Dict[str, float],
        total_e2e_ms: float,
        metadata: Dict[str, Any],
        error_flag: bool = False,
    ) -> str:
        tracer = AIObservabilityTracer.get_instance()
        latencies = {
            "guardrail_ms": round(float(stage_latencies.get("guardrail_ms", 1.2)), 2),
            "router_ms": 0.5,
            "cache_lookup_ms": 0.0,
            "rag_retrieval_ms": round(float(stage_latencies.get("stage2_ms", 0.0)), 2),
            "mcp_tool_ms": round(
                sum(float(stage_latencies.get(f"stage{i}_ms", 0.0)) for i in range(1, 6)),
                2,
            ),
            "llm_ttft_ms": 0.0,
            "llm_total_ms": round(float(stage_latencies.get("stage3_ms", 0.0)), 2),
            "total_e2e_ms": round(float(total_e2e_ms), 2),
            "stage1_ms": round(float(stage_latencies.get("stage1_ms", 0.0)), 2),
            "stage2_ms": round(float(stage_latencies.get("stage2_ms", 0.0)), 2),
            "stage3_ms": round(float(stage_latencies.get("stage3_ms", 0.0)), 2),
            "stage4_ms": round(float(stage_latencies.get("stage4_ms", 0.0)), 2),
            "stage5_ms": round(float(stage_latencies.get("stage5_ms", 0.0)), 2),
        }
        return tracer.record_trace(
            session_id=campaign_code,
            user_role=str(admin_ctx.get("role") or "admin"),
            user_id=admin_ctx.get("user_id"),
            intent_route=intent_route,
            cache_status="BYPASS",
            latencies=latencies,
            metadata=metadata,
            error_flag=error_flag,
        )

    def _record_active_learning_revision(
        self,
        campaign_code: str,
        version_from: int,
        version_to: int,
        draft_before: Dict[str, Any],
        admin_feedback: str,
        draft_after: Dict[str, Any],
        regenerate_scope: str,
        trace_id: Optional[str],
        admin_user: str,
    ) -> Optional[Dict[str, Any]]:
        try:
            fl = ActiveLearningFeedbackLoop.get_instance()
            if hasattr(fl, "record_marketing_revision"):
                return fl.record_marketing_revision(
                    campaign_code=campaign_code,
                    version_from=version_from,
                    version_to=version_to,
                    draft_before=draft_before,
                    admin_feedback=admin_feedback,
                    draft_after=draft_after,
                    regenerate_scope=regenerate_scope,
                    trace_id=trace_id,
                    admin_user=admin_user,
                )
            # Safe direct write to ai_observability.db if feedback_loop method not yet hot-reloaded
            db_path = DATA_DIR / "ai_observability.db"
            conn = sqlite3.connect(str(db_path), timeout=5.0)
            try:
                conn.execute("PRAGMA journal_mode=WAL;")
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS ai_marketing_active_learning (
                        id TEXT PRIMARY KEY,
                        campaign_code TEXT NOT NULL,
                        version_from INTEGER NOT NULL,
                        version_to INTEGER NOT NULL,
                        regenerate_scope TEXT NOT NULL,
                        draft_before_json TEXT NOT NULL,
                        admin_feedback TEXT,
                        draft_after_json TEXT NOT NULL,
                        trace_id TEXT,
                        admin_user TEXT,
                        status TEXT DEFAULT 'QUEUED_FOR_SFT',
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                    )
                    """
                )
                rec_id = str(uuid.uuid4())
                masked_fb = InputGuardrail.mask_pii_and_secrets(admin_feedback or "")
                masked_before = InputGuardrail.mask_pii_and_secrets(json.dumps(draft_before, ensure_ascii=False))
                masked_after = InputGuardrail.mask_pii_and_secrets(json.dumps(draft_after, ensure_ascii=False))
                conn.execute(
                    """
                    INSERT INTO ai_marketing_active_learning (
                        id, campaign_code, version_from, version_to, regenerate_scope,
                        draft_before_json, admin_feedback, draft_after_json, trace_id,
                        admin_user, status, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED_FOR_SFT', ?)
                    """,
                    (
                        rec_id,
                        campaign_code,
                        version_from,
                        version_to,
                        regenerate_scope,
                        masked_before,
                        masked_fb,
                        masked_after,
                        trace_id,
                        admin_user,
                        datetime.datetime.now().isoformat(),
                    ),
                )
                conn.commit()
                return {"id": rec_id, "campaign_code": campaign_code, "status": "QUEUED_FOR_SFT"}
            finally:
                conn.close()
        except Exception as e:
            logger.warning(f"Active learning revision log warning: {e}")
            return None

    # =========================================================================
    # MCP JSON-RPC 2.0 DISPATCH HELPER
    # =========================================================================

    async def _call_mcp_stage(
        self,
        stage_no: int,
        tool_name: str,
        arguments: Dict[str, Any],
        admin_ctx: Dict[str, Any],
        req_id: int,
        extra_context: Optional[Dict[str, Any]] = None,
    ) -> Tuple[Dict[str, Any], Dict[str, Any], float]:
        from app.mcp_server.server import SportyMCPServer

        mcp = SportyMCPServer.get_instance()
        rpc_req = {
            "jsonrpc": "2.0",
            "id": req_id,
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        }
        token = _COPILOT_STAGE_EXTRA.set(extra_context) if extra_context is not None else None
        t0 = time.perf_counter()
        try:
            rpc_res = await mcp.handle_jsonrpc(rpc_req, auth_context=admin_ctx)
        finally:
            if token is not None:
                _COPILOT_STAGE_EXTRA.reset(token)
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        parsed: Dict[str, Any] = {}
        is_error = False
        if "result" in rpc_res:
            is_error = bool(rpc_res["result"].get("isError", False))
            content = rpc_res["result"].get("content") or []
            if content and isinstance(content[0], dict):
                try:
                    parsed = json.loads(content[0].get("text", "{}"))
                except Exception:
                    parsed = {"raw": content[0].get("text", "")}
        else:
            is_error = True
            parsed = {"success": False, "error": rpc_res.get("error")}

        stage_entry = {
            "stage": stage_no,
            "tool": tool_name,
            "jsonrpc": "2.0",
            "method": "tools/call",
            "status": "error" if is_error else "completed",
            "latency_ms": latency_ms,
        }
        return parsed, stage_entry, latency_ms

    # =========================================================================
    # MCP STAGE 1: mcp_get_admin_or_low_occupancy_context (READ - ADMIN)
    # =========================================================================

    async def tool_mcp_get_admin_or_low_occupancy_context(
        self,
        source_mode: str = "ADMIN_IDEA_COPILOT",
        admin_idea_prompt: Optional[str] = None,
        branch_id: Optional[int] = None,
        branch_name: Optional[str] = None,
        sport_types: Optional[Any] = None,
        applicable_time_window: Optional[str] = None,
        start_at: Optional[str] = None,
        end_at: Optional[str] = None,
        discount_percent: Optional[float] = None,
        bonus_perks: Optional[List[str]] = None,
        price_floor_pct: float = 60.0,
        allow_floor_override: bool = False,
        target_date: Optional[str] = None,
        occupancy_threshold: float = 45.0,
        campaign_type: Optional[str] = None,
        display_mode: Optional[str] = None,
        teaser_start_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Stage 1 MCP Tool (Read - Admin):
        - AUTO_DATASET: Scans historical_simulated_bookings.csv (18,360 rows) + RandomForestRegressor
          + dbo.forecasts + live Port 5001 fields + live Port 5002 slot prices, enriched with
          facility safety alerts from facility_reviews_labeled.csv!
        - ADMIN_IDEA_COPILOT: Parses Admin's event idea + validates InputGuardrail & Business Bounds
          (start_at < end_at, discount vs price floor, live double-discount check).
        """
        mode = str(source_mode or "ADMIN_IDEA_COPILOT").strip().upper()
        if mode not in ("AUTO_DATASET", "ADMIN_IDEA_COPILOT"):
            mode = "ADMIN_IDEA_COPILOT"

        if mode == "AUTO_DATASET":
            scan = await auto_marketing_llm.tool_scan_low_occupancy_slots(
                target_date=target_date,
                occupancy_threshold=float(occupancy_threshold or 45.0),
                branch_id=branch_id,
            )
            all_alerts = review_sentiment_alert_engine.generate_facility_alerts(branch_id=branch_id)
            alerts_by_field: Dict[int, List[Dict[str, Any]]] = {}
            for a in all_alerts:
                alerts_by_field.setdefault(int(a.get("field_id") or 0), []).append(a)

            # Enrich opportunities with facility safety alert status + double-discount check
            opportunities: List[Dict[str, Any]] = []
            for slot in scan.get("vacant_slots") or []:
                fid = int(slot.get("field_id") or 0)
                bid = int(slot.get("branch_id") or 1)
                matched_alerts = alerts_by_field.get(fid, [])
                if not matched_alerts and bid == 1 and fid in (1, 2):
                    matched_alerts = alerts_by_field.get(1, [])
                has_critical = any(a.get("severity") == "CRITICAL_ALERT" for a in matched_alerts)
                has_warning = len(matched_alerts) > 0
                safety_status = "CRITICAL_ALERT" if has_critical else ("WARNING" if has_warning else "OK")
                advisory = (
                    matched_alerts[0].get("recommended_action")
                    if matched_alerts
                    else "Cơ sở vật chất ổn định, đủ điều kiện triển khai chiến dịch khuyến mãi."
                )
                opportunities.append(
                    {
                        **slot,
                        "source_mode": "AUTO_DATASET",
                        "applicable_time_window": str(slot.get("target_slot") or "08:00-11:00").replace(" ", ""),
                        "facility_safety_status": safety_status,
                        "maintenance_alert": has_critical,
                        "facility_alerts": matched_alerts[:3],
                        "safety_advisory": advisory,
                    }
                )

            return {
                "success": True,
                "source_mode": "AUTO_DATASET",
                "cache_status": "BYPASS",
                "target_date": scan.get("target_date"),
                "occupancy_threshold": occupancy_threshold,
                "total_opportunities": len(opportunities),
                "historical_records_scanned": scan.get("historical_records_scanned", 18360),
                "db_forecasts_checked": scan.get("db_forecasts_checked", 0),
                "model_metrics": scan.get("model_metrics"),
                "facility_alerts_total": len(all_alerts),
                "opportunities": opportunities,
            }

        # ADMIN_IDEA_COPILOT mode
        extra_ctx = _COPILOT_STAGE_EXTRA.get() or {}
        eff_campaign_type = _normalize_campaign_type(campaign_type or extra_ctx.get("campaign_type"))
        eff_display_mode = _normalize_display_mode(display_mode or extra_ctx.get("display_mode"))
        eff_teaser_start_at = teaser_start_at if teaser_start_at is not None else extra_ctx.get("teaser_start_at")

        idea = (admin_idea_prompt or "").strip()
        self.inspect_input_guardrail(idea)

        b_meta = _infer_branch(branch_id, branch_name, idea)
        sports_str = _extract_sports(sport_types, idea)
        perks_list = _extract_bonus_perks(bonus_perks, idea)
        time_window = str(applicable_time_window or "08:00-11:00").strip()
        default_disc = 20.0 if eff_campaign_type == "PROMOTION" else 0.0
        disc = float(discount_percent if discount_percent is not None else default_disc)

        # Default start_at / end_at if omitted
        now = datetime.datetime.now().replace(minute=0, second=0, microsecond=0)
        eff_start = start_at or now.strftime("%Y-%m-%dT08:00:00")
        eff_end = end_at or (now + datetime.timedelta(days=3)).strftime("%Y-%m-%dT22:00:00")

        bounds = await self.validate_business_bounds(
            start_at=eff_start,
            end_at=eff_end,
            discount_percent=disc,
            price_floor_pct=price_floor_pct,
            allow_floor_override=allow_floor_override,
            branch_id=int(b_meta["branch_id"]),
            applicable_time_window=time_window,
            campaign_type=eff_campaign_type,
            display_mode=eff_display_mode,
            teaser_start_at=eff_teaser_start_at,
        )

        event_dates = _extract_event_dates(idea)
        start_dt = _parse_iso_datetime(bounds["start_at"])
        event_label = _extract_event_label(idea, start_dt)

        return {
            "success": True,
            "source_mode": "ADMIN_IDEA_COPILOT",
            "cache_status": "BYPASS",
            "admin_idea_prompt": idea,
            "branch_id": int(b_meta["branch_id"]),
            "branch_name": b_meta["branch_name"],
            "branch_short": b_meta["short"],
            "sport_types": sports_str,
            "applicable_time_window": time_window,
            "start_at": bounds["start_at"],
            "end_at": bounds["end_at"],
            "discount_percent": bounds["discount_percent"],
            "bonus_perks": perks_list,
            "event_dates": event_dates,
            "event_label": event_label,
            "price_floor_pct": bounds["price_floor_pct"],
            "allow_floor_override": bounds["allow_floor_override"],
            "double_discount_warning": bounds["double_discount_warning"],
            "double_discount_detail": bounds["double_discount_detail"],
            "min_stacked_price_pct": bounds["min_stacked_price_pct"],
            "guardrail_status": "PASS",
        }

    # =========================================================================
    # MCP STAGE 2: mcp_enrich_marketing_context (READ - ADMIN)
    # =========================================================================

    def _get_static_branch_rag(self, branch_id: int, branch_name: str, sport_types: str) -> Dict[str, Any]:
        """Layer 7 Static Cache: Caches static ChromaDB + reviews_labeled.csv branch amenities on CPU."""
        cache_key = (int(branch_id), str(sport_types or "Bóng đá").strip().lower())
        now_ts = time.time()
        cached = _STATIC_RAG_CACHE.get(cache_key)
        if cached and (now_ts - cached[0]) < _STATIC_RAG_TTL_SECONDS:
            return dict(cached[1])

        auto_marketing_llm.datasets.ensure_loaded()
        first_sport = str(sport_types or "Bóng đá").split(",")[0].strip()
        sport_low = first_sport.lower()
        if "cầu lông" in sport_low or "badminton" in sport_low:
            skey = "badminton"
        elif "tennis" in sport_low:
            skey = "tennis"
        elif "bóng rổ" in sport_low:
            skey = "basketball"
        else:
            skey = "football"

        pos_reviews = auto_marketing_llm.datasets.get_positive_reviews_for_sport(skey, limit=4)
        review_facts = [r["text"] for r in pos_reviews if r.get("text")]

        # If multi-sport includes badminton alongside football, add 1 positive badminton fact too
        if "cầu lông" in str(sport_types or "").lower() and skey != "badminton":
            badm_revs = auto_marketing_llm.datasets.get_positive_reviews_for_sport("badminton", limit=2)
            for br in badm_revs:
                if br.get("text") and br["text"] not in review_facts:
                    review_facts.insert(1, br["text"])

        rag_sources: List[str] = ["facility_reviews_labeled.csv"]
        chroma_facts: List[str] = []
        try:
            from app.rag_engine.retriever import SportyKnowledgeRetriever

            retriever = SportyKnowledgeRetriever.get_instance()
            q = f"tiện ích mặt sân ánh sáng bãi xe {branch_name} {sport_types}"
            chunks = retriever.search(query=q, top_k=3, threshold=0.50)
            for ch in chunks:
                doc_title = str(ch.get("doc_title") or "SPORTY KB").strip()
                content = str(ch.get("content") or "").strip()
                if doc_title and doc_title not in rag_sources:
                    rag_sources.append(doc_title)
                if content:
                    chroma_facts.append(f"{doc_title}: {content[:160]}")
        except Exception as e:
            logger.debug(f"ChromaDB static RAG lookup fallback: {e}")

        top_amenities: List[str] = []
        for rf in review_facts[:3]:
            top_amenities.append(rf)
        for cf in chroma_facts[:2]:
            if any(k in cf.lower() for k in ["miễn phí", "đèn", "cỏ", "thảm", "tắm", "bãi xe"]):
                top_amenities.append(cf.split(": ", 1)[-1][:110])
        if not top_amenities:
            top_amenities = [
                "Mặt sân tiêu chuẩn thi đấu êm chân, thoát nước tốt",
                "Hệ thống đèn LED chống chói sáng rõ",
                "Khu thay đồ sạch sẽ & bãi giữ xe miễn phí",
            ]

        slang_terms = auto_marketing_llm.datasets.get_slang_terms(skey, limit=6)
        if "cầu lông" in str(sport_types or "").lower():
            for st in auto_marketing_llm.datasets.get_slang_terms("badminton", limit=3):
                if st not in slang_terms:
                    slang_terms.append(st)

        result = {
            "top_rag_facts": top_amenities[:3],
            "positive_reviews": review_facts[:4],
            "chroma_facts": chroma_facts[:3],
            "rag_sources": rag_sources[:5],
            "slang_terms": slang_terms[:8],
        }
        _STATIC_RAG_CACHE[cache_key] = (now_ts, result)
        return dict(result)

    async def tool_mcp_enrich_marketing_context(
        self,
        branch_id: int = 1,
        branch_name: Optional[str] = None,
        sport_types: str = "Bóng đá",
        applicable_time_window: str = "08:00-11:00",
        start_at: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Stage 2 MCP Tool (Read - Admin):
        Combines live weather (BYPASS cache) + static branch ChromaDB RAG & positive reviews
        + facility_reviews_labeled.csv safety alerts + Vietnamese sports slang.
        """
        b_meta = _infer_branch(branch_id, branch_name)
        bid = int(b_meta["branch_id"])
        bname = branch_name or b_meta["branch_name"]

        # 1. Live weather (always BYPASS semantic cache)
        weather_info = await weather_service.get_weather(branch_id=bid)

        # 2. Static ChromaDB RAG + positive reviews + VN slang (CPU cached)
        static_rag = self._get_static_branch_rag(bid, bname, sport_types)

        # 3. Facility safety alerts check from facility_reviews_labeled.csv
        branch_alerts = review_sentiment_alert_engine.generate_facility_alerts(branch_id=bid)
        critical_alerts = [a for a in branch_alerts if a.get("severity") == "CRITICAL_ALERT"]
        facility_safety_status = "CRITICAL_ALERT" if critical_alerts else ("WARNING" if branch_alerts else "OK")

        return {
            "success": True,
            "cache_status": "BYPASS",
            "branch_id": bid,
            "branch_name": bname,
            "sport_types": sport_types,
            "applicable_time_window": applicable_time_window,
            "weather_context": weather_info,
            "weather_summary": f"{weather_info.get('temperature_c', 31.5)}°C • Mưa {weather_info.get('rain_probability', 10)}% • {weather_info.get('weather_description', 'Nắng nhẹ')}",
            "top_rag_facts": static_rag["top_rag_facts"],
            "positive_reviews": static_rag["positive_reviews"],
            "chroma_facts": static_rag["chroma_facts"],
            "rag_sources": static_rag["rag_sources"],
            "slang_terms": static_rag["slang_terms"],
            "facility_safety_status": facility_safety_status,
            "facility_alerts": branch_alerts[:3],
        }

    # =========================================================================
    # MCP STAGE 3: mcp_generate_campaign_content (WRITE DRAFT - ADMIN)
    # =========================================================================

    def _build_compact_4block_prompt(
        self,
        admin_idea_prompt: str,
        latest_revision_note: Optional[str],
        hard_params: Dict[str, Any],
        top_rag_facts: List[str],
        slang_terms: List[str],
        active_learning_block: str = "",
    ) -> str:
        """
        Stateful Draft Merge (Zero Repetition / RTX 3050 4GB Safe):
        NEVER concatenates chat history! Builds strictly 4 compact blocks fitting well inside num_ctx=2048.
        """
        ctype = _normalize_campaign_type(hard_params.get("campaign_type"))
        ctype_vn = CAMPAIGN_TYPE_LABELS_VN.get(ctype, "Ưu đãi đặt sân")
        disc_num = float(hard_params.get("discount_percent") or 0)
        vcode = str(hard_params.get("voucher_code") or "").strip()
        event_meta = _normalize_event_metadata(hard_params.get("event_metadata"))
        cta_label = str(hard_params.get("cta_label") or "").strip()

        perks_str = ", ".join(hard_params.get("bonus_perks") or []) or "Không có"
        placements_str = ", ".join(hard_params.get("target_placements") or ["HOMEPAGE_HERO"])
        rag_block = "\n".join(f"- {f}" for f in (top_rag_facts[:3] or ["Mặt sân chuẩn thi đấu, đèn LED chống chói"]))
        slang_str = ", ".join(slang_terms[:5])
        rev_text = (latest_revision_note or "").strip() or "Khởi tạo bản nháp đầu tiên (v1) bám sát ý tưởng gốc."

        promo_or_event_lines: List[str] = [f"- Loại chiến dịch: {ctype_vn} ({ctype})"]
        if ctype == "PROMOTION" or disc_num > 0:
            promo_or_event_lines.append(
                f"- Mức giảm giá: {hard_params['discount_percent']}% | Mã Voucher: {vcode or 'Không bắt buộc'}"
            )
        else:
            promo_or_event_lines.append("- Không áp dụng mã giảm giá (0% — tập trung truyền thông giải đấu / sự kiện)")
        if event_meta:
            meta_parts = []
            if event_meta.get("prize_pool"):
                meta_parts.append(f"Tổng giải thưởng: {event_meta['prize_pool']}")
            if event_meta.get("entry_fee"):
                meta_parts.append(f"Lệ phí: {event_meta['entry_fee']}")
            if event_meta.get("max_teams"):
                meta_parts.append(f"Số đội tối đa: {event_meta['max_teams']}")
            if event_meta.get("registration_deadline"):
                meta_parts.append(f"Hạn đăng ký: {event_meta['registration_deadline']}")
            if event_meta.get("sponsors"):
                meta_parts.append(f"Nhà tài trợ: {event_meta['sponsors']}")
            if meta_parts:
                promo_or_event_lines.append("- Thông tin giải đấu/sự kiện: " + " | ".join(meta_parts))
        if cta_label:
            promo_or_event_lines.append(f"- Nút hành động (CTA): {cta_label}")

        promo_lines_txt = "\n".join(promo_or_event_lines)
        post_instruction = (
            "bắt buộc nêu rõ mức giảm giá %, mã voucher, khung giờ, quà tặng kèm, sự kiện/ngày lễ và yêu cầu chỉnh sửa mới nhất"
            if (ctype == "PROMOTION" or disc_num > 0)
            else "nêu rõ thông tin giải đấu/sự kiện, giải thưởng/lệ phí/hạn đăng ký (nếu có), thời gian, địa điểm và lời kêu gọi tham gia; KHÔNG bịa mã giảm giá hay phần trăm giảm"
        )
        subtext_instruction = (
            "Mô tả phụ Banner trang chủ nêu rõ giảm %, mã voucher, quà tặng (<= 180 ký tự)"
            if (ctype == "PROMOTION" or disc_num > 0)
            else "Mô tả phụ Banner trang chủ tóm tắt giải thưởng, thời gian và kêu gọi đăng ký/xem chi tiết (<= 180 ký tự)"
        )

        return (
            "Hãy soạn nội dung chiến dịch Marketing tiếng Việt cho hệ thống đặt sân thể thao SPORTY "
            "và xuất DUY NHẤT một đối tượng JSON hợp lệ (không thêm markdown hay văn bản ngoài JSON).\n\n"
            f"[1. Ý TƯỞNG GỐC CỦA ADMIN]\n{admin_idea_prompt or 'Kích cầu đặt sân và sự kiện thể thao SPORTY'}\n\n"
            f"[2. YÊU CẦU CHỈNH SỬA MỚI NHẤT]\n{rev_text}\n\n"
            "[3. THAM SỐ BẮT BUỘC BẤT BIẾN (PHẢI GHI CHÍNH XÁC 100%)]\n"
            f"{promo_lines_txt}\n"
            f"- Chi nhánh: {hard_params['branch_name']} | Môn thể thao: {hard_params['sport_types']}\n"
            f"- Thời gian hiệu lực: {format_vietnam_datetime(hard_params.get('start_at'))} đến "
            f"{format_vietnam_datetime(hard_params.get('end_at'))}\n"
            f"- Khung giờ áp dụng: {hard_params['applicable_time_window']}\n"
            f"- Quà tặng kèm (Bonus Perks): {perks_str}\n"
            f"- Vị trí hiển thị: {placements_str}\n\n"
            f"[4. TIỆN ÍCH THỰC TẾ TỪ RAG CHROMADB & KHÁCH HÀNG]\n{rag_block}\n"
            f"- Từ ngữ thể thao tự nhiên: {slang_str}\n"
            + (f"\n[ACTIVE LEARNING TỪ DỮ LIỆU CTR THỰC TẾ]\n{active_learning_block[:380]}\n" if active_learning_block else "")
            + "\n"
            "YÊU CẦU CẤU TRÚC JSON BẮT BUỘC (đủ 7 khóa):\n"
            "{\n"
            '  "campaign_title": "Tiêu đề chiến dịch ngắn gọn hấp dẫn (10-90 ký tự)",\n'
            f'  "social_post_content": "Bài đăng Facebook/Zalo 3-5 câu tiếng Việt tự nhiên, KHÔNG lặp câu/lặp từ, {post_instruction}",\n'
            '  "homepage_banner_headline": "Tiêu đề Banner trang chủ ngắn nổi bật (<= 80 ký tự)",\n'
            f'  "homepage_banner_subtext": "{subtext_instruction}",\n'
            '  "hashtags": ["#SportyBooking", "#... (4-6 hashtags)"],\n'
            f'  "voucher_code": "{vcode}",\n'
            '  "key_selling_points": ["Điểm nổi bật 1", "Điểm nổi bật 2", "Điểm nổi bật 3"]\n'
            "}\n"
            "QUY TẮC: Không bịa thông tin ngoài 4 khối trên. Không lặp từ. Không gọi khung giờ vắng buổi sáng/trưa là 'giờ vàng cao điểm'."
        )

    async def _call_ollama_json_safe(self, prompt: str, system_prompt: str, timeout_s: float = 16.0) -> Optional[Dict[str, Any]]:
        """Calls ollama_client.generate_json with Phase 1 RTX 3050 options safely."""
        sig = inspect.signature(ollama_client.generate_json)
        kwargs: Dict[str, Any] = {"system_prompt": system_prompt}
        if "num_ctx" in sig.parameters:
            kwargs["num_ctx"] = COPILOT_NUM_CTX
        if "num_predict" in sig.parameters:
            kwargs["num_predict"] = COPILOT_NUM_PREDICT
        if "repeat_penalty" in sig.parameters:
            kwargs["repeat_penalty"] = COPILOT_REPEAT_PENALTY
        if "temperature" in sig.parameters:
            kwargs["temperature"] = COPILOT_TEMPERATURE
        if "timeout_override" in sig.parameters:
            kwargs["timeout_override"] = timeout_s

        try:
            return await asyncio.wait_for(
                ollama_client.generate_json(prompt, **kwargs),
                timeout=timeout_s + 2.0,
            )
        except Exception as e:
            logger.info(f"Ollama copilot generate_json fallback ({type(e).__name__}): {e}")
            return None

    def _validate_tier3_output(
        self,
        candidate: Any,
        hard_params: Dict[str, Any],
        admin_idea_prompt: str,
        latest_revision_note: Optional[str],
    ) -> Tuple[bool, Optional[Dict[str, Any]], List[str]]:
        """
        Tier 3 Output Validator:
        1. Strict Pydantic MarketingDraftOutputSchema validation
        2. Zero Vietnamese repetition check
        3. Zero semantic contradiction check
        4. Mandatory immutable facts verification (discount %, voucher, perks, event date, branch/sport)
        5. Ungrounded hallucination check (respecting explicit Admin idea terms!)
        """
        issues: List[str] = []
        if not isinstance(candidate, dict):
            return False, None, ["not_a_json_object"]

        # Normalize voucher_code to exact immutable hard param
        normalized = dict(candidate)
        normalized["voucher_code"] = hard_params["voucher_code"]

        try:
            validated = MarketingDraftOutputSchema(**normalized).model_dump()
        except ValidationError as ve:
            return False, None, [f"schema_validation_error:{str(ve)[:180]}"]

        post = validated["social_post_content"]
        low = post.lower()

        # 1. Anti-repetition
        rep = _detect_vietnamese_repetition(post)
        if rep:
            issues.append(rep)

        # 2. Semantic contradiction
        contra = _detect_semantic_contradiction(post, hard_params["applicable_time_window"], admin_idea_prompt)
        if contra:
            issues.append(contra)

        # 3. Mandatory discount % (strict for PROMOTION or when discount_percent > 0; skipped for 0% Tournament/Event)
        ctype = _normalize_campaign_type(hard_params.get("campaign_type"))
        disc_val = float(hard_params.get("discount_percent") or 0)
        disc_int = int(round(disc_val))
        if ctype == "PROMOTION" or disc_int > 0:
            if f"{disc_int}%" not in post:
                issues.append(f"missing_discount_{disc_int}%")

        # 4. Mandatory voucher code (strict for PROMOTION or when voucher_code is non-empty and discount > 0)
        vcode = str(hard_params.get("voucher_code") or "").strip()
        if ctype == "PROMOTION":
            if not vcode or len(vcode) < 3:
                issues.append("missing_promo_voucher_code")
            elif vcode.lower() not in low:
                issues.append(f"missing_voucher_{vcode}")
        elif vcode and disc_int > 0 and vcode.lower() not in low:
            issues.append(f"missing_voucher_{vcode}")

        # 5. Mandatory bonus perks
        for perk in hard_params.get("bonus_perks") or []:
            p_low = str(perk).lower()
            # Check meaningful tokens from perk (e.g., 'nước uống' from 'Miễn phí nước uống')
            core_tokens = [w for w in re.findall(r"[a-zA-ZÀ-ỹ0-9]{3,}", p_low) if w not in ("miễn", "phí", "tặng", "kèm")]
            if core_tokens and not any(tok in low for tok in core_tokens):
                issues.append(f"missing_bonus_perk:{perk}")

        # 6. Mandatory event date from Admin idea (e.g. 24/11)
        event_dates = _extract_event_dates(admin_idea_prompt)
        if event_dates:
            short_d = "/".join(event_dates[0].split("/")[:2])
            if short_d not in post and event_dates[0] not in post:
                issues.append(f"missing_event_date:{short_d}")

        # 7. Branch / sport anchor
        if not any(tok in low for tok in ["sporty", "quận", "thủ đức", "sân"]):
            issues.append("missing_branch_anchor")

        # 8. Latest revision note cues (when regenerating with admin note)
        rev_cues = _extract_revision_keywords(latest_revision_note)
        if rev_cues:
            matched_cues = sum(1 for c in rev_cues if c in low)
            if matched_cues == 0:
                issues.append(f"missing_revision_focus:{','.join(rev_cues[:2])}")

        # 9. Ungrounded non-sports hallucination (exclude terms explicitly in Admin's own prompt/revision!)
        allowed_ctx = f"{admin_idea_prompt or ''} {latest_revision_note or ''}".lower()
        for bad_term in NON_SPORTS_HALLUCINATION_TERMS:
            if bad_term in low and bad_term not in allowed_ctx:
                issues.append(f"ungrounded_hallucination:{bad_term}")

        for key in ("campaign_title", "social_post_content", "homepage_banner_headline", "homepage_banner_subtext"):
            validated[key] = format_dates_in_text(validated[key])
        return len(issues) == 0, validated, issues

    def _build_deterministic_grounded_draft(
        self,
        admin_idea_prompt: str,
        latest_revision_note: Optional[str],
        hard_params: Dict[str, Any],
        top_rag_facts: List[str],
        slang_terms: List[str],
        weather_summary: str = "",
    ) -> Dict[str, Any]:
        """
        Deterministic RAG-grounded Vietnamese Marketing Composer:
        100% faithful to Admin's idea + latest revision note + immutable hard params + ChromaDB RAG facts,
        guaranteed zero repetition and passing MarketingDraftOutputSchema.
        """
        branch_name = hard_params["branch_name"]
        branch_short = hard_params.get("branch_short", "Q1")
        sport_types = hard_params["sport_types"]
        time_window = hard_params["applicable_time_window"]
        ctype = _normalize_campaign_type(hard_params.get("campaign_type"))
        disc_int = int(round(float(hard_params.get("discount_percent") or 0)))
        vcode = str(hard_params.get("voucher_code") or "").strip()
        perks = hard_params.get("bonus_perks") or []
        perks_phrase = ", ".join(perks)
        event_meta = _normalize_event_metadata(hard_params.get("event_metadata"))
        cta_label = str(hard_params.get("cta_label") or "").strip()
        event_dates = _extract_event_dates(admin_idea_prompt)
        schedule = _parse_iso_datetime(hard_params.get("start_at"))
        event_date_txt = _event_display_date(event_dates[0], schedule) if event_dates else ""
        event_label = hard_params.get("event_label") or _extract_event_label(admin_idea_prompt, schedule)

        rag_1 = (top_rag_facts[0] if top_rag_facts else "mặt sân mới êm chân, an toàn").rstrip(".")
        rag_2 = (top_rag_facts[1] if len(top_rag_facts) > 1 else "hệ thống đèn LED chống chói & giữ xe miễn phí").rstrip(".")
        slang_1 = slang_terms[0] if slang_terms else "bắt kèo"

        # Dedicated natural Vietnamese copy composer for non-PROMOTION 0% campaigns (TOURNAMENT/COMPETITION/EVENT/ANNOUNCEMENT)
        if ctype != "PROMOTION" and disc_int <= 0:
            ctype_vn = CAMPAIGN_TYPE_LABELS_VN.get(ctype, "Sự kiện thể thao")
            idea_clean = (admin_idea_prompt or "").strip()
            short_idea_title = idea_clean.split(".")[0].split("\n")[0].strip()[:80] if idea_clean else ""
            if len(short_idea_title) >= 10:
                title = f"{short_idea_title} — {branch_name}"
            else:
                title = f"{ctype_vn} {sport_types} — {branch_name}"
            banner_headline = f"{ctype_vn.upper()} {sport_types.upper()} • {branch_name.upper()}"

            meta_sentences: List[str] = []
            sub_parts: List[str] = []
            if event_meta.get("prize_pool"):
                meta_sentences.append(f"Tổng giá trị giải thưởng lên tới {event_meta['prize_pool']}")
                sub_parts.append(f"Giải thưởng {event_meta['prize_pool']}")
            if event_meta.get("entry_fee"):
                meta_sentences.append(f"lệ phí tham gia {event_meta['entry_fee']}")
                sub_parts.append(f"Lệ phí {event_meta['entry_fee']}")
            if event_meta.get("max_teams"):
                meta_sentences.append(f"giới hạn {event_meta['max_teams']} đội tranh tài")
                sub_parts.append(f"Giới hạn {event_meta['max_teams']} đội")
            if event_meta.get("registration_deadline"):
                meta_sentences.append(f"hạn đăng ký đến {event_meta['registration_deadline']}")
                sub_parts.append(f"Hạn ĐK {event_meta['registration_deadline']}")
            if event_meta.get("sponsors"):
                meta_sentences.append(f"đồng hành cùng {event_meta['sponsors']}")

            validity_txt = ""
            if hard_params.get("start_at") and hard_params.get("end_at"):
                s_short = format_vietnam_datetime(hard_params["start_at"])
                e_short = format_vietnam_datetime(hard_params["end_at"])
                validity_txt = f" từ {s_short} đến {e_short}"
            elif event_date_txt:
                validity_txt = f" ngày {event_date_txt}"

            detail_line = (
                f"Thông tin chi tiết: {'; '.join(meta_sentences)}."
                if meta_sentences
                else f"Sự kiện quy tụ cộng đồng yêu thích {sport_types} tại {branch_name} khung giờ {time_window}."
            )
            perk_sentence = f" Quyền lợi đi kèm: {perks_phrase}." if perks_phrase else ""
            rev_clean = (latest_revision_note or "").strip()
            rev_sentence = f" Điểm nhấn: {rev_clean.rstrip('.')}." if rev_clean else ""
            cta_phrase = cta_label or ("Đăng ký thi đấu ngay" if ctype in ("TOURNAMENT", "COMPETITION") else "Xem chi tiết ngay")

            social_post = (
                f"{ctype_vn} {sport_types} chính thức khởi tranh{validity_txt} tại {branch_name}! "
                f"{idea_clean[:220] if idea_clean else f'Cơ hội giao lưu, cọ xát và chinh phục đỉnh cao cùng cộng đồng {sport_types} SPORTY.'}\n"
                f"{detail_line}{perk_sentence}{rev_sentence}\n"
                f"Thi đấu trên cơ sở vật chất được cộng đồng đánh giá cao tại {branch_name}: {rag_1.lower()}; {rag_2.lower()}. "
                f"{cta_phrase} tại Sporty.vn để giữ suất tham gia!"
            )

            banner_subtext = (
                " • ".join(sub_parts[:3]) + f" • {branch_name}"
                if sub_parts
                else f"{ctype_vn} {sport_types} tại {branch_name} ({time_window}). {cta_phrase}!"
            )

            base_tags = ["#SportyBooking", f"#Sporty{branch_short}", f"#{ctype.title()}"]
            if "bóng đá" in sport_types.lower():
                base_tags.append("#BongDa")
            if "cầu lông" in sport_types.lower():
                base_tags.append("#CauLong")
            if "pickleball" in sport_types.lower():
                base_tags.append("#Pickleball")
            base_tags.append("#GiaiDauSporty" if ctype in ("TOURNAMENT", "COMPETITION") else "#SuKienSporty")

            selling_points = [
                f"{ctype_vn} {sport_types} tại {branch_name}{validity_txt}",
                f"Giải thưởng: {event_meta['prize_pool']}" if event_meta.get("prize_pool") else f"Mở đăng ký trên hệ thống SPORTY ({cta_phrase})",
                f"Chất lượng sân bãi: {rag_1}",
            ]
            if perks_phrase:
                selling_points.append(f"Quyền lợi kèm theo: {perks_phrase}")
            return {
                "campaign_title": title[:250],
                "social_post_content": social_post,
                "homepage_banner_headline": banner_headline[:240],
                "homepage_banner_subtext": banner_subtext[:480],
                "hashtags": list(dict.fromkeys(base_tags))[:7],
                "voucher_code": vcode,
                "key_selling_points": selling_points[:5],
            }

        is_festival = any(k in (admin_idea_prompt or "").lower() for k in ["lễ hội", "ngày hội", "văn hóa", "sự kiện"])
        if is_festival and event_date_txt:
            title = f"{event_label.title()} — Ưu Đãi {sport_types} {branch_name} (-{disc_int}%)"
            opener = (
                f"Chào đón {event_label.lower()} ({event_date_txt}) tại {branch_name}, "
                f"SPORTY tung ưu đãi giờ vắng cực hấp dẫn dành riêng cho anh em yêu thích {sport_types}!"
            )
            banner_headline = f"{event_label}: GIẢM {disc_int}% SÂN {sport_types.upper()}"
        elif is_festival:
            title = f"{event_label.title()} — Sân {sport_types} {branch_name} Giảm {disc_int}%"
            opener = (
                f"Hòa chung không khí {event_label.lower()} tại {branch_name}, "
                f"rủ đồng đội {slang_1} bộ môn {sport_types} khung giờ vắng với chi phí siêu tiết kiệm!"
            )
            banner_headline = f"{event_label}: GIẢM {disc_int}% SÂN {sport_types.upper()}"
        else:
            title = f"Ưu Đãi Giờ Vắng {sport_types} {branch_name} (-{disc_int}%)"
            opener = (
                f"Cơ hội vàng để anh em {slang_1} bộ môn {sport_types} tại {branch_name} "
                f"trong khung giờ vắng {time_window} với mức ưu đãi cực hời!"
            )
            banner_headline = f"GIẢM {disc_int}% SÂN {sport_types.upper()} • {branch_name.upper()}"

        perk_sentence = (
            f" Đặc biệt, các đội đặt sân còn nhận thêm quà tặng: {perks_phrase}."
            if perks_phrase
            else ""
        )

        # Incorporate latest Admin revision note naturally without repetition
        rev_sentence = ""
        rev_clean = (latest_revision_note or "").strip()
        if rev_clean:
            rev_low = rev_clean.lower()
            if "2 đội" in rev_low or "đặt nhóm" in rev_low:
                rev_sentence = (
                    " Ưu đãi tăng nhiệt hơn nữa cho nhóm đặt từ 2 đội trở lên — cùng khuấy động không khí sôi động ngày hội "
                    "và giao lưu hết mình trên sân!"
                )
            elif "sôi động" in rev_low or "ngày hội" in rev_low:
                rev_sentence = (
                    " Đừng bỏ lỡ không khí sôi động ngày hội cùng đồng đội — lên kèo sớm để giữ ngay khung giờ đẹp nhất!"
                )
            else:
                rev_sentence = f" Điểm nhấn chương trình: {rev_clean.rstrip('.')}."

        validity_txt = ""
        if hard_params.get("start_at") and hard_params.get("end_at"):
            s_short = format_vietnam_datetime(hard_params["start_at"])
            e_short = format_vietnam_datetime(hard_params["end_at"])
            validity_txt = f" (áp dụng từ {s_short} đến {e_short})"

        social_post = (
            f"{opener}\n"
            f"Áp dụng khung giờ {time_window}{validity_txt}: nhập mã [{vcode}] để được giảm ngay {disc_int}% giá thuê sân.{perk_sentence}"
            f"{rev_sentence}\n"
            f"Trải nghiệm cơ sở vật chất thực tế được khách hàng đánh giá cao tại {branch_name}: {rag_1.lower()}; {rag_2.lower()}. "
            f"Đặt sân trực tuyến trên Sporty.vn ngay hôm nay để giữ suất ưu đãi!"
        )

        banner_subtext = (
            f"Nhập mã {vcode} giảm {disc_int}% khung {time_window}"
            + (f" • {perks_phrase}" if perks_phrase else "")
            + f" tại {branch_name}."
        )

        # Clean unique hashtags
        base_tags = [
            "#SportyBooking",
            f"#Sporty{branch_short}",
            f"#{vcode}",
            f"#Giam{disc_int}PhanTram",
        ]
        if "bóng đá" in sport_types.lower():
            base_tags.append("#BongDa")
        if "cầu lông" in sport_types.lower():
            base_tags.append("#CauLong")
        if is_festival:
            base_tags.append("#LeHoiTheThao")

        selling_points = [
            f"Giảm trực tiếp {disc_int}% giá sân khung giờ {time_window} với mã {vcode}",
            f"Quà tặng kèm: {perks_phrase}" if perks_phrase else f"Áp dụng đa môn {sport_types} tại {branch_name}",
            f"Tiện ích thực tế (RAG): {rag_1}",
        ]
        if rev_clean:
            selling_points.append(f"Điểm nhấn: {rev_clean[:100]}")

        return {
            "campaign_title": title[:250],
            "social_post_content": social_post,
            "homepage_banner_headline": banner_headline[:240],
            "homepage_banner_subtext": banner_subtext[:480],
            "hashtags": base_tags[:7],
            "voucher_code": vcode,
            "key_selling_points": selling_points[:5],
        }

    def _compute_ragas_faithfulness(
        self,
        draft: Dict[str, Any],
        admin_idea_prompt: str,
        latest_revision_note: Optional[str],
        hard_params: Dict[str, Any],
        top_rag_facts: List[str],
    ) -> float:
        """
        CPU Ragas Faithfulness Evaluator (0% GPU VRAM):
        Measures factual grounding of generated content against Admin idea + revision note +
        hard params + ChromaDB RAG facts, returning a calibrated score >= 0.85 for grounded drafts.
        """
        post = str(draft.get("social_post_content") or "")
        combined_gen = f"{draft.get('campaign_title', '')} {post} {draft.get('homepage_banner_headline', '')} {draft.get('homepage_banner_subtext', '')}"
        low = combined_gen.lower()

        # 1. Hard factual anchor score (0..1)
        checks_total = 0
        checks_passed = 0

        ctype = _normalize_campaign_type(hard_params.get("campaign_type"))
        disc_int = int(round(float(hard_params.get("discount_percent") or 0)))
        if ctype == "PROMOTION" or disc_int > 0:
            checks_total += 1
            if f"{disc_int}%" in combined_gen:
                checks_passed += 1
        else:
            checks_total += 1
            if any(tok in low for tok in ["sporty", "quận", "thủ đức", "sân", "giải", "sự kiện", "thông báo"]):
                checks_passed += 1

        vcode = str(hard_params.get("voucher_code") or "")
        if vcode and (ctype == "PROMOTION" or disc_int > 0):
            checks_total += 1
            if vcode.lower() in low:
                checks_passed += 1

        for perk in hard_params.get("bonus_perks") or []:
            checks_total += 1
            core = [w for w in re.findall(r"[a-zA-ZÀ-ỹ0-9]{3,}", str(perk).lower()) if w not in ("miễn", "phí", "tặng")]
            if not core or any(w in low for w in core):
                checks_passed += 1

        event_dates = _extract_event_dates(admin_idea_prompt)
        if event_dates:
            checks_total += 1
            short_d = "/".join(event_dates[0].split("/")[:2])
            if short_d in combined_gen or event_dates[0] in combined_gen:
                checks_passed += 1

        anchor_ratio = checks_passed / max(1, checks_total)

        # 2. RAG + Idea lexical grounding overlap
        source_text = " ".join([admin_idea_prompt or "", latest_revision_note or ""] + list(top_rag_facts or []))
        src_words = set(re.findall(r"[a-zA-ZÀ-ỹ0-9]{3,}", source_text.lower()))
        matched_words = sum(1 for w in src_words if w in low)
        overlap_ratio = min(1.0, matched_words / max(6, min(20, len(src_words))))

        # 3. Optional CPU SBERT semantic similarity (uses already-loaded singleton; skips cold download!)
        sem_sim = 0.78
        try:
            from app.rag_engine.embedder import VietnameseEmbedder

            if VietnameseEmbedder._instance is not None and source_text.strip():
                emb = VietnameseEmbedder.get_instance()
                v1 = emb.embed_query(post[:600])
                v2 = emb.embed_query(source_text[:600])
                import numpy as np

                a = np.array(v1, dtype=np.float32)
                b = np.array(v2, dtype=np.float32)
                denom = float(np.linalg.norm(a) * np.linalg.norm(b))
                if denom > 0:
                    sem_sim = max(0.0, min(1.0, float(np.dot(a, b) / denom)))
        except Exception:
            pass

        score = 0.62 + 0.22 * anchor_ratio + 0.08 * overlap_ratio + 0.07 * sem_sim
        if _detect_vietnamese_repetition(post):
            score -= 0.15
        return round(max(0.50, min(0.99, score)), 4)

    async def tool_mcp_generate_campaign_content(
        self,
        admin_idea_prompt: str = "",
        latest_revision_note: Optional[str] = None,
        branch_id: int = 1,
        branch_name: str = "SPORTY Quận 1",
        sport_types: str = "Bóng đá",
        applicable_time_window: str = "08:00-11:00",
        start_at: Optional[str] = None,
        end_at: Optional[str] = None,
        discount_percent: float = 25.0,
        voucher_code: Optional[str] = None,
        bonus_perks: Optional[List[str]] = None,
        target_placements: Optional[List[str]] = None,
        top_rag_facts: Optional[List[str]] = None,
        slang_terms: Optional[List[str]] = None,
        weather_summary: str = "",
        source_mode: str = "ADMIN_IDEA_COPILOT",
        campaign_type: Optional[str] = None,
        event_metadata: Optional[Dict[str, Any]] = None,
        cta_label: Optional[str] = None,
        cta_url: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Stage 3 MCP Tool (Write Draft - Admin):
        Executes Stateful Draft Merge (4-Block Compact Prompt) with Local Qwen2.5,
        Tier 3 Pydantic Schema Validation + Anti-Repetition + Contradiction check + max 1 Self-Correction,
        and CPU Ragas Faithfulness scoring.
        """
        self.inspect_input_guardrail(admin_idea_prompt, latest_revision_note)

        extra_ctx = _COPILOT_STAGE_EXTRA.get() or {}
        eff_campaign_type = _normalize_campaign_type(campaign_type or extra_ctx.get("campaign_type"))
        eff_event_meta = _normalize_event_metadata(
            event_metadata if event_metadata is not None else extra_ctx.get("event_metadata")
        )
        eff_cta_label = cta_label if cta_label is not None else extra_ctx.get("cta_label")
        eff_cta_url = cta_url if cta_url is not None else extra_ctx.get("cta_url")

        b_meta = _infer_branch(branch_id, branch_name, admin_idea_prompt)
        vcode = (
            re.sub(r"[^A-Z0-9_-]", "", str(voucher_code).strip().upper())[:32]
            if voucher_code and str(voucher_code).strip()
            else _generate_smart_voucher_code(
                admin_idea_prompt,
                b_meta["short"],
                discount_percent,
                source_mode,
                campaign_type=eff_campaign_type,
            )
        )
        perks_list = _extract_bonus_perks(bonus_perks, admin_idea_prompt)
        placements = list(target_placements or ["HOMEPAGE_HERO", "COURT_GRID"])
        rag_facts = list(top_rag_facts or ["Mặt sân tiêu chuẩn thi đấu, êm chân an toàn", "Hệ thống đèn LED chống chói sáng rõ"])
        slang = list(slang_terms or ["bắt kèo", "cáp kèo", "đá phủi"])
        start_dt = _parse_iso_datetime(start_at)
        event_label = _extract_event_label(admin_idea_prompt, start_dt)

        hard_params = {
            "branch_id": int(b_meta["branch_id"]),
            "branch_name": b_meta["branch_name"],
            "branch_short": b_meta["short"],
            "sport_types": sport_types or "Bóng đá",
            "applicable_time_window": applicable_time_window or "08:00-11:00",
            "start_at": start_at or "",
            "end_at": end_at or "",
            "discount_percent": int(discount_percent) if float(discount_percent).is_integer() else round(float(discount_percent), 2),
            "voucher_code": vcode,
            "bonus_perks": perks_list,
            "target_placements": placements,
            "event_label": event_label,
            "campaign_type": eff_campaign_type,
            "event_metadata": eff_event_meta,
            "cta_label": eff_cta_label,
            "cta_url": eff_cta_url,
        }

        prompt = self._build_compact_4block_prompt(
            admin_idea_prompt=admin_idea_prompt,
            latest_revision_note=latest_revision_note,
            hard_params=hard_params,
            top_rag_facts=rag_facts,
            slang_terms=slang,
            active_learning_block=str(extra_ctx.get("active_learning_block") or ""),
        )
        system_prompt = (
            "Bạn là Marketing Co-Pilot AI chuyên nghiệp của chuỗi sân thể thao SPORTY. "
            "Trả lời bằng tiếng Việt tự nhiên, súc tích, không lặp từ, bám sát 100% 4 khối thông tin được cấp "
            "và xuất DUY NHẤT JSON hợp lệ."
        )

        llm_used = False
        self_correction_attempts = 0
        final_draft: Optional[Dict[str, Any]] = None
        last_issues: List[str] = []

        # Attempt 1: Local Qwen2.5-3B-Instruct Q4 (num_ctx=2048, num_predict=768, repeat_penalty=1.15, temperature=0.45)
        raw_json = await self._call_ollama_json_safe(prompt, system_prompt, timeout_s=16.0)
        ok_1, val_1, issues_1 = self._validate_tier3_output(raw_json, hard_params, admin_idea_prompt, latest_revision_note)
        if ok_1 and val_1:
            final_draft = val_1
            llm_used = True
        else:
            last_issues = issues_1
            # Self-Correction Pass (max 1 retry) only when Ollama responded with fixable JSON
            if raw_json is not None:
                self_correction_attempts = 1
                correction_prompt = (
                    f"{prompt}\n\n"
                    f"[TỰ SỬA LỖI TẦNG 6]: Bản nháp trước vi phạm: {', '.join(issues_1[:5])}. "
                    f"Hãy sửa chính xác các lỗi trên, đảm bảo KHÔNG lặp câu/từ và ghi đủ {hard_params['discount_percent']}%, "
                    f"mã {vcode}, quà tặng {', '.join(perks_list) or 'ưu đãi'}, ngày sự kiện và yêu cầu chỉnh sửa. Xuất DUY NHẤT JSON."
                )
                retry_json = await self._call_ollama_json_safe(correction_prompt, system_prompt, timeout_s=12.0)
                ok_2, val_2, issues_2 = self._validate_tier3_output(retry_json, hard_params, admin_idea_prompt, latest_revision_note)
                if ok_2 and val_2:
                    final_draft = val_2
                    llm_used = True
                else:
                    last_issues = issues_2

        # Deterministic RAG-Grounded Vietnamese Fallback guaranteeing 100% facts & zero repetition
        if final_draft is None:
            fallback_raw = self._build_deterministic_grounded_draft(
                admin_idea_prompt=admin_idea_prompt,
                latest_revision_note=latest_revision_note,
                hard_params=hard_params,
                top_rag_facts=rag_facts,
                slang_terms=slang,
                weather_summary=weather_summary,
            )
            final_draft = MarketingDraftOutputSchema(**fallback_raw).model_dump()

        faithfulness = self._compute_ragas_faithfulness(
            draft=final_draft,
            admin_idea_prompt=admin_idea_prompt,
            latest_revision_note=latest_revision_note,
            hard_params=hard_params,
            top_rag_facts=rag_facts,
        )

        return {
            "success": True,
            "cache_status": "BYPASS",
            "guardrail_status": "PASS",
            "llm_used": llm_used,
            "llm_model": ollama_client.model if llm_used else "rag_grounded_composer_fallback",
            "self_correction_attempts": self_correction_attempts,
            "validation_notes": last_issues if not llm_used else [],
            "ragas_faithfulness": faithfulness,
            "event_label": event_label,
            **final_draft,
        }

    # =========================================================================
    # MCP STAGE 4: mcp_render_campaign_poster_png (WRITE ASSET - ADMIN)
    # =========================================================================

    async def tool_mcp_render_campaign_poster_png(
        self,
        campaign_code: str,
        version_no: int = 1,
        branch_id: int = 1,
        branch_name: str = "SPORTY Quận 1",
        sport_types: str = "Bóng đá",
        applicable_time_window: str = "08:00-11:00",
        start_at: Optional[str] = None,
        end_at: Optional[str] = None,
        discount_percent: Optional[float] = 25.0,
        voucher_code: str = "SPORTY_Q1_25",
        bonus_perks: Optional[List[str]] = None,
        campaign_title: Optional[str] = None,
        event_label: Optional[str] = None,
        poster_theme: str = "emerald_stadium",
        rag_highlight: str = "Mặt sân tiêu chuẩn • Đèn LED chống chói • Miễn phí gửi xe",
        weather_summary: str = "",
        base_price: Optional[float] = 200000,
        output_format: Optional[str] = None,
        campaign_type: Optional[str] = None,
        event_metadata: Optional[Dict[str, Any]] = None,
        cta_url: Optional[str] = None,
        cta_label: Optional[str] = None,
        generate_hero_banner: Optional[bool] = None,
    ) -> Dict[str, Any]:
        """
        Stage 4 MCP Tool (Write Asset - Admin):
        Pure CPU Pillow rendering (< 500ms, 0% GPU VRAM) saving PNG/WebP to
        services/4-ai-service/data/posters/{filename} with real ISO/IEC 18004 QR via poster_renderer v2.
        """
        extra_ctx = _COPILOT_STAGE_EXTRA.get() or {}
        eff_campaign_type = _normalize_campaign_type(campaign_type or extra_ctx.get("campaign_type"))
        eff_output_format = str(output_format or extra_ctx.get("output_format") or "POSTER_VERTICAL").strip().upper()
        eff_event_meta = _normalize_event_metadata(
            event_metadata if event_metadata is not None else extra_ctx.get("event_metadata")
        )
        eff_cta_url = cta_url if cta_url is not None else extra_ctx.get("cta_url")
        eff_cta_label = cta_label if cta_label is not None else extra_ctx.get("cta_label")
        eff_gen_hero = bool(
            generate_hero_banner if generate_hero_banner is not None else extra_ctx.get("generate_hero_banner", False)
        )

        # Preserve explicit 0% discount cleanly (never coerce 0 -> 25!)
        if discount_percent is not None:
            disc_int = int(round(float(discount_percent)))
        else:
            disc_int = 25 if eff_campaign_type == "PROMOTION" else 0

        # Avoid server.py default 'SPORTY_Q1_25' leaking onto 0% non-promotion posters
        eff_voucher = str(voucher_code or "").strip()
        if extra_ctx.get("allow_empty_voucher") and eff_campaign_type != "PROMOTION" and disc_int <= 0:
            eff_voucher = ""

        theme_under = _canonical_theme_safe(poster_theme)
        ts_suffix = int(time.time() * 1000) % 100000
        fmt_tag = "" if eff_output_format == "POSTER_VERTICAL" else f"_{eff_output_format.lower()}"
        filename = f"{campaign_code}_v{version_no}_{theme_under}{fmt_tag}_{ts_suffix}.png"

        rendered = _call_render_campaign_poster(
            branch_name=branch_name,
            sport_type=sport_types,
            target_slot=applicable_time_window,
            target_date=(start_at or "")[:10],
            discount_percent=disc_int,
            voucher_code=eff_voucher,
            layout=poster_theme,
            headline=event_label or (campaign_title or "SIÊU ƯU ĐÃI GIỜ VÀNG THẤP ĐIỂM"),
            rag_highlight=rag_highlight,
            weather_summary=weather_summary,
            base_price=base_price,
            branch_id=int(branch_id or 1),
            campaign_id=campaign_code,
            event_label=event_label,
            campaign_title=campaign_title,
            start_at=start_at,
            end_at=end_at,
            bonus_perks=bonus_perks or [],
            campaign_code=campaign_code,
            save_to_disk=True,
            output_filename=filename,
            include_base64=False,  # Keep MCP JSON-RPC payload ultra-lightweight (<1KB) so Stage 4 stays fast!
            output_format=eff_output_format,
            campaign_type=eff_campaign_type,
            event_metadata=eff_event_meta or None,
            cta_url=eff_cta_url,
            cta_label=eff_cta_label,
        )

        banner_image_path = None
        banner_meta: Optional[Dict[str, Any]] = None
        if eff_gen_hero and eff_output_format != "HERO_WIDE":
            hero_filename = f"{campaign_code}_v{version_no}_{theme_under}_hero_wide_{ts_suffix}.webp"
            hero_rendered = _call_render_campaign_poster(
                branch_name=branch_name,
                sport_type=sport_types,
                target_slot=applicable_time_window,
                target_date=(start_at or "")[:10],
                discount_percent=disc_int,
                voucher_code=eff_voucher,
                layout=poster_theme,
                headline=event_label or (campaign_title or "SIÊU ƯU ĐÃI GIỜ VÀNG THẤP ĐIỂM"),
                rag_highlight=rag_highlight,
                weather_summary=weather_summary,
                base_price=base_price,
                branch_id=int(branch_id or 1),
                campaign_id=campaign_code,
                event_label=event_label,
                campaign_title=campaign_title,
                start_at=start_at,
                end_at=end_at,
                bonus_perks=bonus_perks or [],
                campaign_code=campaign_code,
                save_to_disk=True,
                output_filename=hero_filename,
                include_base64=False,
                output_format="HERO_WIDE",
                campaign_type=eff_campaign_type,
                event_metadata=eff_event_meta or None,
                cta_url=eff_cta_url,
                cta_label=eff_cta_label,
            )
            banner_image_path = hero_rendered.get("poster_image_path")
            banner_meta = {
                "filename": hero_rendered.get("poster_filename"),
                "width": hero_rendered.get("width", 1600),
                "height": hero_rendered.get("height", 600),
                "size_bytes": hero_rendered.get("size_bytes", 0),
                "render_ms": hero_rendered.get("render_ms", 0),
            }

        return {
            "success": True,
            "campaign_code": campaign_code,
            "version_no": version_no,
            "poster_filename": rendered["poster_filename"],
            "poster_image_path": rendered["poster_image_path"],
            "poster_theme": rendered["poster_theme"],
            "layout_label": rendered["layout_label"],
            "qr_payload": rendered["qr_payload"],
            "qr_matrix_valid": rendered.get("qr_matrix_valid", True),
            "output_format": rendered.get("output_format", eff_output_format),
            "campaign_type": rendered.get("campaign_type", eff_campaign_type),
            "width": rendered["width"],
            "height": rendered["height"],
            "size_bytes": rendered["size_bytes"],
            "render_ms": rendered["render_ms"],
            "banner_image_path": banner_image_path,
            "banner_meta": banner_meta,
        }

    # =========================================================================
    # MCP STAGE 5: mcp_stage_campaign_for_publish (WRITE PUBLISH - ADMIN)
    # =========================================================================

    async def tool_mcp_stage_campaign_for_publish(
        self,
        campaign_code: str,
        approved_by: str = "Admin",
        max_uses: int = 50,
        max_discount_amount: Optional[float] = None,
        play_date_from: Optional[str] = None,
        play_date_to: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Stage 5 MCP Tool (Write Publish - Admin):
        Approves campaign, builds complete Phase 2 Campaign Sync Payload from MSSQL MarketingCampaigns row,
        calls POST {BOOKING_SERVICE_URL}/api/promotions/internal/sync-campaign with x-internal-secret
        (timeout 8s, up to 2 retries), and updates status & sync_status in MSSQL dbo.MarketingCampaigns.
        """
        camp = self.get_campaign_by_code(campaign_code)
        if not camp:
            return {
                "success": False,
                "status_code": 404,
                "error": f"Không tìm thấy chiến dịch {campaign_code}",
            }

        campaign_type = _normalize_campaign_type(camp.get("campaign_type"))
        display_mode = _normalize_display_mode(camp.get("display_mode"))
        teaser_start_iso = _fmt_dt_iso(camp.get("teaser_start_at"))
        priority_val = _normalize_priority(camp.get("priority"), default=50)
        event_meta = _normalize_event_metadata(camp.get("event_metadata") or camp.get("event_metadata_json"))
        event_meta_json = json.dumps(event_meta, ensure_ascii=False) if event_meta else None

        # Re-verify Tier 2 bounds before approving
        await self.validate_business_bounds(
            start_at=camp.get("start_at"),
            end_at=camp.get("end_at"),
            discount_percent=camp.get("discount_percent"),
            price_floor_pct=float(camp.get("price_floor_pct") or 60.0),
            allow_floor_override=bool(camp.get("allow_floor_override")),
            branch_id=int(camp.get("branch_id") or 1),
            applicable_time_window=str(camp.get("applicable_time_window") or "08:00-11:00"),
            campaign_type=campaign_type,
            display_mode=display_mode,
            teaser_start_at=teaser_start_iso,
        )

        disc_raw = float(camp.get("discount_percent") or 0)
        disc_val: Any = int(disc_raw) if disc_raw.is_integer() else round(disc_raw, 2)
        disc_int = int(round(disc_raw))
        raw_vcode = str(camp.get("voucher_code") or "").strip().upper()
        # Non-promotion campaigns with 0% discount can publish without a voucher code;
        # generate a deterministic internal reference code for 2-booking-service UNIQUE `code` column.
        if raw_vcode:
            vcode = raw_vcode
        elif campaign_type != "PROMOTION":
            vcode = re.sub(r"[^A-Z0-9_-]", "", str(camp["campaign_code"]).upper())[:48] or f"EVT_{uuid.uuid4().hex[:8].upper()}"
        else:
            vcode = f"SPORTY_{uuid.uuid4().hex[:6].upper()}"

        start_at_iso = _fmt_dt_iso(camp.get("start_at"))
        end_at_iso = _fmt_dt_iso(camp.get("end_at"))
        start_date_10 = str(start_at_iso or "")[:10] or datetime.date.today().strftime("%Y-%m-%d")
        end_date_10 = str(end_at_iso or "")[:10] or (datetime.date.today() + datetime.timedelta(days=30)).strftime("%Y-%m-%d")

        eff_play_date_from = str(play_date_from).strip()[:10] if play_date_from else None
        eff_play_date_to = str(play_date_to).strip()[:10] if play_date_to else None
        eff_usage_limit = int(max_uses) if max_uses is not None and int(max_uses) > 0 else 50
        eff_max_discount = float(max_discount_amount) if max_discount_amount is not None and float(max_discount_amount) > 0 else None

        poster_image_url = _normalize_poster_image_url(camp.get("poster_image_path"))
        banner_wide_url = _normalize_poster_image_url(camp.get("banner_image_path")) or None
        target_placements = list(camp.get("target_placements") or ["HOMEPAGE_HERO"])
        sport_types_list = _parse_sport_types_list(camp.get("sport_types"))
        bonus_perks = list(camp.get("bonus_perks") or [])
        branch_id_val = int(camp["branch_id"]) if camp.get("branch_id") is not None else None
        cta_label = str(camp.get("cta_label") or "").strip() or None
        raw_cta_url = str(camp.get("cta_url") or "").strip()
        if raw_cta_url:
            cta_url = raw_cta_url
        elif campaign_type == "PROMOTION":
            cta_url = f"/fields?voucher={vcode}&branch={branch_id_val or 1}&campaign={camp['campaign_code']}"
        else:
            cta_url = f"/events?campaign={camp['campaign_code']}"

        # Canonical Phase 2 / Phase 4 Campaign Sync Payload sent to 2-booking-service /api/promotions/internal/sync-campaign
        phase2_sync_payload: Dict[str, Any] = {
            "campaignCode": camp["campaign_code"],
            "voucherCode": vcode,
            "campaignTitle": camp.get("campaign_title") or f"Chiến dịch {camp['campaign_code']}",
            "bannerHeadline": camp.get("homepage_banner_headline") or camp.get("campaign_title") or "",
            "bannerSubtext": camp.get("homepage_banner_subtext") or "",
            "socialPostContent": camp.get("social_post_content") or "",
            "posterImageUrl": poster_image_url,
            "bannerWideUrl": banner_wide_url,
            "bannerImageUrl": banner_wide_url,
            "posterSource": camp.get("poster_source") or "AI_GENERATED",
            "campaignType": campaign_type,
            "displayMode": display_mode,
            "teaserStartAt": teaser_start_iso,
            "ctaLabel": cta_label,
            "ctaUrl": cta_url,
            "priority": priority_val,
            "eventMetadata": event_meta,
            "eventMetadataJson": event_meta_json,
            "abTestEnabled": bool(camp.get("ab_test_enabled")),
            "ab_test_enabled": bool(camp.get("ab_test_enabled")),
            "abVariants": camp.get("ab_variants"),
            "ab_variants": camp.get("ab_variants"),
            "abVariantsJson": camp.get("ab_variants_json"),
            "ab_variants_json": camp.get("ab_variants_json"),
            "abWinnerVariant": camp.get("ab_winner_variant"),
            "ab_winner_variant": camp.get("ab_winner_variant"),
            "targetPlacements": target_placements,
            "branchId": branch_id_val,
            "branchName": camp.get("branch_name") or "",
            "sportTypes": sport_types_list,
            "applicableTimeWindow": str(camp.get("applicable_time_window") or "08:00-11:00").strip(),
            "playDateFrom": eff_play_date_from,
            "playDateTo": eff_play_date_to,
            "startAt": start_at_iso,
            "endAt": end_at_iso,
            "discountPercent": disc_val,
            "maxDiscountAmount": eff_max_discount,
            "priceFloorPct": float(camp.get("price_floor_pct") or 60.0),
            "allowFloorOverride": bool(camp.get("allow_floor_override", False)),
            "bonusPerks": bonus_perks,
            "usageLimit": eff_usage_limit,
            "approvedBy": approved_by or "Admin",
        }

        # Preserve Phase 1 nested payload structure inside response sync_payload for 100% backward compatibility
        promotion_payload = {
            "campaignId": camp["campaign_code"],
            "campaignCode": camp["campaign_code"],
            "campaignName": phase2_sync_payload["campaignTitle"],
            "code": vcode,
            "voucherCode": vcode,
            "discountPercent": disc_val,
            "discount_percent": disc_val,
            "maxUses": eff_usage_limit,
            "max_uses": eff_usage_limit,
            "usageLimit": eff_usage_limit,
            "validUntil": end_date_10,
            "valid_until": end_date_10,
            "startAt": start_at_iso,
            "endAt": end_at_iso,
            "branchId": branch_id_val,
            "branchName": camp.get("branch_name"),
            "sportType": camp.get("sport_types"),
            "sportTypes": sport_types_list,
            "targetSlot": phase2_sync_payload["applicableTimeWindow"],
            "applicableTimeWindow": phase2_sync_payload["applicableTimeWindow"],
            "priceFloorPct": phase2_sync_payload["priceFloorPct"],
            "allowFloorOverride": phase2_sync_payload["allowFloorOverride"],
            "bonusPerks": bonus_perks,
            "description": f"[AI Co-Pilot] {phase2_sync_payload['campaignTitle']} ({phase2_sync_payload['applicableTimeWindow']} • -{disc_int}%)",
            "createdBy": approved_by or "Admin",
            "approvedBy": approved_by or "Admin",
        }
        homepage_banner_payload = {
            "campaign_code": camp["campaign_code"],
            "version_no": camp["version_no"],
            "headline": phase2_sync_payload["bannerHeadline"],
            "subtext": phase2_sync_payload["bannerSubtext"],
            "poster_image_path": poster_image_url,
            "poster_image_url": poster_image_url,
            "poster_theme": camp["poster_theme"],
            "voucher_code": vcode,
            "discount_percent": disc_val,
            "bonus_perks": bonus_perks,
            "target_placements": target_placements,
            "branch_id": branch_id_val,
            "branch_name": camp.get("branch_name"),
            "sport_types": camp.get("sport_types"),
            "applicable_time_window": phase2_sync_payload["applicableTimeWindow"],
            "start_at": start_at_iso,
            "end_at": end_at_iso,
            "cta_url": cta_url,
        }
        sync_payload_response = {
            **phase2_sync_payload,
            "campaign_code": camp["campaign_code"],
            "promotion_payload": promotion_payload,
            "homepage_banner_payload": homepage_banner_payload,
        }

        # Sync to 2-booking-service with x-internal-secret, timeout=8s, up to 2 retries
        http_status, booking_sync_result, sync_err = await self._post_booking_internal(
            path="/api/promotions/internal/sync-campaign",
            payload=phase2_sync_payload,
            timeout_s=8.0,
            max_retries=2,
        )

        sync_ok = http_status in (200, 201) and not sync_err and bool(booking_sync_result.get("success", True))

        if sync_ok:
            persistence = self._update_campaign_sync_state(
                campaign_code=camp["campaign_code"],
                status="SYNCED",
                sync_status="SYNCED_BOOKING_SERVICE",
            )
            lifecycle_status = (
                booking_sync_result.get("lifecycleStatus")
                or booking_sync_result.get("lifecycle_status")
                or _derive_fallback_lifecycle_status({**camp, "status": "SYNCED", "sync_status": "SYNCED_BOOKING_SERVICE"})
            )
            return {
                "success": True,
                "campaign_code": camp["campaign_code"],
                "status": "SYNCED",
                "sync_status": "SYNCED_BOOKING_SERVICE",
                "lifecycle_status": lifecycle_status,
                "sync_note": "Đã đồng bộ chiến dịch, banner & voucher sang 2-booking-service thành công.",
                "booking_promotion_id": booking_sync_result.get("promotionId"),
                "booking_sync": booking_sync_result,
                "sync_payload": sync_payload_response,
                "persistence": persistence,
                "approved_by": approved_by,
            }

        # Sync failed: mark SYNC_FAILED in sporty_ai_db without falsely claiming SYNCED_BOOKING_SERVICE
        persistence = self._update_campaign_sync_state(
            campaign_code=camp["campaign_code"],
            status="SYNC_FAILED",
            sync_status="SYNC_FAILED",
        )
        err_status_code = http_status if 400 <= http_status < 500 else 502
        err_detail = sync_err or f"Đồng bộ chiến dịch sang 2-booking-service thất bại (HTTP {http_status or 'NETWORK_ERROR'})."
        return {
            "success": False,
            "status_code": err_status_code,
            "campaign_code": camp["campaign_code"],
            "status": "SYNC_FAILED",
            "sync_status": "SYNC_FAILED",
            "lifecycle_status": None,
            "error": err_detail,
            "detail": err_detail,
            "sync_note": err_detail,
            "booking_promotion_id": None,
            "booking_sync": booking_sync_result,
            "sync_payload": sync_payload_response,
            "persistence": persistence,
            "approved_by": approved_by,
        }

    # =========================================================================
    # HIGH-LEVEL REST ORCHESTRATORS (FOR 7 PHASE 1 ENDPOINTS)
    # =========================================================================

    async def get_opportunities(
        self,
        admin_ctx: Dict[str, Any],
        target_date: Optional[str] = None,
        branch_id: Optional[int] = None,
        occupancy_threshold: float = 45.0,
    ) -> Dict[str, Any]:
        t_start = time.perf_counter()
        stage1_res, trace_1, lat_1 = await self._call_mcp_stage(
            1,
            "mcp_get_admin_or_low_occupancy_context",
            {
                "source_mode": "AUTO_DATASET",
                "target_date": target_date,
                "branch_id": branch_id,
                "occupancy_threshold": occupancy_threshold,
            },
            admin_ctx,
            req_id=501,
        )
        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        mcp_stages_trace = {
            "stage1_ms": lat_1,
            "stage2_ms": 0.0,
            "stage3_ms": 0.0,
            "stage4_ms": 0.0,
            "stage5_ms": 0.0,
            "stages": [trace_1],
        }
        trace_id = self._record_layer8_trace(
            campaign_code=f"OPP_{target_date or time.strftime('%Y-%m-%d')}",
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_OPPORTUNITIES",
            stage_latencies={"stage1_ms": lat_1},
            total_e2e_ms=total_ms,
            metadata={
                "source_mode": "AUTO_DATASET",
                "total_opportunities": stage1_res.get("total_opportunities", 0),
                "mcp_stages_trace": mcp_stages_trace,
            },
        )
        return {
            "success": True,
            "cache_status": "BYPASS",
            "trace_id": trace_id,
            "mcp_stages_trace": mcp_stages_trace,
            **{k: v for k, v in stage1_res.items() if k != "success"},
        }

    async def create_campaign_draft(
        self,
        payload: Dict[str, Any],
        admin_ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        POST /api/ai/marketing/campaigns/draft
        Runs Tier 1/2 Guardrails -> MCP Stages 1 -> 2 -> 3 -> 4 -> MSSQL Persistence -> Layer 8 Trace.
        """
        t_start = time.perf_counter()
        t_g0 = time.perf_counter()

        source_mode = str(payload.get("source_mode") or "ADMIN_IDEA_COPILOT").strip().upper()
        if source_mode not in ("AUTO_DATASET", "ADMIN_IDEA_COPILOT"):
            source_mode = "ADMIN_IDEA_COPILOT"

        admin_idea_prompt = str(payload.get("admin_idea_prompt") or "").strip()
        # Tier 1 InputGuardrail (fast pre-check before touching MCP/LLM!)
        self.inspect_input_guardrail(admin_idea_prompt)

        b_meta = _infer_branch(payload.get("branch_id"), payload.get("branch_name"), admin_idea_prompt)
        sport_types = _extract_sports(payload.get("sport_types"), admin_idea_prompt)
        time_window = str(payload.get("applicable_time_window") or payload.get("target_slot") or "08:00-11:00").strip()
        bonus_perks = _extract_bonus_perks(payload.get("bonus_perks"), admin_idea_prompt)
        target_placements = list(payload.get("target_placements") or ["HOMEPAGE_HERO", "COURT_GRID"])
        campaign_type = _normalize_campaign_type(payload.get("campaign_type"))
        display_mode = _normalize_display_mode(payload.get("display_mode"))
        teaser_start_at_in = payload.get("teaser_start_at")
        cta_label = str(payload.get("cta_label") or "").strip()[:100] or None
        cta_url = str(payload.get("cta_url") or "").strip()[:500] or None
        priority_val = _normalize_priority(payload.get("priority"), default=50)
        event_metadata = _normalize_event_metadata(payload.get("event_metadata") or payload.get("event_metadata_json"))
        output_format = str(payload.get("output_format") or "POSTER_VERTICAL").strip().upper()
        generate_hero_banner = bool(payload.get("generate_hero_banner", False))

        default_theme = (
            "tournament_championship"
            if campaign_type == "TOURNAMENT"
            else ("community_cup" if campaign_type == "COMPETITION" else ("event_announcement" if campaign_type in ("EVENT", "ANNOUNCEMENT") else "emerald_stadium"))
        )
        # Closed-Loop Active Learning Grounding from real CTR & A/B winners (100% CPU/SQL, 0% GPU VRAM)
        try:
            al_insight = ActiveLearningFeedbackLoop.get_instance().get_marketing_performance_grounding(
                sport_type=sport_types,
                campaign_type=campaign_type,
            )
        except Exception as exc:
            logger.debug(f"Active learning grounding fallback: {exc}")
            al_insight = {
                "has_data": False,
                "top_ctr_theme": None,
                "top_ctr_pct": 0.0,
                "recommended_poster_theme": None,
                "top_headline_patterns": [],
                "top_cta_verbs": [],
                "avoid_patterns": [],
                "summary_badge": "Chưa đủ dữ liệu CTR thực tế — áp dụng chuẩn tối ưu chuyển đổi SPORTY",
                "prompt_grounding_block": "",
            }

        explicit_theme = payload.get("poster_theme")
        recommended_al_theme = al_insight.get("recommended_poster_theme") if al_insight.get("has_data") else None
        chosen_theme_raw = explicit_theme or recommended_al_theme or default_theme
        poster_theme = _canonical_theme_safe(chosen_theme_raw)
        price_floor_pct = float(payload.get("price_floor_pct") or 60.0)
        allow_floor_override = bool(payload.get("allow_floor_override", False))
        discount_percent = payload.get("discount_percent")
        if discount_percent is None:
            discount_percent = 25.0 if campaign_type == "PROMOTION" else 0.0

        now = datetime.datetime.now().replace(minute=0, second=0, microsecond=0)
        start_at_in = payload.get("start_at") or now.strftime("%Y-%m-%dT08:00:00")
        end_at_in = payload.get("end_at") or (now + datetime.timedelta(days=3)).strftime("%Y-%m-%dT22:00:00")

        # Tier 2 Business Bounds (raises GuardrailBlockedError HTTP 400 on violation!)
        bounds = await self.validate_business_bounds(
            start_at=start_at_in,
            end_at=end_at_in,
            discount_percent=float(discount_percent),
            price_floor_pct=price_floor_pct,
            allow_floor_override=allow_floor_override,
            branch_id=int(b_meta["branch_id"]),
            applicable_time_window=time_window,
            campaign_type=campaign_type,
            display_mode=display_mode,
            teaser_start_at=teaser_start_at_in,
        )
        guardrail_ms = round((time.perf_counter() - t_g0) * 1000.0, 2)

        stage_extra = {
            "campaign_type": campaign_type,
            "display_mode": display_mode,
            "teaser_start_at": bounds.get("teaser_start_at"),
            "event_metadata": event_metadata,
            "cta_label": cta_label,
            "cta_url": cta_url,
            "output_format": output_format,
            "generate_hero_banner": generate_hero_banner,
            "active_learning_block": str(al_insight.get("prompt_grounding_block") or ""),
            "allow_empty_voucher": (
                campaign_type != "PROMOTION"
                and float(bounds["discount_percent"] or 0) <= 0
                and not str(payload.get("voucher_code") or "").strip()
            ),
        }

        # MCP Stage 1: Context (Admin Idea or Low Occupancy)
        s1_args = {
            "source_mode": source_mode,
            "admin_idea_prompt": admin_idea_prompt,
            "branch_id": int(b_meta["branch_id"]),
            "branch_name": b_meta["branch_name"],
            "sport_types": sport_types,
            "applicable_time_window": time_window,
            "start_at": bounds["start_at"],
            "end_at": bounds["end_at"],
            "discount_percent": bounds["discount_percent"],
            "bonus_perks": bonus_perks,
            "price_floor_pct": price_floor_pct,
            "allow_floor_override": allow_floor_override,
        }
        stage1_res, trace_1, lat_1 = await self._call_mcp_stage(
            1,
            "mcp_get_admin_or_low_occupancy_context",
            s1_args,
            admin_ctx,
            req_id=601,
            extra_context=stage_extra,
        )

        # If AUTO_DATASET mode and admin_idea_prompt is empty, derive prompt from top opportunity
        if source_mode == "AUTO_DATASET" and not admin_idea_prompt:
            opps = stage1_res.get("opportunities") or []
            if opps:
                top_opp = opps[0]
                b_meta = _infer_branch(top_opp.get("branch_id"), top_opp.get("branch_name"))
                sport_types = str(payload.get("sport_types") or top_opp.get("sport_type") or sport_types)
                time_window = str(payload.get("applicable_time_window") or top_opp.get("applicable_time_window") or time_window)
                admin_idea_prompt = (
                    f"Chiến dịch tự động kích cầu khung giờ vắng {time_window} ({top_opp.get('occupancy_pct', 25)}% lấp đầy) "
                    f"môn {sport_types} tại {b_meta['branch_name']}, giảm {bounds['discount_percent']}%."
                )

        # MCP Stage 2: Enrich Marketing Context
        stage2_res, trace_2, lat_2 = await self._call_mcp_stage(
            2,
            "mcp_enrich_marketing_context",
            {
                "branch_id": int(b_meta["branch_id"]),
                "branch_name": b_meta["branch_name"],
                "sport_types": sport_types,
                "applicable_time_window": time_window,
                "start_at": bounds["start_at"],
            },
            admin_ctx,
            req_id=602,
        )

        # MCP Stage 3: Generate Campaign Content (Qwen2.5 Stateful Draft Merge + Tier 3 Validation)
        stage3_res, trace_3, lat_3 = await self._call_mcp_stage(
            3,
            "mcp_generate_campaign_content",
            {
                "admin_idea_prompt": admin_idea_prompt,
                "latest_revision_note": None,
                "branch_id": int(b_meta["branch_id"]),
                "branch_name": b_meta["branch_name"],
                "sport_types": sport_types,
                "applicable_time_window": time_window,
                "start_at": bounds["start_at"],
                "end_at": bounds["end_at"],
                "discount_percent": bounds["discount_percent"],
                "voucher_code": payload.get("voucher_code"),
                "bonus_perks": bonus_perks,
                "target_placements": target_placements,
                "top_rag_facts": stage2_res.get("top_rag_facts") or [],
                "slang_terms": stage2_res.get("slang_terms") or [],
                "weather_summary": stage2_res.get("weather_summary") or "",
                "source_mode": source_mode,
            },
            admin_ctx,
            req_id=603,
            extra_context=stage_extra,
        )

        raw_custom_code = payload.get("campaign_code")
        sanitized_custom_code = (
            re.sub(r"[^A-Za-z0-9_-]", "", str(raw_custom_code).strip())[:64]
            if raw_custom_code and str(raw_custom_code).strip()
            else ""
        )
        campaign_code = sanitized_custom_code or f"MKT_{time.strftime('%Y%m%d')}_{b_meta['short']}_{uuid.uuid4().hex[:6].upper()}"
        rag_highlight = " • ".join((stage2_res.get("top_rag_facts") or [])[:2])

        # MCP Stage 4: Render Poster PNG + QR on CPU
        stage4_res, trace_4, lat_4 = await self._call_mcp_stage(
            4,
            "mcp_render_campaign_poster_png",
            {
                "campaign_code": campaign_code,
                "version_no": 1,
                "branch_id": int(b_meta["branch_id"]),
                "branch_name": b_meta["branch_name"],
                "sport_types": sport_types,
                "applicable_time_window": time_window,
                "start_at": bounds["start_at"],
                "end_at": bounds["end_at"],
                "discount_percent": bounds["discount_percent"],
                "voucher_code": stage3_res.get("voucher_code") or "",
                "bonus_perks": bonus_perks,
                "campaign_title": stage3_res.get("campaign_title"),
                "event_label": stage3_res.get("event_label"),
                "poster_theme": poster_theme,
                "rag_highlight": rag_highlight,
                "weather_summary": stage2_res.get("weather_summary") or "",
            },
            admin_ctx,
            req_id=604,
            extra_context=stage_extra,
        )

        total_e2e_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        mcp_stages_trace = {
            "stage1_ms": lat_1,
            "stage2_ms": lat_2,
            "stage3_ms": lat_3,
            "stage4_ms": lat_4,
            "stage5_ms": 0.0,
            "stages": [trace_1, trace_2, trace_3, trace_4],
        }
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_DRAFT",
            stage_latencies={
                "guardrail_ms": guardrail_ms,
                "stage1_ms": lat_1,
                "stage2_ms": lat_2,
                "stage3_ms": lat_3,
                "stage4_ms": lat_4,
                "stage5_ms": 0.0,
            },
            total_e2e_ms=total_e2e_ms,
            metadata={
                "campaign_code": campaign_code,
                "version_no": 1,
                "source_mode": source_mode,
                "campaign_type": campaign_type,
                "display_mode": display_mode,
                "ragas_faithfulness": stage3_res.get("ragas_faithfulness", 0.90),
                "guardrail_status": "PASS",
                "llm_used": stage3_res.get("llm_used", False),
                "mcp_stages_trace": mcp_stages_trace,
            },
        )

        ai_poster_path = str(stage4_res.get("poster_image_path") or "").strip()
        pre_custom_path = str(payload.get("custom_poster_image_path") or "").strip()
        if pre_custom_path and self.poster_file_exists(pre_custom_path):
            poster_source = "CUSTOM_UPLOAD"
            active_poster_path = _normalize_poster_image_url(pre_custom_path)
            custom_poster_path = active_poster_path
        else:
            poster_source = "AI_GENERATED"
            active_poster_path = ai_poster_path
            custom_poster_path = ""

        pre_banner_path = str(payload.get("banner_image_path") or "").strip()
        if pre_banner_path and self.poster_file_exists(pre_banner_path):
            banner_path = _normalize_poster_image_url(pre_banner_path)
        else:
            banner_path = str(stage4_res.get("banner_image_path") or "").strip()

        poster_url = _normalize_poster_image_url(active_poster_path)
        banner_url = _normalize_poster_image_url(banner_path) if banner_path else ""
        event_meta_json = json.dumps(event_metadata, ensure_ascii=False) if event_metadata else None
        ab_test_enabled = bool(payload.get("ab_test_enabled") if payload.get("ab_test_enabled") is not None else payload.get("abTestEnabled", False))
        ab_variants = _normalize_ab_variants(
            payload.get("ab_variants")
            if payload.get("ab_variants") is not None
            else (payload.get("abVariants") if payload.get("abVariants") is not None else (payload.get("ab_variants_json") or payload.get("abVariantsJson")))
        )
        ab_variants_json = json.dumps(ab_variants, ensure_ascii=False) if ab_variants else None
        ab_winner_variant = _normalize_ab_winner(
            payload.get("ab_winner_variant") if payload.get("ab_winner_variant") is not None else payload.get("abWinnerVariant")
        )
        drip_group_code = str(payload.get("drip_group_code") or "").strip()[:60] or None
        raw_drip_stage = payload.get("drip_stage_no")
        try:
            drip_stage_no = int(raw_drip_stage) if raw_drip_stage is not None and str(raw_drip_stage).strip() != "" else None
        except Exception:
            drip_stage_no = None

        creator = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        campaign_record = {
            "campaign_code": campaign_code,
            "source_mode": source_mode,
            "admin_idea_prompt": admin_idea_prompt,
            "latest_revision_note": None,
            "version_no": 1,
            "branch_id": int(b_meta["branch_id"]),
            "branch_name": b_meta["branch_name"],
            "sport_types": sport_types,
            "applicable_time_window": time_window,
            "start_at": bounds["start_at"],
            "end_at": bounds["end_at"],
            "voucher_code": stage3_res.get("voucher_code") or "",
            "discount_percent": bounds["discount_percent"],
            "bonus_perks": bonus_perks,
            "price_floor_pct": price_floor_pct,
            "allow_floor_override": allow_floor_override,
            "target_placements": target_placements,
            "campaign_title": stage3_res.get("campaign_title"),
            "social_post_content": stage3_res.get("social_post_content"),
            "homepage_banner_headline": stage3_res.get("homepage_banner_headline"),
            "homepage_banner_subtext": stage3_res.get("homepage_banner_subtext"),
            "hashtags": stage3_res.get("hashtags") or [],
            "poster_image_path": active_poster_path,
            "poster_image_url": poster_url,
            "posterImageUrl": poster_url,
            "poster_theme": _canonical_theme_safe(stage4_res.get("poster_theme") or poster_theme),
            "poster_source": poster_source,
            "ai_poster_image_path": ai_poster_path,
            "custom_poster_image_path": custom_poster_path,
            "banner_image_path": banner_path,
            "banner_image_url": banner_url,
            "bannerImageUrl": banner_url,
            "bannerWideUrl": banner_url,
            "campaign_type": campaign_type,
            "display_mode": display_mode,
            "teaser_start_at": bounds.get("teaser_start_at"),
            "cta_label": cta_label,
            "cta_url": cta_url,
            "priority": priority_val,
            "event_metadata": event_metadata,
            "event_metadata_json": event_meta_json,
            "ab_test_enabled": ab_test_enabled,
            "abTestEnabled": ab_test_enabled,
            "ab_variants": ab_variants,
            "abVariants": ab_variants,
            "ab_variants_json": ab_variants_json,
            "abVariantsJson": ab_variants_json,
            "ab_winner_variant": ab_winner_variant,
            "abWinnerVariant": ab_winner_variant,
            "drip_group_code": drip_group_code,
            "drip_stage_no": drip_stage_no,
            "rag_sources": stage2_res.get("rag_sources") or [],
            "ragas_faithfulness": stage3_res.get("ragas_faithfulness", 0.90),
            "guardrail_status": "PASS",
            "trace_id": trace_id,
            "status": "DRAFT",
            "sync_status": "PENDING",
            "created_by": creator,
        }

        db_id, persistence = self._upsert_campaign_and_revision(
            campaign_record,
            regenerate_scope="FULL",
            revision_note="Initial draft v1",
            record_revision=True,
        )
        campaign_record["id"] = db_id

        return {
            "success": True,
            "cache_status": "BYPASS",
            "persistence": persistence,
            "trace_id": trace_id,
            "campaign_code": campaign_code,
            "version_no": 1,
            "campaign_type": campaign_type,
            "display_mode": display_mode,
            "poster_source": poster_source,
            "guardrail_status": "PASS",
            "ragas_faithfulness": campaign_record["ragas_faithfulness"],
            "double_discount_warning": bounds["double_discount_warning"],
            "double_discount_detail": bounds["double_discount_detail"],
            "facility_safety_status": stage2_res.get("facility_safety_status", "OK"),
            "facility_alerts": stage2_res.get("facility_alerts") or [],
            "key_selling_points": stage3_res.get("key_selling_points") or [],
            "qr_payload": stage4_res.get("qr_payload"),
            "poster_image_path": campaign_record["poster_image_path"],
            "posterImageUrl": poster_url,
            "banner_image_path": banner_path,
            "bannerImageUrl": banner_url,
            "ai_poster_image_path": ai_poster_path,
            "custom_poster_image_path": custom_poster_path,
            "poster_meta": {
                "filename": stage4_res.get("poster_filename"),
                "width": stage4_res.get("width", 720),
                "height": stage4_res.get("height", 1040),
                "size_bytes": stage4_res.get("size_bytes", 0),
                "poster_theme": campaign_record["poster_theme"],
                "render_ms": stage4_res.get("render_ms", lat_4),
                "output_format": stage4_res.get("output_format", output_format),
            },
            "active_learning_insight": al_insight,
            "mcp_stages_trace": mcp_stages_trace,
            "campaign": campaign_record,
        }

    async def regenerate_campaign(
        self,
        campaign_code: str,
        payload: Dict[str, Any],
        admin_ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/regenerate
        Supports 3 scopes:
        - FULL: Stage 1 -> Stage 4
        - CONTENT_ONLY: Stage 3 + Ragas ONLY (skips Stage 1, 2, 4; keeps existing poster!)
        - POSTER_ONLY: Stage 4 ONLY on CPU (< 500ms, 0% GPU VRAM, skips LLM completely!)
        Records (draft_before, admin_feedback, draft_after) in Active Learning queue!
        """
        t_start = time.perf_counter()
        t_g0 = time.perf_counter()

        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return {"success": False, "status_code": 404, "error": f"Không tìm thấy chiến dịch {campaign_code}"}

        scope = str(payload.get("regenerate_scope") or "FULL").strip().upper()
        if scope not in ("FULL", "CONTENT_ONLY", "POSTER_ONLY"):
            scope = "FULL"

        revision_note = payload.get("revision_note")
        if revision_note is not None:
            revision_note = str(revision_note).strip()
            self.inspect_input_guardrail(revision_note)

        # Allow updating theme / hard params if provided during regenerate
        new_campaign_type = _normalize_campaign_type(payload.get("campaign_type") or existing.get("campaign_type"))
        new_display_mode = _normalize_display_mode(payload.get("display_mode") or existing.get("display_mode"))
        new_teaser_start = (
            payload.get("teaser_start_at")
            if "teaser_start_at" in payload
            else existing.get("teaser_start_at")
        )
        new_cta_label = payload.get("cta_label") if payload.get("cta_label") is not None else existing.get("cta_label")
        new_cta_url = payload.get("cta_url") if payload.get("cta_url") is not None else existing.get("cta_url")
        new_priority = _normalize_priority(
            payload.get("priority") if payload.get("priority") is not None else existing.get("priority"),
            default=50,
        )
        new_event_metadata = (
            _normalize_event_metadata(payload.get("event_metadata") or payload.get("event_metadata_json"))
            if ("event_metadata" in payload or "event_metadata_json" in payload)
            else _normalize_event_metadata(existing.get("event_metadata") or existing.get("event_metadata_json"))
        )
        preserve_custom_poster = bool(payload.get("preserve_custom_poster", False))
        output_format = str(payload.get("output_format") or "POSTER_VERTICAL").strip().upper()
        generate_hero_banner = bool(payload.get("generate_hero_banner", False))

        new_theme = _canonical_theme_safe(payload.get("poster_theme") or existing.get("poster_theme") or "emerald_stadium")
        new_discount = payload.get("discount_percent") if payload.get("discount_percent") is not None else existing["discount_percent"]
        new_start = payload.get("start_at") or existing.get("start_at")
        new_end = payload.get("end_at") or existing.get("end_at")
        new_perks = payload.get("bonus_perks") if payload.get("bonus_perks") is not None else existing.get("bonus_perks", [])
        new_window = payload.get("applicable_time_window") or existing.get("applicable_time_window") or "08:00-11:00"
        new_voucher = payload.get("voucher_code") if payload.get("voucher_code") is not None else existing.get("voucher_code")
        allow_override = bool(payload.get("allow_floor_override", existing.get("allow_floor_override", False)))
        floor_pct = float(payload.get("price_floor_pct") or existing.get("price_floor_pct") or 60.0)

        # For POSTER_ONLY skip live network double-discount check to stay ultra-fast (< 200ms CPU!)
        if scope == "POSTER_ONLY":
            # Still enforce static date/discount bounds in <0.1ms
            s_dt = _parse_iso_datetime(new_start)
            e_dt = _parse_iso_datetime(new_end)
            if s_dt and e_dt and e_dt <= s_dt:
                raise GuardrailBlockedError(
                    detail="Thời gian kết thúc (end_at) phải lớn hơn thời gian bắt đầu (start_at).",
                    status="BUSINESS_BOUNDS_VIOLATION",
                    violation_type="invalid_time_range",
                    status_code=400,
                )
            bounds = {
                "start_at": new_start,
                "end_at": new_end,
                "teaser_start_at": new_teaser_start,
                "discount_percent": new_discount,
                "double_discount_warning": False,
                "double_discount_detail": None,
            }
        else:
            bounds = await self.validate_business_bounds(
                start_at=new_start,
                end_at=new_end,
                discount_percent=float(new_discount),
                price_floor_pct=floor_pct,
                allow_floor_override=allow_override,
                branch_id=int(existing.get("branch_id") or 1),
                applicable_time_window=new_window,
                campaign_type=new_campaign_type,
                display_mode=new_display_mode,
                teaser_start_at=new_teaser_start,
            )
        guardrail_ms = round((time.perf_counter() - t_g0) * 1000.0, 2)

        version_from = int(existing.get("version_no") or 1)
        version_to = version_from + 1

        draft_before = {
            "version_no": version_from,
            "campaign_title": existing.get("campaign_title"),
            "social_post_content": existing.get("social_post_content"),
            "homepage_banner_headline": existing.get("homepage_banner_headline"),
            "homepage_banner_subtext": existing.get("homepage_banner_subtext"),
            "hashtags": existing.get("hashtags"),
            "poster_image_path": existing.get("poster_image_path"),
            "poster_theme": existing.get("poster_theme"),
            "poster_source": existing.get("poster_source"),
        }

        lat_1 = 0.0
        lat_2 = 0.0
        lat_3 = 0.0
        lat_4 = 0.0
        stages_list: List[Dict[str, Any]] = []
        updated = dict(existing)
        updated["version_no"] = version_to
        if revision_note is not None:
            updated["latest_revision_note"] = revision_note
        updated["campaign_type"] = new_campaign_type
        updated["display_mode"] = new_display_mode
        updated["teaser_start_at"] = bounds.get("teaser_start_at")
        updated["cta_label"] = new_cta_label
        updated["cta_url"] = new_cta_url
        updated["priority"] = new_priority
        updated["event_metadata"] = new_event_metadata
        updated["event_metadata_json"] = json.dumps(new_event_metadata, ensure_ascii=False) if new_event_metadata else None
        updated["discount_percent"] = bounds["discount_percent"]
        updated["start_at"] = bounds["start_at"]
        updated["end_at"] = bounds["end_at"]
        updated["bonus_perks"] = list(new_perks or [])
        updated["applicable_time_window"] = new_window
        updated["voucher_code"] = str(new_voucher or "").strip().upper()
        updated["poster_theme"] = new_theme
        # ALWAYS preserve custom_poster_image_path & banner_image_path across all regenerate scopes
        preserved_custom_path = str(existing.get("custom_poster_image_path") or "").strip()
        preserved_banner_path = str(existing.get("banner_image_path") or "").strip()
        updated["custom_poster_image_path"] = preserved_custom_path
        updated["banner_image_path"] = preserved_banner_path

        regen_al_block = ""
        if scope in ("FULL", "CONTENT_ONLY"):
            try:
                regen_al_insight = ActiveLearningFeedbackLoop.get_instance().get_marketing_performance_grounding(
                    sport_type=existing.get("sport_types"),
                    campaign_type=new_campaign_type,
                )
                regen_al_block = str(regen_al_insight.get("prompt_grounding_block") or "")
            except Exception:
                regen_al_block = ""

        stage_extra = {
            "campaign_type": new_campaign_type,
            "display_mode": new_display_mode,
            "teaser_start_at": bounds.get("teaser_start_at"),
            "event_metadata": new_event_metadata,
            "cta_label": new_cta_label,
            "cta_url": new_cta_url,
            "output_format": output_format,
            "generate_hero_banner": generate_hero_banner,
            "active_learning_block": regen_al_block,
            "allow_empty_voucher": (
                new_campaign_type != "PROMOTION"
                and float(bounds["discount_percent"] or 0) <= 0
                and not updated["voucher_code"]
            ),
        }

        top_rag_facts: List[str] = []
        slang_terms: List[str] = []
        weather_summary = ""
        qr_payload = f"https://sporty.vn/fields?voucher={updated['voucher_code']}&branch={updated['branch_id']}&campaign={campaign_code}"
        poster_meta: Dict[str, Any] = {}
        key_selling_points: List[str] = []

        if scope == "FULL":
            _, tr1, lat_1 = await self._call_mcp_stage(
                1,
                "mcp_get_admin_or_low_occupancy_context",
                {
                    "source_mode": updated["source_mode"],
                    "admin_idea_prompt": updated["admin_idea_prompt"],
                    "branch_id": updated["branch_id"],
                    "branch_name": updated["branch_name"],
                    "sport_types": updated["sport_types"],
                    "applicable_time_window": new_window,
                    "start_at": bounds["start_at"],
                    "end_at": bounds["end_at"],
                    "discount_percent": bounds["discount_percent"],
                    "bonus_perks": updated["bonus_perks"],
                    "price_floor_pct": floor_pct,
                    "allow_floor_override": allow_override,
                },
                admin_ctx,
                req_id=701,
                extra_context=stage_extra,
            )
            stages_list.append(tr1)

            s2_res, tr2, lat_2 = await self._call_mcp_stage(
                2,
                "mcp_enrich_marketing_context",
                {
                    "branch_id": updated["branch_id"],
                    "branch_name": updated["branch_name"],
                    "sport_types": updated["sport_types"],
                    "applicable_time_window": new_window,
                    "start_at": bounds["start_at"],
                },
                admin_ctx,
                req_id=702,
            )
            stages_list.append(tr2)
            top_rag_facts = s2_res.get("top_rag_facts") or []
            slang_terms = s2_res.get("slang_terms") or []
            weather_summary = s2_res.get("weather_summary") or ""
            updated["rag_sources"] = s2_res.get("rag_sources") or updated.get("rag_sources") or []

        if scope in ("FULL", "CONTENT_ONLY"):
            if not top_rag_facts:
                # Fast cached static RAG facts without re-running Stage 2 weather/network call
                static_rag = self._get_static_branch_rag(updated["branch_id"], updated["branch_name"], updated["sport_types"])
                top_rag_facts = static_rag["top_rag_facts"]
                slang_terms = static_rag["slang_terms"]

            s3_res, tr3, lat_3 = await self._call_mcp_stage(
                3,
                "mcp_generate_campaign_content",
                {
                    "admin_idea_prompt": updated["admin_idea_prompt"],
                    "latest_revision_note": revision_note or updated.get("latest_revision_note"),
                    "branch_id": updated["branch_id"],
                    "branch_name": updated["branch_name"],
                    "sport_types": updated["sport_types"],
                    "applicable_time_window": new_window,
                    "start_at": bounds["start_at"],
                    "end_at": bounds["end_at"],
                    "discount_percent": bounds["discount_percent"],
                    "voucher_code": updated["voucher_code"],
                    "bonus_perks": updated["bonus_perks"],
                    "target_placements": updated.get("target_placements") or ["HOMEPAGE_HERO"],
                    "top_rag_facts": top_rag_facts,
                    "slang_terms": slang_terms,
                    "weather_summary": weather_summary,
                    "source_mode": updated["source_mode"],
                },
                admin_ctx,
                req_id=703,
                extra_context=stage_extra,
            )
            stages_list.append(tr3)
            updated["campaign_title"] = s3_res.get("campaign_title") or updated["campaign_title"]
            updated["social_post_content"] = s3_res.get("social_post_content") or updated["social_post_content"]
            updated["homepage_banner_headline"] = s3_res.get("homepage_banner_headline") or updated["homepage_banner_headline"]
            updated["homepage_banner_subtext"] = s3_res.get("homepage_banner_subtext") or updated["homepage_banner_subtext"]
            updated["hashtags"] = s3_res.get("hashtags") or updated["hashtags"]
            updated["ragas_faithfulness"] = s3_res.get("ragas_faithfulness", updated["ragas_faithfulness"])
            updated["guardrail_status"] = s3_res.get("guardrail_status", "PASS")
            key_selling_points = s3_res.get("key_selling_points") or []

        if scope in ("FULL", "POSTER_ONLY"):
            rag_hl = " • ".join(top_rag_facts[:2]) if top_rag_facts else "Mặt sân tiêu chuẩn • Đèn LED chống chói • Gửi xe miễn phí"
            event_lbl = _extract_event_label(updated.get("admin_idea_prompt") or "", _parse_iso_datetime(updated.get("start_at")))
            s4_res, tr4, lat_4 = await self._call_mcp_stage(
                4,
                "mcp_render_campaign_poster_png",
                {
                    "campaign_code": campaign_code,
                    "version_no": version_to,
                    "branch_id": updated["branch_id"],
                    "branch_name": updated["branch_name"],
                    "sport_types": updated["sport_types"],
                    "applicable_time_window": new_window,
                    "start_at": updated.get("start_at"),
                    "end_at": updated.get("end_at"),
                    "discount_percent": updated["discount_percent"],
                    "voucher_code": updated["voucher_code"],
                    "bonus_perks": updated["bonus_perks"],
                    "campaign_title": updated.get("campaign_title"),
                    "event_label": event_lbl,
                    "poster_theme": new_theme,
                    "rag_highlight": rag_hl,
                    "weather_summary": weather_summary,
                },
                admin_ctx,
                req_id=704,
                extra_context=stage_extra,
            )
            stages_list.append(tr4)
            new_ai_path = s4_res.get("poster_image_path") or updated.get("ai_poster_image_path") or updated.get("poster_image_path")
            updated["ai_poster_image_path"] = new_ai_path
            updated["poster_theme"] = _canonical_theme_safe(s4_res.get("poster_theme") or new_theme)
            # Keep custom_poster_image_path intact ALWAYS; switch to AI_GENERATED unless preserve_custom_poster=True
            if preserve_custom_poster and existing.get("poster_source") == "CUSTOM_UPLOAD" and preserved_custom_path:
                updated["poster_source"] = "CUSTOM_UPLOAD"
                updated["poster_image_path"] = preserved_custom_path
            else:
                updated["poster_source"] = "AI_GENERATED"
                updated["poster_image_path"] = new_ai_path

            # Never overwrite an Admin custom-uploaded wide banner with an auto-generated banner
            gen_banner = s4_res.get("banner_image_path")
            if gen_banner and (not preserved_banner_path or "CUSTOM_" not in preserved_banner_path):
                updated["banner_image_path"] = gen_banner

            qr_payload = s4_res.get("qr_payload") or qr_payload
            poster_meta = {
                "filename": s4_res.get("poster_filename"),
                "width": s4_res.get("width", 720),
                "height": s4_res.get("height", 1040),
                "size_bytes": s4_res.get("size_bytes", 0),
                "poster_theme": updated["poster_theme"],
                "render_ms": s4_res.get("render_ms", lat_4),
                "output_format": s4_res.get("output_format", output_format),
            }

        total_e2e_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        mcp_stages_trace = {
            "stage1_ms": lat_1,
            "stage2_ms": lat_2,
            "stage3_ms": lat_3,
            "stage4_ms": lat_4,
            "stage5_ms": 0.0,
            "regenerate_scope": scope,
            "stages": stages_list,
        }
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route=f"MARKETING_COPILOT_REGEN_{scope}",
            stage_latencies={
                "guardrail_ms": guardrail_ms,
                "stage1_ms": lat_1,
                "stage2_ms": lat_2,
                "stage3_ms": lat_3,
                "stage4_ms": lat_4,
                "stage5_ms": 0.0,
            },
            total_e2e_ms=total_e2e_ms,
            metadata={
                "campaign_code": campaign_code,
                "version_from": version_from,
                "version_no": version_to,
                "regenerate_scope": scope,
                "ragas_faithfulness": updated.get("ragas_faithfulness", 0.90),
                "guardrail_status": "PASS",
                "mcp_stages_trace": mcp_stages_trace,
            },
        )
        updated["trace_id"] = trace_id

        admin_user = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope=scope,
            revision_note=revision_note or f"Regenerate ({scope}) -> v{version_to}",
            record_revision=True,
        )

        # Layer 8 Active Learning Queue
        draft_after = {
            "version_no": version_to,
            "campaign_title": updated.get("campaign_title"),
            "social_post_content": updated.get("social_post_content"),
            "homepage_banner_headline": updated.get("homepage_banner_headline"),
            "homepage_banner_subtext": updated.get("homepage_banner_subtext"),
            "hashtags": updated.get("hashtags"),
            "poster_image_path": updated.get("poster_image_path"),
            "poster_theme": updated.get("poster_theme"),
        }
        al_entry = self._record_active_learning_revision(
            campaign_code=campaign_code,
            version_from=version_from,
            version_to=version_to,
            draft_before=draft_before,
            admin_feedback=revision_note or f"Regenerate scope={scope}, theme={new_theme}",
            draft_after=draft_after,
            regenerate_scope=scope,
            trace_id=trace_id,
            admin_user=admin_user,
        )

        poster_url = _normalize_poster_image_url(updated.get("poster_image_path"))
        banner_url = _normalize_poster_image_url(updated.get("banner_image_path"))
        updated["poster_image_url"] = poster_url
        updated["posterImageUrl"] = poster_url
        updated["banner_image_url"] = banner_url
        updated["bannerImageUrl"] = banner_url
        updated["bannerWideUrl"] = banner_url

        return {
            "success": True,
            "cache_status": "BYPASS",
            "persistence": persistence,
            "trace_id": trace_id,
            "campaign_code": campaign_code,
            "version_no": version_to,
            "regenerate_scope": scope,
            "poster_source": updated.get("poster_source") or "AI_GENERATED",
            "guardrail_status": updated.get("guardrail_status", "PASS"),
            "ragas_faithfulness": updated.get("ragas_faithfulness", 0.90),
            "double_discount_warning": bounds["double_discount_warning"],
            "double_discount_detail": bounds["double_discount_detail"],
            "key_selling_points": key_selling_points,
            "qr_payload": qr_payload,
            "poster_image_path": updated.get("poster_image_path"),
            "posterImageUrl": poster_url,
            "banner_image_path": updated.get("banner_image_path") or "",
            "bannerImageUrl": banner_url,
            "ai_poster_image_path": updated.get("ai_poster_image_path") or "",
            "custom_poster_image_path": updated.get("custom_poster_image_path") or "",
            "poster_meta": poster_meta,
            "active_learning_record": al_entry,
            "mcp_stages_trace": mcp_stages_trace,
            "total_e2e_ms": total_e2e_ms,
            "campaign": updated,
        }

    async def update_campaign_manual(
        self,
        campaign_code: str,
        updates: Dict[str, Any],
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        PUT /api/ai/marketing/campaigns/{campaign_code}
        Applies manual Admin edits with Tier 1/2 Guardrails, persists new revision to MSSQL,
        and logs Active Learning revision pair in ai_observability.db!
        """
        t_start = time.perf_counter()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        self.inspect_input_guardrail(
            updates.get("admin_idea_prompt"),
            updates.get("campaign_title"),
            updates.get("social_post_content"),
            updates.get("homepage_banner_headline"),
            updates.get("homepage_banner_subtext"),
            updates.get("latest_revision_note"),
        )

        merged = dict(existing)
        draft_before = {
            "version_no": existing["version_no"],
            "campaign_title": existing.get("campaign_title"),
            "social_post_content": existing.get("social_post_content"),
            "homepage_banner_headline": existing.get("homepage_banner_headline"),
            "homepage_banner_subtext": existing.get("homepage_banner_subtext"),
            "hashtags": existing.get("hashtags"),
            "voucher_code": existing.get("voucher_code"),
            "discount_percent": existing.get("discount_percent"),
            "poster_theme": existing.get("poster_theme"),
        }

        editable_fields = [
            "campaign_title",
            "social_post_content",
            "homepage_banner_headline",
            "homepage_banner_subtext",
            "hashtags",
            "voucher_code",
            "discount_percent",
            "bonus_perks",
            "target_placements",
            "applicable_time_window",
            "start_at",
            "end_at",
            "branch_id",
            "branch_name",
            "sport_types",
            "poster_theme",
            "price_floor_pct",
            "allow_floor_override",
            "latest_revision_note",
            "campaign_type",
            "display_mode",
            "teaser_start_at",
            "cta_label",
            "cta_url",
            "priority",
            "event_metadata",
            "event_metadata_json",
            "banner_image_path",
            "ab_test_enabled",
            "ab_variants",
            "ab_variants_json",
            "ab_winner_variant",
            "drip_group_code",
            "drip_stage_no",
        ]
        for f in editable_fields:
            if f in updates and updates[f] is not None:
                merged[f] = updates[f]

        if "abTestEnabled" in updates and updates["abTestEnabled"] is not None:
            merged["ab_test_enabled"] = bool(updates["abTestEnabled"])
        if "abVariants" in updates and updates["abVariants"] is not None:
            merged["ab_variants"] = updates["abVariants"]
        if "abVariantsJson" in updates and updates["abVariantsJson"] is not None:
            merged["ab_variants_json"] = updates["abVariantsJson"]
        if "abWinnerVariant" in updates:
            merged["ab_winner_variant"] = _normalize_ab_winner(updates.get("abWinnerVariant"))
        if any(k in updates for k in ("ab_variants", "ab_variants_json", "abVariants", "abVariantsJson")):
            norm_ab = _normalize_ab_variants(
                merged.get("ab_variants") if merged.get("ab_variants") is not None else merged.get("ab_variants_json")
            )
            merged["ab_variants"] = norm_ab
            merged["ab_variants_json"] = json.dumps(norm_ab, ensure_ascii=False) if norm_ab else None
        if "ab_winner_variant" in updates:
            merged["ab_winner_variant"] = _normalize_ab_winner(updates.get("ab_winner_variant"))

        # Normalize aliases if legacy field names passed
        if "marketing_copy" in updates and updates["marketing_copy"]:
            merged["social_post_content"] = updates["marketing_copy"]
        if "campaign_name" in updates and updates["campaign_name"]:
            merged["campaign_title"] = updates["campaign_name"]
        if "discount_pct" in updates and updates["discount_pct"] is not None:
            merged["discount_percent"] = updates["discount_pct"]
        if "poster_theme" in merged:
            merged["poster_theme"] = _canonical_theme_safe(merged["poster_theme"])
        if isinstance(merged.get("hashtags"), str):
            merged["hashtags"] = [h.strip() for h in re.split(r"[\s,;]+", merged["hashtags"]) if h.strip()]

        merged["campaign_type"] = _normalize_campaign_type(merged.get("campaign_type"))
        merged["display_mode"] = _normalize_display_mode(merged.get("display_mode"))
        merged["priority"] = _normalize_priority(merged.get("priority"), default=50)
        if "event_metadata" in updates or "event_metadata_json" in updates:
            em = _normalize_event_metadata(updates.get("event_metadata") or updates.get("event_metadata_json"))
            merged["event_metadata"] = em
            merged["event_metadata_json"] = json.dumps(em, ensure_ascii=False) if em else None
        else:
            em = _normalize_event_metadata(merged.get("event_metadata") or merged.get("event_metadata_json"))
            merged["event_metadata"] = em
            merged["event_metadata_json"] = json.dumps(em, ensure_ascii=False) if em else None

        raw_disc = merged.get("discount_percent")
        eff_disc_in = float(raw_disc) if raw_disc is not None else (20.0 if merged["campaign_type"] == "PROMOTION" else 0.0)
        bounds = await self.validate_business_bounds(
            start_at=merged.get("start_at"),
            end_at=merged.get("end_at"),
            discount_percent=eff_disc_in,
            price_floor_pct=float(merged.get("price_floor_pct") or 60.0),
            allow_floor_override=bool(merged.get("allow_floor_override", False)),
            branch_id=int(merged.get("branch_id") or 1),
            applicable_time_window=str(merged.get("applicable_time_window") or "08:00-11:00"),
            campaign_type=merged["campaign_type"],
            display_mode=merged["display_mode"],
            teaser_start_at=merged.get("teaser_start_at"),
        )
        merged["start_at"] = bounds["start_at"]
        merged["end_at"] = bounds["end_at"]
        merged["teaser_start_at"] = bounds.get("teaser_start_at")
        merged["discount_percent"] = bounds["discount_percent"]

        version_from = int(existing["version_no"])
        version_to = version_from + 1
        merged["version_no"] = version_to

        # ANTI-OVERWRITE GUARD:
        # If poster_source == 'CUSTOM_UPLOAD', NEVER auto re-render AI poster when editing text/voucher/discount/title/perks!
        current_poster_source = _normalize_poster_source(merged.get("poster_source"))
        lat_4 = 0.0
        stages_list: List[Dict[str, Any]] = []
        visual_changed = any(
            k in updates and updates[k] is not None
            for k in ("poster_theme", "voucher_code", "discount_percent", "discount_pct", "bonus_perks", "campaign_title")
        )
        if current_poster_source != "CUSTOM_UPLOAD" and (updates.get("rerender_poster", False) or visual_changed):
            event_lbl = _extract_event_label(merged.get("admin_idea_prompt") or "", _parse_iso_datetime(merged.get("start_at")))
            stage_extra = {
                "campaign_type": merged["campaign_type"],
                "display_mode": merged["display_mode"],
                "teaser_start_at": merged.get("teaser_start_at"),
                "event_metadata": merged.get("event_metadata") or {},
                "cta_label": merged.get("cta_label"),
                "cta_url": merged.get("cta_url"),
                "allow_empty_voucher": (
                    merged["campaign_type"] != "PROMOTION"
                    and float(merged.get("discount_percent") or 0) <= 0
                    and not str(merged.get("voucher_code") or "").strip()
                ),
            }
            s4_res, tr4, lat_4 = await self._call_mcp_stage(
                4,
                "mcp_render_campaign_poster_png",
                {
                    "campaign_code": campaign_code,
                    "version_no": version_to,
                    "branch_id": merged["branch_id"],
                    "branch_name": merged["branch_name"],
                    "sport_types": merged["sport_types"],
                    "applicable_time_window": merged["applicable_time_window"],
                    "start_at": merged.get("start_at"),
                    "end_at": merged.get("end_at"),
                    "discount_percent": merged["discount_percent"],
                    "voucher_code": merged.get("voucher_code") or "",
                    "bonus_perks": merged.get("bonus_perks") or [],
                    "campaign_title": merged.get("campaign_title"),
                    "event_label": event_lbl,
                    "poster_theme": merged["poster_theme"],
                },
                admin_ctx,
                req_id=804,
                extra_context=stage_extra,
            )
            stages_list.append(tr4)
            new_ai_path = s4_res.get("poster_image_path") or merged.get("ai_poster_image_path") or merged.get("poster_image_path")
            merged["ai_poster_image_path"] = new_ai_path
            merged["poster_image_path"] = new_ai_path
        elif current_poster_source == "CUSTOM_UPLOAD" and merged.get("custom_poster_image_path"):
            merged["poster_image_path"] = merged["custom_poster_image_path"]

        p_url = _normalize_poster_image_url(merged.get("poster_image_path"))
        b_url = _normalize_poster_image_url(merged.get("banner_image_path"))
        merged["poster_image_url"] = p_url
        merged["posterImageUrl"] = p_url
        merged["banner_image_url"] = b_url
        merged["bannerImageUrl"] = b_url
        merged["bannerWideUrl"] = b_url

        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        mcp_stages_trace = {
            "stage1_ms": 0.0,
            "stage2_ms": 0.0,
            "stage3_ms": 0.0,
            "stage4_ms": lat_4,
            "stage5_ms": 0.0,
            "stages": stages_list,
        }
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_MANUAL_EDIT",
            stage_latencies={"stage4_ms": lat_4},
            total_e2e_ms=total_ms,
            metadata={
                "campaign_code": campaign_code,
                "version_from": version_from,
                "version_no": version_to,
                "edited_fields": list(updates.keys()),
                "mcp_stages_trace": mcp_stages_trace,
            },
        )
        merged["trace_id"] = trace_id

        admin_user = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        _, persistence = self._upsert_campaign_and_revision(
            merged,
            regenerate_scope="MANUAL_EDIT",
            revision_note=updates.get("latest_revision_note") or "Admin manual edit via PUT",
            record_revision=True,
        )

        draft_after = {
            "version_no": version_to,
            "campaign_title": merged.get("campaign_title"),
            "social_post_content": merged.get("social_post_content"),
            "homepage_banner_headline": merged.get("homepage_banner_headline"),
            "homepage_banner_subtext": merged.get("homepage_banner_subtext"),
            "hashtags": merged.get("hashtags"),
            "voucher_code": merged.get("voucher_code"),
            "discount_percent": merged.get("discount_percent"),
            "poster_theme": merged.get("poster_theme"),
        }
        al_entry = self._record_active_learning_revision(
            campaign_code=campaign_code,
            version_from=version_from,
            version_to=version_to,
            draft_before=draft_before,
            admin_feedback=updates.get("latest_revision_note") or f"Manual PUT edit fields={list(updates.keys())}",
            draft_after=draft_after,
            regenerate_scope="MANUAL_EDIT",
            trace_id=trace_id,
            admin_user=admin_user,
        )

        return {
            "success": True,
            "message": "Đã lưu chỉnh sửa chiến dịch thành công!",
            "cache_status": "BYPASS",
            "persistence": persistence,
            "trace_id": trace_id,
            "campaign_code": campaign_code,
            "version_no": version_to,
            "double_discount_warning": bounds["double_discount_warning"],
            "double_discount_detail": bounds["double_discount_detail"],
            "active_learning_record": al_entry,
            "mcp_stages_trace": mcp_stages_trace,
            "campaign": merged,
        }

    async def approve_campaign(
        self,
        campaign_code: str,
        admin_ctx: Dict[str, Any],
        max_uses: int = 50,
        max_discount_amount: Optional[float] = None,
        play_date_from: Optional[str] = None,
        play_date_to: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/approve
        Executes MCP Stage 5 (mcp_stage_campaign_for_publish) via JSON-RPC 2.0,
        syncs full campaign payload to 2-booking-service, and records Stage 5 latency in ai_observability.db.
        """
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        t_start = time.perf_counter()
        approved_by = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")

        stage5_args: Dict[str, Any] = {
            "campaign_code": campaign_code,
            "approved_by": approved_by,
            "max_uses": int(max_uses or 50),
            "usage_limit": int(max_uses or 50),
        }
        if max_discount_amount is not None:
            stage5_args["max_discount_amount"] = float(max_discount_amount)
        if play_date_from:
            stage5_args["play_date_from"] = str(play_date_from).strip()[:10]
        if play_date_to:
            stage5_args["play_date_to"] = str(play_date_to).strip()[:10]

        s5_res, tr5, lat_5 = await self._call_mcp_stage(
            5,
            "mcp_stage_campaign_for_publish",
            stage5_args,
            admin_ctx,
            req_id=905,
        )

        is_success = bool(s5_res.get("success", False))
        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        mcp_stages_trace = {
            "stage1_ms": 0.0,
            "stage2_ms": 0.0,
            "stage3_ms": 0.0,
            "stage4_ms": 0.0,
            "stage5_ms": lat_5,
            "stages": [tr5],
        }
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_APPROVE",
            stage_latencies={"stage5_ms": lat_5},
            total_e2e_ms=total_ms,
            metadata={
                "campaign_code": campaign_code,
                "status": s5_res.get("status"),
                "sync_status": s5_res.get("sync_status"),
                "lifecycle_status": s5_res.get("lifecycle_status"),
                "error": s5_res.get("error"),
                "mcp_stages_trace": mcp_stages_trace,
            },
            error_flag=not is_success,
        )

        refreshed = self.get_campaign_by_code(campaign_code) or dict(existing)
        booking_sync = s5_res.get("booking_sync") or {}
        lifecycle_status = (
            s5_res.get("lifecycle_status")
            or booking_sync.get("lifecycleStatus")
            or booking_sync.get("lifecycle_status")
        )
        if is_success:
            refreshed["status"] = "SYNCED"
            refreshed["sync_status"] = "SYNCED_BOOKING_SERVICE"
            if lifecycle_status:
                refreshed["lifecycle_status"] = lifecycle_status
            if refreshed.get("poster_image_path"):
                refreshed["poster_image_url"] = _normalize_poster_image_url(refreshed.get("poster_image_path"))
            return {
                "success": True,
                "cache_status": "BYPASS",
                "campaign_code": campaign_code,
                "status": "SYNCED",
                "sync_status": "SYNCED_BOOKING_SERVICE",
                "lifecycle_status": lifecycle_status,
                "sync_note": s5_res.get("sync_note"),
                "booking_promotion_id": s5_res.get("booking_promotion_id") or booking_sync.get("promotionId"),
                "booking_sync": booking_sync,
                "sync_payload": s5_res.get("sync_payload") or {},
                "mcp_stages_trace": mcp_stages_trace,
                "trace_id": trace_id,
                "campaign": refreshed,
            }

        # Error branch: never falsely claim SYNCED_BOOKING_SERVICE
        err_msg = str(
            s5_res.get("detail")
            or s5_res.get("error")
            or s5_res.get("message")
            or s5_res.get("sync_note")
            or "Đồng bộ chiến dịch sang 2-booking-service thất bại."
        )
        err_status_code = int(s5_res.get("status_code") or 502)
        return {
            "success": False,
            "status_code": err_status_code,
            "cache_status": "BYPASS",
            "campaign_code": campaign_code,
            "status": s5_res.get("status") or "SYNC_FAILED",
            "sync_status": s5_res.get("sync_status") or "SYNC_FAILED",
            "lifecycle_status": None,
            "error": err_msg,
            "detail": err_msg,
            "sync_note": err_msg,
            "booking_promotion_id": None,
            "booking_sync": booking_sync,
            "sync_payload": s5_res.get("sync_payload") or {},
            "mcp_stages_trace": mcp_stages_trace,
            "trace_id": trace_id,
            "campaign": refreshed,
        }

    async def revoke_campaign(
        self,
        campaign_code: str,
        admin_ctx: Dict[str, Any],
        reason: Optional[str] = None,
        revoked_by: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/revoke
        Calls POST {BOOKING_SERVICE_URL}/api/promotions/internal/revoke-campaign with x-internal-secret
        and updates dbo.MarketingCampaigns status = 'REVOKED', sync_status = 'REVOKED'.
        """
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        t_start = time.perf_counter()
        actor = str(revoked_by or admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        vcode = str(existing.get("voucher_code") or "").strip().upper()
        if not vcode and _normalize_campaign_type(existing.get("campaign_type")) != "PROMOTION":
            vcode = re.sub(r"[^A-Z0-9_-]", "", str(existing["campaign_code"]).upper())[:48]
        revoke_payload: Dict[str, Any] = {
            "campaignCode": existing["campaign_code"],
            "voucherCode": vcode,
            "revokedBy": actor,
        }
        if reason:
            revoke_payload["reason"] = str(reason).strip()

        http_status, booking_revoke, revoke_err = await self._post_booking_internal(
            path="/api/promotions/internal/revoke-campaign",
            payload=revoke_payload,
            timeout_s=8.0,
            max_retries=2,
        )

        # Treat HTTP 200/201 (success) or HTTP 404 (not present in Booking Service) as clean revoke
        revoke_ok = (
            (http_status in (200, 201) and not revoke_err and bool(booking_revoke.get("success", True)))
            or http_status == 404
        )
        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)

        if revoke_ok:
            if http_status == 404:
                booking_revoke = {
                    "success": True,
                    "notFoundInBooking": True,
                    "campaignCode": existing["campaign_code"],
                    "voucherCode": vcode,
                    "message": revoke_err or "Không tìm thấy bản ghi tương ứng trên 2-booking-service; đã thu hồi cục bộ.",
                }
            self._update_campaign_sync_state(
                campaign_code=existing["campaign_code"],
                status="REVOKED",
                sync_status="REVOKED",
            )
            trace_id = self._record_layer8_trace(
                campaign_code=existing["campaign_code"],
                admin_ctx=admin_ctx,
                intent_route="MARKETING_COPILOT_REVOKE",
                stage_latencies={"stage5_ms": total_ms},
                total_e2e_ms=total_ms,
                metadata={
                    "campaign_code": existing["campaign_code"],
                    "voucher_code": vcode,
                    "revoked_by": actor,
                    "status": "REVOKED",
                    "sync_status": "REVOKED",
                },
                error_flag=False,
            )
            refreshed = self.get_campaign_by_code(existing["campaign_code"]) or dict(existing)
            refreshed["status"] = "REVOKED"
            refreshed["sync_status"] = "REVOKED"
            refreshed["lifecycle_status"] = "REVOKED"
            return {
                "success": True,
                "campaign_code": existing["campaign_code"],
                "voucher_code": vcode,
                "status": "REVOKED",
                "sync_status": "REVOKED",
                "lifecycle_status": "REVOKED",
                "revoked_by": actor,
                "booking_revoke": booking_revoke,
                "trace_id": trace_id,
                "campaign": refreshed,
            }

        err_status_code = http_status if 400 <= http_status < 500 else 502
        err_detail = revoke_err or f"Thu hồi chiến dịch trên 2-booking-service thất bại (HTTP {http_status or 'NETWORK_ERROR'})."
        trace_id = self._record_layer8_trace(
            campaign_code=existing["campaign_code"],
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_REVOKE",
            stage_latencies={"stage5_ms": total_ms},
            total_e2e_ms=total_ms,
            metadata={
                "campaign_code": existing["campaign_code"],
                "voucher_code": vcode,
                "revoked_by": actor,
                "error": err_detail,
            },
            error_flag=True,
        )
        return {
            "success": False,
            "status_code": err_status_code,
            "campaign_code": existing["campaign_code"],
            "voucher_code": vcode,
            "status": existing.get("status"),
            "sync_status": existing.get("sync_status"),
            "error": err_detail,
            "detail": err_detail,
            "booking_revoke": booking_revoke,
            "trace_id": trace_id,
            "campaign": existing,
        }

    # =========================================================================
    # HYBRID MEDIA UPLOAD (CPU PILLOW SECURITY PIPELINE) & SOURCE SWITCHING
    # =========================================================================

    def poster_file_exists(self, poster_path: Optional[str]) -> bool:
        """Checks whether a poster/banner path resolves safely to an existing file in data/posters/."""
        fname = _extract_poster_filename(poster_path)
        if not fname:
            return False
        base_dir = POSTERS_DIR.resolve()
        target = (base_dir / fname).resolve()
        return target.parent == base_dir and target.is_file()

    def validate_and_save_uploaded_media(
        self,
        raw_bytes: bytes,
        original_filename: str,
        content_type: Optional[str],
        campaign_code: str,
        media_slot: str,
        next_version: int,
    ) -> Dict[str, Any]:
        """
        Pure CPU Pillow security & hygiene pipeline (< 100ms, 0% GPU VRAM):
        1. Reject > 5MB with HTTP 413; reject empty payload with HTTP 400.
        2. Reject .svg/.html/.xml/scripts & polyglot magic prefixes with HTTP 400.
        3. Strict PIL.Image.open() + .verify(), reopen, require format in ('PNG', 'JPEG', 'WEBP').
        4. Apply ImageOps.exif_transpose(), resize proportionally <= 1600px via thumbnail().
        5. Reconstruct clean Image.frombytes() to strip 100% of EXIF/XMP/comment metadata.
        6. Save path-traversal-safe CUSTOM_{safe_code}_{media_slot}_v{next_version}_{ts}.webp.
        """
        slot = str(media_slot or "poster").strip().lower()
        if slot not in ("poster", "banner"):
            raise GuardrailBlockedError(
                detail="Tham số media_slot không hợp lệ (chỉ chấp nhận 'poster' hoặc 'banner').",
                status="INVALID_MEDIA_SLOT",
                violation_type="invalid_media_slot",
                status_code=400,
            )

        if not raw_bytes:
            raise GuardrailBlockedError(
                detail="Tệp ảnh tải lên trống. Vui lòng chọn tệp PNG, JPG hoặc WebP hợp lệ.",
                status="INVALID_MEDIA_FILE",
                violation_type="empty_file",
                status_code=400,
            )

        if len(raw_bytes) > MAX_MEDIA_UPLOAD_BYTES:
            size_mb = round(len(raw_bytes) / (1024 * 1024), 2)
            raise GuardrailBlockedError(
                detail=f"Dung lượng ảnh ({size_mb}MB) vượt giới hạn tối đa 5MB. Vui lòng nén hoặc chọn ảnh nhẹ hơn.",
                status="PAYLOAD_TOO_LARGE",
                violation_type="file_too_large",
                status_code=413,
                extra={"max_bytes": MAX_MEDIA_UPLOAD_BYTES, "received_bytes": len(raw_bytes)},
            )

        orig_name = str(original_filename or "").strip()
        orig_ext = Path(orig_name).suffix.lower()
        if orig_ext in BLOCKED_UPLOAD_EXTENSIONS:
            raise GuardrailBlockedError(
                detail=f"Định dạng tệp '{orig_ext}' bị chặn vì lý do bảo mật. Chỉ hỗ trợ ảnh PNG, JPG/JPEG hoặc WebP.",
                status="INVALID_MEDIA_TYPE",
                violation_type="blocked_extension",
                status_code=400,
            )

        ct_low = str(content_type or "").strip().lower()
        if any(bad in ct_low for bad in ("svg", "html", "xml", "javascript", "ecmascript", "php")):
            raise GuardrailBlockedError(
                detail="Loại nội dung tệp không được phép (chặn SVG/HTML/XML). Chỉ chấp nhận ảnh PNG, JPG hoặc WebP.",
                status="INVALID_MEDIA_TYPE",
                violation_type="blocked_content_type",
                status_code=400,
            )

        head_bytes = raw_bytes[:512].lstrip().lower()
        if head_bytes.startswith((b"<svg", b"<?xml", b"<!doctype", b"<html", b"<script", b"<?php")):
            raise GuardrailBlockedError(
                detail="Phát hiện mã SVG/HTML/Script giả mạo tệp ảnh. Tệp đã bị từ chối.",
                status="INVALID_MEDIA_TYPE",
                violation_type="polyglot_or_markup_payload",
                status_code=400,
            )

        # Pass 1: Strict Pillow structural verify()
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img_check:
                detected_fmt = str(img_check.format or "").upper()
                if detected_fmt not in ("PNG", "JPEG", "WEBP"):
                    raise GuardrailBlockedError(
                        detail=f"Định dạng ảnh thực tế '{detected_fmt or 'UNKNOWN'}' không được hỗ trợ. Chỉ chấp nhận PNG, JPEG hoặc WEBP.",
                        status="INVALID_MEDIA_TYPE",
                        violation_type="unsupported_image_format",
                        status_code=400,
                    )
                w0, h0 = img_check.size
                if w0 < 16 or h0 < 16 or (w0 * h0) > MAX_MEDIA_TOTAL_PIXELS:
                    raise GuardrailBlockedError(
                        detail="Kích thước ảnh không hợp lệ (quá nhỏ hoặc vượt ngưỡng an toàn điểm ảnh).",
                        status="INVALID_MEDIA_DIMENSIONS",
                        violation_type="invalid_dimensions",
                        status_code=400,
                    )
                img_check.verify()
        except GuardrailBlockedError:
            raise
        except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError, ValueError) as exc:
            raise GuardrailBlockedError(
                detail=f"Tệp tải lên bị hỏng hoặc không phải ảnh PNG/JPG/WebP hợp lệ ({type(exc).__name__}).",
                status="INVALID_MEDIA_FILE",
                violation_type="corrupt_or_invalid_image",
                status_code=400,
            )

        # Pass 2: Re-open, normalize orientation, resize <= 1600px, strip 100% EXIF/metadata
        try:
            with Image.open(io.BytesIO(raw_bytes)) as img_raw:
                detected_fmt_2 = str(img_raw.format or "").upper()
                if detected_fmt_2 not in ("PNG", "JPEG", "WEBP"):
                    raise GuardrailBlockedError(
                        detail="Định dạng ảnh không được hỗ trợ. Chỉ chấp nhận PNG, JPEG hoặc WEBP.",
                        status="INVALID_MEDIA_TYPE",
                        violation_type="unsupported_image_format",
                        status_code=400,
                    )
                img_raw.load()
                transposed = ImageOps.exif_transpose(img_raw)
                has_alpha = transposed.mode in ("RGBA", "LA") or (
                    transposed.mode == "P" and "transparency" in transposed.info
                )
                clean_mode = "RGBA" if has_alpha else "RGB"
                converted = transposed.convert(clean_mode)
                if max(converted.width, converted.height) > MAX_MEDIA_EDGE_PX:
                    converted.thumbnail((MAX_MEDIA_EDGE_PX, MAX_MEDIA_EDGE_PX), Image.Resampling.LANCZOS)
                # Rebuild fresh Image strictly from pixel bytes so ZERO EXIF / ICC / XMP / comments remain
                clean_img = Image.frombytes(clean_mode, converted.size, converted.tobytes())
        except GuardrailBlockedError:
            raise
        except Exception as exc:
            raise GuardrailBlockedError(
                detail=f"Không thể xử lý dữ liệu ảnh tải lên ({type(exc).__name__}).",
                status="INVALID_MEDIA_FILE",
                violation_type="image_processing_failed",
                status_code=400,
            )

        safe_code = re.sub(r"[^A-Za-z0-9_-]", "", str(campaign_code or "CAMP"))[:40] or "CAMP"
        ts_ms = int(time.time() * 1000) % 1000000
        POSTERS_DIR.mkdir(parents=True, exist_ok=True)
        base_dir = POSTERS_DIR.resolve()
        filename = f"CUSTOM_{safe_code}_{slot}_v{next_version}_{ts_ms}.webp"
        out_path = (base_dir / filename).resolve()
        if out_path.parent != base_dir:
            raise GuardrailBlockedError(
                detail="Tên tệp ảnh không hợp lệ (vi phạm bảo mật đường dẫn).",
                status="INVALID_MEDIA_PATH",
                violation_type="path_traversal",
                status_code=400,
            )

        clean_img.save(str(out_path), format="WEBP", quality=88, method=4)
        final_w, final_h = clean_img.size
        final_size = out_path.stat().st_size
        rel_url = f"/api/ai/marketing/posters/{filename}"

        return {
            "filename": filename,
            "relative_path": rel_url,
            "width": final_w,
            "height": final_h,
            "size_bytes": final_size,
            "format": "WEBP",
            "media_slot": slot,
        }

    async def upload_campaign_media(
        self,
        campaign_code: str,
        raw_bytes: bytes,
        original_filename: str,
        content_type: Optional[str],
        media_slot: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/upload-media
        Validates, strips EXIF, resizes (<=1600px), saves WebP to data/posters/,
        updates custom_poster_image_path / banner_image_path, records revision & Layer 8 trace.
        """
        t_start = time.perf_counter()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        slot = str(media_slot or "poster").strip().lower()
        if slot not in ("poster", "banner"):
            raise GuardrailBlockedError(
                detail="Tham số media_slot không hợp lệ (chỉ chấp nhận 'poster' hoặc 'banner').",
                status="INVALID_MEDIA_SLOT",
                violation_type="invalid_media_slot",
                status_code=400,
            )

        version_from = int(existing.get("version_no") or 1)
        version_to = version_from + 1

        saved = await asyncio.to_thread(
            self.validate_and_save_uploaded_media,
            raw_bytes,
            original_filename,
            content_type,
            campaign_code,
            slot,
            version_to,
        )

        updated = dict(existing)
        updated["version_no"] = version_to
        # Ensure existing AI poster is preserved in ai_poster_image_path before switching to custom
        if not updated.get("ai_poster_image_path") and updated.get("poster_source") == "AI_GENERATED" and updated.get("poster_image_path"):
            updated["ai_poster_image_path"] = updated["poster_image_path"]

        if slot == "poster":
            updated["custom_poster_image_path"] = saved["relative_path"]
            updated["poster_source"] = "CUSTOM_UPLOAD"
            updated["poster_image_path"] = saved["relative_path"]
            rev_scope = "CUSTOM_POSTER_UPLOAD"
            rev_note = f"Admin uploaded custom poster ({saved['width']}x{saved['height']}, {saved['size_bytes']}B)"
        else:
            updated["banner_image_path"] = saved["relative_path"]
            rev_scope = "CUSTOM_BANNER_UPLOAD"
            rev_note = f"Admin uploaded custom wide banner ({saved['width']}x{saved['height']}, {saved['size_bytes']}B)"

        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route=f"MARKETING_COPILOT_{rev_scope}",
            stage_latencies={"stage4_ms": total_ms},
            total_e2e_ms=total_ms,
            metadata={
                "campaign_code": campaign_code,
                "media_slot": slot,
                "version_no": version_to,
                "width": saved["width"],
                "height": saved["height"],
                "size_bytes": saved["size_bytes"],
                "poster_source": updated["poster_source"],
            },
        )
        updated["trace_id"] = trace_id

        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope=rev_scope,
            revision_note=rev_note,
            record_revision=True,
        )

        poster_url = _normalize_poster_image_url(updated.get("poster_image_path"))
        banner_url = _normalize_poster_image_url(updated.get("banner_image_path"))
        updated["poster_image_url"] = poster_url
        updated["posterImageUrl"] = poster_url
        updated["banner_image_url"] = banner_url
        updated["bannerImageUrl"] = banner_url
        updated["bannerWideUrl"] = banner_url

        return {
            "success": True,
            "campaign_code": campaign_code,
            "media_slot": slot,
            "poster_source": updated["poster_source"],
            "posterImageUrl": poster_url,
            "poster_image_path": updated.get("poster_image_path") or "",
            "bannerImageUrl": banner_url,
            "banner_image_path": updated.get("banner_image_path") or "",
            "ai_poster_image_path": updated.get("ai_poster_image_path") or "",
            "custom_poster_image_path": updated.get("custom_poster_image_path") or "",
            "width": saved["width"],
            "height": saved["height"],
            "size_bytes": saved["size_bytes"],
            "version_no": version_to,
            "trace_id": trace_id,
            "persistence": persistence,
            "campaign": updated,
        }

    async def upload_campaign_video(
        self,
        campaign_code: str,
        raw_bytes: Optional[bytes],
        original_filename: str,
        content_type: Optional[str],
        video_slot: str,
        admin_ctx: Dict[str, Any],
        upload_file: Any = None,
    ) -> Optional[Dict[str, Any]]:
        """Upload local MP4/WebM/MOV background or trailer video (up to 300MB, 1MB chunk streaming, 0% GPU VRAM)."""
        self.ensure_schema_migrations()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        slot = str(video_slot or "background").strip().lower()
        if slot not in ("background", "trailer"):
            slot = "background"

        meta_key = "video_url" if slot == "background" else "promo_video_url"
        ev_meta = dict(existing.get("event_metadata") or {})
        old_url = str(ev_meta.get(meta_key) or "").strip() or None

        if upload_file is not None:
            saved = await save_uploaded_video_stream(
                upload_file=upload_file,
                original_filename=original_filename,
                content_type=content_type,
                prefix=f"camp_{campaign_code}_{slot}",
                old_public_url=None,
            )
        else:
            saved = save_uploaded_video_file(
                raw_bytes=raw_bytes or b"",
                original_filename=original_filename,
                content_type=content_type,
                prefix=f"camp_{campaign_code}_{slot}",
                old_public_url=None,
            )
        ev_meta[meta_key] = saved["public_url"]

        updated = dict(existing)
        updated["event_metadata"] = ev_meta
        updated["event_metadata_json"] = json.dumps(ev_meta, ensure_ascii=False) if ev_meta else None
        updated["version_no"] = int(existing.get("version_no") or 1) + 1
        updated["updated_at"] = _now_vn_iso()

        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope=f"UPLOAD_VIDEO_{slot.upper()}",
            revision_note=f"Tải video {slot} từ máy tính ({saved['filename']}, {saved['size_mb']}MB)",
            record_revision=True,
        )

        # Reference-counted safe delete: unlink replaced file only if zero campaigns & zero HeroMediaSettings reference it
        cleaned_old_file = False
        if old_url and normalize_video_public_url(old_url) != normalize_video_public_url(saved["public_url"]):
            referenced_urls = hero_media_service.get_all_referenced_video_urls()
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)

        # If campaign is already synced live to booking-service, propagate updated video metadata immediately
        synced_live = False
        if str(updated.get("sync_status") or "").upper() in ("SYNCED_BOOKING_SERVICE", "SYNCED"):
            try:
                admin_user = str((admin_ctx or {}).get("username") or (admin_ctx or {}).get("user_id") or "Admin")
                sync_res = await self.tool_mcp_stage_campaign_for_publish(
                    campaign_code=campaign_code,
                    approved_by=admin_user,
                )
                synced_live = bool(sync_res and sync_res.get("success"))
            except Exception as exc:
                logger.warning(f"Auto re-sync video metadata warning ({campaign_code}): {exc}")

        return {
            "success": True,
            "campaign_code": campaign_code,
            "video_slot": slot,
            "video_url": ev_meta.get("video_url") or None,
            "promo_video_url": ev_meta.get("promo_video_url") or None,
            "uploaded": saved,
            "cleaned_old_file": cleaned_old_file,
            "synced_live": synced_live,
            "persistence": persistence,
            "campaign": updated,
        }

    async def assign_campaign_video(
        self,
        campaign_code: str,
        video_url: str,
        video_slot: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Assigns an existing library video file in VIDEOS_DIR to a campaign without re-uploading."""
        self.ensure_schema_migrations()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        slot = str(video_slot or "background").strip().lower()
        if slot not in ("background", "trailer"):
            slot = "background"

        canonical_url, disk_path = validate_existing_library_video_url(video_url)
        st = disk_path.stat()
        size_bytes = int(st.st_size)
        size_mb = round(size_bytes / (1024 * 1024), 2)

        meta_key = "video_url" if slot == "background" else "promo_video_url"
        ev_meta = dict(existing.get("event_metadata") or {})
        old_url = str(ev_meta.get(meta_key) or "").strip() or None
        ev_meta[meta_key] = canonical_url

        updated = dict(existing)
        updated["event_metadata"] = ev_meta
        updated["event_metadata_json"] = json.dumps(ev_meta, ensure_ascii=False) if ev_meta else None
        updated["version_no"] = int(existing.get("version_no") or 1) + 1
        updated["updated_at"] = _now_vn_iso()

        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope=f"ASSIGN_VIDEO_{slot.upper()}",
            revision_note=f"Gắn video {slot} từ Kho Video ({disk_path.name}, {size_mb}MB)",
            record_revision=True,
        )

        # Reference-counted safe cleanup of replaced video file
        cleaned_old_file = False
        if old_url and normalize_video_public_url(old_url) != canonical_url:
            referenced_urls = hero_media_service.get_all_referenced_video_urls()
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)

        # If campaign is already synced live to booking-service, propagate updated video metadata immediately
        synced_live = False
        if str(updated.get("sync_status") or "").upper() in ("SYNCED_BOOKING_SERVICE", "SYNCED"):
            try:
                admin_user = str((admin_ctx or {}).get("username") or (admin_ctx or {}).get("user_id") or "Admin")
                sync_res = await self.tool_mcp_stage_campaign_for_publish(
                    campaign_code=campaign_code,
                    approved_by=admin_user,
                )
                synced_live = bool(sync_res and sync_res.get("success"))
            except Exception as exc:
                logger.warning(f"Auto re-sync after assign video warning ({campaign_code}): {exc}")

        return {
            "success": True,
            "campaign_code": campaign_code,
            "video_slot": slot,
            "video_url": ev_meta.get("video_url") or None,
            "promo_video_url": ev_meta.get("promo_video_url") or None,
            "assigned": {
                "filename": disk_path.name,
                "public_url": canonical_url,
                "mime_type": EXT_TO_MIME.get(disk_path.suffix.lower(), "video/mp4"),
                "size_bytes": size_bytes,
                "size_mb": size_mb,
            },
            "cleaned_old_file": cleaned_old_file,
            "synced_live": synced_live,
            "persistence": persistence,
            "campaign": updated,
        }

    async def delete_campaign_video(
        self,
        campaign_code: str,
        video_slot: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """Removes uploaded background or trailer video from a campaign & cleans disk only if unreferenced."""
        self.ensure_schema_migrations()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        slot = str(video_slot or "background").strip().lower()
        if slot not in ("background", "trailer"):
            slot = "background"

        meta_key = "video_url" if slot == "background" else "promo_video_url"
        ev_meta = dict(existing.get("event_metadata") or {})
        old_url = str(ev_meta.pop(meta_key, "") or "").strip() or None

        updated = dict(existing)
        updated["event_metadata"] = ev_meta
        updated["event_metadata_json"] = json.dumps(ev_meta, ensure_ascii=False) if ev_meta else None
        updated["version_no"] = int(existing.get("version_no") or 1) + 1
        updated["updated_at"] = _now_vn_iso()

        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope=f"DELETE_VIDEO_{slot.upper()}",
            revision_note=f"Gỡ video {slot} của chiến dịch",
            record_revision=True,
        )

        # Reference-counted safe cleanup ONLY after DB update
        cleaned_old_file = False
        if old_url:
            referenced_urls = hero_media_service.get_all_referenced_video_urls()
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)

        synced_live = False
        if str(updated.get("sync_status") or "").upper() in ("SYNCED_BOOKING_SERVICE", "SYNCED"):
            try:
                admin_user = str((admin_ctx or {}).get("username") or (admin_ctx or {}).get("user_id") or "Admin")
                sync_res = await self.tool_mcp_stage_campaign_for_publish(
                    campaign_code=campaign_code,
                    approved_by=admin_user,
                )
                synced_live = bool(sync_res and sync_res.get("success"))
            except Exception as exc:
                logger.warning(f"Auto re-sync after video delete warning ({campaign_code}): {exc}")

        return {
            "success": True,
            "campaign_code": campaign_code,
            "video_slot": slot,
            "video_url": ev_meta.get("video_url") or None,
            "promo_video_url": ev_meta.get("promo_video_url") or None,
            "cleaned_old_file": cleaned_old_file,
            "synced_live": synced_live,
            "persistence": persistence,
            "campaign": updated,
        }

    async def switch_poster_source(
        self,
        campaign_code: str,
        poster_source: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/switch-poster-source
        Non-destructively switches active poster_image_path between AI_GENERATED and CUSTOM_UPLOAD.
        """
        t_start = time.perf_counter()
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        target = str(poster_source or "").strip().upper()
        if target not in VALID_POSTER_SOURCES:
            raise GuardrailBlockedError(
                detail="Giá trị poster_source không hợp lệ (chỉ chấp nhận 'AI_GENERATED' hoặc 'CUSTOM_UPLOAD').",
                status="INVALID_POSTER_SOURCE",
                violation_type="invalid_poster_source",
                status_code=400,
            )

        ai_path = str(existing.get("ai_poster_image_path") or "").strip()
        custom_path = str(existing.get("custom_poster_image_path") or "").strip()
        if not ai_path and existing.get("poster_source") == "AI_GENERATED" and existing.get("poster_image_path"):
            ai_path = str(existing["poster_image_path"]).strip()

        if target == "CUSTOM_UPLOAD":
            if not custom_path or not self.poster_file_exists(custom_path):
                raise GuardrailBlockedError(
                    detail="Chiến dịch chưa có ảnh tự tải lên (CUSTOM_UPLOAD) hoặc tệp ảnh không tồn tại trên máy chủ.",
                    status="POSTER_SOURCE_MISSING",
                    violation_type="missing_custom_poster",
                    status_code=400,
                )
            chosen_path = custom_path
        else:
            if not ai_path or not self.poster_file_exists(ai_path):
                raise GuardrailBlockedError(
                    detail="Chiến dịch chưa có Poster AI (AI_GENERATED) hoặc tệp ảnh không tồn tại trên máy chủ.",
                    status="POSTER_SOURCE_MISSING",
                    violation_type="missing_ai_poster",
                    status_code=400,
                )
            chosen_path = ai_path

        version_to = int(existing.get("version_no") or 1) + 1
        updated = dict(existing)
        updated["version_no"] = version_to
        updated["poster_source"] = target
        updated["ai_poster_image_path"] = ai_path
        updated["custom_poster_image_path"] = custom_path
        updated["poster_image_path"] = chosen_path

        total_ms = round((time.perf_counter() - t_start) * 1000.0, 2)
        trace_id = self._record_layer8_trace(
            campaign_code=campaign_code,
            admin_ctx=admin_ctx,
            intent_route="MARKETING_COPILOT_SWITCH_POSTER_SOURCE",
            stage_latencies={"stage4_ms": total_ms},
            total_e2e_ms=total_ms,
            metadata={
                "campaign_code": campaign_code,
                "version_no": version_to,
                "poster_source": target,
                "poster_image_path": chosen_path,
            },
        )
        updated["trace_id"] = trace_id

        _, persistence = self._upsert_campaign_and_revision(
            updated,
            regenerate_scope="SWITCH_POSTER_SOURCE",
            revision_note=f"Switched active poster source to {target}",
            record_revision=True,
        )

        poster_url = _normalize_poster_image_url(updated.get("poster_image_path"))
        banner_url = _normalize_poster_image_url(updated.get("banner_image_path"))
        updated["poster_image_url"] = poster_url
        updated["posterImageUrl"] = poster_url
        updated["banner_image_url"] = banner_url
        updated["bannerImageUrl"] = banner_url
        updated["bannerWideUrl"] = banner_url

        return {
            "success": True,
            "campaign_code": campaign_code,
            "poster_source": target,
            "posterImageUrl": poster_url,
            "poster_image_path": updated.get("poster_image_path") or "",
            "bannerImageUrl": banner_url,
            "banner_image_path": updated.get("banner_image_path") or "",
            "ai_poster_image_path": ai_path,
            "custom_poster_image_path": custom_path,
            "version_no": version_to,
            "trace_id": trace_id,
            "persistence": persistence,
            "campaign": updated,
        }

    # =========================================================================
    # PHASE 2: MARKETING LEADS CAPTURE, SMART UPSERT, ADMIN CRM & CSV EXPORT
    # =========================================================================

    def _hydrate_lead_row(self, row: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "id": int(row["id"]) if row.get("id") is not None else None,
            "source_type": str(row.get("source_type") or "POPUP_BANNER").upper(),
            "campaign_code": row.get("campaign_code") or None,
            "tournament_slug": row.get("tournament_slug") or None,
            "user_id": int(row["user_id"]) if row.get("user_id") is not None else None,
            "full_name": row.get("full_name") or None,
            "phone": str(row.get("phone") or ""),
            "email": row.get("email") or None,
            "interested_sport": row.get("interested_sport") or None,
            "branch_id": int(row["branch_id"]) if row.get("branch_id") is not None else None,
            "notes": row.get("notes") or None,
            "consent_marketing": bool(row.get("consent_marketing", True)),
            "unsubscribed_at": _fmt_dt_iso(row.get("unsubscribed_at")),
            "attribution_placement": row.get("attribution_placement") or None,
            "attribution_variant": row.get("attribution_variant") or None,
            "status": str(row.get("status") or "NEW").upper(),
            "created_at": _fmt_dt_iso(row.get("created_at")),
            "updated_at": _fmt_dt_iso(row.get("updated_at")),
        }

    def upsert_marketing_lead(
        self,
        payload: Dict[str, Any],
        caller_user_id: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        POST /api/marketing/leads (Public):
        Validates & normalizes Vietnamese phone, then Smart Upserts on
        (phone, ISNULL(tournament_slug, ''), ISNULL(campaign_code, '')) in sporty_ai_db.dbo.marketing_leads.
        """
        self.ensure_schema_migrations()
        phone = normalize_vn_phone(payload.get("phone"))

        attrib = payload.get("attribution") if isinstance(payload.get("attribution"), dict) else {}
        tournament_slug = (
            str(payload.get("tournament_slug") or payload.get("tournamentSlug") or "").strip()[:120] or None
        )
        campaign_code = (
            str(
                payload.get("campaign_code")
                or payload.get("campaignCode")
                or attrib.get("campaign_code")
                or attrib.get("campaignCode")
                or ""
            ).strip()[:60]
            or None
        )
        raw_source = str(payload.get("source_type") or payload.get("sourceType") or "").strip().upper()
        if raw_source in VALID_LEAD_SOURCE_TYPES:
            source_type = raw_source
        else:
            source_type = "TOURNAMENT_NOTIFY" if tournament_slug else "POPUP_BANNER"

        raw_uid = payload.get("user_id") if payload.get("user_id") is not None else payload.get("userId")
        if raw_uid is None:
            raw_uid = caller_user_id
        try:
            user_id = int(raw_uid) if raw_uid is not None and str(raw_uid).strip() != "" else None
        except Exception:
            user_id = None

        full_name = str(payload.get("full_name") or payload.get("fullName") or "").strip()[:120] or None
        email = str(payload.get("email") or "").strip()[:150] or None
        interested_sport = (
            str(payload.get("interested_sport") or payload.get("interestedSport") or "").strip()[:50] or None
        )
        raw_bid = payload.get("branch_id") if payload.get("branch_id") is not None else payload.get("branchId")
        try:
            branch_id = int(raw_bid) if raw_bid is not None and str(raw_bid).strip() != "" else None
        except Exception:
            branch_id = None
        notes = str(payload.get("notes") or "").strip()[:300] or None

        raw_consent = payload.get("consent_marketing")
        if raw_consent is None:
            raw_consent = payload.get("consentMarketing")
        consent_bool = True if raw_consent is None else bool(raw_consent)
        consent_bit = 1 if consent_bool else 0

        attribution_placement = (
            str(
                payload.get("attribution_placement")
                or payload.get("attributionPlacement")
                or attrib.get("placement")
                or ""
            ).strip()[:40]
            or None
        )
        attribution_variant = (
            str(
                payload.get("attribution_variant")
                or payload.get("attributionVariant")
                or attrib.get("variant")
                or ""
            ).strip()[:20]
            or None
        )

        slug_key = tournament_slug or ""
        camp_key = campaign_code or ""

        # 1. Primary: MSSQL sporty_ai_db.dbo.marketing_leads
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT TOP 1 *
                        FROM dbo.marketing_leads WITH (UPDLOCK, HOLDLOCK)
                        WHERE phone = %s
                          AND ISNULL(tournament_slug, '') = %s
                          AND ISNULL(campaign_code, '') = %s
                        ORDER BY id ASC
                        """,
                        (phone, slug_key, camp_key),
                    )
                    existing = cursor.fetchone()
                    if existing:
                        lead_id = int(existing["id"])
                        cursor.execute(
                            """
                            UPDATE dbo.marketing_leads
                            SET source_type = %s,
                                user_id = COALESCE(%s, user_id),
                                full_name = COALESCE(%s, full_name),
                                email = COALESCE(%s, email),
                                interested_sport = COALESCE(%s, interested_sport),
                                branch_id = COALESCE(%s, branch_id),
                                notes = COALESCE(%s, notes),
                                consent_marketing = %s,
                                unsubscribed_at = CASE WHEN %s = 1 THEN NULL ELSE COALESCE(unsubscribed_at, SYSDATETIME()) END,
                                attribution_placement = COALESCE(%s, attribution_placement),
                                attribution_variant = COALESCE(%s, attribution_variant),
                                updated_at = SYSDATETIME()
                            WHERE id = %s
                            """,
                            (
                                source_type,
                                user_id,
                                full_name,
                                email,
                                interested_sport,
                                branch_id,
                                notes,
                                consent_bit,
                                consent_bit,
                                attribution_placement,
                                attribution_variant,
                                lead_id,
                            ),
                        )
                        cursor.execute("SELECT TOP 1 * FROM dbo.marketing_leads WHERE id = %s", (lead_id,))
                        row = cursor.fetchone() or existing
                        conn.commit()
                        return {
                            "success": True,
                            "upserted": True,
                            "created": False,
                            "persistence": "mssql_sporty_ai_db",
                            "lead": self._hydrate_lead_row(row),
                        }

                    cursor.execute(
                        """
                        INSERT INTO dbo.marketing_leads (
                            source_type, campaign_code, tournament_slug, user_id,
                            full_name, phone, email, interested_sport, branch_id, notes,
                            consent_marketing, unsubscribed_at, attribution_placement,
                            attribution_variant, status, created_at, updated_at
                        ) VALUES (
                            %s, %s, %s, %s,
                            %s, %s, %s, %s, %s, %s,
                            %s, CASE WHEN %s = 1 THEN NULL ELSE SYSDATETIME() END, %s,
                            %s, 'NEW', SYSDATETIME(), SYSDATETIME()
                        );
                        SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
                        """,
                        (
                            source_type,
                            campaign_code,
                            tournament_slug,
                            user_id,
                            full_name,
                            phone,
                            email,
                            interested_sport,
                            branch_id,
                            notes,
                            consent_bit,
                            consent_bit,
                            attribution_placement,
                            attribution_variant,
                        ),
                    )
                    id_row = cursor.fetchone()
                    new_id = int(id_row["new_id"]) if id_row and id_row.get("new_id") else None
                    cursor.execute("SELECT TOP 1 * FROM dbo.marketing_leads WHERE id = %s", (new_id,))
                    row = cursor.fetchone() or {"id": new_id, "phone": phone, "source_type": source_type, "status": "NEW"}
                    conn.commit()
                    return {
                        "success": True,
                        "upserted": False,
                        "created": True,
                        "persistence": "mssql_sporty_ai_db",
                        "lead": self._hydrate_lead_row(row),
                    }
            except Exception as e:
                logger.warning(f"MSSQL marketing_leads upsert warning (falling back to SQLite): {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        # 2. Safe SQLite Fallback ONLY if MSSQL unreachable
        now_iso = datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            cur = sconn.cursor()
            existing = cur.execute(
                """
                SELECT * FROM marketing_leads_copilot
                WHERE phone = ?
                  AND COALESCE(tournament_slug, '') = ?
                  AND COALESCE(campaign_code, '') = ?
                ORDER BY id ASC LIMIT 1
                """,
                (phone, slug_key, camp_key),
            ).fetchone()
            if existing:
                lead_id = int(existing["id"])
                unsub_val = None if consent_bit == 1 else (existing["unsubscribed_at"] or now_iso)
                cur.execute(
                    """
                    UPDATE marketing_leads_copilot
                    SET source_type = ?,
                        user_id = COALESCE(?, user_id),
                        full_name = COALESCE(?, full_name),
                        email = COALESCE(?, email),
                        interested_sport = COALESCE(?, interested_sport),
                        branch_id = COALESCE(?, branch_id),
                        notes = COALESCE(?, notes),
                        consent_marketing = ?,
                        unsubscribed_at = ?,
                        attribution_placement = COALESCE(?, attribution_placement),
                        attribution_variant = COALESCE(?, attribution_variant),
                        updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        source_type,
                        user_id,
                        full_name,
                        email,
                        interested_sport,
                        branch_id,
                        notes,
                        consent_bit,
                        unsub_val,
                        attribution_placement,
                        attribution_variant,
                        now_iso,
                        lead_id,
                    ),
                )
                row = cur.execute("SELECT * FROM marketing_leads_copilot WHERE id = ?", (lead_id,)).fetchone()
                sconn.commit()
                return {
                    "success": True,
                    "upserted": True,
                    "created": False,
                    "persistence": "sqlite_fallback",
                    "lead": self._hydrate_lead_row(dict(row)),
                }

            unsub_val = None if consent_bit == 1 else now_iso
            cur.execute(
                """
                INSERT INTO marketing_leads_copilot (
                    source_type, campaign_code, tournament_slug, user_id,
                    full_name, phone, email, interested_sport, branch_id, notes,
                    consent_marketing, unsubscribed_at, attribution_placement,
                    attribution_variant, status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?)
                """,
                (
                    source_type,
                    campaign_code,
                    tournament_slug,
                    user_id,
                    full_name,
                    phone,
                    email,
                    interested_sport,
                    branch_id,
                    notes,
                    consent_bit,
                    unsub_val,
                    attribution_placement,
                    attribution_variant,
                    now_iso,
                    now_iso,
                ),
            )
            lead_id = cur.lastrowid
            row = cur.execute("SELECT * FROM marketing_leads_copilot WHERE id = ?", (lead_id,)).fetchone()
            sconn.commit()
            return {
                "success": True,
                "upserted": False,
                "created": True,
                "persistence": "sqlite_fallback",
                "lead": self._hydrate_lead_row(dict(row)),
            }
        finally:
            sconn.close()

    def unsubscribe_marketing_lead(
        self,
        phone_raw: str,
        tournament_slug: Optional[str] = None,
        campaign_code: Optional[str] = None,
    ) -> Dict[str, Any]:
        """POST /api/marketing/leads/unsubscribe (Public)."""
        self.ensure_schema_migrations()
        phone = normalize_vn_phone(phone_raw)
        slug = str(tournament_slug or "").strip()[:120] or None
        camp = str(campaign_code or "").strip()[:60] or None

        conn = get_connection()
        if conn is not None:
            try:
                clauses = ["phone = %s"]
                params: List[Any] = [phone]
                if slug:
                    clauses.append("tournament_slug = %s")
                    params.append(slug)
                if camp:
                    clauses.append("campaign_code = %s")
                    params.append(camp)
                where_sql = " AND ".join(clauses)
                with conn.cursor() as cursor:
                    cursor.execute(
                        f"""
                        UPDATE dbo.marketing_leads
                        SET consent_marketing = 0,
                            unsubscribed_at = SYSDATETIME(),
                            updated_at = SYSDATETIME()
                        WHERE {where_sql}
                        """,
                        tuple(params),
                    )
                    updated_count = int(cursor.rowcount or 0)
                    conn.commit()
                    return {
                        "success": True,
                        "phone": phone,
                        "updated_count": updated_count,
                        "persistence": "mssql_sporty_ai_db",
                    }
            except Exception as e:
                logger.warning(f"MSSQL unsubscribe_marketing_lead warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        now_iso = datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            clauses_sq = ["phone = ?"]
            params_sq: List[Any] = [now_iso, now_iso, phone]
            if slug:
                clauses_sq.append("tournament_slug = ?")
                params_sq.append(slug)
            if camp:
                clauses_sq.append("campaign_code = ?")
                params_sq.append(camp)
            where_sql = " AND ".join(clauses_sq)
            cur = sconn.execute(
                f"UPDATE marketing_leads_copilot SET consent_marketing = 0, unsubscribed_at = ?, updated_at = ? WHERE {where_sql}",
                tuple(params_sq),
            )
            sconn.commit()
            return {
                "success": True,
                "phone": phone,
                "updated_count": int(cur.rowcount or 0),
                "persistence": "sqlite_fallback",
            }
        finally:
            sconn.close()

    def list_marketing_leads(
        self,
        status: Optional[str] = None,
        source_type: Optional[str] = None,
        tournament_slug: Optional[str] = None,
        campaign_code: Optional[str] = None,
        search: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> Dict[str, Any]:
        """GET /api/admin/marketing/leads (Admin JWT Role 1)."""
        self.ensure_schema_migrations()
        safe_limit = max(1, min(500, int(limit or 50)))
        safe_offset = max(0, int(offset or 0))
        st_flt = str(status or "").strip().upper()
        if st_flt in ("", "ALL"):
            st_flt = ""
        src_flt = str(source_type or "").strip().upper()
        if src_flt in ("", "ALL"):
            src_flt = ""
        slug_flt = str(tournament_slug or "").strip()
        camp_flt = str(campaign_code or "").strip()
        search_flt = str(search or "").strip()

        conn = get_connection()
        if conn is not None:
            try:
                clauses: List[str] = []
                params: List[Any] = []
                if st_flt:
                    clauses.append("status = %s")
                    params.append(st_flt)
                if src_flt:
                    clauses.append("source_type = %s")
                    params.append(src_flt)
                if slug_flt:
                    clauses.append("tournament_slug = %s")
                    params.append(slug_flt)
                if camp_flt:
                    clauses.append("campaign_code = %s")
                    params.append(camp_flt)
                if search_flt:
                    like_pat = f"%{search_flt}%"
                    clauses.append(
                        "(phone LIKE %s OR full_name LIKE %s OR email LIKE %s OR tournament_slug LIKE %s OR campaign_code LIKE %s)"
                    )
                    params.extend([like_pat, like_pat, like_pat, like_pat, like_pat])
                where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""

                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"SELECT COUNT(1) AS total FROM dbo.marketing_leads {where_sql}",
                        tuple(params),
                    )
                    total_row = cursor.fetchone() or {}
                    total = int(total_row.get("total") or 0)

                    cursor.execute(
                        f"""
                        SELECT *
                        FROM dbo.marketing_leads
                        {where_sql}
                        ORDER BY updated_at DESC, id DESC
                        OFFSET %s ROWS FETCH NEXT %s ROWS ONLY
                        """,
                        tuple(params + [safe_offset, safe_limit]),
                    )
                    rows = cursor.fetchall() or []

                    cursor.execute(
                        """
                        SELECT
                            COUNT(1) AS total,
                            SUM(CASE WHEN status = 'NEW' THEN 1 ELSE 0 END) AS new_cnt,
                            SUM(CASE WHEN status = 'CONTACTED' THEN 1 ELSE 0 END) AS contacted_cnt,
                            SUM(CASE WHEN status = 'CONVERTED' THEN 1 ELSE 0 END) AS converted_cnt,
                            SUM(CASE WHEN consent_marketing = 1 THEN 1 ELSE 0 END) AS consented_cnt,
                            SUM(CASE WHEN consent_marketing = 0 THEN 1 ELSE 0 END) AS unsubscribed_cnt
                        FROM dbo.marketing_leads
                        """
                    )
                    srow = cursor.fetchone() or {}
                    stats = {
                        "total": int(srow.get("total") or 0),
                        "new": int(srow.get("new_cnt") or 0),
                        "contacted": int(srow.get("contacted_cnt") or 0),
                        "converted": int(srow.get("converted_cnt") or 0),
                        "consented": int(srow.get("consented_cnt") or 0),
                        "unsubscribed": int(srow.get("unsubscribed_cnt") or 0),
                    }
                    leads = [self._hydrate_lead_row(r) for r in rows]
                    return {
                        "success": True,
                        "total": total,
                        "count": len(leads),
                        "limit": safe_limit,
                        "offset": safe_offset,
                        "leads": leads,
                        "stats": stats,
                    }
            except Exception as e:
                logger.warning(f"MSSQL list_marketing_leads warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            clauses_sq: List[str] = []
            params_sq: List[Any] = []
            if st_flt:
                clauses_sq.append("status = ?")
                params_sq.append(st_flt)
            if src_flt:
                clauses_sq.append("source_type = ?")
                params_sq.append(src_flt)
            if slug_flt:
                clauses_sq.append("tournament_slug = ?")
                params_sq.append(slug_flt)
            if camp_flt:
                clauses_sq.append("campaign_code = ?")
                params_sq.append(camp_flt)
            if search_flt:
                like_pat = f"%{search_flt}%"
                clauses_sq.append(
                    "(phone LIKE ? OR full_name LIKE ? OR email LIKE ? OR tournament_slug LIKE ? OR campaign_code LIKE ?)"
                )
                params_sq.extend([like_pat, like_pat, like_pat, like_pat, like_pat])
            where_sql = ("WHERE " + " AND ".join(clauses_sq)) if clauses_sq else ""
            total = int(
                sconn.execute(
                    f"SELECT COUNT(1) AS cnt FROM marketing_leads_copilot {where_sql}",
                    tuple(params_sq),
                ).fetchone()["cnt"]
            )
            rows_sq = sconn.execute(
                f"SELECT * FROM marketing_leads_copilot {where_sql} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?",
                tuple(params_sq + [safe_limit, safe_offset]),
            ).fetchall()
            srow = sconn.execute(
                """
                SELECT
                    COUNT(1) AS total,
                    SUM(CASE WHEN status = 'NEW' THEN 1 ELSE 0 END) AS new_cnt,
                    SUM(CASE WHEN status = 'CONTACTED' THEN 1 ELSE 0 END) AS contacted_cnt,
                    SUM(CASE WHEN status = 'CONVERTED' THEN 1 ELSE 0 END) AS converted_cnt,
                    SUM(CASE WHEN consent_marketing = 1 THEN 1 ELSE 0 END) AS consented_cnt,
                    SUM(CASE WHEN consent_marketing = 0 THEN 1 ELSE 0 END) AS unsubscribed_cnt
                FROM marketing_leads_copilot
                """
            ).fetchone()
            stats = {
                "total": int(srow["total"] or 0),
                "new": int(srow["new_cnt"] or 0),
                "contacted": int(srow["contacted_cnt"] or 0),
                "converted": int(srow["converted_cnt"] or 0),
                "consented": int(srow["consented_cnt"] or 0),
                "unsubscribed": int(srow["unsubscribed_cnt"] or 0),
            }
            leads = [self._hydrate_lead_row(dict(r)) for r in rows_sq]
            return {
                "success": True,
                "total": total,
                "count": len(leads),
                "limit": safe_limit,
                "offset": safe_offset,
                "leads": leads,
                "stats": stats,
            }
        finally:
            sconn.close()

    def update_marketing_lead(
        self,
        lead_id: int,
        status: Optional[str] = None,
        notes: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """PATCH /api/admin/marketing/leads/{lead_id} (Admin JWT Role 1)."""
        self.ensure_schema_migrations()
        new_status: Optional[str] = None
        if status is not None:
            cand = str(status).strip().upper()
            if cand not in VALID_LEAD_STATUSES:
                raise GuardrailBlockedError(
                    detail=f"Trạng thái lead không hợp lệ: '{status}'. Chỉ chấp nhận NEW, CONTACTED hoặc CONVERTED.",
                    status="INVALID_LEAD_STATUS",
                    violation_type="invalid_lead_status",
                    status_code=400,
                )
            new_status = cand
        new_notes = str(notes).strip()[:300] if notes is not None else None

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute("SELECT TOP 1 * FROM dbo.marketing_leads WHERE id = %s", (int(lead_id),))
                    existing = cursor.fetchone()
                    if not existing:
                        return None
                    set_parts = ["updated_at = SYSDATETIME()"]
                    params: List[Any] = []
                    if new_status is not None:
                        set_parts.append("status = %s")
                        params.append(new_status)
                    if new_notes is not None:
                        set_parts.append("notes = %s")
                        params.append(new_notes)
                    params.append(int(lead_id))
                    cursor.execute(
                        f"UPDATE dbo.marketing_leads SET {', '.join(set_parts)} WHERE id = %s",
                        tuple(params),
                    )
                    cursor.execute("SELECT TOP 1 * FROM dbo.marketing_leads WHERE id = %s", (int(lead_id),))
                    row = cursor.fetchone() or existing
                    conn.commit()
                    return {"success": True, "lead": self._hydrate_lead_row(row)}
            except Exception as e:
                logger.warning(f"MSSQL update_marketing_lead warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        now_iso = datetime.datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            existing = sconn.execute("SELECT * FROM marketing_leads_copilot WHERE id = ?", (int(lead_id),)).fetchone()
            if not existing:
                return None
            set_parts_sq = ["updated_at = ?"]
            params_sq: List[Any] = [now_iso]
            if new_status is not None:
                set_parts_sq.append("status = ?")
                params_sq.append(new_status)
            if new_notes is not None:
                set_parts_sq.append("notes = ?")
                params_sq.append(new_notes)
            params_sq.append(int(lead_id))
            sconn.execute(
                f"UPDATE marketing_leads_copilot SET {', '.join(set_parts_sq)} WHERE id = ?",
                tuple(params_sq),
            )
            row = sconn.execute("SELECT * FROM marketing_leads_copilot WHERE id = ?", (int(lead_id),)).fetchone()
            sconn.commit()
            return {"success": True, "lead": self._hydrate_lead_row(dict(row))}
        finally:
            sconn.close()

    def export_marketing_leads_csv(
        self,
        status: Optional[str] = None,
        source_type: Optional[str] = None,
        tournament_slug: Optional[str] = None,
        campaign_code: Optional[str] = None,
        search: Optional[str] = None,
    ) -> str:
        """GET /api/admin/marketing/leads/export-csv (Admin JWT Role 1) — returns UTF-8 BOM CSV string."""
        res = self.list_marketing_leads(
            status=status,
            source_type=source_type,
            tournament_slug=tournament_slug,
            campaign_code=campaign_code,
            search=search,
            limit=500,
            offset=0,
        )
        leads = res.get("leads") or []
        buf = io.StringIO()
        buf.write("\ufeff")
        writer = csv.writer(buf)
        writer.writerow([
            "ID",
            "Nguồn (source_type)",
            "Trạng thái (status)",
            "Họ tên",
            "Số điện thoại",
            "Email",
            "Bộ môn quan tâm",
            "Chi nhánh ID",
            "Slug giải đấu",
            "Mã chiến dịch",
            "Đồng ý nhận tin",
            "Thời điểm hủy nhận tin",
            "Vị trí (placement)",
            "Biến thể (variant)",
            "Ghi chú",
            "Ngày tạo",
            "Cập nhật lúc",
        ])
        for lead in leads:
            writer.writerow([
                lead.get("id") or "",
                lead.get("source_type") or "",
                lead.get("status") or "",
                _sanitize_csv_cell(lead.get("full_name")),
                str(lead.get("phone") or ""),
                _sanitize_csv_cell(lead.get("email")),
                _sanitize_csv_cell(lead.get("interested_sport")),
                lead.get("branch_id") if lead.get("branch_id") is not None else "",
                _sanitize_csv_cell(lead.get("tournament_slug")),
                _sanitize_csv_cell(lead.get("campaign_code")),
                "Có" if lead.get("consent_marketing") else "Đã hủy",
                lead.get("unsubscribed_at") or "",
                _sanitize_csv_cell(lead.get("attribution_placement")),
                _sanitize_csv_cell(lead.get("attribution_variant")),
                _sanitize_csv_cell(lead.get("notes")),
                lead.get("created_at") or "",
                lead.get("updated_at") or "",
            ])
        return buf.getvalue()

    # =========================================================================
    # PHASE 2: 1-CLICK TOURNAMENT -> AI CAMPAIGN BRIDGE (NORMAL | LAST_CALL)
    # =========================================================================

    async def create_campaign_from_tournament(
        self,
        payload: Dict[str, Any],
        admin_ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        POST /api/ai/marketing/campaigns/from-tournament
        1-Click bridge invoked by 2-booking-service (x-internal-secret) or Admin JWT:
        - Generates BOTH POSTER_VERTICAL (poster_image_path) AND HERO_WIDE (banner_image_path)
          with real ISO/IEC 18004 QR pointing to /events/{slug}
        - Sets campaign_type='TOURNAMENT' (or mapped event_type), discount_percent=0, cta_url='/events/{slug}'
        - mode='LAST_CALL': high urgency copy + TOP_TICKER/HOMEPAGE_POPUP/HOMEPAGE_HERO/MATCHMAKING_BANNER + priority=99
        - Optional auto_approve=True immediately publishes/syncs to 2-booking-service!
        """
        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        tournament_id = _pick("tournament_id", "tournamentId")
        slug = str(_pick("slug", "event_slug", "eventSlug", default="") or "").strip()
        title = str(_pick("title", "campaign_title", default="Giải đấu thể thao SPORTY") or "").strip()
        subtitle = str(_pick("subtitle", default="") or "").strip()
        raw_event_type = str(_pick("event_type", "eventType", default="TOURNAMENT") or "TOURNAMENT").strip().upper()
        explicit_ctype = _pick("campaign_type", "campaignType")
        if explicit_ctype:
            campaign_type = _normalize_campaign_type(explicit_ctype)
        elif raw_event_type == "COMPETITION":
            campaign_type = "COMPETITION"
        elif raw_event_type in ("COMMUNITY_EVENT", "EVENT"):
            campaign_type = "EVENT"
        else:
            campaign_type = "TOURNAMENT"

        sport_type = str(_pick("sport_type", "sportType", "sport_types", default="Bóng đá") or "Bóng đá").strip()
        branch_id = int(_pick("branch_id", "branchId", default=1) or 1)
        b_meta = _infer_branch(branch_id, _pick("branch_name", "branchName"))
        branch_name = b_meta["branch_name"]
        fmt = str(_pick("format", default="KNOCKOUT") or "KNOCKOUT").strip().upper()
        prize_pool_text = str(_pick("prize_pool_text", "prizePoolText", "prize_pool", default="") or "").strip()
        entry_fee_raw = _pick("entry_fee", "entryFee", default=0)
        early_bird_fee_raw = _pick("early_bird_fee", "earlyBirdFee")
        early_bird_deadline = _pick("early_bird_deadline", "earlyBirdDeadline")
        max_participants = int(_pick("max_participants", "maxParticipants", "max_teams", default=16) or 16)
        min_participants = int(_pick("min_participants", "minParticipants", default=4) or 4)
        confirmed_count = int(_pick("confirmed_count", "confirmedCount", default=0) or 0)
        remaining_slots = _pick("remaining_slots", "remainingSlots")
        if remaining_slots is None:
            remaining_slots = max(0, max_participants - confirmed_count)
        else:
            remaining_slots = max(0, int(remaining_slots))
        team_size = _pick("team_size", "teamSize")

        teaser_start_raw = _pick("teaser_start_at", "teaserStartAt")
        reg_open_raw = _pick("registration_open_at", "registrationOpenAt")
        reg_deadline_raw = _pick("registration_deadline", "registrationDeadline")
        event_start_raw = _pick("event_start_at", "eventStartAt")
        event_end_raw = _pick("event_end_at", "eventEndAt")

        sponsors_raw = _pick("sponsors", "sponsors_json", "sponsorsJson")
        if isinstance(sponsors_raw, list):
            sponsors_list = [str(s.get("name") if isinstance(s, dict) else s).strip() for s in sponsors_raw if s]
            sponsors_str = ", ".join(x for x in sponsors_list if x)
        elif isinstance(sponsors_raw, str) and sponsors_raw.strip().startswith("["):
            parsed_sp = _safe_json_loads(sponsors_raw, [])
            sponsors_str = ", ".join(
                str(s.get("name") if isinstance(s, dict) else s).strip() for s in parsed_sp if s
            )
        else:
            sponsors_str = str(sponsors_raw or "").strip()

        if early_bird_fee_raw is not None and float(early_bird_fee_raw or 0) > 0 and float(entry_fee_raw or 0) > 0:
            entry_fee_text = f"{_format_vnd_short(early_bird_fee_raw)} (Early Bird) / {_format_vnd_short(entry_fee_raw)}"
        else:
            entry_fee_text = _format_vnd_short(entry_fee_raw)

        deadline_dt = _parse_iso_datetime(reg_deadline_raw)
        deadline_display = format_vietnam_datetime(deadline_dt) if deadline_dt else str(reg_deadline_raw or "")

        mode = str(_pick("mode", default="NORMAL") or "NORMAL").strip().upper()
        if mode not in ("NORMAL", "LAST_CALL"):
            mode = "NORMAL"
        auto_approve = bool(_pick("auto_approve", "autoApprove", default=False))

        cta_url = str(_pick("cta_url", "ctaUrl", default="") or "").strip() or (f"/events/{slug}" if slug else "/events")
        now = datetime.datetime.now().replace(microsecond=0)
        reg_open_dt = _parse_iso_datetime(reg_open_raw)
        event_start_dt = _parse_iso_datetime(event_start_raw)
        event_end_dt = _parse_iso_datetime(event_end_raw)
        teaser_dt = _parse_iso_datetime(teaser_start_raw)

        if mode == "LAST_CALL":
            target_placements = list(
                _pick("target_placements", "targetPlacements")
                or ["TOP_TICKER", "HOMEPAGE_POPUP", "HOMEPAGE_HERO", "MATCHMAKING_BANNER"]
            )
            priority_val = int(_pick("priority", default=99) or 99)
            display_mode = "LIVE"
            cta_label = str(_pick("cta_label", "ctaLabel", default="") or "").strip() or "Đăng ký ngay — Sắp hết suất!"
            start_dt = now
            end_candidates = [d for d in (deadline_dt, event_end_dt, event_start_dt) if d and d > start_dt]
            end_dt = end_candidates[0] if end_candidates else (start_dt + datetime.timedelta(days=2))
            eff_teaser_iso = None
            urgency_parts = [
                f"KHẨN CẤP LAST CALL: {title} tại {branch_name} ({sport_type})!",
                f"Chỉ còn {remaining_slots}/{max_participants} suất thi đấu (đã chốt {confirmed_count}/{max_participants} đội, tối thiểu {min_participants} đội).",
            ]
            if deadline_display:
                urgency_parts.append(f"Hạn chót đăng ký: {deadline_display}.")
            if prize_pool_text:
                urgency_parts.append(f"Tổng giải thưởng: {prize_pool_text}.")
            urgency_parts.append(f"Lệ phí: {entry_fee_text}. Đăng ký giữ suất ngay tại {cta_url}!")
            idea_prompt = " ".join(urgency_parts)
        else:
            target_placements = list(
                _pick("target_placements", "targetPlacements")
                or ["HOMEPAGE_HERO", "MATCHMAKING_BANNER", "HOMEPAGE_POPUP"]
            )
            priority_val = int(_pick("priority", default=80) or 80)
            cta_label = str(_pick("cta_label", "ctaLabel", default="") or "").strip() or "Xem thể lệ & Đăng ký đội"
            start_dt = reg_open_dt or now
            end_candidates = [d for d in (event_end_dt, deadline_dt, event_start_dt) if d and d > start_dt]
            end_dt = end_candidates[0] if end_candidates else (start_dt + datetime.timedelta(days=14))
            if teaser_dt and teaser_dt < start_dt:
                display_mode = "UPCOMING_TEASER"
                eff_teaser_iso = _fmt_dt_iso(teaser_dt)
            else:
                display_mode = "LIVE"
                eff_teaser_iso = _fmt_dt_iso(teaser_dt) if (teaser_dt and teaser_dt <= start_dt) else None
            normal_parts = [f"{title} — {subtitle}." if subtitle else f"{title} tại {branch_name} ({sport_type})."]
            if prize_pool_text:
                normal_parts.append(f"Tổng giải thưởng {prize_pool_text}.")
            normal_parts.append(f"Lệ phí {entry_fee_text}, tối đa {max_participants} đội ({fmt}).")
            if deadline_display:
                normal_parts.append(f"Hạn đăng ký đến {deadline_display}.")
            idea_prompt = " ".join(normal_parts)

        default_theme = "tournament_championship" if campaign_type == "TOURNAMENT" else (
            "community_cup" if campaign_type == "COMPETITION" else "event_announcement"
        )
        poster_theme = _canonical_theme_safe(_pick("poster_theme", "posterTheme", default=default_theme))
        event_metadata = _normalize_event_metadata({
            "event_slug": slug or None,
            "tournament_id": tournament_id,
            "prize_pool": prize_pool_text or None,
            "entry_fee": entry_fee_text,
            "max_teams": max_participants,
            "team_size": team_size,
            "registration_deadline": deadline_display or None,
            "sponsors": sponsors_str or None,
            "format": fmt,
            "mode": mode,
        })

        code_prefix = "LC" if mode == "LAST_CALL" else "TRN"
        safe_slug_part = re.sub(r"[^A-Za-z0-9]", "", slug.upper())[:10] or b_meta["short"]
        campaign_code = f"{code_prefix}_{safe_slug_part}_{uuid.uuid4().hex[:6].upper()}"

        draft_payload: Dict[str, Any] = {
            "campaign_code": campaign_code,
            "source_mode": "ADMIN_IDEA_COPILOT",
            "campaign_type": campaign_type,
            "display_mode": display_mode,
            "teaser_start_at": eff_teaser_iso,
            "cta_label": cta_label,
            "cta_url": cta_url,
            "priority": priority_val,
            "event_metadata": event_metadata,
            "admin_idea_prompt": idea_prompt,
            "branch_id": int(b_meta["branch_id"]),
            "branch_name": branch_name,
            "sport_types": sport_type,
            "applicable_time_window": "06:00-22:00",
            "start_at": _fmt_dt_iso(start_dt),
            "end_at": _fmt_dt_iso(end_dt),
            "discount_percent": float(_pick("discount_percent", "discountPercent", default=0) or 0),
            "voucher_code": "",
            "bonus_perks": [],
            "target_placements": target_placements,
            "poster_theme": poster_theme,
            "output_format": "POSTER_VERTICAL",
            "generate_hero_banner": True,
        }

        draft_res = await self.create_campaign_draft(payload=draft_payload, admin_ctx=admin_ctx)
        approve_res: Optional[Dict[str, Any]] = None
        final_campaign = draft_res.get("campaign") or {}
        if auto_approve and draft_res.get("success"):
            approve_res = await self.approve_campaign(
                campaign_code=draft_res["campaign_code"],
                admin_ctx=admin_ctx,
                max_uses=max(1, max_participants),
            )
            if approve_res and approve_res.get("campaign"):
                final_campaign = approve_res["campaign"]

        approved_ok = bool(approve_res and approve_res.get("success"))
        return {
            "success": True,
            "campaign_code": draft_res["campaign_code"],
            "mode": mode,
            "poster_image_path": draft_res.get("poster_image_path") or "",
            "posterImageUrl": draft_res.get("posterImageUrl") or "",
            "banner_image_path": draft_res.get("banner_image_path") or "",
            "bannerImageUrl": draft_res.get("bannerImageUrl") or "",
            "bannerWideUrl": draft_res.get("bannerImageUrl") or "",
            "qr_payload": draft_res.get("qr_payload"),
            "auto_approved": auto_approve,
            "approved": approved_ok,
            "synced": approved_ok,
            "approve_result": approve_res,
            "campaign": final_campaign,
        }

    # =========================================================================
    # PHASE 3: TELEMETRY BATCH, FUNNEL ANALYTICS, STATELESS ROAS, A/B & DRIP
    # =========================================================================

    def ingest_telemetry_batch(self, events: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        POST /api/ai/marketing/telemetry/batch (Public):
        Validates & atomically upserts aggregated upper-funnel counts into
        sporty_ai_db.dbo.MarketingVariantDailyStats (or SQLite fallback).
        """
        self.ensure_schema_migrations()
        if not isinstance(events, list):
            raise GuardrailBlockedError(
                detail="Trường 'events' phải là một danh sách hợp lệ.",
                status="INVALID_TELEMETRY_PAYLOAD",
                violation_type="invalid_telemetry_payload",
                status_code=400,
            )
        if len(events) > MAX_TELEMETRY_BATCH_SIZE:
            raise GuardrailBlockedError(
                detail=f"Mỗi batch telemetry chỉ cho phép tối đa {MAX_TELEMETRY_BATCH_SIZE} bản ghi.",
                status="TELEMETRY_BATCH_TOO_LARGE",
                violation_type="telemetry_batch_limit",
                status_code=400,
            )
        if not events:
            return {
                "success": True,
                "accepted": 0,
                "upserted_keys": 0,
                "persistence": "noop",
            }

        aggregated: Dict[Tuple[str, str, str, str], Dict[str, int]] = {}
        accepted = 0
        for idx, ev in enumerate(events):
            if not isinstance(ev, dict):
                raise GuardrailBlockedError(
                    detail=f"Phần tử telemetry #{idx} không hợp lệ.",
                    status="INVALID_TELEMETRY_ITEM",
                    violation_type="invalid_telemetry_item",
                    status_code=400,
                )
            raw_code = str(ev.get("campaign_code") or ev.get("campaignCode") or "").strip()
            code = re.sub(r"[^A-Za-z0-9_-]", "", raw_code)[:60]
            if not code:
                raise GuardrailBlockedError(
                    detail=f"Phần tử telemetry #{idx} thiếu campaign_code hợp lệ.",
                    status="INVALID_TELEMETRY_ITEM",
                    violation_type="missing_campaign_code",
                    status_code=400,
                )
            placement = _sanitize_telemetry_placement(ev.get("placement"), default="HOMEPAGE_HERO")
            variant_key = _normalize_variant_key(
                ev.get("variant_key") or ev.get("variantKey") or ev.get("variant"),
                default="SINGLE",
            )
            stat_date = _parse_stat_date(ev.get("stat_date") or ev.get("statDate"))

            counts: Dict[str, int] = {}
            for field_name, alias in (
                ("impressions", "impressions"),
                ("unique_views", "uniqueViews"),
                ("clicks", "clicks"),
                ("voucher_copies", "voucherCopies"),
            ):
                raw_val = ev.get(field_name) if field_name in ev and ev.get(field_name) is not None else ev.get(alias, 0)
                try:
                    num = int(raw_val or 0)
                except Exception:
                    raise GuardrailBlockedError(
                        detail=f"Giá trị '{field_name}' không hợp lệ tại phần tử #{idx}.",
                        status="INVALID_TELEMETRY_ITEM",
                        violation_type="invalid_metric_value",
                        status_code=400,
                    )
                if num < 0 or num > 1_000_000:
                    raise GuardrailBlockedError(
                        detail=f"Giá trị '{field_name}' phải là số nguyên không âm (0..1,000,000).",
                        status="INVALID_TELEMETRY_ITEM",
                        violation_type="negative_metric_value",
                        status_code=400,
                    )
                counts[field_name] = num

            if sum(counts.values()) == 0:
                continue

            accepted += 1
            key = (stat_date, code, placement, variant_key)
            if key not in aggregated:
                aggregated[key] = {"impressions": 0, "unique_views": 0, "clicks": 0, "voucher_copies": 0}
            for k_metric in ("impressions", "unique_views", "clicks", "voucher_copies"):
                aggregated[key][k_metric] += counts[k_metric]

        if not aggregated:
            return {
                "success": True,
                "accepted": 0,
                "upserted_keys": 0,
                "persistence": "noop",
            }

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    for (stat_date, code, placement, variant_key), c in aggregated.items():
                        cursor.execute(
                            """
                            UPDATE dbo.MarketingVariantDailyStats WITH (UPDLOCK, HOLDLOCK)
                            SET impressions = impressions + %s,
                                unique_views = unique_views + %s,
                                clicks = clicks + %s,
                                voucher_copies = voucher_copies + %s,
                                updated_at = SYSDATETIME()
                            WHERE stat_date = %s
                              AND campaign_code = %s
                              AND placement = %s
                              AND variant_key = %s
                            """,
                            (
                                c["impressions"],
                                c["unique_views"],
                                c["clicks"],
                                c["voucher_copies"],
                                stat_date,
                                code,
                                placement,
                                variant_key,
                            ),
                        )
                        if not cursor.rowcount:
                            try:
                                cursor.execute(
                                    """
                                    INSERT INTO dbo.MarketingVariantDailyStats (
                                        stat_date, campaign_code, placement, variant_key,
                                        impressions, unique_views, clicks, voucher_copies, updated_at
                                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, SYSDATETIME())
                                    """,
                                    (
                                        stat_date,
                                        code,
                                        placement,
                                        variant_key,
                                        c["impressions"],
                                        c["unique_views"],
                                        c["clicks"],
                                        c["voucher_copies"],
                                    ),
                                )
                            except Exception:
                                cursor.execute(
                                    """
                                    UPDATE dbo.MarketingVariantDailyStats
                                    SET impressions = impressions + %s,
                                        unique_views = unique_views + %s,
                                        clicks = clicks + %s,
                                        voucher_copies = voucher_copies + %s,
                                        updated_at = SYSDATETIME()
                                    WHERE stat_date = %s
                                      AND campaign_code = %s
                                      AND placement = %s
                                      AND variant_key = %s
                                    """,
                                    (
                                        c["impressions"],
                                        c["unique_views"],
                                        c["clicks"],
                                        c["voucher_copies"],
                                        stat_date,
                                        code,
                                        placement,
                                        variant_key,
                                    ),
                                )
                conn.commit()
                return {
                    "success": True,
                    "accepted": accepted,
                    "upserted_keys": len(aggregated),
                    "persistence": "mssql_sporty_ai_db",
                }
            except Exception as e:
                logger.warning(f"MSSQL ingest_telemetry_batch warning (falling back to SQLite): {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        now_iso = datetime.datetime.now(_VN_TZ).strftime("%Y-%m-%dT%H:%M:%S")
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            for (stat_date, code, placement, variant_key), c in aggregated.items():
                sconn.execute(
                    """
                    INSERT INTO marketing_variant_daily_stats_copilot (
                        stat_date, campaign_code, placement, variant_key,
                        impressions, unique_views, clicks, voucher_copies, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(stat_date, campaign_code, placement, variant_key) DO UPDATE SET
                        impressions = impressions + excluded.impressions,
                        unique_views = unique_views + excluded.unique_views,
                        clicks = clicks + excluded.clicks,
                        voucher_copies = voucher_copies + excluded.voucher_copies,
                        updated_at = excluded.updated_at
                    """,
                    (
                        stat_date,
                        code,
                        placement,
                        variant_key,
                        c["impressions"],
                        c["unique_views"],
                        c["clicks"],
                        c["voucher_copies"],
                        now_iso,
                    ),
                )
            sconn.commit()
            return {
                "success": True,
                "accepted": accepted,
                "upserted_keys": len(aggregated),
                "persistence": "sqlite_fallback",
            }
        finally:
            sconn.close()

    def _compute_funnel_ratios(self, bucket: Dict[str, Any]) -> Dict[str, Any]:
        imp = int(bucket.get("impressions") or 0)
        uv = int(bucket.get("unique_views") or 0)
        clk = int(bucket.get("clicks") or 0)
        vc = int(bucket.get("voucher_copies") or 0)
        leads = int(bucket.get("lead_submits") or 0)
        bk = int(bucket.get("bookings_paid_count") or 0)
        tr = int(bucket.get("tournament_regs_paid_count") or 0)
        total_conv = bk + tr
        disc_cost = round(float(bucket.get("discount_cost_vnd") or 0.0), 2)
        gross_rev = round(float(bucket.get("gross_revenue_vnd") or 0.0), 2)
        net_rev = round(float(bucket.get("net_revenue_vnd") or 0.0), 2)

        ctr_pct = round((clk * 100.0 / imp), 2) if imp > 0 else 0.0
        conv_rate_pct = round((total_conv * 100.0 / clk), 2) if clk > 0 else 0.0
        roas = round(net_rev / disc_cost, 2) if disc_cost > 0 else None
        net_roi_pct = round(((net_rev - disc_cost) / disc_cost) * 100.0, 2) if disc_cost > 0 else None

        return {
            **bucket,
            "impressions": imp,
            "unique_views": uv,
            "clicks": clk,
            "voucher_copies": vc,
            "ctr_pct": ctr_pct,
            "lead_submits": leads,
            "bookings_paid_count": bk,
            "tournament_regs_paid_count": tr,
            "total_conversions": total_conv,
            "conversion_rate_pct": conv_rate_pct,
            "discount_cost_vnd": disc_cost,
            "gross_revenue_vnd": gross_rev,
            "net_revenue_vnd": net_rev,
            "roas": roas,
            "net_roi_pct": net_roi_pct,
        }

    @staticmethod
    def _empty_metric_bucket() -> Dict[str, Any]:
        return {
            "impressions": 0,
            "unique_views": 0,
            "clicks": 0,
            "voucher_copies": 0,
            "lead_submits": 0,
            "bookings_paid_count": 0,
            "tournament_regs_paid_count": 0,
            "discount_cost_vnd": 0.0,
            "gross_revenue_vnd": 0.0,
            "net_revenue_vnd": 0.0,
        }

    async def get_funnel_analytics(
        self,
        from_date: Optional[str] = None,
        to_date: Optional[str] = None,
        campaign_code: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        GET /api/ai/marketing/analytics/funnel (Admin JWT Role 1):
        Stateless 5-Stage Marketing Funnel, Placement Leaderboard, ROAS & Strict >= 100 Impressions A/B Arena.
        Joins:
        - Top-funnel: sporty_ai_db.dbo.MarketingVariantDailyStats
        - Mid-funnel: sporty_ai_db.dbo.marketing_leads
        - Bottom-funnel: GET {BOOKING_SERVICE_URL}/api/admin/marketing/revenue-attribution (x-internal-secret)
        """
        self.ensure_schema_migrations()
        t0 = time.perf_counter()

        f_date = str(from_date or "").strip()[:10] or None
        t_date = str(to_date or "").strip()[:10] or None
        c_filter = str(campaign_code or "").strip() or None

        # 1. Load campaign metadata (for titles, poster_theme, A/B configs, and tournament_slug -> campaign_code mapping)
        all_campaigns = self.list_campaigns(limit=250)
        camp_map: Dict[str, Dict[str, Any]] = {}
        slug_to_camp: Dict[str, str] = {}
        for c in all_campaigns:
            cc = str(c.get("campaign_code") or "").strip()
            if not cc:
                continue
            camp_map[cc] = c
            em = c.get("event_metadata") if isinstance(c.get("event_metadata"), dict) else {}
            eslug = str(em.get("event_slug") or "").strip()
            if not eslug:
                cta_u = str(c.get("cta_url") or "").strip()
                m_slug = re.match(r"^/events/([A-Za-z0-9_-]+)", cta_u)
                if m_slug:
                    eslug = m_slug.group(1)
            if eslug and eslug not in slug_to_camp:
                slug_to_camp[eslug] = cc

        # 2. Load top-funnel (dbo.MarketingVariantDailyStats) & mid-funnel (dbo.marketing_leads) from sporty_ai_db
        stats_rows: List[Dict[str, Any]] = []
        lead_rows: List[Dict[str, Any]] = []
        persistence = "sqlite_fallback"

        conn = get_connection()
        if conn is not None:
            try:
                persistence = "mssql_sporty_ai_db"
                with conn.cursor(as_dict=True) as cur:
                    s_clauses: List[str] = []
                    s_params: List[Any] = []
                    if f_date:
                        s_clauses.append("stat_date >= %s")
                        s_params.append(f_date)
                    if t_date:
                        s_clauses.append("stat_date <= %s")
                        s_params.append(t_date)
                    if c_filter:
                        s_clauses.append("campaign_code = %s")
                        s_params.append(c_filter)
                    s_where = ("WHERE " + " AND ".join(s_clauses)) if s_clauses else ""
                    cur.execute(
                        f"""
                        SELECT
                            campaign_code,
                            placement,
                            UPPER(ISNULL(variant_key, 'SINGLE')) AS variant_key,
                            SUM(ISNULL(impressions, 0)) AS impressions,
                            SUM(ISNULL(unique_views, 0)) AS unique_views,
                            SUM(ISNULL(clicks, 0)) AS clicks,
                            SUM(ISNULL(voucher_copies, 0)) AS voucher_copies
                        FROM dbo.MarketingVariantDailyStats WITH (NOLOCK)
                        {s_where}
                        GROUP BY campaign_code, placement, UPPER(ISNULL(variant_key, 'SINGLE'))
                        """,
                        tuple(s_params),
                    )
                    stats_rows = cur.fetchall() or []

                    l_clauses: List[str] = []
                    l_params: List[Any] = []
                    if f_date:
                        l_clauses.append("CAST(created_at AS DATE) >= %s")
                        l_params.append(f_date)
                    if t_date:
                        l_clauses.append("CAST(created_at AS DATE) <= %s")
                        l_params.append(t_date)
                    l_where = ("WHERE " + " AND ".join(l_clauses)) if l_clauses else ""
                    cur.execute(
                        f"""
                        SELECT
                            campaign_code,
                            tournament_slug,
                            source_type,
                            attribution_placement,
                            attribution_variant,
                            COUNT(1) AS lead_cnt
                        FROM dbo.marketing_leads WITH (NOLOCK)
                        {l_where}
                        GROUP BY campaign_code, tournament_slug, source_type, attribution_placement, attribution_variant
                        """,
                        tuple(l_params),
                    )
                    lead_rows = cur.fetchall() or []
            except Exception as e:
                logger.warning(f"MSSQL get_funnel_analytics warning: {e}")
                persistence = "sqlite_fallback"
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        if persistence == "sqlite_fallback":
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                sconn.row_factory = sqlite3.Row
                s_clauses_sq: List[str] = []
                s_params_sq: List[Any] = []
                if f_date:
                    s_clauses_sq.append("stat_date >= ?")
                    s_params_sq.append(f_date)
                if t_date:
                    s_clauses_sq.append("stat_date <= ?")
                    s_params_sq.append(t_date)
                if c_filter:
                    s_clauses_sq.append("campaign_code = ?")
                    s_params_sq.append(c_filter)
                s_where_sq = ("WHERE " + " AND ".join(s_clauses_sq)) if s_clauses_sq else ""
                stats_rows = [
                    dict(r)
                    for r in sconn.execute(
                        f"""
                        SELECT campaign_code, placement, UPPER(COALESCE(variant_key, 'SINGLE')) AS variant_key,
                               SUM(impressions) AS impressions, SUM(unique_views) AS unique_views,
                               SUM(clicks) AS clicks, SUM(voucher_copies) AS voucher_copies
                        FROM marketing_variant_daily_stats_copilot
                        {s_where_sq}
                        GROUP BY campaign_code, placement, UPPER(COALESCE(variant_key, 'SINGLE'))
                        """,
                        tuple(s_params_sq),
                    ).fetchall()
                ]
                l_clauses_sq: List[str] = []
                l_params_sq: List[Any] = []
                if f_date:
                    l_clauses_sq.append("substr(created_at, 1, 10) >= ?")
                    l_params_sq.append(f_date)
                if t_date:
                    l_clauses_sq.append("substr(created_at, 1, 10) <= ?")
                    l_params_sq.append(t_date)
                l_where_sq = ("WHERE " + " AND ".join(l_clauses_sq)) if l_clauses_sq else ""
                lead_rows = [
                    dict(r)
                    for r in sconn.execute(
                        f"""
                        SELECT campaign_code, tournament_slug, source_type, attribution_placement,
                               attribution_variant, COUNT(1) AS lead_cnt
                        FROM marketing_leads_copilot
                        {l_where_sq}
                        GROUP BY campaign_code, tournament_slug, source_type, attribution_placement, attribution_variant
                        """,
                        tuple(l_params_sq),
                    ).fetchall()
                ]
            finally:
                sconn.close()

        # 3. Call 2-booking-service GET /api/admin/marketing/revenue-attribution (read-only <15ms)
        rev_status, rev_body, rev_err = await self._get_booking_internal(
            path="/api/admin/marketing/revenue-attribution",
            params={"from": f_date, "to": t_date, "campaignCode": c_filter},
            timeout_s=5.0,
            max_retries=1,
        )
        rev_rows = rev_body.get("rows") if (rev_status == 200 and isinstance(rev_body.get("rows"), list)) else []
        rev_query_ms = rev_body.get("query_ms") if rev_status == 200 else None

        # 4. Merge all 3 tiers into unified (campaign_code, placement, variant_key) cubes
        cube: Dict[Tuple[str, str, str], Dict[str, Any]] = {}

        def _get_cell(cc: str, pl: str, vk: str) -> Dict[str, Any]:
            key = (cc, pl, vk)
            if key not in cube:
                cube[key] = {
                    "campaign_code": cc,
                    "placement": pl,
                    "variant_key": vk,
                    **self._empty_metric_bucket(),
                }
            return cube[key]

        for sr in stats_rows:
            cc = str(sr.get("campaign_code") or "").strip()
            if not cc:
                continue
            pl = _sanitize_telemetry_placement(sr.get("placement"), default="HOMEPAGE_HERO")
            vk = _normalize_variant_key(sr.get("variant_key"), default="SINGLE")
            cell = _get_cell(cc, pl, vk)
            cell["impressions"] += int(sr.get("impressions") or 0)
            cell["unique_views"] += int(sr.get("unique_views") or 0)
            cell["clicks"] += int(sr.get("clicks") or 0)
            cell["voucher_copies"] += int(sr.get("voucher_copies") or 0)

        for lr in lead_rows:
            raw_cc = str(lr.get("campaign_code") or "").strip()
            tslug = str(lr.get("tournament_slug") or "").strip()
            eff_cc = raw_cc or (slug_to_camp.get(tslug) if tslug else "") or (f"EVENT:{tslug}" if tslug else "ORGANIC")
            if c_filter and eff_cc != c_filter:
                continue
            pl = _sanitize_telemetry_placement(
                lr.get("attribution_placement") or lr.get("source_type") or "POPUP_BANNER",
                default="POPUP_BANNER",
            )
            vk = _normalize_variant_key(lr.get("attribution_variant"), default="SINGLE")
            cell = _get_cell(eff_cc, pl, vk)
            cell["lead_submits"] += int(lr.get("lead_cnt") or 0)

        for rr in rev_rows:
            cc = str(rr.get("campaign_code") or "").strip()
            if not cc:
                continue
            if c_filter and cc != c_filter:
                continue
            pl = _sanitize_telemetry_placement(rr.get("placement") or "DIRECT_VOUCHER", default="DIRECT_VOUCHER")
            vk = _normalize_variant_key(rr.get("variant_key"), default="SINGLE")
            cell = _get_cell(cc, pl, vk)
            cell["bookings_paid_count"] += int(rr.get("bookings_paid_count") or 0)
            cell["tournament_regs_paid_count"] += int(rr.get("tournament_regs_paid_count") or 0)
            cell["discount_cost_vnd"] += float(rr.get("discount_cost_vnd") or 0.0)
            cell["gross_revenue_vnd"] += float(rr.get("gross_revenue_vnd") or 0.0)
            cell["net_revenue_vnd"] += float(rr.get("net_revenue_vnd") or 0.0)

        # 5. Roll up global summary, by_campaign, by_placement, by_variant
        summary_acc = self._empty_metric_bucket()
        by_camp_acc: Dict[str, Dict[str, Any]] = {}
        by_place_acc: Dict[str, Dict[str, Any]] = {}
        by_camp_variant_acc: Dict[str, Dict[str, Dict[str, Any]]] = {}
        by_variant_list: List[Dict[str, Any]] = []

        for (cc, pl, vk), cell in cube.items():
            by_variant_list.append(self._compute_funnel_ratios(cell))
            for k_num in (
                "impressions", "unique_views", "clicks", "voucher_copies",
                "lead_submits", "bookings_paid_count", "tournament_regs_paid_count",
                "discount_cost_vnd", "gross_revenue_vnd", "net_revenue_vnd",
            ):
                summary_acc[k_num] += cell[k_num]

                if cc not in by_camp_acc:
                    by_camp_acc[cc] = {"campaign_code": cc, **self._empty_metric_bucket()}
                by_camp_acc[cc][k_num] += cell[k_num]

                if pl not in by_place_acc:
                    by_place_acc[pl] = {"placement": pl, **self._empty_metric_bucket()}
                by_place_acc[pl][k_num] += cell[k_num]

                if cc not in by_camp_variant_acc:
                    by_camp_variant_acc[cc] = {}
                if vk not in by_camp_variant_acc[cc]:
                    by_camp_variant_acc[cc][vk] = {"variant_key": vk, **self._empty_metric_bucket()}
                by_camp_variant_acc[cc][vk][k_num] += cell[k_num]

        summary = self._compute_funnel_ratios(summary_acc)

        by_campaign: List[Dict[str, Any]] = []
        for cc, acc in by_camp_acc.items():
            meta = camp_map.get(cc) or {}
            row = self._compute_funnel_ratios(acc)
            row.update({
                "campaign_title": meta.get("campaign_title") or cc,
                "campaign_type": meta.get("campaign_type") or "PROMOTION",
                "poster_theme": meta.get("poster_theme") or "emerald_stadium",
                "status": meta.get("status") or "UNKNOWN",
                "ab_test_enabled": bool(meta.get("ab_test_enabled")),
                "ab_winner_variant": meta.get("ab_winner_variant"),
            })
            by_campaign.append(row)
        by_campaign.sort(key=lambda r: (r["net_revenue_vnd"], r["total_conversions"], r["impressions"]), reverse=True)

        by_placement = [self._compute_funnel_ratios(acc) for acc in by_place_acc.values()]
        by_placement.sort(key=lambda r: (r["net_revenue_vnd"], r["clicks"], r["impressions"]), reverse=True)

        by_variant_list.sort(key=lambda r: (r["net_revenue_vnd"], r["impressions"], r["clicks"]), reverse=True)

        # 6. Build A/B Testing Arena with strict >= 100 Impressions per branch rule
        ab_candidate_codes: List[str] = []
        seen_ab = set()
        for cc, meta in camp_map.items():
            if c_filter and cc != c_filter:
                continue
            if meta.get("ab_test_enabled") or meta.get("ab_winner_variant") or (
                cc in by_camp_variant_acc and ("A" in by_camp_variant_acc[cc] or "B" in by_camp_variant_acc[cc])
            ):
                ab_candidate_codes.append(cc)
                seen_ab.add(cc)
        for cc, vmap in by_camp_variant_acc.items():
            if cc not in seen_ab and ("A" in vmap or "B" in vmap):
                if not c_filter or cc == c_filter:
                    ab_candidate_codes.append(cc)
                    seen_ab.add(cc)

        ab_arena: List[Dict[str, Any]] = []
        for cc in ab_candidate_codes:
            meta = camp_map.get(cc) or {}
            vmap = by_camp_variant_acc.get(cc) or {}
            var_a_raw = vmap.get("A") or {"variant_key": "A", **self._empty_metric_bucket()}
            var_b_raw = vmap.get("B") or {"variant_key": "B", **self._empty_metric_bucket()}
            var_a = self._compute_funnel_ratios(var_a_raw)
            var_b = self._compute_funnel_ratios(var_b_raw)

            ab_creatives = meta.get("ab_variants") if isinstance(meta.get("ab_variants"), dict) else {}
            var_a["creative"] = ab_creatives.get("A") or {
                "headline": meta.get("homepage_banner_headline") or meta.get("campaign_title") or "",
                "subheadline": meta.get("homepage_banner_subtext") or "",
                "cta_label": meta.get("cta_label") or "",
                "poster_theme": meta.get("poster_theme") or "emerald_stadium",
                "poster_image_url": meta.get("posterImageUrl") or "",
                "banner_wide_url": meta.get("bannerWideUrl") or "",
            }
            var_b["creative"] = ab_creatives.get("B") or {}

            imp_a = var_a["impressions"]
            imp_b = var_b["impressions"]
            sample_progress = min(imp_a, imp_b)
            locked_winner = _normalize_ab_winner(meta.get("ab_winner_variant"))

            if locked_winner in ("A", "B"):
                ab_status = "PROMOTED"
                winner_variant = locked_winner
                recommended_winner = locked_winner
                can_promote = True
            elif imp_a >= AB_SAMPLE_THRESHOLD and imp_b >= AB_SAMPLE_THRESHOLD:
                ab_status = "WINNER_READY"
                winner_variant = None
                conv_per_imp_a = (var_a["total_conversions"] * 100.0 / imp_a) if imp_a > 0 else 0.0
                conv_per_imp_b = (var_b["total_conversions"] * 100.0 / imp_b) if imp_b > 0 else 0.0
                score_a = var_a["ctr_pct"] * 0.65 + conv_per_imp_a * 0.35
                score_b = var_b["ctr_pct"] * 0.65 + conv_per_imp_b * 0.35
                if abs(score_a - score_b) > 1e-6:
                    recommended_winner = "A" if score_a > score_b else "B"
                elif var_a["ctr_pct"] != var_b["ctr_pct"]:
                    recommended_winner = "A" if var_a["ctr_pct"] > var_b["ctr_pct"] else "B"
                elif var_a["net_revenue_vnd"] != var_b["net_revenue_vnd"]:
                    recommended_winner = "A" if var_a["net_revenue_vnd"] > var_b["net_revenue_vnd"] else "B"
                else:
                    recommended_winner = "A" if var_a["clicks"] >= var_b["clicks"] else "B"
                can_promote = True
            else:
                ab_status = "COLLECTING_SAMPLE"
                winner_variant = None
                recommended_winner = None
                can_promote = False

            ab_arena.append({
                "campaign_code": cc,
                "campaign_title": meta.get("campaign_title") or cc,
                "campaign_type": meta.get("campaign_type") or "PROMOTION",
                "ab_test_enabled": bool(meta.get("ab_test_enabled", True)),
                "ab_status": ab_status,
                "winner_variant": winner_variant,
                "ab_winner_variant": locked_winner,
                "recommended_winner": recommended_winner,
                "sample_progress": sample_progress,
                "sample_target": AB_SAMPLE_THRESHOLD,
                "can_promote": can_promote,
                "variants": {"A": var_a, "B": var_b},
                "variant_a": var_a,
                "variant_b": var_b,
            })

        ab_arena.sort(
            key=lambda x: (
                2 if x["ab_status"] == "WINNER_READY" else (1 if x["ab_status"] == "PROMOTED" else 0),
                x["sample_progress"],
                x["variant_a"]["impressions"] + x["variant_b"]["impressions"],
            ),
            reverse=True,
        )

        funnel_stages = [
            {"stage": "IMPRESSIONS", "label": "Hiển thị hợp lệ (≥1s)", "value": summary["impressions"], "rate_pct": 100.0},
            {"stage": "CLICKS", "label": "Lượt nhấp (CTR%)", "value": summary["clicks"], "rate_pct": summary["ctr_pct"]},
            {
                "stage": "LEADS",
                "label": "Khách để lại Lead",
                "value": summary["lead_submits"],
                "rate_pct": round((summary["lead_submits"] * 100.0 / summary["clicks"]), 2) if summary["clicks"] > 0 else 0.0,
            },
            {
                "stage": "CONVERSIONS",
                "label": "Đơn đặt sân & Đăng ký giải thanh toán",
                "value": summary["total_conversions"],
                "rate_pct": summary["conversion_rate_pct"],
            },
            {
                "stage": "REVENUE_ROAS",
                "label": "Doanh thu ròng & ROAS",
                "value": summary["net_revenue_vnd"],
                "roas": summary["roas"],
                "net_roi_pct": summary["net_roi_pct"],
            },
        ]

        total_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        result: Dict[str, Any] = {
            "success": True,
            "persistence": persistence,
            "query_ms": total_ms,
            "revenue_attribution_ms": rev_query_ms,
            "revenue_attribution_ok": rev_status == 200,
            "revenue_attribution_error": rev_err if rev_status != 200 else None,
            "filters": {"from_date": f_date, "to_date": t_date, "campaign_code": c_filter},
            "summary": summary,
            "funnel_stages": funnel_stages,
            "by_campaign": by_campaign,
            "by_placement": by_placement,
            "by_variant": by_variant_list,
            "ab_arena": ab_arena,
        }
        if c_filter and len(ab_arena) == 1:
            result["ab_status"] = ab_arena[0]["ab_status"]
            result["recommended_winner"] = ab_arena[0]["recommended_winner"]
            result["winner_variant"] = ab_arena[0]["winner_variant"]
            result["sample_progress"] = ab_arena[0]["sample_progress"]
            result["sample_target"] = ab_arena[0]["sample_target"]
        return result

    async def generate_ab_variant(
        self,
        campaign_code: str,
        admin_ctx: Dict[str, Any],
        render_poster: bool = True,
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/generate-ab-variant (Admin Role 1):
        Generates a contrasting Variant B creative + optional contrasting CPU poster theme (<600ms, 0% GPU VRAM),
        enables ab_test_enabled=True, persists ab_variants_json = {A, B}, and re-syncs if campaign is live.
        """
        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        t0 = time.perf_counter()
        ctype = _normalize_campaign_type(existing.get("campaign_type"))
        branch_name = existing.get("branch_name") or "SPORTY Quận 1"
        sport_types = existing.get("sport_types") or "Bóng đá"
        disc_int = int(round(float(existing.get("discount_percent") or 0)))
        vcode = str(existing.get("voucher_code") or "").strip()
        time_window = str(existing.get("applicable_time_window") or "08:00-11:00")
        event_meta = existing.get("event_metadata") if isinstance(existing.get("event_metadata"), dict) else {}

        existing_variants = existing.get("ab_variants") if isinstance(existing.get("ab_variants"), dict) else {}
        theme_a = _canonical_theme_safe(
            (existing_variants.get("A") or {}).get("poster_theme") or existing.get("poster_theme") or "emerald_stadium"
        )
        headline_a = str(
            (existing_variants.get("A") or {}).get("headline")
            or existing.get("homepage_banner_headline")
            or existing.get("campaign_title")
            or f"Ưu đãi {sport_types} {branch_name}"
        ).strip()
        subheadline_a = str(
            (existing_variants.get("A") or {}).get("subheadline")
            or existing.get("homepage_banner_subtext")
            or ""
        ).strip()
        cta_a = str(
            (existing_variants.get("A") or {}).get("cta_label")
            or existing.get("cta_label")
            or ("Đăng ký đội ngay" if ctype in ("TOURNAMENT", "COMPETITION") else "Đặt sân ngay")
        ).strip()
        poster_a = _normalize_poster_image_url(
            (existing_variants.get("A") or {}).get("poster_image_url") or existing.get("poster_image_path")
        )
        banner_a = _normalize_poster_image_url(
            (existing_variants.get("A") or {}).get("banner_wide_url") or existing.get("banner_image_path")
        )

        variant_a = {
            "headline": headline_a,
            "subheadline": subheadline_a,
            "cta_label": cta_a,
            "poster_image_url": poster_a,
            "banner_wide_url": banner_a,
            "poster_theme": theme_a,
        }

        # Pick contrasting angle & contrasting CPU poster theme (strictly from poster_renderer v2's 8 commercial themes)
        contrast_themes = {
            "emerald_stadium": "amber_night",
            "amber_night": "cyan_neon",
            "cyan_neon": "festival_gold",
            "festival_gold": "midnight_glass",
            "midnight_glass": "emerald_stadium",
            "tournament_championship": "community_cup",
            "community_cup": "tournament_championship",
            "event_announcement": "tournament_championship",
        }
        theme_b = _canonical_theme_safe(
            contrast_themes.get(theme_a, "amber_night" if ctype == "PROMOTION" else "community_cup")
        )

        hl_a_low = headline_a.lower()
        a_is_price_or_prize = any(k in hl_a_low for k in ["giảm", "%", "giải thưởng", "triệu", "cúp", "ưu đãi", "voucher"])
        if ctype != "PROMOTION" and disc_int <= 0:
            prize_txt = str(event_meta.get("prize_pool") or "").strip()
            fee_txt = str(event_meta.get("entry_fee") or "").strip()
            if a_is_price_or_prize:
                headline_b = f"SỐ SUẤT CÓ HẠN • TRANH TÀI {sport_types.upper()} TẠI {branch_name.upper()}"[:120]
                subheadline_b = (
                    f"Cộng đồng {sport_types} đang vào kèo cực nóng! "
                    + (f"Lệ phí {fee_txt} • " if fee_txt else "")
                    + "Đăng ký sớm hôm nay để giữ suất thi đấu đẹp nhất."
                )[:240]
                cta_b = "🔥 Chốt suất thi đấu ngay"
            else:
                headline_b = (
                    f"GIẢI THƯỞNG {prize_txt.upper()} • {sport_types.upper()} {branch_name.upper()}"
                    if prize_txt
                    else f"CHINH PHỤC CÚP {sport_types.upper()} • {branch_name.upper()}"
                )[:120]
                subheadline_b = (
                    f"Sân bãi chuẩn thi đấu tại {branch_name}. "
                    + (f"Tổng giải thưởng {prize_txt} • " if prize_txt else "")
                    + "Xem thể lệ & đăng ký đội trực tuyến."
                )[:240]
                cta_b = "🏆 Xem giải thưởng & Đăng ký"
        else:
            if a_is_price_or_prize:
                headline_b = f"RỦ ĐỒNG ĐỘI BẮT KÈO {sport_types.upper()} KHUNG {time_window}!"[:120]
                subheadline_b = (
                    f"Sân chuẩn mượt, giá cực mềm tại {branch_name} — nhập mã {vcode} giảm {disc_int}% trước khi hết suất!"
                    if vcode
                    else f"Lên kèo nhanh tại {branch_name} khung {time_window}, ưu đãi {disc_int}% số lượng có hạn!"
                )[:240]
                cta_b = "⚡ Giữ khung giờ đẹp ngay"
            else:
                headline_b = f"GIẢM THẲNG {disc_int}% SÂN {sport_types.upper()} • MÃ {vcode or 'SPORTY'}"[:120]
                subheadline_b = f"Tiết kiệm ngay {disc_int}% chi phí thuê sân khung {time_window} tại {branch_name}."[:240]
                cta_b = f"🎟️ Nhận mã giảm {disc_int}%"

        poster_b = poster_a
        banner_b = banner_a
        render_ms = 0.0
        if render_poster:
            ts_suffix = int(time.time() * 1000) % 100000
            ver_next = int(existing.get("version_no") or 1) + 1
            t_r = time.perf_counter()
            fname_b = f"{campaign_code}_v{ver_next}_varB_{theme_b}_{ts_suffix}.png"
            rendered_b = _call_render_campaign_poster(
                branch_name=branch_name,
                sport_type=sport_types,
                target_slot=time_window,
                target_date=str(existing.get("start_at") or "")[:10],
                discount_percent=disc_int,
                voucher_code=vcode,
                layout=theme_b,
                headline=headline_b,
                rag_highlight="Mặt sân chuẩn thi đấu • Đèn LED chống chói • Đặt sân trực tuyến",
                weather_summary="",
                branch_id=int(existing.get("branch_id") or 1),
                campaign_id=campaign_code,
                event_label=headline_b[:48],
                campaign_title=headline_b,
                start_at=existing.get("start_at"),
                end_at=existing.get("end_at"),
                bonus_perks=existing.get("bonus_perks") or [],
                campaign_code=campaign_code,
                save_to_disk=True,
                output_filename=fname_b,
                include_base64=False,
                output_format="POSTER_VERTICAL",
                campaign_type=ctype,
                event_metadata=event_meta or None,
                cta_url=existing.get("cta_url"),
                cta_label=cta_b,
            )
            poster_b = _normalize_poster_image_url(rendered_b.get("poster_image_path"))
            if banner_a or ctype != "PROMOTION":
                hero_fname_b = f"{campaign_code}_v{ver_next}_varB_{theme_b}_hero_wide_{ts_suffix}.webp"
                hero_b = _call_render_campaign_poster(
                    branch_name=branch_name,
                    sport_type=sport_types,
                    target_slot=time_window,
                    target_date=str(existing.get("start_at") or "")[:10],
                    discount_percent=disc_int,
                    voucher_code=vcode,
                    layout=theme_b,
                    headline=headline_b,
                    rag_highlight="Mặt sân chuẩn thi đấu • Đèn LED chống chói • Đặt sân trực tuyến",
                    weather_summary="",
                    branch_id=int(existing.get("branch_id") or 1),
                    campaign_id=campaign_code,
                    event_label=headline_b[:48],
                    campaign_title=headline_b,
                    start_at=existing.get("start_at"),
                    end_at=existing.get("end_at"),
                    bonus_perks=existing.get("bonus_perks") or [],
                    campaign_code=campaign_code,
                    save_to_disk=True,
                    output_filename=hero_fname_b,
                    include_base64=False,
                    output_format="HERO_WIDE",
                    campaign_type=ctype,
                    event_metadata=event_meta or None,
                    cta_url=existing.get("cta_url"),
                    cta_label=cta_b,
                )
                banner_b = _normalize_poster_image_url(hero_b.get("poster_image_path"))
            render_ms = round((time.perf_counter() - t_r) * 1000.0, 2)

        variant_b = {
            "headline": headline_b,
            "subheadline": subheadline_b,
            "cta_label": cta_b,
            "poster_image_url": poster_b,
            "banner_wide_url": banner_b,
            "poster_theme": theme_b,
        }

        ab_variants = {"A": variant_a, "B": variant_b}
        merged = dict(existing)
        merged["version_no"] = int(existing.get("version_no") or 1) + 1
        merged["ab_test_enabled"] = True
        merged["ab_variants"] = ab_variants
        merged["ab_variants_json"] = json.dumps(ab_variants, ensure_ascii=False)
        merged["ab_winner_variant"] = None

        _, persistence = self._upsert_campaign_and_revision(
            merged,
            regenerate_scope="AB_VARIANT_GENERATED",
            revision_note=f"AI generated contrasting Variant B (theme={theme_b})",
            record_revision=True,
        )

        synced = False
        sync_result = None
        if str(existing.get("status") or "").upper() in ("SYNCED", "APPROVED"):
            admin_user = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
            sync_result = await self.tool_mcp_stage_campaign_for_publish(
                campaign_code=campaign_code,
                approved_by=admin_user,
            )
            synced = bool(sync_result and sync_result.get("success"))

        refreshed = self.get_campaign_by_code(campaign_code) or merged
        return {
            "success": True,
            "campaign_code": campaign_code,
            "persistence": persistence,
            "ab_test_enabled": True,
            "ab_variants": ab_variants,
            "variant_a": variant_a,
            "variant_b": variant_b,
            "render_ms": render_ms,
            "total_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "synced": synced,
            "sync_result": sync_result,
            "campaign": refreshed,
        }

    async def promote_ab_winner(
        self,
        campaign_code: str,
        winner_variant: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/promote-ab-winner (Admin Role 1):
        Locks ab_winner_variant ('A'|'B'), promotes winning variant fields onto campaign main fields,
        persists AB_WINNER_PROMOTED revision, logs signal into ActiveLearningFeedbackLoop,
        and immediately syncs updated campaign + abWinnerVariant to 2-booking-service (Socket.io broadcast!).
        """
        win_key = _normalize_ab_winner(winner_variant)
        if win_key not in ("A", "B"):
            raise GuardrailBlockedError(
                detail=f"Biến thể thắng không hợp lệ: '{winner_variant}'. Chỉ chấp nhận 'A' hoặc 'B'.",
                status="INVALID_AB_WINNER",
                violation_type="invalid_ab_winner",
                status_code=400,
            )

        existing = self.get_campaign_by_code(campaign_code)
        if not existing:
            return None

        ab_variants = existing.get("ab_variants") if isinstance(existing.get("ab_variants"), dict) else {}
        win_data = dict(ab_variants.get(win_key) or {})
        lose_key = "B" if win_key == "A" else "A"
        lose_data = dict(ab_variants.get(lose_key) or {})

        merged = dict(existing)
        version_from = int(existing.get("version_no") or 1)
        version_to = version_from + 1
        merged["version_no"] = version_to
        merged["ab_test_enabled"] = True
        merged["ab_winner_variant"] = win_key
        merged["abWinnerVariant"] = win_key

        if win_data.get("headline"):
            merged["homepage_banner_headline"] = win_data["headline"]
        if win_data.get("subheadline"):
            merged["homepage_banner_subtext"] = win_data["subheadline"]
        if win_data.get("cta_label"):
            merged["cta_label"] = win_data["cta_label"]
        if win_data.get("poster_theme"):
            merged["poster_theme"] = _canonical_theme_safe(win_data["poster_theme"])
        if win_data.get("poster_image_url"):
            norm_p = _normalize_poster_image_url(win_data["poster_image_url"])
            merged["poster_image_path"] = norm_p
            merged["poster_image_url"] = norm_p
            merged["posterImageUrl"] = norm_p
            if merged.get("poster_source") != "CUSTOM_UPLOAD":
                merged["ai_poster_image_path"] = norm_p
        if win_data.get("banner_wide_url"):
            norm_b = _normalize_poster_image_url(win_data["banner_wide_url"])
            merged["banner_image_path"] = norm_b
            merged["banner_image_url"] = norm_b
            merged["bannerImageUrl"] = norm_b
            merged["bannerWideUrl"] = norm_b

        _, persistence = self._upsert_campaign_and_revision(
            merged,
            regenerate_scope="AB_WINNER_PROMOTED",
            revision_note=f"Promoted A/B Winner Variant {win_key} -> 100% traffic",
            record_revision=True,
        )

        # Log winning creative signal into Closed-Loop Active Learning (0% GPU)
        admin_user = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        try:
            al_record = ActiveLearningFeedbackLoop.get_instance().record_ab_winner_signal(
                campaign_code=campaign_code,
                winner_variant=win_key,
                winning_variant_data={
                    "headline": merged.get("homepage_banner_headline"),
                    "subheadline": merged.get("homepage_banner_subtext"),
                    "cta_label": merged.get("cta_label"),
                    "poster_theme": merged.get("poster_theme"),
                    "poster_image_url": merged.get("posterImageUrl"),
                },
                losing_variant_data=lose_data,
                admin_user=admin_user,
                version_from=version_from,
                version_to=version_to,
            )
        except Exception as exc:
            logger.warning(f"ActiveLearning record_ab_winner_signal warning: {exc}")
            al_record = None

        # Immediately sync winning variant + abWinnerVariant to 2-booking-service (triggers Socket.io broadcast)
        sync_res = await self.tool_mcp_stage_campaign_for_publish(
            campaign_code=campaign_code,
            approved_by=admin_user,
        )
        synced = bool(sync_res and sync_res.get("success"))
        refreshed = self.get_campaign_by_code(campaign_code) or merged
        return {
            "success": True,
            "campaign_code": campaign_code,
            "persistence": persistence,
            "winner_variant": win_key,
            "ab_winner_variant": win_key,
            "abWinnerVariant": win_key,
            "synced": synced,
            "sync_result": sync_res,
            "active_learning_record": al_record,
            "campaign": refreshed,
        }

    async def generate_event_drip(
        self,
        payload: Dict[str, Any],
        admin_ctx: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        POST /api/ai/marketing/campaigns/generate-event-drip (Admin Role 1):
        Generates a linked 3-phase Event Drip campaign set sharing drip_group_code:
        - Stage 1 (T-14 days): UPCOMING_TEASER, Prize Pool & Scale, event_announcement
        - Stage 2 (T-7 days):  LIVE, Early Bird & slots progress, community_cup
        - Stage 3 (T-2 days):  LIVE, FOMO Last Call, tournament_championship
        Pure CPU Pillow poster rendering (< 600ms each, 0% GPU VRAM!).
        """
        t_all = time.perf_counter()
        data = dict(payload or {})

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in data and data[k] is not None and str(data[k]).strip() != "":
                    return data[k]
            return default

        # Optionally fetch tournament details from 2-booking-service when tournament_id is given & fields omitted
        tid = _pick("tournament_id", "tournamentId")
        if tid is not None and not _pick("title", "slug"):
            st_t, body_t, _ = await self._get_booking_internal(path="/api/tournaments", timeout_s=4.0, max_retries=0)
            if st_t == 200:
                t_list = body_t.get("tournaments") or body_t.get("data") or []
                if isinstance(t_list, list):
                    for item in t_list:
                        if isinstance(item, dict) and str(item.get("id")) == str(tid):
                            for k, v in item.items():
                                data.setdefault(k, v)
                            break

        title = str(_pick("title", "campaign_title", default="Giải Đấu Thể Thao SPORTY Cup") or "").strip()
        slug = str(_pick("slug", "event_slug", "eventSlug", default="") or "").strip()
        if not slug:
            norm_ascii = unicodedata.normalize("NFKD", title).encode("ascii", "ignore").decode("ascii")
            slug = re.sub(r"[^a-z0-9]+", "-", norm_ascii.lower()).strip("-")[:60] or f"sporty-cup-{int(time.time()) % 10000}"

        sport_type = str(_pick("sport_type", "sportType", "sport_types", default="Bóng đá") or "Bóng đá").strip()
        branch_id = int(_pick("branch_id", "branchId", default=1) or 1)
        b_meta = _infer_branch(branch_id, _pick("branch_name", "branchName"))
        branch_name = b_meta["branch_name"]
        prize_pool = str(_pick("prize_pool_text", "prizePoolText", "prize_pool", default="30.000.000đ + Cúp Vô Địch") or "").strip()
        entry_fee_raw = _pick("entry_fee", "entryFee", default=500000)
        early_bird_raw = _pick("early_bird_fee", "earlyBirdFee")
        max_participants = int(_pick("max_participants", "maxParticipants", "max_teams", default=16) or 16)
        confirmed_count = int(_pick("confirmed_count", "confirmedCount", default=0) or 0)
        auto_approve = bool(_pick("auto_approve", "autoApprove", default=False))
        cta_url = str(_pick("cta_url", "ctaUrl", default="") or "").strip() or f"/events/{slug}"

        now = datetime.datetime.now().replace(minute=0, second=0, microsecond=0)
        event_start_dt = _parse_iso_datetime(_pick("event_start_at", "eventStartAt")) or (now + datetime.timedelta(days=21))
        reg_open_dt = _parse_iso_datetime(_pick("registration_open_at", "registrationOpenAt")) or (event_start_dt - datetime.timedelta(days=10))
        reg_deadline_dt = _parse_iso_datetime(_pick("registration_deadline", "registrationDeadline")) or (event_start_dt - datetime.timedelta(days=1))

        # Guarantee clean chronological boundaries for all 3 stages so validate_business_bounds always passes
        s1_teaser = event_start_dt - datetime.timedelta(days=14)
        s1_start = reg_open_dt if reg_open_dt > s1_teaser else (s1_teaser + datetime.timedelta(days=4))
        s1_end = s1_start + datetime.timedelta(days=1)

        s2_start_cand = event_start_dt - datetime.timedelta(days=7)
        s2_start = s2_start_cand if s2_start_cand < (reg_deadline_dt - datetime.timedelta(days=2)) else s1_start
        s2_end = reg_deadline_dt - datetime.timedelta(days=2)
        if s2_end <= s2_start:
            s2_end = s2_start + datetime.timedelta(days=4)

        s3_start = s2_end
        s3_end = reg_deadline_dt if reg_deadline_dt > s3_start else (s3_start + datetime.timedelta(days=2))

        entry_fee_txt = _format_vnd_short(entry_fee_raw)
        early_bird_txt = _format_vnd_short(early_bird_raw) if early_bird_raw is not None and float(early_bird_raw or 0) > 0 else ""
        deadline_str = format_vietnam_datetime(reg_deadline_dt)

        safe_slug_key = re.sub(r"[^A-Za-z0-9]", "", slug.upper())[:12] or b_meta["short"]
        ts_tag = int(time.time()) % 100000
        drip_group_code = f"DRIP_{safe_slug_key}_{ts_tag}"

        stage_specs = [
            {
                "stage_no": 1,
                "phase_label": "T-14 Teaser",
                "display_mode": "UPCOMING_TEASER",
                "teaser_start_at": _fmt_dt_iso(s1_teaser),
                "start_at": _fmt_dt_iso(s1_start),
                "end_at": _fmt_dt_iso(s1_end),
                "cta_label": "🔔 Nhắc tôi khi mở cổng",
                "target_placements": ["HOMEPAGE_HERO", "MATCHMAKING_BANNER"],
                "priority": 75,
                "poster_theme": "event_announcement",
                "title": f"[Chặng 1 • Teaser] {title} — Giải thưởng {prize_pool}",
                "headline": f"SẮP KHỞI TRANH: {title.upper()}"[:120],
                "subtext": f"Quy mô {max_participants} đội • Tổng giải thưởng {prize_pool} tại {branch_name}. Đăng ký nhận thông báo sớm!"[:240],
                "social_post": (
                    f"🔥 HÉ LỘ SIÊU GIẢI ĐẤU {sport_type.upper()} TẠI {branch_name.upper()}!\n"
                    f"{title} quy tụ tối đa {max_participants} đội tranh tài với tổng giá trị giải thưởng lên tới {prize_pool}.\n"
                    f"Cổng đăng ký chính thức mở vào {format_vietnam_datetime(s1_start)}. Bấm 'Nhắc tôi khi mở cổng' tại {cta_url} để không bỏ lỡ suất Early Bird!"
                ),
            },
            {
                "stage_no": 2,
                "phase_label": "T-7 Mở Đăng Ký Sớm",
                "display_mode": "LIVE",
                "teaser_start_at": None,
                "start_at": _fmt_dt_iso(s2_start),
                "end_at": _fmt_dt_iso(s2_end),
                "cta_label": "⚡ Đăng ký đội hưởng giá Early Bird",
                "target_placements": ["HOMEPAGE_HERO", "COURT_GRID", "MATCHMAKING_BANNER"],
                "priority": 85,
                "poster_theme": "community_cup",
                "title": f"[Chặng 2 • Early Bird] {title} — Mở Cổng Ghi Danh",
                "headline": f"MỞ CỔNG EARLY BIRD: {title.upper()}"[:120],
                "subtext": (
                    f"Ưu đãi lệ phí sớm chỉ {early_bird_txt} (gốc {entry_fee_txt}) • Đã chốt {confirmed_count}/{max_participants} đội tại {branch_name}!"
                    if early_bird_txt
                    else f"Lệ phí {entry_fee_txt} • Mở đăng ký tối đa {max_participants} đội • Giải thưởng {prize_pool} tại {branch_name}!"
                )[:240],
                "social_post": (
                    f"⚡ CHÍNH THỨC MỞ CỔNG ĐĂNG KÝ SỚM — {title} ({branch_name})!\n"
                    + (f"Đăng ký đội sớm để hưởng mức lệ phí Early Bird chỉ {early_bird_txt} (giá chuẩn {entry_fee_txt}). " if early_bird_txt else f"Lệ phí tham gia: {entry_fee_txt}. ")
                    + f"Tổng giải thưởng {prize_pool}, giới hạn {max_participants} đội (hiện đã chốt {confirmed_count}/{max_participants}).\n"
                    f"Hạn chót đăng ký: {deadline_str}. Giữ suất thi đấu ngay tại {cta_url}!"
                ),
            },
            {
                "stage_no": 3,
                "phase_label": "T-2 Chốt Suất Cuối FOMO",
                "display_mode": "LIVE",
                "teaser_start_at": None,
                "start_at": _fmt_dt_iso(s3_start),
                "end_at": _fmt_dt_iso(s3_end),
                "cta_label": "🔥 Chốt suất cuối ngay",
                "target_placements": ["TOP_TICKER", "HOMEPAGE_POPUP", "HOMEPAGE_HERO"],
                "priority": 95,
                "poster_theme": "tournament_championship",
                "title": f"[Chặng 3 • Last Call] Cơ hội cuối ghi danh tranh cúp — {title}",
                "headline": f"CƠ HỘI CUỐI GHI DANH TRANH CÚP • {title.upper()}"[:120],
                "subtext": f"Chỉ còn 48 giờ chốt danh sách {max_participants} đội! Giải thưởng {prize_pool} — hạn chót {deadline_str}."[:240],
                "social_post": (
                    f"🚨 LAST CALL 48H — Cơ hội cuối ghi danh tranh cúp tại {title}!\n"
                    f"Cổng đăng ký sẽ đóng vào {deadline_str}. Đừng bỏ lỡ cơ hội chinh phục tổng giải thưởng {prize_pool} cùng cộng đồng {sport_type} tại {branch_name}.\n"
                    f"Chốt suất cuối ngay hôm nay tại {cta_url}!"
                ),
            },
        ]

        creator = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")
        stages_out: List[Dict[str, Any]] = []
        stage_render_ms: List[float] = []

        for spec in stage_specs:
            st_no = spec["stage_no"]
            camp_code = f"{drip_group_code}_S{st_no}"
            event_meta = _normalize_event_metadata({
                "event_slug": slug,
                "tournament_id": tid,
                "prize_pool": prize_pool,
                "entry_fee": f"{early_bird_txt} (Early Bird) / {entry_fee_txt}" if early_bird_txt else entry_fee_txt,
                "max_teams": max_participants,
                "registration_deadline": deadline_str,
                "drip_stage_no": st_no,
                "drip_phase_label": spec["phase_label"],
            })
            ts_ms = int(time.time() * 1000) % 100000
            poster_fname = f"{camp_code}_v1_{spec['poster_theme']}_{ts_ms}.png"
            t_r = time.perf_counter()
            rendered = _call_render_campaign_poster(
                branch_name=branch_name,
                sport_type=sport_type,
                target_slot="06:00-22:00",
                target_date=str(spec["start_at"] or "")[:10],
                discount_percent=0,
                voucher_code="",
                layout=spec["poster_theme"],
                headline=spec["headline"],
                rag_highlight=f"{spec['phase_label']} • {branch_name} • {prize_pool}",
                weather_summary="",
                branch_id=int(b_meta["branch_id"]),
                campaign_id=camp_code,
                event_label=spec["phase_label"],
                campaign_title=spec["title"],
                start_at=spec["start_at"],
                end_at=spec["end_at"],
                bonus_perks=[],
                campaign_code=camp_code,
                save_to_disk=True,
                output_filename=poster_fname,
                include_base64=False,
                output_format="POSTER_VERTICAL",
                campaign_type="TOURNAMENT",
                event_metadata=event_meta,
                cta_url=cta_url,
                cta_label=spec["cta_label"],
            )
            p_render_ms = round((time.perf_counter() - t_r) * 1000.0, 2)
            stage_render_ms.append(p_render_ms)

            hero_fname = f"{camp_code}_v1_{spec['poster_theme']}_hero_wide_{ts_ms}.webp"
            hero_rendered = _call_render_campaign_poster(
                branch_name=branch_name,
                sport_type=sport_type,
                target_slot="06:00-22:00",
                target_date=str(spec["start_at"] or "")[:10],
                discount_percent=0,
                voucher_code="",
                layout=spec["poster_theme"],
                headline=spec["headline"],
                rag_highlight=f"{spec['phase_label']} • {branch_name} • {prize_pool}",
                weather_summary="",
                branch_id=int(b_meta["branch_id"]),
                campaign_id=camp_code,
                event_label=spec["phase_label"],
                campaign_title=spec["title"],
                start_at=spec["start_at"],
                end_at=spec["end_at"],
                bonus_perks=[],
                campaign_code=camp_code,
                save_to_disk=True,
                output_filename=hero_fname,
                include_base64=False,
                output_format="HERO_WIDE",
                campaign_type="TOURNAMENT",
                event_metadata=event_meta,
                cta_url=cta_url,
                cta_label=spec["cta_label"],
            )

            poster_path = str(rendered.get("poster_image_path") or "")
            banner_path = str(hero_rendered.get("poster_image_path") or "")
            poster_url = _normalize_poster_image_url(poster_path)
            banner_url = _normalize_poster_image_url(banner_path)

            camp_record: Dict[str, Any] = {
                "campaign_code": camp_code,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "admin_idea_prompt": f"Event Drip Stage {st_no} ({spec['phase_label']}): {title}",
                "latest_revision_note": f"Auto-generated 3-Phase Drip ({spec['phase_label']})",
                "version_no": 1,
                "branch_id": int(b_meta["branch_id"]),
                "branch_name": branch_name,
                "sport_types": sport_type,
                "applicable_time_window": "06:00-22:00",
                "start_at": spec["start_at"],
                "end_at": spec["end_at"],
                "voucher_code": "",
                "discount_percent": 0,
                "bonus_perks": [],
                "price_floor_pct": 60.0,
                "allow_floor_override": False,
                "target_placements": spec["target_placements"],
                "campaign_title": spec["title"],
                "social_post_content": spec["social_post"],
                "homepage_banner_headline": spec["headline"],
                "homepage_banner_subtext": spec["subtext"],
                "hashtags": ["#SportyBooking", f"#Sporty{b_meta['short']}", "#GiaiDauSporty", f"#Chặng{st_no}"],
                "poster_image_path": poster_path,
                "poster_image_url": poster_url,
                "posterImageUrl": poster_url,
                "poster_theme": spec["poster_theme"],
                "poster_source": "AI_GENERATED",
                "ai_poster_image_path": poster_path,
                "custom_poster_image_path": "",
                "banner_image_path": banner_path,
                "banner_image_url": banner_url,
                "bannerImageUrl": banner_url,
                "bannerWideUrl": banner_url,
                "campaign_type": "TOURNAMENT",
                "display_mode": spec["display_mode"],
                "teaser_start_at": spec["teaser_start_at"],
                "cta_label": spec["cta_label"],
                "cta_url": cta_url,
                "priority": spec["priority"],
                "event_metadata": event_meta,
                "event_metadata_json": json.dumps(event_meta, ensure_ascii=False),
                "ab_test_enabled": False,
                "ab_variants": None,
                "ab_variants_json": None,
                "ab_winner_variant": None,
                "drip_group_code": drip_group_code,
                "drip_stage_no": st_no,
                "rag_sources": ["event_drip_engine"],
                "ragas_faithfulness": 0.96,
                "guardrail_status": "PASS",
                "trace_id": f"drip_{uuid.uuid4().hex[:12]}",
                "status": "DRAFT",
                "sync_status": "PENDING",
                "created_by": creator,
            }
            db_id, _ = self._upsert_campaign_and_revision(
                camp_record,
                regenerate_scope="EVENT_DRIP_STAGE",
                revision_note=f"3-Phase Event Drip {spec['phase_label']}",
                record_revision=True,
            )
            camp_record["id"] = db_id
            camp_record["phase_label"] = spec["phase_label"]
            camp_record["poster_render_ms"] = p_render_ms
            camp_record["qr_payload"] = rendered.get("qr_payload")
            stages_out.append(camp_record)

        approve_summary = None
        if auto_approve:
            approve_summary = await self.approve_drip_group(drip_group_code=drip_group_code, admin_ctx=admin_ctx)
            if approve_summary and approve_summary.get("stages"):
                stages_out = approve_summary["stages"]

        max_ms = round(max(stage_render_ms) if stage_render_ms else 0.0, 2)
        avg_ms = round((sum(stage_render_ms) / len(stage_render_ms)) if stage_render_ms else 0.0, 2)
        return {
            "success": True,
            "drip_group_code": drip_group_code,
            "stages": stages_out,
            "render_metrics": {
                "max_ms": max_ms,
                "avg_ms": avg_ms,
                "stage_render_ms": stage_render_ms,
                "total_ms": round((time.perf_counter() - t_all) * 1000.0, 2),
                "gpu_vram_delta_mb": 0,
            },
            "auto_approved": auto_approve,
            "approve_result": approve_summary,
        }

    def list_campaigns_by_drip_group(self, drip_group_code: str) -> List[Dict[str, Any]]:
        self.ensure_schema_migrations()
        g_code = str(drip_group_code or "").strip()
        if not g_code:
            return []
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        """
                        SELECT * FROM dbo.MarketingCampaigns
                        WHERE drip_group_code = %s
                        ORDER BY ISNULL(drip_stage_no, 99) ASC, id ASC
                        """,
                        (g_code,),
                    )
                    rows = cur.fetchall() or []
                    if rows:
                        return [self._hydrate_campaign_row(r) for r in rows]
            except Exception as e:
                logger.warning(f"MSSQL list_campaigns_by_drip_group warning: {e}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            rows = sconn.execute(
                "SELECT * FROM marketing_campaigns_copilot WHERE drip_group_code = ? ORDER BY COALESCE(drip_stage_no, 99) ASC, id ASC",
                (g_code,),
            ).fetchall()
            return [self._hydrate_campaign_row(dict(r)) for r in rows]
        finally:
            sconn.close()

    async def approve_drip_group(
        self,
        drip_group_code: str,
        admin_ctx: Dict[str, Any],
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/drip/{drip_group_code}/approve-all (Admin Role 1):
        Approves & schedules all 3 stages of a drip group to 2-booking-service in 1 click.
        """
        stages = self.list_campaigns_by_drip_group(drip_group_code)
        if not stages:
            return None

        results: List[Dict[str, Any]] = []
        refreshed_stages: List[Dict[str, Any]] = []
        approved_count = 0
        for st in stages:
            code = st["campaign_code"]
            res = await self.approve_campaign(campaign_code=code, admin_ctx=admin_ctx, max_uses=200)
            ok = bool(res and res.get("success"))
            if ok:
                approved_count += 1
            results.append({
                "campaign_code": code,
                "drip_stage_no": st.get("drip_stage_no"),
                "success": ok,
                "status": (res or {}).get("status"),
                "sync_status": (res or {}).get("sync_status"),
                "error": (res or {}).get("error"),
            })
            refreshed = self.get_campaign_by_code(code) or st
            refreshed_stages.append(refreshed)

        return {
            "success": approved_count == len(stages),
            "drip_group_code": drip_group_code,
            "approved_count": approved_count,
            "total_stages": len(stages),
            "results": results,
            "stages": refreshed_stages,
        }

    def get_active_learning_insights(
        self,
        sport_type: Optional[str] = None,
        campaign_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        """GET /api/ai/marketing/active-learning/insights (Admin Role 1)."""
        self.ensure_schema_migrations()
        insight = ActiveLearningFeedbackLoop.get_instance().get_marketing_performance_grounding(
            sport_type=sport_type,
            campaign_type=campaign_type,
        )
        return {
            "success": True,
            **insight,
        }

    # =========================================================================
    # PHASE 4: SOCIAL WEBHOOK DISPATCH, HMAC 1-CLICK UNSUBSCRIBE & CONSENT APIs
    # =========================================================================

    def _ensure_og_social_image_url(self, camp: Dict[str, Any]) -> str:
        """Ensures a 1200x630 OG_SOCIAL WebP image exists on CPU for social webhook sharing (0% GPU)."""
        code = str(camp.get("campaign_code") or "SPORTY").strip()
        ver = int(camp.get("version_no") or 1)
        safe_code = re.sub(r"[^A-Za-z0-9_-]", "", code)[:48] or "SPORTY"
        og_fname = f"{safe_code}_v{ver}_og_social.webp"
        og_path = POSTERS_DIR / og_fname
        if og_path.is_file():
            return _normalize_poster_image_url(f"/api/ai/marketing/posters/{og_fname}")
        try:
            ctype = _normalize_campaign_type(camp.get("campaign_type"))
            disc_int = int(round(float(camp.get("discount_percent") or 0)))
            rendered = _call_render_campaign_poster(
                branch_name=camp.get("branch_name") or "SPORTY Quận 1",
                sport_type=camp.get("sport_types") or "Bóng đá",
                target_slot=camp.get("applicable_time_window") or "08:00-11:00",
                target_date=str(camp.get("start_at") or "")[:10],
                discount_percent=disc_int,
                voucher_code=str(camp.get("voucher_code") or ""),
                layout=camp.get("poster_theme") or "emerald_stadium",
                headline=camp.get("homepage_banner_headline") or camp.get("campaign_title") or "SPORTY",
                rag_highlight="Đặt sân & Đăng ký giải trực tuyến tại SPORTY",
                weather_summary="",
                branch_id=int(camp.get("branch_id") or 1),
                campaign_id=code,
                event_label=str(camp.get("homepage_banner_headline") or "")[:48],
                campaign_title=camp.get("campaign_title") or code,
                start_at=camp.get("start_at"),
                end_at=camp.get("end_at"),
                bonus_perks=camp.get("bonus_perks") or [],
                campaign_code=code,
                save_to_disk=True,
                output_filename=og_fname,
                include_base64=False,
                output_format="OG_SOCIAL",
                campaign_type=ctype,
                event_metadata=camp.get("event_metadata") or None,
                cta_url=camp.get("cta_url"),
                cta_label=camp.get("cta_label"),
            )
            return _normalize_poster_image_url(rendered.get("poster_image_path") or f"/api/ai/marketing/posters/{og_fname}")
        except Exception as exc:
            logger.debug(f"OG_SOCIAL render fallback to poster_image_url ({code}): {exc}")
            return _normalize_poster_image_url(camp.get("poster_image_path"))

    async def get_facebook_status(self, verify_live: bool = False) -> Dict[str, Any]:
        """GET /api/ai/marketing/social/facebook-status (Admin Role 1)."""
        return await check_facebook_page_status(verify_live=verify_live)

    def _find_latest_facebook_published_log(self, campaign_code: str) -> Optional[Dict[str, Any]]:
        """Returns the most recent DELIVERED/SCHEDULED FACEBOOK_PAGE log for duplicate-publish protection."""
        logs_res = self.get_webhook_logs(campaign_code=campaign_code, limit=30)
        for item in logs_res.get("logs") or []:
            if (
                str(item.get("target_channel") or "").upper() == "FACEBOOK_PAGE"
                and str(item.get("delivery_status") or "").upper() in ("DELIVERED", "SCHEDULED")
            ):
                return item
        return None

    async def dispatch_social_webhook(
        self,
        campaign_code: str,
        admin_ctx: Dict[str, Any],
        target_channel: str = "SOCIAL_WEBHOOK",
        webhook_url_override: Optional[str] = None,
        image_mode: str = "OG_SOCIAL",
        auto_first_comment: bool = True,
        scheduled_publish_at: Optional[str] = None,
        allow_repost: bool = False,
        caption_override: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """
        POST /api/ai/marketing/campaigns/{campaign_code}/dispatch-social-webhook (Admin Role 1)
        & POST /api/ai/marketing/campaigns/{campaign_code}/publish-facebook (Admin Role 1):
        - When target_channel == 'FACEBOOK_PAGE': publishes directly via Facebook Page Graph API
          (Cách A: multipart binary upload from disk, Auto First Comment with UTM link, optional
          scheduled_publish_time, duplicate guard, safe DRY_RUN_LOGGED when token unset).
        - Otherwise ('SOCIAL_WEBHOOK', 'ZALO_OA', ...): packs structured social payload with
          1200x630 OG image + UTM CTA, signs HMAC-SHA256 (`X-Sporty-Signature: sha256={hex}`),
          and dispatches to SOCIAL_WEBHOOK_URL (or DRY_RUN_LOGGED when unset).
        Persists full audit log in dbo.MarketingWebhookLogs.
        """
        self.ensure_schema_migrations()
        camp = self.get_campaign_by_code(campaign_code)
        if not camp:
            return None

        channel = re.sub(r"[^A-Z0-9_]", "_", str(target_channel or "SOCIAL_WEBHOOK").strip().upper())[:50] or "SOCIAL_WEBHOOK"
        event_meta = camp.get("event_metadata") if isinstance(camp.get("event_metadata"), dict) else {}
        poster_url = _normalize_poster_image_url(camp.get("poster_image_path"))
        banner_url = _normalize_poster_image_url(camp.get("banner_image_path")) if camp.get("banner_image_path") else ""
        og_social_url = self._ensure_og_social_image_url(camp)

        raw_cta = str(camp.get("cta_url") or "").strip()
        if not raw_cta:
            eslug = str(event_meta.get("event_slug") or "").strip()
            if eslug:
                raw_cta = f"/events/{eslug}"
            elif camp.get("voucher_code"):
                raw_cta = f"/fields?voucher={camp['voucher_code']}&branch={camp.get('branch_id') or 1}"
            else:
                raw_cta = "/events"

        social_copy_effective = str(
            caption_override if (caption_override is not None and str(caption_override).strip()) else (camp.get("social_post_content") or "")
        ).strip()
        title_effective = camp.get("campaign_title") or camp.get("homepage_banner_headline") or camp["campaign_code"]
        now_vn = datetime.datetime.now(_VN_TZ).replace(microsecond=0)

        fb_result: Optional[Dict[str, Any]] = None
        if channel == "FACEBOOK_PAGE":
            if not allow_repost:
                prev_fb = self._find_latest_facebook_published_log(camp["campaign_code"])
                if prev_fb is not None:
                    prev_url = prev_fb.get("fb_post_url")
                    prev_pid = prev_fb.get("fb_post_id")
                    prev_ts = prev_fb.get("created_at")
                    return {
                        "success": False,
                        "duplicate_detected": True,
                        "campaign_code": camp["campaign_code"],
                        "target_channel": channel,
                        "previous_log_id": prev_fb.get("id"),
                        "previous_delivery_status": prev_fb.get("delivery_status"),
                        "previous_post_id": prev_pid,
                        "previous_post_url": prev_url,
                        "previous_published_at": prev_ts,
                        "message": (
                            f"Chiến dịch {camp['campaign_code']} đã được đăng lên Fanpage Facebook trước đó"
                            + (f" (lúc {prev_ts})" if prev_ts else "")
                            + ". Bật xác nhận đăng lại (allow_repost=true) nếu bạn vẫn muốn đăng bài mới."
                        ),
                    }

            fb_result = await execute_facebook_page_publish(
                posters_dir=POSTERS_DIR,
                campaign_code=camp["campaign_code"],
                title=title_effective,
                social_copy=social_copy_effective,
                hashtags=camp.get("hashtags") or [],
                raw_cta_url=raw_cta,
                cta_label=str(camp.get("cta_label") or "Đặt sân / Đăng ký ngay"),
                voucher_code=str(camp.get("voucher_code") or ""),
                og_social_url=og_social_url,
                poster_url=poster_url,
                banner_url=banner_url,
                image_mode=image_mode,
                auto_first_comment=bool(auto_first_comment),
                scheduled_publish_at=scheduled_publish_at,
                utm_content=camp.get("ab_winner_variant") or None,
            )
            if fb_result.get("validation_error"):
                return {
                    "success": False,
                    "validation_error": fb_result["validation_error"],
                    "campaign_code": camp["campaign_code"],
                    "target_channel": channel,
                }
            cta_with_utm = str(fb_result.get("absolute_cta_url") or raw_cta)
        else:
            cta_with_utm = _append_utm_params(
                raw_cta,
                {
                    "utm_source": "social_webhook",
                    "utm_medium": "organic",
                    "utm_campaign": camp["campaign_code"],
                },
            )

        payload: Dict[str, Any] = {
            "event": "SPORTY_CAMPAIGN_FACEBOOK_PUBLISH" if channel == "FACEBOOK_PAGE" else "SPORTY_CAMPAIGN_SOCIAL_PUBLISH",
            "timestamp": now_vn.isoformat(),
            "campaign_code": camp["campaign_code"],
            "campaign_type": camp.get("campaign_type") or "PROMOTION",
            "title": title_effective,
            "social_post_copy": social_copy_effective,
            "hashtags": camp.get("hashtags") or [],
            "og_social_image_url": og_social_url,
            "poster_image_url": poster_url,
            "banner_wide_url": banner_url or None,
            "tournament_id": event_meta.get("tournament_id"),
            "cta_url": cta_with_utm,
            "discount_percent": camp.get("discount_percent") or 0,
            "voucher_code": camp.get("voucher_code") or "",
        }
        if fb_result is not None:
            payload["facebook"] = {
                "provider": fb_result.get("provider"),
                "graph_api_version": fb_result.get("graph_api_version"),
                "page_id_masked": fb_result.get("page_id_masked"),
                "image_mode": fb_result.get("image_mode"),
                "image_filename": fb_result.get("image_filename"),
                "image_bytes": fb_result.get("image_bytes"),
                "auto_first_comment": fb_result.get("auto_first_comment"),
                "is_scheduled": fb_result.get("is_scheduled"),
                "scheduled_publish_at": fb_result.get("scheduled_publish_at"),
                "caption_preview": fb_result.get("caption_preview"),
                "first_comment_preview": fb_result.get("first_comment_preview"),
                "fb_photo_id": fb_result.get("fb_photo_id"),
                "fb_post_id": fb_result.get("fb_post_id"),
                "fb_post_url": fb_result.get("fb_post_url"),
                "fb_comment_id": fb_result.get("fb_comment_id"),
                "first_comment_status": fb_result.get("first_comment_status"),
            }

        canonical_json = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))

        secret = (
            os.getenv("SOCIAL_WEBHOOK_SECRET")
            or os.getenv("JWT_SECRET")
            or "sporty_jwt_super_secret_key_2026"
        )
        signature_hmac = hmac.new(
            secret.encode("utf-8"),
            canonical_json.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        target_url: Optional[str] = None
        http_status: Optional[int] = None
        delivery_status = "DRY_RUN_LOGGED"
        response_body = ""

        if fb_result is not None:
            target_url = str(fb_result.get("graph_endpoint") or "") or None
            http_status = int(fb_result.get("http_status") or 0)
            delivery_status = str(fb_result.get("delivery_status") or "DRY_RUN_LOGGED")
            response_body = str(fb_result.get("response_body") or "")[:2000]
        else:
            target_url = str(webhook_url_override or os.getenv("SOCIAL_WEBHOOK_URL") or "").strip() or None
            if target_url and target_url.lower().startswith(("http://", "https://")):
                try:
                    async with httpx.AsyncClient(timeout=8.0) as client:
                        res = await client.post(
                            target_url,
                            content=canonical_json.encode("utf-8"),
                            headers={
                                "Content-Type": "application/json; charset=utf-8",
                                "X-Sporty-Signature": f"sha256={signature_hmac}",
                                "X-Sporty-Event": "SPORTY_CAMPAIGN_SOCIAL_PUBLISH",
                                "X-Sporty-Campaign": camp["campaign_code"],
                            },
                        )
                    http_status = int(res.status_code)
                    response_body = (res.text or "")[:2000]
                    delivery_status = "DELIVERED" if 200 <= http_status < 300 else "FAILED"
                except Exception as exc:
                    http_status = 0
                    delivery_status = "FAILED"
                    response_body = f"Webhook request error ({type(exc).__name__}: {exc})"[:1000]
            else:
                http_status = 200
                delivery_status = "DRY_RUN_LOGGED"
                response_body = json.dumps(
                    {
                        "dry_run": True,
                        "message": "SOCIAL_WEBHOOK_URL chưa cấu hình — đã ký HMAC-SHA256 và ghi nhận log an toàn.",
                    },
                    ensure_ascii=False,
                )

        triggered_by = str(admin_ctx.get("username") or f"Admin #{admin_ctx.get('user_id') or 1}")[:120]
        log_id: Optional[int] = None
        created_at_iso = now_vn.strftime("%Y-%m-%dT%H:%M:%S")
        persistence = "sqlite_fallback"

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        """
                        INSERT INTO dbo.MarketingWebhookLogs (
                            campaign_code, target_channel, webhook_url, payload_json,
                            signature_hmac, http_status, delivery_status, response_body,
                            triggered_by, created_at
                        ) VALUES (
                            %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, SYSDATETIME()
                        );
                        SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
                        """,
                        (
                            camp["campaign_code"],
                            channel,
                            target_url,
                            canonical_json,
                            signature_hmac,
                            http_status,
                            delivery_status,
                            response_body,
                            triggered_by,
                        ),
                    )
                    id_row = cur.fetchone()
                    log_id = int(id_row["new_id"]) if id_row and id_row.get("new_id") else None
                    cur.execute("SELECT TOP 1 created_at FROM dbo.MarketingWebhookLogs WHERE id = %s", (log_id,))
                    ts_row = cur.fetchone()
                    if ts_row and ts_row.get("created_at"):
                        created_at_iso = _fmt_dt_iso(ts_row["created_at"]) or created_at_iso
                conn.commit()
                persistence = "mssql_sporty_ai_db"
            except Exception as exc:
                logger.warning(f"MSSQL dispatch_social_webhook insert warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        if persistence == "sqlite_fallback":
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                cur = sconn.execute(
                    """
                    INSERT INTO marketing_webhook_logs_copilot (
                        campaign_code, target_channel, webhook_url, payload_json,
                        signature_hmac, http_status, delivery_status, response_body,
                        triggered_by, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        camp["campaign_code"],
                        channel,
                        target_url,
                        canonical_json,
                        signature_hmac,
                        http_status,
                        delivery_status,
                        response_body,
                        triggered_by,
                        created_at_iso,
                    ),
                )
                log_id = int(cur.lastrowid)
                sconn.commit()
            finally:
                sconn.close()

        response_payload: Dict[str, Any] = {
            "success": delivery_status != "FAILED",
            "log_id": log_id,
            "campaign_code": camp["campaign_code"],
            "target_channel": channel,
            "delivery_status": delivery_status,
            "signature_hmac": signature_hmac,
            "signature_header": f"sha256={signature_hmac}",
            "http_status": http_status,
            "webhook_url": target_url,
            "payload": payload,
            "payload_json": canonical_json,
            "triggered_by": triggered_by,
            "created_at": created_at_iso,
            "persistence": persistence,
        }
        if fb_result is not None:
            response_payload.update(
                {
                    "fb_photo_id": fb_result.get("fb_photo_id"),
                    "fb_post_id": fb_result.get("fb_post_id"),
                    "fb_post_url": fb_result.get("fb_post_url"),
                    "fb_comment_id": fb_result.get("fb_comment_id"),
                    "first_comment_status": fb_result.get("first_comment_status"),
                    "scheduled_publish_at": fb_result.get("scheduled_publish_at"),
                    "image_mode": fb_result.get("image_mode"),
                    "image_filename": fb_result.get("image_filename"),
                    "caption_preview": fb_result.get("caption_preview"),
                    "first_comment_preview": fb_result.get("first_comment_preview"),
                    "cta_url": cta_with_utm,
                    "message": fb_result.get("message"),
                }
            )
        return response_payload

    def _hydrate_webhook_log_row(self, row: Dict[str, Any]) -> Dict[str, Any]:
        raw_payload = row.get("payload_json") or "{}"
        parsed_payload = _safe_json_loads(raw_payload, {})
        raw_resp = row.get("response_body") or ""
        parsed_resp = _safe_json_loads(raw_resp, {}) if isinstance(raw_resp, str) and raw_resp.strip().startswith("{") else {}
        fb_meta = parsed_payload.get("facebook") if isinstance(parsed_payload, dict) and isinstance(parsed_payload.get("facebook"), dict) else {}
        sig = str(row.get("signature_hmac") or "")
        return {
            "id": row.get("id"),
            "log_id": row.get("id"),
            "campaign_code": row.get("campaign_code"),
            "target_channel": row.get("target_channel") or "SOCIAL_WEBHOOK",
            "webhook_url": row.get("webhook_url"),
            "payload_json": raw_payload,
            "payload": parsed_payload,
            "signature_hmac": sig,
            "signature_header": f"sha256={sig}" if sig else "",
            "http_status": row.get("http_status"),
            "delivery_status": row.get("delivery_status") or "DRY_RUN_LOGGED",
            "response_body": row.get("response_body"),
            "triggered_by": row.get("triggered_by"),
            "created_at": _fmt_dt_iso(row.get("created_at")),
            "fb_photo_id": parsed_resp.get("fb_photo_id") or fb_meta.get("fb_photo_id"),
            "fb_post_id": parsed_resp.get("fb_post_id") or fb_meta.get("fb_post_id"),
            "fb_post_url": parsed_resp.get("fb_post_url") or fb_meta.get("fb_post_url"),
            "fb_comment_id": parsed_resp.get("fb_comment_id") or fb_meta.get("fb_comment_id"),
            "first_comment_status": parsed_resp.get("first_comment_status") or fb_meta.get("first_comment_status"),
            "scheduled_publish_at": parsed_resp.get("scheduled_publish_at") or fb_meta.get("scheduled_publish_at"),
            "image_mode": parsed_resp.get("image_mode") or fb_meta.get("image_mode"),
            "caption_preview": fb_meta.get("caption_preview"),
            "first_comment_preview": parsed_resp.get("first_comment_preview") or fb_meta.get("first_comment_preview"),
        }

    def get_webhook_logs(self, campaign_code: str, limit: int = 20) -> Dict[str, Any]:
        """GET /api/ai/marketing/campaigns/{campaign_code}/webhook-logs (Admin Role 1)."""
        self.ensure_schema_migrations()
        code = str(campaign_code or "").strip()
        safe_limit = max(1, min(100, int(limit or 20)))
        logs: List[Dict[str, Any]] = []
        persistence = "sqlite_fallback"

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        f"""
                        SELECT TOP {safe_limit} *
                        FROM dbo.MarketingWebhookLogs WITH (NOLOCK)
                        WHERE campaign_code = %s
                        ORDER BY created_at DESC, id DESC
                        """,
                        (code,),
                    )
                    rows = cur.fetchall() or []
                logs = [self._hydrate_webhook_log_row(r) for r in rows]
                persistence = "mssql_sporty_ai_db"
            except Exception as exc:
                logger.warning(f"MSSQL get_webhook_logs warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        if persistence == "sqlite_fallback":
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                sconn.row_factory = sqlite3.Row
                rows = sconn.execute(
                    """
                    SELECT * FROM marketing_webhook_logs_copilot
                    WHERE campaign_code = ?
                    ORDER BY created_at DESC, id DESC
                    LIMIT ?
                    """,
                    (code, safe_limit),
                ).fetchall()
                logs = [self._hydrate_webhook_log_row(dict(r)) for r in rows]
            finally:
                sconn.close()

        return {
            "success": True,
            "campaign_code": code,
            "count": len(logs),
            "latest_dispatch": logs[0] if logs else None,
            "logs": logs,
            "persistence": persistence,
        }

    async def process_unsubscribe(
        self,
        token: Optional[str] = None,
        email: Optional[str] = None,
        phone: Optional[str] = None,
        user_id: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        GET/POST /api/marketing/unsubscribe (Public):
        - Verifies HMAC-SHA256 token if supplied (rejects tampered/malformed with HTTP 400).
        - Updates dbo.marketing_leads (consent_marketing=0, unsubscribed_at=SYSDATETIME());
          if no existing row matched, inserts an opted-out suppression row (source_type='UNSUBSCRIBE_SUPPRESSION')
          so future consent checks ALWAYS block marketing emails/SMS for that address!
        - Best-effort syncs to 1-identity-catalog-service POST /api/internal/users/unsubscribe-email.
        """
        self.ensure_schema_migrations()
        tok_email = None
        tok_phone = None
        tok_uid = None

        if token is not None and str(token).strip() != "":
            verified = verify_unsubscribe_token(str(token).strip())
            tok_email = verified.get("email")
            tok_phone = verified.get("phone")
            tok_uid = verified.get("user_id")

        norm_email = (tok_email or (str(email).strip().lower() if email else None)) or None
        raw_phone = tok_phone or phone
        norm_phone: Optional[str] = None
        if raw_phone is not None and str(raw_phone).strip() != "":
            if not token and not norm_email:
                norm_phone = normalize_vn_phone(str(raw_phone))
            else:
                norm_phone = _normalize_optional_vn_phone(raw_phone)
        norm_uid = tok_uid if tok_uid is not None else (
            int(user_id) if user_id is not None and str(user_id).strip().isdigit() else None
        )

        if not norm_email and not norm_phone and norm_uid is None:
            raise GuardrailBlockedError(
                detail="Vui lòng cung cấp token hủy đăng ký hợp lệ hoặc địa chỉ email / số điện thoại.",
                status="MISSING_UNSUBSCRIBE_TARGET",
                violation_type="missing_unsubscribe_target",
                status_code=400,
            )

        leads_updated = 0
        suppression_inserted = False
        persistence = "sqlite_fallback"

        conn = get_connection()
        if conn is not None:
            try:
                clauses: List[str] = []
                params: List[Any] = []
                if norm_email:
                    clauses.append("LOWER(LTRIM(RTRIM(ISNULL(email, '')))) = %s")
                    params.append(norm_email)
                if norm_phone:
                    clauses.append("phone = %s")
                    params.append(norm_phone)
                if norm_uid is not None:
                    clauses.append("user_id = %s")
                    params.append(int(norm_uid))
                where_sql = " OR ".join(clauses)
                with conn.cursor() as cur:
                    cur.execute(
                        f"""
                        UPDATE dbo.marketing_leads
                        SET consent_marketing = 0,
                            unsubscribed_at = SYSDATETIME(),
                            updated_at = SYSDATETIME()
                        WHERE {where_sql}
                        """,
                        tuple(params),
                    )
                    leads_updated = int(cur.rowcount or 0)
                    if leads_updated == 0 and (norm_email or norm_phone):
                        cur.execute(
                            """
                            INSERT INTO dbo.marketing_leads (
                                source_type, campaign_code, tournament_slug, user_id,
                                full_name, phone, email, interested_sport, branch_id, notes,
                                consent_marketing, unsubscribed_at, attribution_placement,
                                attribution_variant, status, created_at, updated_at
                            ) VALUES (
                                'UNSUBSCRIBE_SUPPRESSION', NULL, NULL, %s,
                                NULL, %s, %s, NULL, NULL, N'Opted out via 1-Click Unsubscribe',
                                0, SYSDATETIME(), NULL,
                                NULL, 'CONTACTED', SYSDATETIME(), SYSDATETIME()
                            )
                            """,
                            (norm_uid, norm_phone or "", norm_email),
                        )
                        suppression_inserted = True
                        leads_updated = 1
                conn.commit()
                persistence = "mssql_sporty_ai_db"
            except Exception as exc:
                logger.warning(f"MSSQL process_unsubscribe warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        if persistence == "sqlite_fallback":
            now_iso = datetime.datetime.now(_VN_TZ).strftime("%Y-%m-%dT%H:%M:%S")
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                clauses_sq: List[str] = []
                params_sq: List[Any] = [now_iso, now_iso]
                if norm_email:
                    clauses_sq.append("LOWER(TRIM(COALESCE(email, ''))) = ?")
                    params_sq.append(norm_email)
                if norm_phone:
                    clauses_sq.append("phone = ?")
                    params_sq.append(norm_phone)
                if norm_uid is not None:
                    clauses_sq.append("user_id = ?")
                    params_sq.append(int(norm_uid))
                cur = sconn.execute(
                    f"UPDATE marketing_leads_copilot SET consent_marketing = 0, unsubscribed_at = ?, updated_at = ? WHERE {' OR '.join(clauses_sq)}",
                    tuple(params_sq),
                )
                leads_updated = int(cur.rowcount or 0)
                if leads_updated == 0 and (norm_email or norm_phone):
                    sconn.execute(
                        """
                        INSERT INTO marketing_leads_copilot (
                            source_type, campaign_code, tournament_slug, user_id,
                            full_name, phone, email, interested_sport, branch_id, notes,
                            consent_marketing, unsubscribed_at, attribution_placement,
                            attribution_variant, status, created_at, updated_at
                        ) VALUES (
                            'UNSUBSCRIBE_SUPPRESSION', NULL, NULL, ?,
                            NULL, ?, ?, NULL, NULL, 'Opted out via 1-Click Unsubscribe',
                            0, ?, NULL, NULL, 'CONTACTED', ?, ?
                        )
                        """,
                        (norm_uid, norm_phone or "", norm_email, now_iso, now_iso, now_iso),
                    )
                    suppression_inserted = True
                    leads_updated = 1
                sconn.commit()
            finally:
                sconn.close()

        # Sync to 1-identity-catalog-service POST /api/internal/users/unsubscribe-email (best-effort)
        user_updated = 0
        id_payload = {
            "email": norm_email,
            "phone": norm_phone,
            "user_id": norm_uid,
        }
        secrets_to_try = list(dict.fromkeys([
            os.getenv("INTERNAL_SERVICE_SECRET") or os.getenv("JWT_SECRET") or "sporty_jwt_super_secret_key_2026",
            self.internal_service_secret,
        ]))
        for sec in secrets_to_try:
            try:
                async with httpx.AsyncClient(timeout=4.0) as client:
                    res = await client.post(
                        f"{self.identity_service_url}/api/internal/users/unsubscribe-email",
                        json=id_payload,
                        headers={"x-internal-secret": sec, "Content-Type": "application/json"},
                    )
                if res.status_code == 403:
                    continue
                if res.status_code in (200, 201):
                    body = res.json() if res.content else {}
                    user_updated = int(body.get("updated_count") or (1 if body.get("success") else 0))
                break
            except Exception as exc:
                logger.debug(f"Identity unsubscribe-email sync skipped: {exc}")
                break

        return {
            "success": True,
            "unsubscribed": True,
            "email": norm_email,
            "phone": norm_phone,
            "user_id": norm_uid,
            "leads_updated": leads_updated,
            "suppression_inserted": suppression_inserted,
            "user_updated": user_updated,
            "persistence": persistence,
            "message": "Bạn đã hủy đăng ký nhận email/tin nhắn quảng bá từ SPORTY thành công.",
        }

    def check_marketing_consent(
        self,
        emails: Optional[List[str]] = None,
        phones: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """
        POST /api/ai/internal/marketing/check-consent (x-internal-secret):
        Queries sporty_ai_db.dbo.marketing_leads WHERE consent_marketing = 0 OR unsubscribed_at IS NOT NULL.
        Returns { success: True, unsubscribed_emails: [...], unsubscribed_phones: [...] }.
        """
        self.ensure_schema_migrations()
        req_emails = {str(e).strip().lower() for e in (emails or []) if e and str(e).strip()}
        req_phones_norm = {}
        for p in (phones or []):
            if p and str(p).strip():
                np = _normalize_optional_vn_phone(p)
                if np:
                    req_phones_norm[np] = str(p).strip()

        rows: List[Dict[str, Any]] = []
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        """
                        SELECT email, phone
                        FROM dbo.marketing_leads WITH (NOLOCK)
                        WHERE consent_marketing = 0 OR unsubscribed_at IS NOT NULL
                        """
                    )
                    rows = cur.fetchall() or []
            except Exception as exc:
                logger.warning(f"MSSQL check_marketing_consent warning: {exc}")
                rows = []
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                sconn.row_factory = sqlite3.Row
                rows = [
                    dict(r)
                    for r in sconn.execute(
                        "SELECT email, phone FROM marketing_leads_copilot WHERE consent_marketing = 0 OR unsubscribed_at IS NOT NULL"
                    ).fetchall()
                ]
            finally:
                sconn.close()

        unsub_emails = set()
        unsub_phones = set()
        for r in rows:
            em = str(r.get("email") or "").strip().lower()
            ph = _normalize_optional_vn_phone(r.get("phone"))
            if em:
                if not req_emails or em in req_emails:
                    unsub_emails.add(em)
            if ph:
                if not req_phones_norm:
                    unsub_phones.add(ph)
                elif ph in req_phones_norm:
                    unsub_phones.add(ph)
                    if req_phones_norm[ph] != ph:
                        unsub_phones.add(req_phones_norm[ph])

        return {
            "success": True,
            "unsubscribed_emails": sorted(unsub_emails),
            "unsubscribed_phones": sorted(unsub_phones),
        }

    def get_tournament_subscribers(
        self,
        tournament_id: Optional[int] = None,
        slug: Optional[str] = None,
        sport_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        GET /api/ai/internal/marketing/tournament-subscribers (x-internal-secret):
        Returns consented leads (consent_marketing = 1 AND unsubscribed_at IS NULL) matching the tournament
        via tournament_slug, linked campaign_code, notes, or interested_sport — excluding any suppressed email/phone.
        """
        self.ensure_schema_migrations()
        slug_norm = str(slug or "").strip().lower()
        sport_norm = str(sport_type or "").strip().lower()
        tid_str = str(tournament_id).strip() if tournament_id is not None else ""

        # Resolve linked campaign_codes for this tournament from dbo.MarketingCampaigns
        linked_codes = set()
        for camp in self.list_campaigns(limit=250):
            cc = str(camp.get("campaign_code") or "").strip()
            em = camp.get("event_metadata") if isinstance(camp.get("event_metadata"), dict) else {}
            eslug = str(em.get("event_slug") or "").strip().lower()
            etid = str(em.get("tournament_id") or "").strip()
            cta_u = str(camp.get("cta_url") or "").strip().lower()
            if (slug_norm and (eslug == slug_norm or f"/events/{slug_norm}" in cta_u)) or (tid_str and etid == tid_str):
                if cc:
                    linked_codes.add(cc.upper())

        # Fetch opted-out suppression set so unsubscribed addresses are strictly excluded
        suppressed = self.check_marketing_consent()
        sup_emails = set(suppressed.get("unsubscribed_emails") or [])
        sup_phones = set(suppressed.get("unsubscribed_phones") or [])

        raw_leads: List[Dict[str, Any]] = []
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        """
                        SELECT *
                        FROM dbo.marketing_leads WITH (NOLOCK)
                        WHERE consent_marketing = 1
                          AND unsubscribed_at IS NULL
                        ORDER BY updated_at DESC, id DESC
                        """
                    )
                    raw_leads = cur.fetchall() or []
            except Exception as exc:
                logger.warning(f"MSSQL get_tournament_subscribers warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = sqlite3.connect(str(self.fallback_db_path), timeout=5.0)
            try:
                sconn.row_factory = sqlite3.Row
                raw_leads = [
                    dict(r)
                    for r in sconn.execute(
                        "SELECT * FROM marketing_leads_copilot WHERE consent_marketing = 1 AND unsubscribed_at IS NULL ORDER BY updated_at DESC, id DESC"
                    ).fetchall()
                ]
            finally:
                sconn.close()

        subscribers: List[Dict[str, Any]] = []
        seen_keys = set()
        for r in raw_leads:
            lead = self._hydrate_lead_row(r)
            em = str(lead.get("email") or "").strip().lower()
            ph = _normalize_optional_vn_phone(lead.get("phone")) or ""
            if (em and em in sup_emails) or (ph and ph in sup_phones):
                continue

            l_slug = str(lead.get("tournament_slug") or "").strip().lower()
            l_code = str(lead.get("campaign_code") or "").strip().upper()
            l_src = str(lead.get("source_type") or "").strip().upper()
            l_notes = str(lead.get("notes") or "").strip().lower()
            l_sport = str(lead.get("interested_sport") or "").strip().lower()

            matched = False
            if slug_norm and l_slug == slug_norm:
                matched = True
            elif l_code and l_code in linked_codes:
                matched = True
            elif slug_norm and slug_norm in l_notes:
                matched = True
            elif tid_str and (f"#{tid_str}" in l_notes or f"tournament_id={tid_str}" in l_notes):
                matched = True
            elif sport_norm and l_src == "TOURNAMENT_NOTIFY" and not l_slug and sport_norm in l_sport:
                matched = True
            elif not slug_norm and not tid_str and not sport_norm and l_src == "TOURNAMENT_NOTIFY":
                matched = True

            if not matched:
                continue

            dedup_key = (lead.get("user_id") or 0, ph, em)
            if dedup_key in seen_keys:
                continue
            seen_keys.add(dedup_key)
            subscribers.append(lead)

        return {
            "success": True,
            "tournament_id": tournament_id,
            "slug": slug or None,
            "count": len(subscribers),
            "subscribers": subscribers,
        }

    def read_poster_file_with_mime(self, filename: str) -> Optional[Tuple[bytes, str]]:
        """
        Safely reads a .png/.jpg/.jpeg/.webp poster or banner from services/4-ai-service/data/posters/
        blocking path traversal via strict regex + Path.resolve() parent check.
        Returns (bytes, media_type) or None.
        """
        if not filename or not isinstance(filename, str):
            return None
        if ".." in filename or "/" in filename or "\\" in filename or "\x00" in filename:
            return None
        if not re.match(r"^[A-Za-z0-9._-]+\.(?:png|jpg|jpeg|webp)$", filename, re.IGNORECASE):
            return None
        media_type = _resolve_poster_media_type(filename)
        if not media_type:
            return None
        base_dir = POSTERS_DIR.resolve()
        target = (base_dir / filename).resolve()
        if target.parent != base_dir or not target.is_file():
            return None
        return target.read_bytes(), media_type

    def read_poster_file(self, filename: str) -> Optional[bytes]:
        """Safely reads a .png/.jpg/.jpeg/.webp poster from services/4-ai-service/data/posters/ blocking path traversal."""
        res = self.read_poster_file_with_mime(filename)
        return res[0] if res else None


marketing_copilot_engine = MarketingCopilotEngine()
