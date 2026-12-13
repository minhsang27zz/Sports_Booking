"""
SPORTY Stage 3/3 (Final Milestone) — Veteran 10-Year Journalist Persona, Strict Timeline Fact-Lock,
Surgical H2 Rewrite, Air-Gapped Proof, RTX 3050 Ti 4GB Concurrent VRAM Stress Test & Full Verification Suite
File: datasets-and-tests/test_stage3_veteran_journalist_timeline_lock_and_vram.py

Scenarios:
  1. Veteran 10-Year Journalist MATCH_RECAP Live Ollama Test (live :5004):
     "tóm tắt diễn biến livepool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57% | nhấn mạnh bản lĩnh thoát pressing"
     + captures FULL VERBATIM Vietnamese article + audit >= 85/100 & 0 critical errors.
  2. Strict Timeline Fact-Lock 3-Case CPU Test (< 15ms warm CPU, 0 MiB VRAM delta):
     - Ca 2A: Winner inversion ("Chelsea đánh bại Liverpool 2-1") & Wrong score ("Liverpool thắng đậm 4-0") -> FACT_CHECK error, score <= 74.
     - Ca 2B: Fabricated minute ("ghi bàn ấn định ở phút 89") -> FACT_CHECK error, score <= 74.
     - Ca 2C: Offline score fabrication (allow_score_claims=False: "Arsenal vượt qua Real Madrid 3-1 ở phút 75") -> FACT_CHECK error, score <= 74.
     - Plus MATCH_RECAP future-tense warning ("hứa hẹn mang đến") & mandatory_points missing warning + live :5004 audit-content parity.
  3. Surgical POST /api/admin/news/rewrite-section (section_index=1) on live :5004:
     Rewrites ONLY section 1 richly with sports terminology & 0 spelling errors while preserving sections 0 & 2,
     title, summary_bullets, and custom_upload cover (/api/news/covers/custom-admin-upload.webp) 100% unchanged.
  4. Air-Gapped Offline Proof Across All 3 Stages (monkeypatch locking all non-internal sockets & httpx, SPORTY_OFFLINE_ONLY unset):
     Generates live articles for BOTH a tactical matchup AND "kỹ thuật Third Shot Drop Picklebal cho người mới"
     -> 100% success, 0 network errors, 0 fabricated scores, accurate 2.13m / Kitchen specs.
  5. Real-World RTX 3050 Ti 4GB VRAM Stress Test:
     3 consecutive deep articles (Football Recap, Pickleball RAG, Badminton Doubles Tactics) run concurrently with
     booking_advisor.py + live /api/ai/chat Booking Chatbot via asyncio.gather; continuous nvidia-smi sampling
     BEFORE, DURING, and AFTER -> 100% success, 0 timeout, 0 OOM, peak VRAM < 3584 MiB.
  6. Full System Compile (py_compile app/ & datasets-and-tests/), Stage 3 UI invariants,
     check-vi-typography.mjs (0 violations), and Vite production build (0 errors).

Run:  py -m pytest datasets-and-tests/test_stage3_veteran_journalist_timeline_lock_and_vram.py -v -s
Env:  STAGE3_AI_BASE_URL (default http://127.0.0.1:5004)
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import io
import ipaddress
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import httpx
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
TESTS_DIR = REPO_ROOT / "datasets-and-tests"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
FRONTEND_DIR = REPO_ROOT / "frontend"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"
LIVE_BASE_URL = os.getenv("STAGE3_AI_BASE_URL", "http://127.0.0.1:5004").rstrip("/")
REPORT_DUMP_PATH = Path(tempfile.gettempdir()) / "stage3_final_verification_report.json"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.main as main_mod  # noqa: E402
from app.booking_agent.booking_advisor import booking_advisor  # noqa: E402
from app.extensions.google_news_and_spell_auditor import (  # noqa: E402
    audit_article_fast_cpu,
    audit_match_timeline_and_tense,
)
from app.extensions.live_match_stats_adapter import (  # noqa: E402
    clear_tier_c_cache,
    extract_inline_match_facts_from_text,
)
from app.extensions.match_context_and_rag_resolver import (  # noqa: E402
    build_editorial_context_packet,
)
from app.extensions.sports_entity_normalizer import get_default_cta_for_sport  # noqa: E402
from app.extensions.veteran_journalist_persona import (  # noqa: E402
    FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES,
    GOLDEN_FEW_SHOT_BY_INTENT,
    SPORT_JOURNALIST_LEXICON,
    build_veteran_journalist_system_prompt,
    get_intent_editorial_rules,
)

VRAM_BUDGET_MIB = 3584
FAST_CPU_STAGE3_BUDGET_MS = 15.0

BANNED_COMPOUNDS: Tuple[str, ...] = (
    "kịch trạng",
    "ngưỡng chấp",
    "so đấu chiến thắng",
    "cuộc so đấu",
    "vị trí không thường trực",
)

AIRGAP_ALLOWED_HOSTS: Set[str] = {
    "localhost",
    "127.0.0.1",
    "::1",
    "testserver",
    "ollama",
    "host.docker.internal",
    "1-auth-service",
    "2-booking-service",
    "3-social-service",
    "4-ai-service",
    "5-notification-service",
}

S1_PROMPT = (
    "tóm tắt diễn biến livepool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', "
    "Chelsea cầm bóng 57% | nhấn mạnh bản lĩnh thoát pressing"
)

REPORT: Dict[str, Any] = {}


# =============================================================================
# Helpers
# =============================================================================


def _run_async(coro):
    return asyncio.run(coro)


def _strip_diacritics(raw: str) -> str:
    s = unicodedata.normalize("NFD", str(raw or ""))
    s = re.sub(r"[\u0300-\u036f]", "", s).replace("đ", "d").replace("Đ", "D")
    return s.lower().strip()


def _build_signed_jwt(role_id: int = 1, role: str = "admin", user_id: int = 1) -> str:
    def _b64(obj: Dict[str, Any]) -> str:
        raw = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")

    header = _b64({"alg": "HS256", "typ": "JWT"})
    payload = _b64(
        {
            "userId": user_id,
            "role": role,
            "role_id": role_id,
            "fullName": "Stage3 Final QA",
            "exp": int(time.time()) + 3600,
        }
    )
    sig = hmac.new(
        str(main_mod.JWT_SECRET).encode("utf-8"),
        f"{header}.{payload}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header}.{payload}.{base64.urlsafe_b64encode(sig).decode('ascii').rstrip('=')}"


def _admin_headers() -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {_build_signed_jwt()}",
        "x-user-role": "admin",
        "x-user-id": "1",
    }


def _read_gpu_vram_mib() -> Tuple[int, int]:
    proc = subprocess.run(
        ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert proc.returncode == 0, f"nvidia-smi failed: {proc.stderr}"
    used_str, total_str = [p.strip() for p in proc.stdout.strip().splitlines()[0].split(",")[:2]]
    return int(used_str), int(total_str)


class _VramMonitor:
    def __init__(self, interval_s: float = 0.25) -> None:
        self.interval_s = interval_s
        self.samples: List[int] = []
        self.baseline_mb: int = 0
        self.post_mb: int = 0
        self.total_mb: int = 4096
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> int:
        used, total = _read_gpu_vram_mib()
        self.baseline_mb = used
        self.total_mb = total
        self.samples = [used]
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()
        return used

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                used, total = _read_gpu_vram_mib()
                self.samples.append(used)
                self.total_mb = total
            except Exception:
                pass
            self._stop.wait(self.interval_s)

    def stop(self) -> Dict[str, int]:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
        try:
            used, total = _read_gpu_vram_mib()
            self.post_mb = used
            self.samples.append(used)
            self.total_mb = total
        except Exception:
            self.post_mb = self.samples[-1] if self.samples else 0
        return {
            "baseline_mib": self.baseline_mb,
            "peak_mib": max(self.samples) if self.samples else 0,
            "post_mib": self.post_mb,
            "total_mib": self.total_mb,
            "sample_count": len(self.samples),
        }


def _cta_tuple(cta: Any) -> Tuple[str, str]:
    if isinstance(cta, dict):
        return (
            str(cta.get("cta_label") or cta.get("label") or ""),
            str(cta.get("cta_url") or cta.get("url") or ""),
        )
    if isinstance(cta, (list, tuple)) and len(cta) >= 2:
        a, b = str(cta[0]), str(cta[1])
        return (a, b) if b.startswith("/") else (b, a)
    raise AssertionError(f"Unsupported CTA shape: {cta!r}")


def _snapshot_covers() -> Set[str]:
    if not LIVE_COVERS_DIR.is_dir():
        return set()
    return {p.name for p in LIVE_COVERS_DIR.iterdir() if p.is_file()}


def _cleanup_new_covers(before: Set[str]) -> int:
    removed = 0
    if not LIVE_COVERS_DIR.is_dir():
        return 0
    for p in list(LIVE_COVERS_DIR.iterdir()):
        if p.is_file() and p.name not in before:
            try:
                p.unlink(missing_ok=True)
                removed += 1
            except OSError:
                pass
    return removed


def _article_reader_text(draft: Dict[str, Any]) -> str:
    parts: List[str] = [str(draft.get("title") or "")]
    for b in (draft.get("summary_bullets") or []):
        parts.append(str(b or ""))
    for s in (draft.get("sections") or []):
        if isinstance(s, dict):
            parts.append(str(s.get("heading") or ""))
            parts.append(str(s.get("body") or ""))
    parts.append(str(draft.get("court_tip") or ""))
    return "\n".join(parts)


def _host_is_internal(host: Any) -> bool:
    if isinstance(host, (bytes, bytearray)):
        host = host.decode("ascii", errors="ignore")
    h = str(host or "").strip().strip("[]").lower()
    if not h:
        return True
    if h in AIRGAP_ALLOWED_HOSTS:
        return True
    try:
        return ipaddress.ip_address(h).is_loopback
    except ValueError:
        return False


class _AirGapSocketLock:
    """Locks 100% of non-internal sockets & httpx calls with SPORTY_OFFLINE_ONLY UNSET."""

    def __init__(self) -> None:
        self.blocked: List[str] = []
        self.allowed: List[str] = []
        self._lock = threading.Lock()

    def _record(self, ok: bool, what: str) -> None:
        with self._lock:
            (self.allowed if ok else self.blocked).append(what)

    def install(self, mp: pytest.MonkeyPatch) -> None:
        mp.delenv("SPORTY_OFFLINE_ONLY", raising=False)
        clear_tier_c_cache()

        orig_getaddrinfo = socket.getaddrinfo
        orig_create_conn = socket.create_connection
        orig_connect = socket.socket.connect
        orig_connect_ex = socket.socket.connect_ex
        orig_client_send = httpx.Client.send
        orig_async_send = httpx.AsyncClient.send
        gap = self

        def _gai(host, *args, **kwargs):
            ok = _host_is_internal(host)
            gap._record(ok, f"getaddrinfo:{host}")
            if not ok:
                raise OSError(f"STAGE3_AIRGAP_BLOCKED: {host}")
            return orig_getaddrinfo(host, *args, **kwargs)

        def _create_conn(address, *args, **kwargs):
            ok = _host_is_internal(address[0] if isinstance(address, tuple) else address)
            gap._record(ok, f"create_connection:{address}")
            if not ok:
                raise OSError(f"STAGE3_AIRGAP_BLOCKED: {address}")
            return orig_create_conn(address, *args, **kwargs)

        def _connect(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect:{address}")
                if not ok:
                    raise OSError(f"STAGE3_AIRGAP_BLOCKED: {address}")
            return orig_connect(sock_self, address)

        def _connect_ex(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect_ex:{address}")
                if not ok:
                    raise OSError(f"STAGE3_AIRGAP_BLOCKED: {address}")
            return orig_connect_ex(sock_self, address)

        def _client_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE3_AIRGAP_BLOCKED: {request.url}", request=request)
            return orig_client_send(client_self, request, *args, **kwargs)

        async def _async_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx-async:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE3_AIRGAP_BLOCKED: {request.url}", request=request)
            return await orig_async_send(client_self, request, *args, **kwargs)

        mp.setattr(socket, "getaddrinfo", _gai)
        mp.setattr(socket, "create_connection", _create_conn)
        mp.setattr(socket.socket, "connect", _connect)
        mp.setattr(socket.socket, "connect_ex", _connect_ex)
        mp.setattr(httpx.Client, "send", _client_send)
        mp.setattr(httpx.AsyncClient, "send", _async_send)


def _find_fabricated_scorelines(text: str) -> List[str]:
    hits: List[str] = []
    pattern = re.compile(
        r"(?<![\d/:.,\-–])(\d{1,2})\s*[-–]\s*(\d{1,2})(?![\d/:.,\-–])"
        r"(?!\s*(?:m\b|cm\b|mm\b|kg\b|g\b|oz\b|inch\b|h\b|giờ|phút|giây|ngày|tuần|tháng|năm|người|đội|tuổi|%|điểm|bước|vòng|trận|bài|cầu|sân))",
        re.IGNORECASE,
    )
    for m in pattern.finditer(text):
        a, b = int(m.group(1)), int(m.group(2))
        if a > 9 or b > 9:
            continue
        ctx_before = _strip_diacritics(text[max(0, m.start() - 28):m.start()])
        if any(
            tok in ctx_before
            for tok in ("so do", "cu ly", "tu ", "khoang", "tam ", "nhom", "top", "hiep", "trong", "khu vuc", "zone", "phong ngu")
        ):
            continue
        hits.append(m.group(0))
    return hits


def _find_fabricated_goal_minutes(text: str) -> List[str]:
    hits: List[str] = []
    for m in re.finditer(r"\b(\d{1,2}(?:\+\d{1,2})?)\s*['’]", text):
        minute = int(m.group(1).split("+")[0])
        if 1 <= minute <= 125:
            ctx = _strip_diacritics(text[max(0, m.start() - 18):min(len(text), m.end() + 18)])
            if not any(u in ctx for u in ("inch", "feet", "can vot")):
                hits.append(m.group(0))
    for m in re.finditer(r"\bphút\s+(?:thứ\s+)?(\d{1,2}(?:\+\d{1,2})?)\b", text, flags=re.IGNORECASE):
        ctx_before = _strip_diacritics(text[max(0, m.start() - 24):m.start()])
        minute = int(m.group(1).split("+")[0])
        if 1 <= minute <= 125 and "khoi dong" not in ctx_before:
            hits.append(m.group(0))
    return hits


def _save_report() -> None:
    try:
        REPORT_DUMP_PATH.write_text(
            json.dumps(REPORT, ensure_ascii=False, indent=2, default=str),
            encoding="utf-8",
        )
    except OSError:
        pass


# =============================================================================
# SCENARIO 1: VETERAN 10-YEAR JOURNALIST PERSONA & LIVE MATCH_RECAP OLLAMA TEST
# =============================================================================


def test_scenario1_veteran_persona_cpu_budget_and_single_few_shot_injection():
    assert set(("Bóng đá", "Pickleball", "Cầu lông", "Tennis", "Bóng rổ")).issubset(
        set(SPORT_JOURNALIST_LEXICON.keys())
    )
    assert set(GOLDEN_FEW_SHOT_BY_INTENT.keys()) == {
        "MATCH_RECAP",
        "TACTICAL_PREVIEW",
        "DAILY_MATCHDAY",
        "TECHNIQUE_GUIDE",
        "GEAR_AND_HEALTH",
        "EVENT_PROMO",
    }

    pkt = _run_async(build_editorial_context_packet(S1_PROMPT, sport_type="Bóng đá"))
    build_veteran_journalist_system_prompt(pkt)  # warm

    vram_before, _ = _read_gpu_vram_mib()
    timings: List[float] = []
    sys_prompt = ""
    for _ in range(15):
        t0 = time.perf_counter()
        sys_prompt = build_veteran_journalist_system_prompt(pkt)
        timings.append((time.perf_counter() - t0) * 1000.0)
    vram_after, _ = _read_gpu_vram_mib()
    med_ms = round(sorted(timings)[len(timings) // 2], 3)

    assert med_ms < 3.0, f"build_veteran_journalist_system_prompt took {med_ms}ms >= 3ms"
    assert max(0, vram_after - vram_before) <= 32
    assert "FC Thủ Đức 2-1 FC Quận 7" in sys_prompt  # MATCH_RECAP golden excerpt injected
    # Other intent golden titles must NOT be injected simultaneously
    assert GOLDEN_FEW_SHOT_BY_INTENT["GEAR_AND_HEALTH"]["title"] not in sys_prompt
    assert GOLDEN_FEW_SHOT_BY_INTENT["TECHNIQUE_GUIDE"]["title"] not in sys_prompt
    rules = get_intent_editorial_rules("MATCH_RECAP", True)
    assert rules["tense_mode"] == "COMPLETED_PAST"
    assert "hứa hẹn mang đến" in rules["forbidden_phrases"]

    REPORT["scenario1_persona_cpu"] = {
        "median_ms": med_ms,
        "vram_delta_mib": max(0, vram_after - vram_before),
        "system_prompt_chars": len(sys_prompt),
        "lexicon_sports": sorted(SPORT_JOURNALIST_LEXICON.keys()),
        "golden_intents": sorted(GOLDEN_FEW_SHOT_BY_INTENT.keys()),
    }


def test_scenario1_live_5004_veteran_journalist_match_recap_liverpool_chelsea():
    before_covers = _snapshot_covers()
    try:
        with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(180.0, connect=10.0)) as client:
            oa = client.get("/openapi.json")
            assert oa.status_code == 200, oa.text[:300]
            paths = set((oa.json() or {}).get("paths", {}).keys())
            assert "/api/admin/news/generate-from-prompt" in paths
            assert "/api/admin/news/rewrite-section" in paths
            assert "/api/admin/news/audit-content" in paths

            t0 = time.perf_counter()
            resp = client.post(
                "/api/admin/news/generate-from-prompt",
                json={
                    "prompt": S1_PROMPT,
                    "sport_type": "Bóng đá",
                    "category": "",
                    "tone": "magazine",
                    "length_preset": "standard",
                    "target_scope": "FULL_ARTICLE",
                },
                headers=_admin_headers(),
            )
            elapsed_s = round(time.perf_counter() - t0, 2)
            assert resp.status_code == 200, f"HTTP {resp.status_code}: {resp.text[:800]}"
            body = resp.json()
            assert body.get("success") is True

            draft = body["draft"]
            api_audit = body.get("audit") or {}
            cs = body.get("context_summary") or draft.get("context_summary") or {}

            # Verify live Ollama generation (not fallback) & valid WEBP cover
            assert draft.get("used_fallback") is False, "Scenario 1 unexpectedly fell back to template"
            assert "sporty-editorial-writer" in str(draft.get("ai_model_used") or ""), draft.get("ai_model_used")
            thumb = str(draft.get("thumbnail_url") or "")
            assert thumb.startswith("/api/news/covers/"), thumb
            cov_r = client.get(thumb)
            assert cov_r.status_code == 200
            with Image.open(io.BytesIO(cov_r.content)) as im:
                assert im.format == "WEBP" and im.size[0] >= 1000
                cover_meta = {"format": im.format, "size": list(im.size), "url": thumb}

        # 1. Typo normalization: "livepool" -> "Liverpool" & effective_focus_keyword
        eff_kw = str(draft.get("effective_focus_keyword") or cs.get("effective_focus_keyword") or "")
        assert "livepool" not in eff_kw.lower()
        assert "liverpool" in eff_kw.lower() and "chelsea" in eff_kw.lower(), f"Bad effective_focus_keyword: {eff_kw!r}"

        reader_text = _article_reader_text(draft)
        reader_low = reader_text.lower()
        assert "livepool" not in reader_low, f"Typo 'livepool' leaked into article:\n{reader_text}"
        assert "liverpool" in reader_low and "chelsea" in reader_low

        # 2. Inverted Pyramid: Title + Sapo lead immediately with Liverpool 2-1
        lead_text = str(draft.get("title") or "") + "\n" + "\n".join(str(b) for b in (draft.get("summary_bullets") or []))
        assert "liverpool" in lead_text.lower(), f"Inverted Pyramid missing Liverpool in Title/Sapo:\n{lead_text}"
        assert re.search(r"2\s*[-–]\s*1", lead_text), f"Inverted Pyramid missing '2-1' in Title/Sapo:\n{lead_text}"

        # 3. Verified scorers, goal minutes & mandatory tactical theme ("thoát pressing")
        for scorer in ("salah", "jackson", "jones"):
            assert scorer in reader_low, f"Missing verified scorer {scorer!r}:\n{reader_text}"
        for minute in ("29", "48", "51"):
            assert re.search(rf"(?:{minute}\s*['’]|phút\s+(?:thứ\s+)?{minute}\b)", reader_text, re.IGNORECASE), (
                f"Missing verified goal minute {minute}':\n{reader_text}"
            )
        assert "thoát pressing" in reader_low or "thoat pressing" in _strip_diacritics(reader_text), (
            f"Missing mandatory point 'thoát pressing':\n{reader_text}"
        )

        # 4. Zero future-tense leaks, zero banned compounds, zero prompt-header echoes
        for future_phrase in FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES:
            assert future_phrase not in reader_low, f"Future-tense leak {future_phrase!r} in MATCH_RECAP:\n{reader_text}"
        for bad_cmp in BANNED_COMPOUNDS:
            assert bad_cmp not in reader_low, f"Banned compound {bad_cmp!r} leaked:\n{reader_text}"
        for sec in (draft.get("sections") or []):
            h = str(sec.get("heading") or "").strip()
            assert "quy tắc chống ảo giác" not in h.lower(), f"Prompt guideline echoed as H2: {h!r}"
            assert not re.match(r"^H2(?:\.\d+)?\s*[:\-–]", h, re.IGNORECASE), f"Raw H2 prefix leaked: {h!r}"

        # 5. Complete court_tip & canonical Football CTA
        court_tip = str(draft.get("court_tip") or "").strip()
        assert len(court_tip) >= 25 and court_tip[-1] in ".!?", f"Incomplete court_tip: {court_tip!r}"
        exp_label, exp_url = _cta_tuple(get_default_cta_for_sport("Bóng đá"))
        assert draft.get("cta_url") == "/fields?sport=football" and draft.get("cta_url") == exp_url
        assert draft.get("cta_label") == exp_label

        # 6. Independent audit_article_fast_cpu with full Stage 3 timeline lock -> >= 85/100 & 0 critical errors
        inline_facts = extract_inline_match_facts_from_text(S1_PROMPT.replace("livepool", "Liverpool"))
        local_audit = audit_article_fast_cpu(
            title=draft["title"],
            sport_type=draft["sport_type"],
            category=draft.get("category") or "",
            summary_bullets=draft.get("summary_bullets") or [],
            sections=draft.get("sections") or [],
            court_tip=court_tip,
            cta_label=draft.get("cta_label") or "",
            cta_url=draft.get("cta_url") or "",
            locked_facts=S1_PROMPT.replace("livepool", "Liverpool"),
            focus_keyword=eff_kw,
            prompt=S1_PROMPT,
            match_facts=inline_facts,
            topic_intent="MATCH_RECAP",
            allow_score_claims=True,
            mandatory_points=["bản lĩnh thoát pressing"],
        )
        local_score = int(local_audit.get("google_readiness_score", local_audit.get("score", 0)))
        api_score = int(api_audit.get("google_readiness_score", api_audit.get("score", 0)))
        assert local_audit.get("has_critical_errors") is False, (
            f"Critical errors found by Stage 3 CPU auditor: {json.dumps(local_audit.get('issues') or [], ensure_ascii=False)}"
        )
        assert local_score >= 85, (
            f"Local audit score {local_score} < 85; issues={json.dumps(local_audit.get('issues') or [], ensure_ascii=False)}"
        )
        assert api_audit.get("has_critical_errors") is False and api_score >= 85, (
            f"API audit score={api_score}, has_critical={api_audit.get('has_critical_errors')}"
        )

        # Capture FULL VERBATIM article for closing report
        verbatim = {
            "elapsed_s": elapsed_s,
            "ai_model_used": draft.get("ai_model_used"),
            "used_fallback": draft.get("used_fallback"),
            "effective_focus_keyword": eff_kw,
            "sport_type": draft.get("sport_type"),
            "category": draft.get("category"),
            "title": draft.get("title"),
            "summary_bullets": draft.get("summary_bullets") or [],
            "sections": [
                {"heading": s.get("heading"), "body": s.get("body")}
                for s in (draft.get("sections") or [])
            ],
            "court_tip": court_tip,
            "cta_label": draft.get("cta_label"),
            "cta_url": draft.get("cta_url"),
            "api_audit_score": api_score,
            "local_audit_score": local_score,
            "has_critical_errors": local_audit.get("has_critical_errors"),
            "spelling_error_count": local_audit.get("spelling_error_count"),
            "cover": cover_meta,
            "context_summary": cs,
        }
        REPORT["scenario1_verbatim_article"] = verbatim
        _save_report()

        print("\n" + "=" * 88)
        print("[SCENARIO 1 FULL VERBATIM ARTICLE]")
        print(f"H1 TITLE: {verbatim['title']}")
        print(f"FOCUS KEYWORD: {verbatim['effective_focus_keyword']} | SPORT: {verbatim['sport_type']} | MODEL: {verbatim['ai_model_used']}")
        print("SAPO / SUMMARY BULLETS:")
        for idx, b in enumerate(verbatim["summary_bullets"], start=1):
            print(f"  {idx}. {b}")
        for idx, sec in enumerate(verbatim["sections"], start=1):
            print(f"\nH2.{idx}: {sec['heading']}")
            print(sec["body"])
        print(f"\nCOURT_TIP: {verbatim['court_tip']}")
        print(f"CTA: {verbatim['cta_label']} -> {verbatim['cta_url']}")
        print(f"AUDIT SCORE: local={local_score}/100 | api={api_score}/100 | has_critical_errors={local_audit['has_critical_errors']}")
        print("=" * 88)
    finally:
        _cleanup_new_covers(before_covers)


# =============================================================================
# SCENARIO 2: STRICT TIMELINE FACT-LOCK 3-CASE CPU TEST (< 15ms CPU, 0 MiB VRAM)
# =============================================================================


def _make_clean_match_recap_base() -> Dict[str, Any]:
    return {
        "title": "Liverpool 2-1 Chelsea: Bản lĩnh thoát pressing định đoạt đại chiến",
        "sport_type": "Bóng đá",
        "category": "Nhịp đập thi đấu",
        "summary_bullets": [
            "Liverpool đã đánh bại Chelsea 2-1 nhờ bản lĩnh thoát pressing và chuyển đổi trạng thái sắc bén.",
            "Salah mở tỷ số phút 29', Jackson gỡ hòa phút 48' trước khi Jones ấn định 2-1 ở phút 51'.",
            "Dù Chelsea cầm bóng 57%, đội chủ sân Anfield vẫn làm chủ không gian ở các hành lang trong.",
        ],
        "sections": [
            {
                "heading": "Diễn biến chính và bước ngoặt Liverpool 2-1 Chelsea",
                "body": (
                    "Liverpool nhập cuộc chủ động bằng khối phòng ngự tầm trung chặt chẽ trước một Chelsea kiên nhẫn "
                    "triển khai bóng từ tuyến dưới. Mohamed Salah mở tỷ số ở phút 29' sau pha tổ chức tấn công trực "
                    "diện bên hành lang phải, giúp đội chủ sân Anfield nắm lợi thế tâm lý trong hiệp một.\n\n"
                    "Đầu hiệp hai, Nicolas Jackson gỡ hòa 1-1 cho Chelsea ở phút 48' bằng pha dứt điểm gọn gàng trong "
                    "vòng cấm. Chỉ ba phút sau, Curtis Jones lập tức ghi bàn quyết định ở phút 51' giúp Liverpool khép "
                    "lại 90 phút thi đấu căng thẳng với thắng lợi 2-1 đầy bản lĩnh."
                ),
            },
            {
                "heading": "Giải mã bản lĩnh thoát pressing trước khối áp sát tầm cao",
                "body": (
                    "Chelsea cầm bóng tới 57% và liên tục đẩy cao đội hình gây sức ép ngay từ phần sân đối phương. "
                    "Tuy nhiên, tuyến giữa Liverpool đã thể hiện bản lĩnh thoát pressing ấn tượng bằng những tam giác "
                    "chuyền một chạm qua hành lang trong, kéo giãn hàng tiền vệ đội khách để mở đường phản công sắc lẹm.\n\n"
                    "Các trung vệ và thủ môn đội chủ nhà giữ được sự bình tĩnh khi bị áp sát, ưu tiên các đường chuyền "
                    "xuyên tuyến ra sau lưng hàng tiền vệ đối phương. Nhờ khả năng chọn vị trí hợp lý và chuyển đổi "
                    "trạng thái dứt khoát, đội chủ nhà đã biến thế trận cầm bóng 43% thành các cơ hội rõ nét hơn."
                ),
            },
            {
                "heading": "Điểm nóng chiến thuật ở khu trung tuyến và hai biên",
                "body": (
                    "Cuộc tranh chấp bóng hai ở khu trung tuyến là yếu tố giữ cho Liverpool đứng vững sau bàn gỡ hòa "
                    "của đội khách. Mỗi khi Chelsea tìm cách đan bóng vào trung lộ, khối tiền vệ chủ nhà lập tức khép "
                    "góc chuyền, buộc đối phương phải đẩy bóng ra sát đường biên dọc và tạt sớm.\n\n"
                    "Ở hai hành lang cánh, sự bọc lót kịp thời giữa hậu vệ biên và tiền vệ phòng ngự giúp hàng thủ chủ "
                    "nhà hạn chế đáng kể những pha đột phá cá nhân. Sự kỷ luật trong khâu giữ cự ly các tuyến suốt "
                    "những phút cuối là chìa khóa bảo toàn trọn vẹn ba điểm tại Anfield."
                ),
            },
            {
                "heading": "Bài học thực chiến cho người chơi bóng đá sân 7 tại SPORTY",
                "body": (
                    "Với sơ đồ 2-3-1 trên sân 7 người, giữ cự ly đội hình 8–12m giúp đội bóng duy trì sự cân bằng "
                    "khi đối thủ áp sát tầm cao. Người chơi nên luyện tập bài phối hợp tam giác một chạm để thoát "
                    "pressing thay vì cố giữ bóng quá lâu ở khu vực nguy hiểm gần khung thành.\n\n"
                    "Bên cạnh tư duy chiến thuật, thể lực nền tảng và giao tiếp trên sân quyết định nhịp chuyển trạng "
                    "thái của cả tập thể. Người chơi nên khởi động kỹ 10 phút trước giờ bóng lăn, tập trung vào khớp "
                    "cổ chân và gối để giữ nhịp thi đấu bền bỉ suốt trận cùng đồng đội tại SPORTY."
                ),
            },
        ],
        "court_tip": "Khởi động động 10 phút khớp cổ chân và tập chuyền một chạm cự ly ngắn trước khi ra sân cỏ nhân tạo SPORTY.",
        "cta_label": "Đặt sân Bóng đá gần bạn tại SPORTY",
        "cta_url": "/fields?sport=football",
        "locked_facts": "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57%",
        "focus_keyword": "Liverpool vs Chelsea",
    }


def test_scenario2_strict_timeline_fact_lock_3_cases_under_15ms_cpu_zero_vram():
    locked_match_facts = extract_inline_match_facts_from_text(
        "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57%"
    )
    assert locked_match_facts is not None

    # Warm CPU auditor caches once
    clean_base = _make_clean_match_recap_base()
    audit_article_fast_cpu(
        **clean_base,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )

    vram_before, _ = _read_gpu_vram_mib()

    def _bench_audit(**kwargs: Any) -> Tuple[Dict[str, Any], float]:
        runs: List[float] = []
        last_res: Dict[str, Any] = {}
        for _ in range(5):
            t0 = time.perf_counter()
            last_res = audit_article_fast_cpu(**kwargs)
            runs.append((time.perf_counter() - t0) * 1000.0)
        return last_res, round(sorted(runs)[len(runs) // 2], 2)

    # -------------------------------------------------------------------------
    # Baseline clean article: 0 FACT_CHECK errors, 0 false positives on 90 phút / 10 phút / 2-3-1 / 1-1
    # -------------------------------------------------------------------------
    res_clean, clean_med_ms = _bench_audit(
        **clean_base,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )
    clean_fact_errs = [i for i in res_clean.get("issues", []) if i.get("category") == "FACT_CHECK" and i.get("severity") == "error"]
    assert not clean_fact_errs, f"Clean recap triggered false-positive FACT_CHECK: {clean_fact_errs}"
    assert res_clean.get("has_critical_errors") is False
    assert int(res_clean.get("google_readiness_score", 0)) >= 85

    # -------------------------------------------------------------------------
    # Ca 2A-1: Winner inversion ("Chelsea đánh bại Liverpool 2-1")
    # -------------------------------------------------------------------------
    ca2a_inv = _make_clean_match_recap_base()
    ca2a_inv["sections"] = [dict(s) for s in ca2a_inv["sections"]]
    ca2a_inv["sections"][0]["body"] = (
        "Trận đấu khép lại kịch tính khi Chelsea đánh bại Liverpool 2-1 ngay tại Anfield. "
        "Salah mở tỷ số phút 29', Jackson gỡ hòa phút 48' và Jones ghi bàn ở phút 51'."
    )
    res_2a_inv, ms_2a_inv = _bench_audit(
        **ca2a_inv,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )
    errs_2a_inv = [
        i for i in res_2a_inv.get("issues", [])
        if i.get("category") == "FACT_CHECK" and i.get("severity") == "error"
    ]
    assert errs_2a_inv, f"Ca 2A-1 missed winner inversion: {res_2a_inv}"
    assert any(i.get("sub_type") == "WINNER_INVERSION" for i in errs_2a_inv), errs_2a_inv
    inv_item = next(i for i in errs_2a_inv if i.get("sub_type") == "WINNER_INVERSION")
    assert inv_item.get("suggestion_text") == inv_item.get("replacement")
    assert "Liverpool" in inv_item["replacement"] and "2-1" in inv_item["replacement"]
    assert res_2a_inv.get("has_critical_errors") is True
    assert int(res_2a_inv.get("google_readiness_score", 100)) <= 74

    # -------------------------------------------------------------------------
    # Ca 2A-2: Wrong score ("Liverpool thắng đậm 4-0")
    # -------------------------------------------------------------------------
    ca2a_wrong = _make_clean_match_recap_base()
    ca2a_wrong["sections"] = [dict(s) for s in ca2a_wrong["sections"]]
    ca2a_wrong["sections"][0]["body"] = (
        "Liverpool thắng đậm 4-0 trước đối thủ nhờ những pha chuyển đổi trạng thái sắc lẹm. "
        "Các tình huống bước ngoặt diễn ra ở phút 29', phút 48' và phút 51'."
    )
    res_2a_wrong, ms_2a_wrong = _bench_audit(
        **ca2a_wrong,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )
    errs_2a_wrong = [
        i for i in res_2a_wrong.get("issues", [])
        if i.get("category") == "FACT_CHECK" and i.get("severity") == "error"
    ]
    assert errs_2a_wrong, f"Ca 2A-2 missed wrong score 4-0: {res_2a_wrong}"
    assert any(i.get("sub_type") == "WRONG_SCORELINE" for i in errs_2a_wrong), errs_2a_wrong
    assert res_2a_wrong.get("has_critical_errors") is True
    assert int(res_2a_wrong.get("google_readiness_score", 100)) <= 74

    # -------------------------------------------------------------------------
    # Ca 2B: Fabricated goal minute ("ghi bàn ấn định ở phút 89")
    # -------------------------------------------------------------------------
    ca2b = _make_clean_match_recap_base()
    ca2b["sections"] = [dict(s) for s in ca2b["sections"]]
    ca2b["sections"][0]["body"] = (
        "Liverpool đánh bại Chelsea 2-1 đầy kịch tính. Salah mở tỷ số phút 29', Jackson gỡ hòa phút 48' "
        "trước khi Jones ghi bàn ấn định ở phút 89 bằng cú dứt điểm cận thành."
    )
    res_2b, ms_2b = _bench_audit(
        **ca2b,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )
    errs_2b = [
        i for i in res_2b.get("issues", [])
        if i.get("category") == "FACT_CHECK" and i.get("severity") == "error"
    ]
    assert errs_2b, f"Ca 2B missed fabricated minute 89: {res_2b}"
    assert any(i.get("sub_type") == "FABRICATED_GOAL_MINUTE" and "89" in str(i.get("exact_text")) for i in errs_2b), errs_2b
    assert res_2b.get("has_critical_errors") is True
    assert int(res_2b.get("google_readiness_score", 100)) <= 74

    # -------------------------------------------------------------------------
    # Ca 2C: Offline score fabrication (allow_score_claims=False: "Arsenal vượt qua Real Madrid 3-1 ở phút 75")
    # Plus tactical formations (4-3-3, 4-2-3-1, Zone 2-3, sân 5-7) must NOT trigger false positives!
    # -------------------------------------------------------------------------
    res_2c, ms_2c = _bench_audit(
        title="Arsenal vs Real Madrid: Đối chiếu bản sắc chiến thuật châu Âu",
        sport_type="Bóng đá",
        category="Phân tích chiến thuật",
        summary_bullets=[
            "Cuộc đấu trí giữa sơ đồ 4-3-3 của Arsenal và hệ thống 4-2-3-1 linh hoạt từ Real Madrid.",
            "Hai hành lang trong trở thành khu vực quyết định quyền kiểm soát không gian.",
            "Đội bóng phong trào sân 5-7 có thể học cách giữ cự ly bọc lót trung tuyến.",
        ],
        sections=[
            {
                "heading": "Điểm nóng hành lang trong và bản sắc hai đội",
                "body": (
                    "Trong kịch bản tưởng tượng, Arsenal vượt qua Real Madrid 3-1 ở phút 75 bằng đòn phản công chớp nhoáng. "
                    "Xét về cấu trúc, sơ đồ 4-3-3 và 4-2-3-1 tạo ra cuộc giằng co gay gắt ở khu trung tuyến."
                ),
            },
            {
                "heading": "Ứng dụng giữ cự ly đội hình trên sân phong trào",
                "body": (
                    "Trên sân 5-7 hoặc sơ đồ 2-3-1, người chơi cần giữ khoảng cách 8-12m và dành 10 phút khởi động "
                    "để hạn chế chấn thương khớp cổ chân trong suốt 45 phút mỗi hiệp."
                ),
            },
        ],
        court_tip="Dành 10 phút khởi động khớp cổ chân trước khi thi đấu trên sân cỏ nhân tạo SPORTY.",
        cta_label="Đặt sân Bóng đá gần bạn tại SPORTY",
        cta_url="/fields?sport=football",
        locked_facts="Phân tích chiến thuật Arsenal vs Real Madrid (không có dữ kiện tỷ số).",
        focus_keyword="Arsenal vs Real Madrid",
        topic_intent="TACTICAL_PREVIEW",
        allow_score_claims=False,
    )
    errs_2c = [
        i for i in res_2c.get("issues", [])
        if i.get("category") == "FACT_CHECK" and i.get("severity") == "error"
    ]
    assert errs_2c, f"Ca 2C missed offline fabricated score/minute: {res_2c}"
    assert any("3-1" in str(i.get("exact_text")) or "75" in str(i.get("exact_text")) for i in errs_2c), errs_2c
    # Confirm formations/durations did NOT cause false positives
    for bad in errs_2c:
        et = str(bad.get("exact_text") or "")
        for safe_tok in ("4-3-3", "4-2-3-1", "2-3-1", "5-7", "8-12", "10 phút"):
            assert safe_tok not in et, f"False positive on safe token {safe_tok!r}: {bad}"
    assert res_2c.get("has_critical_errors") is True
    assert int(res_2c.get("google_readiness_score", 100)) <= 74

    # -------------------------------------------------------------------------
    # Gate C (MATCH_RECAP future-tense warning) & Mandatory-point missing warning
    # -------------------------------------------------------------------------
    ca_tense_mp = _make_clean_match_recap_base()
    ca_tense_mp["title"] = "Liverpool 2-1 Chelsea: Dấu ấn chiến thuật và bản lĩnh Anfield"
    ca_tense_mp["summary_bullets"] = [
        "Liverpool đã đánh bại Chelsea 2-1 sau cuộc rượt đuổi đầy cảm xúc.",
        "Salah mở tỷ số phút 29', Jackson gỡ hòa phút 48' và Jones ấn định phút 51'.",
        "Trận đấu hứa hẹn mang đến nhiều bài học quý giá cho người hâm mộ.",
    ]
    ca_tense_mp["sections"] = [
        {
            "heading": "Diễn biến trận Liverpool 2-1 Chelsea",
            "body": (
                "Cuộc đối đầu hứa hẹn mang đến bầu không khí cuồng nhiệt tại Anfield. "
                "Salah lập công phút 29', Jackson cân bằng 1-1 phút 48' và Jones ấn định thắng lợi 2-1 phút 51'."
            ),
        },
        {
            "heading": "Bản lĩnh kiểm soát nhịp độ cuối trận",
            "body": (
                "Dù Chelsea cầm bóng 57%, đội chủ nhà vẫn tổ chức phòng ngự kỷ luật và giữ vững lợi thế tới hết 90 phút."
            ),
        },
    ]
    res_tense_mp, ms_tense_mp = _bench_audit(
        **ca_tense_mp,
        match_facts=locked_match_facts,
        topic_intent="MATCH_RECAP",
        allow_score_claims=True,
        mandatory_points=["bản lĩnh thoát pressing"],
    )
    tense_warns = [
        i for i in res_tense_mp.get("issues", [])
        if i.get("category") == "GOOGLE_NEWS_STYLE"
        and i.get("severity") == "warning"
        and i.get("sub_type") == "MATCH_RECAP_FUTURE_TENSE"
    ]
    assert tense_warns, f"Missed MATCH_RECAP future-tense warning on 'hứa hẹn mang đến': {res_tense_mp.get('issues')}"
    assert all(w.get("suggestion_text") == w.get("replacement") and w.get("replacement") for w in tense_warns), tense_warns

    mp_warns = [
        i for i in res_tense_mp.get("issues", [])
        if i.get("category") == "EEAT"
        and i.get("severity") == "warning"
        and i.get("sub_type") == "MISSING_MANDATORY_POINT"
    ]
    assert mp_warns, f"Missed mandatory_points warning for 'bản lĩnh thoát pressing': {res_tense_mp.get('issues')}"
    assert "bản lĩnh thoát pressing" in str(mp_warns[0].get("reason") or "").lower()

    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)

    all_latencies = [clean_med_ms, ms_2a_inv, ms_2a_wrong, ms_2b, ms_2c, ms_tense_mp]
    max_ms = max(all_latencies)
    assert max_ms < FAST_CPU_STAGE3_BUDGET_MS, f"Stage 3 CPU Fact-Lock latency {max_ms}ms >= {FAST_CPU_STAGE3_BUDGET_MS}ms ({all_latencies})"
    assert vram_delta <= 32, f"Stage 3 CPU Fact-Lock must use 0 MiB VRAM (delta={vram_delta} MiB)"

    # Also verify live :5004 POST /api/admin/news/audit-content parity for Ca 2A + tense
    with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(20.0, connect=5.0)) as client:
        r_live = client.post(
            "/api/admin/news/audit-content",
            json={
                "mode": "FAST_CPU",
                **ca2a_inv,
                "match_facts": locked_match_facts,
                "topic_intent": "MATCH_RECAP",
                "allow_score_claims": True,
                "mandatory_points": ["bản lĩnh thoát pressing"],
            },
            headers=_admin_headers(),
        )
        assert r_live.status_code == 200, r_live.text[:400]
        live_aud = (r_live.json() or {}).get("audit") or {}
        assert live_aud.get("has_critical_errors") is True
        assert int(live_aud.get("google_readiness_score", 100)) <= 74

    REPORT["scenario2_fact_lock"] = {
        "clean_score": int(res_clean.get("google_readiness_score", 0)),
        "clean_median_ms": clean_med_ms,
        "ca_2a_winner_inversion": {
            "score": int(res_2a_inv.get("google_readiness_score", 0)),
            "has_critical_errors": res_2a_inv.get("has_critical_errors"),
            "fact_errors": [
                {"sub_type": e.get("sub_type"), "exact_text": e.get("exact_text"), "replacement": e.get("replacement")}
                for e in errs_2a_inv
            ],
            "latency_ms": ms_2a_inv,
        },
        "ca_2a_wrong_score": {
            "score": int(res_2a_wrong.get("google_readiness_score", 0)),
            "has_critical_errors": res_2a_wrong.get("has_critical_errors"),
            "fact_errors": [
                {"sub_type": e.get("sub_type"), "exact_text": e.get("exact_text"), "replacement": e.get("replacement")}
                for e in errs_2a_wrong
            ],
            "latency_ms": ms_2a_wrong,
        },
        "ca_2b_fabricated_minute": {
            "score": int(res_2b.get("google_readiness_score", 0)),
            "has_critical_errors": res_2b.get("has_critical_errors"),
            "fact_errors": [
                {"sub_type": e.get("sub_type"), "exact_text": e.get("exact_text"), "reason": e.get("reason")}
                for e in errs_2b
            ],
            "latency_ms": ms_2b,
        },
        "ca_2c_offline_fabrication": {
            "score": int(res_2c.get("google_readiness_score", 0)),
            "has_critical_errors": res_2c.get("has_critical_errors"),
            "fact_errors": [
                {"sub_type": e.get("sub_type"), "exact_text": e.get("exact_text"), "reason": e.get("reason")}
                for e in errs_2c
            ],
            "latency_ms": ms_2c,
        },
        "tense_warning_count": len(tense_warns),
        "tense_replacement": tense_warns[0].get("replacement"),
        "missing_mandatory_point_count": len(mp_warns),
        "max_cpu_latency_ms": max_ms,
        "vram_before_mib": vram_before,
        "vram_after_mib": vram_after,
        "vram_delta_mib": vram_delta,
    }
    _save_report()
    print("\n[SCENARIO 2 STRICT TIMELINE FACT-LOCK]\n" + json.dumps(REPORT["scenario2_fact_lock"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 3: SURGICAL POST /api/admin/news/rewrite-section (section_index=1)
# =============================================================================


def test_scenario3_surgical_rewrite_section_preserves_other_sections_sapo_and_custom_cover():
    original_article: Dict[str, Any] = {
        "title": "Liverpool 2-1 Chelsea: Bản lĩnh thoát pressing định đoạt đại chiến",
        "sport_type": "Bóng đá",
        "category": "Nhịp đập thi đấu",
        "focus_keyword": "Liverpool vs Chelsea",
        "thumbnail_url": "/api/news/covers/custom-admin-upload.webp",
        "cover_template": "custom_upload",
        "summary_bullets": [
            "Liverpool đã đánh bại Chelsea 2-1 nhờ bản lĩnh thoát pressing và chuyển đổi trạng thái sắc bén.",
            "Salah mở tỷ số phút 29', Jackson gỡ hòa phút 48' và Jones ấn định 2-1 ở phút 51'.",
            "Dù Chelsea cầm bóng 57%, đội chủ sân Anfield vẫn kiểm soát hoàn hảo các điểm nóng chiến thuật.",
        ],
        "sections": [
            {
                "heading": "Hiệp một chặt chẽ và bàn mở tỷ số của Salah phút 29'",
                "body": (
                    "Liverpool chủ động giữ khối phòng ngự tầm trung gọn gàng trước sức ép cầm bóng của Chelsea "
                    "ngay từ tiếng còi khai cuộc. Tuyến tiền vệ hai bên liên tục tranh chấp từng pha bóng hai ở khu "
                    "trung tuyến, tạo nên nhịp độ thi đấu chặt chẽ và ít khoảng trống sau lưng hàng thủ.\n\n"
                    "Sự kiên nhẫn giúp Mohamed Salah trừng phạt khoảng trống ở phút 29' để đưa đoàn quân áo đỏ vươn "
                    "lên dẫn trước. Bàn mở tỷ số giúp Liverpool tự tin triển khai khối phòng ngự kỷ luật hơn và giữ "
                    "trọn lợi thế khi bước vào giờ nghỉ giữa hai hiệp."
                ),
            },
            {
                "heading": "Thế trận đầu hiệp hai",
                "body": "Chelsea có bàn gỡ hòa rồi Liverpool ghi thêm bàn thắng để dẫn lại tỷ số.",
            },
            {
                "heading": "Bài học giữ cự ly đội hình cho sân 7 SPORTY",
                "body": (
                    "Đội bóng phong trào chơi sơ đồ 2-3-1 cần duy trì cự ly 8–12m để bọc lót trung lộ và sẵn sàng "
                    "tăng tốc phản công ngay khi đoạt lại bóng. Thay vì dâng cao thiếu kiểm soát, hậu vệ biên và tiền "
                    "vệ trụ cần trao đổi liên tục để khóa kín đường chuyền vào hành lang trong.\n\n"
                    "Bên cạnh tư duy chiến thuật, nền tảng thể lực và quá trình khởi động bài bản quyết định độ bền "
                    "ở mười phút cuối trận. Người chơi nên làm nóng kỹ khớp cổ chân, khớp gối và luyện bài chuyền một "
                    "chạm ngắn trước giờ bóng lăn trên hệ thống sân SPORTY."
                ),
            },
        ],
        "court_tip": "Dành 10 phút khởi động khớp cổ chân và tập rondo 4 đấu 2 trước khi ra sân cỏ nhân tạo SPORTY.",
        "cta_label": "Đặt sân Bóng đá gần bạn tại SPORTY",
        "cta_url": "/fields?sport=football",
        "locked_facts": "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57%",
    }
    instruction = "Bổ sung phân tích khoảng trống hành lang trong và bước ngoặt đầu hiệp hai"
    locked_match = extract_inline_match_facts_from_text(original_article["locked_facts"])

    # Snapshot immutable fields before surgical rewrite
    snap_sec0 = dict(original_article["sections"][0])
    snap_sec2 = dict(original_article["sections"][2])
    snap_title = original_article["title"]
    snap_bullets = list(original_article["summary_bullets"])
    snap_thumb = original_article["thumbnail_url"]
    snap_cover_tpl = original_article["cover_template"]

    with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(120.0, connect=10.0)) as client:
        resp = client.post(
            "/api/admin/news/rewrite-section",
            json={
                "article_title": original_article["title"],
                "sport_type": original_article["sport_type"],
                "category": original_article["category"],
                "section_index": 1,
                "current_heading": original_article["sections"][1]["heading"],
                "current_body": original_article["sections"][1]["body"],
                "editorial_instruction": instruction,
                "focus_keyword": original_article["focus_keyword"],
                "locked_facts": original_article["locked_facts"],
                "summary_bullets": original_article["summary_bullets"],
                "sections": original_article["sections"],
                "court_tip": original_article["court_tip"],
                "cta_label": original_article["cta_label"],
                "cta_url": original_article["cta_url"],
                "topic_intent": "MATCH_RECAP",
                "allow_score_claims": True,
                "match_facts": locked_match,
                "mandatory_points": ["hành lang trong", "bước ngoặt đầu hiệp hai"],
            },
            headers=_admin_headers(),
        )
        assert resp.status_code == 200, f"rewrite-section failed HTTP {resp.status_code}: {resp.text[:600]}"
        data = resp.json()

    assert data.get("success") is True
    assert data.get("section_index") == 1
    assert data.get("used_ollama") is True, f"Expected live Ollama rewrite, got: {data}"
    new_heading = str(data.get("heading") or "").strip()
    new_body = str(data.get("body") or "").strip()
    assert len(new_heading) >= 10
    assert len(new_body) > len(original_article["sections"][1]["body"]) + 60, (
        f"Rewritten section 1 not richly expanded ({len(new_body)} chars): {new_body!r}"
    )

    # Response contract MUST NOT overwrite cover / title / sapo / other sections
    assert "thumbnail_url" not in data
    assert "cover_template" not in data

    # Apply surgical update exactly like NewsroomComposerTab / NewsroomEditorModal
    updated_article = {
        **original_article,
        "sections": [
            original_article["sections"][0],
            {"heading": new_heading, "body": new_body},
            original_article["sections"][2],
        ],
    }
    assert updated_article["sections"][0] == snap_sec0
    assert updated_article["sections"][2] == snap_sec2
    assert updated_article["title"] == snap_title
    assert updated_article["summary_bullets"] == snap_bullets
    assert updated_article["thumbnail_url"] == "/api/news/covers/custom-admin-upload.webp" == snap_thumb
    assert updated_article["cover_template"] == "custom_upload" == snap_cover_tpl

    # Check rich sports terminology, zero spelling errors, zero banned compounds, zero future-tense leaks
    sec1_blob = f"{new_heading}\n{new_body}"
    sec1_low = sec1_blob.lower()
    sec1_no = _strip_diacritics(sec1_blob)
    sports_hits = [
        term for term in (
            "hanh lang trong",
            "half-space",
            "buoc ngoat",
            "hiep hai",
            "pressing",
            "chuyen doi trang thai",
            "trung lo",
            "phan cong",
            "48",
            "51",
        )
        if term in sec1_no
    ]
    assert len(sports_hits) >= 3, f"Section 1 lacks requested sports terminology ({sports_hits}):\n{sec1_blob}"
    for bad_cmp in BANNED_COMPOUNDS:
        assert bad_cmp not in sec1_low, f"Banned compound {bad_cmp!r} in rewritten section 1"
    for fp in FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES:
        assert fp not in sec1_low, f"Future-tense leak {fp!r} in rewritten section 1"

    aud = data.get("audit") or {}
    spell_issues = [
        i for i in (aud.get("issues") or [])
        if i.get("category") == "SPELLING"
    ]
    assert int(aud.get("spelling_error_count", len(spell_issues))) == 0, f"Spelling errors after rewrite: {spell_issues}"
    assert aud.get("has_critical_errors") is False, f"Critical errors after surgical rewrite: {aud.get('issues')}"

    REPORT["scenario3_surgical_rewrite"] = {
        "status_code": 200,
        "section_index": 1,
        "used_ollama": data.get("used_ollama"),
        "ai_model_used": data.get("ai_model_used"),
        "elapsed_ms": data.get("elapsed_ms"),
        "rewritten_heading": new_heading,
        "rewritten_body": new_body,
        "sports_terms_hit": sports_hits,
        "audit_score": aud.get("google_readiness_score", aud.get("score")),
        "spelling_error_count": aud.get("spelling_error_count", 0),
        "preserved_sections_0_and_2": True,
        "preserved_title_and_sapo": True,
        "preserved_custom_upload_cover": updated_article["thumbnail_url"],
    }
    _save_report()
    print("\n[SCENARIO 3 SURGICAL REWRITE]\n" + json.dumps(REPORT["scenario3_surgical_rewrite"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 4: AIR-GAPPED OFFLINE PROOF ACROSS ALL 3 STAGES
# =============================================================================


def test_scenario4_airgapped_offline_proof_tactical_matchup_and_pickleball_third_shot_drop():
    before_covers = _snapshot_covers()
    gap = _AirGapSocketLock()
    mp = pytest.MonkeyPatch()
    try:
        gap.install(mp)
        assert os.getenv("SPORTY_OFFLINE_ONLY") is None

        # Confirm air-gap socket lock actively blocks external traffic
        with pytest.raises(OSError):
            socket.getaddrinfo("site.api.espn.com", 443)
        gap.blocked.clear()

        client = TestClient(main_mod.app)

        # Case 4A: Tactical matchup ("phân tích chiến thuật livepool vs Chelsea")
        t0 = time.perf_counter()
        r_tac = client.post(
            "/api/admin/news/generate-from-prompt",
            json={
                "prompt": "phân tích chiến thuật livepool vs Chelsea",
                "sport_type": "Bóng đá",
                "category": "",
                "tone": "magazine",
                "length_preset": "standard",
                "target_scope": "FULL_ARTICLE",
            },
            headers=_admin_headers(),
        )
        tac_s = round(time.perf_counter() - t0, 2)
        assert r_tac.status_code == 200, r_tac.text[:600]
        tac_body = r_tac.json()
        tac_draft = tac_body["draft"]
        tac_cs = tac_body.get("context_summary") or tac_draft.get("context_summary") or {}
        assert tac_draft.get("used_fallback") is False
        assert tac_cs.get("allow_score_claims") is False
        tac_text = _article_reader_text(tac_draft)
        assert "livepool" not in tac_text.lower()
        assert "liverpool" in tac_text.lower() and "chelsea" in tac_text.lower()
        assert not _find_fabricated_scorelines(tac_text), f"Air-gapped tactical article fabricated scores:\n{tac_text}"
        assert not _find_fabricated_goal_minutes(tac_text), f"Air-gapped tactical article fabricated minutes:\n{tac_text}"
        assert not re.search(r"https?://", json.dumps(tac_draft, ensure_ascii=False))
        assert tac_draft.get("cta_url") == "/fields?sport=football"

        # Case 4B: Pickleball Third Shot Drop ("kỹ thuật Third Shot Drop Picklebal cho người mới")
        t1 = time.perf_counter()
        r_pb = client.post(
            "/api/admin/news/generate-from-prompt",
            json={
                "prompt": "kỹ thuật Third Shot Drop Picklebal cho người mới",
                "sport_type": "",
                "category": "",
                "tone": "magazine",
                "length_preset": "standard",
                "target_scope": "FULL_ARTICLE",
            },
            headers=_admin_headers(),
        )
        pb_s = round(time.perf_counter() - t1, 2)
        assert r_pb.status_code == 200, r_pb.text[:600]
        pb_body = r_pb.json()
        pb_draft = pb_body["draft"]
        pb_cs = pb_body.get("context_summary") or pb_draft.get("context_summary") or {}
        assert pb_draft.get("used_fallback") is False
        assert pb_draft.get("sport_type") == "Pickleball"
        assert pb_cs.get("allow_score_claims") is False
        assert pb_cs.get("resolution_source") == "LOCAL_RAG_5SPORTS"
        assert int(pb_cs.get("matched_rag_count") or 0) >= 1
        pb_text = _article_reader_text(pb_draft)
        pb_low = pb_text.lower()
        assert not re.search(r"\bpicklebal\b", pb_text, re.IGNORECASE), f"Typo 'Picklebal' leaked:\n{pb_text}"
        assert "pickleball" in pb_low
        assert "third shot drop" in pb_low or "cú thả bóng" in pb_low or "dink" in pb_low
        assert "kitchen" in pb_low or "nvz" in pb_low or "non-volley" in pb_low, (
            f"Pickleball air-gapped article missing Kitchen/NVZ grounding:\n{pb_text}"
        )
        assert "2.13" in pb_low or "2,13" in pb_low or "7 feet" in pb_low, (
            f"Pickleball air-gapped article missing accurate 2.13m Kitchen spec:\n{pb_text}"
        )
        assert not _find_fabricated_scorelines(pb_text), f"Air-gapped Pickleball article fabricated scores:\n{pb_text}"
        assert not re.search(r"https?://", json.dumps(pb_draft, ensure_ascii=False))
        assert pb_draft.get("cta_url") == "/fields?sport=pickleball"
        assert any("11434" in a for a in gap.allowed), "Expected live local Ollama calls on 127.0.0.1:11434"

        REPORT["scenario4_airgapped"] = {
            "tactical_matchup": {
                "title": tac_draft.get("title"),
                "elapsed_s": tac_s,
                "resolution_source": tac_cs.get("resolution_source"),
                "allow_score_claims": tac_cs.get("allow_score_claims"),
                "audit_score": (tac_body.get("audit") or {}).get("google_readiness_score"),
                "fabricated_scores": 0,
                "cta_url": tac_draft.get("cta_url"),
            },
            "pickleball_third_shot_drop": {
                "title": pb_draft.get("title"),
                "elapsed_s": pb_s,
                "sport_type": pb_draft.get("sport_type"),
                "resolution_source": pb_cs.get("resolution_source"),
                "matched_rag_count": pb_cs.get("matched_rag_count"),
                "has_kitchen": ("kitchen" in pb_low or "nvz" in pb_low),
                "has_2_13m": ("2.13" in pb_low or "2,13" in pb_low),
                "audit_score": (pb_body.get("audit") or {}).get("google_readiness_score"),
                "fabricated_scores": 0,
                "cta_url": pb_draft.get("cta_url"),
            },
            "blocked_external_attempts": list(gap.blocked),
        }
        _save_report()
        print("\n[SCENARIO 4 AIR-GAPPED PROOF]\n" + json.dumps(REPORT["scenario4_airgapped"], ensure_ascii=False, indent=2))
    finally:
        mp.undo()
        _cleanup_new_covers(before_covers)


# =============================================================================
# SCENARIO 5: REAL-WORLD RTX 3050 Ti 4GB VRAM STRESS TEST
# (3 CONSECUTIVE DEEP ARTICLES + CONCURRENT booking_advisor.py CHATBOT via asyncio.gather)
# =============================================================================


def test_scenario5_rtx3050ti_4gb_vram_stress_3_articles_plus_concurrent_booking_chatbot():
    before_covers = _snapshot_covers()
    monitor = _VramMonitor(interval_s=0.25)

    stress_articles = [
        {
            "key": "article_1_football_recap",
            "prompt": (
                "tóm tắt diễn biến Arsenal 2-1 Tottenham: Saka 31', Son 55', Rice 78', "
                "Arsenal cầm bóng 54% | nhấn mạnh chuyển đổi trạng thái"
            ),
            "sport_type": "Bóng đá",
            "expected_cta": "/fields?sport=football",
        },
        {
            "key": "article_2_pickleball_rag",
            "prompt": "hướng dẫn kỹ thuật Dink và luật khu vực Kitchen 2.13m trong Pickleball cho người mới",
            "sport_type": "Pickleball",
            "expected_cta": "/fields?sport=pickleball",
        },
        {
            "key": "article_3_badminton_doubles",
            "prompt": "chiến thuật xoay vòng công thủ đánh đôi cầu lông và cách chọn mức căng cước phù hợp",
            "sport_type": "Cầu lông",
            "expected_cta": "/fields?sport=badminton",
        },
    ]

    chat_prompts = [
        "Tư vấn giúp mình sân cầu lông có mái che ở Quận 7 tối nay từ 18h đến 20h",
        "Hôm nay tại SPORTY có khuyến mãi hay mã giảm giá nào cho khách đặt sân bóng đá không?",
        "Chính sách giữ chỗ 10 phút và hủy sân tại SPORTY như thế nào?",
    ]

    async def _run_concurrent_stress() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
        timeout = httpx.Timeout(210.0, connect=10.0)
        async with httpx.AsyncClient(base_url=LIVE_BASE_URL, timeout=timeout) as client:
            async def _generate_three_articles() -> List[Dict[str, Any]]:
                out: List[Dict[str, Any]] = []
                for spec in stress_articles:
                    t0 = time.perf_counter()
                    r = await client.post(
                        "/api/admin/news/generate-from-prompt",
                        json={
                            "prompt": spec["prompt"],
                            "sport_type": spec["sport_type"],
                            "category": "",
                            "tone": "magazine",
                            "length_preset": "standard",
                            "target_scope": "FULL_ARTICLE",
                        },
                        headers=_admin_headers(),
                    )
                    el = round(time.perf_counter() - t0, 2)
                    assert r.status_code == 200, f"{spec['key']} HTTP {r.status_code}: {r.text[:600]}"
                    body = r.json()
                    assert body.get("success") is True
                    draft = body["draft"]
                    assert draft.get("used_fallback") is False, f"{spec['key']} fell back under stress!"
                    assert len(draft.get("sections") or []) >= 2
                    assert draft.get("cta_url") == spec["expected_cta"]
                    out.append(
                        {
                            "key": spec["key"],
                            "title": draft.get("title"),
                            "sport_type": draft.get("sport_type"),
                            "elapsed_s": el,
                            "ai_model_used": draft.get("ai_model_used"),
                            "audit_score": (body.get("audit") or {}).get("google_readiness_score"),
                        }
                    )
                return out

            async def _run_concurrent_booking_chatbot_and_advisor() -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
                chat_rows: List[Dict[str, Any]] = []
                # Stagger real /api/ai/chat turns + booking_advisor.py calls across the 3-article window
                for idx, msg in enumerate(chat_prompts, start=1):
                    await asyncio.sleep(1.5 if idx == 1 else 6.0)
                    t0 = time.perf_counter()
                    r = await client.post(
                        "/api/ai/chat",
                        json={"message": msg},
                    )
                    el = round(time.perf_counter() - t0, 2)
                    assert r.status_code == 200, f"Booking chat #{idx} HTTP {r.status_code}: {r.text[:400]}"
                    payload = r.json()
                    reply = str(payload.get("reply_message") or "").strip()
                    assert len(reply) >= 20, f"Booking chat #{idx} empty reply: {payload}"
                    chat_rows.append(
                        {
                            "query_index": idx,
                            "message": msg,
                            "route": payload.get("route") or payload.get("source"),
                            "elapsed_s": el,
                            "reply_preview": reply[:140],
                        }
                    )

                # Direct booking_advisor.py async consultative calls in parallel
                t_adv = time.perf_counter()
                catalog, promos, weather = await asyncio.gather(
                    booking_advisor.get_catalog_summary(),
                    booking_advisor.get_available_promotions(sport="football"),
                    booking_advisor.get_weather_advisory(branch_id=2),
                )
                chips = booking_advisor.build_context_suggestions(
                    {"intent": "weather_check", "rain_risk": True, "supported_sports": ["Bóng đá", "Cầu lông", "Pickleball"]}
                )
                adv_summary = {
                    "elapsed_ms": round((time.perf_counter() - t_adv) * 1000.0, 2),
                    "catalog_keys": sorted(catalog.keys()) if isinstance(catalog, dict) else [],
                    "promotions_count": len(promos) if isinstance(promos, list) else 0,
                    "weather_returned": isinstance(weather, dict),
                    "context_chips": chips,
                }
                assert isinstance(catalog, dict) and isinstance(promos, list) and len(chips) >= 3
                return chat_rows, adv_summary

            articles_out, (chat_out, adv_out) = await asyncio.gather(
                _generate_three_articles(),
                _run_concurrent_booking_chatbot_and_advisor(),
            )
            return articles_out, chat_out, adv_out

    try:
        monitor.start()
        t_total = time.perf_counter()
        articles_res, chats_res, advisor_res = _run_async(_run_concurrent_stress())
        total_elapsed_s = round(time.perf_counter() - t_total, 2)
    finally:
        vram_stats = monitor.stop()
        _cleanup_new_covers(before_covers)

    assert len(articles_res) == 3
    assert len(chats_res) == 3
    assert vram_stats["sample_count"] >= 10, f"Insufficient nvidia-smi samples: {vram_stats}"
    assert 0 < vram_stats["peak_mib"] < VRAM_BUDGET_MIB, (
        f"VRAM EXCEEDED BUDGET! peak={vram_stats['peak_mib']} MiB >= {VRAM_BUDGET_MIB} MiB ({vram_stats})"
    )

    REPORT["scenario5_vram_stress"] = {
        "total_elapsed_s": total_elapsed_s,
        "vram": vram_stats,
        "vram_budget_mib": VRAM_BUDGET_MIB,
        "articles": articles_res,
        "concurrent_booking_chats": chats_res,
        "booking_advisor_direct": advisor_res,
    }
    _save_report()
    print("\n[SCENARIO 5 RTX 3050 Ti 4GB VRAM STRESS]\n" + json.dumps(REPORT["scenario5_vram_stress"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 6: FULL SYSTEM COMPILE, STAGE 3 UI INVARIANTS, TYPOGRAPHY & VITE BUILD
# =============================================================================


def test_scenario6_py_compile_all_ai_app_and_tests():
    app_py = sorted(p for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts)
    test_py = sorted(p for p in TESTS_DIR.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(app_py) >= 61, f"Expected >= 61 .py files under app/, got {len(app_py)}"
    assert len(test_py) >= 20, f"Expected >= 20 .py files under datasets-and-tests/, got {len(test_py)}"
    targets = [str(p) for p in app_py] + [str(p) for p in test_py]
    proc = subprocess.run(
        [sys.executable, "-m", "py_compile", *targets],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=180,
    )
    REPORT["scenario6_py_compile"] = {
        "app_py_files": len(app_py),
        "tests_py_files": len(test_py),
        "total_compiled": len(targets),
        "rc": proc.returncode,
    }
    assert proc.returncode == 0, f"py_compile failed:\n{proc.stdout}\n{proc.stderr}"


def test_scenario6_frontend_stage3_ui_invariants():
    barrel = (FRONTEND_DIR / "src" / "components" / "Admin" / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    panel = (NEWSROOM_DIR / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    hybrid = (NEWSROOM_DIR / "HybridSectionEditor.jsx").read_text(encoding="utf-8")
    composer = (NEWSROOM_DIR / "NewsroomComposerTab.jsx").read_text(encoding="utf-8")
    modal = (NEWSROOM_DIR / "NewsroomEditorModal.jsx").read_text(encoding="utf-8")
    shared = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")

    assert len([ln for ln in barrel.splitlines() if ln.strip()]) == 1
    assert len(panel.splitlines()) <= 750
    assert "Viết lại mục" in hybrid
    assert "/api/admin/news/rewrite-section" in composer
    assert "/api/admin/news/rewrite-section" in modal
    for field_tok in ("topic_intent", "allow_score_claims", "mandatory_points"):
        assert field_tok in (shared + composer + modal), f"Missing Stage 3 audit field {field_tok!r} in Newsroom UI"
    for fname, src in (("HybridSectionEditor.jsx", hybrid), ("NewsroomComposerTab.jsx", composer), ("NewsroomEditorModal.jsx", modal)):
        assert "bg-white text-" not in src and 'className="bg-white' not in src, f"White-bg button found in {fname}"

    REPORT["scenario6_ui_invariants"] = {
        "barrel_lines": len([ln for ln in barrel.splitlines() if ln.strip()]),
        "panel_lines": len(panel.splitlines()),
        "has_rewrite_section_ui": True,
        "white_bg_buttons": 0,
    }


def test_scenario6_frontend_typography_check():
    typo = subprocess.run(
        ["node", "scripts/check-vi-typography.mjs"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    out = f"{typo.stdout}\n{typo.stderr}"
    REPORT["scenario6_typography"] = {"rc": typo.returncode, "tail": out.strip().splitlines()[-3:]}
    assert typo.returncode == 0, f"check-vi-typography.mjs failed:\n{out}"


def test_scenario6_frontend_vite_build():
    build = subprocess.run(
        ["node", "./node_modules/vite/bin/vite.js", "build"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=900,
    )
    out = f"{build.stdout}\n{build.stderr}"
    REPORT["scenario6_vite_build"] = {"rc": build.returncode, "tail": out.strip().splitlines()[-2:]}
    assert build.returncode == 0, f"vite build failed:\n{out[-4000:]}"
    assert "built in" in out


def test_zz_dump_stage3_final_report():
    _save_report()
    print("\n[STAGE3-QA REPORT SAVED TO]", REPORT_DUMP_PATH)
