"""
SPORTY Stage 4 — Unified Newsroom Upgrade: Query Understanding, Local Fixtures Store,
Answerability Gate, Section-by-Section Long-Form Writing, Honest Auditor & RTX 3050 Ti VRAM Stress.
File: datasets-and-tests/test_stage4_query_understanding_fixtures_and_length.py

Scenarios (plan Component 6):
  1. Intent accuracy >= 95% on datasets/newsroom_prompt_bank.jsonl; the SEO keyword is NEVER the raw question;
     "Liverpool sẽ gặp ai tiếp theo" -> NEXT_FIXTURE + "lịch thi đấu Liverpool"; CPU < 5ms median.
  2. "Liverpool sẽ gặp ai tiếp theo":
       - empty Fixtures Store -> NEEDS_INPUT, 0 Ollama calls (generator never invoked, 0 packets to :11434);
       - after inserting 1 manual fixture -> live article names the correct opponent, kickoff and competition.
  3. Sync from a saved sample scoreboard JSON payload -> stored correctly, 0 URLs in DB;
     under a socket lock the sync finishes quietly, old data intact, lookups still work.
  4. Live Ollama MATCH_RECAP (Liverpool 2-1 Chelsea timeline), NEXT_FIXTURE, TECHNIQUE_GUIDE:
     >= 450 words, every H2 >= 90 words, 0 duplicate sentences, 0 sections copied from a Sapo sentence,
     Jackson described as the equaliser (gỡ hòa), peak VRAM < 3584 MiB.
  5. Auditor: 160-word article capped <= 74; catches 'Jackson mở tỷ số' (goal role), 'Liverpool kiểm soát bóng
     hiệu quả hơn 43%' (possession direction) and 'lập kỷ lục' (fabricated achievement).
  6. CSV import: valid rows accepted; URL / missing-column rows rejected with clear errors (store + API).
  7. Stress: 3 consecutive section-by-section articles concurrently with booking chat (/api/ai/chat + booking_advisor):
     0 timeouts, 0 OOM, peak VRAM < 3584 MiB (nvidia-smi baseline / peak / post).

Run:  py -m pytest datasets-and-tests/test_stage4_query_understanding_fixtures_and_length.py -v -s
Env:  STAGE4_AI_BASE_URL (default http://127.0.0.1:5004)
"""

from __future__ import annotations

import asyncio
import base64
import datetime
import difflib
import hashlib
import hmac
import importlib
import ipaddress
import json
import os
import re
import socket
import sqlite3
import statistics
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

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
TESTS_DIR = REPO_ROOT / "datasets-and-tests"
PROMPT_BANK_PATH = TESTS_DIR / "datasets" / "newsroom_prompt_bank.jsonl"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
LIVE_BASE_URL = os.getenv("STAGE4_AI_BASE_URL", "http://127.0.0.1:5004").rstrip("/")
REPORT_DUMP_PATH = Path(tempfile.gettempdir()) / "stage4_final_verification_report.json"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.main as main_mod  # noqa: E402
from app.booking_agent.booking_advisor import booking_advisor  # noqa: E402
from app.extensions import live_match_stats_adapter as adapter_mod  # noqa: E402
from app.extensions import local_article_generator as generator_mod  # noqa: E402
from app.extensions import sports_fixtures_store as store_mod  # noqa: E402
from app.extensions.google_news_and_spell_auditor import audit_article_fast_cpu  # noqa: E402
from app.extensions.live_match_stats_adapter import (  # noqa: E402
    clear_tier_c_cache,
    extract_inline_match_facts_from_text,
)
from app.extensions.match_context_and_rag_resolver import build_editorial_context_packet  # noqa: E402
from app.extensions.newsroom_query_understanding import understand_query  # noqa: E402

VRAM_BUDGET_MIB = 3584
QUERY_CPU_BUDGET_MS = 5.0
MIN_STANDARD_WORDS = 450
MIN_SECTION_WORDS = 90
DUP_SIMILARITY = 0.85

LOOKUP_INTENTS = (
    "NEXT_FIXTURE", "LAST_RESULT", "FIXTURE_LIST", "STANDINGS",
    "HEAD_TO_HEAD", "INJURY_NEWS", "TRANSFER_NEWS", "PLAYER_FORM",
)
EDITORIAL_INTENTS = (
    "MATCH_RECAP", "TACTICAL_PREVIEW", "DAILY_MATCHDAY",
    "TECHNIQUE_GUIDE", "GEAR_AND_HEALTH", "EVENT_PROMO",
)

LIVERPOOL_NEXT_PROMPT = "Liverpool sẽ gặp ai tiếp theo"
RECAP_PROMPT = (
    "tóm tắt diễn biến Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', "
    "Chelsea cầm bóng 57% | nhấn mạnh bản lĩnh thoát pressing"
)
TECHNIQUE_PROMPT = "kỹ thuật Third Shot Drop Pickleball cho người mới"

AIRGAP_ALLOWED_HOSTS: Set[str] = {
    "localhost", "127.0.0.1", "::1", "testserver", "ollama", "host.docker.internal",
    "1-auth-service", "2-booking-service", "3-social-service", "4-ai-service", "5-notification-service",
}

REPORT: Dict[str, Any] = {}


# =============================================================================
# Generic helpers
# =============================================================================


def _run_async(coro):
    return asyncio.run(coro)


def _strip_diacritics(raw: str) -> str:
    s = unicodedata.normalize("NFD", str(raw or ""))
    s = re.sub(r"[\u0300-\u036f]", "", s).replace("đ", "d").replace("Đ", "D")
    return s.lower().strip()


