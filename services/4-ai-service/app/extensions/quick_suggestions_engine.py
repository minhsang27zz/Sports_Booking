"""
SPORTY ENTERPRISE AI - DATA-DRIVEN QUICK SUGGESTIONS ENGINE ("GỢI Ý NHANH")
File: services/4-ai-service/app/extensions/quick_suggestions_engine.py

Analyzes 8 real business signals from live microservices & MSSQL databases
(ZERO hallucination / ZERO hardcoded fake statistics) combined with the complete
23-template curated marketing library (filtered dynamically by supported_sports):

1. Supported Sports & Branches (Port 5001 /api/fields & /api/branches + sporty_identity_catalog_db)
2. Branch Occupancy & Low-Booking Time Windows (sporty_booking_db.dbo.bookings + Port 5002 + ML Predictor)
3. Daily, Weekly & Monthly Revenue (sporty_booking_db.dbo.bookings non-cancelled revenue)
4. Low-Demand Sports (real booking volume & occupancy per supported sport)
5. Customer Booking History: New, Returning, Group/Multi-hour & Dormant >= 14d Customers
6. Upcoming Vietnamese Holidays & Seasonal Events (within 45 days of datetime.date.today())
7. Past Campaign & Promotion Performance (sporty_ai_db.dbo.MarketingCampaigns & sporty_booking_db.dbo.promotions)
8. Live Facility Ratings & Branch Weather Context (sporty_identity_catalog_db.dbo.reviews + weather_service)
"""

import asyncio
import datetime
import hashlib
import logging
import os
import re
import unicodedata
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import httpx
import pymssql
from dotenv import load_dotenv

from app.booking_agent.guardrails import InputGuardrail
from app.display_dates import format_booking_date
from app.demand_forecasting.predictor import demand_predictor
from app.dynamic_pricing.weather_service import weather_service
from app.extensions.auto_marketing_llm import NON_SPORTS_HALLUCINATION_TERMS
from app.extensions.marketing_copilot_engine import EXTRA_INJECTION_PATTERNS
from app.extensions.poster_renderer import canonical_theme_underscore

logger = logging.getLogger("sporty_quick_suggestions")

_SERVICE_ENV = Path(__file__).resolve().parents[2] / ".env"
_ROOT_ENV = Path(__file__).resolve().parents[4] / ".env"
if _SERVICE_ENV.exists():
    load_dotenv(dotenv_path=_SERVICE_ENV, override=False)
if _ROOT_ENV.exists():
    load_dotenv(dotenv_path=_ROOT_ENV, override=False)
load_dotenv(override=False)

IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")

DB_SERVER = os.getenv("DB_SERVER", "LAPTOP-89PPR49Q").strip().split("\\")[0]
DB_PORT = int(os.getenv("DB_PORT", "1433"))
DB_USER = os.getenv("DB_USER", "sa").strip()
DB_PASSWORD = os.getenv("DB_PASSWORD", "123456")

IDENTITY_DB_NAME = os.getenv("IDENTITY_DB_NAME", "sporty_identity_catalog_db").strip()
BOOKING_DB_NAME = os.getenv("BOOKING_DB_NAME", "sporty_booking_db").strip()
AI_DB_NAME = os.getenv("AI_DB_NAME", "sporty_ai_db").strip()

# Configurable AI Tournament Recommender thresholds (env-overridable & function-overridable)
TOURNAMENT_RECOMMENDER_MIN_MATCHES = int(os.getenv("TOURNAMENT_RECOMMENDER_MIN_MATCHES", "15"))
TOURNAMENT_RECOMMENDER_MIN_WEEKEND_VACANCY = float(os.getenv("TOURNAMENT_RECOMMENDER_MIN_WEEKEND_VACANCY", "40.0"))
TOURNAMENT_RECOMMENDER_MIN_REPEAT_PLAYERS = int(os.getenv("TOURNAMENT_RECOMMENDER_MIN_REPEAT_PLAYERS", "2"))

ACTIVE_TOURNAMENT_STATUSES: Set[str] = {
    "UPCOMING",
    "REGISTRATION_OPEN",
    "FULL",
    "ONGOING",
}

SPORT_TOURNAMENT_PRESETS: Dict[str, Dict[str, Any]] = {
    "Bóng đá": {
        "cup_prefix": "Cúp Bóng Đá Phong Trào",
        "team_size": 5,
        "entry_fee": 500_000,
        "early_bird_fee": 400_000,
        "default_format_small": "KNOCKOUT",
        "poster_theme": "emerald_stadium",
    },
    "Cầu lông": {
        "cup_prefix": "Giải Cầu Lông Mở Rộng",
        "team_size": 2,
        "entry_fee": 200_000,
        "early_bird_fee": 160_000,
        "default_format_small": "ROUND_ROBIN",
        "poster_theme": "cyan_neon",
    },
    "Tennis": {
        "cup_prefix": "Giải Tennis Giao Lưu",
        "team_size": 2,
        "entry_fee": 350_000,
        "early_bird_fee": 280_000,
        "default_format_small": "KNOCKOUT",
        "poster_theme": "midnight_glass",
    },
    "Bóng rổ": {
        "cup_prefix": "Giải Bóng Rổ 3x3",
        "team_size": 3,
        "entry_fee": 300_000,
        "early_bird_fee": 250_000,
        "default_format_small": "ROUND_ROBIN",
        "poster_theme": "amber_night",
    },
    "Pickleball": {
        "cup_prefix": "Giải Pickleball Cộng Đồng",
        "team_size": 2,
        "entry_fee": 220_000,
        "early_bird_fee": 180_000,
        "default_format_small": "ROUND_ROBIN",
        "poster_theme": "cyan_neon",
    },
    "Bóng chuyền": {
        "cup_prefix": "Giải Bóng Chuyền Phong Trào",
        "team_size": 6,
        "entry_fee": 400_000,
        "early_bird_fee": 320_000,
        "default_format_small": "KNOCKOUT",
        "poster_theme": "amber_night",
    },
}

VALID_FILTER_TAGS: Set[str] = {
    "AI_SUGGESTED",
    "DEMAND_BOOST",
    "CUSTOMER",
    "EVENT",
    "TOURNAMENT",
}

CANONICAL_SPORT_ORDER: List[str] = [
    "Bóng đá",
    "Cầu lông",
    "Tennis",
    "Bóng rổ",
    "Pickleball",
    "Bóng chuyền",
]

SPORT_ICON_MAP: Dict[str, str] = {
    "Bóng đá": "⚽",
    "Cầu lông": "🏸",
    "Tennis": "🎾",
    "Bóng rổ": "🏀",
    "Pickleball": "🏓",
    "Bóng chuyền": "🏐",
}

SPORT_RF_FIELD_ID_MAP: Dict[str, int] = {
    "Bóng đá": 1,
    "Cầu lông": 3,
    "Tennis": 5,
    "Bóng rổ": 6,
    "Pickleball": 3,
}

TIME_WINDOWS_SPEC: List[Tuple[str, int, int, str]] = [
    ("08:00-11:00", 8, 11, "ca sáng"),
    ("11:00-14:00", 11, 14, "ca trưa"),
    ("14:00-17:00", 14, 17, "ca chiều sớm"),
    ("18:00-22:00", 18, 22, "ca tối"),
]

# Lunar New Year (Tết Nguyên Đán - Mùng 1 Tết) calendar 2025..2032
TET_NGUYEN_DAN_DATES: Dict[int, datetime.date] = {
    2025: datetime.date(2025, 1, 29),
    2026: datetime.date(2026, 2, 17),
    2027: datetime.date(2027, 2, 6),
    2028: datetime.date(2028, 1, 26),
    2029: datetime.date(2029, 2, 13),
    2030: datetime.date(2030, 2, 3),
    2031: datetime.date(2031, 1, 23),
    2032: datetime.date(2032, 2, 11),
}


# =============================================================================
# PURE NORMALIZATION & TEMPLATE HELPERS
# =============================================================================


def _strip_accents_lower(text: str) -> str:
    nfkd = unicodedata.normalize("NFD", str(text or ""))
    no_marks = "".join(ch for ch in nfkd if unicodedata.category(ch) != "Mn")
    return no_marks.replace("đ", "d").replace("Đ", "D").lower().strip()


def normalize_sport_name(raw_sport: Optional[str]) -> Optional[str]:
    """Normalizes Catalog sport names (Vietnamese/English) to canonical Vietnamese labels."""
    if not raw_sport:
        return None
    raw = str(raw_sport).strip()
    if not raw:
        return None
    low = raw.lower()
    ascii_low = _strip_accents_lower(raw)

    if any(k in low or k in ascii_low for k in ("bóng đá", "bong da", "football", "soccer", "futsal", "da banh")):
        return "Bóng đá"
    if any(k in low or k in ascii_low for k in ("cầu lông", "cau long", "badminton")):
        return "Cầu lông"
    if any(k in low or k in ascii_low for k in ("tennis", "quần vợt", "quan vot")):
        return "Tennis"
    if any(k in low or k in ascii_low for k in ("bóng rổ", "bong ro", "basketball")):
        return "Bóng rổ"
    if "pickleball" in ascii_low or "pickle" in ascii_low:
        return "Pickleball"
    if any(k in low or k in ascii_low for k in ("bóng chuyền", "bong chuyen", "volleyball")):
        return "Bóng chuyền"
    return raw[:1].upper() + raw[1:]


def _short_branch_tag(branch_name: str) -> str:
    low = _strip_accents_lower(branch_name)
    if "quan 1" in low or "q1" in low:
        return "Q1"
    if "quan 7" in low or "q7" in low:
        return "Q7"
    if "thu duc" in low:
        return "Thủ Đức"
    cleaned = re.sub(r"(?i)^sporty\s+", "", str(branch_name or "").strip())
    return cleaned or "SPORTY"


def _format_vnd_safe(amount: float) -> str:
    """Formats VND amount cleanly without ever producing '0đ' (avoids price-manipulation regex false positives)."""
    val = int(round(float(amount or 0)))
    if val <= 0:
        return "chưa phát sinh doanh thu"
    return f"{val:,}".replace(",", ".") + " VNĐ"


def _clamp_safe_discount(discount: Any) -> int:
    """Clamps discount strictly to [10, 40] respecting the 60% price floor guardrail."""
    try:
        val = int(round(float(discount)))
    except Exception:
        val = 20
    return max(10, min(40, val))


def _normalize_time_window(window: Optional[str]) -> str:
    s = re.sub(r"\s+", "", str(window or "08:00-11:00"))
    m = re.match(r"^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$", s)
    if m:
        sh = max(6, min(22, int(m.group(1))))
        eh = max(sh + 1, min(23, int(m.group(3))))
        return f"{sh:02d}:00-{eh:02d}:00"
    return "08:00-11:00"


def format_structured_campaign_prompt(
    objective: str,
    audience: str,
    sport_types: List[str],
    branch_name: str,
    applicable_time_window: str,
    discount_percent: int,
    bonus_perks: Optional[List[str]] = None,
    duration_days: int = 3,
    extra_context: Optional[str] = None,
) -> str:
    """
    Builds a clean, editable Vietnamese campaign context (< 680 chars) covering:
    Mục tiêu, Đối tượng khách hàng, Môn thể thao, Chi nhánh áp dụng, Thời gian áp dụng, Hình thức ưu đãi.
    Guaranteed free of InputGuardrail / EXTRA_INJECTION_PATTERNS / NON_SPORTS_HALLUCINATION_TERMS triggers.
    """
    sports_str = ", ".join(sport_types) if sport_types else "Bóng đá"
    disc = _clamp_safe_discount(discount_percent)
    win = _normalize_time_window(applicable_time_window)
    perks = [p.strip() for p in (bonus_perks or []) if p and p.strip()]
    perks_txt = f", tặng kèm {', '.join(perks)}" if perks else ""
    days = max(1, min(30, int(duration_days or 3)))

    lines = [
        f"Mục tiêu: {objective.strip().rstrip('.')}.",
        f"Đối tượng khách hàng: {audience.strip().rstrip('.')}.",
        f"Môn thể thao: {sports_str}.",
        f"Chi nhánh áp dụng: {branch_name.strip()}.",
        f"Thời gian áp dụng: Khung giờ {win} trong {days} ngày tới.",
        f"Hình thức ưu đãi: Giảm {disc}% giá thuê sân niêm yết{perks_txt}.",
    ]
    if extra_context and extra_context.strip():
        lines.append(f"Ghi chú vận hành: {extra_context.strip().rstrip('.')}.")

    prompt = "\n".join(lines)
    return _sanitize_prompt_for_guardrails(prompt)


def _sanitize_prompt_for_guardrails(prompt: str) -> str:
    """Verifies and sanitizes prompt against Tier-1 InputGuardrail and anti-hallucination wordlists."""
    cleaned = str(prompt or "").strip()
    # Remove any accidental SQL trailing comment marker
    cleaned = re.sub(r"--+\s*$", "", cleaned)
    # Strip any non-sports hallucination terms if ever present
    for bad_term in NON_SPORTS_HALLUCINATION_TERMS:
        if bad_term in cleaned.lower():
            cleaned = re.sub(re.escape(bad_term), "hoạt động thể thao", cleaned, flags=re.IGNORECASE)

    # Keep well under InputGuardrail.MAX_INPUT_LENGTH (1000) so Admin has plenty of room to edit
    if len(cleaned) > 680:
        cleaned = cleaned[:677].rstrip() + "..."

    is_safe, _, _ = InputGuardrail.inspect(cleaned)
    low = cleaned.lower()
    extra_blocked = any(re.search(pat, low, re.IGNORECASE) for pat in EXTRA_INJECTION_PATTERNS)
    if not is_safe or extra_blocked:
        # Ultra-safe deterministic fallback
        return (
            "Mục tiêu: Triển khai chương trình ưu đãi đặt sân thể thao thu hút người chơi.\n"
            "Đối tượng khách hàng: Cộng đồng người yêu thể thao đặt sân trực tuyến trên SPORTY.\n"
            "Môn thể thao: Bóng đá.\n"
            "Chi nhánh áp dụng: SPORTY Quận 1.\n"
            "Thời gian áp dụng: Khung giờ 08:00-11:00 trong 3 ngày tới.\n"
            "Hình thức ưu đãi: Giảm 20% giá thuê sân niêm yết, tặng kèm nước uống."
        )
    return cleaned


