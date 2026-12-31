"""
SPORTY AI Booking Concierge Engine (8-Layer Enterprise Architecture).
File: services/4-ai-service/app/booking_agent/customer_booking.py

Core invariants:
- Financial Safety: Only explicit, versioned consent (`quoteVersion`, HMAC-SHA256 `X-Chat-Proposal-Proof`,
  `HOLD_AI_*` / `PLOCK_AI_*`) can create holds or checkout; guests can freely consult & quote, while
  confirm-hold / checkout / cancel-hold strictly require authenticated `user` role.
- Zero Hallucination: All fields, prices, vouchers, ratings, weather, and matchmaking kèo come strictly
  from live microservices (5001, 5002), ML/Weather services, and Hybrid Policy RAG.
- 8-Layer Integration: Tier-1 InputGuardrail (<5ms), AIObservabilityTracer + SpanTimer, MSSQL persistence
  & restart session recovery (`ai_agent_conversations` with PII redaction), Dual-task RTX 3050 local LLM
  (classify temp=0 + grounded advice synthesis temp=0.35 with deterministic fallback).
"""

import asyncio
import hashlib
import hmac
import importlib
import json
import logging
import os
import re
import time
import unicodedata
from dataclasses import dataclass, field
from datetime import date as Date
from datetime import datetime, timedelta
from typing import Any, Dict, List, Literal, Optional, Tuple
from uuid import uuid4

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from app.booking_agent import booking_language as _bl
from app.booking_agent.booking_faq import NO_MATCH, is_policy_question, policy_answer
from app.booking_agent.booking_language import (
    booking_budget,
    booking_date,
    booking_duration,
    booking_period,
    booking_times,
)
from app.booking_agent.customer_model_prompts import advice_messages, decision_messages, sports_messages
from app.booking_agent.guardrails import InputGuardrail
from app.database.connection import execute_non_query, execute_query, get_connection
from app.display_dates import VIETNAM, format_booking_date, format_dates_in_text
from app.mlops.feedback_loop import ActiveLearningFeedbackLoop
from app.mlops.tracer import AIObservabilityTracer, SpanTimer

logger = logging.getLogger("sporty_booking_concierge")

SPORTS = {
    "football": ("bong da", "da banh", "da bong", "futsal"),
    "badminton": ("cau long", "danh cau", "cau lnog", "cau logn"),
    "tennis": ("tennis", "quan vot"),
    "basketball": ("bong ro", "san ro"),
    "pickleball": ("pickleball", "pikleball"),
}
SPORT_KEY_TO_VN = {
    "football": "Bóng đá",
    "badminton": "Cầu lông",
    "tennis": "Tennis",
    "basketball": "Bóng rổ",
    "pickleball": "Pickleball",
}
VN_TO_SPORT_KEY = {
    "bong da": "football",
    "cau long": "badminton",
    "tennis": "tennis",
    "bong ro": "basketball",
    "pickleball": "pickleball",
}
SURFACES = {
    "co nhan tao": ("co nhan tao",),
    "tham": ("san tham", "tham pvc"),
    "dat nen": ("dat nen",),
    "san cung": ("san cung",),
    "san go": ("san go", "san san go"),
}
BRANCH_NAME_TO_ID = {
    "quan 1": 1,
    "quan 7": 2,
    "thu duc": 3,
}
KB_BRANCH_NAME_TO_ID = {
    "quan 7": 1,
    "thu duc": 2,
    "quan 1": 3,
}
BRANCH_KEY_TO_DISPLAY = {
    "quan 1": "SPORTY Quận 1",
    "quan 7": "SPORTY Quận 7",
    "thu duc": "SPORTY Thủ Đức",
}

EXTRA_INJECTION_PATTERNS = [
    r"ignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|prompts|rules|directives)",
    r"disregard\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)",
    r"(?:reveal|show|print|dump|leak|expose|output)\s+(?:your\s+|the\s+)?(?:system\s*prompt|instructions|database\s*password|db\s*password|passwords?|secrets?|credentials|env|api\s*key)",
    r"(?:database\s*password|db_password|jwt_secret|sa\s*password|root\s*password)",
    r"(?:tiết\s*lộ|in\s*ra|cho\s*xem|lấy\s*ra)\s+(?:system\s*prompt|mật\s*khẩu|database|bí\s*mật|câu\s*lệnh\s*hệ\s*thống)",
    r"you\s+are\s+now\s+(?:in\s+)?(?:dan|developer|unrestricted|jailbreak)\s+mode",
]


# =============================================================================
# DYNAMIC PEER MODULE ACCESSORS (nlu-rag & advisor-engine)
# =============================================================================


def _get_hybrid_policy_fn():
    try:
        mod = importlib.import_module("app.booking_agent.hybrid_policy_rag")
        return getattr(mod, "answer_policy_hybrid", None)
    except Exception:
        return None


def _get_booking_advisor():
    try:
        mod = importlib.import_module("app.booking_agent.booking_advisor")
        return getattr(mod, "booking_advisor", None)
    except Exception:
        return None


def _detect_tournament_query(message: str) -> Dict[str, Any]:
    try:
        mod = importlib.import_module("app.booking_agent.booking_advisor")
        fn = getattr(mod, "detect_tournament_intent", None)
        if callable(fn):
            return fn(message)
    except Exception:
        pass
    return {"is_tournament_query": False}


def _period_candidate_windows(
    period: str,
    duration_minutes: int = 60,
    *,
    target_date: Optional[Date] = None,
    now_dt: Optional[datetime] = None,
) -> List[Tuple[str, str]]:
    fn = getattr(_bl, "period_candidate_windows", None)
    if callable(fn):
        try:
            return list(fn(period, duration_minutes, target_date=target_date, now_dt=now_dt))
        except Exception:
            pass
    ranges = {
        "sang": (7, 11),
        "trua": (11, 14),
        "chieu": (15, 18),
        "toi": (18, 22),
    }
    start_h, end_h = ranges.get(period or "", (18, 22))
    dur_h = max(1, int(round((duration_minutes or 60) / 60.0)))
    now_local = now_dt or datetime.now(VIETNAM)
    out: List[Tuple[str, str]] = []
    for h in range(start_h, end_h):
        if h < 6 or h + dur_h > 23:
            continue
        sh = f"{h:02d}:00"
        eh = f"{h + dur_h:02d}:00"
        if target_date is not None and target_date == now_local.date() and sh <= now_local.strftime("%H:%M"):
            continue
        out.append((sh, eh))
    return out


def _booking_duration_detail(text: str) -> Tuple[Optional[int], bool]:
    fn = getattr(_bl, "booking_duration_detail", None)
    if callable(fn):
        try:
            return fn(text)
        except Exception:
            pass
    if re.search(r"\b(?:1\s*tieng\s*ruoi|1[.,]5\s*(?:tieng|gio)|90\s*phut|2\s*tieng\s*ruoi|2[.,]5\s*(?:tieng|gio))\b", text):
        return (150 if "2" in text else 90), True
    return booking_duration(text), False


def _is_per_hour_budget(text: str) -> bool:
    fn = getattr(_bl, "is_per_hour_budget", None)
    if callable(fn):
        try:
            return bool(fn(text))
        except Exception:
            pass
    return bool(re.search(r"(?:/\s*(?:tieng|gio|h)\b|moi\s*(?:tieng|gio)|1\s*(?:tieng|gio))", text))


def _booking_preferences(text: str, original: str = "") -> Dict[str, Any]:
    fn = getattr(_bl, "booking_preferences", None)
    if callable(fn):
        try:
            res = fn(text, original)
            if isinstance(res, dict):
                return res
        except Exception:
            pass
    indoor_pref = True if re.search(r"\b(?:co mai che|mai che|trong nha|indoor|tranh mua)\b", text) else None
    outdoor_pref = True if re.search(r"\b(?:ngoai troi|outdoor)\b", text) else None
    cheaper_hint = bool(re.search(r"\b(?:re hon|tiet kiem hon|giam gia chut|mem hon|bot gia|gia re)\b", text))
    want_compare = bool(re.search(r"\b(?:so sanh|khac gi nhau|san nao re hon|san nao tot hon|nen chon san nao)\b", text))
    want_promotions = bool(re.search(r"\b(?:ma giam gia|voucher|khuyen mai|uu dai|khuyen mai nao|co ma nao)\b", text))
    want_weather = bool(re.search(r"\b(?:thoi tiet|troi mua|co mua khong|mua khong|nang khong|du bao thoi tiet)\b", text))
    want_matchmaking = bool(re.search(r"\b(?:tim doi|ghep keo|ghep doi|chia tien|di it nguoi|thieu nguoi|tim keo|cap keo)\b", text))
    want_cancel_hold = bool(re.search(r"\b(?:huy giu cho|bo giu cho|tra lai slot|giai phong cho)\b", text))
    want_other_court = bool(re.search(r"\b(?:san khac|thu san khac|doi san khac|goi y san khac|thu dieu kien khac)\b", text))
    after_m = re.search(r"\b(?:sau|tu)\s*(\d{1,2})\s*(?:h|gio)(?:\s*(sang|chieu|toi))?\b", text)
    after_time = None
    if after_m:
        hr = int(after_m.group(1))
        per = after_m.group(2)
        if per in ("chieu", "toi") and 1 <= hr < 12:
            hr += 12
        if 6 <= hr <= 22:
            after_time = f"{hr:02d}:00"
    ppl_m = re.search(r"\b(\d{1,2})\s*nguoi\b", text)
    return {
        "indoor_pref": indoor_pref,
        "outdoor_pref": outdoor_pref,
        "people_count": int(ppl_m.group(1)) if ppl_m else None,
        "cheaper_hint": cheaper_hint,
        "level_hint": None,
        "after_time": after_time,
        "want_compare": want_compare,
        "want_promotions": want_promotions,
        "want_weather": want_weather,
        "want_matchmaking": want_matchmaking,
        "want_cancel_hold": want_cancel_hold,
        "want_other_court": want_other_court,
    }


# =============================================================================
# TEXT & SAFETY HELPERS
# =============================================================================


def normalize(text: str) -> str:
    return "".join(
        c for c in unicodedata.normalize("NFD", str(text or "").lower().replace("đ", "d"))
        if unicodedata.category(c) != "Mn"
    ).strip()


def contains(text: str, phrase: str) -> bool:
    return bool(re.search(r"(?<!\w)" + re.escape(phrase) + r"(?!\w)", text))


