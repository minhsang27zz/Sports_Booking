"""
SPORTY Stage 2/3 — Context Decoder, 3-Tier Offline-Safe Match Telemetry Engine,
Match Narrative Analyzer & 5-Sport 65-Chunk Local CPU RAG Verification Suite
File: datasets-and-tests/test_stage2_hybrid_match_and_local_rag.py

Scenarios:
  1. Context Decoding, Inline Timeline Extraction & Mandatory Points (< 10ms CPU, 0 MiB VRAM):
     "tóm tắt diễn biến Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57% | nhấn mạnh khả năng thoát pressing"
  2. 5-Sport Local RAG Precision (< 20ms CPU, 0 MiB VRAM):
     60+ chunks across 5 sports x 4 pillars + exact 5 domain prompts + tailored dynamic_h2_outline.
  3. Full Air-Gapped Offline Simulation (monkeypatch locking 100% non-internal sockets & httpx,
     SPORTY_OFFLINE_ONLY UNSET so Tier C is exercised and MUST fail-safe cleanly < 50ms) + live
     Local Ollama generation for Ca A, Ca B, Ca C1 (Pickleball RAG), Ca C2 (Bóng đá hôm nay)
     + peak VRAM < 3584 MiB + live :5004 `/api/admin/news/resolve-context` check.
  4. Strict Scalar Telemetry Sanitizer (ESPN scoreboard + summary JSON -> 0 external URLs /
     .png / .jpg / espn.com / English prose in sanitized output & EditorialContextPacket).
  5. Full System Compile (py_compile all app/*.py), Stage 2 UI invariants, check-vi-typography.mjs,
     and Vite production build.

Run:  py -m pytest datasets-and-tests/test_stage2_hybrid_match_and_local_rag.py -v -s
Env:  STAGE2_AI_BASE_URL (default http://127.0.0.1:5004)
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
from collections import Counter, defaultdict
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
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
KB_5SPORTS_PATH = AI_SERVICE_DIR / "data" / "editorial_knowledge_5sports.json"
FRONTEND_DIR = REPO_ROOT / "frontend"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"
LIVE_BASE_URL = os.getenv("STAGE2_AI_BASE_URL", "http://127.0.0.1:5004").rstrip("/")
DUMP_PATH = Path(tempfile.gettempdir()) / "stage2_airgapped_verification_report.json"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.main as main_mod  # noqa: E402
from app.extensions.editorial_rag_retriever import (  # noqa: E402
    EditorialLocalRAGRetriever,
    retrieve_grounding_knowledge,
)
from app.extensions.live_match_stats_adapter import (  # noqa: E402
    clear_tier_c_cache,
    extract_inline_match_facts_from_text,
    sanitize_espn_scoreboard_payload,
)
from app.extensions.match_context_and_rag_resolver import (  # noqa: E402
    build_editorial_context_packet,
)
import app.extensions.match_context_and_rag_resolver as resolver_mod  # noqa: E402
from app.extensions.match_narrative_analyzer import (  # noqa: E402
    ARCHETYPE_COUNTER_ATTACK,
    ARCHETYPE_LATE_DRAMA,
    ARCHETYPE_TACTICAL_CHESS,
    ARCHETYPE_THRILLER_RESPONSE,
    ARCHETYPE_TOTAL_DOMINANCE,
    MatchNarrativeAnalyzer,
)
from app.extensions.sports_entity_normalizer import get_default_cta_for_sport  # noqa: E402

VRAM_BUDGET_MIB = 3584
CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
REQUIRED_FOUR_PILLARS = (
    "Chiến thuật & Thi đấu",
    "Kỹ thuật thực chiến",
    "Thông số Luật & Chọn dụng cụ",
    "Khởi động & Phòng tránh chấn thương",
)
AIRGAP_ALLOWED_HOSTS: Set[str] = {
    "localhost",
    "127.0.0.1",
    "::1",
    "testserver",
    "ollama",
    "host.docker.internal",
    "2-booking-service",
    "3-social-service",
    "1-auth-service",
    "4-ai-service",
    "5-notification-service",
}
INTERNATIONAL_LEAK_ENTITIES = (
    "premier league",
    "champions league",
    "la liga",
    "serie a",
    "bundesliga",
    "liverpool",
    "chelsea",
    "arsenal",
    "real madrid",
    "barcelona",
    "manchester united",
    "manchester city",
)

S1_PROMPT = (
    "tóm tắt diễn biến Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', "
    "Chelsea cầm bóng 57% | nhấn mạnh khả năng thoát pressing"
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
            "fullName": "Stage2 Newsroom QA",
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
        self.total_mb = 4096
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        used, total = _read_gpu_vram_mib()
        self.samples.append(used)
        self.total_mb = total
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                used, total = _read_gpu_vram_mib()
                self.samples.append(used)
                self.total_mb = total
            except Exception:
                pass
            self._stop.wait(self.interval_s)

    def stop(self) -> Tuple[int, int]:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=3.0)
        try:
            used, total = _read_gpu_vram_mib()
            self.samples.append(used)
            self.total_mb = total
        except Exception:
            pass
        return (max(self.samples) if self.samples else 0), self.total_mb


def _cta_tuple(cta: Any) -> Tuple[str, str]:
    if isinstance(cta, dict):
        return str(cta.get("cta_label") or cta.get("label") or ""), str(cta.get("cta_url") or cta.get("url") or "")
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
    """
    Locks 100% of non-internal sockets & httpx calls while KEEPING `SPORTY_OFFLINE_ONLY` UNSET,
    proving Tier C attempts structured lookup and fails-safe cleanly in < 50ms with zero crashes.
    """

    def __init__(self) -> None:
        self.blocked: List[str] = []
        self.allowed: List[str] = []
        self._lock = threading.Lock()

    def _record(self, ok: bool, what: str) -> None:
        with self._lock:
            (self.allowed if ok else self.blocked).append(what)

    def install(self, mp: pytest.MonkeyPatch) -> None:
        # Explicitly UNSET SPORTY_OFFLINE_ONLY so Tier C is exercised under socket lock!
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
                raise OSError(f"STAGE2_AIRGAP_BLOCKED: {host}")
            return orig_getaddrinfo(host, *args, **kwargs)

        def _create_conn(address, *args, **kwargs):
            ok = _host_is_internal(address[0] if isinstance(address, tuple) else address)
            gap._record(ok, f"create_connection:{address}")
            if not ok:
                raise OSError(f"STAGE2_AIRGAP_BLOCKED: {address}")
            return orig_create_conn(address, *args, **kwargs)

        def _connect(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect:{address}")
                if not ok:
                    raise OSError(f"STAGE2_AIRGAP_BLOCKED: {address}")
            return orig_connect(sock_self, address)

        def _connect_ex(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect_ex:{address}")
                if not ok:
                    raise OSError(f"STAGE2_AIRGAP_BLOCKED: {address}")
            return orig_connect_ex(sock_self, address)

        def _client_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE2_AIRGAP_BLOCKED: {request.url}", request=request)
            return orig_client_send(client_self, request, *args, **kwargs)

        async def _async_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx-async:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE2_AIRGAP_BLOCKED: {request.url}", request=request)
            return await orig_async_send(client_self, request, *args, **kwargs)

        mp.setattr(socket, "getaddrinfo", _gai)
        mp.setattr(socket, "create_connection", _create_conn)
        mp.setattr(socket.socket, "connect", _connect)
        mp.setattr(socket.socket, "connect_ex", _connect_ex)
        mp.setattr(httpx.Client, "send", _client_send)
        mp.setattr(httpx.AsyncClient, "send", _async_send)


def _find_fabricated_scorelines(text: str) -> List[str]:
    """Detect match scorelines like '2-1', '3-0', '1–1' while ignoring tactical formations (4-3-3, 2-3-1) & ranges (8-12m, 10-15 phút)."""
    hits: List[str] = []
    # Match two 1-digit (or 0-9) match score numbers not part of 3-number formation (e.g. 2-3-1) or range with units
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
        if any(tok in ctx_before for tok in ("so do", "cu ly", "tu ", "khoang", "tam ", "nhom", "top", "hiep", "trong", "khu vuc", "zone", "phong ngu")):
            continue
        hits.append(m.group(0))
    return hits


def _find_fabricated_goal_minutes(text: str) -> List[str]:
    """Detect fabricated match goal timestamps like `29'`, `48'`, `90+2'`, `phút 51`, `phút thứ 29`."""
    hits: List[str] = []
    for m in re.finditer(r"\b(\d{1,2}(?:\+\d{1,2})?)\s*['’]", text):
        minute = int(m.group(1).split("+")[0])
        if 1 <= minute <= 125:
            hits.append(m.group(0))
    for m in re.finditer(r"\bphút\s+(?:thứ\s+)?(\d{1,2}(?:\+\d{1,2})?)\b", text, flags=re.IGNORECASE):
        ctx_before = _strip_diacritics(text[max(0, m.start() - 24):m.start()])
        # Ignore training/warmup durations ("khởi động 10 phút" has number BEFORE phút, not after)
        minute = int(m.group(1).split("+")[0])
        if 1 <= minute <= 125 and "khoi dong" not in ctx_before:
            hits.append(m.group(0))
    return hits


# =============================================================================
# SCENARIO 1: CONTEXT DECODING, INLINE TIMELINE EXTRACTION & MANDATORY POINTS (< 10ms CPU)
# =============================================================================


def test_scenario1_inline_timeline_and_all_five_narrative_archetypes():
    # 1. Exact Liverpool 2-1 Chelsea inline extraction
    extract_inline_match_facts_from_text(S1_PROMPT)  # warm
    t0 = time.perf_counter()
    inline = extract_inline_match_facts_from_text(S1_PROMPT)
    inline_ms = round((time.perf_counter() - t0) * 1000.0, 3)

    assert inline is not None
    assert inline["home_team"] == "Liverpool"
    assert inline["away_team"] == "Chelsea"
    assert inline["home_score"] == 2 and inline["away_score"] == 1
    events = inline["timeline_events"]
    assert len(events) == 3, events
    assert [e["minute_display"] for e in events] == ["29'", "48'", "51'"]
    assert [e["player"] for e in events] == ["Salah", "Jackson", "Jones"]
    stats = inline["team_stats"]
    assert stats["home_possession_pct"] == 43 and stats["away_possession_pct"] == 57

    # 2. Vietnamese local club scoreline extraction
    local_inline = extract_inline_match_facts_from_text("FC Thủ Đức thắng FC Bình Thạnh 3-2")
    assert local_inline is not None
    assert local_inline["home_team"] == "FC Thủ Đức"
    assert local_inline["away_team"] == "FC Bình Thạnh"
    assert local_inline["home_score"] == 3 and local_inline["away_score"] == 2

    # 3. MatchNarrativeAnalyzer on Liverpool 2-1 Chelsea (< 2ms CPU)
    MatchNarrativeAnalyzer.analyze(inline)  # warm
    t1 = time.perf_counter()
    narr = MatchNarrativeAnalyzer.analyze(inline)
    narr_ms = round((time.perf_counter() - t1) * 1000.0, 3)

    assert narr["tactical_archetype"] == ARCHETYPE_COUNTER_ATTACK, narr
    assert ARCHETYPE_THRILLER_RESPONSE in (narr.get("secondary_archetypes") or []), narr
    tp = narr["turning_point"]
    insight = narr["narrative_insight"]
    assert "48'" in tp and "51'" in tp and "3 phút" in tp, tp
    assert "43%" in insight and "57%" in insight, insight
    assert "48'" in insight and "51'" in insight and "3 phút" in insight, insight
    assert narr_ms < 10.0, f"MatchNarrativeAnalyzer took {narr_ms}ms"

    # 4. Verify all 5 exact Vietnamese tactical archetypes
    assert (
        MatchNarrativeAnalyzer.classify_tactical_archetype(
            {
                "home_team": "Arsenal",
                "away_team": "Chelsea",
                "home_score": 3,
                "away_score": 0,
                "team_stats": {
                    "home_possession_pct": 64,
                    "away_possession_pct": 36,
                    "home_total_shots": 18,
                    "away_total_shots": 7,
                },
            }
        )
        == ARCHETYPE_TOTAL_DOMINANCE
    )
    assert (
        MatchNarrativeAnalyzer.classify_tactical_archetype(
            {
                "home_team": "Liverpool",
                "away_team": "Arsenal",
                "home_score": 2,
                "away_score": 1,
                "team_stats": {"home_possession_pct": 51, "away_possession_pct": 49},
                "timeline_events": [
                    {"minute": 20, "player": "Salah", "team_name": "Liverpool", "event_kind": "GOAL"},
                    {"minute": 60, "player": "Saka", "team_name": "Arsenal", "event_kind": "GOAL"},
                    {"minute": 64, "player": "Diaz", "team_name": "Liverpool", "event_kind": "GOAL"},
                ],
            }
        )
        == ARCHETYPE_THRILLER_RESPONSE
    )
    assert (
        MatchNarrativeAnalyzer.classify_tactical_archetype(
            {
                "home_team": "Real Madrid",
                "away_team": "Bayern Munich",
                "home_score": 2,
                "away_score": 1,
                "team_stats": {"home_possession_pct": 50, "away_possession_pct": 50},
                "timeline_events": [
                    {"minute": 68, "player": "Davies", "team_name": "Bayern Munich", "event_kind": "GOAL"},
                    {"minute": 88, "player": "Joselu", "team_name": "Real Madrid", "event_kind": "GOAL"},
                    {"minute": 91, "player": "Joselu", "team_name": "Real Madrid", "event_kind": "GOAL"},
                ],
            }
        )
        == ARCHETYPE_LATE_DRAMA
    )
    assert (
        MatchNarrativeAnalyzer.classify_tactical_archetype(
            {
                "home_team": "Inter Milan",
                "away_team": "Juventus",
                "home_score": 1,
                "away_score": 1,
                "team_stats": {"home_possession_pct": 52, "away_possession_pct": 48},
            }
        )
        == ARCHETYPE_TACTICAL_CHESS
    )

    # Turning point red card + brace check
    tp_red = MatchNarrativeAnalyzer.identify_turning_point(
        {
            "home_team": "Liverpool",
            "away_team": "Chelsea",
            "home_score": 2,
            "away_score": 0,
            "timeline_events": [
                {"minute": 42, "minute_display": "42'", "player": "Caicedo", "team_name": "Chelsea", "event_kind": "RED_CARD"},
                {"minute": 44, "minute_display": "44'", "player": "Salah", "team_name": "Liverpool", "event_kind": "GOAL"},
                {"minute": 70, "minute_display": "70'", "player": "Salah", "team_name": "Liverpool", "event_kind": "GOAL"},
            ],
        }
    )
    assert "thẻ đỏ" in tp_red.lower() and "42'" in tp_red and "cú đúp" in tp_red.lower(), tp_red

    REPORT["scenario1_analyzer"] = {
        "inline_ms": inline_ms,
        "narrative_ms": narr_ms,
        "tactical_archetype": narr["tactical_archetype"],
        "secondary_archetypes": narr["secondary_archetypes"],
        "turning_point": tp,
        "narrative_insight": insight,
    }


def test_scenario1_context_packet_liverpool_2_1_chelsea_under_10ms_cpu():
    from app.extensions.sports_entity_normalizer import normalize_prompt_and_extract_seo_plan

    async def _run_warm_bench() -> Tuple[Dict[str, Any], List[float], List[float]]:
        # Warm caches (KB, RAG TF-IDF, regex) inside a single async event loop
        for _ in range(3):
            await build_editorial_context_packet(S1_PROMPT, sport_type="Bóng đá")
        decode_times: List[float] = []
        packet_times: List[float] = []
        last_pkt: Dict[str, Any] = {}
        for _ in range(9):
            # 1) Pure Context Decoding + Inline Timeline + Mandatory Points + MatchNarrativeAnalyzer (< 10ms CPU)
            td0 = time.perf_counter()
            seo = normalize_prompt_and_extract_seo_plan(S1_PROMPT, sport_type="Bóng đá")
            norm_p = str(seo.get("normalized_prompt") or S1_PROMPT)
            _ = resolver_mod._extract_mandatory_points(norm_p)
            inl = extract_inline_match_facts_from_text(norm_p)
            _ = resolver_mod._classify_topic_intent(norm_p, seo, inl, "Bóng đá")
            _ = MatchNarrativeAnalyzer.analyze(inl)
            decode_times.append((time.perf_counter() - td0) * 1000.0)

            # 2) Full EditorialContextPacket incl. 5-Sport Local RAG (< 25ms CPU offline)
            t0 = time.perf_counter()
            last_pkt = await build_editorial_context_packet(S1_PROMPT, sport_type="Bóng đá")
            packet_times.append((time.perf_counter() - t0) * 1000.0)
        return last_pkt, decode_times, packet_times

    vram_before, _ = _read_gpu_vram_mib()
    packet, decode_timings, timings = _run_async(_run_warm_bench())
    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)
    decode_median_ms = round(sorted(decode_timings)[len(decode_timings) // 2], 2)
    decode_avg_ms = round(sum(decode_timings) / len(decode_timings), 2)
    sorted_t = sorted(timings)
    median_ms = round(sorted_t[len(sorted_t) // 2], 2)
    avg_ms = round(sum(timings) / len(timings), 2)

    assert packet["topic_intent"] == "MATCH_RECAP"
    assert packet["resolution_source"] == "USER_INLINE_TIMELINE"
    assert packet["allow_score_claims"] is True
    assert packet["sport_type"] == "Bóng đá"
    mt = packet["match_telemetry"]
    assert mt["home_team"] == "Liverpool" and mt["away_team"] == "Chelsea"
    assert mt["home_score"] == 2 and mt["away_score"] == 1
    assert [e["minute_display"] for e in mt["timeline_events"]] == ["29'", "48'", "51'"]
    assert mt["team_stats"]["home_possession_pct"] == 43 and mt["team_stats"]["away_possession_pct"] == 57

    mps = packet.get("mandatory_points") or []
    assert any("khả năng thoát pressing" in p.lower() for p in mps), mps
    assert packet["tactical_archetype"] == ARCHETYPE_COUNTER_ATTACK
    assert "48'" in packet["turning_point"] and "51'" in packet["turning_point"] and "3 phút" in packet["turning_point"]
    assert "43%" in packet["narrative_insight"] and "57%" in packet["narrative_insight"]
    assert len(packet["dynamic_h2_outline"]) == 4
    assert "Liverpool 2-1 Chelsea" in packet["dynamic_h2_outline"][0]
    assert "thoát pressing" in packet["dynamic_h2_outline"][1].lower()
    assert decode_median_ms < 10.0, f"Context decoding + inline + narrative median {decode_median_ms}ms >= 10ms"
    assert median_ms < 25.0, f"Full EditorialContextPacket (with Local RAG) median {median_ms}ms >= 25ms"
    assert vram_delta <= 32, f"Context packet must use 0% VRAM (delta={vram_delta} MiB)"

    REPORT["scenario1_packet"] = {
        "topic_intent": packet["topic_intent"],
        "resolution_source": packet["resolution_source"],
        "allow_score_claims": packet["allow_score_claims"],
        "effective_focus_keyword": packet["effective_focus_keyword"],
        "score_summary": packet["score_summary"],
        "mandatory_points": mps,
        "tactical_archetype": packet["tactical_archetype"],
        "turning_point": packet["turning_point"],
        "narrative_insight": packet["narrative_insight"],
        "dynamic_h2_outline": packet["dynamic_h2_outline"],
        "matched_rag_count": packet["matched_rag_count"],
        "resolved_facts_preview": packet["resolved_facts_preview"],
        "decode_inline_narrative_median_ms": decode_median_ms,
        "decode_inline_narrative_avg_ms": decode_avg_ms,
        "full_packet_median_ms": median_ms,
        "full_packet_avg_ms": avg_ms,
        "cpu_min_ms": round(min(timings), 2),
        "cpu_max_ms": round(max(timings), 2),
        "vram_delta_mib": vram_delta,
    }
    print("\n[S1 EDITORIAL CONTEXT PACKET]\n" + json.dumps(REPORT["scenario1_packet"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 2: 5-SPORT LOCAL RAG PRECISION (< 20ms CPU, 0% VRAM)
# =============================================================================


def test_scenario2_kb_has_60_plus_chunks_across_5_sports_and_4_pillars():
    assert KB_5SPORTS_PATH.is_file(), f"Missing {KB_5SPORTS_PATH}"
    raw = json.loads(KB_5SPORTS_PATH.read_text(encoding="utf-8"))
    chunks = raw.get("chunks") if isinstance(raw, dict) else raw
    assert isinstance(chunks, list) and len(chunks) >= 60, f"Expected >= 60 chunks, got {len(chunks)}"

    ids = [c.get("chunk_id") for c in chunks]
    assert len(ids) == len(set(ids)), "Duplicate chunk_id in editorial_knowledge_5sports.json"

    by_sport_count: Counter = Counter()
    by_sport_pillars: Dict[str, Set[str]] = defaultdict(set)
    required_fields = (
        "chunk_id",
        "sport_type",
        "category",
        "topic_tags",
        "title",
        "verified_facts",
        "pro_journalist_terms",
        "practical_court_tip",
    )
    for ch in chunks:
        for k in required_fields:
            assert k in ch, f"Chunk {ch.get('chunk_id')} missing {k}"
        assert isinstance(ch["topic_tags"], list) and len(ch["topic_tags"]) >= 3
        assert isinstance(ch["verified_facts"], list) and 3 <= len(ch["verified_facts"]) <= 6
        assert isinstance(ch["pro_journalist_terms"], list) and len(ch["pro_journalist_terms"]) >= 1
        assert str(ch["practical_court_tip"]).strip()
        by_sport_count[ch["sport_type"]] += 1
        by_sport_pillars[ch["sport_type"]].add(ch["category"])

    for sp in CORE_FIVE_SPORTS:
        assert by_sport_count[sp] >= 12, f"{sp} has only {by_sport_count[sp]} chunks"
        missing_pillars = set(REQUIRED_FOUR_PILLARS) - by_sport_pillars[sp]
        assert not missing_pillars, f"{sp} missing pillars: {missing_pillars}"

    retriever = EditorialLocalRAGRetriever.get_instance()
    assert retriever.kb_chunk_count == len(chunks)
    REPORT["scenario2_kb"] = {
        "total_chunks": len(chunks),
        "per_sport": dict(by_sport_count),
        "pillars_per_sport": {sp: sorted(by_sport_pillars[sp]) for sp in CORE_FIVE_SPORTS},
    }


FIVE_SPORT_RAG_CASES: Tuple[Dict[str, Any], ...] = (
    {
        "prompt": "chọn vợt Pickleball cho người mới đỡ mỏi cổ tay",
        "expected_sport": "Pickleball",
        "expected_intent": "GEAR_AND_HEALTH",
        "required_specs": ("16mm", "215g", "2.13m"),
    },
    {
        "prompt": "chiến thuật thoát pressing sân 7 người",
        "expected_sport": "Bóng đá",
        "expected_intent": "TECHNIQUE_GUIDE",
        "required_specs": ("2-3-1", "8–12m", "half-space"),
    },
    {
        "prompt": "mức căng cước cầu lông phong trào",
        "expected_sport": "Cầu lông",
        "expected_intent": "GEAR_AND_HEALTH",
        "required_specs": ("1.524m", "9.0", "10.5"),
    },
    {
        "prompt": "dây vợt Tennis chống đau khuỷu tay",
        "expected_sport": "Tennis",
        "expected_intent": "GEAR_AND_HEALTH",
        "required_specs": ("Multifilament", "Tennis Elbow"),
    },
    {
        "prompt": "luật bóng rổ 3x3 FIBA",
        "expected_sport": "Bóng rổ",
        "expected_intent": "TECHNIQUE_GUIDE",
        "required_specs": ("12 giây", "21 điểm"),
    },
)


def test_scenario2_five_sport_local_rag_precision_under_20ms_zero_vram():
    async def _run_all_five() -> List[Tuple[Dict[str, Any], Dict[str, Any], float, Dict[str, Any], float]]:
        # Warm singleton + async loop once
        retrieve_grounding_knowledge("warmup", sport_type="Bóng đá")
        await build_editorial_context_packet("warmup", sport_type="Bóng đá")
        out_rows = []
        for case in FIVE_SPORT_RAG_CASES:
            prompt = case["prompt"]
            rag_times: List[float] = []
            rag_res: Dict[str, Any] = {}
            for _ in range(5):
                t0 = time.perf_counter()
                rag_res = retrieve_grounding_knowledge(prompt, sport_type=None, top_k=4)
                rag_times.append((time.perf_counter() - t0) * 1000.0)
            rag_med_ms = round(sorted(rag_times)[len(rag_times) // 2], 2)

            pkt_times: List[float] = []
            pkt: Dict[str, Any] = {}
            for _ in range(3):
                t1 = time.perf_counter()
                pkt = await build_editorial_context_packet(prompt, sport_type=None)
                pkt_times.append((time.perf_counter() - t1) * 1000.0)
            pkt_med_ms = round(sorted(pkt_times)[len(pkt_times) // 2], 2)
            out_rows.append((case, rag_res, rag_med_ms, pkt, pkt_med_ms))
        return out_rows

    vram_before, _ = _read_gpu_vram_mib()
    measured = _run_async(_run_all_five())

    rows: List[Dict[str, Any]] = []
    for case, rag_res, rag_avg_ms, pkt, pkt_ms in measured:
        prompt = case["prompt"]

        assert rag_res["sport_type"] == case["expected_sport"], (prompt, rag_res["sport_type"])
        assert pkt["sport_type"] == case["expected_sport"], (prompt, pkt["sport_type"])
        assert pkt["topic_intent"] == case["expected_intent"], (prompt, pkt["topic_intent"])
        assert pkt["resolution_source"] == "LOCAL_RAG_5SPORTS", (prompt, pkt["resolution_source"])
        assert pkt["allow_score_claims"] is False

        facts_blob = " | ".join(rag_res["matched_facts"])
        facts_low = facts_blob.lower()
        for spec in case["required_specs"]:
            assert spec.lower() in facts_low, f"Query {prompt!r} missing spec {spec!r} in matched_facts: {rag_res['matched_facts']}"

        outline = pkt.get("dynamic_h2_outline") or []
        assert len(outline) == 4 and all(len(h.strip()) >= 12 for h in outline), outline
        assert rag_avg_ms < 20.0, f"RAG query {prompt!r} took {rag_avg_ms}ms >= 20ms"
        assert pkt_ms < 20.0, f"Context packet for {prompt!r} took {pkt_ms}ms >= 20ms"

        rows.append(
            {
                "prompt": prompt,
                "sport_type": pkt["sport_type"],
                "topic_intent": pkt["topic_intent"],
                "matched_rag_count": rag_res["matched_rag_count"],
                "rag_avg_ms": rag_avg_ms,
                "packet_ms": pkt_ms,
                "verified_specs": list(case["required_specs"]),
                "dynamic_h2_outline": outline,
            }
        )

    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)
    assert vram_delta <= 32, f"5-sport Local RAG must use 0% VRAM (delta={vram_delta} MiB)"

    REPORT["scenario2_rag"] = {
        "queries": rows,
        "max_rag_avg_ms": max(r["rag_avg_ms"] for r in rows),
        "max_packet_ms": max(r["packet_ms"] for r in rows),
        "vram_before_mib": vram_before,
        "vram_after_mib": vram_after,
        "vram_delta_mib": vram_delta,
    }
    print("\n[S2 5-SPORT LOCAL RAG]\n" + json.dumps(REPORT["scenario2_rag"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 3: FULL AIR-GAPPED OFFLINE SIMULATION (SPORTY_OFFLINE_ONLY UNSET!)
# =============================================================================


def test_scenario3_live_5004_serves_stage2_resolve_context_route():
    with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(20.0, connect=5.0)) as client:
        oa = client.get("/openapi.json")
        assert oa.status_code == 200, oa.text[:300]
        paths = set((oa.json() or {}).get("paths", {}).keys())
        assert "/api/admin/news/resolve-context" in paths, "Live :5004 missing /api/admin/news/resolve-context"
        assert "/api/admin/news/generate-from-prompt" in paths

        resp = client.post(
            "/api/admin/news/resolve-context",
            json={"prompt": S1_PROMPT, "sport_type": "Bóng đá"},
            headers=_admin_headers(),
        )
        assert resp.status_code == 200, resp.text[:400]
        data = resp.json()
        assert data.get("success") is True
        cs = data.get("context_summary") or {}
        assert cs.get("topic_intent") == "MATCH_RECAP"
        assert cs.get("resolution_source") == "USER_INLINE_TIMELINE"
        assert cs.get("allow_score_claims") is True
        assert "Liverpool 2-1 Chelsea" in str(cs.get("score_summary") or "")
        REPORT["live_5004_resolve_context"] = {"status": resp.status_code, "context_summary": cs}


def test_scenario3_tier_c_airgapped_failsafe_under_50ms_with_offline_env_unset():
    mp = pytest.MonkeyPatch()
    gap = _AirGapSocketLock()
    try:
        gap.install(mp)
        assert os.getenv("SPORTY_OFFLINE_ONLY") is None
        # Warm resolver
        _run_async(build_editorial_context_packet("chọn vợt Pickleball 16mm", sport_type="Pickleball"))
        t0 = time.perf_counter()
        pkt = _run_async(
            build_editorial_context_packet("tóm tắt diễn biến livepool vs Chelsea", sport_type="Bóng đá")
        )
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    finally:
        mp.undo()

    assert pkt["topic_intent"] == "MATCH_RECAP"
    assert pkt["resolution_source"] == "LOCAL_OFFLINE_KB"
    assert pkt["allow_score_claims"] is False
    assert "Liverpool" in pkt["normalized_prompt"] and "Chelsea" in pkt["normalized_prompt"]
    assert "livepool" not in pkt["normalized_prompt"].lower()
    # Confirm Tier C actually attempted ESPN under unset SPORTY_OFFLINE_ONLY and got blocked cleanly
    assert any("espn.com" in b for b in gap.blocked), f"Expected Tier C attempt blocked by air-gap: {gap.blocked}"
    assert elapsed_ms < 50.0, f"Air-gapped Tier C fallback took {elapsed_ms}ms >= 50ms"
    REPORT["tier_c_airgap_failsafe"] = {
        "elapsed_ms": elapsed_ms,
        "resolution_source": pkt["resolution_source"],
        "allow_score_claims": pkt["allow_score_claims"],
        "blocked_attempts": gap.blocked,
    }


AIRGAPPED_GEN_CASES: Dict[str, Dict[str, Any]] = {
    "A": {"prompt": "tóm tắt diễn biến livepool vs Chelsea", "sport_type": "Bóng đá"},
    "B": {"prompt": "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51'", "sport_type": "Bóng đá"},
    "C1": {"prompt": "cách chọn vợt Picklebal đỡ mỏi cổ tay", "sport_type": ""},
    "C2": {"prompt": "bóng đá hôm nay", "sport_type": "Bóng đá"},
}


@pytest.fixture(scope="module")
def airgapped_stage2_generation() -> Dict[str, Any]:
    before_covers = _snapshot_covers()
    gap = _AirGapSocketLock()
    monitor = _VramMonitor(interval_s=0.25)
    mp = pytest.MonkeyPatch()
    results: Dict[str, Any] = {"cases": {}, "gap": gap}
    try:
        gap.install(mp)
        # Verify air-gap blocks non-internal traffic before starting
        with pytest.raises(OSError):
            socket.getaddrinfo("site.api.espn.com", 443)
        gap.blocked.clear()

        client = TestClient(main_mod.app)
        monitor.start()
        for key, spec in AIRGAPPED_GEN_CASES.items():
            clear_tier_c_cache()
            t0 = time.perf_counter()
            r = client.post(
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
            elapsed_s = round(time.perf_counter() - t0, 2)
            body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {"raw": r.text}
            cover_info: Dict[str, Any] = {}
            if r.status_code == 200:
                thumb = str((body.get("draft") or {}).get("thumbnail_url") or "")
                if thumb.startswith("/api/news/covers/"):
                    rc = client.get(thumb)
                    cover_info = {"status": rc.status_code, "ctype": rc.headers.get("content-type", "")}
                    if rc.status_code == 200:
                        with Image.open(io.BytesIO(rc.content)) as im:
                            cover_info.update({"format": im.format, "size": im.size})
            results["cases"][key] = {
                "status_code": r.status_code,
                "body": body,
                "elapsed_s": elapsed_s,
                "cover": cover_info,
            }
    finally:
        try:
            peak, total = monitor.stop()
        except Exception:
            peak, total = 0, 0
        mp.undo()
        results["peak_vram_mb"] = peak
        results["total_vram_mb"] = total
        results["vram_samples"] = len(monitor.samples)
        results["cleaned_covers"] = _cleanup_new_covers(before_covers)

    summary_map: Dict[str, Any] = {}
    for k, c in results["cases"].items():
        b = c.get("body") or {}
        d = b.get("draft") or {}
        a = b.get("audit") or {}
        cs = b.get("context_summary") or d.get("context_summary") or {}
        summary_map[k] = {
            "status_code": c["status_code"],
            "elapsed_s": c["elapsed_s"],
            "title": d.get("title"),
            "sport_type": d.get("sport_type"),
            "resolution_source": cs.get("resolution_source"),
            "topic_intent": cs.get("topic_intent"),
            "allow_score_claims": cs.get("allow_score_claims"),
            "matched_rag_count": cs.get("matched_rag_count"),
            "tactical_archetype": cs.get("tactical_archetype"),
            "turning_point": cs.get("turning_point"),
            "score_summary": cs.get("score_summary"),
            "cta_label": d.get("cta_label"),
            "cta_url": d.get("cta_url"),
            "ai_model_used": d.get("ai_model_used"),
            "used_fallback": d.get("used_fallback"),
            "audit_score": a.get("google_readiness_score", a.get("score")),
            "audit_has_critical_errors": a.get("has_critical_errors"),
            "h2": [s.get("heading") for s in (d.get("sections") or [])],
            "sections": d.get("sections"),
            "summary_bullets": d.get("summary_bullets"),
            "court_tip": d.get("court_tip"),
            "cover": c.get("cover"),
        }
    REPORT["scenario3_airgapped"] = {
        "cases": summary_map,
        "peak_vram_mb": peak,
        "total_vram_mb": total,
        "vram_samples": len(monitor.samples),
        "blocked_external_attempts": list(gap.blocked),
    }
    try:
        DUMP_PATH.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    except OSError:
        pass
    print(
        "\n[S3 AIR-GAPPED LIVE OLLAMA SUMMARY]\n"
        + json.dumps(
            {
                k: {kk: vv for kk, vv in v.items() if kk not in ("sections", "summary_bullets")}
                for k, v in summary_map.items()
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    print(f"[S3 VRAM] peak={peak}/{total} MiB | blocked_tier_c={gap.blocked[:6]}")
    return results


def _assert_common_live_draft(key: str, case: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    assert case["status_code"] == 200, f"Ca {key} failed: {json.dumps(case['body'], ensure_ascii=False)[:1000]}"
    body = case["body"]
    assert body.get("success") is True
    draft = body["draft"]
    audit = body.get("audit") or {}
    cs = body.get("context_summary") or draft.get("context_summary") or {}
    assert cs, f"Ca {key} missing context_summary"
    assert draft.get("used_fallback") is False, f"Ca {key} fell back to template instead of live Local Ollama"
    assert "sporty-editorial-writer" in str(draft.get("ai_model_used") or ""), draft.get("ai_model_used")
    assert len(str(draft.get("title") or "").strip()) >= 15
    assert isinstance(draft.get("sections"), list) and len(draft["sections"]) >= 2
    assert all(str(s.get("heading") or "").strip() and str(s.get("body") or "").strip() for s in draft["sections"])
    assert not re.search(r"https?://", json.dumps(draft, ensure_ascii=False)), f"Ca {key} leaked external URL"
    for sec in draft["sections"]:
        assert not re.match(r"^H2(?:\.\d+)?\s*[:\-–]", str(sec.get("heading") or "").strip(), re.I), (
            f"Ca {key} echoed literal H2 prefix in heading: {sec.get('heading')!r}"
        )
    reader_blob = _article_reader_text(draft)
    for raw_enum in ("DAILY_MATCHDAY", "MATCH_RECAP", "TACTICAL_PREVIEW", "GEAR_AND_HEALTH", "TECHNIQUE_GUIDE"):
        assert raw_enum not in reader_blob, f"Ca {key} leaked raw enum token {raw_enum!r} into article body"
    cov = case.get("cover") or {}
    assert cov.get("status") == 200 and cov.get("format") == "WEBP", cov
    exp_label, exp_url = _cta_tuple(get_default_cta_for_sport(draft["sport_type"]))
    assert draft["cta_url"] == exp_url and draft["cta_label"] == exp_label, (draft["cta_label"], draft["cta_url"], exp_label, exp_url)
    return body, draft, audit, cs


def test_scenario3_ca_a_airgapped_no_score_zero_fabrication(airgapped_stage2_generation):
    body, draft, audit, cs = _assert_common_live_draft("A", airgapped_stage2_generation["cases"]["A"])
    assert cs["topic_intent"] == "MATCH_RECAP"
    assert cs["resolution_source"] == "LOCAL_OFFLINE_KB"
    assert cs["allow_score_claims"] is False
    assert "Liverpool" in str(cs.get("normalized_prompt") or "") and "Chelsea" in str(cs.get("normalized_prompt") or "")
    assert "livepool" not in str(cs.get("normalized_prompt") or "").lower()

    reader_text = _article_reader_text(draft)
    assert "livepool" not in reader_text.lower()
    assert "Liverpool" in reader_text and "Chelsea" in reader_text

    # 0% fabricated final scorelines or goal minutes!
    bad_scores = _find_fabricated_scorelines(reader_text)
    bad_minutes = _find_fabricated_goal_minutes(reader_text)
    assert not bad_scores, f"Ca A fabricated final scorelines under allow_score_claims=False: {bad_scores}\n{reader_text}"
    assert not bad_minutes, f"Ca A fabricated goal minutes under allow_score_claims=False: {bad_minutes}\n{reader_text}"

    # Verify Tier C attempted only ESPN under socket lock & failed-safe cleanly
    gap: _AirGapSocketLock = airgapped_stage2_generation["gap"]
    assert any("espn.com" in b for b in gap.blocked), f"Expected Tier C attempt blocked by air-gap: {gap.blocked}"
    non_espn = [b for b in gap.blocked if "espn.com" not in b]
    assert not non_espn, f"Unexpected non-ESPN external network attempts: {non_espn}"
    assert any("11434" in a for a in gap.allowed), "Expected live Local Ollama calls on 127.0.0.1:11434"


def test_scenario3_ca_b_airgapped_inline_timeline_cited_accurately(airgapped_stage2_generation):
    body, draft, audit, cs = _assert_common_live_draft("B", airgapped_stage2_generation["cases"]["B"])
    assert cs["topic_intent"] == "MATCH_RECAP"
    assert cs["resolution_source"] == "USER_INLINE_TIMELINE"
    assert cs["allow_score_claims"] is True
    assert draft["sport_type"] == "Bóng đá"

    reader_text = _article_reader_text(draft)
    assert re.search(r"2\s*[-–]\s*1", reader_text), f"Ca B missing verified score 2-1:\n{reader_text}"
    for minute in ("29", "48", "51"):
        assert re.search(rf"(?:{minute}\s*['’]|phút\s+(?:thứ\s+)?{minute}\b)", reader_text, re.IGNORECASE), (
            f"Ca B missing verified goal minute {minute}':\n{reader_text}"
        )
    for scorer in ("salah", "jackson", "jones"):
        assert scorer in reader_text.lower(), f"Ca B missing verified scorer {scorer}:\n{reader_text}"


def test_scenario3_ca_c_airgapped_pickleball_rag_and_bong_da_hom_nay(airgapped_stage2_generation):
    # Ca C1: Pickleball Local RAG
    _, draft_c1, _, cs_c1 = _assert_common_live_draft("C1", airgapped_stage2_generation["cases"]["C1"])
    assert draft_c1["sport_type"] == "Pickleball"
    assert cs_c1["resolution_source"] == "LOCAL_RAG_5SPORTS"
    assert cs_c1["allow_score_claims"] is False
    assert int(cs_c1["matched_rag_count"]) >= 1
    txt_c1 = _article_reader_text(draft_c1)
    assert not re.search(r"\bpicklebal\b", txt_c1, re.IGNORECASE)
    assert "pickleball" in txt_c1.lower()
    # Must contain concrete Local RAG paddle/wrist grounding terms
    c1_low = txt_c1.lower()
    assert any(tok in c1_low for tok in ("16mm", "215", "230", "7.6", "polymer", "honeycomb", "4.0", "4.125")), (
        f"Ca C1 missing Local RAG Pickleball paddle specs:\n{txt_c1}"
    )

    # Ca C2: Bóng đá hôm nay (Tier B SPORTY Internal DB, air-gapped!)
    _, draft_c2, _, cs_c2 = _assert_common_live_draft("C2", airgapped_stage2_generation["cases"]["C2"])
    assert draft_c2["sport_type"] == "Bóng đá"
    assert cs_c2["topic_intent"] == "DAILY_MATCHDAY"
    assert cs_c2["resolution_source"] in ("SPORTY_INTERNAL_DB", "LOCAL_OFFLINE_KB")
    assert cs_c2["allow_score_claims"] is False
    txt_c2 = _article_reader_text(draft_c2)
    txt_c2_low = txt_c2.lower()
    assert "sporty" in txt_c2_low
    leaked_intl = [e for e in INTERNATIONAL_LEAK_ENTITIES if e in txt_c2_low]
    assert not leaked_intl, f"Ca C2 leaked international clubs/leagues while air-gapped: {leaked_intl}"
    bad_scores = _find_fabricated_scorelines(txt_c2)
    assert not bad_scores, f"Ca C2 fabricated scorelines under allow_score_claims=False: {bad_scores}\n{txt_c2}"


def test_scenario3_peak_vram_under_3584(airgapped_stage2_generation):
    peak = int(airgapped_stage2_generation["peak_vram_mb"])
    total = int(airgapped_stage2_generation["total_vram_mb"])
    assert airgapped_stage2_generation["vram_samples"] >= 5
    assert 0 < peak < VRAM_BUDGET_MIB, f"Peak VRAM {peak}/{total} MiB >= {VRAM_BUDGET_MIB} MiB budget"


# =============================================================================
# SCENARIO 4: STRICT SCALAR TELEMETRY SANITIZER (0 EXTERNAL URLs / LOGOS / PROSE)
# =============================================================================


def _realistic_espn_payloads() -> Tuple[Dict[str, Any], Dict[str, Any]]:
    raw_scoreboard = {
        "leagues": [
            {
                "id": "23",
                "slug": "eng.1",
                "name": "English Premier League",
                "logos": [{"href": "https://a.espncdn.com/i/leaguelogos/soccer/500/23.png"}],
                "links": [{"href": "https://www.espn.com/soccer/league/_/name/eng.1"}],
            }
        ],
        "events": [
            {
                "id": "704351",
                "date": "2026-10-20T15:30:00Z",
                "name": "Liverpool at Anfield defeats Chelsea in thrilling clash",
                "links": [
                    {"href": "https://www.espn.com/soccer/match/_/gameId/704351", "text": "Matchcast"},
                    {"href": "https://www.espn.com/soccer/report/_/gameId/704351", "text": "Recap Article"},
                ],
                "competitions": [
                    {
                        "id": "704351",
                        "date": "2026-10-20T15:30:00Z",
                        "venue": {
                            "fullName": "Anfield",
                            "address": {"city": "Liverpool", "image": "https://a.espncdn.com/photo/anfield.jpg"},
                        },
                        "status": {"type": {"state": "post", "completed": True, "description": "Full Time"}},
                        "headlines": [
                            {
                                "description": "PROSE_LEAK_GUARD: Mohamed Salah and Curtis Jones powered Liverpool past Chelsea in a dramatic Premier League victory.",
                                "shortLinkText": "PROSE_LEAK_HEADLINE: Liverpool edge Chelsea at Anfield",
                            }
                        ],
                        "competitors": [
                            {
                                "id": "364",
                                "homeAway": "home",
                                "score": "2",
                                "linescores": [{"value": 1.0}, {"value": 1.0}],
                                "team": {
                                    "id": "364",
                                    "displayName": "Liverpool",
                                    "logo": "https://a.espncdn.com/i/teamlogos/soccer/500/364.png",
                                    "links": [{"href": "https://www.espn.com/soccer/team/_/id/364/liverpool"}],
                                },
                                "statistics": [
                                    {"name": "possessionPct", "displayValue": "43"},
                                    {"name": "totalShots", "displayValue": "9"},
                                    {"name": "shotsOnTarget", "displayValue": "5"},
                                    {"name": "wonCorners", "displayValue": "3"},
                                ],
                            },
                            {
                                "id": "363",
                                "homeAway": "away",
                                "score": "1",
                                "linescores": [{"value": 0.0}, {"value": 1.0}],
                                "team": {
                                    "id": "363",
                                    "displayName": "Chelsea",
                                    "logo": "https://a.espncdn.com/i/teamlogos/soccer/500/363.png",
                                    "links": [{"href": "https://www.espn.com/soccer/team/_/id/363/chelsea"}],
                                },
                                "statistics": [
                                    {"name": "possessionPct", "displayValue": "57"},
                                    {"name": "totalShots", "displayValue": "12"},
                                    {"name": "shotsOnTarget", "displayValue": "2"},
                                    {"name": "wonCorners", "displayValue": "5"},
                                ],
                            },
                        ],
                        "details": [
                            {
                                "type": {"text": "Penalty - Scored"},
                                "clock": {"displayValue": "29'"},
                                "scoringPlay": True,
                                "penaltyKick": True,
                                "team": {"id": "364", "displayName": "Liverpool"},
                                "athletesInvolved": [
                                    {
                                        "displayName": "Mohamed Salah",
                                        "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/173896.png",
                                        "links": [{"href": "https://www.espn.com/soccer/player/_/id/173896"}],
                                    }
                                ],
                                "text": "PROSE_EVENT_COMMENTARY: Salah calmly converts the spot kick into the bottom corner.",
                            }
                        ],
                    }
                ],
            }
        ],
    }

    raw_summary = {
        "header": {"id": "704351"},
        "article": {
            "headline": "PROSE_ARTICLE_HEADLINE: Slot praises Liverpool resilience",
            "story": "PROSE_ARTICLE_BODY: Full copyrighted English match report from https://www.espn.com/soccer/story/999",
            "images": [{"url": "https://a.espncdn.com/photo/2026/1020/match_hero.jpg"}],
        },
        "boxscore": {
            "teams": [
                {
                    "team": {
                        "id": "364",
                        "displayName": "Liverpool",
                        "logo": "https://a.espncdn.com/i/teamlogos/soccer/500/364.png",
                    },
                    "statistics": [
                        {"name": "possessionPct", "displayValue": "43"},
                        {"name": "totalShots", "displayValue": "9"},
                        {"name": "shotsOnTarget", "displayValue": "5"},
                        {"name": "wonCorners", "displayValue": "3"},
                    ],
                },
                {
                    "team": {
                        "id": "363",
                        "displayName": "Chelsea",
                        "logo": "https://a.espncdn.com/i/teamlogos/soccer/500/363.png",
                    },
                    "statistics": [
                        {"name": "possessionPct", "displayValue": "57"},
                        {"name": "totalShots", "displayValue": "12"},
                        {"name": "shotsOnTarget", "displayValue": "2"},
                        {"name": "wonCorners", "displayValue": "5"},
                    ],
                },
            ]
        },
        "keyEvents": [
            {
                "type": {"text": "Goal"},
                "clock": {"displayValue": "48'"},
                "scoringPlay": True,
                "team": {"id": "363", "displayName": "Chelsea"},
                "athletesInvolved": [
                    {
                        "displayName": "Nicolas Jackson",
                        "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/318944.jpg",
                    }
                ],
                "text": "PROSE_JACKSON_DESC: Nicolas Jackson fires past Kelleher after VAR check.",
            },
            {
                "type": {"text": "Goal"},
                "clock": {"displayValue": "51'"},
                "scoringPlay": True,
                "team": {"id": "364", "displayName": "Liverpool"},
                "athletesInvolved": [
                    {
                        "displayName": "Curtis Jones",
                        "headshot": "https://a.espncdn.com/i/headshots/soccer/players/full/279540.png",
                    }
                ],
                "text": "PROSE_JONES_DESC: Curtis Jones controls Salah's cross and finishes inside the box.",
            },
        ],
    }
    return raw_scoreboard, raw_summary


def test_scenario4_strict_scalar_telemetry_sanitizer_zero_urls_zero_prose(monkeypatch):
    raw_sb, raw_sum = _realistic_espn_payloads()
    sanitized = sanitize_espn_scoreboard_payload(
        raw_sb,
        summary_payload=raw_sum,
        league_slug="eng.1",
        target_teams=["Liverpool", "Chelsea"],
    )

    assert sanitized["league_name_vi"] == "Ngoại hạng Anh (Premier League)"
    assert sanitized["match_status"] == "FINISHED"
    assert sanitized["home_team"] == "Liverpool" and sanitized["away_team"] == "Chelsea"
    assert sanitized["home_score"] == 2 and sanitized["away_score"] == 1
    assert sanitized["halftime_score"] == "1-0"
    assert sanitized["venue_name"] == "Anfield"
    assert sanitized["kickoff_vn"] == "22:30 20/10/2026"

    events = sanitized["key_events"]
    assert [(e["player_name"], e["minute_display"], e["event_kind"]) for e in events] == [
        ("Mohamed Salah", "29'", "PENALTY_GOAL"),
        ("Nicolas Jackson", "48'", "GOAL"),
        ("Curtis Jones", "51'", "GOAL"),
    ]
    st = sanitized["team_stats"]
    assert st["home_possession_pct"] == 43 and st["away_possession_pct"] == 57
    assert st["home_total_shots"] == 9 and st["away_total_shots"] == 12
    assert st["home_shots_on_target"] == 5 and st["away_shots_on_target"] == 2
    assert st["home_corners"] == 3 and st["away_corners"] == 5

    # Feed sanitized telemetry through build_editorial_context_packet (simulating live Tier C hit)
    async def _fake_tier_c(**kwargs):
        return sanitized

    monkeypatch.setattr(resolver_mod, "fetch_espn_match_telemetry", _fake_tier_c)
    pkt = _run_async(build_editorial_context_packet("tóm tắt diễn biến Liverpool vs Chelsea", sport_type="Bóng đá"))
    assert pkt["resolution_source"] == "LIVE_MATCH_TELEMETRY"
    assert pkt["allow_score_claims"] is True
    assert pkt["tactical_archetype"] == ARCHETYPE_COUNTER_ATTACK
    assert "48'" in pkt["turning_point"] and "51'" in pkt["turning_point"] and "3 phút" in pkt["turning_point"]

    # Strict 0-URL, 0-logo, 0-ESPN-domain, 0-English-prose check on BOTH sanitized output and ContextPacket!
    forbidden_patterns = (
        r"https?://",
        r"\.png\b",
        r"\.jpe?g\b",
        r"espn(?:cdn)?\.com",
        r"PROSE_LEAK_GUARD",
        r"PROSE_LEAK_HEADLINE",
        r"PROSE_EVENT_COMMENTARY",
        r"PROSE_ARTICLE_HEADLINE",
        r"PROSE_ARTICLE_BODY",
        r"PROSE_JACKSON_DESC",
        r"PROSE_JONES_DESC",
    )
    for label, obj in (("sanitized_payload", sanitized), ("editorial_context_packet", pkt)):
        blob = json.dumps(obj, ensure_ascii=False)
        for pat in forbidden_patterns:
            assert not re.search(pat, blob, flags=re.IGNORECASE), f"Forbidden pattern {pat!r} leaked in {label}!"

    REPORT["scenario4_sanitizer"] = {
        "home_team": sanitized["home_team"],
        "away_team": sanitized["away_team"],
        "score": f"{sanitized['home_score']}-{sanitized['away_score']}",
        "halftime_score": sanitized["halftime_score"],
        "events": [f"{e['player_name']} {e['minute_display']} ({e['event_kind']})" for e in events],
        "team_stats": st,
        "external_urls_found": 0,
        "prose_leaks_found": 0,
        "packet_resolution_source": pkt["resolution_source"],
        "packet_tactical_archetype": pkt["tactical_archetype"],
    }


# =============================================================================
# SCENARIO 5: FULL SYSTEM COMPILE, UI INVARIANTS, TYPOGRAPHY & VITE BUILD
# =============================================================================


def test_scenario5_py_compile_all_ai_service_python():
    py_files = sorted(p for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(py_files) >= 60, f"Expected >= 60 .py files under app/, got {len(py_files)}"
    targets = [str(p) for p in py_files] + [str(Path(__file__).resolve())]
    proc = subprocess.run(
        [sys.executable, "-m", "py_compile", *targets],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=180,
    )
    REPORT["py_compile"] = {"ai_app_files": len(py_files), "total_compiled": len(targets), "rc": proc.returncode}
    assert proc.returncode == 0, f"py_compile failed:\n{proc.stdout}\n{proc.stderr}"


def test_scenario5_frontend_stage2_ui_invariants():
    composer = (NEWSROOM_DIR / "NewsroomComposerTab.jsx").read_text(encoding="utf-8")
    shared = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")
    panel = (NEWSROOM_DIR / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    barrel = (FRONTEND_DIR / "src" / "components" / "Admin" / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")

    assert len([ln for ln in barrel.splitlines() if ln.strip()]) == 1
    assert len(panel.splitlines()) <= 750
    assert "Tóm tắt diễn biến trận đấu" in composer
    assert "Bóng đá hôm nay" in composer
    assert "/api/admin/news/resolve-context" in composer
    assert "Đã phân tích diễn biến thật" in (composer + shared)
    assert "Local RAG" in (composer + shared)
    assert "Chế độ phân tích chiến thuật" in (composer + shared)
    # Zero white-background buttons in composer
    assert "bg-white text-" not in composer and 'className="bg-white' not in composer
    REPORT["frontend_invariants"] = {
        "barrel_lines": len([ln for ln in barrel.splitlines() if ln.strip()]),
        "panel_lines": len(panel.splitlines()),
        "white_bg_buttons": 0,
    }


def test_scenario5_frontend_typography_check():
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
    REPORT["typography"] = {"rc": typo.returncode, "tail": out.strip().splitlines()[-3:]}
    assert typo.returncode == 0, f"check-vi-typography.mjs failed:\n{out}"


def test_scenario5_frontend_vite_build():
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
    REPORT["vite_build"] = {"rc": build.returncode, "tail": out.strip().splitlines()[-2:]}
    assert build.returncode == 0, f"vite build failed:\n{out[-4000:]}"
    assert "built in" in out


def test_zz_print_stage2_final_report():
    try:
        DUMP_PATH.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    except OSError:
        pass
    print("\n[STAGE2-QA FINAL REPORT]\n" + json.dumps(REPORT, ensure_ascii=False, indent=2, default=str))