def _finalize_suggestion_item(raw_item: Dict[str, Any]) -> Dict[str, Any]:
    """Normalizes and validates every field of a suggestion item against the API contract."""
    icon = str(raw_item.get("icon") or "✨").strip()
    label = str(raw_item.get("label") or "Chiến dịch ưu đãi thể thao").strip()
    full_label = str(raw_item.get("full_label") or f"{icon} {label}").strip()
    is_ai = bool(raw_item.get("is_ai_suggested", False))
    category = str(raw_item.get("category") or "DEMAND_BOOST").strip().upper()
    if category not in {"DEMAND_BOOST", "CUSTOMER", "EVENT", "TOURNAMENT"}:
        category = "DEMAND_BOOST"

    raw_tags = list(raw_item.get("filter_tags") or [category])
    if is_ai and "AI_SUGGESTED" not in raw_tags:
        raw_tags.insert(0, "AI_SUGGESTED")
    if not is_ai:
        raw_tags = [t for t in raw_tags if t != "AI_SUGGESTED"]
    clean_tags: List[str] = []
    for t in raw_tags:
        tu = str(t).strip().upper()
        if tu in VALID_FILTER_TAGS and tu not in clean_tags:
            clean_tags.append(tu)
    if not clean_tags:
        clean_tags = ["AI_SUGGESTED", category] if is_ai else [category]

    disc = _clamp_safe_discount(raw_item.get("discount_percent", 20))
    win = _normalize_time_window(raw_item.get("applicable_time_window"))
    sports = [s for s in (raw_item.get("sport_types") or []) if s]
    if not sports:
        sports = ["Bóng đá"]
    perks = [str(p).strip() for p in (raw_item.get("bonus_perks") or []) if str(p).strip()]
    theme = canonical_theme_underscore(raw_item.get("poster_theme") or "emerald_stadium")
    duration_days = max(1, min(30, int(raw_item.get("duration_days") or 3)))

    prompt = _sanitize_prompt_for_guardrails(str(raw_item.get("prompt") or ""))

    item: Dict[str, Any] = {
        "id": str(raw_item.get("id") or "sugg_default"),
        "icon": icon,
        "label": label,
        "full_label": full_label,
        "category": category,
        "filter_tags": clean_tags,
        "is_ai_suggested": is_ai,
        "source": "DATA_DRIVEN" if is_ai else "STATIC_TEMPLATE",
        "badge_text": "AI đề xuất" if is_ai else None,
        "metric_pill": str(raw_item["metric_pill"]) if (is_ai and raw_item.get("metric_pill")) else None,
        "data_evidence": str(raw_item["data_evidence"]) if (is_ai and raw_item.get("data_evidence")) else None,
        "priority_score": int(raw_item.get("priority_score") or (90 if is_ai else 75)),
        "prompt": prompt,
        "branch_id": int(raw_item["branch_id"]) if raw_item.get("branch_id") is not None else 1,
        "branch_name": str(raw_item.get("branch_name") or "SPORTY Quận 1"),
        "sport_types": sports,
        "applicable_time_window": win,
        "discount_percent": disc,
        "bonus_perks": perks,
        "poster_theme": theme,
        "duration_days": duration_days,
    }
    if raw_item.get("is_tournament_recommendation") or isinstance(raw_item.get("recommended_tournament"), dict):
        item["is_tournament_recommendation"] = bool(raw_item.get("is_tournament_recommendation", True))
        if isinstance(raw_item.get("recommended_tournament"), dict):
            item["recommended_tournament"] = dict(raw_item["recommended_tournament"])
    return item


def get_black_friday_date(year: int) -> datetime.date:
    """Computes exact Black Friday date (Friday after the 4th Thursday of November)."""
    nov1 = datetime.date(year, 11, 1)
    # weekday(): Monday=0 ... Thursday=3
    offset_to_first_thu = (3 - nov1.weekday()) % 7
    fourth_thu = nov1 + datetime.timedelta(days=offset_to_first_thu + 21)
    return fourth_thu + datetime.timedelta(days=1)


def get_upcoming_vietnamese_events(
    today: Optional[datetime.date] = None,
    horizon_days: int = 45,
) -> List[Dict[str, Any]]:
    """
    Returns real upcoming Vietnamese holidays, seasonal sport milestones, and nearest weekend
    within `horizon_days` of `today` with exact `days_until` countdowns.
    """
    ref_date = today or datetime.date.today()
    events: List[Dict[str, Any]] = []

    annual_defs = [
        (1, 1, "new_year", "🎆", "Đón Tết Dương lịch 01/01", "EVENT", ["EVENT"], "festival_gold", 25, 4),
        (3, 8, "womens_day_38", "🎉", "Chào mừng Quốc tế Phụ nữ 08/03", "EVENT", ["EVENT", "CUSTOMER"], "festival_gold", 20, 3),
        (3, 26, "youth_sport_326", "🏆", "Ngày hội Thể thao Thanh niên 26/03", "TOURNAMENT", ["EVENT", "TOURNAMENT"], "emerald_stadium", 20, 4),
        (4, 30, "reunification_304", "🇻🇳", "Đại lễ Thể thao 30/04 - 01/05", "EVENT", ["EVENT"], "festival_gold", 25, 5),
        (9, 2, "national_day_29", "🇻🇳", "Mừng Quốc khánh 02/09", "EVENT", ["EVENT"], "festival_gold", 25, 4),
        (10, 20, "vn_womens_2010", "🎉", "Sự kiện Thể thao Phái đẹp 20/10", "EVENT", ["EVENT", "CUSTOMER"], "festival_gold", 20, 3),
        (11, 20, "teachers_day_2011", "🎓", "Tri ân Ngày Nhà giáo 20/11", "EVENT", ["EVENT", "CUSTOMER"], "festival_gold", 20, 3),
        (12, 24, "christmas_noel", "🎄", "Giáng sinh năng động 24-25/12", "EVENT", ["EVENT"], "festival_gold", 25, 5),
    ]

    for yr in (ref_date.year, ref_date.year + 1):
        for month, day, slug, icon, title, cat, tags, theme, disc, dur in annual_defs:
            ev_date = datetime.date(yr, month, day)
            diff = (ev_date - ref_date).days
            if 0 <= diff <= horizon_days:
                events.append(
                    {
                        "slug": slug,
                        "icon": icon,
                        "title": title,
                        "event_date": ev_date.isoformat(),
                        "date_ddmm": ev_date.strftime("%d/%m"),
                        "days_until": diff,
                        "category": cat,
                        "filter_tags": tags,
                        "poster_theme": theme,
                        "discount_percent": disc,
                        "duration_days": dur,
                    }
                )

        bf_date = get_black_friday_date(yr)
        bf_diff = (bf_date - ref_date).days
        if 0 <= bf_diff <= min(14, horizon_days):
            events.append(
                {
                    "slug": "black_friday_sport",
                    "icon": "🔥",
                    "title": f"Siêu hội Black Friday Thể thao ({format_booking_date(bf_date)})",
                    "event_date": bf_date.isoformat(),
                    "date_ddmm": bf_date.strftime("%d/%m"),
                    "days_until": bf_diff,
                    "category": "EVENT",
                    "filter_tags": ["EVENT", "DEMAND_BOOST"],
                    "poster_theme": "amber_night",
                    "discount_percent": 30,
                    "duration_days": 3,
                }
            )

        tet_date = TET_NGUYEN_DAN_DATES.get(yr)
        if tet_date:
            tet_diff = (tet_date - ref_date).days
            if 0 <= tet_diff <= horizon_days:
                events.append(
                    {
                        "slug": "tet_nguyen_dan",
                        "icon": "🧧",
                        "title": f"Tết Thể thao Khai xuân ({format_booking_date(tet_date)})",
                        "event_date": tet_date.isoformat(),
                        "date_ddmm": tet_date.strftime("%d/%m"),
                        "days_until": tet_diff,
                        "category": "EVENT",
                        "filter_tags": ["EVENT"],
                        "poster_theme": "festival_gold",
                        "discount_percent": 25,
                        "duration_days": 7,
                    }
                )

    # Nearest Saturday weekend check (0..5 days away)
    days_to_sat = (5 - ref_date.weekday()) % 7
    sat_date = ref_date + datetime.timedelta(days=days_to_sat)
    if 0 <= days_to_sat <= 5:
        events.append(
            {
                "slug": "upcoming_weekend",
                "icon": "🎉",
                "title": f"Kèo thể thao cuối tuần ({format_booking_date(sat_date)})",
                "event_date": sat_date.isoformat(),
                "date_ddmm": sat_date.strftime("%d/%m"),
                "days_until": days_to_sat,
                "category": "EVENT",
                "filter_tags": ["EVENT", "DEMAND_BOOST"],
                "poster_theme": "emerald_stadium",
                "discount_percent": 20,
                "duration_days": 2,
            }
        )

    events.sort(key=lambda e: (e["days_until"], -e["discount_percent"]))
    return events