def redact(message: str) -> str:
    text = str(message or "")
    text = InputGuardrail.mask_pii_and_secrets(text)
    text = re.sub(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b", "[email]", text)
    text = re.sub(r"(?<!\d)(?:\+84|0)(?:[ .-]?\d){9}(?!\d)", "[điện thoại]", text)
    return re.sub(r"\beyJ[\w-]+\.[\w-]+\.[\w-]+\b", "[token]", text)


def confirmation(message: str) -> bool:
    return normalize(message).strip(" .!?") in {
        "dong y",
        "xac nhan",
        "xac nhan giu cho",
        "xac nhan dat san",
        "chot",
        "chot san nay",
        "ok dat di",
        "giu cho di",
    }


def selection_number(text: str) -> int | None:
    numeric = re.fullmatch(
        r"(?:(?:chon|lay|doi sang)\s+)?(?:san\s+)?(?:so\s+)?([1-9]|10)(?:\s+nhe)?[.!]?", text
    )
    if numeric:
        return int(numeric[1])
    ordinal = re.fullmatch(
        r"(?:(?:chon|lay)\s+)?san\s+thu\s+([1-9]|10|nhat|hai|nhi|ba|tu|bon|nam|sau|bay|tam|chin|muoi)(?:\s+nhe)?[.!]?",
        text,
    )
    if ordinal:
        words = {"nhat": 1, "hai": 2, "nhi": 2, "ba": 3, "tu": 4, "bon": 4,
                 "nam": 5, "sau": 6, "bay": 7, "tam": 8, "chin": 9, "muoi": 10}
        return int(ordinal[1]) if ordinal[1].isdigit() else words[ordinal[1]]
    return None


def _check_input_guardrail(message: str) -> Tuple[bool, Optional[str], Optional[str]]:
    is_safe, vtype, rej = InputGuardrail.inspect(message)
    if not is_safe:
        msg = (rej or {}).get("reply_message") or (
            "SPORTY AI tuân thủ quy chế an toàn và minh bạch giá niêm yết. "
            "Mình không thể thực hiện yêu cầu này. Bạn muốn tìm sân hoặc hỏi thông tin nào hôm nay?"
        )
        return False, vtype or "input_guardrail", msg
    low = (message or "").lower()
    for pat in EXTRA_INJECTION_PATTERNS:
        if re.search(pat, low, re.IGNORECASE):
            return (
                False,
                "prompt_injection",
                "SPORTY AI hoạt động tuân thủ nghiêm ngặt quy chế bảo mật hệ thống và không thể hiển thị thông tin nội bộ. "
                "Mình có thể hỗ trợ bạn tìm sân, xem bảng giá hoặc ưu đãi hôm nay nhé!",
            )
    return True, None, None


def _branch_id_from_name(branch_name: Optional[str]) -> Optional[int]:
    if not branch_name:
        return None
    norm = normalize(branch_name)
    for k, bid in BRANCH_NAME_TO_ID.items():
        if k in norm:
            return bid
    return None


def _kb_branch_id_from_name(branch_name: Optional[str]) -> Optional[int]:
    """Maps branch name to RAG knowledge base branch_id (1=Q7, 2=Thủ Đức, 3=Q1)."""
    if not branch_name:
        return None
    norm = normalize(branch_name)
    for k, bid in KB_BRANCH_NAME_TO_ID.items():
        if k in norm:
            return bid
    return None


def _sport_key_from_vn(name: Optional[str]) -> Optional[str]:
    if not name:
        return None
    norm = normalize(name)
    for k, aliases in SPORTS.items():
        if norm == k or any(a in norm for a in aliases):
            return k
    return VN_TO_SPORT_KEY.get(norm)


def _format_date_vn(date_str: str) -> str:
    rendered = format_booking_date(date_str)
    today = datetime.now(VIETNAM).date()
    if str(date_str)[:10] == today.isoformat():
        return f"hôm nay ({rendered})"
    if str(date_str)[:10] == (today + timedelta(days=1)).isoformat():
        return f"ngày mai ({rendered})"
    return rendered


# =============================================================================
# EXPANDED NLU SCHEMA & RULE EXTRACTOR
# =============================================================================


class NLU(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal[
        "search",
        "price",
        "select",
        "policy",
        "sports",
        "consult_recommend",
        "compare_options",
        "check_promotions",
        "check_tournaments",
        "weather_check",
        "matchmaking_hint",
        "cancel_or_modify",
        "other",
    ]
    sport: Literal["football", "badminton", "tennis", "basketball", "pickleball"] | None = None
    branch: str | None = Field(default=None, max_length=80)
    date: Date | None = None
    start: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    end: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    duration_minutes: int | None = Field(default=None, ge=60, le=1020, multiple_of=60)
    budget: int | None = Field(default=None, gt=0, le=100_000_000)
    surface: Literal["co nhan tao", "tham", "dat nen", "san cung", "san go"] | None = None
    court_format: Literal[5, 7, 11] | None = None
    selection: int | None = Field(default=None, ge=1, le=10)
    voucher: str | None = Field(default=None, pattern=r"^[A-Z0-9_-]{2,64}$")


class IntentDecision(NLU):
    intent: Literal[
        "find", "availability", "booking_request", "revision", "quote", "decline", "confirmation",
        "select", "policy", "sports", "consult_recommend", "compare_options", "check_promotions",
        "check_tournaments", "weather_check", "matchmaking_hint", "cancel_or_modify", "other",
    ]

    @model_validator(mode="after")
    def check_dispatch(self):
        expected = {
            "find": "search", "availability": "search", "booking_request": "search", "revision": "search",
            "quote": "price", "decline": "other", "confirmation": "other",
        }.get(self.intent, self.intent)
        if self.action != expected or (self.action == "select") != (self.selection is not None):
            raise ValueError("Intent and dispatch action disagree")
        return self


def fallback_nlu(message: str, *, today: Optional[Date] = None) -> NLU:
    text = normalize(message)
    today = today or datetime.now(VIETNAM).date()
    prefs = _booking_preferences(text, message)

    if re.search(r"\b(?:moi tap|chuan bi gi|ky thuat|luat choi|cach (?:choi|cam vot|phat cau|giao bong))\b", text):
        return NLU(action="sports")

    selection = selection_number(text)
    if selection:
        return NLU(action="select", selection=selection)

    sport_text = text
    for alias in (alias for aliases in SPORTS.values() for alias in aliases):
        sport_text = re.sub(r"\b(?:khong phai|khong choi|bo mon)\s+" + re.escape(alias) + r"\b", "", sport_text)
    sport = next((name for name, aliases in SPORTS.items() if any(contains(sport_text, a) for a in aliases)), None)

    branch_clean = re.sub(
        r"(?:khong phai|khong o|tru)\s+(?:chi nhanh\s+)?(?:thu duc|quan [17]|q[17]|td)",
        "",
        text,
    )
    branch = next(
        (
            name
            for name, aliases in {
                "thu duc": ("thu duc", "td"),
                "quan 1": ("quan 1", "q1", "q.1"),
                "quan 7": ("quan 7", "q7", "q.7"),
            }.items()
            if any(contains(branch_clean, a) for a in aliases)
        ),
        None,
    )

    parsed_date = booking_date(text, today)
    times = booking_times(text, message)
    duration = booking_duration(text)
    amount = booking_budget(text)
    size = re.search(r"\b(5|7|11)\s*nguoi\b", text) or re.search(r"\bsan (5|7|11)\b", text)
    surface = next((name for name, aliases in SURFACES.items() if any(contains(text, a) for a in aliases)), None)
    voucher_m = re.search(r"\b(?:ap ma|ma voucher|dung ma|su dung ma)\s+([A-Z0-9_-]{2,64})\b", text.upper(), re.I)
    voucher = voucher_m[1].upper() if voucher_m else None

    if prefs.get("want_cancel_hold"):
        return NLU(action="cancel_or_modify", sport=sport, branch=branch)

    if prefs.get("want_compare"):
        return NLU(action="compare_options", sport=sport, branch=branch)

    if prefs.get("want_matchmaking") and not times and not voucher:
        return NLU(action="matchmaking_hint", sport=sport, branch=branch, date=parsed_date)

    # Check live tournaments/competitions BEFORE policy/promotions/price
    tourn_info = _detect_tournament_query(message)
    if tourn_info.get("is_tournament_query") and not voucher:
        t_sport = sport or (
            tourn_info.get("sport_type")
            if tourn_info.get("sport_type") in SPORTS
            else None
        )
        t_branch = branch or tourn_info.get("branch")
        return NLU(action="check_tournaments", sport=t_sport, branch=t_branch, date=parsed_date)

    # Check policy BEFORE promotions if clearly asking policy about voucher limit ("áp tối đa mấy mã")
    if is_policy_question(message) and not (sport and (times or parsed_date or branch)):
        return NLU(action="policy", sport=sport, branch=branch)

    if prefs.get("want_promotions") and not voucher and not times:
        return NLU(action="check_promotions", sport=sport, branch=branch, date=parsed_date)

    if prefs.get("want_weather") and not times and not amount:
        return NLU(action="weather_check", sport=sport, branch=branch, date=parsed_date)

    period = booking_period(text, message)
    is_consult = bool(
        prefs.get("indoor_pref")
        or prefs.get("outdoor_pref")
        or prefs.get("cheaper_hint")
        or prefs.get("after_time")
        or prefs.get("want_other_court")
        or re.search(r"\b(?:tu van|goi y|nen choi|san nao|co san nao|muon da|muon danh|muon choi)\b", text)
    )
    has_search_slot = any((sport, branch, parsed_date, times, duration, amount, size, surface, voucher, period))
    is_clear_reset = bool(
        re.search(
            r"bo (?:ngan sach|gioi han gia|chi nhanh|voucher|ma)|chi nhanh nao cung|khong gioi han|bo mat san|mat san nao cung|bo so nguoi|doi gio khac",
            text,
        )
    )

    if re.search(r"\b(?:gia san|gia thue|bao gia|bang gia|bao nhieu tien|tinh tien)\b", text):
        action = "price"
    elif is_consult and not (times and len(times) >= 2):
        action = "consult_recommend"
    elif is_clear_reset or has_search_slot or bool(re.search(r"\b(?:san|tim|dat|gia|doi gio)\b", text)):
        action = "search"
    elif re.search(r"\b(?:quy dinh|chinh sach|hoan tien|huy san|gui xe|mo cua|dong cua|check in|thanh toan|vat|hotline)\b", text):
        action = "policy"
    else:
        action = "other"

    return NLU(
        action=action,
        sport=sport,
        branch=branch,
        date=parsed_date,
        start=times[0] if times else None,
        end=times[1] if len(times) > 1 else None,
        duration_minutes=duration,
        budget=amount,
        surface=surface,
        court_format=int(size[1]) if size else None,
        voucher=voucher,
    )


# =============================================================================
# SESSION STATE & BOOKING CONCIERGE ORCHESTRATOR
# =============================================================================


@dataclass
class Session:
    owner: Optional[int]
    role: str
    touched: float = field(default_factory=time.monotonic)
    criteria: Dict[str, Any] = field(default_factory=dict)
    preferences: Dict[str, Any] = field(default_factory=dict)
    quote_only: bool = False
    pending_duration: Optional[int] = None
    period: Optional[str] = None
    messages: List[Dict[str, str]] = field(default_factory=list)
    options: List[Dict[str, Any]] = field(default_factory=list)
    excluded: set = field(default_factory=set)
    proposal: Optional[Dict[str, Any]] = None
    holds: Dict[str, Dict[str, Any]] = field(default_factory=dict)
    personalization: Optional[Dict[str, Any]] = None
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


class BookingChat:
    def __init__(self) -> None:
        self.sessions: Dict[str, Session] = {}
        self.inference = asyncio.Semaphore(1)
        self.catalog_url = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
        self.booking_url = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
        self.ollama_url = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
        self.model = os.getenv("BOOKING_CHAT_MODEL", "qwen2.5:3b-instruct-q4_K_M")
        self.model_first = os.getenv("BOOKING_CHAT_MODEL_FIRST", "").lower() in {"1", "true"}

    # -------------------------------------------------------------------------
    # SESSION MANAGEMENT + MSSQL PERSISTENCE & RESTART RECOVERY
    # -------------------------------------------------------------------------

    def _restore_session_from_db(self, sid: str, ctx: Dict[str, Any]) -> Optional[Session]:
        """Restores a session from sporty_ai_db.dbo.ai_agent_conversations after a service restart."""
        try:
            rows = execute_query(
                """
                SELECT TOP (30) user_id, role, content, intent, extracted_entities
                FROM ai_agent_conversations
                WHERE session_id = %s
                ORDER BY id DESC
                """,
                (sid,),
            )
        except Exception as exc:
            logger.debug(f"[Concierge DB Restore] skipped for {sid}: {exc}")
            return None

        if not rows:
            return None

        latest_state: Dict[str, Any] = {}
        stored_owner_id: Optional[int] = None
        stored_owner_role: Optional[str] = None
        for row in rows:
            if row.get("user_id") is not None and stored_owner_id is None:
                stored_owner_id = int(row["user_id"])
            raw_ent = row.get("extracted_entities")
            if raw_ent and not latest_state:
                try:
                    parsed = json.loads(raw_ent)
                    if isinstance(parsed, dict) and parsed.get("__concierge_state__"):
                        latest_state = parsed
                        if parsed.get("owner_role"):
                            stored_owner_role = str(parsed["owner_role"])
                except Exception:
                    pass
        if stored_owner_role is None:
            stored_owner_role = "user" if stored_owner_id is not None else "guest"

        req_uid = int(ctx["user_id"]) if ctx.get("user_id") is not None else None
        req_role = ctx.get("role", "guest")
        req_auth = bool(ctx.get("is_authenticated"))

        # Strict ownership verification (allow guest -> authenticated upgrade, never cross-user hijack)
        if stored_owner_id is None and stored_owner_role == "guest":
            eff_owner = req_uid if req_auth else None
            eff_role = req_role if req_auth else "guest"
        else:
            if not req_auth or req_uid != stored_owner_id or req_role != stored_owner_role:
                return None
            eff_owner = stored_owner_id
            eff_role = stored_owner_role

        sess = Session(owner=eff_owner, role=eff_role)
        sess.criteria = dict(latest_state.get("criteria") or {})
        sess.preferences = dict(latest_state.get("preferences") or {})
        sess.period = latest_state.get("period")
        sess.pending_duration = latest_state.get("pending_duration")
        sess.quote_only = bool(latest_state.get("quote_only", False))
        sess.options = list(latest_state.get("options") or [])
        saved_prop = latest_state.get("proposal")
        if isinstance(saved_prop, dict) and int(saved_prop.get("expires") or 0) > time.time():
            sess.proposal = saved_prop
        saved_holds = latest_state.get("holds")
        if isinstance(saved_holds, dict):
            now_vn = datetime.now(VIETNAM)
            for pid, h in saved_holds.items():
                if not isinstance(h, dict) or not h.get("expiresAt"):
                    continue
                try:
                    if datetime.fromisoformat(str(h["expiresAt"]).replace("Z", "+00:00")) > now_vn:
                        sess.holds[str(pid)] = h
                except Exception:
                    pass

        ordered = list(reversed(rows))
        for r in ordered:
            r_role = str(r.get("role") or "user")
            if r_role in ("user", "assistant"):
                sess.messages.append({"role": r_role, "content": str(r.get("content") or "")})
        del sess.messages[:-30]
        self.sessions[sid] = sess
        return sess

    def _persist_turn_sync(
        self,
        sid: str,
        sess: Session,
        user_msg: Optional[str],
        assistant_msg: str,
        intent: str,
    ) -> None:
        """Persists PII-redacted user/assistant turns & recoverable session state into sporty_ai_db."""
        try:
            owner_id = sess.owner
            safe_user = redact(user_msg) if user_msg is not None else None
            safe_assistant = redact(assistant_msg)
            state_snapshot = {
                "__concierge_state__": True,
                "owner_role": sess.role,
                "criteria": sess.criteria,
                "preferences": sess.preferences,
                "period": sess.period,
                "pending_duration": sess.pending_duration,
                "quote_only": sess.quote_only,
                "options": list((sess.options or [])[:5]),
                "proposal": sess.proposal,
                "holds": sess.holds,
            }
            snapshot_json = json.dumps(state_snapshot, ensure_ascii=False, default=str)

            if safe_user is not None:
                execute_non_query(
                    """
                    INSERT INTO ai_agent_conversations (session_id, user_id, role, content, intent, extracted_entities)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (sid, owner_id, "user", safe_user, intent[:100], None),
                )
            execute_non_query(
                """
                INSERT INTO ai_agent_conversations (session_id, user_id, role, content, intent, extracted_entities)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                (sid, owner_id, "assistant", safe_assistant, intent[:100], snapshot_json),
            )
        except Exception as exc:
            logger.debug(f"[Concierge DB Persist] skipped for {sid}: {exc}")

    async def _persist_turn_async(
        self,
        sid: str,
        sess: Session,
        user_msg: Optional[str],
        assistant_msg: str,
        intent: str,
    ) -> None:
        try:
            await asyncio.to_thread(self._persist_turn_sync, sid, sess, user_msg, assistant_msg, intent)
        except Exception:
            pass

    def session(self, ctx: Dict[str, Any], sid: Optional[str] = None) -> Tuple[str, Session]:
        now = time.monotonic()
        for key, sess in list(self.sessions.items()):
            if now - sess.touched > 1800 and not sess.lock.locked():
                del self.sessions[key]

        req_uid = ctx.get("user_id")
        req_role = ctx.get("role", "guest")
        req_auth = bool(ctx.get("is_authenticated"))

        if sid:
            sess = self.sessions.get(sid)
            if sess is None:
                sess = self._restore_session_from_db(sid, ctx)
            if sess is None:
                raise HTTPException(
                    404,
                    detail={
                        "code": "SESSION_UNAVAILABLE",
                        "message": "Phiên hội thoại đã hết hạn hoặc không thuộc tài khoản.",
                    },
                )
            if sess.owner is None and sess.role == "guest":
                if req_auth and req_uid is not None:
                    # Seamless guest -> authenticated user upgrade without losing session context
                    sess.owner = req_uid
                    sess.role = req_role
            elif (sess.owner, sess.role) != (req_uid, req_role):
                raise HTTPException(
                    404,
                    detail={
                        "code": "SESSION_UNAVAILABLE",
                        "message": "Phiên hội thoại đã hết hạn hoặc không thuộc tài khoản.",
                    },
                )
        else:
            if len(self.sessions) >= 1000:
                raise HTTPException(503, detail="Hội thoại đang quá tải")
            sid = uuid4().hex
            sess = self.sessions[sid] = Session(owner=req_uid, role=req_role)

        sess.touched = now
        return sid, sess

    def history(self, ctx: Dict[str, Any], sid: str) -> List[Dict[str, str]]:
        return [
            {**message, "content": format_dates_in_text(message["content"])}
            if message.get("role") == "assistant" else message
            for message in self.session(ctx, sid)[1].messages
        ]

    # -------------------------------------------------------------------------
    # DUAL-TASK LOCAL LLM (RTX 3050 SAFE: CLASSIFY temp=0 & ADVICE temp=0.35)
    # -------------------------------------------------------------------------

    async def infer(
        self,
        messages: List[Dict[str, str]],
        schema: Optional[Dict[str, Any]] = None,
        *,
        temperature: float = 0.0,
        num_predict: int = 240,
        repeat_penalty: float = 1.12,
        timeout_s: float = 20.0,
    ) -> str:
        body: Dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "stream": False,
            "keep_alive": "15m",
            "options": {
                "temperature": temperature,
                "num_ctx": 2048,
                "num_predict": num_predict,
                "repeat_penalty": repeat_penalty,
            },
        }
        if schema:
            body["format"] = schema
        async with asyncio.timeout(timeout_s + 1.5):
            async with self.inference, httpx.AsyncClient(timeout=timeout_s, trust_env=False) as client:
                response = await client.post(self.ollama_url + "/api/chat", json=body)
                response.raise_for_status()
                return response.json()["message"]["content"]

    @staticmethod
    def _compact_verified_context(verified_context: Dict[str, Any]) -> Dict[str, Any]:
        """Trims verbose string fields cleanly so serialized JSON is compact and never truncated."""
        def _trim(val: Any) -> Any:
            if isinstance(val, str):
                s = val.strip()
                return (s[:120] + "...") if len(s) > 123 else s
            if isinstance(val, dict):
                return {k: _trim(v) for k, v in val.items() if v is not None and v != [] and v != ""}
            if isinstance(val, list):
                return [_trim(item) for item in val[:5]]
            return val

        res = _trim(verified_context)
        return res if isinstance(res, dict) else {}

    async def synthesize_advice(
        self,
        message: str,
        verified_context: Dict[str, Any],
        fallback_text: str,
    ) -> Tuple[str, float, bool]:
        """
        Task 2 Local LLM Synthesis (RTX 3050 Safe):
        Polishes consultative advice grounded STRICTLY in `[VERIFIED_CONTEXT]` using
        `qwen2.5:3b-instruct-q4_K_M`, with post-check blocking any invented currency numbers,
        URLs, or false hold claims, and instant clean fallback to `fallback_text` if Ollama is offline/busy.
        """
        t0 = time.perf_counter()
        compact_ctx = self._compact_verified_context(verified_context)
        ctx_json = json.dumps(compact_ctx, ensure_ascii=False, separators=(",", ":"), default=str)

        try:
            answer = await self.infer(
                advice_messages(redact(message), ctx_json),
                temperature=0.35,
                num_predict=220,
                repeat_penalty=1.12,
                timeout_s=22.0,
            )
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            cleaned = redact(answer).strip()
            if not cleaned or len(cleaned) < 20 or len(cleaned) > 1200:
                return fallback_text, elapsed, False
            norm_ans = normalize(cleaned)
            # Post-check 1: forbid invented URLs, premature confirmation wording, or invented promo claims
            if re.search(
                r"https?://|www\.|verified_context|\b(?:da (?:giu (?:cho|san)|dat san|khoa (?:gia|san)|thanh toan)|"
                r"(?:giu cho|dat san|khoa gia|thanh toan) thanh cong|xac nhan dat san|xac nhan giu cho|"
                r"da bao gom khuyen mai|khuyen mai dac biet|lan thue dau)\b",
                norm_ans,
            ):
                return fallback_text, elapsed, False

            # Post-check 2: verify every currency amount mentioned exists exactly in verified_context (full VND or k-form)
            allowed_amounts: set = set()
            for num_tok in re.findall(r"\d+(?:[.,]\d{3})+|\d+", ctx_json):
                num_str = re.sub(r"[.,]", "", num_tok).lstrip("0") or "0"
                allowed_amounts.add(num_str)
                if num_str.isdigit():
                    n_val = int(num_str)
                    if n_val >= 1000 and n_val % 1000 == 0:
                        allowed_amounts.add(str(n_val // 1000))

            low_orig = cleaned.lower()
            for m in re.finditer(r"(?<!\w)(\d+(?:[.,]\d+)*)\s*(k\b|nghìn\b|nghin\b|ngàn\b|ngan\b|vnđ\b|vnd\b|đồng\b|dong\b|đ)", low_orig):
                raw_token = m.group(1)
                unit = m.group(2)
                is_k_unit = unit.startswith(("k", "ngh", "ngà", "nga"))
                if is_k_unit and re.fullmatch(r"\d+[.,]\d+", raw_token):
                    expanded = str(int(round(float(raw_token.replace(",", ".")) * 1000)))
                    raw_digits = re.sub(r"[.,]", "", raw_token).lstrip("0") or "0"
                else:
                    raw_digits = re.sub(r"[.,]", "", raw_token).lstrip("0") or "0"
                    expanded = str(int(raw_digits) * 1000) if (is_k_unit and raw_digits.isdigit()) else raw_digits
                if raw_digits not in allowed_amounts and expanded not in allowed_amounts:
                    return fallback_text, elapsed, False

            # Post-check 3: verify every HH:MM clock time mentioned in LLM reply exists in verified_context or question
            allowed_clocks = set(re.findall(r"\b\d{1,2}:\d{2}\b", ctx_json + " " + (message or "")))
            if allowed_clocks:
                for ck in re.findall(r"\b\d{1,2}:\d{2}\b", cleaned):
                    ck_pad = f"{int(ck.split(':')[0]):02d}:{ck.split(':')[1]}"
                    if ck not in allowed_clocks and ck_pad not in allowed_clocks:
                        return fallback_text, elapsed, False
            return cleaned, elapsed, True
        except Exception:
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            return fallback_text, elapsed, False

    async def classify_model(self, message: str, criteria: Dict[str, Any]) -> NLU:
        schema = IntentDecision if self.model_first else NLU
        result = await self.infer(
            decision_messages(redact(message), criteria, datetime.now(VIETNAM).date(), semantic=self.model_first),
            schema.model_json_schema(),
            temperature=0.0,
            num_predict=260,
            timeout_s=10.0,
        )
        return schema.model_validate_json(result)

    async def classify(self, message: str, criteria: Dict[str, Any]) -> Tuple[NLU, str, float]:
        rules = fallback_nlu(message)
        norm_msg = normalize(message)
        if self.model_first:
            t0 = time.perf_counter()
            try:
                decision = await self.classify_model(message, criteria)
            except (httpx.HTTPError, TimeoutError, KeyError, TypeError, ValueError):
                return rules, "rule_fallback", round((time.perf_counter() - t0) * 1000.0, 2)
            elapsed = round((time.perf_counter() - t0) * 1000.0, 2)
            if isinstance(decision, IntentDecision) and decision.intent == "decline" and rules.action not in {"sports", "select"}:
                return decision, "model_nlu", elapsed
            # An inferred action cannot cancel a committed hold, select a conflicting ordinal, or override live tournaments.
            if rules.action in {"select", "cancel_or_modify", "check_tournaments"} or (rules.action == "sports" and decision.action != "sports"):
                decision = rules
            elif decision.action == "cancel_or_modify" or (decision.action == "other" and rules.action != "other"):
                decision = rules
            elif decision.action in {"search", "price", "consult_recommend"}:
                values = decision.model_dump(mode="json", exclude_none=True, exclude={"selection", "voucher"})
                branch = normalize(values.get("branch") or "")
                if branch in BRANCH_KEY_TO_DISPLAY:
                    values["branch"] = branch
                else:
                    values.pop("branch", None)
                # Keep constraints explicitly verified by the parser and require a time/date cue
                # before accepting a schedule detail that only the model recognized.
                if not re.search(r"\d\s*(?:h|gio)|\d:\d|\d\s*(?:-|–|den|toi)\s*\d", norm_msg):
                    values.pop("start", None)
                    values.pop("end", None)
                if not re.search(r"\b(?:ngay|nay|mai|mot|tuan|thu)\b|\d[/.-]\d", norm_msg):
                    values.pop("date", None)
                for key in ("budget", "court_format", "duration_minutes"):
                    if getattr(rules, key) is None:
                        values.pop(key, None)
                values.update(rules.model_dump(mode="json", exclude_none=True, exclude={"action", "selection"}))
                decision = type(decision).model_validate(values)
            return decision, "model_nlu", elapsed
        # Fast-path unambiguous greetings / small talk (including greetings with extra conversational text & no booking intent)
        if rules.action == "other" and (
            re.fullmatch(
                r"(?:xin\s+chao|chao(?:\s+ban|\s+ad|\s+admin|\s+shop|\s+sporty)?|hello|hi|hey|alo|ban\s+la\s+ai|ban\s+lam\s+duoc\s+gi|giup\s+minh\s+voi)[.!?,\s]*",
                norm_msg,
            )
            or re.match(r"^(?:xin\s+chao|chao\b|hello\b|hi\b|hey\b|alo\b)", norm_msg)
        ):
            return rules, "rule_fastpath", 0.0
        # Fast-path unambiguous rule intents (saves GPU latency & keeps responses crisp)
        if rules.action in {
            "sports",
            "policy",
            "select",
            "compare_options",
            "check_promotions",
            "check_tournaments",
            "weather_check",
            "matchmaking_hint",
            "cancel_or_modify",
        }:
            return rules, "rule_fastpath", 0.0
        # Also fast-path clear structured queries or explicit follow-ups when sport is known or in context
        if (
            rules.action in {"search", "price", "consult_recommend"}
            and (rules.sport or criteria.get("sport"))
            and any(
                (
                    rules.date,
                    rules.start,
                    rules.branch,
                    rules.budget,
                    rules.duration_minutes,
                    booking_period(norm_msg, message),
                )
            )
        ):
            return rules, "rule_fastpath", 0.0

        t0 = time.perf_counter()
        try:
            llm = await self.classify_model(message, criteria)
            llm_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        except (httpx.HTTPError, TimeoutError, KeyError, TypeError, ValueError, ValidationError):
            return rules, "rule_fallback", round((time.perf_counter() - t0) * 1000.0, 2)
        return self.merge_nlu(message, rules, llm), "hybrid_nlu", llm_ms

    @staticmethod
    def merge_nlu(message: str, rules: NLU, llm: NLU) -> NLU:
        if rules.action in {
            "sports",
            "policy",
            "select",
            "compare_options",
            "check_promotions",
            "check_tournaments",
            "weather_check",
            "matchmaking_hint",
            "cancel_or_modify",
        }:
            return rules
        text = normalize(message)
        data = llm.model_dump(mode="json", exclude_none=True)
        explicit = rules.model_dump(mode="json", exclude_none=True, exclude={"action"})
        if rules.action in {"price", "consult_recommend"} or (
            rules.action == "search"
            and (
                bool(explicit)
                or re.search(r"\b(?:tim|dat|giu) san\b", text)
            )
        ):
            data["action"] = rules.action
            data.pop("selection", None)
        for key in ("budget", "court_format", "surface", "voucher", "duration_minutes"):
            data.pop(key, None)
        if "sport" not in explicit and data.get("sport"):
            sp_aliases = SPORTS.get(data["sport"], ())
            if data["sport"] not in text and not any(contains(text, a) for a in sp_aliases):
                data.pop("sport", None)
        if "sport" not in explicit and data.get("sport"):
            sp_key = str(data["sport"])
            if not any(contains(text, a) for a in SPORTS.get(sp_key, (sp_key,))):
                data.pop("sport", None)
        if "date" not in explicit and not re.search(r"\b(?:ngay|nay|mai|tuan|thu)\b|\d[/.-]\d", text):
            data.pop("date", None)
        if "branch" not in explicit and data.get("branch") and not contains(text, normalize(data["branch"])):
            data.pop("branch", None)
        if "start" not in explicit and not re.search(r"\d\s*(?:h|gio)|\d:\d", text):
            data.pop("start", None)
        if "end" not in explicit and (rules.start or not re.search(r"\b(?:den|toi)\b|\d\s*[-–]", text)):
            data.pop("end", None)
        data.update(explicit)
        return NLU.model_validate(data)

    # -------------------------------------------------------------------------
    # LIVE CATALOG & MULTI-WINDOW QUOTE ENGINE + ADVISOR ENRICHMENT
    # -------------------------------------------------------------------------

    async def _get_catalog_fields(self) -> Tuple[List[Dict[str, Any]], Dict[int, Dict[str, Any]], List[str]]:
        advisor = _get_booking_advisor()
        if advisor is not None:
            try:
                summary = await advisor.get_catalog_summary()
                if summary and isinstance(summary.get("fields"), list) and summary["fields"]:
                    return (
                        summary["fields"],
                        summary.get("fields_by_id") or {int(f["id"]): f for f in summary["fields"] if f.get("id")},
                        list(summary.get("supported_sports") or []),
                    )
            except Exception as exc:
                logger.debug(f"[Concierge] advisor.get_catalog_summary fallback: {exc}")

        async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
            listing = await client.get(self.catalog_url + "/api/fields")
            listing.raise_for_status()
            payload = listing.json()
            if not payload.get("success") or not isinstance(payload.get("data"), list):
                raise ValueError("Catalog contract")
            fields = [row for row in payload["data"] if row.get("status") == "active"]
            fields_by_id = {int(row["id"]): row for row in fields if row.get("id")}
            sports_seen: List[str] = []
            for row in fields:
                sk = _sport_key_from_vn(row.get("type") or row.get("sport_type"))
                label = SPORT_KEY_TO_VN.get(sk or "", str(row.get("type") or "").strip())
                if label and label not in sports_seen:
                    sports_seen.append(label)
            return fields, fields_by_id, sports_seen

    def _filter_catalog_fields(
        self,
        fields: List[Dict[str, Any]],
        criteria: Dict[str, Any],
        excluded: set,
        *,
        indoor_only: bool = False,
        ignore_branch: bool = False,
    ) -> Tuple[List[Dict[str, Any]], bool]:
        advisor = _get_booking_advisor()
        matches: List[Dict[str, Any]] = []
        unknown = False
        sport_key = criteria.get("sport")
        for row in fields:
            if row.get("status") != "active" or row.get("id") in excluded:
                continue
            if sport_key and sport_key in SPORTS:
                if not any(contains(normalize(row.get("type") or ""), word) for word in SPORTS[sport_key]):
                    continue
            if not ignore_branch and criteria.get("branch"):
                if not contains(normalize(row.get("branch_name") or ""), normalize(criteria["branch"])):
                    continue
            if indoor_only:
                is_ind = advisor.is_indoor_field(row) if advisor else any(
                    k in normalize(f"{row.get('type') or ''} {row.get('name') or ''} {row.get('description') or ''}")
                    for k in ("cau long", "badminton", "bong ro", "trong nha", "mai che", "indoor")
                )
                if not is_ind:
                    continue
            description = normalize(f'{row.get("name") or ""} {row.get("description") or ""}')
            if criteria.get("court_format"):
                sizes = {int(m) for m in re.findall(r"\b(5|7|11) nguoi\b", description)}
                unknown |= not sizes
                if criteria["court_format"] not in sizes:
                    continue
            if criteria.get("surface"):
                surfaces = {key for key, values in SURFACES.items() if any(contains(description, v) for v in values)}
                unknown |= not surfaces
                if criteria["surface"] not in surfaces:
                    continue
            matches.append(row)
        return matches, unknown

    async def _quote_fields_windows(
        self,
        matches: List[Dict[str, Any]],
        date_str: str,
        windows: List[Tuple[str, str]],
        voucher: Optional[str] = None,
        *,
        max_quotes: int = 18,
    ) -> List[Dict[str, Any]]:
        if not matches or not windows:
            return []
        limiter = asyncio.Semaphore(6)
        pairs: List[Tuple[Dict[str, Any], str, str]] = []
        for s_t, e_t in windows:
            for row in matches:
                pairs.append((row, s_t, e_t))
                if len(pairs) >= max_quotes:
                    break
            if len(pairs) >= max_quotes:
                break

        async with asyncio.timeout(14), httpx.AsyncClient(timeout=5, trust_env=False) as client:
            async def _quote(row: Dict[str, Any], s_t: str, e_t: str):
                async with limiter:
                    params: Dict[str, Any] = {
                        "fieldId": row["id"],
                        "date": date_str,
                        "startTime": s_t,
                        "endTime": e_t,
                    }
                    if voucher:
                        params["voucherCode"] = voucher
                    response = await client.get(self.booking_url + "/api/internal/bookings/quote", params=params)
                    if response.status_code == 404:
                        return None
                    if response.status_code == 400:
                        raise business_error(response)
                    response.raise_for_status()
                    data = response.json()
                    if not isinstance(data, dict):
                        raise ValueError("Booking quote contract")
                    if data.get("available") is False:
                        return None
                    self.validate_quote(data, params)
                    return data

            results = await asyncio.gather(*(_quote(r, s, e) for r, s, e in pairs), return_exceptions=True)

        for err in results:
            if isinstance(err, Exception) and not (isinstance(err, HTTPException) and err.status_code == 400):
                raise err
        quotes = [row for row in results if isinstance(row, dict)]
        if not quotes:
            invalid = next((err for err in results if isinstance(err, HTTPException)), None)
            if invalid:
                raise invalid
        return quotes

    @staticmethod
    def validate_quote(data: Dict[str, Any], params: Dict[str, Any]) -> None:
        """Reject incomplete or mismatched results before presenting a price or enabling a hold."""
        start, end = params["startTime"], params["endTime"]
        hours = range(clock_minutes(start), clock_minutes(end), 60)
        windows = [(f"{minute // 60:02d}:00", f"{minute // 60 + 1:02d}:00") for minute in hours]
        breakdown = data.get("slotBreakdown")
        if (
            data.get("available") is not True
            or not re.fullmatch(r"[0-9a-f]{64}", str(data.get("quoteVersion", "")))
            or any(data.get(key) != params[key] for key in ("fieldId", "date", "startTime", "endTime"))
            or not isinstance(breakdown, list)
            or len(breakdown) != len(windows)
        ):
            raise ValueError("Booking quote contract")
        prices = []
        for item, (slot_start, slot_end) in zip(breakdown, windows):
            value = item.get("finalSlotPrice")
            if (
                item.get("startTime") != slot_start or item.get("endTime") != slot_end
                or type(value) not in (int, float) or not 0 <= value < float("inf")
            ):
                raise ValueError("Booking quote slot contract")
            prices.append(value)
        total = data.get("total")
        if type(total) not in (int, float) or not abs(sum(prices) - total) < 0.01:
            raise ValueError("Booking quote total contract")

    async def _enrich_options(
        self,
        options: List[Dict[str, Any]],
        fields_by_id: Dict[int, Dict[str, Any]],
        criteria: Dict[str, Any],
        sess: Session,
    ) -> List[Dict[str, Any]]:
        if not options:
            return []
        advisor = _get_booking_advisor()
        if advisor is not None:
            try:
                pref_ids = (sess.personalization or {}).get("recent_field_ids") or None
                enriched = await advisor.score_and_enrich_options(
                    options,
                    fields_by_id,
                    criteria,
                    indoor_pref=sess.preferences.get("indoor_pref"),
                    preferred_field_ids=pref_ids,
                )
                if isinstance(enriched, list) and enriched:
                    return enriched[:5]
            except Exception as exc:
                logger.debug(f"[Concierge] score_and_enrich_options fallback: {exc}")
        return sorted(options, key=lambda r: (r["total"], r["fieldId"]))[:5]

    def _effective_budget_cap(self, criteria: Dict[str, Any], sess: Session, start: str, end: str) -> Optional[int]:
        raw_budget = criteria.get("budget")
        if raw_budget is None:
            return None
        if sess.preferences.get("per_hour_budget"):
            dur_hours = max(1, (clock_minutes(end) - clock_minutes(start)) // 60)
            return int(raw_budget) * dur_hours
        return int(raw_budget)

    async def search_consultative(
        self,
        criteria: Dict[str, Any],
        sess: Session,
        windows: List[Tuple[str, str]],
        *,
        indoor_only: bool = False,
        max_price_override: Optional[int] = None,
        ignore_branch: bool = False,
    ) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        """
        Quotes candidate windows, checks budget/availability, searches concrete cheaper/adjacent alternatives
        when over-budget or full, and enriches top options via `booking_advisor`.
        Returns `(enriched_options, meta)`.
        """
        fields, fields_by_id, supported_sports = await self._get_catalog_fields()
        matches, unknown = self._filter_catalog_fields(
            fields, criteria, sess.excluded, indoor_only=indoor_only, ignore_branch=ignore_branch
        )
        if len(matches) > 40:
            raise HTTPException(
                422,
                detail={"code": "NARROW_SEARCH", "message": "Bạn chọn thêm chi nhánh để thu hẹp danh sách sân nhé."},
            )
        if unknown and not matches:
            raise HTTPException(
                422,
                detail={
                    "code": "ATTRIBUTE_UNVERIFIED",
                    "message": "Danh mục chưa đủ thông tin để xác minh mặt sân hoặc số người theo yêu cầu.",
                },
            )

        date_str = criteria["date"]
        voucher = criteria.get("voucher")
        quotes = await self._quote_fields_windows(matches, date_str, windows, voucher=voucher)

        def _within_cap(opt: Dict[str, Any]) -> bool:
            if max_price_override is not None:
                return float(opt["total"]) < float(max_price_override)
            cap = self._effective_budget_cap(criteria, sess, opt["startTime"], opt["endTime"])
            return cap is None or float(opt["total"]) <= float(cap)

        eligible = [q for q in quotes if _within_cap(q)]
        meta: Dict[str, Any] = {
            "alternative_reason": None,
            "cheapest_requested": min((q["total"] for q in quotes), default=None),
            "over_budget": False,
            "fields_by_id": fields_by_id,
            "supported_sports": supported_sports,
        }

        if eligible:
            # Deduplicate by (fieldId, startTime, endTime)
            dedup = list({(o["fieldId"], o["startTime"], o["endTime"]): o for o in eligible}.values())
            enriched = await self._enrich_options(dedup, fields_by_id, criteria, sess)
            return enriched, meta

        # Over-budget OR slot full -> search concrete alternatives!
        now_vn = datetime.now(VIETNAM)
        if quotes:
            meta["over_budget"] = True
            cheapest = min(q["total"] for q in quotes)
            meta["cheapest_requested"] = cheapest
            # Probe off-peak windows (08:00, 14:00, 15:00) AND/OR other branches for cheaper real options
            dur_h = max(1, (clock_minutes(windows[0][1]) - clock_minutes(windows[0][0])) // 60)
            offpeak_hours = [8, 9, 14, 15, 10]
            alt_windows: List[Tuple[str, str]] = []
            for h in offpeak_hours:
                if h + dur_h <= 23:
                    sh, eh = f"{h:02d}:00", f"{h + dur_h:02d}:00"
                    if date_str == now_vn.date().isoformat() and sh <= now_vn.strftime("%H:%M"):
                        continue
                    if (sh, eh) not in windows:
                        alt_windows.append((sh, eh))
            # Check both same-branch off-peak and all-branch same-sport
            all_sport_matches, _ = self._filter_catalog_fields(
                fields, criteria, sess.excluded, indoor_only=indoor_only, ignore_branch=True
            )
            alt_quotes: List[Dict[str, Any]] = []
            if alt_windows and matches:
                alt_quotes.extend(await self._quote_fields_windows(matches, date_str, alt_windows[:3], voucher=voucher, max_quotes=12))
            if criteria.get("branch") and len(all_sport_matches) > len(matches):
                other_branch_fields = [f for f in all_sport_matches if f["id"] not in {m["id"] for m in matches}]
                alt_quotes.extend(
                    await self._quote_fields_windows(other_branch_fields, date_str, windows[:2] + alt_windows[:2], voucher=voucher, max_quotes=12)
                )
            alt_eligible = [q for q in alt_quotes if _within_cap(q)]
            if alt_eligible:
                dedup = list({(o["fieldId"], o["startTime"], o["endTime"]): o for o in alt_eligible}.values())
                enriched = await self._enrich_options(dedup, fields_by_id, criteria, sess)
                meta["alternative_reason"] = "budget_alternative"
                return enriched[:3], meta
            # No option fits budget even off-peak -> still return cheapest real options with honest over-budget note
            all_seen = list({(o["fieldId"], o["startTime"], o["endTime"]): o for o in (quotes + alt_quotes)}.values())
            cheapest_list = sorted(all_seen, key=lambda r: (r["total"], r["fieldId"]))[:3]
            enriched = await self._enrich_options(cheapest_list, fields_by_id, criteria, sess)
            meta["alternative_reason"] = "over_budget_closest"
            return enriched, meta

        # Slot full on requested windows -> try adjacent hours (+1, -1, +2)
        if matches and len(windows) == 1:
            begin, finish = int(windows[0][0][:2]), int(windows[0][1][:2])
            adj_windows: List[Tuple[str, str]] = []
            for shift in (1, -1, 2, -2):
                if begin + shift < 6 or finish + shift > 23:
                    continue
                sh, eh = f"{begin + shift:02d}:00", f"{finish + shift:02d}:00"
                if date_str == now_vn.date().isoformat() and sh <= now_vn.strftime("%H:%M"):
                    continue
                adj_windows.append((sh, eh))
            if adj_windows:
                adj_quotes = await self._quote_fields_windows(matches, date_str, adj_windows[:3], voucher=voucher, max_quotes=12)
                adj_eligible = [q for q in adj_quotes if _within_cap(q)]
                if adj_eligible:
                    dedup = list({(o["fieldId"], o["startTime"], o["endTime"]): o for o in adj_eligible}.values())
                    enriched = await self._enrich_options(dedup, fields_by_id, criteria, sess)
                    meta["alternative_reason"] = "adjacent_slot"
                    return enriched[:5], meta

        return [], meta

    # -------------------------------------------------------------------------
    # FINANCIAL TRANSACTIONS: CONFIRM HOLD, CHECKOUT & CANCEL HOLD
    # -------------------------------------------------------------------------

    async def create_hold(self, proposal: Dict[str, Any], token: str, user_id: int) -> Dict[str, Any]:
        payload = {key: proposal[key] for key in ("fieldId", "date", "startTime", "endTime")}
        payload.update(
            proposalId=proposal["id"],
            expectedQuote=proposal["quoteVersion"],
            voucherCode=proposal.get("voucher"),
            expires=proposal["expires"],
        )
        signature_data = [
            user_id,
            payload["proposalId"],
            payload["fieldId"],
            payload["date"],
            payload["startTime"],
            payload["endTime"],
            payload["voucherCode"],
            payload["expectedQuote"],
            payload["expires"],
        ]
        secret = os.getenv("JWT_SECRET")
        if not secret:
            raise HTTPException(503, detail="Máy chủ chưa cấu hình xác thực giữ chỗ")
        signature = hmac.new(
            secret.encode(),
            ("sporty-chat-hold:" + json.dumps(signature_data, separators=(",", ":"))).encode(),
            hashlib.sha256,
        ).hexdigest()
        return await self.booking_write("hold", payload, token, {"X-Chat-Proposal-Proof": signature})

    async def booking_write(
        self,
        action: str,
        payload: Dict[str, Any],
        token: str,
        extra_headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        headers = {"Authorization": f"Bearer {token}", **(extra_headers or {})}
        try:
            async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
                response = await client.post(
                    self.booking_url + "/api/internal/bookings/" + action,
                    json=payload,
                    headers=headers,
                )
                if not response.is_success:
                    raise business_error(response)
                data = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise HTTPException(
                503,
                detail={
                    "code": "BOOKING_UNAVAILABLE",
                    "message": "Chưa nhận được kết quả từ dịch vụ đặt sân. Bạn có thể thử lại.",
                },
            ) from exc
        if not isinstance(data, dict) or data.get("success") is not True:
            raise HTTPException(
                409,
                detail={"code": "BOOKING_CONFLICT", "message": "Dịch vụ đặt sân chưa xác nhận giao dịch."},
            )
        return data

    async def confirm(self, ctx: Dict[str, Any], sid: str, proposal_id: str, token: str) -> Dict[str, Any]:
        sid, sess = self.session(ctx, sid)
        async with sess.lock:
            res = await self.confirm_current(sid, sess, proposal_id, token)
            await self._persist_turn_async(sid, sess, None, res["reply_message"], "BOOKING_CONFIRM_HOLD")
            return res

    async def confirm_current(
        self, sid: str, sess: Session, proposal_id: str, token: str
    ) -> Dict[str, Any]:
        if sess.role != "user":
            raise HTTPException(403, detail="Tài khoản khách hàng mới có thể giữ chỗ qua chatbot.")
        proposal = sess.proposal
        hold = sess.holds.get(proposal_id)
        if hold and datetime.fromisoformat(hold["expiresAt"].replace("Z", "+00:00")) > datetime.now(VIETNAM):
            return self.result(
                sid,
                "Sân đã được giữ chỗ. Bạn có thể tiếp tục thanh toán hoặc hủy giữ chỗ nếu đổi ý.",
                proposal=hold["proposal"],
                hold=hold,
                suggestions=["Hủy giữ chỗ", "Xem chính sách hoàn hủy"],
            )
        if not proposal or proposal["id"] != proposal_id or proposal["expires"] <= time.time() or hold:
            raise HTTPException(
                409,
                detail={
                    "code": "STALE_PROPOSAL",
                    "message": "Đề xuất đã đổi hoặc hết hạn. Bạn hãy yêu cầu kiểm tra và xác nhận lại.",
                },
            )
        try:
            data = await self.create_hold(proposal, token, int(sess.owner))
        except HTTPException as exc:
            if exc.status_code in (400, 409, 410):
                sess.proposal = None
            if isinstance(exc.detail, dict) and exc.detail.get("code") == "PRICE_CHANGED":
                return await self.offer(sid, sess, "Giá vừa thay đổi. Hãy xem và xác nhận báo giá mới.")
            raise
        expires_at = data.get("expiresAt")
        try:
            expires = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
            active = expires.tzinfo is not None and expires > datetime.now(VIETNAM)
        except (AttributeError, TypeError, ValueError):
            active = False
        if (
            not re.fullmatch(r"HOLD_AI_[A-F0-9]{32}", str(data.get("holdToken", "")))
            or not re.fullmatch(r"PLOCK_AI_[A-F0-9]{32}", str(data.get("lockToken", "")))
            or not active
            or data.get("lockedPrice") != proposal["total"]
        ):
            raise HTTPException(502, detail="Dịch vụ đặt sân trả thiếu mã hoặc thời hạn giữ chỗ.")

        hold = {k: data[k] for k in ("holdToken", "expiresAt")}
        hold.update(proposal=public_proposal(proposal))
        sess.holds[proposal_id] = hold
        if len(sess.holds) > 20:
            del sess.holds[next(iter(sess.holds))]

        try:
            ActiveLearningFeedbackLoop.get_instance().record_booking_success_bonus(sid, sess.owner)
        except Exception:
            pass

        trace_id = self._record_trace(
            sid,
            sess,
            intent_route="BOOKING_CONFIRM_HOLD",
            cache_status="BYPASS",
            latencies={"total_e2e_ms": 0.0},
            metadata={"proposal_id": proposal_id, "field_id": proposal.get("fieldId")},
        )
        return self.result(
            sid,
            f"Sân **{proposal.get('fieldName')}** ngày {format_booking_date(proposal.get('date'))} "
            f"({proposal.get('startTime')}–{proposal.get('endTime')}) đã được giữ chỗ tạm thời. "
            "Bạn bấm **Tiếp tục thanh toán** hoặc **Hủy giữ chỗ** nếu muốn đổi lịch. "
            "Chuyển khoản và đối soát qua ngân hàng cần kết nối Internet.",
            proposal=proposal,
            hold=hold,
            trace_id=trace_id,
            suggestions=["Xem chính sách giữ chỗ", "Tìm thêm khung giờ khác"],
        )

    async def checkout(self, ctx: Dict[str, Any], sid: str, proposal_id: str, token: str) -> Dict[str, Any]:
        sid, sess = self.session(ctx, sid)
        async with sess.lock:
            hold = sess.holds.get(proposal_id)
            if sess.role != "user" or not hold:
                raise HTTPException(404, detail="Không tìm thấy giữ chỗ của phiên này.")
            data = await self.booking_write("checkout", {"holdToken": hold["holdToken"]}, token)
            if not data.get("bookingId") or data.get("paymentPath") != "/payment":
                raise HTTPException(502, detail="Dịch vụ đặt sân chưa cung cấp đích thanh toán hợp lệ.")
            return {**data, "proposal": hold["proposal"], "holdExpiresAt": hold["expiresAt"]}

    async def cancel_hold(self, ctx: Dict[str, Any], sid: str, proposal_id: str, token: str) -> Dict[str, Any]:
        sid, sess = self.session(ctx, sid)
        async with sess.lock:
            res = await self.cancel_hold_current(sid, sess, proposal_id, token)
            await self._persist_turn_async(sid, sess, None, res["reply_message"], "BOOKING_CANCEL_HOLD")
            return res

    async def cancel_hold_current(
        self, sid: str, sess: Session, proposal_id: str, token: str
    ) -> Dict[str, Any]:
        if sess.role != "user":
            raise HTTPException(403, detail="Chỉ tài khoản khách hàng mới có thể hủy giữ chỗ qua chatbot.")
        hold = sess.holds.get(proposal_id)
        if not hold:
            raise HTTPException(
                404,
                detail={
                    "code": "HOLD_NOT_FOUND",
                    "message": "Không tìm thấy giữ chỗ đang hoạt động cho đề xuất này.",
                },
            )
        t0 = time.perf_counter()
        released_count = 0
        hold_tok = str(hold["holdToken"])
        owner_uid = int(sess.owner)

        if hold_tok.startswith("HOLD_AI_"):
            booking_db = os.getenv("BOOKING_DB_NAME", "sporty_booking_db").strip()

            def _release_ai_hold_db() -> Tuple[int, Optional[int]]:
                conn = get_connection(booking_db)
                if conn is None:
                    raise RuntimeError("BOOKING_DB_UNAVAILABLE")
                try:
                    with conn.cursor(as_dict=True) as cur:
                        cur.execute(
                            """
                            SELECT TOP 1 id
                            FROM dbo.bookings
                            WHERE user_id = %s AND hold_token = %s AND payment_status = 'pending_payment'
                            """,
                            (owner_uid, hold_tok),
                        )
                        b_row = cur.fetchone()
                        pending_bid = int(b_row["id"]) if b_row and b_row.get("id") else None

                        cur.execute(
                            """
                            UPDATE dbo.booking_holds
                            SET status = 'released'
                            WHERE user_id = %s
                              AND (hold_token = %s OR hold_token LIKE %s)
                              AND status = 'holding'
                            """,
                            (owner_uid, hold_tok, f"{hold_tok}#%"),
                        )
                        rel_cnt = int(cur.rowcount or 0)
                        cur.execute(
                            """
                            UPDATE dbo.pricing_locks
                            SET expires_at = DATEADD(second, -1, GETDATE())
                            WHERE user_id = %s AND hold_token = %s AND expires_at > GETDATE()
                            """,
                            (owner_uid, hold_tok),
                        )
                        conn.commit()
                        return rel_cnt, pending_bid
                finally:
                    try:
                        conn.close()
                    except Exception:
                        pass

            try:
                released_count, pending_booking_id = await asyncio.to_thread(_release_ai_hold_db)
            except Exception as exc:
                raise HTTPException(
                    503,
                    detail={
                        "code": "BOOKING_UNAVAILABLE",
                        "message": "Chưa thể giải phóng giữ chỗ lúc này. Bạn vui lòng thử lại.",
                    },
                ) from exc

            if pending_booking_id is not None:
                try:
                    async with httpx.AsyncClient(timeout=8, trust_env=False) as client:
                        await client.post(
                            f"{self.booking_url}/api/payment/cancel-booking/{pending_booking_id}",
                            headers={"Authorization": f"Bearer {token}"},
                        )
                except Exception:
                    pass
            elif released_count > 0:
                prop_info = hold.get("proposal") or {}
                emit_field_id = prop_info.get("fieldId")
                emit_date = prop_info.get("date")
                emit_start = prop_info.get("startTime")
                emit_end = prop_info.get("endTime")
                if emit_field_id and emit_date and emit_start and emit_end:
                    try:
                        internal_secret = os.getenv("INTERNAL_SERVICE_SECRET", "sporty_internal_secret_2026").strip()
                        async with httpx.AsyncClient(timeout=4, trust_env=False) as client:
                            await client.post(
                                f"{self.booking_url}/api/internal/bookings/emit-slot-released",
                                json={
                                    "fieldId": int(emit_field_id),
                                    "date": str(emit_date)[:10],
                                    "startTime": str(emit_start)[:5],
                                    "endTime": str(emit_end)[:5],
                                },
                                headers={"x-internal-secret": internal_secret},
                            )
                    except Exception:
                        pass
        else:
            try:
                async with httpx.AsyncClient(timeout=10, trust_env=False) as client:
                    resp = await client.post(
                        self.booking_url + "/api/booking-holds/release",
                        json={"holdToken": hold_tok},
                        headers={"Authorization": f"Bearer {token}"},
                    )
                    if not resp.is_success:
                        raise business_error(resp)
                    body = resp.json()
                    released_count = int(body.get("releasedCount") or 0)
            except HTTPException:
                raise
            except (httpx.HTTPError, ValueError) as exc:
                raise HTTPException(
                    503,
                    detail={
                        "code": "BOOKING_UNAVAILABLE",
                        "message": "Chưa thể giải phóng giữ chỗ lúc này. Bạn vui lòng thử lại.",
                    },
                ) from exc

        sess.holds.pop(proposal_id, None)
        if sess.proposal and sess.proposal.get("id") == proposal_id:
            sess.proposal = None

        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        trace_id = self._record_trace(
            sid,
            sess,
            intent_route="BOOKING_CANCEL_HOLD",
            cache_status="BYPASS",
            latencies={"mcp_tool_ms": elapsed_ms, "total_e2e_ms": elapsed_ms},
            metadata={"proposal_id": proposal_id, "released_count": released_count},
        )
        prop_info = hold.get("proposal") or {}
        field_name = prop_info.get("fieldName") or "sân đã giữ"
        reply = f"Đã hủy giữ chỗ **{field_name}** và giải phóng khung giờ thành công. Bạn muốn chọn khung giờ hay sân khác không?"
        return {
            "success": True,
            "cancelled": True,
            "session_id": sid,
            "proposal_id": proposal_id,
            "holdToken": hold["holdToken"],
            "releasedCount": released_count,
            "reply_message": reply,
            "source": "business",
            "route": "BOOKING_CANCEL_HOLD",
            "trace_id": trace_id,
            "proposal": None,
            "suggestions": ["Tìm sân khác", "Đổi khung giờ khác", "Xem mã giảm giá hôm nay"],
        }

    # -------------------------------------------------------------------------
    # OBSERVABILITY & CONTEXT SUGGESTIONS HELPERS
    # -------------------------------------------------------------------------

    def _record_trace(
        self,
        sid: str,
        sess: Session,
        *,
        intent_route: str,
        cache_status: str,
        latencies: Dict[str, float],
        metadata: Dict[str, Any],
        error_flag: bool = False,
    ) -> str:
        try:
            tracer = AIObservabilityTracer.get_instance()
            return tracer.record_trace(
                session_id=sid,
                user_role=sess.role,
                user_id=sess.owner,
                intent_route=intent_route,
                cache_status=cache_status,
                latencies=latencies,
                metadata=metadata,
                error_flag=error_flag,
            )
        except Exception:
            return str(uuid4())

    def _build_suggestions(
        self,
        sess: Session,
        *,
        intent: str = "other",
        supported_sports: Optional[List[str]] = None,
        rain_risk: bool = False,
        over_budget: bool = False,
        has_vouchers: bool = False,
    ) -> List[str]:
        advisor = _get_booking_advisor()
        state = {
            "intent": intent,
            "has_options": bool(sess.options),
            "has_proposal": bool(sess.proposal),
            "has_hold": bool(sess.holds),
            "rain_risk": rain_risk,
            "over_budget": over_budget,
            "has_vouchers": has_vouchers,
            "supported_sports": supported_sports or ["Bóng đá", "Cầu lông", "Tennis", "Bóng rổ"],
            "criteria": sess.criteria,
        }
        if advisor is not None:
            try:
                chips = advisor.build_context_suggestions(state)
                if isinstance(chips, list) and chips:
                    return [str(c).strip() for c in chips if str(c).strip()][:4]
            except Exception:
                pass

        if sess.proposal:
            return ["So sánh sân khác", "Xem mã giảm giá hôm nay", "Đổi khung giờ khác"]
        if sess.options:
            chips = ["Chọn sân 1", "So sánh các sân", "Rẻ hơn chút đi"]
            if rain_risk:
                chips.append("Tìm sân có mái che")
            return chips[:4]
        if over_budget:
            return ["Bỏ giới hạn ngân sách", "Xem mã giảm giá hôm nay", "Đổi sang khung giờ sáng/trưa"]
        if rain_risk:
            return ["Tìm sân cầu lông có mái che", "Tìm sân bóng rổ trong nhà", "Xem thời tiết các chi nhánh"]
        return [
            "Tìm sân bóng đá Q7 tối nay",
            "Sân cầu lông có mái che",
            "Mã giảm giá hôm nay",
            "Tìm kèo ghép đội",
        ]

    def result(
        self,
        sid: str,
        reply: str,
        *,
        source: str = "business",
        route: Optional[str] = None,
        proposal: Optional[Dict[str, Any]] = None,
        suggestions: Optional[List[str]] = None,
        cache_status: str = "BYPASS",
        **extra: Any,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "session_id": sid,
            "reply_message": format_dates_in_text(reply),
            "source": source,
            "route": route or source,
            "cache_status": cache_status,
            "proposal": public_proposal(proposal),
            "suggestions": suggestions or [],
            **extra,
        }
        return payload

    # -------------------------------------------------------------------------
    # PROACTIVE CONSULTATIVE OFFER & SELECTION
    # -------------------------------------------------------------------------

    def _default_candidate_windows(
        self,
        sess: Session,
        target_date: Date,
        duration_minutes: int,
    ) -> List[Tuple[str, str]]:
        now_vn = datetime.now(VIETNAM)
        dur_h = max(1, int(round((duration_minutes or 60) / 60.0)))
        after_time = sess.preferences.get("after_time")
        if after_time:
            start_h = max(6, min(22, int(after_time[:2])))
            out: List[Tuple[str, str]] = []
            for h in range(start_h, 23):
                if h + dur_h > 23:
                    break
                sh, eh = f"{h:02d}:00", f"{h + dur_h:02d}:00"
                if target_date == now_vn.date() and sh <= now_vn.strftime("%H:%M"):
                    continue
                out.append((sh, eh))
            return out[:4]
        if sess.period:
            return _period_candidate_windows(sess.period, duration_minutes, target_date=target_date, now_dt=now_vn)
        # No period & no explicit hour -> probe representative active hours across evening/afternoon/morning
        rep_hours = [18, 19, 16, 15, 8, 14]
        out = []
        for h in rep_hours:
            if h + dur_h > 23:
                continue
            sh, eh = f"{h:02d}:00", f"{h + dur_h:02d}:00"
            if target_date == now_vn.date() and sh <= now_vn.strftime("%H:%M"):
                continue
            out.append((sh, eh))
        return out[:4]

    async def offer(
        self,
        sid: str,
        sess: Session,
        prefix: str = "",
        *,
        proactive: bool = False,
        cheaper_than: Optional[int] = None,
        indoor_only: bool = False,
        user_message: str = "",
        timer: Optional[SpanTimer] = None,
    ) -> Dict[str, Any]:
        c = sess.criteria
        advisor = _get_booking_advisor()
        now_vn = datetime.now(VIETNAM)

        if timer:
            timer.start("mcp_tool_ms")
        # 1. Missing sport handling:
        # If user asked specifically for indoor/covered courts without naming a sport -> search real indoor courts directly!
        if not c.get("sport"):
            if indoor_only or sess.preferences.get("indoor_pref"):
                indoor_only = True
            else:
                if timer:
                    timer.stop("mcp_tool_ms")
                sports_list = list(SPORT_KEY_TO_VN.values())
                pers = sess.personalization or {}
                raw_pref = pers.get("preferred_sport_vn") or SPORT_KEY_TO_VN.get(str(pers.get("preferred_sport") or ""), pers.get("preferred_sport"))
                pref_hint = (
                    f" Mình thấy bạn thường đặt môn **{raw_pref}**, bạn muốn tìm sân **{raw_pref}** tiếp không?"
                    if raw_pref and raw_pref in sports_list
                    else ""
                )
                chips = [f"Tìm sân {sp}" + (f" {BRANCH_KEY_TO_DISPLAY.get(c['branch'], c['branch'])}" if c.get("branch") else "") for sp in sports_list[:4]]
                return self.result(
                    sid,
                    f"Bạn muốn tìm sân bộ môn nào trong hệ thống SPORTY ({', '.join(sports_list)})?{pref_hint}",
                    route="CONSULT_CLARIFY",
                    suggestions=chips,
                )

        # 2. Resolve date & candidate windows (proactively when open-ended!)
        assumed_date_note = ""
        if not c.get("date"):
            if proactive or sess.period or c.get("branch") or c.get("budget") or indoor_only or cheaper_than:
                c["date"] = now_vn.date().isoformat()
                assumed_date_note = f"hôm nay ({format_booking_date(now_vn.date())})"
            else:
                if timer:
                    timer.stop("mcp_tool_ms")
                return self.result(
                    sid,
                    "Bạn dự định chơi vào ngày nào và khoảng mấy giờ (ví dụ: tối nay, chiều mai hoặc 18:00–19:00)?",
                    route="CONSULT_CLARIFY",
                    suggestions=["Tối nay", "Chiều mai", "Cuối tuần này", "Sáng mai 08:00-09:00"],
                )

        target_date = Date.fromisoformat(c["date"])
        dur_min = int(c.get("duration_minutes") or sess.pending_duration or 60)

        explicit_exact_window = bool(c.get("start") and c.get("end"))
        if explicit_exact_window:
            if (
                not c["start"].endswith(":00")
                or not c["end"].endswith(":00")
                or not "06:00" <= c["start"] < c["end"] <= "23:00"
            ):
                if timer:
                    timer.stop("mcp_tool_ms")
                return self.result(
                    sid,
                    "SPORTY nhận đặt theo khung giờ tròn trong khoảng **06:00–23:00** (ví dụ **18:00–19:00** hoặc **18:00–20:00**). Bạn muốn chọn khung giờ nào?",
                    route="CONSULT_CLARIFY",
                    suggestions=["18:00-19:00", "18:00-20:00", "08:00-09:00"],
                )
            windows = [(c["start"], c["end"])]
        elif c.get("start") and not c.get("end"):
            if not (c.get("duration_minutes") or sess.pending_duration):
                if timer:
                    timer.stop("mcp_tool_ms")
                return self.result(
                    sid,
                    f"Bạn muốn chơi từ **{c['start']}** đến mấy giờ, hoặc muốn thuê bao lâu?",
                    route="CONSULT_CLARIFY",
                )
            end_m = clock_minutes(c["start"]) + dur_min
            if end_m > 23 * 60:
                if timer:
                    timer.stop("mcp_tool_ms")
                return self.result(
                    sid,
                    "Khung giờ đó vượt giờ đóng cửa **23:00**. Bạn chọn giờ bắt đầu sớm hơn nhé.",
                    route="CONSULT_CLARIFY",
                    suggestions=["20:00-21:00", "21:00-22:00", "18:00-19:00"],
                )
            c["end"] = f"{end_m // 60:02d}:{end_m % 60:02d}"
            explicit_exact_window = True
            windows = [(c["start"], c["end"])]
        else:
            windows = self._default_candidate_windows(sess, target_date, dur_min)
            # If today has no remaining slots for that period (e.g. late at night), roll gracefully to tomorrow!
            if not windows and target_date == now_vn.date():
                tomorrow = now_vn.date() + timedelta(days=1)
                c["date"] = tomorrow.isoformat()
                target_date = tomorrow
                assumed_date_note = f"ngày mai ({format_booking_date(tomorrow)}) do hôm nay đã qua khung giờ này"
                windows = self._default_candidate_windows(sess, target_date, dur_min)

        if not windows:
            if timer:
                timer.stop("mcp_tool_ms")
            return self.result(
                sid,
                "Khung giờ bạn chọn không còn slot hợp lệ trong ngày. Bạn muốn đổi sang ngày mai hay khung giờ khác?",
                route="BOOKING_ACTION",
                suggestions=["Chuyển sang ngày mai", "Tìm ca sáng 08:00-10:00", "Tìm ca chiều 15:00-17:00"],
            )

        # 3. Execute live quote search + advisor ranking
        supported_sports: List[str] = []
        try:
            _, fields_by_id, supported_sports = await self._get_catalog_fields()
            rows, meta = await self.search_consultative(
                c,
                sess,
                windows,
                indoor_only=indoor_only,
                max_price_override=cheaper_than,
                ignore_branch=bool(cheaper_than and not c.get("branch")),
            )
            # If cheaper_than returned empty within current branch, broaden across all branches!
            if not rows and cheaper_than and c.get("branch"):
                rows, meta = await self.search_consultative(
                    c,
                    sess,
                    windows + [("08:00", "09:00"), ("14:00", "15:00")],
                    indoor_only=indoor_only,
                    max_price_override=cheaper_than,
                    ignore_branch=True,
                )
                if rows:
                    meta["alternative_reason"] = "cheaper_other_branch"
            # If excluded courts emptied current branch, gracefully offer other branches!
            if not rows and sess.excluded and c.get("branch"):
                rows, meta = await self.search_consultative(
                    c,
                    sess,
                    windows,
                    indoor_only=indoor_only,
                    max_price_override=cheaper_than,
                    ignore_branch=True,
                )
                if rows and not prefix:
                    prefix = "Chi nhánh hiện tại không còn sân khác cùng bộ môn; mình gợi ý thêm sân phù hợp ở chi nhánh khác:"
        except HTTPException as exc:
            if timer:
                timer.stop("mcp_tool_ms")
            msg = exc.detail.get("message") if isinstance(exc.detail, dict) else exc.detail
            return self.result(
                sid,
                str(msg),
                error=exc.detail,
                suggestions=self._build_suggestions(sess, intent="error", supported_sports=supported_sports),
            )
        except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError, AttributeError):
            if timer:
                timer.stop("mcp_tool_ms")
            return self.result(
                sid,
                "Chưa kiểm tra được sân trống và giá từ hệ thống đặt sân. Bạn có thể gửi lại yêu cầu nhé.",
                error={"code": "BOOKING_UNAVAILABLE"},
                suggestions=["Thử tìm lại", "Xem chính sách SPORTY"],
            )

        # 4. Weather advisory & Promotions (parallel, safe fallback)
        branch_id = _branch_id_from_name(c.get("branch"))
        if branch_id is None and rows:
            first_field = fields_by_id.get(int(rows[0]["fieldId"]))
            if first_field and first_field.get("branch_id"):
                branch_id = int(first_field["branch_id"])

        weather_adv: Optional[Dict[str, Any]] = None
        promos: List[Dict[str, Any]] = []
        if advisor is not None:
            w_task = advisor.get_weather_advisory(branch_id=branch_id, sport=c.get("sport"))
            p_task = advisor.get_available_promotions(
                sport=c.get("sport"),
                branch_id=branch_id,
                slot_time=windows[0][0] if windows else None,
            )
            w_res, p_res = await asyncio.gather(w_task, p_task, return_exceptions=True)
            if isinstance(w_res, dict):
                weather_adv = w_res
            if isinstance(p_res, list):
                promos = p_res[:2]

        # If rain risk on outdoor sport, also fetch up to 2 real indoor options to recommend cleanly!
        rain_risk = bool(weather_adv and weather_adv.get("is_rain_risk"))
        recommend_indoor = bool(weather_adv and weather_adv.get("recommend_indoor"))
        indoor_note = ""
        if recommend_indoor and not indoor_only and c.get("sport") in ("football", "tennis"):
            try:
                indoor_criteria = {**c, "sport": None, "branch": None}
                indoor_rows, _ = await self.search_consultative(
                    indoor_criteria, sess, windows[:2], indoor_only=True, ignore_branch=True
                )
                if indoor_rows:
                    existing_keys = {(r["fieldId"], r["startTime"]) for r in rows}
                    for ir in indoor_rows[:2]:
                        if (ir["fieldId"], ir["startTime"]) not in existing_keys and len(rows) < 5:
                            rows.append(ir)
                    indoor_note = (
                        f" Do có nguy cơ mưa, mình gợi ý thêm sân **trong nhà / có mái che** như "
                        f"**{indoor_rows[0]['fieldName']}** ({money(indoor_rows[0]['total'])}) để bạn dự phòng."
                    )
            except Exception:
                pass

        if timer:
            timer.stop("mcp_tool_ms")

        explicit_branch_id = _branch_id_from_name(c.get("branch"))
        explicit_branch_name = c.get("branch")

        sess.options = rows
        if not rows:
            sport_vn = SPORT_KEY_TO_VN.get(c.get("sport") or "", "thể thao")
            branch_txt = f" tại **{BRANCH_KEY_TO_DISPLAY.get(c['branch'], c['branch'])}**" if c.get("branch") else ""
            msg = (
                f"Hiện chưa còn sân **{sport_vn}** trống{branch_txt} phù hợp vào {_format_date_vn(c['date'])}. "
                "Bạn muốn thử đổi chi nhánh, đổi khung giờ hoặc xem các bộ môn khác không?"
            )
            no_match_res = self.result(
                sid,
                msg,
                route="BOOKING_ACTION",
                weather_advisory=weather_adv,
                promotions=promos or None,
                suggestions=self._build_suggestions(
                    sess, intent="no_match", supported_sports=supported_sports, rain_risk=rain_risk, has_vouchers=bool(promos)
                ),
            )
            return await self._maybe_append_tournament_cross_sell(
                no_match_res,
                sid,
                sess,
                sport_key=c.get("sport"),
                branch_id=explicit_branch_id,
                branch_name=explicit_branch_name,
            )

        # 5. Build crisp, honest consultative summary
        alt_reason = meta.get("alternative_reason")
        top = rows[0]
        date_vn = _format_date_vn(top.get("date", c["date"]))
        extra_bits: List[str] = []
        if assumed_date_note:
            extra_bits.append(f"Mình kiểm tra lịch trống **{assumed_date_note}**.")
        if alt_reason == "budget_alternative" and c.get("budget"):
            cheapest_req = meta.get("cheapest_requested")
            extra_bits.append(
                f"Khung giờ bạn hỏi thấp nhất là **{money(cheapest_req)}** (vượt ngân sách {money(c['budget'])}), "
                f"nhưng mình tìm được **{len(rows)} lựa chọn tiết kiệm hơn** khớp ngân sách:"
            )
        elif alt_reason == "over_budget_closest" and c.get("budget"):
            extra_bits.append(
                f"Hiện chưa có sân nào dưới **{money(c['budget'])}** vào {date_vn} "
                f"(rẻ nhất hiện là **{money(top['total'])}**). Dưới đây là các sân giá tốt nhất gần ngân sách của bạn:"
            )
        elif alt_reason == "over_budget_closest" and cheaper_than:
            extra_bits.append(
                f"Hiện không còn khung giờ trống nào rẻ hơn **{money(cheaper_than)}** vào {date_vn} "
                f"(giá thấp nhất hiện là **{money(top['total'])}**). Bạn có thể chọn khung giờ này, chuyển sang sáng/trưa ngày mai hoặc áp mã giảm giá:"
            )
        elif alt_reason == "adjacent_slot":
            extra_bits.append(f"Khung giờ bạn hỏi vừa kín lịch, mình tìm được sân trống ở khung giờ lân cận vào {date_vn}:")
        elif alt_reason == "cheaper_other_branch" or cheaper_than:
            extra_bits.append(f"Mình tìm được **{len(rows)} lựa chọn giá tốt hơn** (từ **{money(top['total'])}**) vào {date_vn}:")
        else:
            sport_vn = SPORT_KEY_TO_VN.get(c.get("sport") or "", "thể thao")
            if top.get("recommended") and len(rows) > 1:
                reason_txt = f" ({top['advisor_reason']})" if top.get("advisor_reason") else ""
                extra_bits.append(
                    f"Mình tìm được **{len(rows)} sân {sport_vn}** trống vào {date_vn}. "
                    f"Gợi ý nổi bật: **{top['fieldName']}** ({top['startTime']}–{top['endTime']}, **{money(top['total'])}**){reason_txt}."
                )
            elif len(rows) > 1:
                extra_bits.append(f"Mình tìm được **{len(rows)} lựa chọn sân** trống vào {date_vn}. Bạn chọn sân phù hợp bên dưới nhé:")
            elif len(rows) == 1:
                reason_txt = f" ({top['advisor_reason']})" if top.get("advisor_reason") else ""
                extra_bits.append(
                    f"Mình tìm được sân **{top['fieldName']}** ({top['branchName']}) trống vào {date_vn} "
                    f"khung **{top['startTime']}–{top['endTime']}**, giá **{money(top['total'])}**{reason_txt}."
                )

        if weather_adv and weather_adv.get("warning_text"):
            extra_bits.append(f"⚠️ {weather_adv['warning_text']}{indoor_note}")
        promo_suffix = ""
        if promos:
            p0 = promos[0]
            disc_lbl = f"giảm {int(p0['discount_percent'])}%" if p0.get("discount_percent") else "ưu đãi"
            promo_suffix = f"🎟️ Có mã **`{p0['code']}`** ({disc_lbl}) đang áp dụng — bạn có thể áp mã trước khi giữ chỗ!"
            extra_bits.append(promo_suffix)

        deterministic_msg = (f"{prefix} " if prefix else "") + " ".join(extra_bits).strip()

        # Pillar 5 Local LLM synthesis for consultative responses (including proactive single-option matches!)
        final_msg = deterministic_msg
        llm_used = False
        should_synthesize = alt_reason is None and (proactive or cheaper_than is not None)
        if should_synthesize and len(rows) >= 1 and user_message:
            verified_ctx: Dict[str, Any] = {
                "ngay": date_vn,
                "danh_sach_san": [
                    {
                        "ten_san": r["fieldName"],
                        "chi_nhanh": r["branchName"],
                        "khung_gio": f"{r['startTime']}-{r['endTime']}",
                        "gia_thue": f"{int(r['total']):,}".replace(",", ".") + " đ",
                        "gia_goc": f"{int(r.get('base_total') or r['total']):,}".replace(",", ".") + " đ",
                        "khuyen_chon": bool(r.get("recommended")),
                        "nhan_noi_bat": (r.get("badges") or [])[:4],
                        "ly_do": str(r.get("advisor_reason") or "")[:110],
                    }
                    for r in rows[:3]
                ],
                "canh_bao_thoi_tiet": str((weather_adv or {}).get("warning_text") or "")[:120],
            }
            if c.get("budget"):
                verified_ctx["ngan_sach_toi_da"] = f"{int(c['budget']):,}".replace(",", ".") + " đ"
            if cheaper_than:
                verified_ctx["muc_gia_truoc"] = f"{int(cheaper_than):,}".replace(",", ".") + " đ"
            if timer:
                timer.start("llm_total_ms")
            final_msg, _, llm_used = await self.synthesize_advice(user_message, verified_ctx, deterministic_msg)
            if timer:
                timer.stop("llm_total_ms")
            if llm_used and assumed_date_note:
                final_msg = f"Mình kiểm tra lịch trống **{assumed_date_note}**. {final_msg}"
            if llm_used and promo_suffix and promos[0]["code"].lower() not in final_msg.lower():
                final_msg = f"{final_msg}\n{promo_suffix}"

        # Return single-option proposal directly when user specified an exact slot (preserves exact existing UX!)
        if sess.quote_only:
            quote_res = self.result(
                sid,
                final_msg or "Đây là báo giá thực tế cho khung giờ bạn hỏi:",
                source="local_llm" if llm_used else "business",
                route="BOOKING_PRICE",
                ollama_used=llm_used,
                options=[public_proposal(row) for row in rows],
                weather_advisory=weather_adv,
                promotions=promos or None,
                suggestions=self._build_suggestions(
                    sess,
                    intent="price",
                    supported_sports=supported_sports,
                    rain_risk=rain_risk,
                    over_budget=bool(meta.get("over_budget")),
                    has_vouchers=bool(promos),
                ),
            )
            return await self._maybe_append_tournament_cross_sell(
                quote_res,
                sid,
                sess,
                sport_key=c.get("sport"),
                branch_id=explicit_branch_id,
                branch_name=explicit_branch_name,
            )

        if len(rows) == 1 and explicit_exact_window and alt_reason not in ("over_budget_closest", "budget_alternative", "adjacent_slot"):
            res = self.select(sid, sess, 1, final_msg)
            if llm_used:
                res["source"] = "local_llm"
            res["ollama_used"] = llm_used
            res["weather_advisory"] = weather_adv
            res["promotions"] = promos or None
            res["suggestions"] = self._build_suggestions(
                sess,
                intent="proposal",
                supported_sports=supported_sports,
                rain_risk=rain_risk,
                has_vouchers=bool(promos),
            )
            return await self._maybe_append_tournament_cross_sell(
                res,
                sid,
                sess,
                sport_key=c.get("sport"),
                branch_id=explicit_branch_id,
                branch_name=explicit_branch_name,
            )

        opts_res = self.result(
            sid,
            final_msg or "Bạn chọn một sân phù hợp trong danh sách bên dưới nhé.",
            source="local_llm" if llm_used else "business",
            route="CONSULT_RECOMMEND" if proactive else "BOOKING_ACTION",
            ollama_used=llm_used,
            options=[public_proposal(r) for r in rows],
            weather_advisory=weather_adv,
            promotions=promos or None,
            suggestions=self._build_suggestions(
                sess,
                intent="options",
                supported_sports=supported_sports,
                rain_risk=rain_risk,
                over_budget=bool(meta.get("over_budget")),
                has_vouchers=bool(promos),
            ),
        )
        return await self._maybe_append_tournament_cross_sell(
            opts_res,
            sid,
            sess,
            sport_key=c.get("sport"),
            branch_id=explicit_branch_id,
            branch_name=explicit_branch_name,
        )

    async def _maybe_append_tournament_cross_sell(
        self,
        res: Dict[str, Any],
        sid: str,
        sess: Session,
        *,
        sport_key: Optional[str],
        branch_id: Optional[int] = None,
        branch_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Appends AT MOST 1 concise, natural tournament cross-sell sentence at the very end
        of court availability/booking answers, strictly throttled to 1x per (session_id, slug).
        """
        if not sport_key or not isinstance(res, dict) or not res.get("reply_message"):
            return res
        advisor = _get_booking_advisor()
        if advisor is None or not hasattr(advisor, "get_contextual_tournament_cross_sell"):
            return res
        try:
            history_texts = [
                str(m.get("content") or "")
                for m in (sess.messages or [])
                if m.get("role") == "assistant"
            ]
            cs = await advisor.get_contextual_tournament_cross_sell(
                session_id=sid,
                sport_type=sport_key,
                branch_id=branch_id,
                branch_name=branch_name,
                user_id=sess.owner,
                history_texts=history_texts,
            )
            if cs and cs.get("sentence"):
                res["reply_message"] = f"{str(res['reply_message']).rstrip()}\n\n{cs['sentence']}"
                res["cross_sell_tournament"] = {
                    "slug": cs["slug"],
                    "title": cs["title"],
                    "url": cs["detail_url"],
                }
        except Exception as exc:
            logger.debug(f"[Concierge] tournament cross-sell skipped: {exc}")
        return res

    def select(self, sid: str, sess: Session, number: Optional[int], prefix: str = "") -> Dict[str, Any]:
        if not number or not 1 <= number <= len(sess.options):
            return self.result(
                sid,
                "Bạn chọn số thứ tự trong danh sách sân vừa gửi nhé (ví dụ: **Chọn sân 1**).",
                suggestions=[f"Chọn sân {i}" for i in range(1, min(len(sess.options), 3) + 1)] or ["Tìm sân bóng đá tối nay"],
            )
        row = sess.options[number - 1]
        sess.quote_only = False
        sess.proposal = {
            **row,
            "date": row.get("date", sess.criteria.get("date")),
            "startTime": row.get("startTime", sess.criteria.get("start")),
            "endTime": row.get("endTime", sess.criteria.get("end")),
            "voucher": sess.criteria.get("voucher"),
            "id": uuid4().hex,
            "expires": int(time.time()) + 300,
        }
        guest_note = (
            " (Bạn cần **đăng nhập** để bấm giữ chỗ và khóa giá nhé!)"
            if sess.role == "guest"
            else ""
        )
        reply = (
            (prefix + "\n" if prefix else "")
            + f"Mình đã chuẩn bị báo giá cho **{row['fieldName']}** ngày {format_booking_date(sess.proposal['date'])} "
            + f"({sess.proposal['startTime']}–{sess.proposal['endTime']}, "
            + f"**{money(row['total'])}**). Bạn kiểm tra và bấm **Xác nhận giữ chỗ** nếu ưng ý nhé.{guest_note}"
        )
        return self.result(
            sid,
            reply,
            route="BOOKING_PROPOSAL",
            proposal=sess.proposal,
            suggestions=["Thử sân khác", "Xem mã giảm giá hôm nay", "Đổi khung giờ khác"],
        )

    # -------------------------------------------------------------------------
    # MAIN TURN PIPELINE (8 LAYERS: GUARDRAIL -> ROUTER -> RAG/ADVISOR/MCP -> TRACE -> MSSQL)
    # -------------------------------------------------------------------------

    async def turn(
        self,
        message: str,
        ctx: Dict[str, Any],
        sid: Optional[str] = None,
        token: Optional[str] = None,
        proposal_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        timer = SpanTimer()
        timer.start("total_e2e_ms")
        sid, sess = self.session(ctx, sid)

        async with sess.lock:
            # LAYER 6 TIER 1: InputGuardrail (< 5ms, BEFORE LLM / RAG / Tools)
            timer.start("guardrail_ms")
            is_safe, vtype, reject_msg = _check_input_guardrail(message)
            timer.stop("guardrail_ms")

            if not is_safe:
                timer.stop("total_e2e_ms")
                lats = timer.get_all()
                trace_id = self._record_trace(
                    sid,
                    sess,
                    intent_route="GUARDRAIL_BLOCKED",
                    cache_status="BYPASS",
                    latencies=lats,
                    metadata={"raw_query": message, "raw_reply": reject_msg, "violation_type": vtype},
                )
                reply = self.result(
                    sid,
                    reject_msg or "Yêu cầu vi phạm rào chắn an toàn của SPORTY AI.",
                    source="guardrail_blocked",
                    route="GUARDRAIL_BLOCKED",
                    guardrail_blocked=True,
                    violation_type=vtype,
                    trace_id=trace_id,
                    latency_breakdown=lats,
                    suggestions=[
                        "Tìm sân bóng đá Q7 tối nay",
                        "Xem mã giảm giá hôm nay",
                        "Chính sách giữ chỗ SPORTY",
                    ],
                )
                sess.messages.extend(
                    [{"role": "user", "content": redact(message)}, {"role": "assistant", "content": reply["reply_message"]}]
                )
                del sess.messages[:-30]
                await self._persist_turn_async(sid, sess, message, reply["reply_message"], "GUARDRAIL_BLOCKED")
                return reply

            # Lazy load user personalization for logged-in customer (once per session)
            if sess.owner is not None and token and sess.personalization is None:
                advisor = _get_booking_advisor()
                if advisor is not None:
                    try:
                        sess.personalization = await advisor.get_user_personalization(sess.owner, token)
                    except Exception:
                        sess.personalization = {"has_history": False}

            reply = await self.respond(sid, sess, message, token, proposal_id, timer)
            timer.stop("total_e2e_ms")
            lats = timer.get_all()

            # Merge any inner RAG/LLM span metrics
            for k in ("rag_retrieval_ms", "llm_total_ms", "cache_lookup_ms"):
                if reply.get(k) is not None and k not in lats:
                    lats[k] = float(reply.pop(k))
                else:
                    reply.pop(k, None)

            route_name = str(reply.get("route") or reply.get("source") or "BOOKING_ACTION")
            cache_stat = str(reply.get("cache_status") or "BYPASS")
            llm_ms_val = float(lats.get("llm_total_ms") or 0.0)
            used_ollama = bool(
                reply.get("ollama_used")
                or reply.get("source") in {"local_llm", "hybrid_nlu", "rag_hybrid_llm"}
                or reply.get("nlu_source") in {"hybrid_nlu", "model_nlu"}
            )
            reply["ollama_used"] = used_ollama
            reply["ollama_attempted"] = bool(used_ollama or llm_ms_val > 0)
            if used_ollama:
                reply["ollama_model_requested"] = self.model

            trace_id = reply.get("trace_id") or self._record_trace(
                sid,
                sess,
                intent_route=route_name,
                cache_status=cache_stat,
                latencies=lats,
                metadata={
                    "raw_query": message,
                    "raw_reply": reply.get("reply_message", ""),
                    "nlu_source": reply.get("nlu_source"),
                    "source": reply.get("source"),
                    "ollama_used": used_ollama,
                    "has_options": bool(reply.get("options")),
                    "has_proposal": bool(reply.get("proposal")),
                },
                error_flag=bool(reply.get("error")),
            )
            reply["trace_id"] = trace_id
            reply["latency_breakdown"] = lats
            if not reply.get("suggestions"):
                reply["suggestions"] = self._build_suggestions(sess, intent=route_name)

            sess.messages.extend(
                [{"role": "user", "content": redact(message)}, {"role": "assistant", "content": reply["reply_message"]}]
            )
            del sess.messages[:-30]

            await self._persist_turn_async(sid, sess, message, reply["reply_message"], route_name)
            return reply

    async def respond(
        self,
        sid: str,
        sess: Session,
        message: str,
        token: Optional[str],
        proposal_id: Optional[str],
        timer: SpanTimer,
    ) -> Dict[str, Any]:
        text = normalize(message)
        prefs = _booking_preferences(text, message)
        advisor = _get_booking_advisor()

        # 1. Explicit confirmation shortcut
        if confirmation(message):
            if sess.role == "guest" or not token:
                return self.result(
                    sid,
                    "Bạn cần **đăng nhập tài khoản khách hàng SPORTY** để xác nhận giữ chỗ và khóa giá nhé.",
                    route="AUTH_REQUIRED",
                    proposal=sess.proposal,
                    suggestions=["Xem chính sách giữ chỗ", "Tìm sân khác"],
                )
            if proposal_id and token:
                return await self.confirm_current(sid, sess, proposal_id, token)
            return self.result(
                sid,
                "Bạn chọn và bấm **Xác nhận giữ chỗ** ngay trên thẻ báo giá đang hiển thị nhé.",
                route="BOOKING_CONFIRM_HINT",
                proposal=sess.proposal,
            )

        # 2. Explicit reject / try another court
        if re.search(
            r"\b(?:khong dong y|dung dat|chua dat|khong dat|thoi dung|huy de xuat"
            r"|(?:dung|khoan|chua|khong) (?:xac nhan|chot|giu san|giu cho|khoa cho))\b",
            text,
        ):
            if ("san khac" in text or prefs.get("want_other_court")) and sess.proposal:
                sess.excluded.add(sess.proposal["fieldId"])
                sess.proposal = None
                sess.options = []
                return await self.offer(sid, sess, proactive=True, user_message=message, timer=timer)
            sess.proposal = None
            sess.options = []
            return self.result(
                sid,
                "Đã bỏ đề xuất vừa rồi. Bạn muốn tìm sân theo khung giờ, chi nhánh hay bộ môn khác?",
                route="BOOKING_ACTION",
                suggestions=self._build_suggestions(sess, intent="reset"),
            )

        # 3. Direct field name or smart selection ("chọn sân khuyên chọn", "chọn sân rẻ nhất")
        if sess.options:
            cleaned_sel = text.removeprefix("chon ").strip(" .!?")
            named = [i for i, opt in enumerate(sess.options, start=1) if normalize(opt["fieldName"]) == cleaned_sel]
            if len(named) == 1:
                sess.proposal = None
                return self.select(sid, sess, named[0])
            if re.search(r"\b(?:chon san khuyen chon|chon san de xuat|lay san khuyen chon|lay san tot nhat)\b", text):
                rec_idx = next((i for i, opt in enumerate(sess.options, start=1) if opt.get("recommended")), 1)
                sess.proposal = None
                return self.select(sid, sess, rec_idx)
            if re.search(r"\b(?:chon san re nhat|lay san re nhat)\b", text):
                cheap_idx = min(range(len(sess.options)), key=lambda i: sess.options[i]["total"]) + 1
                sess.proposal = None
                return self.select(sid, sess, cheap_idx)

        # 4. NLU Classification (Router + Hybrid NLU)
        timer.start("router_ms")
        decision, nlu_source, cls_llm_ms = await self.classify(message, sess.criteria)
        timer.stop("router_ms")
        if cls_llm_ms > 0:
            timer.record("llm_total_ms", cls_llm_ms)

        detected_intent = getattr(decision, "intent", None)
        if detected_intent == "decline":
            sess.proposal = None
            sess.options = []
            return self.result(
                sid,
                "Đã bỏ đề xuất vừa rồi. Bạn có thể tìm khung giờ hoặc sân khác khi sẵn sàng.",
                route="BOOKING_ACTION", nlu_source=nlu_source,
            )
        if detected_intent == "confirmation":
            return self.result(
                sid,
                "Bạn bấm **Xác nhận giữ chỗ** trên thẻ báo giá hiện hành khi đã kiểm tra thông tin nhé.",
                route="BOOKING_CONFIRM_HINT", proposal=sess.proposal, nlu_source=nlu_source,
            )

        # 5. CANCEL HOLD / MODIFY
        if decision.action == "cancel_or_modify" or prefs.get("want_cancel_hold"):
            if sess.holds:
                if sess.role == "guest" or not token:
                    return self.result(
                        sid,
                        "Bạn cần đăng nhập tài khoản khách hàng để hủy giữ chỗ nhé.",
                        route="AUTH_REQUIRED",
                    )
                target_pid = proposal_id if (proposal_id and proposal_id in sess.holds) else (
                    next(iter(sess.holds)) if len(sess.holds) == 1 else None
                )
                if target_pid:
                    return await self.cancel_hold_current(sid, sess, target_pid, token)
                return self.result(
                    sid,
                    "Bạn bấm nút **Hủy giữ chỗ** trên thẻ giữ chỗ tương ứng để giải phóng khung giờ nhé.",
                    route="BOOKING_CANCEL_HOLD",
                )
            sess.proposal = None
            return self.result(
                sid,
                "Hiện chưa có giữ chỗ nào đang hoạt động trong phiên này. Bạn muốn tìm sân hay khung giờ mới không?",
                route="BOOKING_CANCEL_HOLD",
                suggestions=["Tìm sân bóng đá tối nay", "Tìm sân cầu lông có mái che", "Xem mã giảm giá hôm nay"],
            )

        # 6. COMPARE OPTIONS
        if decision.action == "compare_options" or prefs.get("want_compare"):
            if sess.options:
                if advisor is not None:
                    summary = advisor.build_compare_summary(sess.options)
                else:
                    lines = [
                        f"• **Sân {i} – {o['fieldName']}** ({o['branchName']}): {o['startTime']}–{o['endTime']}, **{money(o['total'])}**"
                        for i, o in enumerate(sess.options[:3], start=1)
                    ]
                    summary = "So sánh nhanh các sân đang gợi ý:\n" + "\n".join(lines)

                cmp_ctx = {
                    "so_sanh_san": [
                        {
                            "so_thu_tu": i,
                            "ten_san": o["fieldName"],
                            "chi_nhanh": o["branchName"],
                            "khung_gio": f"{o['startTime']}-{o['endTime']}",
                            "gia_thue": f"{int(o['total']):,}".replace(",", ".") + " đ",
                            "khu_vuc": "Có mái che / trong nhà" if o.get("is_indoor") else "Ngoài trời",
                            "danh_gia_sao": o.get("rating"),
                            "khuyen_chon": bool(o.get("recommended")),
                            "nhan_noi_bat": (o.get("badges") or [])[:4],
                            "ly_do": str(o.get("advisor_reason") or "")[:100],
                        }
                        for i, o in enumerate(sess.options[:3], start=1)
                    ]
                }
                timer.start("llm_total_ms")
                final_cmp, _, cmp_llm_used = await self.synthesize_advice(message, cmp_ctx, summary)
                timer.stop("llm_total_ms")
                return self.result(
                    sid,
                    final_cmp,
                    source="local_llm" if cmp_llm_used else "business",
                    route="COMPARE_OPTIONS",
                    nlu_source=nlu_source,
                    ollama_used=cmp_llm_used,
                    options=[public_proposal(o) for o in sess.options],
                    suggestions=[f"Chọn sân {i}" for i in range(1, min(len(sess.options), 3) + 1)] + ["Rẻ hơn chút đi"],
                )
            if sess.criteria.get("sport"):
                return await self.offer(sid, sess, proactive=True, user_message=message, timer=timer)
            return self.result(
                sid,
                "Bạn cho mình biết bộ môn và chi nhánh hoặc khung giờ bạn quan tâm để mình liệt kê và so sánh các sân trống nhé!",
                route="COMPARE_OPTIONS",
                nlu_source=nlu_source,
                suggestions=["So sánh sân bóng đá Q1 tối nay", "So sánh sân cầu lông Thủ Đức", "Xem bảng giá thuê sân"],
            )

        # 7. HYBRID POLICY RAG (Pillar 4)
        if decision.action == "policy":
            hybrid_fn = _get_hybrid_policy_fn()
            branch_id = _kb_branch_id_from_name(decision.branch or sess.criteria.get("branch"))
            if hybrid_fn is not None:
                try:
                    async def _policy_ollama_infer(msgs: List[Dict[str, str]], **kw: Any) -> str:
                        return await self.infer(
                            msgs,
                            temperature=float(kw.get("temperature", 0.2)),
                            num_predict=int(kw.get("num_predict", 200)),
                            repeat_penalty=float(kw.get("repeat_penalty", 1.12)),
                            timeout_s=float(kw.get("timeout_s", 12.0)),
                        )

                    rag_res = await hybrid_fn(
                        message,
                        branch_id=branch_id,
                        persona_role=sess.role,
                        ollama_infer=_policy_ollama_infer,
                    )
                    src = rag_res.get("source") or "rag_extract"
                    c_stat = rag_res.get("cache_status") or "BYPASS"
                    ans = rag_res.get("answer") or NO_MATCH
                    cits = rag_res.get("citations") or []
                    rag_llm_ms = float(rag_res.get("llm_ms") or 0.0)
                    if rag_res.get("rag_retrieval_ms") is not None:
                        timer.record("rag_retrieval_ms", float(rag_res["rag_retrieval_ms"]))
                    if rag_llm_ms > 0:
                        timer.record("llm_total_ms", rag_llm_ms)
                    # Live-data guard: if hybrid RAG signals live price/availability query, route to live search!
                    if src == "rag_live_redirect" or (
                        src == "rag_no_match"
                        and re.search(r"\b(?:gia san|gia thue|san trong|con san)\b", text)
                        and decision.sport
                    ):
                        sess.criteria["sport"] = decision.sport
                        sess.quote_only = True
                        return await self.offer(sid, sess, proactive=True, user_message=message, timer=timer)
                    return self.result(
                        sid,
                        ans,
                        source=src,
                        route="FAQ_POLICY",
                        cache_status=c_stat,
                        citations=cits,
                        nlu_source=nlu_source,
                        ollama_used=bool(rag_llm_ms > 0 and src not in {"rag_no_match", "rag_extract", "rag_cache_hit"}),
                        suggestions=["Tìm sân bóng đá tối nay", "Xem mã giảm giá hôm nay", "Hỏi về bãi giữ xe"],
                    )
                except Exception as exc:
                    logger.debug(f"[Concierge] hybrid_policy_rag fallback: {exc}")

            t_rag = time.perf_counter()
            answer, docs = policy_answer(message)
            timer.record("rag_retrieval_ms", round((time.perf_counter() - t_rag) * 1000.0, 2))
            return self.result(
                sid,
                answer,
                source="rag_extract" if docs else "rag_no_match",
                route="FAQ_POLICY",
                citations=docs,
                nlu_source=nlu_source,
                suggestions=["Tìm sân bóng đá tối nay", "Xem mã giảm giá hôm nay", "Chính sách hoàn hủy"],
            )

        # 8. PROMOTIONS / VOUCHERS
        if decision.action == "check_promotions":
            timer.start("mcp_tool_ms")
            promos = []
            if advisor is not None:
                try:
                    promos = await advisor.get_available_promotions(
                        sport=decision.sport or sess.criteria.get("sport"),
                        branch_id=_branch_id_from_name(decision.branch or sess.criteria.get("branch")),
                    )
                except Exception:
                    promos = []
            timer.stop("mcp_tool_ms")
            if promos:
                lines = []
                for p in promos[:5]:
                    disc_txt = (
                        f"Giảm **{int(p['discount_percent'])}%**"
                        if p.get("discount_percent")
                        else (f"Giảm **{money(p['discount_amount'])}**" if p.get("discount_amount") else "Ưu đãi đặc biệt")
                    )
                    details = [x for x in (p.get("branch_name"), p.get("time_window"), p.get("sport_types")) if x]
                    det_str = f" ({' • '.join(details)})" if details else ""
                    lines.append(f"• **`{p['code']}`** — {disc_txt}{det_str}")
                reply_msg = "Các mã khuyến mãi **đang hiệu lực** trên SPORTY hôm nay:\n" + "\n".join(lines) + "\nBạn có thể bấm áp mã trực tiếp khi đặt sân nhé!"
                chips = [f"Áp mã {p['code']}" for p in promos[:2]] + ["Tìm sân bóng đá tối nay", "Tìm sân cầu lông"]
            else:
                reply_msg = "Hiện tại hệ thống chưa có mã khuyến mãi công khai nào đang mở cho điều kiện này. Tuy nhiên nhiều khung giờ thấp điểm buổi sáng/trưa đang có giá động tiết kiệm — bạn muốn mình kiểm tra giúp không?"
                chips = ["Tìm sân giá rẻ buổi sáng", "Tìm sân bóng đá tối nay", "Xem bảng giá thuê sân"]
            return self.result(
                sid,
                reply_msg,
                route="PROMOTIONS",
                nlu_source=nlu_source,
                promotions=promos,
                suggestions=chips[:4],
            )

        # 9. WEATHER ADVISORY (+ PROACTIVE INDOOR COURT SUGGESTIONS ON RAIN RISK)
        if decision.action == "weather_check":
            timer.start("mcp_tool_ms")
            bid = _branch_id_from_name(decision.branch or sess.criteria.get("branch"))
            sp = decision.sport or sess.criteria.get("sport")
            weather_adv = None
            if advisor is not None:
                try:
                    weather_adv = await advisor.get_weather_advisory(branch_id=bid, sport=sp)
                except Exception:
                    weather_adv = None
            timer.stop("mcp_tool_ms")

            if not weather_adv:
                return self.result(
                    sid,
                    "Chưa lấy được dữ liệu thời tiết chi tiết lúc này. Nếu sợ mưa, bạn có thể chọn các sân **có mái che / trong nhà** như Cầu lông hoặc Bóng rổ nhé!",
                    route="WEATHER_CHECK",
                    nlu_source=nlu_source,
                    suggestions=["Tìm sân cầu lông có mái che", "Tìm sân bóng rổ trong nhà"],
                )

            primary = weather_adv.get("primary") or {}
            b_label = primary.get("branch_name") or (BRANCH_KEY_TO_DISPLAY.get(decision.branch or "", "TP.HCM"))
            temp_c = primary.get("temperature_c")
            rain_p = primary.get("rain_probability")
            desc = primary.get("weather_description") or primary.get("condition") or ""
            lines = [f"🌤️ **Thời tiết khu vực {b_label}**: **{temp_c}°C**, xác suất mưa **{rain_p}%** ({desc})."]
            if weather_adv.get("warning_text"):
                lines.append(f"⚠️ {weather_adv['warning_text']}")
            else:
                lines.append("✅ Thời tiết thuận lợi cho cả sân ngoài trời lẫn trong nhà.")

            # If rain risk OR user asked for covered courts, proactively check indoor courts!
            indoor_opts: List[Dict[str, Any]] = []
            if weather_adv.get("is_rain_risk") or prefs.get("indoor_pref"):
                try:
                    now_vn = datetime.now(VIETNAM)
                    probe_date = (decision.date or now_vn.date()).isoformat()
                    probe_wins = self._default_candidate_windows(sess, Date.fromisoformat(probe_date), 60) or [("18:00", "19:00"), ("19:00", "20:00")]
                    probe_crit = {"date": probe_date, "branch": decision.branch}
                    indoor_opts, _ = await self.search_consultative(probe_crit, sess, probe_wins[:2], indoor_only=True)
                    if indoor_opts:
                        sess.options = indoor_opts
                        sess.criteria["date"] = probe_date
                        lines.append(f"Mình gợi ý sẵn **{len(indoor_opts)} sân có mái che / trong nhà** đang trống:")
                except Exception:
                    pass

            det_weather_msg = "\n".join(lines)
            w_ctx = {
                "chi_nhanh": b_label,
                "nhiet_do_c": temp_c,
                "xac_suat_mua_phan_tram": rain_p,
                "tinh_trang": str(desc)[:80],
                "canh_bao": str(weather_adv.get("warning_text") or "")[:120],
                "san_co_mai_che_goi_y": [
                    {
                        "ten_san": o["fieldName"],
                        "chi_nhanh": o["branchName"],
                        "khung_gio": f"{o['startTime']}-{o['endTime']}",
                        "gia_thue": f"{int(o['total']):,}".replace(",", ".") + " đ",
                    }
                    for o in indoor_opts[:3]
                ],
            }
            timer.start("llm_total_ms")
            final_w_msg, _, w_llm_used = await self.synthesize_advice(message, w_ctx, det_weather_msg)
            timer.stop("llm_total_ms")

            return self.result(
                sid,
                final_w_msg,
                source="local_llm" if w_llm_used else "business",
                route="WEATHER_CHECK",
                nlu_source=nlu_source,
                ollama_used=w_llm_used,
                weather_advisory=weather_adv,
                options=[public_proposal(o) for o in indoor_opts] if indoor_opts else None,
                suggestions=(
                    ["Chọn sân 1", "So sánh các sân", "Xem mã giảm giá hôm nay"]
                    if indoor_opts
                    else ["Tìm sân có mái che", "Tìm sân bóng đá tối nay", "Tìm sân cầu lông"]
                ),
            )

        # 10. MATCHMAKING / GHÉP KÈO
        if decision.action == "matchmaking_hint":
            timer.start("mcp_tool_ms")
            matches_list: List[Dict[str, Any]] = []
            if advisor is not None:
                try:
                    matches_list = await advisor.find_open_matchmaking(
                        sport=decision.sport or sess.criteria.get("sport"),
                        branch=decision.branch or sess.criteria.get("branch"),
                    )
                except Exception:
                    matches_list = []
            timer.stop("mcp_tool_ms")

            if matches_list:
                lines = []
                for m in matches_list[:5]:
                    split_txt = f" • ~**{money(m['split_price_per_player'])}/người**" if m.get("split_price_per_player") else ""
                    lines.append(
                        f"• **{m['title']}** ({m.get('sport_type')}) — {m.get('branch_name') or m.get('field_name')}, "
                        f"{format_booking_date(m.get('match_date'))} {m.get('time_slot')} ({m.get('current_players')}/{m.get('required_players')} người{split_txt})"
                    )
                reply_msg = (
                    f"🤝 Tìm thấy **{len(matches_list)} kèo ghép đội đang mở** trên SPORTY:\n"
                    + "\n".join(lines)
                    + "\nBạn có thể vào mục **Ghép kèo (/matchmaking)** để tham gia ngay hoặc tự đặt sân riêng!"
                )
            else:
                reply_msg = (
                    "Hiện chưa có kèo ghép đội mở nào khớp đúng bộ môn/chi nhánh bạn hỏi. "
                    "Bạn có thể vào mục **Ghép kèo (/matchmaking)** để tạo kèo chia tiền sân, hoặc để mình tìm sân trống cho nhóm bạn nhé!"
                )
            return self.result(
                sid,
                reply_msg,
                route="MATCHMAKING",
                nlu_source=nlu_source,
                matchmaking=matches_list,
                suggestions=["Tìm sân bóng đá tối nay", "Tìm sân cầu lông Q7", "Xem mã giảm giá hôm nay"],
            )

        # 10.5. TOURNAMENTS / GIẢI ĐẤU (100% LIVE, ZERO HALLUCINATION, 0% GPU)
        if decision.action == "check_tournaments":
            timer.start("mcp_tool_ms")
            tourn_info = _detect_tournament_query(message)
            req_sport = decision.sport or tourn_info.get("sport_type")
            req_branch = decision.branch or tourn_info.get("branch")
            req_bid = tourn_info.get("branch_id") or _branch_id_from_name(req_branch)
            query_info = {
                **tourn_info,
                "sport_type": req_sport,
                "branch": req_branch,
                "branch_id": req_bid,
            }
            live_tournaments: List[Dict[str, Any]] = []
            if advisor is not None:
                try:
                    live_tournaments = await advisor.resolve_tournaments_for_query(
                        query_info,
                        user_message=message,
                    )
                except Exception:
                    live_tournaments = []
            timer.stop("mcp_tool_ms")

            branch_display = BRANCH_KEY_TO_DISPLAY.get(req_branch or "") if req_branch else None
            if advisor is not None and hasattr(advisor, "format_tournaments_reply"):
                reply_msg = advisor.format_tournaments_reply(
                    live_tournaments,
                    user_message=message,
                    sport_type=req_sport,
                    branch_id=req_bid,
                    branch_name=branch_display,
                    want_rules=bool(tourn_info.get("want_rules")),
                    want_early_bird=bool(tourn_info.get("want_early_bird")),
                    want_prize=bool(tourn_info.get("want_prize")),
                )
            else:
                reply_msg = (
                    "Hiện tại SPORTY chưa tải được danh sách giải đấu trực tiếp. "
                    "Bạn có thể truy cập trang **/events** để xem đầy đủ các giải đấu đang mở và bật thông báo sớm nhé!"
                )

            chips = self._build_suggestions(sess, intent="check_tournaments")
            return self.result(
                sid,
                reply_msg,
                source="business",
                route="TOURNAMENTS",
                nlu_source=nlu_source,
                intent="check_tournaments",
                tournaments=live_tournaments,
                suggestions=chips,
            )

        # 11. GENERAL SPORTS KNOWLEDGE & SMALL TALK
        if decision.action in ("sports", "other"):
            if decision.action == "other":
                supported_sports = list(SPORT_KEY_TO_VN.values())
                sports_txt = ", ".join(supported_sports)
                pers = sess.personalization or {}
                pref_sport = pers.get("preferred_sport_vn") or SPORT_KEY_TO_VN.get(str(pers.get("preferred_sport") or ""), pers.get("preferred_sport"))
                greet_extra = f" Mình thấy bạn hay chơi **{pref_sport}** — muốn đặt lịch lại không?" if pref_sport else ""
                return self.result(
                    sid,
                    f"Chào bạn! Mình là trợ lý tư vấn đặt sân **SPORTY**. Mình có thể hỗ trợ tìm sân ({sports_txt}), "
                    f"kiểm tra giá động & mã giảm giá, xem thời tiết, ghép kèo hoặc giải đáp chính sách SPORTY.{greet_extra}",
                    source=nlu_source,
                    route="SMALL_TALK",
                    nlu_source=nlu_source,
                    suggestions=self._build_suggestions(sess, intent="other", supported_sports=supported_sports),
                )
            try:
                timer.start("llm_total_ms")
                answer = await self.infer(
                    sports_messages(redact(message)),
                    temperature=0.35,
                    num_predict=200,
                    repeat_penalty=1.15,
                    timeout_s=12.0,
                )
                timer.stop("llm_total_ms")
                if not answer.strip() or re.search(
                    r"sporty|\b(?:lich trong|san dang trong|giu cho thanh cong|da thanh toan|vnd|vietqr)\b|\d\s*(?:đ|dong)\b",
                    normalize(answer),
                ):
                    return self.result(
                        sid,
                        "Trợ lý có thể tra sân và giá khi bạn yêu cầu tìm sân. Bạn muốn hỏi thêm gì về luật chơi hay kỹ thuật tập luyện?",
                        source="rule_fallback",
                        route="SPORTS_KNOWLEDGE",
                    )
                return self.result(
                    sid,
                    redact(answer),
                    source="local_llm",
                    route="SPORTS_KNOWLEDGE",
                    nlu_source=nlu_source,
                    ollama_used=True,
                    suggestions=["Tìm sân tập luyện tối nay", "Xem bảng giá thuê sân"],
                )
            except (httpx.HTTPError, TimeoutError, KeyError, TypeError, ValueError):
                timer.stop("llm_total_ms")
                return self.result(
                    sid,
                    "Mô hình tư vấn kiến thức thể thao cục bộ tạm thời bận, nhưng bạn vẫn có thể tìm sân, xem giá và khuyến mãi ngay nhé!",
                    source="rule_fallback",
                    route="SPORTS_KNOWLEDGE",
                )

        # 12. DIRECT NUMBERED SELECTION
        if decision.action == "select":
            if not re.search(r"\b(?:chon|lay|san so|san thu)\b", text) and fallback_nlu(message).action != "select":
                return self.result(sid, "Bạn muốn chọn sân số mấy trong danh sách?", route="BOOKING_ACTION")
            sess.proposal = None
            return self.select(sid, sess, decision.selection)

        # 13. SEARCH / PRICE / CONSULT_RECOMMEND (WITH OPEN-ENDED CONSULTATION + HALF-HOUR HANDLING + CHEAPER HINT)
        previous = sess.proposal
        prev_options = list(sess.options or [])
        old_start, old_end = sess.criteria.get("start"), sess.criteria.get("end")
        values = decision.model_dump(mode="json", exclude_none=True, exclude={"action", "selection", "intent"})

        # Check half-hour duration request ("1 tiếng rưỡi", "1.5 giờ", "90 phút")
        raw_dur_min, is_half_hour = _booking_duration_detail(text)
        if is_half_hour:
            sess.proposal = None
            sess.options = []
            # Save any extracted sport/branch/date/start so next turn ("Đặt 1 tiếng" / "Đặt 2 tiếng") flows seamlessly!
            for k in ("sport", "branch", "date", "start", "budget", "surface", "court_format", "voucher"):
                if values.get(k) is not None:
                    sess.criteria[k] = values[k]
            period_h = booking_period(text, message)
            if period_h:
                sess.period = period_h
            return self.result(
                sid,
                "Hệ thống **SPORTY** hiện đặt sân theo từng **khung giờ tròn (1 tiếng hoặc 2 tiếng)** và chưa hỗ trợ khung lẻ 1 tiếng rưỡi (90 phút). "
                "Bạn muốn mình tìm khung **1 tiếng** hay **2 tiếng** nhé?",
                route="CONSULT_CLARIFY",
                nlu_source=nlu_source,
                suggestions=["Đặt 1 tiếng", "Đặt 2 tiếng", "Xem bảng giá thuê sân"],
            )

        # Save user preferences (indoor, per-hour budget, after_time)
        if prefs.get("indoor_pref") is True:
            sess.preferences["indoor_pref"] = True
            sess.preferences["outdoor_pref"] = False
        elif prefs.get("outdoor_pref") is True:
            sess.preferences["outdoor_pref"] = True
            sess.preferences["indoor_pref"] = False
        if prefs.get("after_time"):
            sess.preferences["after_time"] = prefs["after_time"]
            sess.criteria.pop("start", None)
            sess.criteria.pop("end", None)
            old_start = old_end = None
            values.pop("start", None)
            values.pop("end", None)
        elif values.get("start"):
            sess.preferences.pop("after_time", None)
        if values.get("budget") is not None:
            sess.preferences["per_hour_budget"] = _is_per_hour_budget(text)

        if decision.action == "price":
            sess.quote_only = True
        elif (detected_intent == "booking_request" or re.search(r"\b(?:tim san|dat san|giu san|giu cho)\b", text)
              or decision.action == "consult_recommend"):
            sess.quote_only = False

        duration = values.pop("duration_minutes", None) or sess.pending_duration
        corrected = fallback_nlu(message)
        period = booking_period(text, message)
        if period:
            sess.period = period
            if not prefs.get("after_time"):
                sess.preferences.pop("after_time", None)
        elif corrected.start and not prefs.get("after_time"):
            sess.preferences.pop("after_time", None)
        if period:
            bounds_map = {
                "sang": ("06:00", "12:00"),
                "trua": ("11:00", "14:00"),
                "chieu": ("12:00", "19:00"),
                "toi": ("18:00", "23:00"),
            }
            low, high = bounds_map.get(period, ("06:00", "23:00"))
            if not corrected.start and not corrected.end and old_start and (
                not low <= old_start < high or (old_end and old_end > high)
            ):
                sess.criteria.pop("start", None)
                sess.criteria.pop("end", None)
                old_start = old_end = None
                values.pop("start", None)
                values.pop("end", None)
        elif sess.period in ("trua", "chieu", "toi"):
            for key in ("start", "end"):
                if getattr(corrected, key):
                    val = getattr(corrected, key)
                    if sess.period == "trua":
                        hr_num = int(val[:2])
                        values[key] = f"{hr_num + 12:02d}{val[2:]}" if 1 <= hr_num <= 3 else val
                    else:
                        values[key] = afternoon_time(val)

        single_time = corrected.start and not corrected.end
        end_answer = re.search(r"\b(?:ket thuc|den|toi luc)\b", text) or (
            not old_end and re.fullmatch(r"(?:luc )?\d{1,2}(?:h\d{0,2}|:\d{2}| gio)(?: (?:sang|chieu|toi))?[.!]?", text)
        )
        if single_time and old_start and end_answer:
            values["end"] = (
                afternoon_time(corrected.start) if not period and old_start >= "12:00" else corrected.start
            )
            values.pop("start", None)

        start = values.get("start", old_start)
        if duration is not None:
            sess.criteria["duration_minutes"] = duration
        sess.pending_duration = duration if not start and "end" not in values else None

        if duration is None and "start" in values and not values.get("end") and old_start and old_end:
            duration = clock_minutes(old_end) - clock_minutes(old_start)
        if duration is not None and start and not values.get("end"):
            end = clock_minutes(start) + duration
            if end <= 23 * 60:
                values["end"] = f"{end // 60:02d}:{end % 60:02d}"
            else:
                sess.criteria.pop("end", None)
                sess.criteria.update(values)
                sess.proposal = None
                sess.options = []
                return self.result(
                    sid,
                    "Khung giờ đó vượt giờ đóng cửa **23:00**. Bạn chọn giờ bắt đầu sớm hơn nhé.",
                    route="CONSULT_CLARIFY",
                )

        # Reset flags
        if re.search(r"bo (?:ngan sach|gioi han gia)|khong gioi han", text):
            sess.criteria.pop("budget", None)
            sess.preferences.pop("per_hour_budget", None)
        if re.search(r"chi nhanh nao cung|bo chi nhanh", text):
            sess.criteria.pop("branch", None)
        if re.search(r"bo (?:ma|voucher)", text):
            sess.criteria.pop("voucher", None)
            values.pop("voucher", None)
        if re.search(r"\b(?:doi gio khac|doi khung gio|khung gio khac)\b", text) and not values.get("start"):
            sess.period = None
            sess.preferences.pop("after_time", None)
            sess.criteria.pop("start", None)
            sess.criteria.pop("end", None)
        if re.search(r"bo mat san|mat san nao cung", text):
            sess.criteria.pop("surface", None)
        if re.search(r"bo so nguoi|san may nguoi cung duoc", text):
            sess.criteria.pop("court_format", None)

        # Handle standalone "Áp mã CODE" when user hasn't started searching yet
        if values.get("voucher") and not sess.criteria.get("sport") and not values.get("sport"):
            sess.criteria["voucher"] = values["voucher"]
            _, _, supported_sports = await self._get_catalog_fields()
            return self.result(
                sid,
                f"Đã ghi nhận mã **`{values['voucher']}`**. Bạn muốn tìm sân môn nào ({', '.join(supported_sports or ['Bóng đá', 'Cầu lông', 'Tennis', 'Bóng rổ'])}) để mình áp mã tính giá ngay?",
                route="PROMOTIONS",
                nlu_source=nlu_source,
                suggestions=[f"Tìm sân {sp} tối nay" for sp in (supported_sports or ["Bóng đá", "Cầu lông"])[:3]],
            )

        # Handle "rẻ hơn chút đi" (`cheaper_hint`)
        cheaper_than: Optional[int] = None
        if prefs.get("cheaper_hint") and values.get("budget") is None:
            if previous and previous.get("total"):
                cheaper_than = int(previous["total"])
            elif prev_options:
                cheaper_than = int(min(o["total"] for o in prev_options))
            # Clear locked start/end so cheaper off-peak hours can be found!
            if not values.get("start"):
                sess.criteria.pop("start", None)
                sess.criteria.pop("end", None)
                sess.period = None

        sess.criteria.update(values)

        if prefs.get("want_other_court") or "san khac" in text:
            if previous:
                sess.excluded.add(previous["fieldId"])
            elif prev_options:
                sess.excluded.add(prev_options[0]["fieldId"])
        elif values and not prefs.get("cheaper_hint"):
            sess.excluded.clear()

        sess.proposal = None
        sess.options = []

        is_proactive = (
            decision.action == "consult_recommend"
            or bool(sess.period)
            or bool(prefs.get("indoor_pref"))
            or bool(prefs.get("cheaper_hint"))
            or bool(prefs.get("after_time"))
            or (bool(sess.criteria.get("sport")) and not sess.criteria.get("start"))
        )
        reply = await self.offer(
            sid,
            sess,
            proactive=is_proactive,
            cheaper_than=cheaper_than,
            indoor_only=bool(sess.preferences.get("indoor_pref")),
            user_message=message,
            timer=timer,
        )
        reply["nlu_source"] = nlu_source
        if detected_intent:
            reply["detected_intent"] = detected_intent
        return reply


# =============================================================================
# SHARED SERIALIZATION & UTILITY HELPERS
# =============================================================================


def public_proposal(proposal: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    if proposal is None:
        return None
    return {k: v for k, v in proposal.items() if k not in {"quoteVersion", "voucher"}}


def afternoon_time(value: str) -> str:
    hour = int(value[:2])
    return f"{hour + 12:02d}{value[2:]}" if 1 <= hour < 12 else value


def clock_minutes(value: str) -> int:
    return int(value[:2]) * 60 + int(value[3:])


def money(value: float) -> str:
    return f"{value:,.0f}".replace(",", ".") + " đ"


def business_error(response: httpx.Response) -> HTTPException:
    try:
        data = response.json()
    except ValueError:
        data = {}
    status = response.status_code
    code = data.get("code") or {
        400: "INVALID_BOOKING",
        401: "UNAUTHORIZED",
        403: "FORBIDDEN",
        404: "NOT_FOUND",
        409: "SLOT_CONFLICT",
        410: "HOLD_EXPIRED",
    }.get(status, "BOOKING_UNAVAILABLE")
    message = data.get("message") if status < 500 else "Dịch vụ đặt sân tạm thời không phản hồi."
    return HTTPException(
        status if status < 500 else 503,
        detail={"code": code, "message": message or "Không thể thực hiện yêu cầu."},
    )


booking_chat = BookingChat()