def _norm_phrase(raw: str) -> str:
    s = _strip_diacritics(raw)
    s = re.sub(r"[^\w\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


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
            "fullName": "Stage4 QA",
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


def _save_report() -> None:
    try:
        REPORT_DUMP_PATH.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    except OSError:
        pass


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
        self.baseline_mb = 0
        self.post_mb = 0
        self.total_mb = 4096
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def start(self) -> int:
        used, total = _read_gpu_vram_mib()
        self.baseline_mb, self.total_mb = used, total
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
    """Blocks every non-internal socket / httpx request with SPORTY_OFFLINE_ONLY UNSET."""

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
                raise OSError(f"STAGE4_AIRGAP_BLOCKED: {host}")
            return orig_getaddrinfo(host, *args, **kwargs)

        def _create_conn(address, *args, **kwargs):
            ok = _host_is_internal(address[0] if isinstance(address, tuple) else address)
            gap._record(ok, f"create_connection:{address}")
            if not ok:
                raise OSError(f"STAGE4_AIRGAP_BLOCKED: {address}")
            return orig_create_conn(address, *args, **kwargs)

        def _connect(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect:{address}")
                if not ok:
                    raise OSError(f"STAGE4_AIRGAP_BLOCKED: {address}")
            return orig_connect(sock_self, address)

        def _connect_ex(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect_ex:{address}")
                if not ok:
                    raise OSError(f"STAGE4_AIRGAP_BLOCKED: {address}")
            return orig_connect_ex(sock_self, address)

        def _client_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE4_AIRGAP_BLOCKED: {request.url}", request=request)
            return orig_client_send(client_self, request, *args, **kwargs)

        async def _async_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx-async:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"STAGE4_AIRGAP_BLOCKED: {request.url}", request=request)
            return await orig_async_send(client_self, request, *args, **kwargs)

        mp.setattr(socket, "getaddrinfo", _gai)
        mp.setattr(socket, "create_connection", _create_conn)
        mp.setattr(socket.socket, "connect", _connect)
        mp.setattr(socket.socket, "connect_ex", _connect_ex)
        mp.setattr(httpx.Client, "send", _client_send)
        mp.setattr(httpx.AsyncClient, "send", _async_send)


# =============================================================================
# Article text metrics (independent of the auditor under test)
# =============================================================================


def _wc(text: str) -> int:
    return len(str(text or "").split())


def _sentences(text: str) -> List[str]:
    parts = re.split(r"(?<=[.!?…])\s+|\n+", str(text or ""))
    return [p.strip() for p in parts if p and len(p.strip().split()) >= 5]


def _paragraphs(text: str) -> List[str]:
    return [p.strip() for p in re.split(r"\n\s*\n|\n", str(text or "")) if p.strip()]


def _sim(a: str, b: str) -> float:
    na, nb = _norm_phrase(a), _norm_phrase(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    return difflib.SequenceMatcher(None, na, nb).ratio()


def _article_metrics(draft: Dict[str, Any]) -> Dict[str, Any]:
    bullets = [str(b or "").strip() for b in (draft.get("summary_bullets") or []) if str(b or "").strip()]
    sections = [s for s in (draft.get("sections") or []) if isinstance(s, dict)]
    sec_words = [_wc(s.get("body")) for s in sections]
    sec_paras = [len(_paragraphs(s.get("body"))) for s in sections]
    body_words = sum(sec_words)
    sapo_words = sum(_wc(b) for b in bullets)

    # Duplicate sentences: sapo <-> body, across sections, and within a section
    tagged: List[Tuple[str, str]] = []
    for i, b in enumerate(bullets):
        for s in _sentences(b) or [b]:
            tagged.append((f"sapo{i}", s))
    for i, s in enumerate(sections):
        for sent in _sentences(s.get("body")):
            tagged.append((f"h2_{i}", sent))
    dups: List[Dict[str, Any]] = []
    for a_idx in range(len(tagged)):
        for b_idx in range(a_idx + 1, len(tagged)):
            (ta, sa), (tb, sb) = tagged[a_idx], tagged[b_idx]
            if ta.startswith("sapo") and tb.startswith("sapo"):
                continue
            r = _sim(sa, sb)
            if r >= DUP_SIMILARITY:
                dups.append({"a": ta, "b": tb, "ratio": round(r, 3), "sentence": sa[:160]})

    # Section body equal to (or a near copy of) a Sapo sentence
    sapo_copies: List[Dict[str, Any]] = []
    for i, s in enumerate(sections):
        body = str(s.get("body") or "").strip()
        for j, b in enumerate(bullets):
            if body and (_sim(body, b) >= DUP_SIMILARITY or _norm_phrase(body) == _norm_phrase(b)):
                sapo_copies.append({"section": i, "sapo": j, "body": body[:160]})
    return {
        "title": draft.get("title"),
        "sapo_words": sapo_words,
        "section_words": sec_words,
        "section_paragraphs": sec_paras,
        "body_words": body_words,
        "total_words": body_words + sapo_words,
        "court_tip_words": _wc(draft.get("court_tip")),
        "duplicate_sentences": dups,
        "sapo_copied_sections": sapo_copies,
    }


def _reader_text(draft: Dict[str, Any]) -> str:
    parts: List[str] = [str(draft.get("title") or "")]
    parts += [str(b or "") for b in (draft.get("summary_bullets") or [])]
    for s in (draft.get("sections") or []):
        if isinstance(s, dict):
            parts += [str(s.get("heading") or ""), str(s.get("body") or "")]
    parts.append(str(draft.get("court_tip") or ""))
    return "\n".join(parts)


_EQUALISER_RE = re.compile(r"gỡ hòa|gỡ hoà|cân bằng|san bằng|quân bình|gỡ lại|1-1|1 - 1", re.IGNORECASE)
_OPENER_RE = re.compile(r"mở tỷ số|mở tỉ số|khai thông thế bế tắc|bàn mở màn|vươn lên dẫn", re.IGNORECASE)


def _jackson_role_check(text: str) -> Dict[str, Any]:
    sents = [s for s in re.split(r"(?<=[.!?…])\s+|\n+", text) if "jackson" in s.lower()]
    wrong = [s for s in sents if _OPENER_RE.search(s) and not _EQUALISER_RE.search(s)]
    right = [s for s in sents if _EQUALISER_RE.search(s)]
    return {"jackson_sentences": sents, "equaliser_sentences": right, "wrong_role_sentences": wrong}


def _print_article(label: str, draft: Dict[str, Any], metrics: Dict[str, Any], audit: Dict[str, Any]) -> None:
    print("\n" + "=" * 92)
    print(f"[{label}] FULL VERBATIM ARTICLE")
    print(f"H1 TITLE: {draft.get('title')}")
    print("SAPO:")
    for i, b in enumerate(draft.get("summary_bullets") or [], start=1):
        print(f"  {i}. {b}")
    for i, s in enumerate(draft.get("sections") or [], start=1):
        print(f"\nH2.{i}: {s.get('heading')}  [{_wc(s.get('body'))} từ]")
        print(s.get("body"))
    print(f"\nCOURT_TIP [{metrics['court_tip_words']} từ]: {draft.get('court_tip')}")
    print(f"CTA: {draft.get('cta_label')} -> {draft.get('cta_url')}")
    print(
        f"WORDS: body={metrics['body_words']} | sapo={metrics['sapo_words']} | per-section={metrics['section_words']} "
        f"| AUDIT={audit.get('google_readiness_score', audit.get('score'))} critical={audit.get('has_critical_errors')}"
    )
    print("=" * 92)


def _issues(audit: Dict[str, Any]) -> List[Dict[str, Any]]:
    return list(audit.get("issues") or [])


def _issue_blob(iss: Dict[str, Any]) -> str:
    return " ".join(
        str(iss.get(k) or "") for k in ("sub_type", "category", "type", "exact_text", "reason", "message", "replacement")
    )


# =============================================================================
# SCENARIO 1 — Intent accuracy >= 95% on the prompt bank; SEO keyword never the raw question
# =============================================================================


def _load_prompt_bank() -> List[Dict[str, Any]]:
    assert PROMPT_BANK_PATH.is_file(), f"Missing prompt bank {PROMPT_BANK_PATH}"
    rows: List[Dict[str, Any]] = []
    for ln in PROMPT_BANK_PATH.read_text(encoding="utf-8").splitlines():
        if ln.strip():
            rows.append(json.loads(ln))
    return rows


_QUESTION_MARKERS_RE = re.compile(
    r"\?|\b(?:ai|khi nao|may gio|luc nao|bao gio|the nao|ra sao|thu may|khong|chua|nhieu)\b"
)


def test_scenario1_prompt_bank_intent_accuracy_ge_95_and_seo_keyword_never_raw_question():
    bank = _load_prompt_bank()
    assert len(bank) >= 140, f"Prompt bank too small: {len(bank)}"
    labelled_intents = {r["expected_intent"] for r in bank}
    assert labelled_intents == set(LOOKUP_INTENTS + EDITORIAL_INTENTS), (
        f"Prompt bank must cover all 14 intents, missing={set(LOOKUP_INTENTS + EDITORIAL_INTENTS) - labelled_intents}"
    )
    sports = {r.get("sport_type") for r in bank if r.get("sport_type")}
    assert {"Bóng đá", "Pickleball", "Cầu lông", "Tennis", "Bóng rổ"}.issubset(sports), sports

    for r in bank[:5]:
        understand_query(r["prompt"], r.get("sport_type"))  # warm

    correct = 0
    team_hits = team_total = 0
    misses: List[Dict[str, Any]] = []
    raw_question_kw: List[Dict[str, Any]] = []
    confusion: Dict[str, Dict[str, int]] = {}
    timings: List[float] = []
    for r in bank:
        t0 = time.perf_counter()
        qu = understand_query(r["prompt"], r.get("sport_type"))
        timings.append((time.perf_counter() - t0) * 1000.0)
        got = str(qu.get("intent"))
        exp = str(r["expected_intent"])
        confusion.setdefault(exp, {}).setdefault(got, 0)
        confusion[exp][got] += 1
        if got == exp:
            correct += 1
        else:
            misses.append({"prompt": r["prompt"], "expected": exp, "got": got})
        assert qu.get("intent_group") == ("LOOKUP" if got in LOOKUP_INTENTS else "EDITORIAL"), qu
        slots = qu.get("slots") or {}
        if r.get("expected_team"):
            team_total += 1
            if _norm_phrase(slots.get("team") or "") == _norm_phrase(r["expected_team"]) or _norm_phrase(
                r["expected_team"]
            ) in (_norm_phrase(slots.get("team") or ""), _norm_phrase(slots.get("opponent") or "")):
                team_hits += 1
        kw = str(qu.get("seo_keyword") or "").strip()
        assert kw, f"Empty seo_keyword for {r['prompt']!r}"
        prompt_core = _norm_phrase(r["prompt"].split("|")[0])
        is_q = bool(slots.get("is_question")) or bool(_QUESTION_MARKERS_RE.search(_strip_diacritics(r["prompt"])))
        if is_q and (_norm_phrase(kw) == prompt_core or "?" in kw):
            raw_question_kw.append({"prompt": r["prompt"], "seo_keyword": kw})

    accuracy = correct / len(bank)
    med_ms = round(statistics.median(timings), 3)
    p95_ms = round(sorted(timings)[int(len(timings) * 0.95) - 1], 3)

    qu_lfc = understand_query(LIVERPOOL_NEXT_PROMPT, "Bóng đá")
    pkt = _run_async(build_editorial_context_packet(LIVERPOOL_NEXT_PROMPT, sport_type="Bóng đá"))

    REPORT["scenario1_intent"] = {
        "bank_size": len(bank),
        "intent_accuracy": round(accuracy, 4),
        "correct": correct,
        "misses": misses,
        "team_accuracy": round(team_hits / team_total, 4) if team_total else None,
        "seo_raw_question_violations": raw_question_kw,
        "median_ms": med_ms,
        "p95_ms": p95_ms,
        "liverpool_next": {
            "intent": qu_lfc.get("intent"),
            "seo_keyword": qu_lfc.get("seo_keyword"),
            "lsi_keywords": qu_lfc.get("lsi_keywords"),
            "slots": qu_lfc.get("slots"),
            "packet_effective_focus_keyword": pkt.get("effective_focus_keyword"),
            "packet_topic_intent": pkt.get("topic_intent"),
        },
    }
    _save_report()
    print("\n[SCENARIO 1 INTENT]\n" + json.dumps(REPORT["scenario1_intent"], ensure_ascii=False, indent=2))
    print("[SCENARIO 1 CONFUSION] " + json.dumps(confusion, ensure_ascii=False))

    assert accuracy >= 0.95, f"Intent accuracy {accuracy:.2%} < 95%; misses={misses}"
    assert not raw_question_kw, f"SEO keyword equals the raw question: {raw_question_kw}"
    assert med_ms < QUERY_CPU_BUDGET_MS, f"understand_query median {med_ms}ms >= {QUERY_CPU_BUDGET_MS}ms"

    assert qu_lfc["intent"] == "NEXT_FIXTURE", qu_lfc
    assert (qu_lfc.get("slots") or {}).get("team") == "Liverpool", qu_lfc
    assert (qu_lfc.get("slots") or {}).get("is_question") is True, qu_lfc
    assert _norm_phrase(qu_lfc["seo_keyword"]) == _norm_phrase("lịch thi đấu Liverpool"), qu_lfc
    assert pkt.get("topic_intent") == "NEXT_FIXTURE", pkt.get("topic_intent")
    eff = str(pkt.get("effective_focus_keyword") or "")
    assert _norm_phrase(eff) != _norm_phrase(LIVERPOOL_NEXT_PROMPT), f"Raw question kept as focus keyword: {eff!r}"
    assert "liverpool" in eff.lower() and "ai" not in _norm_phrase(eff).split(), eff
    assert len(pkt.get("dynamic_h2_outline") or []) == 4, pkt.get("dynamic_h2_outline")
    for h in pkt.get("dynamic_h2_outline") or []:
        assert "gặp ai" not in str(h).lower(), f"Raw question leaked into H2 outline: {h!r}"

    # Inline score timeline must still route to MATCH_RECAP
    assert understand_query(RECAP_PROMPT, "Bóng đá")["intent"] == "MATCH_RECAP"


# =============================================================================
# SCENARIO 2 — "Liverpool sẽ gặp ai tiếp theo": empty -> NEEDS_INPUT (0 Ollama);
#              after manual fixture -> answerable & names opponent/kickoff/competition
# =============================================================================


def test_scenario2_empty_fixtures_needs_input_zero_ollama_and_manual_fixture_unlocks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_path = tmp_path / "stage4_s2_empty.db"
    store_mod.configure_store(sqlite_path=db_path, force_sqlite=True)
    store_mod.ensure_schema()

    ollama_calls: List[Any] = []
    gap = _AirGapSocketLock()
    gap.install(monkeypatch)

    orig_gen = generator_mod.local_article_generator.generate_article

    async def _spy_generate(*args: Any, **kwargs: Any):
        ollama_calls.append({"args": args, "kwargs": kwargs})
        return await orig_gen(*args, **kwargs)

    monkeypatch.setattr(generator_mod.local_article_generator, "generate_article", _spy_generate)

    try:
        client = TestClient(main_mod.app)

        # 2A) Empty Fixtures Store -> NEEDS_INPUT without calling Ollama
        r_empty = client.post(
            "/api/admin/news/generate-from-prompt",
            json={
                "prompt": LIVERPOOL_NEXT_PROMPT,
                "sport_type": "Bóng đá",
                "length_preset": "standard",
                "target_scope": "FULL_ARTICLE",
            },
            headers=_admin_headers(),
        )
        assert r_empty.status_code == 200, f"Unexpected HTTP {r_empty.status_code}: {r_empty.text[:500]}"
        body_empty = r_empty.json()
        assert body_empty.get("success") is False, body_empty
        assert body_empty.get("status") == "NEEDS_INPUT", body_empty
        assert ollama_calls == [], f"Ollama generator was called despite NEEDS_INPUT: {ollama_calls}"
        assert not any("11434" in a for a in gap.allowed), f"Unexpected Ollama socket activity: {gap.allowed}"

        qu = body_empty.get("query_understanding") or {}
        assert qu.get("intent") == "NEXT_FIXTURE", qu
        missing = set(body_empty.get("missing_facts") or [])
        assert {"opponent", "kickoff_vn"}.issubset(missing), f"Missing facts incomplete: {missing}"
        actions = set(body_empty.get("suggested_actions") or [])
        assert {"SYNC_FIXTURES", "MANUAL_FACTS", "FALLBACK_TACTICAL"}.issubset(actions), actions

        # 2B) Insert 1 manual fixture via POST /api/admin/news/fixtures -> now answerable with exact lookup_facts
        kickoff_iso, _, _ = _future_kickoff_vn(days_ahead=2, hour=21, minute=0)
        r_post = client.post(
            "/api/admin/news/fixtures",
            json={
                "sport_type": "Bóng đá",
                "competition": "Premier League",
                "home_team": "Liverpool",
                "away_team": "Manchester City",
                "kickoff_vn": kickoff_iso,
                "status": "UPCOMING",
                "venue": "Anfield",
            },
            headers=_admin_headers(),
        )
        assert r_post.status_code == 200, r_post.text[:400]
        assert (r_post.json() or {}).get("success") is True

        r_res = client.post(
            "/api/admin/news/resolve-context",
            json={"prompt": LIVERPOOL_NEXT_PROMPT, "sport_type": "Bóng đá"},
            headers=_admin_headers(),
        )
        assert r_res.status_code == 200, r_res.text[:400]
        cs = (r_res.json() or {}).get("context_summary") or {}
        assert cs.get("answerable") is True, cs
        assert not (cs.get("missing_facts") or []), cs
        lf = cs.get("lookup_facts") or {}
        assert "manchester city" in str(lf.get("opponent") or "").lower(), lf
        assert str(lf.get("kickoff_vn") or "").startswith(kickoff_iso[:16]), lf
        assert "premier league" in _strip_diacritics(str(lf.get("competition") or "")) or "ngoai hang anh" in _strip_diacritics(
            str(lf.get("competition") or "")
        ), lf

        REPORT["scenario2_needs_input_gate"] = {
            "empty_status": body_empty.get("status"),
            "empty_missing_facts": sorted(missing),
            "empty_suggested_actions": sorted(actions),
            "ollama_calls_when_empty": len(ollama_calls),
            "after_manual_fixture_answerable": cs.get("answerable"),
            "after_manual_lookup_facts": lf,
        }
        _save_report()
        print("\n[SCENARIO 2 NEEDS_INPUT GATE]\n" + json.dumps(REPORT["scenario2_needs_input_gate"], ensure_ascii=False, indent=2))
    finally:
        store_mod.reset_store()


# =============================================================================
# SCENARIO 3 — Saved sample JSON sync (0 URLs in DB) + socket-locked quiet sync
# =============================================================================


def _sample_scoreboard_and_standings_payloads() -> Tuple[Dict[str, Any], Dict[str, Any]]:
    tz_utc = datetime.timezone.utc
    now_utc = datetime.datetime.now(tz_utc)
    past_iso = (now_utc - datetime.timedelta(days=2)).replace(hour=15, minute=30, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
    future_iso = (now_utc + datetime.timedelta(days=4)).replace(hour=16, minute=0, second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")

    sb = {
        "season": {"year": 2026},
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
                "id": "901001",
                "date": past_iso,
                "name": "Liverpool vs Chelsea",
                "links": [{"href": "https://www.espn.com/soccer/report/_/gameId/901001"}],
                "competitions": [
                    {
                        "id": "901001",
                        "date": past_iso,
                        "venue": {"fullName": "Anfield", "address": {"image": "https://a.espncdn.com/photo/anfield.jpg"}},
                        "status": {"type": {"state": "post", "completed": True, "description": "Full Time"}},
                        "headlines": [{"description": "PROSE_BLOCK_ME: Liverpool edged Chelsea."}],
                        "competitors": [
                            {
                                "id": "364",
                                "homeAway": "home",
                                "score": "2",
                                "team": {"id": "364", "displayName": "Liverpool", "logo": "https://a.espncdn.com/364.png"},
                                "statistics": [{"name": "possessionPct", "displayValue": "43"}, {"name": "totalShots", "displayValue": "9"}],
                            },
                            {
                                "id": "363",
                                "homeAway": "away",
                                "score": "1",
                                "team": {"id": "363", "displayName": "Chelsea", "logo": "https://a.espncdn.com/363.png"},
                                "statistics": [{"name": "possessionPct", "displayValue": "57"}, {"name": "totalShots", "displayValue": "12"}],
                            },
                        ],
                        "details": [
                            {
                                "type": {"text": "Goal"},
                                "clock": {"displayValue": "29'"},
                                "scoringPlay": True,
                                "team": {"id": "364", "displayName": "Liverpool"},
                                "athletesInvolved": [{"displayName": "Mohamed Salah", "headshot": "https://a.espncdn.com/salah.png"}],
                                "text": "PROSE_BLOCK_ME: Salah scores.",
                            }
                        ],
                    }
                ],
            },
            {
                "id": "901002",
                "date": future_iso,
                "name": "Liverpool vs Newcastle United",
                "links": [{"href": "https://www.espn.com/soccer/preview/_/gameId/901002"}],
                "competitions": [
                    {
                        "id": "901002",
                        "date": future_iso,
                        "venue": {"fullName": "Anfield"},
                        "status": {"type": {"state": "pre", "completed": False, "description": "Scheduled"}},
                        "competitors": [
                            {"id": "364", "homeAway": "home", "score": None, "team": {"id": "364", "displayName": "Liverpool", "logo": "https://a.espncdn.com/364.png"}},
                            {"id": "361", "homeAway": "away", "score": None, "team": {"id": "361", "displayName": "Newcastle United", "logo": "https://a.espncdn.com/361.png"}},
                        ],
                    }
                ],
            },
        ],
    }

    standings = {
        "children": [
            {
                "name": "English Premier League",
                "standings": {
                    "seasonDisplayName": "2026-27",
                    "entries": [
                        {
                            "team": {"displayName": "Liverpool", "logos": [{"href": "https://a.espncdn.com/364.png"}]},
                            "stats": [
                                {"name": "rank", "value": 1}, {"name": "gamesPlayed", "value": 15},
                                {"name": "wins", "value": 11}, {"name": "ties", "value": 3},
                                {"name": "losses", "value": 1}, {"name": "pointDifferential", "value": 20},
                                {"name": "points", "value": 36},
                            ],
                        },
                        {
                            "team": {"displayName": "Arsenal", "logos": [{"href": "https://a.espncdn.com/359.png"}]},
                            "stats": [
                                {"name": "rank", "value": 2}, {"name": "gamesPlayed", "value": 15},
                                {"name": "wins", "value": 10}, {"name": "ties", "value": 3},
                                {"name": "losses", "value": 2}, {"name": "pointDifferential", "value": 16},
                                {"name": "points", "value": 33},
                            ],
                        },
                    ],
                },
            }
        ]
    }
    return sb, standings


def test_scenario3_sync_saved_payload_zero_urls_and_socket_lock_preserves_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_path = tmp_path / "stage4_s3_sync.db"
    store_mod.configure_store(sqlite_path=db_path, force_sqlite=True)
    store_mod.ensure_schema()
    orig_provider = adapter_mod.get_default_fixture_provider()

    try:
        sb_payload, st_payload = _sample_scoreboard_and_standings_payloads()
        static_provider = adapter_mod.StaticPayloadFixtureProvider(
            fixtures_by_league={"eng.1": sb_payload},
            standings_by_league={"eng.1": st_payload},
        )
        res_sync = _run_async(
            adapter_mod.sync_all_leagues(
                leagues=["eng.1"],
                include_standings=True,
                provider=static_provider,
            )
        )
        assert res_sync.get("success") is True, res_sync
        assert int(res_sync.get("inserted", 0)) == 2, res_sync
        assert int(res_sync.get("standings_rows", 0)) == 2, res_sync

        # Inspect raw SQLite rows directly -> 0 URLs & 0 prose leaks anywhere in DB
        with sqlite3.connect(str(db_path)) as conn:
            fx_rows = conn.execute("SELECT * FROM SportsFixtures").fetchall()
            st_rows = conn.execute("SELECT * FROM SportsStandings").fetchall()
        assert len(fx_rows) == 2 and len(st_rows) == 2
        db_dump = json.dumps({"fixtures": fx_rows, "standings": st_rows}, ensure_ascii=False)
        assert not re.search(r"https?://|espncdn|PROSE_BLOCK_ME", db_dump, re.IGNORECASE), (
            f"URL or prose leaked into SQLite fixtures DB: {db_dump[:600]}"
        )

        # Lookups work and return expected upcoming + last result + standings
        nxt = store_mod.get_next_fixture("Liverpool")
        lst = store_mod.get_last_result("Liverpool")
        tbl = store_mod.get_standings("Premier League")
        assert nxt is not None and "newcastle" in f"{nxt['home_team']} {nxt['away_team']}".lower(), nxt
        assert lst is not None and lst["home_score"] == 2 and lst["away_score"] == 1, lst
        assert tbl is not None and len(tbl.get("rows") or []) == 2 and tbl["rows"][0]["team"] == "Liverpool", tbl

        # Under strict socket lock (with default online provider), sync finishes quietly, old data intact, lookups still work
        gap = _AirGapSocketLock()
        gap.install(monkeypatch)
        offline_sync = _run_async(
            adapter_mod.sync_all_leagues(
                leagues=["eng.1"],
                include_standings=True,
                provider=adapter_mod.TierCScoreboardFixtureProvider(),
                timeout_seconds=1.5,
            )
        )
        assert offline_sync.get("success") is False, offline_sync
        assert offline_sync.get("error") in ("NETWORK_ERROR", "TIMEOUT", "HTTP_403", "OFFLINE_ONLY"), offline_sync

        # Also check HTTP POST /api/admin/news/fixtures/sync fails quietly & /status surfaces last_error
        api_client = TestClient(main_mod.app)
        r_sync_api = api_client.post(
            "/api/admin/news/fixtures/sync",
            json={"leagues": ["eng.1"], "include_standings": True},
            headers=_admin_headers(),
        )
        assert r_sync_api.status_code == 200, r_sync_api.text[:400]
        sync_api_body = r_sync_api.json()
        assert sync_api_body.get("success") is False, sync_api_body
        assert sync_api_body.get("error") in ("NETWORK_ERROR", "TIMEOUT", "HTTP_403", "OFFLINE_ONLY"), sync_api_body

        r_status = api_client.get("/api/admin/news/fixtures/status", headers=_admin_headers())
        assert r_status.status_code == 200, r_status.text[:400]
        status_body = r_status.json()
        assert status_body.get("last_error") in ("NETWORK_ERROR", "TIMEOUT", "HTTP_403", "OFFLINE_ONLY"), status_body
        assert int(status_body.get("total_fixtures", 0)) == 2, status_body

        assert store_mod.get_next_fixture("Liverpool") is not None
        assert store_mod.get_last_result("Liverpool") is not None
        assert store_mod.get_standings("Premier League") is not None
        assert len(store_mod.get_fixtures(team="Liverpool", limit=10)) == 2

        REPORT["scenario3_sync_and_airgap"] = {
            "saved_payload_sync": {
                "inserted": res_sync.get("inserted"),
                "standings_rows": res_sync.get("standings_rows"),
                "urls_in_db": 0,
            },
            "socket_lock_sync": {
                "success": offline_sync.get("success"),
                "error": offline_sync.get("error"),
                "blocked_attempts": len(gap.blocked),
                "old_data_preserved": True,
                "next_fixture_after_lock": f"{nxt['home_team']} vs {nxt['away_team']} ({nxt['kickoff_vn']})",
                "last_result_after_lock": f"{lst['home_team']} {lst['home_score']}-{lst['away_score']} {lst['away_team']}",
            },
        }
        _save_report()
        print("\n[SCENARIO 3 SYNC & AIRGAP]\n" + json.dumps(REPORT["scenario3_sync_and_airgap"], ensure_ascii=False, indent=2))
    finally:
        adapter_mod.set_default_fixture_provider(orig_provider)
        store_mod.reset_store()


# =============================================================================
# SCENARIO 6 — CSV import accepts valid rows, rejects URL / missing-column rows
# =============================================================================


def test_scenario6_csv_import_valid_and_rejects_url_or_missing_columns(tmp_path: Path):
    db_path = tmp_path / "stage4_s6_csv.db"
    store_mod.configure_store(sqlite_path=db_path, force_sqlite=True)
    store_mod.ensure_schema()

    try:
        client = TestClient(main_mod.app)
        kick1, _, _ = _future_kickoff_vn(days_ahead=5, hour=19, minute=30)
        kick2, _, _ = _future_kickoff_vn(days_ahead=6, hour=21, minute=0)

        # 6A) Valid CSV (including typo/alias 'livepool' -> normalized to Liverpool)
        valid_csv = (
            "competition,home_team,away_team,kickoff_vn,home_score,away_score,venue\n"
            f"Premier League,livepool,Aston Villa,{kick1},,,Anfield\n"
            f"V-League 1,Hà Nội FC,Thể Công Viettel,{kick2},,,Hàng Đẫy\n"
        ).encode("utf-8")
        r_ok = client.post(
            "/api/admin/news/fixtures/import-csv",
            files={"file": ("valid.csv", valid_csv, "text/csv")},
            headers=_admin_headers(),
        )
        assert r_ok.status_code == 200, f"Valid CSV failed: {r_ok.status_code} {r_ok.text[:400]}"
        ok_body = r_ok.json()
        assert ok_body.get("success") is True and int(ok_body.get("inserted", 0)) == 2, ok_body
        assert not (ok_body.get("errors") or []), ok_body
        nxt = store_mod.get_next_fixture("Liverpool")
        assert nxt is not None and nxt["home_team"] == "Liverpool" and "aston villa" in nxt["away_team"].lower(), nxt

        # 6B) CSV containing a URL in venue -> rejected with clear error, 0 rows inserted
        url_csv = (
            "competition,home_team,away_team,kickoff_vn,venue\n"
            f"Premier League,Chelsea,Arsenal,{kick1},https://evil.example/stadium\n"
        ).encode("utf-8")
        r_url = client.post(
            "/api/admin/news/fixtures/import-csv",
            files={"file": ("url.csv", url_csv, "text/csv")},
            headers=_admin_headers(),
        )
        assert r_url.status_code == 400, f"Expected 400 for URL CSV, got {r_url.status_code}: {r_url.text[:400]}"
        url_txt = r_url.text.lower()
        assert "url" in url_txt or "http" in url_txt or "liên kết" in url_txt, r_url.text[:400]
        assert store_mod.get_next_fixture("Chelsea") is None, "URL row must NOT be inserted into DB"

        # 6C) CSV missing required column (away_team) -> rejected with clear error listing missing column
        missing_col_csv = (
            "competition,home_team,kickoff_vn\n"
            f"Premier League,Manchester United,{kick1}\n"
        ).encode("utf-8")
        r_miss = client.post(
            "/api/admin/news/fixtures/import-csv",
            files={"file": ("missing.csv", missing_col_csv, "text/csv")},
            headers=_admin_headers(),
        )
        assert r_miss.status_code == 400, f"Expected 400 for missing-col CSV, got {r_miss.status_code}: {r_miss.text[:400]}"
        assert "away_team" in r_miss.text.lower() or "cột" in r_miss.text.lower(), r_miss.text[:400]

        REPORT["scenario6_csv_import"] = {
            "valid_inserted": ok_body.get("inserted"),
            "normalized_home_team": nxt["home_team"],
            "url_csv_status": r_url.status_code,
            "url_csv_detail": r_url.json() if r_url.headers.get("content-type", "").startswith("application/json") else r_url.text[:200],
            "missing_col_status": r_miss.status_code,
            "missing_col_detail": r_miss.json() if r_miss.headers.get("content-type", "").startswith("application/json") else r_miss.text[:200],
        }
        _save_report()
        print("\n[SCENARIO 6 CSV IMPORT]\n" + json.dumps(REPORT["scenario6_csv_import"], ensure_ascii=False, indent=2))
    finally:
        store_mod.reset_store()


# =============================================================================
# SCENARIO 5 — Honest auditor: thin content cap, goal role, possession direction, fabricated achievement
# =============================================================================

RECAP_LOCKED_FACTS = "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57%"


def _long_clean_recap() -> Dict[str, Any]:
    """>= 500-word, 4 x H2 (2 paragraphs each) factual Liverpool 2-1 Chelsea recap used as the clean baseline."""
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
                    "triển khai bóng từ tuyến dưới. Hai đội thăm dò nhau khá lâu ở khu trung tuyến, nơi các tiền vệ liên "
                    "tục tranh chấp từng pha bóng hai. Mohamed Salah mở tỷ số ở phút 29' sau pha tổ chức tấn công trực "
                    "diện bên hành lang phải. Bàn thắng giúp đội chủ nhà chơi tự tin hơn trong phần còn lại của hiệp một."
                    "\n\n"
                    "Đầu hiệp hai, Nicolas Jackson gỡ hòa 1-1 cho Chelsea ở phút 48' bằng pha dứt điểm gọn gàng trong "
                    "vòng cấm. Chỉ ba phút sau, Curtis Jones ghi bàn ở phút 51' để đưa Liverpool trở lại thế dẫn trước. "
                    "Từ thời điểm đó, đội chủ nhà chủ động lùi đội hình, giữ cự ly giữa các tuyến thật gọn và bảo toàn "
                    "thắng lợi 2-1 đến tiếng còi mãn cuộc."
                ),
            },
            {
                "heading": "Giải mã bản lĩnh thoát pressing trước khối áp sát tầm cao",
                "body": (
                    "Chelsea cầm bóng tới 57% và liên tục đẩy cao đội hình để gây sức ép lên hàng thủ đối phương. "
                    "Liverpool chỉ cầm bóng 43% nhưng chấp nhận nhường thế trận một cách có tính toán. Tuyến giữa của "
                    "đội chủ nhà thể hiện bản lĩnh thoát pressing ấn tượng bằng những tam giác chuyền một chạm qua hành "
                    "lang trong. Mỗi lần vượt qua lớp áp sát đầu tiên, họ có ngay khoảng trống để tăng tốc."
                    "\n\n"
                    "Thủ môn và hai trung vệ không ngại phát động từ tuyến dưới, kéo các tiền vệ Chelsea dâng lên cao "
                    "rồi chuyền vượt tuyến cho tiền vệ con thoi. Khi khối pressing bị kéo giãn, khoảng trống giữa hai "
                    "tuyến của đội khách mở ra rõ rệt. Đây chính là cách Liverpool biến thế trận ít bóng thành những đợt "
                    "phản công sắc lẹm, đúng tinh thần chơi bóng thực dụng mà ban huấn luyện theo đuổi."
                ),
            },
            {
                "heading": "Điểm nóng chiến thuật ở hành lang trong và khu trung tuyến",
                "body": (
                    "Cuộc đấu trí ở khu trung tuyến quyết định phần lớn cục diện trận đấu. Chelsea muốn kiểm soát nhịp "
                    "độ bằng những đường chuyền ngắn qua trung lộ, trong khi Liverpool chủ động khóa các đường chuyền vào "
                    "chân tiền vệ trụ. Khi bị chặn ở trung lộ, đội khách buộc phải đưa bóng ra biên và tạt sớm, vốn là "
                    "kịch bản hàng thủ chủ nhà xử lý khá tốt."
                    "\n\n"
                    "Sau bàn gỡ hòa của Jackson, Liverpool không hoảng loạn mà kiên nhẫn chờ thời cơ ở hành lang trong. "
                    "Pha phối hợp dẫn tới bàn thắng của Jones là minh chứng rõ nhất cho sự chuẩn bị kỹ lưỡng về mặt "
                    "chiến thuật. Ở những phút cuối, đội chủ nhà ưu tiên giữ vị trí, bọc lót lẫn nhau và hạn chế tối đa "
                    "khoảng trống sau lưng hậu vệ cánh."
                ),
            },
            {
                "heading": "Bài học thực chiến cho người chơi bóng đá sân 7 tại SPORTY",
                "body": (
                    "Với sơ đồ 2-3-1 trên sân 7 người, giữ cự ly đội hình 8–12m giúp đội bóng phong trào duy trì sự ổn "
                    "định khi đối thủ áp sát. Người chơi nên tập phối hợp tam giác một chạm để thoát pressing thay vì cố "
                    "rê dắt qua nhiều cầu thủ. Thủ môn cũng cần tham gia phát động để tạo thêm phương án chuyền an toàn "
                    "từ tuyến dưới."
                    "\n\n"
                    "Bên cạnh chiến thuật, thể lực và sự giao tiếp quyết định khả năng chuyển trạng thái của cả đội. "
                    "Hãy khởi động kỹ 10 phút trước giờ bóng lăn, tập trung vào khớp cổ chân và khớp gối. Sau trận, dành "
                    "thêm thời gian giãn cơ để cơ thể phục hồi tốt hơn cho buổi đá tiếp theo cùng đồng đội trên hệ thống "
                    "sân SPORTY."
                ),
            },
        ],
        "court_tip": (
            "Khởi động động 10 phút khớp cổ chân và tập chuyền một chạm cự ly ngắn trước khi ra sân cỏ nhân tạo "
            "SPORTY để giữ nhịp thoát pressing bền bỉ suốt trận."
        ),
        "cta_label": "Đặt sân Bóng đá gần bạn tại SPORTY",
        "cta_url": "/fields?sport=football",
        "locked_facts": RECAP_LOCKED_FACTS,
        "focus_keyword": "Liverpool vs Chelsea",
    }


