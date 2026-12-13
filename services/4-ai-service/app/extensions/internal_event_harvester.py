"""
SPORTY - Internal Live Event Harvester v2.2 (Internal-Only Network Firewall)
File: services/4-ai-service/app/extensions/internal_event_harvester.py

Thu thập song song dữ liệu sự kiện thực tế 100% nội bộ từ hệ sinh thái SPORTY:
- 2-booking-service (:5002):
  * GET /api/tournaments
  * GET /api/promotions/active-banners
  * GET /api/leaderboard
- 1-identity-catalog-service (:5001):
  * GET /api/matchmaking
  * GET /api/branches
- 4-ai-service (local):
  * dbo.MarketingCampaigns (sporty_ai_db)
  * Lịch điều phối sân theo mùa & khung giờ trong nhà/ngoài trời 100% ngoại tuyến (0 gói tin Internet)

Chuẩn hóa Tường Lửa Mạng Nội Bộ (0% External Internet):
- `INTERNAL_ALLOWED_HOSTS` + `assert_internal_only_url(url)` chặn tuyệt đối mọi tên miền Internet bên ngoài
  với `ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")` trước MỌI lời gọi `httpx`.
- `sanitize_internal_media_path(raw, strict=...)` & `sanitize_internal_cta_url(raw, fallback=..., strict=...)`
  chỉ chấp nhận đường dẫn nội bộ bắt đầu bằng `/` (từ chối `http://`, `https://`, `//`, `javascript:`).
- Loại bỏ hoàn toàn mọi lời gọi API thời tiết/dữ liệu bên ngoài Internet; mọi sự kiện có đầy đủ:
  `category`, `linked_entity_ref`, `expires_at`, `event_asset_url`, `allowed_numbers`, `facts_bullets` & `fact_bullets`.
- `harvest_weekly_community_digest(sport_type=None)` kèm Strict PII Scrubber bảo đảm 0 SĐT/email lọt ra JSON.
- `check_linked_entity_status(linked_entity_ref)` & `resolve_live_cta_state(...)` với bộ đệm TTL 30 giây.
"""

from __future__ import annotations

import asyncio
import datetime
import json
import logging
import os
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote, urlsplit

import httpx

from app.database.connection import get_connection

logger = logging.getLogger("sporty_internal_event_harvester")

INTERNAL_ALLOWED_HOSTS: frozenset[str] = frozenset({
    "localhost",
    "127.0.0.1",
    "host.docker.internal",
    "api-gateway",
    "1-identity-catalog-service",
    "2-booking-service",
    "3-payment-service",
    "4-ai-service",
    "identity-catalog-service",
    "booking-service",
    "payment-service",
    "ai-service",
    "ollama",
})

BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
INTERNAL_HTTP_TIMEOUT = 2.5
ENTITY_CHECK_TIMEOUT = 1.5
CTA_STATE_CACHE_TTL_SECONDS = 30.0
CLOSED_EVENT_CTA_LABEL = "Sự kiện đã khép lại — Xem lịch sân trống & giải đấu mới"

_DEFAULT_INTERNAL_BRANCH_NAMES: Tuple[str, ...] = (
    "SPORTY Cơ sở Quận 1",
    "SPORTY Cơ sở Thủ Đức",
    "SPORTY Cơ sở Quận 7",
)

_VN_TZ = datetime.timezone(datetime.timedelta(hours=7))

CANONICAL_SPORTS: Tuple[str, ...] = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
    "Thể thao chung",
)

EDITORIAL_CATEGORIES: Tuple[str, ...] = (
    "Sự kiện SPORTY",
    "Cẩm nang kỹ thuật",
    "Chiến thuật & Luật chơi",
    "Dụng cụ & Sân bãi",
    "Dinh dưỡng & Thể lực",
    "Nhịp đập cộng đồng",
)

_EVENT_TYPE_PRIORITY: Dict[str, int] = {
    "TOURNAMENT": 0,
    "CAMPAIGN": 1,
    "MATCHMAKING": 2,
    "LEADERBOARD": 3,
    "WEATHER": 4,
    "COMMUNITY_DIGEST": 5,
}

# Strict PII key & regex patterns (phone, email, personal address)
_PII_KEY_TOKENS: Tuple[str, ...] = (
    "phone",
    "mobile",
    "sdt",
    "so_dien_thoai",
    "tel",
    "email",
    "mail",
    "home_address",
    "personal_address",
    "user_address",
    "customer_address",
    "cccd",
    "cmnd",
    "id_card",
    "password",
)
_EMAIL_PII_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
_VN_PHONE_PII_RE = re.compile(r"(?<!\d)(?:\+?84[\s.-]?|0)(?:[35789]\d{8}|\d{9})(?!\d)")
_VN_PHONE_SPACED_RE = re.compile(r"(?<!\d)0[35789]\d{1,2}[\s.-]\d{3}[\s.-]\d{3,4}(?!\d)")


def _now_vn() -> datetime.datetime:
    return datetime.datetime.now(_VN_TZ)


def _now_vn_naive() -> datetime.datetime:
    return _now_vn().replace(tzinfo=None)


def _parse_vn_naive_datetime(raw: Any) -> Optional[datetime.datetime]:
    """
    Chuyển đổi đa định dạng ngày/giờ (datetime aware/naive, date, ISO-8601 có 'Z' hoặc '+07:00',
    chuỗi 'dd/mm/yyyy HH:MM') về `datetime` naive theo múi giờ Việt Nam (Asia/Ho_Chi_Minh)
    để so sánh nhất quán với `_now_vn_naive()`.
    """
    if raw is None:
        return None
    if isinstance(raw, datetime.datetime):
        if raw.tzinfo is not None:
            return raw.astimezone(_VN_TZ).replace(tzinfo=None)
        return raw
    if isinstance(raw, datetime.date):
        return datetime.datetime(raw.year, raw.month, raw.day, 23, 59, 59)

    text = str(raw).strip()
    if not text:
        return None

    # Ngày thuần YYYY-MM-DD -> cuối ngày 23:59:59 giờ VN
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        try:
            d = datetime.date.fromisoformat(text)
            return datetime.datetime(d.year, d.month, d.day, 23, 59, 59)
        except Exception:
            return None

    # Định dạng ngày Việt Nam dd/mm/yyyy [HH:MM[:SS]]
    m_vn = re.fullmatch(
        r"(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?",
        text,
    )
    if m_vn:
        dd, mm, yyyy, hh, mi, ss = m_vn.groups()
        try:
            return datetime.datetime(
                int(yyyy),
                int(mm),
                int(dd),
                int(hh) if hh is not None else 23,
                int(mi) if mi is not None else 59,
                int(ss) if ss is not None else 59,
            )
        except Exception:
            return None

    # Chuẩn ISO-8601 (hỗ trợ 'Z', '+07:00', mili giây...)
    iso_candidate = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    try:
        parsed = datetime.datetime.fromisoformat(iso_candidate)
        if parsed.tzinfo is not None:
            return parsed.astimezone(_VN_TZ).replace(tzinfo=None)
        return parsed
    except Exception:
        pass

    # Fallback tách tiền tố YYYY-MM-DD[T ]HH:MM[:SS]
    m_iso = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?", text)
    if m_iso:
        yyyy, mm, dd, hh, mi, ss = m_iso.groups()
        try:
            return datetime.datetime(
                int(yyyy),
                int(mm),
                int(dd),
                int(hh) if hh is not None else 23,
                int(mi) if mi is not None else 59,
                int(ss) if ss is not None else 59,
            )
        except Exception:
            return None
    return None


def _upcoming_sunday_end_iso(ref_dt: Optional[datetime.datetime] = None) -> str:
    """
    Trả về mốc hết hạn Chủ Nhật 23:59:59 của tuần hiện tại theo giờ Việt Nam (Asia/Ho_Chi_Minh).
    """
    now = ref_dt or _now_vn()
    days_until_sunday = (6 - now.weekday()) % 7
    sunday = (now + datetime.timedelta(days=days_until_sunday)).replace(
        hour=23, minute=59, second=59, microsecond=0
    )
    return sunday.strftime("%Y-%m-%dT%H:%M:%S")


def _strip_accents(text: str) -> str:
    if not text:
        return ""
    norm = unicodedata.normalize("NFD", str(text))
    stripped = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("Đ", "D")


def _slug_token(text: str, max_len: int = 48) -> str:
    cleaned = _strip_accents(str(text or "")).lower()
    cleaned = re.sub(r"[^a-z0-9]+", "-", cleaned).strip("-")
    return cleaned[:max_len] or "event"