def build_static_templates(
    supported_sports: List[str],
    branch_id: Optional[int] = None,
    branch_name: Optional[str] = None,
    supported_branches: Optional[List[Dict[str, Any]]] = None,
    sport_to_branch_map: Optional[Dict[str, Tuple[int, str]]] = None,
) -> List[Dict[str, Any]]:
    """
    Builds the complete curated 23-template catalog across 4 groups:
    1. Kích cầu (5 templates)
    2. Khách hàng (6 templates)
    3. Sự kiện & Giải đấu (7 templates)
    4. Môn thể thao (5 templates — strictly filtered by `supported_sports`!)
    """
    clean_sports: List[str] = []
    for sp in supported_sports or []:
        norm = normalize_sport_name(sp)
        if norm and norm not in clean_sports:
            clean_sports.append(norm)
    if not clean_sports:
        clean_sports = ["Bóng đá", "Cầu lông", "Tennis", "Bóng rổ"]

    branches = supported_branches or [
        {"id": 1, "name": "SPORTY Quận 1"},
        {"id": 2, "name": "SPORTY Quận 7"},
        {"id": 3, "name": "SPORTY Thủ Đức"},
    ]
    branch_lookup = {int(b["id"]): str(b["name"]) for b in branches if b.get("id") is not None}
    default_bid = int(branch_id) if (branch_id is not None and int(branch_id) in branch_lookup) else int(branches[0]["id"])
    default_bname = branch_name or branch_lookup.get(default_bid, "SPORTY Quận 1")

    default_sports_pair = clean_sports[:2] if len(clean_sports) >= 2 else clean_sports[:1]
    primary_sport = clean_sports[0]

    def _resolve_sport_branch(req_sport: str) -> Tuple[int, str]:
        if branch_id is not None and int(branch_id) in branch_lookup:
            return int(branch_id), branch_lookup[int(branch_id)]
        if sport_to_branch_map and req_sport in sport_to_branch_map:
            return sport_to_branch_map[req_sport]
        return default_bid, default_bname

    raw_defs: List[Dict[str, Any]] = [
        # ---------------- GROUP 1: KÍCH CẦU (DEMAND_BOOST) [5] ----------------
        {
            "id": "tpl_demand_golden_30",
            "icon": "⚡",
            "label": "Giờ vàng giảm 30%",
            "category": "DEMAND_BOOST",
            "filter_tags": ["DEMAND_BOOST"],
            "applicable_time_window": "08:00-11:00",
            "discount_percent": 30,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "emerald_stadium",
            "duration_days": 3,
            "priority_score": 85,
            "sport_types": default_sports_pair,
            "objective": "Kích cầu đặt sân khung giờ ưu đãi buổi sáng, tối ưu công suất mặt sân trống",
            "audience": "Các đội thể thao tự do, sinh viên và nhóm khách có lịch tập linh hoạt buổi sáng",
        },
        {
            "id": "tpl_demand_low_occupancy",
            "icon": "📉",
            "label": "Kích cầu sân ít người đặt",
            "category": "DEMAND_BOOST",
            "filter_tags": ["DEMAND_BOOST"],
            "applicable_time_window": "11:00-14:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "cyan_neon",
            "duration_days": 5,
            "priority_score": 83,
            "sport_types": default_sports_pair,
            "objective": "Tăng tỷ lệ lấp đầy cho các khung giờ trưa vắng khách trong tuần",
            "audience": "Nhân viên văn phòng rèn luyện giờ nghỉ trưa và câu lạc bộ học sinh, sinh viên",
        },
        {
            "id": "tpl_demand_evening_offer",
            "icon": "🌙",
            "label": "Ưu đãi sân buổi tối",
            "category": "DEMAND_BOOST",
            "filter_tags": ["DEMAND_BOOST"],
            "applicable_time_window": "18:00-22:00",
            "discount_percent": 15,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "amber_night",
            "duration_days": 4,
            "priority_score": 80,
            "sport_types": [primary_sport],
            "objective": "Thu hút các đội đặt kín những ca sân buổi tối muộn còn trống lịch",
            "audience": "Người đi làm, đội bóng phong trào và nhóm bạn giao lưu sau giờ tan ca",
        },
        {
            "id": "tpl_demand_early_morning",
            "icon": "🌅",
            "label": "Thể thao sáng sớm",
            "category": "DEMAND_BOOST",
            "filter_tags": ["DEMAND_BOOST"],
            "applicable_time_window": "06:00-08:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "emerald_stadium",
            "duration_days": 7,
            "priority_score": 79,
            "sport_types": default_sports_pair,
            "objective": "Khuyến khích thói quen rèn luyện thể lực buổi sáng sớm trước giờ làm việc",
            "audience": "Cư dân quanh khu vực sân, người chạy bộ và hội thể thao buổi sáng",
        },
        {
            "id": "tpl_demand_flash_sale",
            "icon": "🔥",
            "label": "Flash Sale khung giờ trống",
            "category": "DEMAND_BOOST",
            "filter_tags": ["DEMAND_BOOST"],
            "applicable_time_window": "14:00-17:00",
            "discount_percent": 30,
            "bonus_perks": ["Miễn phí thuê bóng/cầu"],
            "poster_theme": "amber_night",
            "duration_days": 2,
            "priority_score": 84,
            "sport_types": default_sports_pair,
            "objective": "Mở đợt Flash Sale ngắn hạn chốt nhanh các slot trống buổi chiều sớm",
            "audience": "Khách hàng săn mã giảm sâu đặt sân trực tuyến trong ngày trên SPORTY",
        },
        # ---------------- GROUP 2: KHÁCH HÀNG (CUSTOMER) [6] ----------------
        {
            "id": "tpl_cust_student",
            "icon": "🎓",
            "label": "Ưu đãi học sinh, sinh viên",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER", "DEMAND_BOOST"],
            "applicable_time_window": "14:00-17:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí thuê bóng/cầu"],
            "poster_theme": "cyan_neon",
            "duration_days": 7,
            "priority_score": 82,
            "sport_types": default_sports_pair,
            "objective": "Hỗ trợ chi phí tập luyện thể thao định kỳ cho học sinh, sinh viên",
            "audience": "Học sinh, sinh viên các trường đại học, cao đẳng và câu lạc bộ thể thao trường học",
        },
        {
            "id": "tpl_cust_group_booking",
            "icon": "👥",
            "label": "Đặt sân theo nhóm",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER"],
            "applicable_time_window": "18:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
            "poster_theme": "emerald_stadium",
            "duration_days": 5,
            "priority_score": 81,
            "sport_types": default_sports_pair,
            "objective": "Gia tăng giá trị đơn hàng qua combo đặt nhiều giờ hoặc đặt từ 2 đội giao hữu",
            "audience": "Đội trưởng các câu lạc bộ phong trào, nhóm bạn từ 6-14 người đặt sân theo nhóm",
        },
        {
            "id": "tpl_cust_welcome_new",
            "icon": "🆕",
            "label": "Chào mừng khách hàng mới",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "emerald_stadium",
            "duration_days": 7,
            "priority_score": 83,
            "sport_types": clean_sports[:3],
            "objective": "Chuyển đổi thành viên mới đăng ký tài khoản sang đơn đặt sân đầu tiên",
            "audience": "Khách hàng lần đầu tạo tài khoản và đặt sân trực tuyến trên hệ thống SPORTY",
        },
        {
            "id": "tpl_cust_vip_loyalty",
            "icon": "💎",
            "label": "Tri ân khách hàng thân thiết",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống", "Miễn phí thuê bóng/cầu"],
            "poster_theme": "midnight_glass",
            "duration_days": 7,
            "priority_score": 80,
            "sport_types": clean_sports[:3],
            "objective": "Giữ chân và tri ân các đội khách quen đặt sân định kỳ hàng tuần",
            "audience": "Khách hàng thân thiết có lịch sử đặt sân từ 2 lần trở lên tại hệ thống SPORTY",
        },
        {
            "id": "tpl_cust_winback_dormant",
            "icon": "🔄",
            "label": "Thu hút khách hàng lâu ngày chưa quay lại",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER", "DEMAND_BOOST"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "cyan_neon",
            "duration_days": 5,
            "priority_score": 82,
            "sport_types": default_sports_pair,
            "objective": "Kích hoạt lại nhóm khách hàng cũ đã tạm ngưng đặt sân từ 2 tuần trở lên",
            "audience": "Khách hàng từng đặt sân tại SPORTY nhưng chưa phát sinh lịch đặt mới gần đây",
        },
        {
            "id": "tpl_cust_corporate_cup",
            "icon": "🏢",
            "label": "Giải thể thao doanh nghiệp",
            "category": "CUSTOMER",
            "filter_tags": ["CUSTOMER", "TOURNAMENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
            "poster_theme": "midnight_glass",
            "duration_days": 7,
            "priority_score": 78,
            "sport_types": default_sports_pair,
            "objective": "Thu hút các công ty thuê cụm sân tổ chức giải giao hữu nội bộ và team building thể thao",
            "audience": "Công đoàn doanh nghiệp, phòng nhân sự và câu lạc bộ thể thao văn phòng",
        },
        # ---------------- GROUP 3: SỰ KIỆN & GIẢI ĐẤU (EVENT / TOURNAMENT) [7] ----------------
        {
            "id": "tpl_event_christmas",
            "icon": "🎄",
            "label": "Giáng sinh năng động",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "festival_gold",
            "duration_days": 5,
            "priority_score": 84,
            "sport_types": clean_sports[:3],
            "objective": "Khuấy động không khí Giáng sinh bằng tuần lễ ưu đãi thể thao sôi động cuối tháng 12",
            "audience": "Các đội thể thao phong trào, nhóm bạn trẻ và gia đình rèn luyện dịp Noel",
        },
        {
            "id": "tpl_event_new_year",
            "icon": "🎆",
            "label": "Chào năm mới",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "festival_gold",
            "duration_days": 5,
            "priority_score": 82,
            "sport_types": clean_sports[:3],
            "objective": "Khởi động mục tiêu sức khỏe đầu năm mới với ưu đãi đặt sân toàn khung giờ",
            "audience": "Toàn bộ người chơi đặt lịch khai sân dịp Tết Dương lịch và tuần đầu năm mới",
        },
        {
            "id": "tpl_event_tet_sport",
            "icon": "🧧",
            "label": "Tết thể thao",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 25,
            "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
            "poster_theme": "festival_gold",
            "duration_days": 7,
            "priority_score": 77,
            "sport_types": clean_sports[:3],
            "objective": "Mừng xuân rộn ràng, lì xì ưu đãi khai xuân đầu năm cho các đội ra sân mở hàng",
            "audience": "Các câu lạc bộ thể thao họp mặt giao hữu tân niên đầu xuân",
        },
        {
            "id": "tpl_event_national_holiday",
            "icon": "🇻🇳",
            "label": "Chào mừng ngày lễ",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "festival_gold",
            "duration_days": 4,
            "priority_score": 78,
            "sport_types": clean_sports[:3],
            "objective": "Triển khai gói ưu đãi kỳ nghỉ lễ giúp người chơi duy trì vận động lành mạnh",
            "audience": "Cộng đồng người chơi thể thao nghỉ lễ tại thành phố đặt sân giao lưu",
        },
        {
            "id": "tpl_event_sporty_birthday",
            "icon": "🎂",
            "label": "Sinh nhật SPORTY",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 30,
            "bonus_perks": ["Miễn phí nước uống", "Miễn phí thuê bóng/cầu"],
            "poster_theme": "festival_gold",
            "duration_days": 5,
            "priority_score": 79,
            "sport_types": clean_sports[:3],
            "objective": "Kỷ niệm tuần lễ sinh nhật hệ thống SPORTY với đại tiệc voucher tri ân toàn diện",
            "audience": "Tất cả hội viên mới và khách hàng thân thiết trên toàn hệ thống SPORTY",
        },
        {
            "id": "tpl_event_amateur_tournament",
            "icon": "🏆",
            "label": "Giải đấu thể thao phong trào",
            "category": "TOURNAMENT",
            "filter_tags": ["EVENT", "TOURNAMENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
            "poster_theme": "amber_night",
            "duration_days": 7,
            "priority_score": 81,
            "sport_types": default_sports_pair,
            "objective": "Tổ chức ngày hội tranh cúp phong trào cuối tuần nhằm kết nối cộng đồng thể thao khu vực",
            "audience": "Các đội thể thao bán chuyên, câu lạc bộ sinh viên và cộng đồng ghép kèo trên SPORTY",
        },
        {
            "id": "tpl_event_weekend_combo",
            "icon": "🎉",
            "label": "Combo cuối tuần",
            "category": "EVENT",
            "filter_tags": ["EVENT", "DEMAND_BOOST"],
            "applicable_time_window": "08:00-11:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "emerald_stadium",
            "duration_days": 2,
            "priority_score": 82,
            "sport_types": default_sports_pair,
            "objective": "Tối ưu công suất đặt sân hai ngày Thứ Bảy và Chủ Nhật với gói combo ưu đãi",
            "audience": "Nhóm bạn bè, gia đình và đội thể thao sinh hoạt cuối tuần",
        },
        # ---------------- GROUP 4: MÔN THỂ THAO (FILTERED BY supported_sports) [5] ----------------
        {
            "id": "tpl_sport_football_fest",
            "icon": "⚽",
            "label": "Ngày hội bóng đá",
            "required_sport": "Bóng đá",
            "category": "EVENT",
            "filter_tags": ["EVENT", "TOURNAMENT"],
            "applicable_time_window": "06:00-22:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
            "poster_theme": "emerald_stadium",
            "duration_days": 4,
            "priority_score": 81,
            "sport_types": ["Bóng đá"],
            "objective": "Khuấy động phong trào bóng đá sân cỏ nhân tạo, tăng lượt cáp kèo giao hữu sân 5 và sân 7",
            "audience": "Các đội bóng phủi, câu lạc bộ bóng đá sinh viên và văn phòng",
        },
        {
            "id": "tpl_sport_badminton_challenge",
            "icon": "🏸",
            "label": "Thử thách cầu lông",
            "required_sport": "Cầu lông",
            "category": "TOURNAMENT",
            "filter_tags": ["EVENT", "TOURNAMENT"],
            "applicable_time_window": "14:00-17:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "cyan_neon",
            "duration_days": 4,
            "priority_score": 80,
            "sport_types": ["Cầu lông"],
            "objective": "Tăng tỷ lệ đặt sân thảm cầu lông trong nhà qua chuỗi kèo giao lưu đánh đơn và đánh đôi",
            "audience": "Cộng đồng lông thủ phong trào, học sinh sinh viên và dân văn phòng",
        },
        {
            "id": "tpl_sport_basketball_3x3",
            "icon": "🏀",
            "label": "Giải bóng rổ 3x3",
            "required_sport": "Bóng rổ",
            "category": "TOURNAMENT",
            "filter_tags": ["EVENT", "TOURNAMENT"],
            "applicable_time_window": "14:00-17:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "amber_night",
            "duration_days": 4,
            "priority_score": 80,
            "sport_types": ["Bóng rổ"],
            "objective": "Thu hút các đội trẻ tham gia đấu trường bóng rổ 3x3 sôi động, nâng công suất sân đa năng",
            "audience": "Các câu lạc bộ bóng rổ trẻ, sinh viên và cộng đồng ballers khu vực",
        },
        {
            "id": "tpl_sport_tennis_meetup",
            "icon": "🎾",
            "label": "Giao lưu tennis",
            "required_sport": "Tennis",
            "category": "EVENT",
            "filter_tags": ["EVENT"],
            "applicable_time_window": "08:00-11:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "midnight_glass",
            "duration_days": 4,
            "priority_score": 79,
            "sport_types": ["Tennis"],
            "objective": "Mở rộng cộng đồng quần vợt giao lưu buổi sáng và tăng công suất khai thác mặt sân Tennis",
            "audience": "Hội viên yêu thích bộ môn Tennis đánh đơn, đánh đôi mọi trình độ",
        },
        {
            "id": "tpl_sport_pickleball_fest",
            "icon": "🏓",
            "label": "Ngày hội Pickleball",
            "required_sport": "Pickleball",
            "category": "EVENT",
            "filter_tags": ["EVENT", "TOURNAMENT"],
            "applicable_time_window": "08:00-11:00",
            "discount_percent": 20,
            "bonus_perks": ["Miễn phí nước uống"],
            "poster_theme": "cyan_neon",
            "duration_days": 4,
            "priority_score": 80,
            "sport_types": ["Pickleball"],
            "objective": "Tổ chức ngày hội trải nghiệm và giao lưu Pickleball thu hút người chơi mới",
            "audience": "Người chơi yêu thích bộ môn Pickleball năng động và các nhóm bạn trẻ",
        },
    ]

    supported_set = set(clean_sports)
    built: List[Dict[str, Any]] = []
    for tpl in raw_defs:
        req_sport = tpl.get("required_sport")
        if req_sport and req_sport not in supported_set:
            continue

        if req_sport:
            bid, bname = _resolve_sport_branch(req_sport)
            sp_list = [req_sport]
        else:
            bid, bname = default_bid, default_bname
            sp_list = [s for s in tpl["sport_types"] if s in supported_set] or [primary_sport]

        prompt = format_structured_campaign_prompt(
            objective=tpl["objective"],
            audience=tpl["audience"],
            sport_types=sp_list,
            branch_name=bname,
            applicable_time_window=tpl["applicable_time_window"],
            discount_percent=tpl["discount_percent"],
            bonus_perks=tpl["bonus_perks"],
            duration_days=tpl["duration_days"],
        )

        built.append(
            _finalize_suggestion_item(
                {
                    **tpl,
                    "full_label": f"{tpl['icon']} {tpl['label']}",
                    "is_ai_suggested": False,
                    "branch_id": bid,
                    "branch_name": bname,
                    "sport_types": sp_list,
                    "prompt": prompt,
                }
            )
        )
    return built


def apply_refresh_rotation(
    items: List[Dict[str, Any]],
    refresh_seed: Optional[str] = None,
    default_visible_count: int = 6,
) -> List[Dict[str, Any]]:
    """
    Orders suggestions intelligently:
    - Without `refresh_seed`: Places top AI data-driven items (up to 4) + top 2 diverse static items in the
      initial 6 visible slots (so Admin immediately sees high-impact 'AI đề xuất' chips alongside popular templates),
      followed by all remaining items sorted by priority_score.
    - With `refresh_seed`: Deterministically hashes `refresh_seed` + `item.id` to rotate BOTH which AI items
      and which static templates appear in the top 6 while keeping >= 2 'AI đề xuất' chips visible up front
      and preserving the full suggestion list for 'Xem tất cả'.
    """
    if not items:
        return []

    ai_items = [x for x in items if x.get("is_ai_suggested")]
    static_items = [x for x in items if not x.get("is_ai_suggested")]

    seed_clean = str(refresh_seed or "").strip()
    if not seed_clean:
        ai_sorted = sorted(ai_items, key=lambda x: (-int(x.get("priority_score", 0)), x["id"]))
        static_sorted = sorted(static_items, key=lambda x: (-int(x.get("priority_score", 0)), x["id"]))

        ai_top_quota = min(len(ai_sorted), max(0, default_visible_count - min(2, len(static_sorted))))
        top_slice = ai_sorted[:ai_top_quota] + static_sorted[: default_visible_count - ai_top_quota]
        top_ids = {x["id"] for x in top_slice}
        remainder = [x for x in (ai_sorted + static_sorted) if x["id"] not in top_ids]
        return top_slice + remainder

    def _seed_rank(item: Dict[str, Any]) -> float:
        digest = hashlib.sha256(f"{seed_clean}::{item['id']}".encode("utf-8")).hexdigest()
        jitter = int(digest[:8], 16) / 0xFFFFFFFF  # 0.0 .. 1.0
        # Large enough jitter (0..45 pts) to genuinely rotate items across refresh clicks
        return float(item.get("priority_score", 75)) * 0.35 + jitter * 65.0

    ai_rotated = sorted(ai_items, key=_seed_rank, reverse=True)
    static_rotated = sorted(static_items, key=_seed_rank, reverse=True)

    # Ensure at least 2-3 AI-suggested items stay visible in top 6 while rotating static categories
    ai_quota = min(len(ai_rotated), 3 if len(ai_rotated) >= 3 else len(ai_rotated))
    static_quota = max(0, default_visible_count - ai_quota)

    # Pick diverse categories in the rotated static top slice
    chosen_static: List[Dict[str, Any]] = []
    seen_cats: Set[str] = set()
    for st in static_rotated:
        if len(chosen_static) >= static_quota:
            break
        cat = str(st.get("category") or "")
        if cat not in seen_cats or len(static_rotated) <= static_quota:
            chosen_static.append(st)
            seen_cats.add(cat)
    for st in static_rotated:
        if len(chosen_static) >= static_quota:
            break
        if st["id"] not in {c["id"] for c in chosen_static}:
            chosen_static.append(st)

    top_slice = ai_rotated[:ai_quota] + chosen_static
    # Interleave deterministically based on seed parity so card positions feel fresh too
    seed_int = int(hashlib.sha256(seed_clean.encode("utf-8")).hexdigest()[:6], 16)
    if seed_int % 2 == 1 and len(top_slice) >= 4:
        top_slice = sorted(top_slice, key=_seed_rank, reverse=True)

    top_ids = {x["id"] for x in top_slice}
    remainder = [x for x in (ai_rotated + static_rotated) if x["id"] not in top_ids]
    return top_slice + remainder


# =============================================================================
# AI TOURNAMENT RECOMMENDER (DATA-DRIVEN, ZERO HALLUCINATION, 0% GPU)
# =============================================================================


def _get_recommender_thresholds(
    min_matches: Optional[int] = None,
    min_weekend_vacancy: Optional[float] = None,
    min_repeat_players: Optional[int] = None,
) -> Tuple[int, float, int]:
    """Resolves tournament recommender thresholds from explicit overrides or env vars."""
    eff_matches = (
        int(min_matches)
        if min_matches is not None
        else int(os.getenv("TOURNAMENT_RECOMMENDER_MIN_MATCHES", str(TOURNAMENT_RECOMMENDER_MIN_MATCHES)))
    )
    eff_vacancy = (
        float(min_weekend_vacancy)
        if min_weekend_vacancy is not None
        else float(
            os.getenv("TOURNAMENT_RECOMMENDER_MIN_WEEKEND_VACANCY", str(TOURNAMENT_RECOMMENDER_MIN_WEEKEND_VACANCY))
        )
    )
    eff_repeats = (
        int(min_repeat_players)
        if min_repeat_players is not None
        else int(
            os.getenv("TOURNAMENT_RECOMMENDER_MIN_REPEAT_PLAYERS", str(TOURNAMENT_RECOMMENDER_MIN_REPEAT_PLAYERS))
        )
    )
    return max(1, eff_matches), max(0.0, min(100.0, eff_vacancy)), max(1, eff_repeats)


def generate_tournament_recommendations(
    signals: Optional[Dict[str, Any]] = None,
    *,
    branch_id: Optional[int] = None,
    min_matches: Optional[int] = None,
    min_weekend_vacancy: Optional[float] = None,
    min_repeat_players: Optional[int] = None,
    synthetic_clusters: Optional[List[Dict[str, Any]]] = None,
    existing_active_tournaments: Optional[List[Dict[str, Any]]] = None,
    max_recommendations: int = 4,
) -> List[Dict[str, Any]]:
    """
    Pure, testable AI Tournament Recommender.

    Evaluates per-(branch_id, sport_type) community density & weekend vacancy clusters:
    - Triggers when `matchmaking_posts_30d >= min_matches`
      OR (`repeat_players_count >= min_repeat_players` AND `weekend_vacancy_pct >= min_weekend_vacancy`).
    - Strictly skips any `(branch_id, sport_type)` that already has an active tournament
      (`status IN ('UPCOMING', 'REGISTRATION_OPEN', 'FULL', 'ONGOING')`).
    - Returns high-priority suggestion items (`category='TOURNAMENT'`, `is_ai_suggested=True`,
      `is_tournament_recommendation=True`, `priority_score >= 95`) each embedding a complete
      `recommended_tournament` dict ready for Admin Studio 1-click tournament creation & 3-phase drip.
    """
    sig = signals if isinstance(signals, dict) else {}
    eff_min_matches, eff_min_vacancy, eff_min_repeats = _get_recommender_thresholds(
        min_matches=min_matches,
        min_weekend_vacancy=min_weekend_vacancy,
        min_repeat_players=min_repeat_players,
    )

    # 1. Build active tournament deduplication set: {(branch_id, canonical_sport_name)}
    raw_active = (
        existing_active_tournaments
        if existing_active_tournaments is not None
        else (sig.get("existing_active_tournaments") or [])
    )
    active_keys: Set[Tuple[int, str]] = set()
    for t in raw_active:
        if not isinstance(t, dict):
            continue
        t_status = str(t.get("status") or "").strip().upper()
        if t_status and t_status not in ACTIVE_TOURNAMENT_STATUSES:
            continue
        t_bid_raw = t.get("branch_id") if t.get("branch_id") is not None else t.get("branchId")
        try:
            t_bid = int(t_bid_raw)
        except Exception:
            continue
        t_sport = normalize_sport_name(t.get("sport_type") or t.get("sportType") or t.get("sport_name"))
        if t_bid > 0 and t_sport:
            active_keys.add((t_bid, t_sport))

    # 2. Gather candidate clusters (synthetic overrides or live signals)
    clusters = (
        list(synthetic_clusters)
        if synthetic_clusters is not None
        else list(sig.get("tournament_opportunity_clusters") or [])
    )
    if not clusters:
        return []

    ref_today_raw = sig.get("today")
    try:
        ref_today = datetime.date.fromisoformat(str(ref_today_raw)[:10]) if ref_today_raw else datetime.date.today()
    except Exception:
        ref_today = datetime.date.today()
    next_month_dt = ref_today + datetime.timedelta(days=14)
    month_tag = f"Tháng {next_month_dt.month}"

    scored_candidates: List[Tuple[float, Dict[str, Any]]] = []
    seen_cluster_keys: Set[Tuple[int, str]] = set()

    for raw_c in clusters:
        if not isinstance(raw_c, dict):
            continue
        try:
            bid = int(raw_c.get("branch_id") if raw_c.get("branch_id") is not None else raw_c.get("branchId") or 0)
        except Exception:
            continue
        if bid <= 0:
            continue
        if branch_id is not None and bid != int(branch_id):
            continue

        sname = normalize_sport_name(raw_c.get("sport_type") or raw_c.get("sport_name") or raw_c.get("sportType"))
        if not sname:
            continue

        ckey = (bid, sname)
        if ckey in seen_cluster_keys or ckey in active_keys:
            continue
        seen_cluster_keys.add(ckey)

        mm_count = max(0, int(raw_c.get("matchmaking_posts_30d") or 0))
        rep_count = max(0, int(raw_c.get("repeat_players_count") or 0))
        wk_vac = max(0.0, min(100.0, float(raw_c.get("weekend_vacancy_pct") or 0.0)))
        fields_cnt = max(1, int(raw_c.get("fields_count") or 1))
        bname = str(raw_c.get("branch_name") or raw_c.get("branchName") or f"SPORTY Chi nhánh #{bid}").strip()

        high_matchmaking = mm_count >= eff_min_matches
        repeat_vacant_cluster = (rep_count >= eff_min_repeats) and (wk_vac >= eff_min_vacancy)
        if not (high_matchmaking or repeat_vacant_cluster):
            continue

        # Strength score to rank best tournament opportunities first
        strength = (
            (mm_count / max(1.0, float(eff_min_matches))) * 40.0
            + (rep_count / max(1.0, float(eff_min_repeats))) * 25.0
            + (wk_vac / 100.0) * 35.0
            + (15.0 if (high_matchmaking and repeat_vacant_cluster) else 0.0)
        )
        scored_candidates.append(
            (
                strength,
                {
                    "branch_id": bid,
                    "branch_name": bname,
                    "sport_type": sname,
                    "matchmaking_posts_30d": mm_count,
                    "repeat_players_count": rep_count,
                    "weekend_vacancy_pct": round(wk_vac, 1),
                    "fields_count": fields_cnt,
                    "avg_hourly_price": float(raw_c.get("avg_hourly_price") or 0.0),
                    "high_matchmaking": high_matchmaking,
                    "repeat_vacant_cluster": repeat_vacant_cluster,
                },
            )
        )

    scored_candidates.sort(key=lambda pair: (-pair[0], pair[1]["branch_id"], pair[1]["sport_type"]))

    recommendations: List[Dict[str, Any]] = []
    for idx, (_, c) in enumerate(scored_candidates[: max(1, int(max_recommendations))]):
        bid = c["branch_id"]
        bname = c["branch_name"]
        bshort = _short_branch_tag(bname)
        sname = c["sport_type"]
        mm_count = c["matchmaking_posts_30d"]
        rep_count = c["repeat_players_count"]
        wk_vac = c["weekend_vacancy_pct"]
        fields_cnt = c["fields_count"]

        preset = SPORT_TOURNAMENT_PRESETS.get(
            sname,
            {
                "cup_prefix": f"Giải {sname} Mở Rộng",
                "team_size": 2,
                "entry_fee": 250_000,
                "early_bird_fee": 200_000,
                "default_format_small": "KNOCKOUT",
                "poster_theme": "amber_night",
            },
        )

        # Determine tournament scale (8 vs 16 participants) & format ('KNOCKOUT' | 'ROUND_ROBIN')
        is_large_scale = (
            mm_count >= max(24, eff_min_matches + 9)
            or (mm_count >= eff_min_matches and fields_cnt >= 2)
            or rep_count >= 12
        )
        max_participants = 16 if is_large_scale else 8
        min_participants = 6 if is_large_scale else 4
        fmt = "KNOCKOUT" if is_large_scale else str(preset.get("default_format_small") or "KNOCKOUT")
        if fmt not in ("KNOCKOUT", "ROUND_ROBIN"):
            fmt = "KNOCKOUT"

        team_size = int(preset["team_size"])
        entry_fee = int(preset["entry_fee"])
        early_bird_fee = int(preset["early_bird_fee"])

        # Revenue & prize pool projections (40% early bird / 60% standard fill)
        early_bird_slots = max(2, int(round(max_participants * 0.4)))
        regular_slots = max(0, max_participants - early_bird_slots)
        gross_rev = early_bird_slots * early_bird_fee + regular_slots * entry_fee
        prize_budget_vnd = max(500_000, int(round((gross_rev * 0.35) / 100_000.0)) * 100_000)
        ops_cost_vnd = int(round((gross_rev * 0.15) / 50_000.0)) * 50_000
        net_rev = max(0, gross_rev - prize_budget_vnd - ops_cost_vnd)

        prize_pool_text = f"Tổng giải thưởng {prize_budget_vnd:,}".replace(",", ".") + "đ + Cúp & Huy chương"
        title = f"{preset['cup_prefix']} {bshort} {month_tag}"

        trigger_bits: List[str] = []
        if c["high_matchmaking"]:
            trigger_bits.append(f"cộng đồng ghi nhận {mm_count} bài ghép kèo {sname} trong 30 ngày qua")
        elif mm_count > 0:
            trigger_bits.append(f"ghi nhận {mm_count} bài ghép kèo {sname} trong 30 ngày")
        if rep_count > 0:
            trigger_bits.append(f"{rep_count} khách hàng đặt lặp lại tại {bname}")
        if wk_vac > 0:
            trigger_bits.append(f"tỷ lệ sân trống cuối tuần đang ở mức {wk_vac:g}%")

        gross_txt = _format_vnd_safe(gross_rev)
        net_txt = _format_vnd_safe(net_rev)
        rationale = (
            f"Dữ liệu thực tế tại {bname}: {', '.join(trigger_bits)}. "
            f"Đề xuất mở giải quy mô {max_participants} đội ({fmt}), doanh thu gộp ước tính {gross_txt} "
            f"(lợi nhuận ròng dự kiến {net_txt})."
        )

        priority_score = min(
            99,
            max(
                95,
                99 - idx if (c["high_matchmaking"] and c["repeat_vacant_cluster"]) else 97 - idx,
            ),
        )

        recommended_tournament = {
            "title": title,
            "sport_type": sname,
            "branch_id": bid,
            "branch_name": bname,
            "format": fmt,
            "max_participants": max_participants,
            "min_participants": min_participants,
            "team_size": team_size,
            "entry_fee": entry_fee,
            "early_bird_fee": early_bird_fee,
            "prize_pool_text": prize_pool_text,
            "estimated_gross_revenue_vnd": gross_rev,
            "estimated_net_revenue_vnd": net_rev,
            "matchmaking_posts_30d": mm_count,
            "repeat_players_count": rep_count,
            "weekend_vacancy_pct": wk_vac,
            "rationale": rationale,
        }

        if mm_count > 0 and wk_vac > 0:
            metric_pill = f"{mm_count} kèo 30d • Trống cuối tuần {wk_vac:g}%"
        elif mm_count > 0:
            metric_pill = f"{mm_count} kèo 30d • Dự thu {gross_txt}"
        else:
            metric_pill = f"{rep_count} khách quen • Trống cuối tuần {wk_vac:g}%"

        prompt = format_structured_campaign_prompt(
            objective=f"Tổ chức {title} quy mô {max_participants} đội giúp lấp đầy cụm sân cuối tuần và gắn kết cộng đồng {sname}",
            audience=f"Cộng đồng ghép kèo và nhóm khách quen bộ môn {sname} tại {bname}",
            sport_types=[sname],
            branch_name=bname,
            applicable_time_window="08:00-17:00",
            discount_percent=20,
            bonus_perks=["Cúp và Huy chương", "Miễn phí nước uống"],
            duration_days=7,
            extra_context=rationale,
        )

        recommendations.append(
            _finalize_suggestion_item(
                {
                    "id": f"ai_tournament_rec_b{bid}_{_strip_accents_lower(sname).replace(' ', '_')}",
                    "icon": "🏆",
                    "label": f"Đề xuất giải {sname} {bshort}",
                    "full_label": f"🏆 AI Đề xuất: {title}",
                    "category": "TOURNAMENT",
                    "filter_tags": ["AI_SUGGESTED", "TOURNAMENT", "EVENT"],
                    "is_ai_suggested": True,
                    "is_tournament_recommendation": True,
                    "recommended_tournament": recommended_tournament,
                    "metric_pill": metric_pill,
                    "data_evidence": rationale,
                    "priority_score": priority_score,
                    "prompt": prompt,
                    "branch_id": bid,
                    "branch_name": bname,
                    "sport_types": [sname],
                    "applicable_time_window": "08:00-17:00",
                    "discount_percent": 20,
                    "bonus_perks": ["Cúp và Huy chương", "Miễn phí nước uống"],
                    "poster_theme": str(preset.get("poster_theme") or "amber_night"),
                    "duration_days": 7,
                }
            )
        )

    return recommendations


# =============================================================================
# MAIN ENGINE: REAL BUSINESS DATA SIGNALS + SUGGESTION SYNTHESIS
# =============================================================================


class QuickSuggestionsEngine:
    """
    Enterprise Data-Intelligence Quick Suggestions Engine for SPORTY Marketing Co-Pilot.
    """

    def __init__(self) -> None:
        self.identity_service_url = IDENTITY_SERVICE_URL
        self.booking_service_url = BOOKING_SERVICE_URL

    def _connect_mssql(self, db_name: str):
        try:
            return pymssql.connect(
                server=DB_SERVER,
                user=DB_USER,
                password=DB_PASSWORD,
                database=db_name,
                port=DB_PORT,
                charset="utf8",
                as_dict=True,
                login_timeout=3,
                timeout=5,
            )
        except Exception as exc:
            logger.warning(f"[QuickSuggestions] MSSQL connection warning ({db_name}): {exc}")
            return None

    def _query_db_safe(self, db_name: str, sql: str, params: Tuple[Any, ...] = ()) -> Tuple[bool, List[Dict[str, Any]]]:
        conn = self._connect_mssql(db_name)
        if conn is None:
            return False, []
        try:
            with conn.cursor(as_dict=True) as cur:
                cur.execute(sql, params)
                rows = cur.fetchall() or []
                return True, list(rows)
        except Exception as exc:
            logger.warning(f"[QuickSuggestions] Query warning on {db_name}: {exc}")
            return False, []
        finally:
            try:
                conn.close()
            except Exception:
                pass

    @staticmethod
    def _parse_hour(val: Any, default_hour: int = 8) -> int:
        if isinstance(val, datetime.time):
            return int(val.hour)
        if isinstance(val, datetime.datetime):
            return int(val.hour)
        s = str(val or "").strip()
        m = re.match(r"^(\d{1,2})", s)
        if m:
            return max(0, min(23, int(m.group(1))))
        return default_hour

    async def _fetch_catalog_rest(self) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Queries Port 5001 /api/branches and /api/fields concurrently."""
        branches: List[Dict[str, Any]] = []
        fields: List[Dict[str, Any]] = []
        try:
            async with httpx.AsyncClient(timeout=2.5, trust_env=False) as client:
                b_res, f_res = await asyncio.gather(
                    client.get(f"{self.identity_service_url}/api/branches"),
                    client.get(f"{self.identity_service_url}/api/fields"),
                    return_exceptions=True,
                )
                if not isinstance(b_res, Exception) and b_res.status_code == 200:
                    payload = b_res.json()
                    raw_b = payload if isinstance(payload, list) else (payload.get("data") or payload.get("branches") or [])
                    if isinstance(raw_b, list):
                        branches = raw_b
                if not isinstance(f_res, Exception) and f_res.status_code == 200:
                    payload = f_res.json()
                    raw_f = payload if isinstance(payload, list) else (payload.get("data") or payload.get("fields") or [])
                    if isinstance(raw_f, list):
                        fields = raw_f
        except Exception as exc:
            logger.debug(f"[QuickSuggestions] Catalog REST fallback: {exc}")
        return branches, fields

    async def _fetch_matchmaking_and_tournaments_rest(
        self,
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
        """Queries Port 5001 /api/matchmaking and Port 5002 /api/tournaments concurrently."""
        matchmaking: List[Dict[str, Any]] = []
        tournaments: List[Dict[str, Any]] = []
        try:
            async with httpx.AsyncClient(timeout=2.5, trust_env=False) as client:
                mm_res, tr_res = await asyncio.gather(
                    client.get(f"{self.identity_service_url}/api/matchmaking"),
                    client.get(f"{self.booking_service_url}/api/tournaments"),
                    return_exceptions=True,
                )
                if not isinstance(mm_res, Exception) and mm_res.status_code == 200:
                    payload = mm_res.json()
                    raw_mm = payload if isinstance(payload, list) else (payload.get("data") or payload.get("matches") or [])
                    if isinstance(raw_mm, list):
                        matchmaking = [x for x in raw_mm if isinstance(x, dict)]
                if not isinstance(tr_res, Exception) and tr_res.status_code == 200:
                    payload = tr_res.json()
                    raw_tr = payload if isinstance(payload, list) else (payload.get("tournaments") or payload.get("data") or [])
                    if isinstance(raw_tr, list):
                        tournaments = [x for x in raw_tr if isinstance(x, dict)]
        except Exception as exc:
            logger.debug(f"[QuickSuggestions] Matchmaking/Tournaments REST fallback: {exc}")
        return matchmaking, tournaments

    async def _collect_real_business_signals(
        self,
        branch_id: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        Gathers all 8 real business signals from REST services (5001, 5002) and
        MSSQL databases (sporty_identity_catalog_db, sporty_booking_db, sporty_ai_db).
        Never fabricates data when tables are empty or unreachable.
        """
        today = datetime.date.today()
        any_db_connected = False

        # ---------------------------------------------------------------------
        # SIGNAL 1: Supported Branches & Active Sports Fields
        # ---------------------------------------------------------------------
        rest_branches, rest_fields = await self._fetch_catalog_rest()

        ok_b, db_branches = self._query_db_safe(
            IDENTITY_DB_NAME,
            "SELECT id, name, status FROM dbo.branches WHERE ISNULL(status, 'active') = %s ORDER BY id ASC",
            ("active",),
        )
        ok_f, db_fields = self._query_db_safe(
            IDENTITY_DB_NAME,
            "SELECT id, branch_id, name, type, price_per_hour, status FROM dbo.fields WHERE ISNULL(status, 'active') = %s ORDER BY id ASC",
            ("active",),
        )
        if ok_b or ok_f or rest_branches or rest_fields:
            any_db_connected = True

        raw_branches = rest_branches if rest_branches else db_branches
        supported_branches: List[Dict[str, Any]] = []
        seen_bids: Set[int] = set()
        for b in raw_branches:
            st = str(b.get("status") or "active").lower()
            if st != "active":
                continue
            bid = int(b.get("id") or 0)
            bname = str(b.get("name") or "").strip()
            if bid > 0 and bname and bid not in seen_bids:
                seen_bids.add(bid)
                supported_branches.append({"id": bid, "name": bname})
        supported_branches.sort(key=lambda x: x["id"])
        branch_name_by_id = {b["id"]: b["name"] for b in supported_branches}

        raw_fields = rest_fields if rest_fields else db_fields
        active_fields: List[Dict[str, Any]] = []
        seen_fids: Set[int] = set()
        discovered_sports_set: Set[str] = set()
        sport_to_branch_map: Dict[str, Tuple[int, str]] = {}

        for f in raw_fields:
            st = str(f.get("status") or "active").lower()
            if st != "active":
                continue
            fid = int(f.get("id") or f.get("field_id") or 0)
            if fid <= 0 or fid in seen_fids:
                continue
            seen_fids.add(fid)
            fbid = int(f.get("branch_id") or (supported_branches[0]["id"] if supported_branches else 1))
            fbname = branch_name_by_id.get(fbid) or str(f.get("branch_name") or f"Chi nhánh #{fbid}")
            sport_norm = normalize_sport_name(f.get("type") or f.get("sport_type") or f.get("name"))
            if not sport_norm:
                continue
            discovered_sports_set.add(sport_norm)
            if sport_norm not in sport_to_branch_map:
                sport_to_branch_map[sport_norm] = (fbid, fbname)
            active_fields.append(
                {
                    "id": fid,
                    "branch_id": fbid,
                    "branch_name": fbname,
                    "name": str(f.get("name") or f"Sân #{fid}"),
                    "sport_name": sport_norm,
                    "price_per_hour": float(f.get("price_per_hour") or 0.0),
                }
            )

        supported_sports: List[str] = [s for s in CANONICAL_SPORT_ORDER if s in discovered_sports_set]
        for s in sorted(discovered_sports_set):
            if s not in supported_sports:
                supported_sports.append(s)

        field_by_id = {f["id"]: f for f in active_fields}

        # ---------------------------------------------------------------------
        # SIGNAL 2, 3, 4: Real Bookings -> Occupancy, Revenue & Low-Demand Sport
        # ---------------------------------------------------------------------
        ok_bk, booking_rows = self._query_db_safe(
            BOOKING_DB_NAME,
            """
            SELECT id, user_id, field_id, promotion_id, booking_date, start_time, end_time,
                   ISNULL(total_hours, 1) AS total_hours,
                   ISNULL(total_price, 0) AS total_price,
                   status, booking_status, payment_status,
                   promo_code, applied_voucher_code, applied_campaign_code
            FROM dbo.bookings
            WHERE ISNULL(LOWER(status), '') NOT IN ('cancelled', 'canceled')
              AND ISNULL(booking_status, N'') <> N'Đã huỷ'
            """,
        )
        if ok_bk:
            any_db_connected = True

        # Filter bookings by branch_id only for branch-specific metrics; keep system totals accurate too
        valid_bookings: List[Dict[str, Any]] = []
        for r in booking_rows:
            fid = int(r.get("field_id") or 0)
            fmeta = field_by_id.get(fid)
            b_date = r.get("booking_date")
            if isinstance(b_date, datetime.datetime):
                b_date = b_date.date()
            elif isinstance(b_date, str):
                try:
                    b_date = datetime.date.fromisoformat(b_date[:10])
                except Exception:
                    continue
            if not isinstance(b_date, datetime.date):
                continue

            s_hr = self._parse_hour(r.get("start_time"), 18)
            e_hr = self._parse_hour(r.get("end_time"), min(23, s_hr + max(1, int(r.get("total_hours") or 1))))
            if e_hr <= s_hr:
                e_hr = min(23, s_hr + max(1, int(r.get("total_hours") or 1)))

            valid_bookings.append(
                {
                    "id": int(r["id"]),
                    "user_id": int(r.get("user_id") or 0),
                    "field_id": fid,
                    "branch_id": fmeta["branch_id"] if fmeta else None,
                    "branch_name": fmeta["branch_name"] if fmeta else None,
                    "sport_name": fmeta["sport_name"] if fmeta else None,
                    "booking_date": b_date,
                    "start_hour": s_hr,
                    "end_hour": e_hr,
                    "total_hours": max(1, int(r.get("total_hours") or (e_hr - s_hr) or 1)),
                    "total_price": float(r.get("total_price") or 0.0),
                    "payment_status": str(r.get("payment_status") or "").lower(),
                    "promotion_id": r.get("promotion_id"),
                    "voucher_used": r.get("applied_voucher_code") or r.get("promo_code"),
                }
            )

        scoped_bookings = [
            b for b in valid_bookings if (branch_id is None or b.get("branch_id") == int(branch_id))
        ]

        # Signal 3: Daily, Weekly & Monthly Revenue
        d_7_ago = today - datetime.timedelta(days=6)
        d_14_ago = today - datetime.timedelta(days=13)
        d_prev_7_end = today - datetime.timedelta(days=7)

        today_bks = [b for b in scoped_bookings if b["booking_date"] == today]
        last7_bks = [b for b in scoped_bookings if d_7_ago <= b["booking_date"] <= today]
        prev7_bks = [b for b in scoped_bookings if d_14_ago <= b["booking_date"] <= d_prev_7_end]
        month_bks = [
            b
            for b in scoped_bookings
            if b["booking_date"].year == today.year and b["booking_date"].month == today.month
        ]
        paid_month_bks = [b for b in month_bks if b["payment_status"] == "paid"]

        revenue_summary = {
            "today_bookings": len(today_bks),
            "today_revenue": round(sum(b["total_price"] for b in today_bks), 2),
            "last_7d_bookings": len(last7_bks),
            "last_7d_revenue": round(sum(b["total_price"] for b in last7_bks), 2),
            "prev_7d_bookings": len(prev7_bks),
            "prev_7d_revenue": round(sum(b["total_price"] for b in prev7_bks), 2),
            "month_bookings": len(month_bks),
            "month_revenue": round(sum(b["total_price"] for b in month_bks), 2),
            "paid_month_bookings": len(paid_month_bks),
            "paid_month_revenue": round(sum(b["total_price"] for b in paid_month_bks), 2),
            "all_time_bookings": len(scoped_bookings),
            "all_time_revenue": round(sum(b["total_price"] for b in scoped_bookings), 2),
        }

        # Signal 2: Branch & Sport Occupancy across the 4 canonical time windows
        # Measures real 30-day booked slot-hours + upcoming 3-day booked slot-hours + ML predictor rate
        d_30_ago = today - datetime.timedelta(days=29)
        d_next_2 = today + datetime.timedelta(days=2)

        scoped_fields = [
            f for f in active_fields if (branch_id is None or f["branch_id"] == int(branch_id))
        ]
        fields_by_branch_sport: Dict[Tuple[int, str], List[Dict[str, Any]]] = defaultdict(list)
        for f in scoped_fields:
            fields_by_branch_sport[(f["branch_id"], f["sport_name"])].append(f)

        # Fetch branch weather concurrently (Signal 8)
        unique_bids = sorted({f["branch_id"] for f in scoped_fields})
        weather_by_branch: Dict[int, Dict[str, Any]] = {}
        if unique_bids:
            w_results = await asyncio.gather(
                *(weather_service.get_weather(bid) for bid in unique_bids),
                return_exceptions=True,
            )
            for bid, w_res in zip(unique_bids, w_results):
                if isinstance(w_res, dict):
                    weather_by_branch[bid] = w_res

        occupancy_windows: List[Dict[str, Any]] = []
        today_str = today.isoformat()

        for (bid, sname), flist in sorted(fields_by_branch_sport.items()):
            fids_set = {f["id"] for f in flist}
            num_fields = len(flist)
            bname = flist[0]["branch_name"]
            w_info = weather_by_branch.get(bid) or {}
            w_cond = str(w_info.get("weather_condition") or "sunny")
            temp_c = float(w_info.get("temperature_c") or 31.0)
            rf_fid = SPORT_RF_FIELD_ID_MAP.get(sname, flist[0]["id"])

            for win_str, w_start, w_end, win_vn in TIME_WINDOWS_SPEC:
                win_len = w_end - w_start
                cap_30d = num_fields * win_len * 30
                cap_next3d = num_fields * win_len * 3

                booked_30d = 0
                booked_next3d = 0
                for bk in valid_bookings:
                    if bk["field_id"] not in fids_set:
                        continue
                    overlap = max(0, min(bk["end_hour"], w_end) - max(bk["start_hour"], w_start))
                    if overlap <= 0:
                        continue
                    if d_30_ago <= bk["booking_date"] <= today:
                        booked_30d += overlap
                    if today <= bk["booking_date"] <= d_next_2:
                        booked_next3d += overlap

                real_30d_pct = round((booked_30d / max(1, cap_30d)) * 100.0, 1)
                real_next3d_pct = round((booked_next3d / max(1, cap_next3d)) * 100.0, 1)

                # Fast in-memory Random Forest prediction for today's window
                ml_rates: List[float] = []
                for hr in range(w_start, w_end):
                    try:
                        pred = demand_predictor.predict_slot(
                            field_id=rf_fid,
                            target_date=today_str,
                            target_hour=hr,
                            weather=w_cond,
                            temperature=temp_c,
                            persist_to_db=False,
                        )
                        ml_rates.append(float(pred.get("occupancy_rate", 0.25)))
                    except Exception:
                        pass
                ml_pct = round((sum(ml_rates) / len(ml_rates)) * 100.0, 1) if ml_rates else None

                occupancy_windows.append(
                    {
                        "branch_id": bid,
                        "branch_name": bname,
                        "sport_name": sname,
                        "window": win_str,
                        "window_label": win_vn,
                        "fields_count": num_fields,
                        "booked_hours_30d": booked_30d,
                        "capacity_hours_30d": cap_30d,
                        "real_occupancy_30d_pct": real_30d_pct,
                        "booked_hours_next3d": booked_next3d,
                        "capacity_hours_next3d": cap_next3d,
                        "real_occupancy_next3d_pct": real_next3d_pct,
                        "ml_predicted_occupancy_pct": ml_pct,
                    }
                )

        # Signal 4: Low-Demand Sports Ranking
        scoped_sports = sorted({f["sport_name"] for f in scoped_fields}) or supported_sports
        sport_demand_ranking: List[Dict[str, Any]] = []
        for sname in scoped_sports:
            s_fields = [f for f in scoped_fields if f["sport_name"] == sname]
            s_bks = [b for b in scoped_bookings if b["sport_name"] == sname]
            sport_demand_ranking.append(
                {
                    "sport_name": sname,
                    "fields_count": len(s_fields),
                    "primary_branch_id": s_fields[0]["branch_id"] if s_fields else 1,
                    "primary_branch_name": s_fields[0]["branch_name"] if s_fields else "SPORTY Quận 1",
                    "bookings_count": len(s_bks),
                    "booked_hours": sum(b["total_hours"] for b in s_bks),
                    "revenue": round(sum(b["total_price"] for b in s_bks), 2),
                }
            )
        sport_demand_ranking.sort(key=lambda x: (x["bookings_count"], x["booked_hours"], x["revenue"]))

        # ---------------------------------------------------------------------
        # SIGNAL 5: Customer Booking History & Segments
        # ---------------------------------------------------------------------
        ok_usr, user_rows = self._query_db_safe(
            IDENTITY_DB_NAME,
            "SELECT id, username, created_at FROM dbo.users WHERE role_id = %s AND ISNULL(is_locked, 0) = %s",
            (3, 0),
        )
        if ok_usr:
            any_db_connected = True

        registered_customer_ids = {int(u["id"]) for u in user_rows if u.get("id") is not None}
        bookings_by_user: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
        for b in valid_bookings:
            if b["user_id"] > 0:
                bookings_by_user[b["user_id"]].append(b)

        booked_user_ids = set(bookings_by_user.keys())
        unbooked_customer_ids = registered_customer_ids - booked_user_ids
        returning_user_ids = {uid for uid, blist in bookings_by_user.items() if len(blist) >= 2}

        dormant_14d_user_ids: Set[int] = set()
        group_multihour_user_ids: Set[int] = set()
        for uid, blist in bookings_by_user.items():
            last_bdate = max(x["booking_date"] for x in blist)
            if (today - last_bdate).days >= 14:
                dormant_14d_user_ids.add(uid)
            # Multi-hour single booking OR >=2 slots booked on the same date & field
            by_date_field: Dict[Tuple[datetime.date, int], int] = defaultdict(int)
            for x in blist:
                by_date_field[(x["booking_date"], x["field_id"])] += x["total_hours"]
                if x["total_hours"] >= 2:
                    group_multihour_user_ids.add(uid)
            if any(hrs >= 2 for hrs in by_date_field.values()):
                group_multihour_user_ids.add(uid)

        customer_segments = {
            "registered_customers_count": len(registered_customer_ids),
            "active_bookers_count": len(booked_user_ids),
            "new_unbooked_customers_count": len(unbooked_customer_ids),
            "returning_customers_count": len(returning_user_ids),
            "dormant_14d_customers_count": len(dormant_14d_user_ids),
            "group_multihour_customers_count": len(group_multihour_user_ids),
        }

        # ---------------------------------------------------------------------
        # SIGNAL 6: Upcoming Holidays & Events (within 45 days of today)
        # ---------------------------------------------------------------------
        upcoming_events = get_upcoming_vietnamese_events(today=today, horizon_days=45)

        # ---------------------------------------------------------------------
        # SIGNAL 7: Past Campaign & Promotion Performance
        # ---------------------------------------------------------------------
        ok_mc, ai_camp_rows = self._query_db_safe(
            AI_DB_NAME,
            """
            SELECT id, campaign_code, branch_id, branch_name, sport_types,
                   discount_percent, status, sync_status, created_at
            FROM dbo.MarketingCampaigns
            ORDER BY id DESC
            """,
        )
        ok_pr, promo_rows = self._query_db_safe(
            BOOKING_DB_NAME,
            """
            SELECT id, code, voucher_code, campaign_code, discount_percent, discount_percentage,
                   ISNULL(used_count, 0) AS used_count,
                   ISNULL(revenue_generated, 0) AS revenue_generated,
                   lifecycle_status, is_active
            FROM dbo.promotions
            ORDER BY id DESC
            """,
        )
        if ok_mc or ok_pr:
            any_db_connected = True

        draft_ai_count = sum(1 for c in ai_camp_rows if str(c.get("status") or "").upper() == "DRAFT")
        synced_ai_count = sum(
            1 for c in ai_camp_rows if str(c.get("sync_status") or "").upper() in ("SYNCED", "SYNCED_BOOKING_SERVICE")
        )
        active_promos = [
            p
            for p in promo_rows
            if str(p.get("lifecycle_status") or "").upper() == "ACTIVE" or bool(p.get("is_active"))
        ]
        total_promo_uses = sum(int(p.get("used_count") or 0) for p in promo_rows)
        total_promo_rev = round(sum(float(p.get("revenue_generated") or 0.0) for p in promo_rows), 2)
        bookings_with_promo = [b for b in valid_bookings if b.get("promotion_id") or b.get("voucher_used")]

        past_campaigns = {
            "ai_campaigns_total": len(ai_camp_rows),
            "ai_campaigns_draft": draft_ai_count,
            "ai_campaigns_synced": synced_ai_count,
            "promotions_total": len(promo_rows),
            "promotions_active": len(active_promos),
            "promotions_used_count": total_promo_uses,
            "promotions_revenue_generated": total_promo_rev,
            "bookings_with_promotion_count": len(bookings_with_promo),
        }

        # ---------------------------------------------------------------------
        # SIGNAL 8: Facility Reviews Rating & Weather Summary
        # ---------------------------------------------------------------------
        ok_rev, rev_rows = self._query_db_safe(
            IDENTITY_DB_NAME,
            "SELECT COUNT(*) AS review_count, AVG(CAST(rating AS FLOAT)) AS avg_rating FROM dbo.reviews",
        )
        rev_count = int(rev_rows[0].get("review_count") or 0) if (ok_rev and rev_rows) else 0
        avg_rating = (
            round(float(rev_rows[0]["avg_rating"]), 2)
            if (ok_rev and rev_rows and rev_rows[0].get("avg_rating") is not None)
            else None
        )

        # ---------------------------------------------------------------------
        # SIGNAL 9, 10, 11: Tournament Recommender Signals
        #   (a) 30-day matchmaking post density per (branch_id, sport_type)
        #   (b) Repeat customers & weekend vacant court cluster rate per (branch_id, sport_type)
        #   (c) Existing active tournaments (UPCOMING | REGISTRATION_OPEN | FULL | ONGOING)
        # ---------------------------------------------------------------------
        rest_matchmaking, rest_tournaments = await self._fetch_matchmaking_and_tournaments_rest()

        ok_mm, db_mm_rows = self._query_db_safe(
            IDENTITY_DB_NAME,
            """
            SELECT id, user_id, sport_type, branch_id, field_id, match_date, status, created_at
            FROM dbo.matchmaking_posts
            WHERE ISNULL(LOWER(status), 'open') <> 'cancelled'
              AND (
                    created_at >= DATEADD(DAY, -30, GETDATE())
                    OR (match_date >= DATEADD(DAY, -30, CAST(GETDATE() AS DATE))
                        AND match_date <= DATEADD(DAY, 30, CAST(GETDATE() AS DATE)))
                  )
            """,
        )
        ok_tr, db_tr_rows = self._query_db_safe(
            BOOKING_DB_NAME,
            """
            SELECT id, slug, title, sport_type, branch_id, status
            FROM dbo.tournaments
            WHERE UPPER(ISNULL(status, '')) IN ('UPCOMING', 'REGISTRATION_OPEN', 'FULL', 'ONGOING')
            """,
        )
        if ok_mm or ok_tr or rest_matchmaking or rest_tournaments:
            any_db_connected = True

        # Merge matchmaking posts (DB preferred for complete 30d history including matched/closed, REST fills gaps)
        merged_mm_by_id: Dict[int, Dict[str, Any]] = {}
        fallback_mm_rows: List[Dict[str, Any]] = []
        d_30_future = today + datetime.timedelta(days=30)

        def _parse_any_date(val: Any) -> Optional[datetime.date]:
            if isinstance(val, datetime.datetime):
                return val.date()
            if isinstance(val, datetime.date):
                return val
            if isinstance(val, str) and len(val) >= 10:
                try:
                    return datetime.date.fromisoformat(val[:10])
                except Exception:
                    return None
            return None

        for src_rows in (db_mm_rows, rest_matchmaking):
            for row in src_rows or []:
                if not isinstance(row, dict):
                    continue
                st = str(row.get("status") or "open").strip().lower()
                if st == "cancelled":
                    continue
                created_d = _parse_any_date(row.get("created_at") or row.get("createdAt"))
                match_d = _parse_any_date(row.get("match_date") or row.get("matchDate"))
                # Enforce 30-day recency window (allow posts created in last 30d OR scheduled within [-30d, +30d])
                in_30d = False
                if created_d is not None and created_d >= d_30_ago:
                    in_30d = True
                elif match_d is not None and d_30_ago <= match_d <= d_30_future:
                    in_30d = True
                elif created_d is None and match_d is None:
                    in_30d = True
                if not in_30d:
                    continue

                raw_mid = row.get("id")
                try:
                    mid = int(raw_mid) if raw_mid is not None else 0
                except Exception:
                    mid = 0
                if mid > 0:
                    if mid not in merged_mm_by_id:
                        merged_mm_by_id[mid] = row
                else:
                    fallback_mm_rows.append(row)

        all_mm_30d = list(merged_mm_by_id.values()) + fallback_mm_rows

        def _resolve_branch_id_from_row(row: Dict[str, Any], sname: str) -> Optional[int]:
            raw_bid = row.get("branch_id") if row.get("branch_id") is not None else row.get("branchId")
            try:
                if raw_bid is not None and int(raw_bid) > 0:
                    return int(raw_bid)
            except Exception:
                pass
            raw_fid = row.get("field_id") if row.get("field_id") is not None else row.get("fieldId")
            try:
                if raw_fid is not None and int(raw_fid) in field_by_id:
                    return int(field_by_id[int(raw_fid)]["branch_id"])
            except Exception:
                pass
            raw_bname = _strip_accents_lower(row.get("branch_name") or row.get("branchName") or "")
            if raw_bname:
                for b in supported_branches:
                    bn = _strip_accents_lower(b["name"])
                    if raw_bname in bn or bn in raw_bname:
                        return int(b["id"])
            if sname in sport_to_branch_map:
                return int(sport_to_branch_map[sname][0])
            return int(supported_branches[0]["id"]) if supported_branches else None

        mm_count_by_cluster: Dict[Tuple[int, str], int] = defaultdict(int)
        for row in all_mm_30d:
            sname = normalize_sport_name(row.get("sport_type") or row.get("sportType"))
            if not sname:
                continue
            rbid = _resolve_branch_id_from_row(row, sname)
            if rbid is None or rbid <= 0:
                continue
            if branch_id is not None and rbid != int(branch_id):
                continue
            mm_count_by_cluster[(rbid, sname)] += 1

        # Existing active tournaments (REST + MSSQL merged, strictly UPCOMING | REGISTRATION_OPEN | FULL | ONGOING)
        existing_active_tournaments: List[Dict[str, Any]] = []
        seen_t_keys: Set[str] = set()
        for src_t in (rest_tournaments, db_tr_rows):
            for t in src_t or []:
                if not isinstance(t, dict):
                    continue
                t_status = str(t.get("status") or "").strip().upper()
                if t_status not in ACTIVE_TOURNAMENT_STATUSES:
                    continue
                t_bid_raw = t.get("branch_id") if t.get("branch_id") is not None else t.get("branchId")
                try:
                    t_bid = int(t_bid_raw)
                except Exception:
                    continue
                t_sport = normalize_sport_name(t.get("sport_type") or t.get("sportType"))
                if t_bid <= 0 or not t_sport:
                    continue
                dedup_k = str(t.get("slug") or t.get("id") or f"{t_bid}:{t_sport}")
                if dedup_k in seen_t_keys:
                    continue
                seen_t_keys.add(dedup_k)
                existing_active_tournaments.append(
                    {
                        "id": int(t.get("id") or 0) if str(t.get("id") or "").isdigit() else None,
                        "slug": str(t.get("slug") or "").strip() or None,
                        "title": str(t.get("title") or "").strip(),
                        "sport_type": t_sport,
                        "branch_id": t_bid,
                        "status": t_status,
                    }
                )

        # Compute repeat customers & weekend vacant court rate per (branch_id, sport_name)
        weekend_days_30d = [
            d_30_ago + datetime.timedelta(days=offset)
            for offset in range(30)
            if (d_30_ago + datetime.timedelta(days=offset)).weekday() in (5, 6)
        ]
        weekend_day_count = max(1, len(weekend_days_30d))

        user_bookings_by_cluster: Dict[Tuple[int, str], Dict[int, int]] = defaultdict(lambda: defaultdict(int))
        for bk in valid_bookings:
            bid_bk = bk.get("branch_id")
            sp_bk = bk.get("sport_name")
            uid_bk = int(bk.get("user_id") or 0)
            if bid_bk and sp_bk and uid_bk > 0:
                user_bookings_by_cluster[(int(bid_bk), str(sp_bk))][uid_bk] += 1

        cluster_keys: Set[Tuple[int, str]] = set(fields_by_branch_sport.keys()) | set(mm_count_by_cluster.keys())
        tournament_opportunity_clusters: List[Dict[str, Any]] = []
        for c_bid, c_sport in sorted(cluster_keys):
            if branch_id is not None and c_bid != int(branch_id):
                continue
            flist = fields_by_branch_sport.get((c_bid, c_sport)) or []
            fids_set = {f["id"] for f in flist}
            num_fields = len(flist)
            c_bname = (
                flist[0]["branch_name"]
                if flist
                else branch_name_by_id.get(c_bid, f"SPORTY Chi nhánh #{c_bid}")
            )
            prices = [float(f["price_per_hour"]) for f in flist if float(f.get("price_per_hour") or 0.0) > 0]
            avg_hr_price = round(sum(prices) / len(prices)) if prices else 0.0

            # Weekend tournament-suitable operating hours: 08:00-22:00 (14h/day)
            wk_cap_hours = max(1, max(1, num_fields) * 14 * weekend_day_count)
            wk_booked_hours = 0
            if fids_set:
                for bk in valid_bookings:
                    if bk["field_id"] not in fids_set:
                        continue
                    if d_30_ago <= bk["booking_date"] <= today and bk["booking_date"].weekday() in (5, 6):
                        wk_booked_hours += max(0, min(bk["end_hour"], 22) - max(bk["start_hour"], 8))
            wk_occ_pct = round((wk_booked_hours / wk_cap_hours) * 100.0, 1)
            wk_vac_pct = round(max(0.0, min(100.0, 100.0 - wk_occ_pct)), 1) if num_fields > 0 else 0.0

            u_counts = user_bookings_by_cluster.get((c_bid, c_sport)) or {}
            repeat_players_cnt = sum(1 for cnt in u_counts.values() if cnt >= 2)
            unique_players_cnt = len(u_counts)

            tournament_opportunity_clusters.append(
                {
                    "branch_id": c_bid,
                    "branch_name": c_bname,
                    "sport_type": c_sport,
                    "fields_count": num_fields,
                    "avg_hourly_price": avg_hr_price,
                    "matchmaking_posts_30d": int(mm_count_by_cluster.get((c_bid, c_sport), 0)),
                    "repeat_players_count": repeat_players_cnt,
                    "unique_players_count": unique_players_cnt,
                    "weekend_booked_hours_30d": wk_booked_hours,
                    "weekend_capacity_hours_30d": wk_cap_hours,
                    "weekend_vacancy_pct": wk_vac_pct,
                }
            )

        return {
            "today": today.isoformat(),
            "data_connected": any_db_connected,
            "supported_sports": supported_sports,
            "supported_branches": supported_branches,
            "active_fields": active_fields,
            "sport_to_branch_map": sport_to_branch_map,
            "occupancy_windows": occupancy_windows,
            "revenue_summary": revenue_summary,
            "sport_demand_ranking": sport_demand_ranking,
            "customer_segments": customer_segments,
            "upcoming_events": upcoming_events,
            "past_campaigns": past_campaigns,
            "facility_reviews": {
                "review_count": rev_count,
                "avg_rating": avg_rating,
            },
            "weather_by_branch": {
                str(k): {
                    "temperature_c": v.get("temperature_c"),
                    "rain_probability": v.get("rain_probability"),
                    "weather_condition": v.get("weather_condition"),
                }
                for k, v in weather_by_branch.items()
            },
            "matchmaking_posts_30d_total": len(all_mm_30d),
            "existing_active_tournaments": existing_active_tournaments,
            "tournament_opportunity_clusters": tournament_opportunity_clusters,
        }

    def _build_ai_data_driven_suggestions(
        self,
        signals: Dict[str, Any],
        branch_id: Optional[int] = None,
    ) -> List[Dict[str, Any]]:
        """
        Synthesizes DATA_DRIVEN ('AI đề xuất') suggestions strictly from non-empty real signals.
        NEVER invents fake branch names, fake occupancy %, fake customer counts, or fake revenue.
        """
        if not signals.get("data_connected"):
            return []

        supported_sports: List[str] = signals.get("supported_sports") or []
        supported_branches: List[Dict[str, Any]] = signals.get("supported_branches") or []
        if not supported_sports or not supported_branches:
            return []

        branch_lookup = {int(b["id"]): str(b["name"]) for b in supported_branches}
        default_bid = (
            int(branch_id)
            if (branch_id is not None and int(branch_id) in branch_lookup)
            else int(supported_branches[0]["id"])
        )
        default_bname = branch_lookup[default_bid]
        ai_cards: List[Dict[str, Any]] = []

        # -----------------------------------------------------------------
        # 1. LOW-OCCUPANCY TIME WINDOWS (< 30% real booked occupancy)
        # -----------------------------------------------------------------
        occ_windows: List[Dict[str, Any]] = signals.get("occupancy_windows") or []
        low_occ = [
            w
            for w in occ_windows
            if w["real_occupancy_30d_pct"] < 30.0
            and w["window"] in ("08:00-11:00", "11:00-14:00", "14:00-17:00")
            and w["sport_name"] in supported_sports
        ]
        # Prefer morning/early afternoon windows with highest field count (greatest revenue upside)
        low_occ.sort(
            key=lambda w: (
                w["real_occupancy_next3d_pct"],
                w["real_occupancy_30d_pct"],
                -w["fields_count"],
                0 if w["window"] == "08:00-11:00" else 1,
            )
        )

        used_occ_branches: Set[int] = set()
        for idx, win_item in enumerate(low_occ):
            if len(used_occ_branches) >= 2:
                break
            if win_item["branch_id"] in used_occ_branches and branch_id is None:
                continue
            used_occ_branches.add(win_item["branch_id"])

            bid = int(win_item["branch_id"])
            bname = str(win_item["branch_name"])
            bshort = _short_branch_tag(bname)
            sname = str(win_item["sport_name"])
            w_str = str(win_item["window"])
            w_label = str(win_item["window_label"])
            occ_30d = float(win_item["real_occupancy_30d_pct"])
            ml_occ = win_item.get("ml_predicted_occupancy_pct")
            bk_30d = int(win_item["booked_hours_30d"])
            cap_30d = int(win_item["capacity_hours_30d"])

            disc = 25 if occ_30d < 15.0 else 20
            occ_txt = f"{occ_30d:g}%"
            ml_note = f", dự báo ML hôm nay {ml_occ:.1f}%" if ml_occ is not None else ""
            evidence = (
                f"Số liệu thực tế tại {bname}: {bk_30d}/{cap_30d} giờ đặt sân {sname} khung {w_str} "
                f"trong 30 ngày qua (lấp đầy {occ_txt}{ml_note})"
            )

            prompt = format_structured_campaign_prompt(
                objective=f"Kích cầu lấp đầy khung giờ trống {w_label} ({w_str}) cho bộ môn {sname} đang có tỷ lệ đặt thực tế {occ_txt}",
                audience=f"Các đội {sname} tự do, sinh viên và nhân viên văn phòng khu vực {bshort}",
                sport_types=[sname],
                branch_name=bname,
                applicable_time_window=w_str,
                discount_percent=disc,
                bonus_perks=["Miễn phí nước uống"],
                duration_days=4,
                extra_context=evidence,
            )

            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": f"ai_low_occ_b{bid}_{_strip_accents_lower(sname).replace(' ', '_')}_{w_str[:2]}",
                        "icon": "📉" if idx == 0 else "⚡",
                        "label": f"Kích cầu {sname} {bshort} {w_label}",
                        "category": "DEMAND_BOOST",
                        "filter_tags": ["AI_SUGGESTED", "DEMAND_BOOST"],
                        "is_ai_suggested": True,
                        "metric_pill": f"Lấp đầy {occ_txt} • {w_str}",
                        "data_evidence": evidence,
                        "priority_score": 97 - idx * 3,
                        "prompt": prompt,
                        "branch_id": bid,
                        "branch_name": bname,
                        "sport_types": [sname],
                        "applicable_time_window": w_str,
                        "discount_percent": disc,
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": "emerald_stadium" if idx == 0 else "cyan_neon",
                        "duration_days": 4,
                    }
                )
            )

        # -----------------------------------------------------------------
        # 2. LOWEST-DEMAND SUPPORTED SPORT IN REAL DB
        # -----------------------------------------------------------------
        sport_ranking: List[Dict[str, Any]] = signals.get("sport_demand_ranking") or []
        if len(sport_ranking) >= 2:
            lowest = sport_ranking[0]
            highest = sport_ranking[-1]
            if lowest["bookings_count"] < highest["bookings_count"]:
                lsport = str(lowest["sport_name"])
                lbid = int(lowest["primary_branch_id"])
                lbname = str(lowest["primary_branch_name"])
                lbshort = _short_branch_tag(lbname)
                lcnt = int(lowest["bookings_count"])
                hcnt = int(highest["bookings_count"])
                hsport = str(highest["sport_name"])
                s_icon = SPORT_ICON_MAP.get(lsport, "🏆")

                evidence = (
                    f"Thống kê CSDL đặt sân: {lsport} tại {lbname} hiện ghi nhận {lcnt} đơn hợp lệ "
                    f"(thấp nhất hệ thống, so với {hsport} {hcnt} đơn)"
                )
                prompt = format_structured_campaign_prompt(
                    objective=f"Đẩy mạnh nhận diện và thu hút lượt đặt sân mới cho bộ môn {lsport} (hiện mới có {lcnt} đơn đặt thực tế)",
                    audience=f"Các câu lạc bộ {lsport} trẻ, học sinh sinh viên và người chơi giao lưu tại {lbshort}",
                    sport_types=[lsport],
                    branch_name=lbname,
                    applicable_time_window="14:00-17:00",
                    discount_percent=25,
                    bonus_perks=["Miễn phí nước uống", "Miễn phí thuê bóng/cầu"],
                    duration_days=5,
                    extra_context=evidence,
                )
                ai_cards.append(
                    _finalize_suggestion_item(
                        {
                            "id": f"ai_low_sport_{_strip_accents_lower(lsport).replace(' ', '_')}",
                            "icon": s_icon,
                            "label": f"Đẩy nhu cầu {lsport} {lbshort}",
                            "category": "DEMAND_BOOST",
                            "filter_tags": ["AI_SUGGESTED", "DEMAND_BOOST", "TOURNAMENT"],
                            "is_ai_suggested": True,
                            "metric_pill": f"{lcnt} đơn đặt • Ít đặt nhất",
                            "data_evidence": evidence,
                            "priority_score": 95,
                            "prompt": prompt,
                            "branch_id": lbid,
                            "branch_name": lbname,
                            "sport_types": [lsport],
                            "applicable_time_window": "14:00-17:00",
                            "discount_percent": 25,
                            "bonus_perks": ["Miễn phí nước uống", "Miễn phí thuê bóng/cầu"],
                            "poster_theme": "amber_night",
                            "duration_days": 5,
                        }
                    )
                )

        # -----------------------------------------------------------------
        # 3. CUSTOMER SEGMENTS: DORMANT (>=14d), NEW UNBOOKED & RETURNING
        # -----------------------------------------------------------------
        cust = signals.get("customer_segments") or {}
        dormant_cnt = int(cust.get("dormant_14d_customers_count") or 0)
        unbooked_cnt = int(cust.get("new_unbooked_customers_count") or 0)
        returning_cnt = int(cust.get("returning_customers_count") or 0)

        if dormant_cnt > 0:
            evidence = f"Phân tích lịch sử đặt sân: có {dormant_cnt} khách hàng đã từng đặt sân nhưng từ 14 ngày trở lên chưa đặt lại"
            prompt = format_structured_campaign_prompt(
                objective=f"Thu hút {dormant_cnt} khách hàng cũ đang tạm nghỉ từ 14 ngày trở lên quay lại đặt sân trong tuần này",
                audience=f"Nhóm {dormant_cnt} hội viên cũ đã có lịch sử đặt sân trên hệ thống SPORTY",
                sport_types=supported_sports[:2],
                branch_name=default_bname,
                applicable_time_window="06:00-22:00",
                discount_percent=25,
                bonus_perks=["Miễn phí nước uống"],
                duration_days=5,
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": "ai_cust_dormant_14d",
                        "icon": "🔄",
                        "label": f"Mời lại {dormant_cnt} khách vắng >=14 ngày",
                        "category": "CUSTOMER",
                        "filter_tags": ["AI_SUGGESTED", "CUSTOMER", "DEMAND_BOOST"],
                        "is_ai_suggested": True,
                        "metric_pill": f"{dormant_cnt} khách nghỉ >=14 ngày",
                        "data_evidence": evidence,
                        "priority_score": 93,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:2],
                        "applicable_time_window": "06:00-22:00",
                        "discount_percent": 25,
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": "cyan_neon",
                        "duration_days": 5,
                    }
                )
            )

        if unbooked_cnt > 0:
            reg_total = int(cust.get("registered_customers_count") or unbooked_cnt)
            evidence = (
                f"Dữ liệu tài khoản khách hàng: {unbooked_cnt}/{reg_total} hội viên đã đăng ký tài khoản "
                f"nhưng chưa phát sinh đơn đặt sân đầu tiên"
            )
            prompt = format_structured_campaign_prompt(
                objective=f"Kích hoạt đơn đặt sân đầu tiên cho {unbooked_cnt} tài khoản hội viên mới chưa từng đặt sân",
                audience=f"Nhóm {unbooked_cnt} khách hàng mới đã tạo tài khoản trên SPORTY",
                sport_types=supported_sports[:3],
                branch_name=default_bname,
                applicable_time_window="06:00-22:00",
                discount_percent=20,
                bonus_perks=["Miễn phí nước uống"],
                duration_days=7,
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": "ai_cust_new_unbooked",
                        "icon": "🆕",
                        "label": f"Mở hàng {unbooked_cnt} khách mới chưa đặt",
                        "category": "CUSTOMER",
                        "filter_tags": ["AI_SUGGESTED", "CUSTOMER"],
                        "is_ai_suggested": True,
                        "metric_pill": f"{unbooked_cnt}/{reg_total} khách chưa đặt đơn đầu",
                        "data_evidence": evidence,
                        "priority_score": 91,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:3],
                        "applicable_time_window": "06:00-22:00",
                        "discount_percent": 20,
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": "emerald_stadium",
                        "duration_days": 7,
                    }
                )
            )
        elif returning_cnt > 0:
            evidence = f"Ghi nhận {returning_cnt} khách hàng thân thiết đặt lặp lại từ 2 đơn trở lên trên hệ thống"
            prompt = format_structured_campaign_prompt(
                objective=f"Tri ân và giữ chân {returning_cnt} khách hàng thân thiết đặt sân nhiều lần",
                audience=f"Nhóm {returning_cnt} khách hàng quen thuộc đặt từ 2 đơn trở lên",
                sport_types=supported_sports[:2],
                branch_name=default_bname,
                applicable_time_window="18:00-22:00",
                discount_percent=20,
                bonus_perks=["Miễn phí nước uống", "Tặng trà đá ca sân"],
                duration_days=7,
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": "ai_cust_returning_vip",
                        "icon": "💎",
                        "label": f"Tri ân {returning_cnt} khách đặt thường xuyên",
                        "category": "CUSTOMER",
                        "filter_tags": ["AI_SUGGESTED", "CUSTOMER"],
                        "is_ai_suggested": True,
                        "metric_pill": f"{returning_cnt} khách đặt >=2 đơn",
                        "data_evidence": evidence,
                        "priority_score": 89,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:2],
                        "applicable_time_window": "18:00-22:00",
                        "discount_percent": 20,
                        "bonus_perks": ["Miễn phí nước uống", "Tặng trà đá ca sân"],
                        "poster_theme": "midnight_glass",
                        "duration_days": 7,
                    }
                )
            )

        # -----------------------------------------------------------------
        # 4. REVENUE PACE & PAST CAMPAIGN ACTIVATION INSIGHT
        # -----------------------------------------------------------------
        rev = signals.get("revenue_summary") or {}
        past = signals.get("past_campaigns") or {}
        month_bks = int(rev.get("month_bookings") or 0)
        month_rev = float(rev.get("month_revenue") or 0.0)
        last7_bks = int(rev.get("last_7d_bookings") or 0)
        last7_rev = float(rev.get("last_7d_revenue") or 0.0)
        synced_camps = int(past.get("ai_campaigns_synced") or 0)
        draft_camps = int(past.get("ai_campaigns_draft") or 0)

        if month_bks > 0 and last7_bks == 0:
            month_rev_txt = _format_vnd_safe(month_rev)
            draft_note = (
                f"; hiện có {draft_camps} bản nháp AI chưa phát hành" if (draft_camps > 0 and synced_camps == 0) else ""
            )
            evidence = (
                f"Doanh thu tháng hiện tại đạt {month_rev_txt} ({month_bks} đơn hợp lệ), "
                f"tuy nhiên 7 ngày gần nhất chưa phát sinh đơn mới{draft_note}"
            )
            prompt = format_structured_campaign_prompt(
                objective=f"Tăng tốc đơn đặt sân tuần này sau khi 7 ngày qua chưa phát sinh đơn mới (lũy kế tháng đạt {month_bks} đơn - {month_rev_txt})",
                audience="Cộng đồng đội thể thao đặt sân trực tuyến săn ưu đãi ngắn hạn trong tuần",
                sport_types=supported_sports[:2],
                branch_name=default_bname,
                applicable_time_window="08:00-11:00",
                discount_percent=25,
                bonus_perks=["Miễn phí nước uống"],
                duration_days=3,
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": "ai_revenue_weekly_boost",
                        "icon": "🔥",
                        "label": "Tăng tốc đơn đặt sân tuần này",
                        "category": "DEMAND_BOOST",
                        "filter_tags": ["AI_SUGGESTED", "DEMAND_BOOST"],
                        "is_ai_suggested": True,
                        "metric_pill": f"7 ngày: {last7_bks} đơn • Tháng: {month_bks} đơn",
                        "data_evidence": evidence,
                        "priority_score": 92,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:2],
                        "applicable_time_window": "08:00-11:00",
                        "discount_percent": 25,
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": "emerald_stadium",
                        "duration_days": 3,
                    }
                )
            )
        elif last7_bks > 0 and last7_rev > 0:
            rev7_txt = _format_vnd_safe(last7_rev)
            evidence = f"7 ngày gần nhất ghi nhận {last7_bks} đơn đặt sân ({rev7_txt})"
            prompt = format_structured_campaign_prompt(
                objective=f"Duy trì đà tăng trưởng đơn đặt sân tuần này (7 ngày qua đạt {last7_bks} đơn - {rev7_txt})",
                audience="Khách hàng đặt lịch theo nhóm và đội thể thao phong trào trên SPORTY",
                sport_types=supported_sports[:2],
                branch_name=default_bname,
                applicable_time_window="14:00-17:00",
                discount_percent=20,
                bonus_perks=["Miễn phí nước uống"],
                duration_days=4,
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": "ai_revenue_momentum",
                        "icon": "📈",
                        "label": "Đẩy cao điểm doanh thu tuần",
                        "category": "DEMAND_BOOST",
                        "filter_tags": ["AI_SUGGESTED", "DEMAND_BOOST"],
                        "is_ai_suggested": True,
                        "metric_pill": f"7 ngày: {last7_bks} đơn • {rev7_txt}",
                        "data_evidence": evidence,
                        "priority_score": 88,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:2],
                        "applicable_time_window": "14:00-17:00",
                        "discount_percent": 20,
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": "emerald_stadium",
                        "duration_days": 4,
                    }
                )
            )

        # -----------------------------------------------------------------
        # 5. UPCOMING HOLIDAY / SEASONAL EVENT WITHIN 45 DAYS
        # -----------------------------------------------------------------
        upcoming: List[Dict[str, Any]] = signals.get("upcoming_events") or []
        # Prefer major holiday/seasonal event first, or weekend if no holiday in range
        major_events = [e for e in upcoming if e["slug"] != "upcoming_weekend"]
        chosen_events = major_events[:2] if major_events else upcoming[:1]
        for ev_idx, ev in enumerate(chosen_events):
            days_left = int(ev["days_until"])
            event_day = format_booking_date(ev["event_date"])
            countdown_txt = "Hôm nay" if days_left == 0 else ("Ngày mai" if days_left == 1 else f"Còn {days_left} ngày")
            evidence = f"Lịch sự kiện thực tế: {ev['title']} diễn ra ngày {event_day} ({countdown_txt.lower()})"
            prompt = format_structured_campaign_prompt(
                objective=f"Đón đầu nhu cầu đặt sân dịp {ev['title']} ({countdown_txt.lower()}) với gói ưu đãi đặt lịch sớm",
                audience="Các đội thể thao phong trào, nhóm bạn bè và câu lạc bộ đặt lịch giao hữu dịp sự kiện",
                sport_types=supported_sports[:3],
                branch_name=default_bname,
                applicable_time_window="06:00-22:00",
                discount_percent=int(ev["discount_percent"]),
                bonus_perks=["Miễn phí nước uống"],
                duration_days=int(ev["duration_days"]),
                extra_context=evidence,
            )
            ai_cards.append(
                _finalize_suggestion_item(
                    {
                        "id": f"ai_event_{ev['slug']}",
                        "icon": ev["icon"],
                        "label": ev["title"],
                        "category": ev["category"],
                        "filter_tags": ["AI_SUGGESTED"] + list(ev["filter_tags"]),
                        "is_ai_suggested": True,
                        "metric_pill": countdown_txt,
                        "data_evidence": evidence,
                        "priority_score": 94 - ev_idx * 4,
                        "prompt": prompt,
                        "branch_id": default_bid,
                        "branch_name": default_bname,
                        "sport_types": supported_sports[:3],
                        "applicable_time_window": "06:00-22:00",
                        "discount_percent": int(ev["discount_percent"]),
                        "bonus_perks": ["Miễn phí nước uống"],
                        "poster_theme": ev["poster_theme"],
                        "duration_days": int(ev["duration_days"]),
                    }
                )
            )

        return ai_cards

    def generate_tournament_recommendations(
        self,
        signals: Optional[Dict[str, Any]] = None,
        *,
        branch_id: Optional[int] = None,
        min_matches: Optional[int] = None,
        min_weekend_vacancy: Optional[float] = None,
        min_repeat_players: Optional[int] = None,
        synthetic_clusters: Optional[List[Dict[str, Any]]] = None,
        existing_active_tournaments: Optional[List[Dict[str, Any]]] = None,
        max_recommendations: int = 4,
    ) -> List[Dict[str, Any]]:
        """Delegates to module-level `generate_tournament_recommendations(...)`."""
        return generate_tournament_recommendations(
            signals=signals,
            branch_id=branch_id,
            min_matches=min_matches,
            min_weekend_vacancy=min_weekend_vacancy,
            min_repeat_players=min_repeat_players,
            synthetic_clusters=synthetic_clusters,
            existing_active_tournaments=existing_active_tournaments,
            max_recommendations=max_recommendations,
        )

    async def get_quick_suggestions(
        self,
        branch_id: Optional[int] = None,
        refresh_seed: Optional[str] = None,
        admin_ctx: Optional[Dict[str, Any]] = None,
        override_supported_sports: Optional[List[str]] = None,
        min_matches: Optional[int] = None,
        min_weekend_vacancy: Optional[float] = None,
        min_repeat_players: Optional[int] = None,
        synthetic_clusters: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """
        Main entry point for `GET /api/ai/marketing/quick-suggestions`.
        Combines real DB-driven `AI_SUGGESTED` items (including AI Tournament Recommendations)
        with the complete 23-template catalog (filtered dynamically by `supported_sports`)
        and applies smart `refresh_seed` rotation.
        """
        signals = await self._collect_real_business_signals(branch_id=branch_id)

        if override_supported_sports is not None:
            eff_sports = [normalize_sport_name(s) for s in override_supported_sports if normalize_sport_name(s)]
        else:
            eff_sports = signals.get("supported_sports") or ["Bóng đá", "Cầu lông", "Tennis", "Bóng rổ"]

        eff_branches = signals.get("supported_branches") or [
            {"id": 1, "name": "SPORTY Quận 1"},
            {"id": 2, "name": "SPORTY Quận 7"},
            {"id": 3, "name": "SPORTY Thủ Đức"},
        ]

        selected_bname: Optional[str] = None
        if branch_id is not None:
            for b in eff_branches:
                if int(b["id"]) == int(branch_id):
                    selected_bname = str(b["name"])
                    break

        ai_suggestions = self._build_ai_data_driven_suggestions(signals, branch_id=branch_id)
        tournament_suggestion_items = self.generate_tournament_recommendations(
            signals=signals,
            branch_id=branch_id,
            min_matches=min_matches,
            min_weekend_vacancy=min_weekend_vacancy,
            min_repeat_players=min_repeat_players,
            synthetic_clusters=synthetic_clusters,
        )

        # Filter AI suggestions by eff_sports when override_supported_sports was supplied
        eff_sports_set = set(eff_sports)
        if override_supported_sports is not None:
            tournament_suggestion_items = [
                item
                for item in tournament_suggestion_items
                if any(sp in eff_sports_set for sp in item.get("sport_types", []))
            ]
        ai_suggestions = [
            item
            for item in ai_suggestions
            if any(sp in eff_sports_set for sp in item.get("sport_types", []))
        ]
        for item in ai_suggestions:
            item["sport_types"] = [sp for sp in item["sport_types"] if sp in eff_sports_set] or eff_sports[:1]

        # Prepend high-priority tournament recommendations into ai_suggestions (deduped by id)
        existing_ai_ids = {item["id"] for item in tournament_suggestion_items}
        merged_ai_suggestions = list(tournament_suggestion_items) + [
            item for item in ai_suggestions if item["id"] not in existing_ai_ids
        ]

        tournament_recommendations: List[Dict[str, Any]] = [
            {
                **dict(item["recommended_tournament"]),
                "id": item["id"],
                "label": item["label"],
                "full_label": item["full_label"],
                "priority_score": item["priority_score"],
                "metric_pill": item["metric_pill"],
                "data_evidence": item["data_evidence"],
            }
            for item in tournament_suggestion_items
            if isinstance(item.get("recommended_tournament"), dict)
        ]

        static_suggestions = build_static_templates(
            supported_sports=eff_sports,
            branch_id=branch_id,
            branch_name=selected_bname,
            supported_branches=eff_branches,
            sport_to_branch_map=signals.get("sport_to_branch_map"),
        )

        combined = apply_refresh_rotation(
            items=merged_ai_suggestions + static_suggestions,
            refresh_seed=refresh_seed,
            default_visible_count=6,
        )

        summary = {
            "reference_date": signals["today"],
            "active_fields_count": len(signals.get("active_fields") or []),
            "revenue": signals.get("revenue_summary") or {},
            "lowest_demand_sport": (signals.get("sport_demand_ranking") or [None])[0],
            "sport_demand_ranking": signals.get("sport_demand_ranking") or [],
            "customer_segments": signals.get("customer_segments") or {},
            "upcoming_events": (signals.get("upcoming_events") or [])[:4],
            "past_campaigns": signals.get("past_campaigns") or {},
            "facility_reviews": signals.get("facility_reviews") or {},
            "low_occupancy_windows_top": sorted(
                signals.get("occupancy_windows") or [],
                key=lambda w: w["real_occupancy_30d_pct"],
            )[:6],
            "matchmaking_posts_30d_total": int(signals.get("matchmaking_posts_30d_total") or 0),
            "existing_active_tournaments_count": len(signals.get("existing_active_tournaments") or []),
            "tournament_recommendations_count": len(tournament_recommendations),
            "ai_suggested_count": len(merged_ai_suggestions),
            "static_template_count": len(static_suggestions),
        }

        return {
            "success": True,
            "generated_at": datetime.datetime.now().isoformat(timespec="seconds"),
            "data_connected": bool(signals.get("data_connected")),
            "branch_filter_id": int(branch_id) if branch_id is not None else None,
            "refresh_seed": str(refresh_seed) if refresh_seed else None,
            "supported_sports": eff_sports,
            "supported_branches": eff_branches,
            "business_signals_summary": summary,
            "default_visible_count": 6,
            "total_count": len(combined),
            "tournament_recommendations": tournament_recommendations,
            "suggestions": combined,
        }


quick_suggestions_engine = QuickSuggestionsEngine()