def _thin_160_word_recap() -> Dict[str, Any]:
    base = _long_clean_recap()
    base["sections"] = [
        {
            "heading": "Diễn biến chính và bước ngoặt Liverpool 2-1 Chelsea",
            "body": (
                "Liverpool nhập cuộc chủ động. Mohamed Salah mở tỷ số ở phút 29'. "
                "Đầu hiệp hai, Nicolas Jackson gỡ hòa 1-1 phút 48' trước khi Curtis Jones ghi bàn phút 51' ấn định 2-1."
            ),
        },
        {
            "heading": "Giải mã bản lĩnh thoát pressing",
            "body": (
                "Chelsea cầm bóng 57% và gây sức ép liên tục. Tuy nhiên, Liverpool thoát pressing tốt bằng những pha chuyền một chạm."
            ),
        },
        {
            "heading": "Bài học cho người chơi sân 7 SPORTY",
            "body": (
                "Với sơ đồ 2-3-1 trên sân cỏ nhân tạo 7 người, giữ cự ly đội hình hợp lý cùng khởi động kỹ 10 phút "
                "trước trận giúp người chơi phong trào duy trì nhịp thi đấu ổn định."
            ),
        },
    ]
    return base


def _audit(draft: Dict[str, Any], **extra: Any) -> Dict[str, Any]:
    kwargs = dict(draft)
    kwargs.setdefault("topic_intent", "MATCH_RECAP")
    kwargs.setdefault("allow_score_claims", True)
    kwargs.setdefault("mandatory_points", ["bản lĩnh thoát pressing"])
    kwargs.setdefault("match_facts", extract_inline_match_facts_from_text(RECAP_LOCKED_FACTS))
    kwargs.setdefault("length", "standard")
    kwargs.update(extra)
    return audit_article_fast_cpu(**kwargs)