def scrub_pii_text(text: str) -> str:
    """Loại bỏ triệt để mọi số điện thoại Việt Nam và địa chỉ email khỏi văn bản."""
    if not text:
        return ""
    cleaned = _EMAIL_PII_RE.sub("[ẩn email]", str(text))
    cleaned = _VN_PHONE_SPACED_RE.sub("[ẩn liên hệ]", cleaned)
    cleaned = _VN_PHONE_PII_RE.sub("[ẩn liên hệ]", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def scrub_pii_payload(obj: Any) -> Any:
    """
    Bộ lọc đệ quy xóa bỏ hoàn toàn mọi trường nhạy cảm (phone, email, personal address...)
    và regex-scrub toàn bộ chuỗi con trong JSON trả về.
    """
    if isinstance(obj, str):
        return scrub_pii_text(obj)
    if isinstance(obj, list):
        return [scrub_pii_payload(item) for item in obj]
    if isinstance(obj, tuple):
        return [scrub_pii_payload(item) for item in obj]
    if isinstance(obj, dict):
        cleaned: Dict[str, Any] = {}
        for k, v in obj.items():
            kl = str(k).strip().lower()
            if any(tok in kl for tok in _PII_KEY_TOKENS):
                continue
            cleaned[k] = scrub_pii_payload(v)
        return cleaned
    return obj


def _extract_allowed_numbers(texts: List[str]) -> List[str]:
    """
    Trích xuất danh sách các con số, mốc tiền tệ, phần trăm, ngày tháng, mã voucher hợp lệ
    từ Fact Sheet để cung cấp trực tiếp cho Cổng Kiểm Duyệt Số Liệu (G3).
    """
    corpus = " ".join(str(t or "") for t in texts if t)
    seen: set[str] = set()
    allowed: List[str] = []

    patterns = (
        r"\d{1,3}(?:[.,]\d{3})+\s*(?:vnđ|vnd|đồng|đ)",
        r"\d+(?:[.,]\d+)?\s*(?:triệu|trieu|tr|k|nghìn|ngàn)(?:\s*(?:đồng|vnđ|đ))?",
        r"\d+(?:[.,]\d+)?\s*%",
        r"\d{1,2}/\d{1,2}(?:/\d{2,4})?",
        r"\d{4}-\d{2}-\d{2}",
        r"\d{1,2}:\d{2}",
        r"\d+(?:[.,]\d+)?\s*°C",
        r"\b[A-Z]{2,}[A-Z0-9_-]*\d[A-Z0-9_-]*\b",
        r"\b\d+(?:[.,]\d+)?\b",
    )
    for pat in patterns:
        for m in re.finditer(pat, corpus, flags=re.IGNORECASE):
            tok = m.group(0).strip()
            if tok and tok not in seen:
                seen.add(tok)
                allowed.append(tok)
    return allowed[:60]


def normalize_sport_type(raw: Optional[str]) -> str:
    """
    Chuẩn hóa tên bộ môn về 6 nhãn tiếng Việt chuẩn của SPORTY:
    'Bóng đá', 'Cầu lông', 'Pickleball', 'Tennis', 'Bóng rổ', 'Thể thao chung'.
    """
    if raw is None:
        return "Thể thao chung"
    if isinstance(raw, (list, tuple)):
        for item in raw:
            cand = normalize_sport_type(str(item))
            if cand != "Thể thao chung":
                return cand
        return "Thể thao chung"

    text = str(raw).strip()
    if not text:
        return "Thể thao chung"

    if text.startswith("[") and text.endswith("]"):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return normalize_sport_type(parsed)
        except Exception:
            pass

    lowered = _strip_accents(text).lower()
    if any(k in lowered for k in ("pickleball", "pickle")):
        return "Pickleball"
    if any(k in lowered for k in ("cau long", "badminton")):
        return "Cầu lông"
    if any(k in lowered for k in ("bong da", "football", "soccer", "futsal")):
        return "Bóng đá"
    if any(k in lowered for k in ("tennis", "quan vot")):
        return "Tennis"
    if any(k in lowered for k in ("bong ro", "basketball")):
        return "Bóng rổ"
    return "Thể thao chung"


def normalize_category(raw: Optional[str], default: str = "Cẩm nang kỹ thuật") -> str:
    """
    Chuẩn hóa chuyên mục về 1 trong 6 chuyên mục chuẩn của Tạp chí Thể thao SPORTY.
    """
    if not raw:
        return default
    text = str(raw).strip()
    if text in EDITORIAL_CATEGORIES:
        return text
    lowered = _strip_accents(text).lower()
    if any(k in lowered for k in ("su kien", "giai dau", "uu dai", "khuyen mai", "event", "tournament")):
        return "Sự kiện SPORTY"
    if any(k in lowered for k in ("chien thuat", "luat choi", "luat thi dau", "tactic", "rule")):
        return "Chiến thuật & Luật chơi"
    if any(k in lowered for k in ("dung cu", "san bai", "vot", "giay", "thoi tiet", "gear", "equipment", "court")):
        return "Dụng cụ & Sân bãi"
    if any(k in lowered for k in ("dinh duong", "the luc", "chan thuong", "khoi dong", "phuc hoi", "fitness", "nutrition")):
        return "Dinh dưỡng & Thể lực"
    if any(k in lowered for k in ("cong dong", "cap keo", "bxh", "xep hang", "elo", "community", "digest")):
        return "Nhịp đập cộng đồng"
    if any(k in lowered for k in ("ky thuat", "cam nang", "huong dan", "technique", "guide")):
        return "Cẩm nang kỹ thuật"
    return default


def _format_vnd(amount: Any) -> str:
    try:
        val = int(round(float(amount)))
    except Exception:
        return ""
    if val <= 0:
        return "Miễn phí"
    return f"{val:,}".replace(",", ".") + "đ"


def _format_short_datetime(raw: Any) -> str:
    if not raw:
        return ""
    if isinstance(raw, datetime.datetime):
        return raw.strftime("%d/%m/%Y %H:%M")
    if isinstance(raw, datetime.date):
        return raw.strftime("%d/%m/%Y")
    text = str(raw).strip()
    if not text:
        return ""
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}:\d{2}))?", text)
    if m:
        yyyy, mm, dd, hhmm = m.groups()
        return f"{dd}/{mm}/{yyyy} {hhmm}" if hhmm else f"{dd}/{mm}/{yyyy}"
    return text[:40]


def _to_iso_datetime(raw: Any) -> Optional[str]:
    if not raw:
        return None
    if isinstance(raw, datetime.datetime):
        return raw.strftime("%Y-%m-%dT%H:%M:%S")
    if isinstance(raw, datetime.date):
        return f"{raw.strftime('%Y-%m-%d')}T23:59:59"
    text = str(raw).strip()
    if not text:
        return None
    m_iso = re.match(r"^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?", text)
    if m_iso:
        yyyy, mm, dd, hh, mi, ss = m_iso.groups()
        hh = hh or "23"
        mi = mi or "59"
        ss = ss or "59"
        return f"{yyyy}-{mm}-{dd}T{hh}:{mi}:{ss}"
    m_vn = re.match(r"^(\d{2})/(\d{2})/(\d{4})(?:\s+(\d{2}):(\d{2}))?", text)
    if m_vn:
        dd, mm, yyyy, hh, mi = m_vn.groups()
        hh = hh or "23"
        mi = mi or "59"
        return f"{yyyy}-{mm}-{dd}T{hh}:{mi}:00"
    return None


def assert_internal_only_url(url: str) -> str:
    """
    Tường lửa mạng nội bộ (Internal-Only Network Firewall):
    CHỈ cho phép gọi HTTP/HTTPS tới các host nội bộ trong `INTERNAL_ALLOWED_HOSTS`.
    Bất kỳ tên miền Internet ngoài, thiếu host, scheme lạ hoặc userinfo giả mạo nào
    đều bị chặn lập tức bằng `ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")`.
    """
    raw = str(url or "").strip()
    if not raw or any(ch in raw for ch in ("\r", "\n", "\x00")):
        raise ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")
    try:
        parsed = urlsplit(raw)
    except Exception as exc:
        raise ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN") from exc

    scheme = (parsed.scheme or "").lower()
    hostname = (parsed.hostname or "").strip().lower()
    if scheme not in ("http", "https") or not hostname:
        raise ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")
    if hostname not in INTERNAL_ALLOWED_HOSTS:
        raise ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN")
    return raw


def sanitize_internal_media_path(
    raw: Optional[str],
    *,
    strict: bool = False,
) -> Optional[str]:
    """
    Chỉ chấp nhận đường dẫn tài sản ảnh nội bộ thuộc sở hữu SPORTY bắt đầu bằng `/`
    (như `/api/news/covers/...`, `/api/news/backdrops/...`, `/api/ai/marketing/posters/...`,
    hoặc tên file poster nội bộ sạch).
    Tuyệt đối từ chối mọi URL ngoài (`http://`, `https://`, `//`, `data:`, `javascript:`) và `..`.
    - `strict=True`: ném `ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN")` khi đầu vào không rỗng nhưng không hợp lệ.
    - `strict=False`: trả về `None` an toàn.
    """
    if raw is None:
        return None
    val = str(raw).strip()
    if not val:
        return None
    if any(ch in val for ch in ("\r", "\n", "\x00")) or ".." in val or "\\" in val:
        if strict:
            raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN")
        return None
    lowered = val.lower()
    if lowered.startswith(("http://", "https://", "//", "data:", "javascript:", "ftp:", "file:")):
        if strict:
            raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN")
        return None
    if val.startswith("/") and not val.startswith("//"):
        return val
    if re.match(r"^[a-zA-Z0-9._-]+\.(png|jpg|jpeg|webp)$", val, flags=re.IGNORECASE):
        return f"/api/ai/marketing/posters/{val}"
    if strict:
        raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN")
    return None


def sanitize_internal_cta_url(
    raw: Optional[str],
    fallback: str = "/fields",
    strict: bool = False,
) -> str:
    """
    Chỉ cho phép đường dẫn điều hướng SPA nội bộ SPORTY bắt đầu bằng `/`.
    Từ chối tuyệt đối `http://`, `https://`, `//`, `javascript:`, `data:`, `mailto:`.
    - `strict=True`: ném `ValueError("EXTERNAL_CTA_URL_FORBIDDEN")` khi đầu vào không rỗng nhưng vi phạm.
    - `strict=False`: trả về `fallback` nội bộ an toàn.
    """
    safe_fb = (
        fallback
        if (isinstance(fallback, str) and fallback.startswith("/") and not fallback.startswith("//"))
        else "/fields"
    )
    if raw is None:
        return safe_fb
    val = str(raw).strip()
    if not val:
        return safe_fb
    lowered = val.lower()
    if (
        any(ch in val for ch in ("\r", "\n", "\x00"))
        or "\\" in val
        or lowered.startswith(("http://", "https://", "//", "javascript:", "data:", "vbscript:", "mailto:", "tel:"))
    ):
        if strict:
            raise ValueError("EXTERNAL_CTA_URL_FORBIDDEN")
        return safe_fb
    if val.startswith("/") and not val.startswith("//"):
        return val
    if strict:
        raise ValueError("EXTERNAL_CTA_URL_FORBIDDEN")
    return safe_fb


def _normalize_internal_asset_url(raw: Any) -> Optional[str]:
    """Alias nội bộ ủy quyền trực tiếp cho `sanitize_internal_media_path(..., strict=False)`."""
    return sanitize_internal_media_path(raw if raw is not None else None, strict=False)


def _safe_cta_url(raw: Any, fallback: str) -> str:
    """Alias nội bộ ủy quyền trực tiếp cho `sanitize_internal_cta_url(..., strict=False)`."""
    return sanitize_internal_cta_url(raw if raw is not None else None, fallback=fallback, strict=False)


def _compute_offline_seasonal_profile(now_vn: Optional[datetime.datetime] = None) -> Dict[str, Any]:
    """
    Bộ suy luận lịch ra sân theo mùa khí hậu Việt Nam & nhịp trong tuần 100% NGOẠI TUYẾN
    (chỉ dùng đồng hồ nội bộ `Asia/Ho_Chi_Minh`, tuyệt đối 0 gói tin ra Internet).
    """
    dt = now_vn or _now_vn()
    month = dt.month
    weekday = dt.weekday()  # 0=Thứ 2 .. 6=Chủ Nhật
    is_rainy_season = 5 <= month <= 11
    is_weekend_cycle = weekday >= 4  # Thứ 6, Thứ 7, Chủ Nhật

    if is_rainy_season:
        return {
            "season_key": "RAINY_SEASON",
            "season_label": f"Mùa mưa chiều tối (Tháng {month})",
            "prefer_indoor": True,
            "recommended_sport": "Cầu lông",
            "is_weekend_cycle": is_weekend_cycle,
            "cadence_label": "Cao điểm cuối tuần (Thứ 6 – Chủ Nhật)" if is_weekend_cycle else "Nhịp rèn luyện giữa tuần (Thứ 2 – Thứ 5)",
            "indoor_window": "17:00–21:30 (ưu tiên sân có mái che tránh mưa rào chiều tối)",
            "outdoor_window": "06:00–09:00 sáng (mặt sân thoáng khô, ít mưa)",
            "off_peak_window": "06:00–08:30 sáng và 13:30–16:00 chiều",
            "guidance_summary": (
                "ưu tiên sân trong nhà có mái che như Cầu lông, Bóng rổ trong nhà hoặc Pickleball có mái che "
                "vào khung chiều tối, và tận dụng sáng sớm 06:00–09:00 cho các trận Bóng đá/Tennis ngoài trời"
            ),
        }
    return {
        "season_key": "DRY_SEASON",
        "season_label": f"Mùa khô nắng ráo (Tháng {month})",
        "prefer_indoor": False,
        "recommended_sport": "Bóng đá",
        "is_weekend_cycle": is_weekend_cycle,
        "cadence_label": "Cao điểm cuối tuần (Thứ 6 – Chủ Nhật)" if is_weekend_cycle else "Nhịp rèn luyện giữa tuần (Thứ 2 – Thứ 5)",
        "indoor_window": "11:00–15:30 trưa – đầu chiều (tránh nắng gắt, giữ thể lực bền)",
        "outdoor_window": "06:00–08:30 sáng và 17:00–21:00 chiều tối",
        "off_peak_window": "06:00–08:30 sáng và 13:30–16:00 chiều",
        "guidance_summary": (
            "rất thuận lợi cho sân ngoài trời (Bóng đá, Tennis, Pickleball) vào sáng sớm 06:00–08:30 "
            "hoặc chiều mát từ 17:00, còn khung trưa 11:00–15:30 lý tưởng cho Cầu lông trong nhà"
        ),
    }


def _extract_list_payload(payload: Any, keys: Tuple[str, ...]) -> List[Dict[str, Any]]:
    if isinstance(payload, list):
        return [item for item in payload if isinstance(item, dict)]
    if isinstance(payload, dict):
        for key in keys:
            val = payload.get(key)
            if isinstance(val, list):
                return [item for item in val if isinstance(item, dict)]
    return []


def _parse_str_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(x).strip() for x in raw if str(x).strip()]
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return []
        if text.startswith("["):
            try:
                parsed = json.loads(text)
                if isinstance(parsed, list):
                    return [str(x).strip() for x in parsed if str(x).strip()]
            except Exception:
                pass
        return [part.strip() for part in re.split(r"[,•|;]", text) if part.strip()]
    return []


class InternalEventHarvester:
    """
    Bộ thu thập sự kiện nội bộ SPORTY v2.2 (100% REST nội bộ qua Tường lửa + DB cục bộ + Lịch mùa vụ ngoại tuyến).
    Tuyệt đối 0 gói tin ra Internet bên ngoài.
    """

    def __init__(
        self,
        booking_service_url: Optional[str] = None,
        identity_service_url: Optional[str] = None,
        timeout_seconds: float = INTERNAL_HTTP_TIMEOUT,
        cta_cache_ttl_seconds: float = CTA_STATE_CACHE_TTL_SECONDS,
    ):
        self.booking_service_url = assert_internal_only_url((booking_service_url or BOOKING_SERVICE_URL).rstrip("/"))
        self.identity_service_url = assert_internal_only_url((identity_service_url or IDENTITY_SERVICE_URL).rstrip("/"))
        self.timeout_seconds = min(3.0, max(0.2, float(timeout_seconds)))
        self.cta_cache_ttl_seconds = max(0.0, float(cta_cache_ttl_seconds))
        # Cache TTL ngắn (mặc định 30s) cho trạng thái thực thể liên kết theo (booking_url, ref)
        self._cta_state_cache: Dict[Tuple[str, str], Tuple[float, Dict[str, Any]]] = {}

    def clear_cta_state_cache(self) -> None:
        """Xóa toàn bộ bộ đệm TTL trạng thái CTA thực thể nội bộ."""
        self._cta_state_cache.clear()

    async def _fetch_json(self, client: httpx.AsyncClient, url: str) -> Optional[Any]:
        safe_url = assert_internal_only_url(url)
        try:
            res = await client.get(safe_url)
            if res.status_code == 200:
                return res.json()
        except Exception as exc:
            logger.debug("[InternalEventHarvester] Không thể gọi %s: %s", safe_url, exc)
        return None

    async def _fetch_local_marketing_campaigns(self) -> List[Dict[str, Any]]:
        def _query_sync() -> List[Dict[str, Any]]:
            conn = None
            try:
                conn = get_connection()
                if not conn:
                    return []
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT TOP 6
                            id,
                            campaign_code,
                            campaign_title,
                            homepage_banner_headline,
                            homepage_banner_subtext,
                            sport_types,
                            branch_name,
                            voucher_code,
                            discount_percent,
                            applicable_time_window,
                            start_at,
                            end_at,
                            poster_image_path,
                            bonus_perks_json,
                            status
                        FROM dbo.MarketingCampaigns
                        WHERE UPPER(ISNULL(status, '')) IN ('ACTIVE', 'PUBLISHED', 'APPROVED', 'SCHEDULED')
                        ORDER BY updated_at DESC, id DESC
                        """
                    )
                    rows = cursor.fetchall() or []
                    return [dict(r) for r in rows]
            except Exception as exc:
                logger.debug("[InternalEventHarvester] Bỏ qua dbo.MarketingCampaigns: %s", exc)
                return []
            finally:
                if conn is not None:
                    try:
                        conn.close()
                    except Exception:
                        pass

        try:
            return await asyncio.wait_for(asyncio.to_thread(_query_sync), timeout=2.5)
        except Exception:
            return []

    async def _collect_raw_internal_snapshot(self) -> Dict[str, Any]:
        tournaments_url = assert_internal_only_url(f"{self.booking_service_url}/api/tournaments")
        banners_url = assert_internal_only_url(f"{self.booking_service_url}/api/promotions/active-banners")
        leaderboard_url = assert_internal_only_url(f"{self.booking_service_url}/api/leaderboard")
        matchmaking_url = assert_internal_only_url(f"{self.identity_service_url}/api/matchmaking")
        branches_url = assert_internal_only_url(f"{self.identity_service_url}/api/branches")

        async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
            results = await asyncio.gather(
                self._fetch_json(client, tournaments_url),
                self._fetch_json(client, banners_url),
                self._fetch_json(client, leaderboard_url),
                self._fetch_json(client, matchmaking_url),
                self._fetch_json(client, branches_url),
                self._fetch_local_marketing_campaigns(),
                return_exceptions=True,
            )

        return {
            "tournaments_payload": results[0] if not isinstance(results[0], Exception) else None,
            "banners_payload": results[1] if not isinstance(results[1], Exception) else None,
            "leaderboard_payload": results[2] if not isinstance(results[2], Exception) else None,
            "matchmaking_payload": results[3] if not isinstance(results[3], Exception) else None,
            "branches_payload": results[4] if not isinstance(results[4], Exception) else None,
            "local_campaigns": results[5] if isinstance(results[5], list) else [],
        }

    def _build_tournament_events(self, payload: Any) -> List[Dict[str, Any]]:
        items = _extract_list_payload(payload, ("tournaments", "data"))
        events: List[Dict[str, Any]] = []
        status_scores = {
            "REGISTRATION_OPEN": 96,
            "ONGOING": 91,
            "UPCOMING": 87,
            "FULL": 80,
        }
        status_labels = {
            "REGISTRATION_OPEN": "Đang mở đăng ký",
            "ONGOING": "Đang thi đấu sôi nổi",
            "UPCOMING": "Sắp khởi tranh",
            "FULL": "Đã đủ suất thi đấu",
        }

        for row in items:
            status = str(row.get("status") or "").strip().upper()
            if status in ("DRAFT", "CANCELLED", "CANCELED", "COMPLETED"):
                continue

            slug = str(row.get("slug") or "").strip()
            tid = str(row.get("id") or "").strip()
            source_id = slug or tid
            if not source_id:
                continue

            title = scrub_pii_text(str(row.get("title") or "").strip())
            if not title:
                continue

            sport_type = normalize_sport_type(row.get("sport_type") or row.get("sportType"))
            branch_name = scrub_pii_text(str(row.get("branch_name") or row.get("branchName") or "Hệ thống sân SPORTY").strip())
            subtitle = scrub_pii_text(str(row.get("subtitle") or "").strip())

            max_p = int(row.get("max_participants") or row.get("maxParticipants") or 0)
            confirmed = int(row.get("confirmed_count") or row.get("confirmedCount") or 0)
            occupied = int(row.get("occupied_slots") or row.get("occupiedSlots") or confirmed)
            remaining = row.get("remaining_slots")
            if remaining is None:
                remaining = row.get("remainingSlots")
            if remaining is None and max_p > 0:
                remaining = max(0, max_p - occupied)

            effective_fee = row.get("effective_entry_fee")
            if effective_fee is None:
                effective_fee = row.get("effectiveEntryFee")
            if effective_fee is None:
                effective_fee = row.get("entry_fee")
            if effective_fee is None:
                effective_fee = row.get("entryFee")

            prize_text = scrub_pii_text(str(row.get("prize_pool_text") or row.get("prizePoolText") or "").strip())
            raw_event_start = row.get("event_start_at") or row.get("eventStartAt")
            raw_event_end = row.get("event_end_at") or row.get("eventEndAt")
            raw_reg_deadline = row.get("registration_deadline") or row.get("registrationDeadline")

            event_start = _format_short_datetime(raw_event_start)
            reg_deadline = _format_short_datetime(raw_reg_deadline)
            # Ưu tiên hạn đăng ký hoặc ngày kết thúc giải
            expires_at = (
                _to_iso_datetime(raw_reg_deadline)
                or _to_iso_datetime(raw_event_end)
                or _to_iso_datetime(raw_event_start)
            )

            fmt = str(row.get("format") or "").strip().upper()
            fmt_label = {
                "KNOCKOUT": "Loại trực tiếp",
                "ROUND_ROBIN": "Đấu vòng tròn tính điểm",
                "GROUP_KNOCKOUT": "Chia bảng + Loại trực tiếp",
            }.get(fmt, fmt)

            facts: List[str] = [
                f"Giải đấu: {title} — Bộ môn: {sport_type} ({status_labels.get(status, status or 'Đang mở')}).",
                f"Địa điểm tổ chức: {branch_name}.",
            ]
            if event_start:
                facts.append(f"Thời gian khởi tranh: {event_start}.")
            if reg_deadline and status in ("REGISTRATION_OPEN", "UPCOMING"):
                facts.append(f"Hạn chót đăng ký tham dự: {reg_deadline}.")
            if effective_fee is not None:
                fee_str = _format_vnd(effective_fee)
                if fee_str:
                    eb_note = " (đang áp dụng giá Early Bird)" if (row.get("is_early_bird_active") or row.get("isEarlyBirdActive")) else ""
                    facts.append(f"Lệ phí tham dự: {fee_str}{eb_note}.")
            if prize_text:
                facts.append(f"Cơ cấu giải thưởng: {prize_text}.")
            if max_p > 0:
                if remaining is not None:
                    facts.append(f"Tiến độ đăng ký: {occupied}/{max_p} đội/suất đã giữ chỗ, còn lại {int(remaining)} suất.")
                else:
                    facts.append(f"Quy mô giải đấu: tối đa {max_p} đội/VĐV tham gia.")
            if fmt_label:
                facts.append(f"Thể thức thi đấu: {fmt_label}.")

            # Chỉ giữ ảnh rộng nội bộ sạch bản quyền của SPORTY (banner_wide_url, từ chối mọi URL ngoài)
            event_asset_url = _normalize_internal_asset_url(
                row.get("banner_wide_url")
                or row.get("bannerWideUrl")
            )
            cta_url = f"/events/{quote(slug)}" if slug else "/events"
            cta_label = (
                f"Đăng ký {title[:42]} ngay"
                if status == "REGISTRATION_OPEN"
                else "Xem chi tiết giải đấu SPORTY"
            )
            if not subtitle:
                parts = [branch_name]
                if prize_text:
                    parts.append(f"Giải thưởng: {prize_text}")
                elif remaining is not None and max_p > 0:
                    parts.append(f"Còn {int(remaining)}/{max_p} suất")
                subtitle = " • ".join(parts)

            clean_facts = facts[:8]
            events.append(scrub_pii_payload({
                "event_key": f"tournament:{source_id}",
                "event_type": "TOURNAMENT",
                "origin_type": "AI_EVENT",
                "source_event_id": source_id,
                "sport_type": sport_type,
                "category": "Sự kiện SPORTY",
                "title": title,
                "subtitle": subtitle[:220],
                "fact_bullets": clean_facts,
                "facts_bullets": list(clean_facts),
                "allowed_numbers": _extract_allowed_numbers([title, subtitle] + clean_facts),
                "event_asset_url": event_asset_url,
                "existing_image_url": event_asset_url,
                "cta_url": cta_url,
                "cta_label": cta_label,
                "freshness_score": status_scores.get(status, 75),
                "expires_at": expires_at,
                "linked_entity_ref": f"TOURNAMENT:{source_id}",
                "meta": {
                    "tournament_id": row.get("id"),
                    "slug": slug,
                    "status": status,
                    "branch_name": branch_name,
                    "remaining_slots": remaining,
                    "max_participants": max_p,
                    "entry_fee": effective_fee,
                    "event_start_at": event_start,
                },
            }))

        return events

    def _build_campaign_events(
        self,
        banners_payload: Any,
        local_campaigns: List[Dict[str, Any]],
    ) -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        seen_ids: set[str] = set()

        def _append_campaign(row: Dict[str, Any], source_tag: str) -> None:
            campaign_code = str(row.get("campaign_code") or row.get("campaignCode") or "").strip()
            voucher_code = str(row.get("voucher_code") or row.get("voucherCode") or row.get("code") or "").strip().upper()
            cid = str(row.get("id") or "").strip()
            source_id = campaign_code or voucher_code or cid
            if not source_id:
                return
            dedup_key = source_id.lower()
            if dedup_key in seen_ids:
                return
            seen_ids.add(dedup_key)

            title = scrub_pii_text(str(
                row.get("banner_headline")
                or row.get("bannerHeadline")
                or row.get("homepage_banner_headline")
                or row.get("campaign_title")
                or row.get("campaignTitle")
                or voucher_code
                or ""
            ).strip())
            if not title:
                return

            subtitle = scrub_pii_text(str(
                row.get("banner_subtext")
                or row.get("bannerSubtext")
                or row.get("homepage_banner_subtext")
                or ""
            ).strip())

            raw_sports = (
                row.get("sport_types")
                or row.get("sportTypes")
                or row.get("sport_types_json")
                or row.get("sport_type")
                or row.get("sportType")
            )
            sport_list = _parse_str_list(raw_sports)
            sport_type = normalize_sport_type(sport_list[0] if sport_list else raw_sports)

            branch_name = scrub_pii_text(str(row.get("branch_name") or row.get("branchName") or "Toàn hệ thống SPORTY").strip())
            discount_pct = row.get("discount_percent")
            if discount_pct is None:
                discount_pct = row.get("discountPercent")
            try:
                discount_val = float(discount_pct or 0)
            except Exception:
                discount_val = 0.0

            time_window = str(row.get("applicable_time_window") or row.get("applicableTimeWindow") or "").strip()
            raw_start = row.get("start_at") or row.get("startAt") or row.get("start_time") or row.get("startTime")
            raw_end = row.get("end_at") or row.get("endAt") or row.get("end_time") or row.get("endTime")
            start_at = _format_short_datetime(raw_start)
            end_at = _format_short_datetime(raw_end)
            expires_at = _to_iso_datetime(raw_end)

            perks = _parse_str_list(row.get("bonus_perks") or row.get("bonusPerks") or row.get("bonus_perks_json"))
            display_status = str(row.get("display_status") or row.get("displayStatus") or row.get("status") or "ACTIVE").upper()

            facts: List[str] = [f"Chiến dịch SPORTY: {title}."]
            if subtitle:
                facts.append(f"Nội dung nổi bật: {subtitle}.")
            if voucher_code and discount_val > 0:
                pct_str = f"{int(discount_val)}" if discount_val.is_integer() else f"{discount_val:.1f}"
                facts.append(f"Mã ưu đãi: {voucher_code} — Giảm {pct_str}% tiền đặt sân theo điều kiện áp dụng.")
            elif voucher_code:
                facts.append(f"Mã ưu đãi áp dụng khi đặt sân: {voucher_code}.")
            elif discount_val > 0:
                pct_str = f"{int(discount_val)}" if discount_val.is_integer() else f"{discount_val:.1f}"
                facts.append(f"Mức ưu đãi: Giảm {pct_str}% giá thuê sân.")

            facts.append(f"Phạm vi cơ sở: {branch_name}.")
            if sport_list:
                facts.append(f"Bộ môn áp dụng: {', '.join(sport_list[:5])}.")
            if time_window:
                facts.append(f"Khung giờ áp dụng: {time_window}.")
            if start_at or end_at:
                period = f"{start_at or 'Hiện tại'} đến {end_at or 'khi hết lượt'}"
                facts.append(f"Thời gian diễn ra: {period}.")
            if perks:
                facts.append(f"Đặc quyền đi kèm: {', '.join(perks[:4])}.")

            event_asset_url = _normalize_internal_asset_url(
                row.get("banner_wide_url")
                or row.get("bannerWideUrl")
                or row.get("poster_image_url")
                or row.get("posterImageUrl")
                or row.get("poster_image_path")
                or row.get("posterImagePath")
            )

            default_cta = f"/fields?voucher={quote(voucher_code)}" if voucher_code else "/fields"
            if sport_type != "Thể thao chung" and not voucher_code:
                default_cta = f"/fields?sport={quote(sport_type)}"
            cta_url = _safe_cta_url(row.get("cta_url") or row.get("ctaUrl"), default_cta)
            cta_label = str(row.get("cta_label") or row.get("ctaLabel") or "").strip() or (
                f"Đặt sân áp mã {voucher_code}" if voucher_code else "Đặt sân ưu đãi SPORTY ngay"
            )

            if not subtitle:
                parts = [branch_name]
                if voucher_code:
                    parts.append(f"Mã {voucher_code}")
                if discount_val > 0:
                    parts.append(f"Giảm {int(discount_val) if discount_val.is_integer() else discount_val}%")
                subtitle = " • ".join(parts)

            linked_ref = f"PROMOTION:{voucher_code or campaign_code or source_id}"
            freshness = 92 if display_status == "ENDING_SOON" else (88 if source_tag == "booking_banners" else 82)
            clean_facts = facts[:8]
            events.append(scrub_pii_payload({
                "event_key": f"campaign:{source_id}",
                "event_type": "CAMPAIGN",
                "origin_type": "AI_EVENT",
                "source_event_id": source_id,
                "sport_type": sport_type,
                "category": "Sự kiện SPORTY",
                "title": title,
                "subtitle": subtitle[:220],
                "fact_bullets": clean_facts,
                "facts_bullets": list(clean_facts),
                "allowed_numbers": _extract_allowed_numbers([title, subtitle, voucher_code] + clean_facts),
                "event_asset_url": event_asset_url,
                "existing_image_url": event_asset_url,
                "cta_url": cta_url,
                "cta_label": cta_label,
                "freshness_score": freshness,
                "expires_at": expires_at,
                "linked_entity_ref": linked_ref,
                "meta": {
                    "source": source_tag,
                    "campaign_code": campaign_code or None,
                    "voucher_code": voucher_code or None,
                    "discount_percent": discount_val,
                    "branch_name": branch_name,
                    "display_status": display_status,
                },
            }))

        for banner in _extract_list_payload(banners_payload, ("banners", "data")):
            _append_campaign(banner, "booking_banners")

        for camp in local_campaigns:
            _append_campaign(camp, "ai_marketing_db")

        return events[:6]

    def _build_matchmaking_events(self, payload: Any) -> List[Dict[str, Any]]:
        posts = _extract_list_payload(payload, ("data", "posts", "matchmaking"))
        if not posts:
            return []

        grouped: Dict[str, List[Dict[str, Any]]] = {}
        for post in posts:
            sport = normalize_sport_type(post.get("sport_type") or post.get("sportType") or post.get("sport"))
            grouped.setdefault(sport, []).append(post)

        ranked_groups = sorted(grouped.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:2]
        events: List[Dict[str, Any]] = []
        expires_at = _upcoming_sunday_end_iso()

        for idx, (sport_type, group_posts) in enumerate(ranked_groups):
            count = len(group_posts)
            branches = sorted({
                scrub_pii_text(str(p.get("branch_name") or p.get("branchName") or "").strip())
                for p in group_posts
                if str(p.get("branch_name") or p.get("branchName") or "").strip()
            })
            open_count = sum(1 for p in group_posts if str(p.get("status") or "open").lower() == "open")
            sample_titles = [
                scrub_pii_text(str(p.get("title") or "").strip())
                for p in group_posts[:3]
                if str(p.get("title") or "").strip()
            ]
            split_prices = []
            for p in group_posts:
                sp = p.get("split_price_per_player") or p.get("splitPricePerPlayer")
                if sp:
                    try:
                        val = int(round(float(sp)))
                        if val > 0:
                            split_prices.append(val)
                    except Exception:
                        pass

            facts: List[str] = [
                f"Sàn cáp kèo SPORTY hiện ghi nhận {count} kèo giao lưu môn {sport_type} (trong đó có {open_count} kèo đang mở tìm đồng đội/đối thủ)."
            ]
            if branches:
                facts.append(f"Các cơ sở sôi động nhất: {', '.join(branches[:4])}.")
            if split_prices:
                min_p, max_p = min(split_prices), max(split_prices)
                if min_p == max_p:
                    facts.append(f"Chi phí chia sân tham khảo trên sàn: khoảng {_format_vnd(min_p)}/người.")
                else:
                    facts.append(f"Chi phí chia sân tham khảo trên sàn: từ {_format_vnd(min_p)} đến {_format_vnd(max_p)}/người.")
            for st in sample_titles[:2]:
                facts.append(f"Kèo tiêu biểu đang thu hút người chơi: \"{st}\".")
            facts.append("Người chơi có thể ghép kèo theo điểm trình độ ELO cân bằng và chia tiền sân minh bạch ngay trên SPORTY.")

            sport_slug = _slug_token(sport_type)
            cta_url = f"/matchmaking?sport={quote(sport_type)}" if sport_type != "Thể thao chung" else "/matchmaking"
            clean_facts = facts[:7]
            title = f"Nhịp Đập Sàn Cáp Kèo {sport_type} SPORTY: {count} Kèo Đang Sôi Động"
            subtitle = f"{open_count} kèo đang mở tại {', '.join(branches[:2]) if branches else 'hệ thống sân SPORTY'}"
            events.append(scrub_pii_payload({
                "event_key": f"matchmaking:{sport_slug}",
                "event_type": "MATCHMAKING",
                "origin_type": "AI_EVENT",
                "source_event_id": f"matchmaking-{sport_slug}",
                "sport_type": sport_type,
                "category": "Nhịp đập cộng đồng",
                "title": title,
                "subtitle": subtitle,
                "fact_bullets": clean_facts,
                "facts_bullets": list(clean_facts),
                "allowed_numbers": _extract_allowed_numbers([title, subtitle] + clean_facts),
                "event_asset_url": None,
                "existing_image_url": None,
                "cta_url": cta_url,
                "cta_label": f"Tham gia cáp kèo {sport_type} ngay",
                "freshness_score": 84 - idx * 3,
                "expires_at": expires_at,
                "linked_entity_ref": f"MATCHMAKING:{sport_type}",
                "meta": {
                    "total_posts": count,
                    "open_posts": open_count,
                    "branches": branches[:5],
                },
            }))

        return events

    def _build_leaderboard_events(self, payload: Any) -> List[Dict[str, Any]]:
        if not isinstance(payload, dict):
            return []

        now_vn = _now_vn()
        month = str(payload.get("month") or now_vn.strftime("%Y-%m")).strip()
        top_active = payload.get("top_active_month") or payload.get("topActiveMonth") or []
        top_elo = payload.get("top_elo") or payload.get("topElo") or []
        top_fair = payload.get("top_fair_play") or payload.get("topFairPlay") or []

        if not isinstance(top_active, list):
            top_active = []
        if not isinstance(top_elo, list):
            top_elo = []
        if not isinstance(top_fair, list):
            top_fair = []

        if not top_active and not top_elo and not top_fair:
            return []

        facts: List[str] = [f"Bảng Xếp Hạng Cộng Đồng SPORTY tháng {month} cập nhật theo số buổi ra sân thực tế và điểm trình độ ELO."]
        detected_sport = "Thể thao chung"

        if top_active:
            leaders = []
            for entry in top_active[:3]:
                if not isinstance(entry, dict):
                    continue
                name = scrub_pii_text(str(entry.get("full_name") or entry.get("username") or "Thành viên SPORTY").strip())
                bookings = int(entry.get("bookings_count") or 0)
                checked = int(entry.get("checked_in_count") or 0)
                leaders.append(f"{name} ({bookings} lượt đặt, {checked} lượt check-in)")
                if detected_sport == "Thể thao chung" and entry.get("favorite_sports"):
                    detected_sport = normalize_sport_type(entry.get("favorite_sports"))
            if leaders:
                facts.append(f"Top thành viên năng nổ nhất tháng {month}: {', '.join(leaders)}.")

        if top_elo:
            elo_leaders = []
            for entry in top_elo[:3]:
                if not isinstance(entry, dict):
                    continue
                name = scrub_pii_text(str(entry.get("full_name") or entry.get("username") or "Tay vợt SPORTY").strip())
                elo = int(entry.get("elo_rating") or entry.get("elo") or 0)
                if elo > 0:
                    elo_leaders.append(f"{name} ({elo} ELO)")
                else:
                    elo_leaders.append(name)
            if elo_leaders:
                facts.append(f"Top dẫn đầu bảng điểm ELO cộng đồng: {', '.join(elo_leaders)}.")

        if top_fair:
            first_fp = top_fair[0] if isinstance(top_fair[0], dict) else {}
            fp_name = scrub_pii_text(str(first_fp.get("full_name") or first_fp.get("username") or "").strip())
            fp_score = first_fp.get("fair_play") or first_fp.get("fair_play_score")
            if fp_name:
                score_note = f" ({fp_score} điểm Fair-Play)" if fp_score else ""
                facts.append(f"Gương mặt Fair-Play tiêu biểu: {fp_name}{score_note}.")

        expires_at = (now_vn + datetime.timedelta(days=14)).strftime("%Y-%m-%dT%H:%M:%S")
        clean_facts = facts[:6]
        title = f"Điểm Danh Top Dẫn Đầu Bảng Xếp Hạng Cộng Đồng SPORTY Tháng {month}"
        subtitle = f"Cập nhật Top Năng Nổ & Top ELO tháng {month} tại hệ thống sân SPORTY"
        return [scrub_pii_payload({
            "event_key": f"leaderboard:{month}",
            "event_type": "LEADERBOARD",
            "origin_type": "AI_EVENT",
            "source_event_id": f"leaderboard-{month}",
            "sport_type": detected_sport,
            "category": "Nhịp đập cộng đồng",
            "title": title,
            "subtitle": subtitle,
            "fact_bullets": clean_facts,
            "facts_bullets": list(clean_facts),
            "allowed_numbers": _extract_allowed_numbers([title, subtitle] + clean_facts),
            "event_asset_url": None,
            "existing_image_url": None,
            "cta_url": "/leaderboard",
            "cta_label": "Xem Bảng Xếp Hạng Cộng Đồng",
            "freshness_score": 78,
            "expires_at": expires_at,
            "linked_entity_ref": "LEADERBOARD:monthly",
            "meta": {
                "month": month,
                "active_count": len(top_active),
                "elo_count": len(top_elo),
            },
        })]

    def _build_weather_event(
        self,
        branches: List[Dict[str, Any]],
    ) -> Dict[str, Any]:
        """
        Tạo sự kiện gợi ý lịch ra sân trong nhà / ngoài trời theo mùa Việt Nam & nhịp cao điểm/thấp điểm
        100% NGOẠI TUYẾN (không gọi bất kỳ API thời tiết bên ngoài Internet nào).
        """
        today_vn = _now_vn()
        today_str = today_vn.strftime("%Y-%m-%d")
        today_display = today_vn.strftime("%d/%m/%Y")
        # Gợi ý lịch ra sân theo tuần tự hết hạn lúc Chủ Nhật 23:59:59 giờ Việt Nam
        expires_at = _upcoming_sunday_end_iso(today_vn)
        profile = _compute_offline_seasonal_profile(today_vn)

        active_branches = [
            scrub_pii_text(str(b.get("name") or "").strip())
            for b in branches
            if isinstance(b, dict) and str(b.get("name") or "").strip()
        ]
        branch_names = active_branches[:4] if active_branches else list(_DEFAULT_INTERNAL_BRANCH_NAMES)

        facts: List[str] = [
            f"Gợi ý điều phối lịch ra sân nội bộ SPORTY ngày {today_display} ({profile['season_label']} — {profile['cadence_label']}).",
            f"Khung giờ sân ngoài trời thuận lợi (Bóng đá, Tennis, Pickleball): {profile['outdoor_window']}.",
            f"Khung giờ sân trong nhà / có mái che (Cầu lông, Bóng rổ, Pickleball): {profile['indoor_window']}.",
            f"Khung giờ thấp điểm dễ chọn sân đẹp và tránh ùn tắc đặt lịch: {profile['off_peak_window']}.",
            f"Hệ thống SPORTY hiện vận hành đồng bộ các cụm sân trong nhà và ngoài trời tại {len(active_branches) if active_branches else len(branch_names)} cơ sở: {', '.join(branch_names)}.",
        ]

        if profile["is_weekend_cycle"]:
            facts.append(
                "Nhịp cuối tuần (Thứ 6 – Chủ Nhật) thường kín lịch sớm ở khung 17:30–21:00; người chơi nên đặt sân trước 24–48 giờ hoặc chọn khung sáng sớm."
            )
        else:
            facts.append(
                "Nhịp giữa tuần (Thứ 2 – Thứ 5) có nhiều khung giờ đẹp liên tiếp, phù hợp duy trì lịch tập kỹ thuật 60–90 phút và ghép kèo giao lưu."
            )

        if profile["prefer_indoor"]:
            sport_type = "Cầu lông"
            title = f"Gợi Ý Lịch Ra Sân Ngày {today_display}: Ưu Tiên Sân Trong Nhà & Khung Giờ Đẹp Tại SPORTY"
            subtitle = f"{profile['season_label']} • Gợi ý sân Cầu lông có mái che & khung thấp điểm"
            cta_url = sanitize_internal_cta_url("/fields?sport=C%E1%BA%A7u%20l%C3%B4ng")
            cta_label = "Đặt sân Cầu lông trong nhà ngay"
        else:
            sport_type = "Bóng đá"
            title = f"Gợi Ý Khung Giờ Ra Sân Lý Tưởng Ngày {today_display}: Chọn Sân Ngoài Trời & Trong Nhà Tại SPORTY"
            subtitle = f"{profile['season_label']} • Sân ngoài trời sáng/chiều mát & sân trong nhà giờ trưa"
            cta_url = sanitize_internal_cta_url("/fields")
            cta_label = "Chọn khung giờ đẹp đặt sân ngay"

        clean_facts = facts[:7]
        return scrub_pii_payload({
            "event_key": f"weather:{today_str}",
            "event_type": "WEATHER",
            "origin_type": "AI_EVENT",
            "source_event_id": f"weather-{today_str}",
            "sport_type": sport_type,
            "category": "Dụng cụ & Sân bãi",
            "title": title,
            "subtitle": subtitle,
            "fact_bullets": clean_facts,
            "facts_bullets": list(clean_facts),
            "allowed_numbers": _extract_allowed_numbers([title, subtitle] + clean_facts),
            "event_asset_url": None,
            "existing_image_url": None,
            "cta_url": cta_url,
            "cta_label": cta_label,
            "freshness_score": 72,
            "expires_at": expires_at,
            "linked_entity_ref": f"FIELDS:{sport_type}",
            "meta": {
                "date": today_str,
                "season_key": profile["season_key"],
                "prefer_indoor": profile["prefer_indoor"],
                "is_weekend_cycle": profile["is_weekend_cycle"],
                "offline_seasonal_heuristic": True,
                "branch_count": len(active_branches) if active_branches else len(branch_names),
            },
        })

    async def harvest_events(self, include_weather: bool = True) -> List[Dict[str, Any]]:
        """
        Thu thập song song tất cả sự kiện nội bộ đang diễn ra trên SPORTY (0% gọi Internet ngoài).
        Luôn bảo đảm trả về ít nhất 1 ngữ cảnh Điều phối lịch sân theo mùa nội bộ nếu
        các microservice tạm thời offline.
        """
        raw = await self._collect_raw_internal_snapshot()
        branches = _extract_list_payload(raw["branches_payload"], ("data", "branches"))

        events: List[Dict[str, Any]] = []
        events.extend(self._build_tournament_events(raw["tournaments_payload"]))
        events.extend(self._build_campaign_events(raw["banners_payload"], raw["local_campaigns"]))
        events.extend(self._build_matchmaking_events(raw["matchmaking_payload"]))
        events.extend(self._build_leaderboard_events(raw["leaderboard_payload"]))

        if include_weather or not events:
            events.append(self._build_weather_event(branches))

        events.sort(
            key=lambda ev: (
                -int(ev.get("freshness_score") or 0),
                _EVENT_TYPE_PRIORITY.get(str(ev.get("event_type") or ""), 99),
                str(ev.get("title") or ""),
            )
        )
        return events

    async def harvest_weekly_community_digest(self, sport_type: Optional[str] = None) -> Dict[str, Any]:
        """
        Tổng hợp Bản tin Cộng đồng Tuần (`AI_COMMUNITY_DIGEST`) từ số liệu nội bộ thật (0% gọi Internet ngoài):
        - Sàn cáp kèo đang mở theo bộ môn
        - Bảng xếp hạng ELO & Fair-Play (lọc sạch 100% PII: 0 SĐT, 0 email, 0 địa chỉ cá nhân)
        - Giải đấu `REGISTRATION_OPEN` / `UPCOMING` kèm `remaining_slots` & `prize_pool_text`
        - Gợi ý khung giờ thấp điểm & sân trong nhà/ngoài trời theo mùa nội bộ.
        """
        now_vn = _now_vn()
        iso_year, iso_week, _ = now_vn.isocalendar()
        expires_at = (now_vn + datetime.timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%S")
        requested_sport = normalize_sport_type(sport_type) if sport_type else None
        if requested_sport == "Thể thao chung":
            requested_sport = None

        raw = await self._collect_raw_internal_snapshot()
        branches = _extract_list_payload(raw["branches_payload"], ("data", "branches"))
        all_tournaments = self._build_tournament_events(raw["tournaments_payload"])
        open_tournaments = [
            t for t in all_tournaments
            if str((t.get("meta") or {}).get("status") or "").upper() in ("REGISTRATION_OPEN", "UPCOMING", "")
        ]
        if requested_sport:
            sport_tours = [t for t in open_tournaments if t.get("sport_type") == requested_sport]
            if sport_tours:
                open_tournaments = sport_tours

        matchmaking_posts = _extract_list_payload(raw["matchmaking_payload"], ("data", "posts", "matchmaking"))
        leaderboard = raw["leaderboard_payload"] if isinstance(raw["leaderboard_payload"], dict) else {}
        seasonal_profile = _compute_offline_seasonal_profile(now_vn)

        open_matches_by_sport: Dict[str, int] = {}
        filtered_open_matches: List[Dict[str, Any]] = []
        for post in matchmaking_posts:
            sp = normalize_sport_type(post.get("sport_type") or post.get("sportType") or post.get("sport"))
            is_open = str(post.get("status") or "open").lower() == "open"
            if is_open:
                open_matches_by_sport[sp] = open_matches_by_sport.get(sp, 0) + 1
                if not requested_sport or sp == requested_sport:
                    filtered_open_matches.append(post)

        primary_sport = requested_sport or "Thể thao chung"
        if not requested_sport and open_matches_by_sport:
            non_general = [(sp, cnt) for sp, cnt in open_matches_by_sport.items() if sp != "Thể thao chung"]
            if non_general:
                primary_sport = max(non_general, key=lambda kv: kv[1])[0]
        elif not requested_sport and open_tournaments:
            primary_sport = str(open_tournaments[0].get("sport_type") or "Thể thao chung")

        top_elo = leaderboard.get("top_elo") or leaderboard.get("topElo") or []
        top_active = leaderboard.get("top_active_month") or leaderboard.get("topActiveMonth") or []
        top_fair = leaderboard.get("top_fair_play") or leaderboard.get("topFairPlay") or []
        if not isinstance(top_elo, list):
            top_elo = []
        if not isinstance(top_active, list):
            top_active = []
        if not isinstance(top_fair, list):
            top_fair = []

        scope_label = f"môn {primary_sport} " if requested_sport else ""
        facts: List[str] = [
            f"Bản tin tổng kết cộng đồng SPORTY {scope_label}Tuần {iso_week}/{iso_year} tổng hợp số liệu sàn cáp kèo, giải đấu mở đăng ký, BXH ELO và gợi ý khung giờ ra sân cuối tuần."
        ]

        if open_matches_by_sport:
            breakdown_txt = ", ".join(
                f"{sp}: {cnt} kèo mở"
                for sp, cnt in sorted(open_matches_by_sport.items(), key=lambda kv: -kv[1])[:4]
            )
            facts.append(
                f"Sàn cáp kèo SPORTY đang ghi nhận {len(filtered_open_matches)} kèo mở tuyển đồng đội ({breakdown_txt})."
            )
        else:
            facts.append(
                "Sàn cáp kèo SPORTY hỗ trợ ghép đội cân bằng theo điểm trình độ ELO và chia tiền sân minh bạch cho cả 5 bộ môn."
            )

        if open_tournaments:
            top_t = open_tournaments[0]
            t_meta = top_t.get("meta") or {}
            rem = t_meta.get("remaining_slots")
            slot_note = f", còn {int(rem)} suất đăng ký" if rem is not None else ""
            prize_note = ""
            for fb in top_t.get("fact_bullets") or []:
                if "giải thưởng" in fb.lower():
                    prize_note = f" ({fb.rstrip('.')})"
                    break
            facts.append(
                f"Hệ thống đang có {len(open_tournaments)} giải đấu mở đăng ký/sắp khởi tranh, nổi bật là {top_t['title']} ({top_t['sport_type']}{slot_note}){prize_note}."
            )

        if top_elo:
            elo_names = []
            for entry in top_elo[:3]:
                if isinstance(entry, dict):
                    nm = scrub_pii_text(str(entry.get("full_name") or entry.get("team_name") or entry.get("username") or "").strip())
                    elo_val = int(entry.get("elo_rating") or entry.get("elo") or 0)
                    if nm:
                        elo_names.append(f"{nm} ({elo_val} ELO)" if elo_val > 0 else nm)
            if elo_names:
                facts.append(f"Gương mặt nổi bật trên Bảng Xếp Hạng ELO cộng đồng: {', '.join(elo_names)}.")

        if top_fair:
            fp_first = top_fair[0] if isinstance(top_fair[0], dict) else {}
            fp_name = scrub_pii_text(str(fp_first.get("full_name") or fp_first.get("username") or "").strip())
            fp_score = fp_first.get("fair_play") or fp_first.get("fair_play_score")
            if fp_name:
                score_bit = f" ({fp_score} điểm Fair-Play)" if fp_score else ""
                facts.append(f"Điểm sáng tinh thần thi đấu Fair-Play: {fp_name}{score_bit}.")
        elif top_active and not top_elo:
            act_names = [
                scrub_pii_text(str(e.get("full_name") or e.get("username") or "").strip())
                for e in top_active[:3]
                if isinstance(e, dict) and str(e.get("full_name") or e.get("username") or "").strip()
            ]
            if act_names:
                facts.append(f"Các thành viên ra sân tích cực nhất tháng trên SPORTY: {', '.join(act_names)}.")

        facts.append(
            f"Điều phối lịch sân {seasonal_profile['season_label']}: {seasonal_profile['guidance_summary']}. "
            f"Khung giờ thấp điểm dễ chọn sân đẹp: {seasonal_profile['off_peak_window']}."
        )

        if branches:
            branch_names = [scrub_pii_text(str(b.get("name") or "").strip()) for b in branches if str(b.get("name") or "").strip()]
            if branch_names:
                facts.append(f"Hệ thống phục vụ đồng bộ tại {len(branch_names)} cơ sở SPORTY: {', '.join(branch_names[:4])}.")

        clean_facts = [scrub_pii_text(f) for f in facts[:7] if scrub_pii_text(f)]
        title = (
            f"Nhịp Đập Cộng Đồng {primary_sport} SPORTY Tuần {iso_week}/{iso_year}: Cáp Kèo, Giải Đấu & Giờ Đẹp Cuối Tuần"
            if requested_sport
            else f"Nhịp Đập Cộng Đồng SPORTY Tuần {iso_week}/{iso_year}: Điểm Nóng Cáp Kèo, Giải Đấu & Lịch Ra Sân"
        )
        subtitle = (
            f"{len(filtered_open_matches)} kèo mở • {len(open_tournaments)} giải đấu nổi bật • {seasonal_profile['season_label']}"
            if (filtered_open_matches or open_tournaments)
            else f"Tổng hợp nhịp đập sân đấu & gợi ý khung giờ đẹp tuần {iso_week}/{iso_year} ({seasonal_profile['season_label']})"
        )
        sport_suffix = f"-{_slug_token(primary_sport)}" if requested_sport else ""
        cta_url = sanitize_internal_cta_url(
            f"/matchmaking?sport={quote(primary_sport)}" if requested_sport else "/matchmaking",
            fallback="/matchmaking",
        )
        linked_ref = f"MATCHMAKING:{primary_sport}"

        raw_digest = {
            "event_key": f"community_digest:{iso_year}-W{iso_week:02d}{sport_suffix}",
            "event_type": "COMMUNITY_DIGEST",
            "origin_type": "AI_COMMUNITY_DIGEST",
            "source_event_id": f"weekly-digest-{iso_year}-W{iso_week:02d}{sport_suffix}",
            "sport_type": primary_sport,
            "category": "Nhịp đập cộng đồng",
            "title": title,
            "subtitle": subtitle[:220],
            "facts_bullets": clean_facts,
            "fact_bullets": list(clean_facts),
            "allowed_numbers": _extract_allowed_numbers([title, subtitle] + clean_facts),
            "event_asset_url": None,
            "existing_image_url": None,
            "cta_url": cta_url,
            "cta_label": (
                f"Tham gia sàn cáp kèo {primary_sport} SPORTY"
                if requested_sport
                else "Tham gia sàn cáp kèo & cộng đồng SPORTY"
            ),
            "freshness_score": 86,
            "expires_at": expires_at,
            "linked_entity_ref": linked_ref,
            "meta": {
                "origin_type": "AI_COMMUNITY_DIGEST",
                "iso_year": iso_year,
                "iso_week": iso_week,
                "open_matches_count": len(filtered_open_matches),
                "open_matches_by_sport": open_matches_by_sport,
                "active_tournaments_count": len(open_tournaments),
                "elo_leaders_count": len(top_elo),
                "season_key": seasonal_profile["season_key"],
                "prefer_indoor": seasonal_profile["prefer_indoor"],
                "offline_seasonal_heuristic": True,
            },
        }
        # Chốt chặn cuối cùng: quét đệ quy bảo đảm 0% PII (SĐT, email, địa chỉ cá nhân)
        return scrub_pii_payload(raw_digest)

    async def check_linked_entity_status(
        self,
        linked_entity_ref: Optional[str],
        *,
        use_cache: bool = False,
    ) -> Dict[str, Any]:
        """
        Kiểm tra nhanh trạng thái thực thể nội bộ liên kết (timeout <= 1.5s) để CTA trang chi tiết
        tự động chuyển sang nút dự phòng nếu giải đấu đã đóng sổ/hết hạn đăng ký/hủy hoặc khuyến mãi đã hết hạn.
        Luôn trả về `active=True` an toàn (fail-open) nếu microservice tạm không kết nối được hoặc ref rỗng.
        Khi `use_cache=True`, áp dụng cache bộ nhớ trong 30 giây cho các kết quả thực từ microservice.
        """
        raw_ref = str(linked_entity_ref or "").strip()
        if not raw_ref or ":" not in raw_ref:
            return {"active": True, "status": "NONE", "reason": None}

        prefix, ident = raw_ref.split(":", 1)
        entity_kind = prefix.strip().upper()
        entity_id = ident.strip()
        if not entity_id:
            return {"active": True, "status": "NONE", "reason": None}

        if entity_kind in ("MATCHMAKING", "LEADERBOARD", "WEATHER", "COMMUNITY", "FIELDS"):
            return {"active": True, "status": "ACTIVE", "reason": None}

        cache_key = (self.booking_service_url, f"{entity_kind}:{entity_id.lower()}")
        now_mono = time.monotonic()
        if use_cache and self.cta_cache_ttl_seconds > 0:
            cached = self._cta_state_cache.get(cache_key)
            if cached and (now_mono - cached[0]) < self.cta_cache_ttl_seconds:
                return dict(cached[1])

        now_vn = _now_vn_naive()
        result: Optional[Dict[str, Any]] = None

        try:
            async with httpx.AsyncClient(timeout=ENTITY_CHECK_TIMEOUT) as client:
                if entity_kind == "TOURNAMENT":
                    tour_url = assert_internal_only_url(f"{self.booking_service_url}/api/tournaments/{quote(entity_id)}")
                    res = await client.get(tour_url)
                    if res.status_code == 404:
                        result = {
                            "active": False,
                            "status": "NOT_FOUND",
                            "reason": "Giải đấu không còn tồn tại hoặc đã khép lại.",
                        }
                    elif res.status_code == 200:
                        payload = res.json() if res.content else {}
                        tour = (
                            payload.get("tournament")
                            or payload.get("data")
                            or (payload if isinstance(payload, dict) else {})
                        )
                        if isinstance(tour, dict):
                            status = str(tour.get("status") or "").strip().upper()
                            remaining = tour.get("remaining_slots")
                            if remaining is None:
                                remaining = tour.get("remainingSlots")
                            remaining_int: Optional[int] = None
                            if remaining is not None and str(remaining).strip() != "":
                                try:
                                    remaining_int = int(remaining)
                                except (TypeError, ValueError):
                                    remaining_int = None

                            reg_deadline = _parse_vn_naive_datetime(
                                tour.get("registration_deadline")
                                or tour.get("registrationDeadline")
                            )
                            event_end = _parse_vn_naive_datetime(
                                tour.get("event_end_at")
                                or tour.get("eventEndAt")
                            )

                            if status in ("CANCELLED", "CANCELED"):
                                result = {
                                    "active": False,
                                    "status": "CANCELLED",
                                    "reason": "Giải đấu đã tạm hoãn hoặc hủy tổ chức.",
                                }
                            elif status == "COMPLETED":
                                result = {
                                    "active": False,
                                    "status": "COMPLETED",
                                    "reason": "Giải đấu đã kết thúc thành công.",
                                }
                            elif status == "FULL" or (remaining_int is not None and remaining_int <= 0):
                                result = {
                                    "active": False,
                                    "status": "FULL",
                                    "reason": "Giải đấu đã đủ số lượng đội đăng ký.",
                                }
                            elif reg_deadline is not None and reg_deadline < now_vn:
                                result = {
                                    "active": False,
                                    "status": "DEADLINE_PASSED",
                                    "reason": "Giải đấu đã hết hạn đăng ký.",
                                }
                            elif event_end is not None and event_end < now_vn:
                                result = {
                                    "active": False,
                                    "status": "COMPLETED",
                                    "reason": "Giải đấu đã kết thúc.",
                                }
                            else:
                                result = {
                                    "active": True,
                                    "status": status or "OPEN",
                                    "reason": None,
                                }

                elif entity_kind in ("PROMOTION", "CAMPAIGN"):
                    banners_url = assert_internal_only_url(f"{self.booking_service_url}/api/promotions/active-banners")
                    res = await client.get(banners_url)
                    if res.status_code == 200:
                        payload = res.json() if res.content else {}
                        banners = _extract_list_payload(payload, ("banners", "data"))
                        target_l = entity_id.lower()
                        matched_banner: Optional[Dict[str, Any]] = None
                        for b in banners:
                            v_code = str(b.get("voucher_code") or b.get("voucherCode") or b.get("code") or "").strip().lower()
                            c_code = str(b.get("campaign_code") or b.get("campaignCode") or "").strip().lower()
                            b_id = str(b.get("id") or "").strip().lower()
                            if target_l in (v_code, c_code, b_id):
                                matched_banner = b
                                break

                        if matched_banner is not None:
                            d_status = str(
                                matched_banner.get("display_status")
                                or matched_banner.get("displayStatus")
                                or "ACTIVE"
                            ).strip().upper()
                            end_dt = _parse_vn_naive_datetime(
                                matched_banner.get("end_at") or matched_banner.get("endAt")
                            )
                            if d_status in ("EXPIRED", "ENDED", "CANCELLED", "CANCELED", "INACTIVE"):
                                result = {
                                    "active": False,
                                    "status": d_status,
                                    "reason": "Chương trình ưu đãi đã kết thúc.",
                                }
                            elif end_dt is not None and end_dt < now_vn:
                                result = {
                                    "active": False,
                                    "status": "EXPIRED",
                                    "reason": "Chương trình ưu đãi đã hết thời hạn áp dụng.",
                                }
                            else:
                                result = {
                                    "active": True,
                                    "status": d_status or "ACTIVE",
                                    "reason": None,
                                }
                        else:
                            result = {
                                "active": False,
                                "status": "EXPIRED",
                                "reason": "Chương trình ưu đãi đã hết hiệu lực hoặc hết lượt áp dụng.",
                            }
        except ValueError as val_exc:
            if "EXTERNAL_INTERNET_FETCH_FORBIDDEN" in str(val_exc):
                raise
            logger.debug("[InternalEventHarvester] Bỏ qua kiểm tra entity %s: %s", raw_ref, val_exc)
        except Exception as exc:
            logger.debug("[InternalEventHarvester] Bỏ qua kiểm tra entity %s: %s", raw_ref, exc)

        if result is not None:
            if use_cache and self.cta_cache_ttl_seconds > 0:
                self._cta_state_cache[cache_key] = (time.monotonic(), dict(result))
                # Giới hạn kích thước cache nhẹ tránh phình bộ nhớ lâu dài
                if len(self._cta_state_cache) > 512:
                    cutoff = time.monotonic() - self.cta_cache_ttl_seconds
                    expired_keys = [k for k, (ts, _) in self._cta_state_cache.items() if ts < cutoff]
                    for k in expired_keys:
                        self._cta_state_cache.pop(k, None)
            return result

        # Fail-open an toàn nếu booking-service tạm thời ngoại tuyến (không cache lỗi tạm thời)
        return {"active": True, "status": "UNREACHABLE_FALLBACK", "reason": None}

    async def resolve_live_cta_state(
        self,
        *,
        linked_entity_ref: Optional[str],
        cta_label: Optional[str] = None,
        cta_url: Optional[str] = None,
        expires_at: Optional[Any] = None,
    ) -> Dict[str, Any]:
        """
        Giải quyết trạng thái CTA động theo thời gian thực cho trang chi tiết bài báo SPORTY:
        - Kiểm tra đồng thời `expires_at` của bài viết (so với giờ Việt Nam) VÀ trạng thái thật
          của thực thể `TOURNAMENT:{slug}` / `PROMOTION:{code}` / `CAMPAIGN:{code}` (cache TTL 30s,
          timeout nội bộ <= 1.5s, fail-open an toàn nếu microservice ngoại tuyến).
        - Khi sự kiện hết hạn/đủ suất/hủy/đóng sổ: trả về `is_entity_active=False` cùng nút dự phòng
          `Sự kiện đã khép lại — Xem lịch sân trống & giải đấu mới` trỏ về `/events` hoặc `/fields`.
        """
        raw_ref = str(linked_entity_ref or "").strip()
        raw_url = str(cta_url or "").strip()
        raw_label = str(cta_label or "").strip()

        is_tournament = (
            raw_ref.upper().startswith("TOURNAMENT:")
            or (not raw_ref and raw_url.startswith("/events"))
        )
        fallback_inactive_url = "/events" if is_tournament else "/fields"
        default_active_url = "/events" if is_tournament else "/fields"
        default_active_label = (
            "Xem chi tiết sự kiện SPORTY"
            if is_tournament
            else "Khám phá & đặt sân thể thao SPORTY"
        )
        effective_active_url = _safe_cta_url(raw_url, default_active_url)
        effective_active_label = raw_label or default_active_label

        # Bước 1: Kiểm tra hạn hiệu lực bài viết (expires_at < now_vn)
        exp_dt = _parse_vn_naive_datetime(expires_at)
        if exp_dt is not None and exp_dt < _now_vn_naive():
            return {
                "is_entity_active": False,
                "active": False,
                "effective_cta_label": CLOSED_EVENT_CTA_LABEL,
                "effective_cta_url": fallback_inactive_url,
                "status": "EXPIRED",
                "reason": "Sự kiện hoặc ưu đãi đã hết thời hạn áp dụng.",
            }

        # Bước 2: Kiểm tra thực thể liên kết thật tại 2-booking-service (cache TTL 30s)
        entity_state = await self.check_linked_entity_status(raw_ref, use_cache=True)
        if not entity_state.get("active", True):
            return {
                "is_entity_active": False,
                "active": False,
                "effective_cta_label": CLOSED_EVENT_CTA_LABEL,
                "effective_cta_url": fallback_inactive_url,
                "status": str(entity_state.get("status") or "CLOSED"),
                "reason": entity_state.get("reason"),
            }

        return {
            "is_entity_active": True,
            "active": True,
            "effective_cta_label": effective_active_label,
            "effective_cta_url": effective_active_url,
            "status": str(entity_state.get("status") or "ACTIVE"),
            "reason": None,
        }

    async def get_event_by_key(self, event_key: str) -> Optional[Dict[str, Any]]:
        """
        Tìm một sự kiện nội bộ cụ thể theo `event_key` (hỗ trợ cả `community_digest:*`).
        """
        target = str(event_key or "").strip()
        if not target:
            return None
        if target.lower().startswith("community_digest:"):
            return await self.harvest_weekly_community_digest()
        events = await self.harvest_events(include_weather=True)
        for ev in events:
            if str(ev.get("event_key") or "").strip() == target:
                return ev
        lowered = target.lower()
        for ev in events:
            if str(ev.get("event_key") or "").strip().lower() == lowered:
                return ev
            if str(ev.get("source_event_id") or "").strip().lower() == lowered:
                return ev
        return None

    async def harvest_today_internal_matchday_context(
        self,
        sport_type: Optional[str] = None,
        timeout_seconds: float = 1.4,
    ) -> Dict[str, Any]:
        """
        Thu thập ngữ cảnh thể thao HÔM NAY 100% NỘI BỘ (Air-Gapped Ready, timeout < 1.5s, 0% Internet):
        - Giải đấu SPORTY đang mở / khởi tranh cho bộ môn yêu cầu (`2-booking-service`)
        - Kèo giao lưu đang mở hôm nay trên sàn cáp kèo (`1-identity-catalog-service`)
        - Tình trạng sân trống khung giờ đẹp hôm nay (`2-booking-service /api/fields/availability?date=today`)
        - Ưu đãi / chiến dịch đang chạy (`2-booking-service` + `dbo.MarketingCampaigns`)
        Khi DB hôm nay trống hoặc microservice đang tắt -> trả về thông tin khung giờ hoạt động
        sân SPORTY nội bộ kết hợp gợi ý mùa vụ ngoại tuyến (0% bịa lịch / tỷ số quốc tế!).
        """
        now_vn = _now_vn()
        today_iso = now_vn.strftime("%Y-%m-%d")
        today_display = now_vn.strftime("%d/%m/%Y")
        target_sport = normalize_sport_type(sport_type) if sport_type else "Thể thao chung"
        req_timeout = min(1.45, max(0.3, float(timeout_seconds)))

        tournaments_url = assert_internal_only_url(f"{self.booking_service_url}/api/tournaments")
        banners_url = assert_internal_only_url(f"{self.booking_service_url}/api/promotions/active-banners")
        avail_url = assert_internal_only_url(f"{self.booking_service_url}/api/fields/availability?date={today_iso}")
        matchmaking_url = assert_internal_only_url(f"{self.identity_service_url}/api/matchmaking")
        branches_url = assert_internal_only_url(f"{self.identity_service_url}/api/branches")
        fields_url = assert_internal_only_url(f"{self.identity_service_url}/api/fields")

        async def _collect_fast() -> Dict[str, Any]:
            async with httpx.AsyncClient(timeout=req_timeout, trust_env=False) as client:
                res = await asyncio.gather(
                    self._fetch_json(client, tournaments_url),
                    self._fetch_json(client, banners_url),
                    self._fetch_json(client, avail_url),
                    self._fetch_json(client, matchmaking_url),
                    self._fetch_json(client, branches_url),
                    self._fetch_json(client, fields_url),
                    self._fetch_local_marketing_campaigns(),
                    return_exceptions=True,
                )
            return {
                "tournaments": res[0] if not isinstance(res[0], Exception) else None,
                "banners": res[1] if not isinstance(res[1], Exception) else None,
                "availability": res[2] if not isinstance(res[2], Exception) else None,
                "matchmaking": res[3] if not isinstance(res[3], Exception) else None,
                "branches": res[4] if not isinstance(res[4], Exception) else None,
                "fields": res[5] if not isinstance(res[5], Exception) else None,
                "local_campaigns": res[6] if isinstance(res[6], list) else [],
            }

        try:
            raw = await asyncio.wait_for(_collect_fast(), timeout=req_timeout)
        except Exception as exc:
            logger.debug("[InternalEventHarvester] Fast today snapshot fallback (%s): %s", target_sport, exc)
            raw = {
                "tournaments": None,
                "banners": None,
                "availability": None,
                "matchmaking": None,
                "branches": None,
                "fields": None,
                "local_campaigns": [],
            }

        seasonal = _compute_offline_seasonal_profile(now_vn)
        branches = _extract_list_payload(raw["branches"], ("data", "branches"))
        branch_names = [
            scrub_pii_text(str(b.get("name") or "").strip())
            for b in branches
            if isinstance(b, dict) and str(b.get("name") or "").strip()
        ] or list(_DEFAULT_INTERNAL_BRANCH_NAMES)

        # 1. Active tournaments matching sport (or all active tournaments)
        all_tournaments = self._build_tournament_events(raw["tournaments"])
        sport_tournaments = [
            t for t in all_tournaments
            if target_sport == "Thể thao chung" or t.get("sport_type") == target_sport
        ]

        # 2. Open matchmaking lobbies for sport
        mm_posts = _extract_list_payload(raw["matchmaking"], ("data", "posts", "matchmaking"))
        open_mm = [
            p for p in mm_posts
            if str(p.get("status") or "open").lower() == "open"
            and (
                target_sport == "Thể thao chung"
                or normalize_sport_type(p.get("sport_type") or p.get("sportType") or p.get("sport")) == target_sport
            )
        ]

        # 3. Active promos/campaigns matching sport
        all_campaigns = self._build_campaign_events(raw["banners"], raw["local_campaigns"])
        sport_promos = [
            c for c in all_campaigns
            if target_sport == "Thể thao chung"
            or c.get("sport_type") in (target_sport, "Thể thao chung")
        ]

        # 4. Available court slots today for sport
        avail_rows = _extract_list_payload(raw["availability"], ("data", "availability"))
        field_rows = _extract_list_payload(raw["fields"], ("data", "fields"))
        field_type_map: Dict[int, str] = {}
        for f_row in field_rows:
            fid = f_row.get("id")
            if fid is not None:
                try:
                    field_type_map[int(fid)] = normalize_sport_type(f_row.get("type") or f_row.get("sport_type") or f_row.get("name"))
                except Exception:
                    pass

        avail_fields_count = 0
        total_open_slots = 0
        for a_row in avail_rows:
            fid_raw = a_row.get("fieldId") or a_row.get("field_id")
            f_sport = None
            if fid_raw is not None:
                try:
                    f_sport = field_type_map.get(int(fid_raw))
                except Exception:
                    f_sport = None
            if target_sport != "Thể thao chung" and f_sport and f_sport != target_sport:
                continue
            avail_cnt = int(a_row.get("availableCount") or a_row.get("available_count") or 0)
            if avail_cnt > 0:
                avail_fields_count += 1
                total_open_slots += avail_cnt

        facts: List[str] = []
        has_db_events = bool(sport_tournaments or open_mm or sport_promos or avail_fields_count > 0)

        facts.append(
            f"Cập nhật nội bộ hệ thống SPORTY ngày {today_display} ({seasonal['season_label']} — {seasonal['cadence_label']})."
        )

        if sport_tournaments:
            top_t = sport_tournaments[0]
            t_meta = top_t.get("meta") or {}
            rem_s = t_meta.get("remaining_slots")
            rem_txt = f", còn {int(rem_s)} suất đăng ký" if rem_s is not None else ""
            facts.append(
                f"Giải đấu SPORTY môn {target_sport} đang hoạt động ({len(sport_tournaments)} giải): nổi bật là {top_t['title']} tại {t_meta.get('branch_name') or 'SPORTY'}{rem_txt}."
            )

        if open_mm:
            facts.append(
                f"Sàn cáp kèo SPORTY hôm nay có {len(open_mm)} kèo {target_sport} đang mở tuyển đồng đội/đối thủ cân trình độ ELO."
            )

        if avail_fields_count > 0:
            available_slots_summary = f"{avail_fields_count} sân {target_sport} còn tổng cộng {total_open_slots} khung giờ trống hôm nay ({today_display})"
            facts.append(
                f"Lịch sân trống hôm nay ({today_display}): hệ thống ghi nhận {available_slots_summary}."
            )
        else:
            available_slots_summary = (
                f"Khung giờ hoạt động SPORTY 06:00–22:00; khung ngoài trời đẹp {seasonal['outdoor_window']}, "
                f"khung trong nhà {seasonal['indoor_window']}"
            )
            facts.append(
                f"Lịch vận hành sân SPORTY ngày {today_display}: mở cửa 06:00–22:00 tại {', '.join(branch_names[:3])}; khung giờ thấp điểm dễ chọn sân là {seasonal['off_peak_window']}."
            )

        if sport_promos:
            top_p = sport_promos[0]
            p_meta = top_p.get("meta") or {}
            v_code = p_meta.get("voucher_code")
            disc = p_meta.get("discount_percent")
            if v_code and disc:
                facts.append(f"Ưu đãi đặt sân SPORTY đang áp dụng: mã {v_code} giảm {int(disc) if float(disc).is_integer() else disc}% ({top_p['title']}).")
            else:
                facts.append(f"Chương trình ưu đãi SPORTY đang mở: {top_p['title']}.")

        if not has_db_events:
            facts.append(
                f"Gợi ý ra sân {target_sport} hôm nay ({today_display}): {seasonal['guidance_summary']}."
            )

        clean_facts = [scrub_pii_text(f) for f in facts[:7] if scrub_pii_text(f)]
        return scrub_pii_payload({
            "date_vn": today_display,
            "date_iso": today_iso,
            "sport_type": target_sport,
            "tournaments_count": len(sport_tournaments),
            "open_matches_count": len(open_mm),
            "promos_count": len(sport_promos),
            "available_fields_count": avail_fields_count,
            "total_open_slots": total_open_slots,
            "available_slots_summary": available_slots_summary,
            "has_db_events": has_db_events,
            "facts": clean_facts,
            "source": "internal_sporty_offline_today",
        })


internal_event_harvester = InternalEventHarvester()


async def harvest_today_internal_matchday_context(
    sport_type: Optional[str] = None,
    timeout_seconds: float = 1.4,
) -> Dict[str, Any]:
    """Module-level wrapper cho `internal_event_harvester.harvest_today_internal_matchday_context()`."""
    return await internal_event_harvester.harvest_today_internal_matchday_context(
        sport_type=sport_type,
        timeout_seconds=timeout_seconds,
    )


async def harvest_weekly_community_digest(sport_type: Optional[str] = None) -> Dict[str, Any]:
    """Module-level wrapper cho `internal_event_harvester.harvest_weekly_community_digest()`."""
    return await internal_event_harvester.harvest_weekly_community_digest(sport_type=sport_type)


async def resolve_live_cta_state(
    *,
    linked_entity_ref: Optional[str] = None,
    cta_label: Optional[str] = None,
    cta_url: Optional[str] = None,
    expires_at: Optional[Any] = None,
) -> Dict[str, Any]:
    """Module-level wrapper cho `internal_event_harvester.resolve_live_cta_state()`."""
    return await internal_event_harvester.resolve_live_cta_state(
        linked_entity_ref=linked_entity_ref,
        cta_label=cta_label,
        cta_url=cta_url,
        expires_at=expires_at,
    )