def _with_extra_sentence(sentence: str, section_index: int = 2) -> Dict[str, Any]:
    d = _long_clean_recap()
    d["sections"] = [dict(s) for s in d["sections"]]
    d["sections"][section_index]["body"] = d["sections"][section_index]["body"] + " " + sentence
    return d


def test_scenario5_auditor_thin_cap_goal_role_possession_and_fabricated_achievement():
    clean = _long_clean_recap()
    clean_body_words = sum(_wc(s["body"]) for s in clean["sections"])
    assert clean_body_words >= 500, f"Clean baseline fixture must be >= 500 body words, got {clean_body_words}"
    assert all(_wc(s["body"]) >= MIN_SECTION_WORDS for s in clean["sections"])
    thin = _thin_160_word_recap()
    thin_words = sum(_wc(s["body"]) for s in thin["sections"]) + sum(_wc(b) for b in thin["summary_bullets"])
    assert 140 <= thin_words <= 180, f"Thin fixture must be ~160 words, got {thin_words}"

    _audit(clean)  # warm caches
    timings: List[float] = []

    def _timed(d: Dict[str, Any]) -> Dict[str, Any]:
        t0 = time.perf_counter()
        res = _audit(d)
        timings.append((time.perf_counter() - t0) * 1000.0)
        return res

    # 0) Clean long article: no FACT_CHECK errors, no thin-content flag, score >= 85 (no false positives)
    res_clean = _timed(clean)
    clean_errs = [i for i in _issues(res_clean) if i.get("severity") == "error"]
    assert not clean_errs, f"Clean 500+ word recap raised errors: {json.dumps(clean_errs, ensure_ascii=False)}"
    assert not any(i.get("sub_type") in ("THIN_CONTENT_BODY", "BELOW_MIN_WORDS", "SHORT_SECTION",
                                          "DUPLICATE_SENTENCE", "WRONG_GOAL_ROLE", "POSSESSION_DIRECTION",
                                          "FABRICATED_ACHIEVEMENT") for i in _issues(res_clean)), _issues(res_clean)
    assert int(res_clean.get("google_readiness_score", 0)) >= 85, res_clean.get("google_readiness_score")
    assert int(res_clean.get("body_word_count", 0)) >= 500, res_clean.get("body_word_count")
    assert int(res_clean.get("min_words", 0)) == 450, res_clean.get("min_words")

    # 1) 160-word article -> THIN_CONTENT_BODY error, cap <= 74
    res_thin = _timed(thin)
    thin_issue = [i for i in _issues(res_thin) if i.get("sub_type") == "THIN_CONTENT_BODY"]
    assert thin_issue and thin_issue[0].get("severity") == "error", _issues(res_thin)
    assert res_thin.get("has_critical_errors") is True
    assert int(res_thin.get("google_readiness_score", 100)) <= 74, res_thin.get("google_readiness_score")
    short_secs = res_thin.get("short_sections") or []
    assert len(short_secs) == 3 and all("section_index" in s for s in short_secs), short_secs

    # 2) 'Jackson mở tỷ số' -> WRONG_GOAL_ROLE error with corrected replacement
    res_role = _timed(_with_extra_sentence("Nicolas Jackson mở tỷ số cho Chelsea ở phút 48' bằng pha dứt điểm gọn gàng."))
    role = [i for i in _issues(res_role) if i.get("sub_type") == "WRONG_GOAL_ROLE"]
    assert role, f"Missed 'Jackson mở tỷ số': {json.dumps(_issues(res_role), ensure_ascii=False)}"
    assert role[0].get("severity") == "error" and role[0].get("category") == "FACT_CHECK", role[0]
    assert "gỡ hòa" in str(role[0].get("replacement") or "").lower() or "gỡ hoà" in str(role[0].get("replacement") or "").lower(), role[0]
    assert int(res_role.get("google_readiness_score", 100)) <= 74

    # 3) 'Liverpool kiểm soát bóng hiệu quả hơn ... 43%' -> POSSESSION_DIRECTION error
    res_pos = _timed(_with_extra_sentence("Liverpool kiểm soát bóng hiệu quả hơn với tỷ lệ 43%."))
    pos = [i for i in _issues(res_pos) if i.get("sub_type") == "POSSESSION_DIRECTION"]
    assert pos, f"Missed possession direction: {json.dumps(_issues(res_pos), ensure_ascii=False)}"
    assert pos[0].get("severity") == "error" and pos[0].get("category") == "FACT_CHECK", pos[0]
    assert "chelsea" in str(pos[0].get("replacement") or "").lower(), pos[0]

    # 4) 'lập kỷ lục' (not in facts) -> FABRICATED_ACHIEVEMENT warning
    res_fab = _timed(_with_extra_sentence("Curtis Jones lập kỷ lục với pha lập công ở phút 51' vào lưới Chelsea."))
    fab = [i for i in _issues(res_fab) if i.get("sub_type") == "FABRICATED_ACHIEVEMENT"]
    assert fab, f"Missed 'lập kỷ lục': {json.dumps(_issues(res_fab), ensure_ascii=False)}"
    assert fab[0].get("severity") == "warning" and fab[0].get("category") == "FACT_CHECK", fab[0]

    # 5) Section copied from Sapo -> DUPLICATE_SENTENCE warning
    dup = _long_clean_recap()
    dup["sections"] = [dict(s) for s in dup["sections"]]
    dup["sections"][1]["body"] = dup["sections"][1]["body"] + " " + dup["summary_bullets"][0]
    res_dup = _timed(dup)
    dups = [i for i in _issues(res_dup) if i.get("sub_type") == "DUPLICATE_SENTENCE"]
    assert dups and int(res_dup.get("duplicate_sentence_count", 0)) >= 1, _issues(res_dup)

    max_ms = round(max(timings), 2)
    assert max_ms < 30.0, f"FAST_CPU auditor exceeded 30ms: {timings}"

    def _brief(lst: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        return [{k: i.get(k) for k in ("sub_type", "severity", "category", "exact_text", "replacement")} for i in lst]

    REPORT["scenario5_auditor"] = {
        "clean": {"score": res_clean.get("google_readiness_score"), "body_word_count": res_clean.get("body_word_count")},
        "thin_160": {
            "words": thin_words,
            "score": res_thin.get("google_readiness_score"),
            "has_critical_errors": res_thin.get("has_critical_errors"),
            "findings": _brief(thin_issue),
            "short_sections": short_secs,
        },
        "jackson_mo_ty_so": {"score": res_role.get("google_readiness_score"), "findings": _brief(role)},
        "possession_43": {"score": res_pos.get("google_readiness_score"), "findings": _brief(pos)},
        "lap_ky_luc": {"score": res_fab.get("google_readiness_score"), "findings": _brief(fab)},
        "sapo_duplicate": {"count": res_dup.get("duplicate_sentence_count"), "findings": _brief(dups)},
        "max_cpu_ms": max_ms,
    }
    _save_report()
    print("\n[SCENARIO 5 AUDITOR]\n" + json.dumps(REPORT["scenario5_auditor"], ensure_ascii=False, indent=2))


# =============================================================================
# SCENARIO 4 — Live Ollama long-form articles (MATCH_RECAP, NEXT_FIXTURE, TECHNIQUE_GUIDE) + VRAM
# =============================================================================


def _assert_long_form(label: str, draft: Dict[str, Any], metrics: Dict[str, Any]) -> None:
    assert draft.get("used_fallback") is False, f"{label}: fell back to deterministic template"
    assert len(draft.get("sections") or []) >= 4, f"{label}: expected >= 4 H2 sections, got {len(draft.get('sections') or [])}"
    assert metrics["body_words"] >= MIN_STANDARD_WORDS, f"{label}: body {metrics['body_words']} words < {MIN_STANDARD_WORDS}"
    short = [(i, w) for i, w in enumerate(metrics["section_words"]) if w < MIN_SECTION_WORDS]
    assert not short, f"{label}: H2 sections under {MIN_SECTION_WORDS} words: {short}"
    assert not metrics["duplicate_sentences"], f"{label}: duplicate sentences {metrics['duplicate_sentences']}"
    assert not metrics["sapo_copied_sections"], f"{label}: H2 copied from Sapo {metrics['sapo_copied_sections']}"
    assert not re.search(r"https?://", json.dumps(draft, ensure_ascii=False)), f"{label}: URL leaked in draft"


def _live_generate(client: httpx.Client, payload: Dict[str, Any]) -> Tuple[Dict[str, Any], float]:
    t0 = time.perf_counter()
    resp = client.post("/api/admin/news/generate-from-prompt", json=payload, headers=_admin_headers())
    el = round(time.perf_counter() - t0, 2)
    assert resp.status_code == 200, f"HTTP {resp.status_code}: {resp.text[:800]}"
    return resp.json(), el


def _future_kickoff_vn(days_ahead: int = 3, hour: int = 22, minute: int = 30) -> Tuple[str, str, str]:
    """Return (iso_vn, dd_mm, hh_mm) for an upcoming kickoff in Asia/Ho_Chi_Minh (+07:00)."""
    tz_vn = datetime.timezone(datetime.timedelta(hours=7))
    dt = (datetime.datetime.now(tz_vn) + datetime.timedelta(days=days_ahead)).replace(
        hour=hour, minute=minute, second=0, microsecond=0
    )
    return dt.isoformat(), dt.strftime("%d/%m"), dt.strftime("%H:%M")


def test_scenario4_live_ollama_recap_next_fixture_and_technique_length_quality_and_vram():
    """
    Live Ollama on :5004 for MATCH_RECAP (Liverpool 2-1 Chelsea), NEXT_FIXTURE ("Liverpool sẽ gặp ai tiếp theo"),
    and TECHNIQUE_GUIDE (Third Shot Drop Pickleball):
      - each >= 450 body words, each H2 >= 90 words, 0 duplicate sentences, 0 sections copied from Sapo;
      - MATCH_RECAP describes Jackson as equaliser (gỡ hòa), NOT opener;
      - NEXT_FIXTURE names the exact opponent, kickoff, and competition;
      - peak VRAM < 3584 MiB across all 3 live generations.
    """
    before_covers = _snapshot_covers()
    monitor = _VramMonitor(interval_s=0.25)
    inserted_fixture_id: Optional[int] = None
    live_results: Dict[str, Any] = {}

    kickoff_iso, kickoff_ddmm, kickoff_hhmm = _future_kickoff_vn(days_ahead=3, hour=22, minute=30)
    manual_opponent = "Arsenal"
    manual_competition = "Premier League"

    try:
        monitor.start()
        with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(300.0, connect=10.0)) as client:
            # Verify live :5004 exposes Stage 4 routes
            oa = client.get("/openapi.json")
            assert oa.status_code == 200, oa.text[:300]
            paths = set((oa.json() or {}).get("paths", {}).keys())
            for req_path in (
                "/api/admin/news/generate-from-prompt",
                "/api/admin/news/fixtures",
                "/api/admin/news/fixtures/import-csv",
                "/api/admin/news/fixtures/sync",
                "/api/admin/news/fixtures/status",
            ):
                assert req_path in paths, f"Live :5004 missing Stage 4 route {req_path}; restart :5004 with latest code"

            # -----------------------------------------------------------------
            # 4A) MATCH_RECAP: Liverpool 2-1 Chelsea timeline
            # -----------------------------------------------------------------
            recap_body, recap_s = _live_generate(
                client,
                {
                    "prompt": RECAP_PROMPT,
                    "sport_type": "Bóng đá",
                    "category": "",
                    "tone": "magazine",
                    "length_preset": "standard",
                    "target_scope": "FULL_ARTICLE",
                },
            )
            assert recap_body.get("success") is True, recap_body
            recap_draft = recap_body["draft"]
            recap_audit = recap_body.get("audit") or {}
            recap_m = _article_metrics(recap_draft)
            _print_article("SCENARIO 4A — MATCH_RECAP (Liverpool 2-1 Chelsea)", recap_draft, recap_m, recap_audit)
            _assert_long_form("MATCH_RECAP", recap_draft, recap_m)

            recap_text = _reader_text(recap_draft)
            recap_low = recap_text.lower()
            assert "liverpool" in recap_low and "chelsea" in recap_low
            assert re.search(r"2\s*[-–]\s*1", recap_text)
            for sc in ("salah", "jackson", "jones"):
                assert sc in recap_low, f"MATCH_RECAP missing scorer {sc!r}"
            jcheck = _jackson_role_check(recap_text)
            assert not jcheck["wrong_role_sentences"], f"Jackson wrongly described as opener: {jcheck}"
            assert jcheck["equaliser_sentences"], f"Jackson not described as equaliser (gỡ hòa): {jcheck}"
            assert recap_audit.get("has_critical_errors") is False, recap_audit.get("issues")

            live_results["match_recap"] = {
                "elapsed_s": recap_s,
                "metrics": recap_m,
                "jackson_role": jcheck,
                "audit_score": recap_audit.get("google_readiness_score", recap_audit.get("score")),
                "has_critical_errors": recap_audit.get("has_critical_errors"),
                "draft": recap_draft,
            }

            # -----------------------------------------------------------------
            # 4B) NEXT_FIXTURE: "Liverpool sẽ gặp ai tiếp theo" after inserting 1 manual fixture
            # -----------------------------------------------------------------
            r_add = client.post(
                "/api/admin/news/fixtures",
                json={
                    "sport_type": "Bóng đá",
                    "competition": manual_competition,
                    "home_team": "Liverpool",
                    "away_team": manual_opponent,
                    "kickoff_vn": kickoff_iso,
                    "status": "UPCOMING",
                    "venue": "Anfield",
                },
                headers=_admin_headers(),
            )
            assert r_add.status_code in (200, 201), f"POST /fixtures failed: {r_add.status_code} {r_add.text[:400]}"
            add_payload = r_add.json()
            fix_obj = add_payload.get("fixture") if isinstance(add_payload, dict) else None
            if isinstance(fix_obj, dict) and fix_obj.get("id"):
                inserted_fixture_id = int(fix_obj["id"])
            elif isinstance(add_payload, dict) and add_payload.get("id"):
                inserted_fixture_id = int(add_payload["id"])

            # Verify resolve-context now sees the fixture as answerable
            r_res = client.post(
                "/api/admin/news/resolve-context",
                json={"prompt": LIVERPOOL_NEXT_PROMPT, "sport_type": "Bóng đá"},
                headers=_admin_headers(),
            )
            assert r_res.status_code == 200, r_res.text[:400]
            res_cs = (r_res.json() or {}).get("context_summary") or {}
            assert res_cs.get("answerable") is True, f"resolve-context not answerable after manual fixture: {res_cs}"

            next_body, next_s = _live_generate(
                client,
                {
                    "prompt": LIVERPOOL_NEXT_PROMPT,
                    "sport_type": "Bóng đá",
                    "category": "",
                    "tone": "magazine",
                    "length_preset": "standard",
                    "target_scope": "FULL_ARTICLE",
                },
            )
            assert next_body.get("success") is True, next_body
            assert next_body.get("status") != "NEEDS_INPUT", next_body
            next_draft = next_body["draft"]
            next_audit = next_body.get("audit") or {}
            next_m = _article_metrics(next_draft)
            _print_article("SCENARIO 4B — NEXT_FIXTURE (Liverpool sẽ gặp ai tiếp theo)", next_draft, next_m, next_audit)
            _assert_long_form("NEXT_FIXTURE", next_draft, next_m)

            next_text = _reader_text(next_draft)
            next_low = next_text.lower()
            next_no = _strip_diacritics(next_text)
            assert "liverpool" in next_low
            # Extract expected opponent/kickoff/competition from lookup_facts (in case an earlier upcoming fixture existed)
            lf = (
                (next_body.get("context_summary") or {}).get("lookup_facts")
                or (res_cs.get("lookup_facts") or {})
                or {}
            )
            exp_opp = str(lf.get("opponent") or manual_opponent)
            exp_comp = str(lf.get("competition") or manual_competition)
            exp_kick = str(lf.get("kickoff_vn") or kickoff_iso)
            assert _strip_diacritics(exp_opp) in next_no, f"NEXT_FIXTURE missing opponent {exp_opp!r}:\n{next_text}"
            comp_tokens = [_strip_diacritics(exp_comp), "ngoai hang anh", "premier league"]
            assert any(tok in next_no for tok in comp_tokens if tok), f"NEXT_FIXTURE missing competition {exp_comp!r}"
            # Kickoff check: match HH:MM or HHhMM or DD/MM from exp_kick
            kick_m = re.search(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})", exp_kick)
            if kick_m:
                _, mm, dd, hh, mn = kick_m.groups()
                dd_i, mm_i = str(int(dd)), str(int(mm))
                has_time = (f"{hh}:{mn}" in next_text) or (f"{hh}h{mn}" in next_low)
                has_date = (f"{dd}/{mm}" in next_text) or (f"{dd_i}/{mm_i}" in next_text) or (f"{dd}-{mm}" in next_text)
                assert has_time or has_date, f"NEXT_FIXTURE missing kickoff ({exp_kick}):\n{next_text}"
            assert next_audit.get("has_critical_errors") is False, next_audit.get("issues")

            live_results["next_fixture"] = {
                "elapsed_s": next_s,
                "expected_opponent": exp_opp,
                "expected_competition": exp_comp,
                "expected_kickoff_vn": exp_kick,
                "metrics": next_m,
                "audit_score": next_audit.get("google_readiness_score", next_audit.get("score")),
                "has_critical_errors": next_audit.get("has_critical_errors"),
                "draft": next_draft,
            }

            # -----------------------------------------------------------------
            # 4C) TECHNIQUE_GUIDE: Pickleball Third Shot Drop
            # -----------------------------------------------------------------
            tech_body, tech_s = _live_generate(
                client,
                {
                    "prompt": TECHNIQUE_PROMPT,
                    "sport_type": "Pickleball",
                    "category": "",
                    "tone": "magazine",
                    "length_preset": "standard",
                    "target_scope": "FULL_ARTICLE",
                },
            )
            assert tech_body.get("success") is True, tech_body
            tech_draft = tech_body["draft"]
            tech_audit = tech_body.get("audit") or {}
            tech_m = _article_metrics(tech_draft)
            _print_article("SCENARIO 4C — TECHNIQUE_GUIDE (Third Shot Drop)", tech_draft, tech_m, tech_audit)
            _assert_long_form("TECHNIQUE_GUIDE", tech_draft, tech_m)
            tech_low = _reader_text(tech_draft).lower()
            assert "pickleball" in tech_low
            assert "third shot drop" in tech_low or "kitchen" in tech_low or "nvz" in tech_low
            assert tech_draft.get("cta_url") == "/fields?sport=pickleball"
            assert tech_audit.get("has_critical_errors") is False, tech_audit.get("issues")

            live_results["technique_guide"] = {
                "elapsed_s": tech_s,
                "metrics": tech_m,
                "audit_score": tech_audit.get("google_readiness_score", tech_audit.get("score")),
                "has_critical_errors": tech_audit.get("has_critical_errors"),
                "title": tech_draft.get("title"),
            }
    finally:
        vram = monitor.stop()
        _cleanup_new_covers(before_covers)
        # Clean up our manual test fixture on live :5004
        if inserted_fixture_id is not None:
            try:
                with httpx.Client(base_url=LIVE_BASE_URL, timeout=10.0) as cleanup_client:
                    cleanup_client.delete(
                        f"/api/admin/news/fixtures/{inserted_fixture_id}",
                        headers=_admin_headers(),
                    )
            except Exception:
                pass

    assert 0 < vram["peak_mib"] < VRAM_BUDGET_MIB, f"Scenario 4 peak VRAM {vram['peak_mib']} >= {VRAM_BUDGET_MIB}"
    live_results["vram"] = vram
    REPORT["scenario4_live_articles"] = live_results
    _save_report()


# =============================================================================
# SCENARIO 7 — Stress: 3 consecutive section-by-section articles + concurrent booking chat
# =============================================================================


def test_scenario7_stress_3_section_by_section_articles_with_concurrent_booking_chat():
    before_covers = _snapshot_covers()
    monitor = _VramMonitor(interval_s=0.25)

    articles_spec = [
        {
            "key": "stress_1_recap",
            "prompt": (
                "tóm tắt diễn biến Arsenal 2-1 Tottenham: Saka 31', Son 55', Rice 78', "
                "Arsenal cầm bóng 54% | nhấn mạnh chuyển đổi trạng thái"
            ),
            "sport_type": "Bóng đá",
            "expected_cta": "/fields?sport=football",
        },
        {
            "key": "stress_2_pickleball",
            "prompt": "hướng dẫn kỹ thuật Dink và luật khu vực Kitchen 2.13m trong Pickleball cho người mới",
            "sport_type": "Pickleball",
            "expected_cta": "/fields?sport=pickleball",
        },
        {
            "key": "stress_3_badminton",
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

    async def _run_stress() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
        timeout = httpx.Timeout(300.0, connect=10.0)
        async with httpx.AsyncClient(base_url=LIVE_BASE_URL, timeout=timeout) as client:
            async def _gen_articles() -> List[Dict[str, Any]]:
                rows: List[Dict[str, Any]] = []
                for spec in articles_spec:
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
                    assert body.get("success") is True, body
                    draft = body["draft"]
                    assert draft.get("used_fallback") is False, f"{spec['key']} fell back under stress"
                    m = _article_metrics(draft)
                    assert m["body_words"] >= MIN_STANDARD_WORDS, f"{spec['key']} body {m['body_words']} < {MIN_STANDARD_WORDS}"
                    assert draft.get("cta_url") == spec["expected_cta"]
                    rows.append(
                        {
                            "key": spec["key"],
                            "title": draft.get("title"),
                            "elapsed_s": el,
                            "body_words": m["body_words"],
                            "section_words": m["section_words"],
                            "audit_score": (body.get("audit") or {}).get("google_readiness_score"),
                        }
                    )
                return rows

            async def _booking_chat() -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
                chat_rows: List[Dict[str, Any]] = []
                for idx, msg in enumerate(chat_prompts, start=1):
                    await asyncio.sleep(2.0 if idx == 1 else 10.0)
                    t0 = time.perf_counter()
                    r = await client.post("/api/ai/chat", json={"message": msg})
                    el = round(time.perf_counter() - t0, 2)
                    assert r.status_code == 200, f"Chat #{idx} HTTP {r.status_code}: {r.text[:400]}"
                    payload = r.json()
                    reply = str(payload.get("reply_message") or "").strip()
                    assert len(reply) >= 20, f"Chat #{idx} empty reply: {payload}"
                    chat_rows.append(
                        {"query_index": idx, "elapsed_s": el, "route": payload.get("route") or payload.get("source"), "reply_len": len(reply)}
                    )

                t_adv = time.perf_counter()
                catalog, promos, weather = await asyncio.gather(
                    booking_advisor.get_catalog_summary(),
                    booking_advisor.get_available_promotions(sport="football"),
                    booking_advisor.get_weather_advisory(branch_id=2),
                )
                chips = booking_advisor.build_context_suggestions(
                    {"intent": "weather_check", "rain_risk": True, "supported_sports": ["Bóng đá", "Cầu lông", "Pickleball"]}
                )
                assert isinstance(catalog, dict) and isinstance(promos, list) and len(chips) >= 3
                return chat_rows, {
                    "elapsed_ms": round((time.perf_counter() - t_adv) * 1000.0, 2),
                    "promotions_count": len(promos),
                    "weather_returned": isinstance(weather, dict),
                    "chips_count": len(chips),
                }

            return await asyncio.gather(_gen_articles(), _booking_chat())

    try:
        monitor.start()
        t_all = time.perf_counter()
        arts_out, (chats_out, adv_out) = _run_async(_run_stress())
        total_s = round(time.perf_counter() - t_all, 2)
    finally:
        vram = monitor.stop()
        _cleanup_new_covers(before_covers)

    assert len(arts_out) == 3 and len(chats_out) == 3
    assert vram["sample_count"] >= 10, f"Insufficient nvidia-smi samples: {vram}"
    assert 0 < vram["peak_mib"] < VRAM_BUDGET_MIB, f"Stress peak VRAM {vram['peak_mib']} MiB >= {VRAM_BUDGET_MIB} MiB"

    REPORT["scenario7_stress"] = {
        "total_elapsed_s": total_s,
        "vram": vram,
        "vram_budget_mib": VRAM_BUDGET_MIB,
        "articles": arts_out,
        "booking_chats": chats_out,
        "booking_advisor": adv_out,
    }
    _save_report()
    print("\n[SCENARIO 7 STRESS]\n" + json.dumps(REPORT["scenario7_stress"], ensure_ascii=False, indent=2))


def test_zz_dump_stage4_report():
    _save_report()
    print("\n[STAGE4-QA REPORT SAVED TO]", REPORT_DUMP_PATH)
