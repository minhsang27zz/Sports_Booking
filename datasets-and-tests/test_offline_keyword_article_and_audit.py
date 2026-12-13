"""
SPORTY 100% Local Offline Newsroom — Keyword Normalization, Anti-Fake-Score Audit,
Air-Gapped Local Ollama Generation, RTX 3050 Ti Budget & CTA / Copyright Lock Verification Suite
File: datasets-and-tests/test_offline_keyword_article_and_audit.py

Scenarios:
  1. Anti-Fake-95/100 on the real "Livepool vs Chelsea" defect payload (FAST_CPU < 30ms, 0 MiB VRAM):
     score <= 70, passed_google_standard False, SPELLING (Livepool / Kịch Trạng / Ngưỡng Chấp),
     "bữa tiệc" repetition (GOOGLE_NEWS_STYLE), "Câu văn dài" (NOT "Đoạn văn dài") with a 2-sentence split,
     truncated court_tip error and mismatched Pickleball CTA error. Re-audit after 1-click fixes.
  2. Full air-gapped simulation (socket / getaddrinfo / httpx firewall, only internal hosts allowed) +
     assert_internal_only_url("https://vnexpress.net/...") -> ValueError("EXTERNAL_INTERNET_FETCH_FORBIDDEN"),
     then LIVE Local Ollama generation for 3 prompts (Ca A / Ca B / Ca C) via in-process FastAPI TestClient.
  3. RTX 3050 Ti budget: peak VRAM < 3584 MiB during live generation, Pillow .webp cover < 250ms CPU,
     FAST_CPU audit < 30ms CPU.
  4. 5-sport CTA sync (FieldList.jsx `/fields?sport=` parity + newsroomShared.js 1-to-1 parity) and
     SQL Server copyright lock on dbo.SportsNewsArticles (source_url IS NULL, local .webp thumbnail).
  5. Full compilation & regression: py_compile across services/4-ai-service/app/, check-vi-typography.mjs,
     vite build.
"""

from __future__ import annotations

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
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urlsplit

import httpx
import pymssql
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
KB_JSON_PATH = AI_SERVICE_DIR / "data" / "sports_entities_kb.json"
FRONTEND_DIR = REPO_ROOT / "frontend"
FIELD_LIST_JSX = FRONTEND_DIR / "src" / "pages" / "FieldList.jsx"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.extensions.news_cover_renderer as cover_mod  # noqa: E402
import app.main as main_mod  # noqa: E402
from app.extensions.google_news_and_spell_auditor import audit_article_fast_cpu  # noqa: E402
from app.extensions.sports_entity_normalizer import (  # noqa: E402
    assert_internal_only_url,
    get_default_cta_for_sport,
    load_sports_entities_kb,
    normalize_prompt_and_extract_seo_plan,
)

try:  # Prefer the normalizer allow-list; fall back to the harvester allow-list
    from app.extensions.sports_entity_normalizer import INTERNAL_ALLOWED_HOSTS as _NORMALIZER_HOSTS  # type: ignore
except Exception:  # pragma: no cover
    _NORMALIZER_HOSTS = frozenset()
from app.extensions.internal_event_harvester import INTERNAL_ALLOWED_HOSTS as _HARVESTER_HOSTS  # noqa: E402

VRAM_BUDGET_MIB = 3584
FAST_CPU_BUDGET_MS = 30.0
COVER_BUDGET_MS = 250.0
CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
BANNED_COMPOUNDS = ("kịch trạng", "ngưỡng chấp")
INTERNATIONAL_ENTITIES = (
    "liverpool", "chelsea", "arsenal", "manchester", "real madrid", "barcelona", "bayern",
    "premier league", "champions league", "la liga", "serie a", "bundesliga", "world cup", "euro 20",
)
AIRGAP_ALLOWED_HOSTS: Set[str] = (
    {"localhost", "127.0.0.1", "::1", "host.docker.internal", "testserver"}
    | {h.lower() for h in _NORMALIZER_HOSTS}
    | {h.lower() for h in _HARVESTER_HOSTS}
)

# Shared report collector (printed by the final summary test for the coordinator report)
REPORT: Dict[str, Any] = {}

# =============================================================================
# EXACT "Livepool vs Chelsea" DEFECT PAYLOAD (real production defect reproduction)
# =============================================================================

DEFECT_LONG_SENTENCE = (
    "Trận đấu giữa Livepool và Chelsea trên sân Anfield diễn ra với cường độ cao ngay từ những phút đầu tiên, "
    "hứa hẹn mang đến một bữa tiệc bóng đá thực sự cho người hâm mộ trên cả nước."
)
DEFECT_SHORT_SENTENCE = "Hai đội liên tục tạo ra sức ép lên khung thành."
DEFECT_PARAGRAPH_50 = f"{DEFECT_LONG_SENTENCE} {DEFECT_SHORT_SENTENCE}"
DEFECT_COURT_TIP = (
    "Trước khi ra sân đá phủi cuối tuần, hãy khởi động kỹ cổ chân và học cách pressing tầm cao như trận Livepool vs C"
)


def _defect_draft() -> Dict[str, Any]:
    return {
        "title": "Livepool vs Chelsea: thế trận tấn công rực lửa tại Anfield",
        "sport_type": "Bóng đá",
        "category": "Phân tích chiến thuật",
        "summary_bullets": [
            "Livepool vs Chelsea là bữa tiệc tấn công mãn nhãn của vòng đấu.",
            "Khán giả chờ đợi bữa tiệc bàn thắng giữa hai đội bóng giàu truyền thống.",
            "Hàng tiền vệ hai bên quyết định thế trận trong khu vực giữa sân.",
        ],
        "sections": [
            {"heading": "Kịch Trạng Phản Công", "body": DEFECT_PARAGRAPH_50},
            {
                "heading": "Đội Hình Đáng Ngưỡng Chấp",
                "body": (
                    "Chelsea bố trí hàng thủ bốn người dâng cao để pressing ngay phần sân đối phương. "
                    "Đây là bữa tiệc chiến thuật thú vị dành cho các huấn luyện viên phong trào. "
                    "Đội chủ nhà đáp trả bằng gegenpressing và chuyển trạng thái nhanh.\n\n"
                    "Hàng tiền vệ hai bên liên tục tranh chấp từng pha bóng hai ở khu vực trung tuyến, nơi mỗi "
                    "đường chuyền hỏng đều có thể mở ra cơ hội phản công sắc lẹm. Các hậu vệ biên của Liverpool "
                    "thường xuyên bó vào hành lang trong để tăng quân số kiểm soát nhịp độ, tạo điều kiện cho "
                    "các cầu thủ chạy cánh khai thác khoảng trống sau lưng hàng phòng ngự Chelsea suốt cả trận."
                ),
            },
            {
                "heading": "Bài học cho đội bóng phong trào",
                "body": (
                    "Người chơi sân 7 người có thể học cách giữ cự ly đội hình và pressing tầm cao. "
                    "Một bữa tiệc bóng đá phong trào cần sự phối hợp chặt chẽ giữa các tuyến.\n\n"
                    "Khi áp dụng sơ đồ 2-3-1 trên mặt sân cỏ nhân tạo, các cầu thủ nên giữ khoảng cách tám đến "
                    "mười hai mét giữa hậu vệ và tiền vệ để dễ dàng bọc lót lẫn nhau. Thay vì đuổi theo bóng "
                    "một cách đơn lẻ gây mất sức nhanh, cả đội cần di chuyển đồng bộ theo khối, khép góc chuyền "
                    "trung lộ và tận dụng tốc độ ở hai biên ngay khi đoạt lại bóng thành công."
                ),
            },
            {
                "heading": "Chuẩn bị thể lực và khởi động trước giờ bóng lăn",
                "body": (
                    "Duy trì cường độ áp sát cao đòi hỏi nền tảng thể lực bền bỉ và quy trình khởi động bài bản "
                    "từ mười đến mười lăm phút trước trận. Người chơi cần làm nóng kỹ khớp cổ chân, khớp gối và "
                    "nhóm cơ đùi sau bằng các bài chạy nâng cao đùi kết hợp chuyền bóng cự ly ngắn.\n\n"
                    "Ngoài ra, bổ sung đủ nước cùng chất điện giải trong thời gian nghỉ giữa hiệp sẽ giúp hạn "
                    "chế chuột rút và duy trì sự tỉnh táo ở những phút cuối. Sau khi kết thúc trận đấu trên sân "
                    "SPORTY, dành vài phút thả lỏng và giãn cơ tĩnh giúp đôi chân phục hồi nhanh cho tuần tiếp theo."
                ),
            },
        ],
        "court_tip": DEFECT_COURT_TIP,
        "cta_label": "Đặt sân Pickleball SPORTY ngay",
        "cta_url": "/fields?sport=pickleball",
        "focus_keyword": "",
        "locked_facts": "",
    }


# =============================================================================
# Helpers: JWT, VRAM monitor, covers, DB, field lookup
# =============================================================================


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
            "fullName": "Offline Newsroom QA",
            "exp": int(time.time()) + 3600,
        }
    )
    sig = hmac.new(
        main_mod.JWT_SECRET.encode("utf-8"),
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


def _db_connect():
    return pymssql.connect(
        server=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "1433")),
        user=os.getenv("DB_USER", "sa"),
        password=os.getenv("DB_PASSWORD", "123456"),
        database="sporty_ai_db",
        timeout=15,
        login_timeout=15,
    )


def _db_query(sql_text: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = _db_connect()
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql_text, params)
            return cur.fetchall() or []
    finally:
        conn.close()


def _pick(container: Dict[str, Any], key: str, *nested: str) -> Any:
    """Look up `key` at top-level, then inside each nested dict name (e.g. 'draft', 'audit', 'seo_plan')."""
    if isinstance(container, dict) and container.get(key) not in (None, ""):
        return container.get(key)
    for nk in nested:
        sub = container.get(nk) if isinstance(container, dict) else None
        if isinstance(sub, dict) and sub.get(key) not in (None, ""):
            return sub.get(key)
    return None


def _cta_tuple(cta: Any) -> Tuple[str, str]:
    """Coerce get_default_cta_for_sport() output (dict or tuple) into (label, url)."""
    if isinstance(cta, dict):
        label = cta.get("cta_label") or cta.get("label") or ""
        url = cta.get("cta_url") or cta.get("url") or ""
        return str(label), str(url)
    if isinstance(cta, (list, tuple)) and len(cta) >= 2:
        a, b = str(cta[0]), str(cta[1])
        return (a, b) if b.startswith("/") else (b, a)
    raise AssertionError(f"Unsupported get_default_cta_for_sport() return shape: {cta!r}")


def _strip_diacritics(raw: str) -> str:
    s = unicodedata.normalize("NFD", str(raw or ""))
    s = re.sub(r"[\u0300-\u036f]", "", s).replace("đ", "d").replace("Đ", "D")
    return s.lower().strip()


def _fieldlist_normalize_sport_key(raw: str) -> str:
    """1-to-1 Python port of FieldList.jsx `normalizeSportKey`."""
    s = _strip_diacritics(raw)
    if not s:
        return ""
    if s == "all" or s == "tat ca" or "tat ca" in s:
        return "all"
    if any(k in s for k in ("bong da", "football", "soccer", "futsal", "san bong")):
        return "football"
    if "cau long" in s or "badminton" in s:
        return "badminton"
    if "tennis" in s or "quan vot" in s:
        return "tennis"
    if "bong ro" in s or "basketball" in s:
        return "basketball"
    return s


def _fieldlist_map_sport_param(raw: str) -> Optional[str]:
    """1-to-1 Python port of FieldList.jsx `mapSportParamToCategoryId`."""
    key = _fieldlist_normalize_sport_key(raw)
    return {"football": "soccer", "badminton": "badminton", "tennis": "tennis", "basketball": "basketball"}.get(key)


def _all_issues(audit: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [i for i in (audit.get("issues") or []) if isinstance(i, dict)]


def _issue_text(iss: Dict[str, Any]) -> str:
    return " | ".join(
        str(iss.get(k) or "")
        for k in ("exact_text", "replacement", "suggestion_text", "message", "reason", "badge_label", "action_label")
    )


def _cat(iss: Dict[str, Any]) -> str:
    return str(iss.get("category") or iss.get("type") or "").upper()


def _field(iss: Dict[str, Any]) -> str:
    return str(iss.get("target_field") or iss.get("field") or "")


def _apply_fix(draft: Dict[str, Any], iss: Dict[str, Any]) -> bool:
    """Mirror frontend `applyAuditIssueFix` (title / summary_X / section_X_heading|body / court_tip / cta_*)."""
    field = _field(iss)
    exact = str(iss.get("exact_text") or "")
    rep = iss.get("suggestion_text") if iss.get("suggestion_text") is not None else iss.get("replacement")
    rep = "" if rep is None else str(rep)
    if not rep:
        return False

    def _patch(cur: str) -> Optional[str]:
        if exact and exact in cur:
            return cur.replace(exact, rep, 1)
        if not exact or field in ("court_tip", "cta_label", "cta_url"):
            return rep
        return None

    if field in ("title", "court_tip", "cta_label", "cta_url"):
        new = _patch(str(draft.get(field) or ""))
        if new is None or new == draft.get(field):
            return False
        draft[field] = new
        return True
    m_sum = re.match(r"^(?:summary|sapo)_(\d+)$", field)
    if m_sum:
        idx = int(m_sum.group(1))
        if 0 <= idx < len(draft["summary_bullets"]):
            new = _patch(draft["summary_bullets"][idx])
            if new is not None and new != draft["summary_bullets"][idx]:
                draft["summary_bullets"][idx] = new
                return True
        return False
    if field == "sapo":
        for idx, b in enumerate(draft["summary_bullets"]):
            if exact and exact in b:
                draft["summary_bullets"][idx] = b.replace(exact, rep, 1)
                return True
        return False
    m_sec = re.match(r"^section_(\d+)(?:_(heading|body))?$", field)
    if m_sec:
        idx = int(m_sec.group(1))
        part = m_sec.group(2) or "body"
        if 0 <= idx < len(draft["sections"]):
            cur = draft["sections"][idx][part]
            if exact and exact in cur:
                draft["sections"][idx][part] = cur.replace(exact, rep, 1)
                return True
    return False


def _run_fast_audit(draft: Dict[str, Any], **extra: Any) -> Dict[str, Any]:
    return audit_article_fast_cpu(
        title=draft["title"],
        sport_type=draft["sport_type"],
        category=draft.get("category") or "",
        summary_bullets=list(draft["summary_bullets"]),
        sections=[dict(s) for s in draft["sections"]],
        court_tip=draft.get("court_tip") or "",
        cta_url=draft.get("cta_url") or "",
        cta_label=draft.get("cta_label") or "",
        focus_keyword=draft.get("focus_keyword") or None,
        locked_facts=draft.get("locked_facts") or "",
        **extra,
    )


def _word_count(text: str) -> int:
    return len(str(text or "").split())


ARTICLE_CONTENT_FIELDS = ("title", "summary_bullets", "sapo", "sections", "court_tip", "cta_label", "cta_url", "focus_keyword")


def _content_blob(draft: Dict[str, Any]) -> str:
    """Only reader-visible article content (excludes typo_corrections / metadata echoing the raw prompt)."""
    return json.dumps({k: draft.get(k) for k in ARTICLE_CONTENT_FIELDS}, ensure_ascii=False)


# =============================================================================
# AIR-GAP FIREWALL (sockets + getaddrinfo + httpx), records every attempt
# =============================================================================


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


class _AirGap:
    def __init__(self) -> None:
        self.blocked: List[str] = []
        self.allowed: List[str] = []
        self._lock = threading.Lock()

    def _record(self, ok: bool, what: str) -> None:
        with self._lock:
            (self.allowed if ok else self.blocked).append(what)

    def install(self, mp: pytest.MonkeyPatch) -> None:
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
                raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {host}")
            return orig_getaddrinfo(host, *args, **kwargs)

        def _create_conn(address, *args, **kwargs):
            ok = _host_is_internal(address[0] if isinstance(address, tuple) else address)
            gap._record(ok, f"create_connection:{address}")
            if not ok:
                raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {address}")
            return orig_create_conn(address, *args, **kwargs)

        def _connect(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect:{address}")
                if not ok:
                    raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {address}")
            return orig_connect(sock_self, address)

        def _connect_ex(sock_self, address):
            if isinstance(address, tuple):
                ok = _host_is_internal(address[0])
                gap._record(ok, f"socket.connect_ex:{address}")
                if not ok:
                    raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {address}")
            return orig_connect_ex(sock_self, address)

        def _client_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"EXTERNAL_NETWORK_BLOCKED: {request.url}", request=request)
            return orig_client_send(client_self, request, *args, **kwargs)

        async def _async_send(client_self, request, *args, **kwargs):
            ok = _host_is_internal(request.url.host)
            gap._record(ok, f"httpx-async:{request.url}")
            if not ok:
                raise httpx.ConnectError(f"EXTERNAL_NETWORK_BLOCKED: {request.url}", request=request)
            return await orig_async_send(client_self, request, *args, **kwargs)

        mp.setenv("SPORTY_OFFLINE_ONLY", "1")
        mp.setattr(socket, "getaddrinfo", _gai)
        mp.setattr(socket, "create_connection", _create_conn)
        mp.setattr(socket.socket, "connect", _connect)
        mp.setattr(socket.socket, "connect_ex", _connect_ex)
        mp.setattr(httpx.Client, "send", _client_send)
        mp.setattr(httpx.AsyncClient, "send", _async_send)


def _assert_firewall_blocks_external(gap: _AirGap) -> None:
    before = len(gap.blocked)
    with pytest.raises(OSError):
        socket.getaddrinfo("vnexpress.net", 443)
    with pytest.raises(OSError):
        socket.create_connection(("news.google.com", 443), timeout=1)
    with pytest.raises(httpx.ConnectError):
        httpx.Client(timeout=2.0).get("https://vnexpress.net/the-thao")
    assert len(gap.blocked) - before >= 3
    del gap.blocked[before:]  # self-probes are not counted as application leaks


# =============================================================================
# SCENARIO 1: ANTI-FAKE-95/100 ON THE REAL "Livepool vs Chelsea" DEFECT PAYLOAD
# =============================================================================


def test_scenario1_defect_payload_word_counts_are_exact():
    assert _word_count(DEFECT_LONG_SENTENCE) == 39, _word_count(DEFECT_LONG_SENTENCE)
    assert _word_count(DEFECT_PARAGRAPH_50) == 50, _word_count(DEFECT_PARAGRAPH_50)
    draft = _defect_draft()
    blob = json.dumps(draft, ensure_ascii=False).lower()
    assert blob.count("bữa tiệc") == 5
    assert draft["court_tip"].endswith("Livepool vs C")


def test_scenario1_livepool_defect_anti_fake_score_cpu_under_30ms_zero_vram():
    """FAST_CPU must expose every defect, cap score <= 70, < 30ms CPU warm, 0 MiB VRAM delta."""
    draft = _defect_draft()

    vram_before, vram_total = _read_gpu_vram_mib()
    _run_fast_audit(draft)  # warmup (KB + regex caches)
    timings: List[float] = []
    audit: Dict[str, Any] = {}
    for _ in range(7):
        t0 = time.perf_counter()
        audit = _run_fast_audit(draft)
        timings.append((time.perf_counter() - t0) * 1000.0)
    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)

    issues = _all_issues(audit)
    score = int(audit.get("google_readiness_score", audit.get("score")))
    avg_ms = round(sum(timings) / len(timings), 2)
    REPORT["defect_before"] = {
        "score": score,
        "passed": audit.get("passed_google_standard"),
        "status_label": audit.get("status_label"),
        "issue_count": len(issues),
        "avg_ms": avg_ms,
        "min_ms": round(min(timings), 2),
        "vram_delta": vram_delta,
        "measured_focus_keyword": audit.get("measured_focus_keyword"),
    }
    print(f"\n[SCENARIO 1 DEFECT] {REPORT['defect_before']}")
    for iss in issues:
        print(f"   - {_cat(iss)}/{iss.get('severity')} @{_field(iss)}: {iss.get('exact_text')!r} -> {str(iss.get('replacement'))[:90]!r} | {str(iss.get('message'))[:90]}")

    # 1. Strict zero-fake ceiling
    assert score <= 70, f"Defect article must score <= 70/100 (got {score})"
    assert int(audit["score"]) == int(audit["google_readiness_score"])
    assert audit["passed_google_standard"] is False
    assert audit.get("status_label") != "ĐẠT TIÊU CHUẨN GOOGLE NEWS"
    spelling_ck = (audit.get("checklist") or {}).get("spelling") or {}
    assert spelling_ck.get("ok") is False or spelling_ck.get("passed") is False, spelling_ck

    # 2. SPELLING: Livepool -> Liverpool, Kịch Trạng, Ngưỡng Chấp
    spell = [i for i in issues if _cat(i) == "SPELLING" and i.get("severity") == "error"]
    livepool = [i for i in spell if "livepool" in str(i.get("exact_text") or "").lower()]
    assert livepool, f"Missing SPELLING 'Livepool' error: {spell}"
    assert all("Liverpool" in str(i.get("replacement") or "") for i in livepool), livepool
    fields_livepool = {_field(i) for i in livepool}
    assert "title" in fields_livepool, f"'Livepool' in title not flagged (fields={fields_livepool})"
    kich = [i for i in spell if "kịch trạng" in str(i.get("exact_text") or "").lower()]
    assert kich and all("kịch trạng" not in str(i.get("replacement") or "").lower() for i in kich), spell
    assert any(_field(i) == "section_0_heading" for i in kich), kich
    nguong = [i for i in spell if "ngưỡng chấp" in str(i.get("exact_text") or "").lower()]
    assert nguong and all("ngưỡng chấp" not in str(i.get("replacement") or "").lower() for i in nguong), spell
    assert any(_field(i) == "section_1_heading" for i in nguong), nguong

    # 3. "bữa tiệc" repetition -> GOOGLE_NEWS_STYLE warning
    style = [i for i in issues if _cat(i) == "GOOGLE_NEWS_STYLE" and "bữa tiệc" in _issue_text(i).lower()]
    assert style, f"5x 'bữa tiệc' repetition not caught: {[ (_cat(i), _issue_text(i)[:80]) for i in issues]}"

    # 4. "Câu văn dài" (NOT "Đoạn văn dài") on section_0_body with 2-sentence split
    sec0_read = [i for i in issues if _cat(i) == "READABILITY" and _field(i) == "section_0_body"]
    long_sent = [i for i in sec0_read if "Câu văn dài" in _issue_text(i)]
    assert long_sent, f"Expected 'Câu văn dài' on 39-word sentence: {sec0_read}"
    assert all(str(i.get("sub_type") or "LONG_SENTENCE") == "LONG_SENTENCE" for i in long_sent)
    assert not [i for i in sec0_read if "Đoạn văn dài" in _issue_text(i) or i.get("sub_type") == "LONG_PARAGRAPH"], (
        "50-word paragraph must NOT be reported as 'Đoạn văn dài'"
    )
    ls = long_sent[0]
    assert ls.get("action_label") == "Tự ngắt câu", ls.get("action_label")
    rep = str(ls.get("replacement") or "")
    rep_sents = [s for s in re.split(r"(?<=[.!?])\s+", rep.strip()) if s.strip()]
    assert len(rep_sents) == 2, f"Long-sentence replacement must be exactly 2 sentences: {rep!r}"
    assert all(_word_count(s) <= 35 for s in rep_sents), [(_word_count(s), s) for s in rep_sents]
    exact_ls = str(ls.get("exact_text") or "")
    assert exact_ls and exact_ls in DEFECT_PARAGRAPH_50, "exact_text must be a verbatim span of the body"
    patched = DEFECT_PARAGRAPH_50.replace(exact_ls, rep, 1)
    assert abs(_word_count(patched) - 50) <= 3, "Split must preserve the paragraph content"

    # 5. Truncated court_tip error with repaired replacement
    tip = [i for i in issues if _field(i) == "court_tip" and i.get("severity") == "error"]
    assert tip, f"Truncated court_tip '...Livepool vs C' not flagged: {[_field(i) for i in issues]}"
    tip_reps = [str(i.get("replacement") or "") for i in tip]
    assert any(r.strip() and r.strip()[-1] in ".!?" and not r.strip().endswith("vs C") for r in tip_reps), tip_reps

    # 6. Mismatched Pickleball CTA on a Bóng đá article
    cta = [i for i in issues if _field(i) in ("cta_label", "cta_url") and i.get("severity") == "error"]
    assert cta, f"Mismatched Pickleball CTA not flagged: {[_field(i) for i in issues]}"
    exp_label, exp_url = _cta_tuple(get_default_cta_for_sport("Bóng đá"))
    cta_reps = {_field(i): str(i.get("replacement") or "") for i in cta}
    assert any("pickleball" not in r.lower() and r for r in cta_reps.values()), cta_reps
    if "cta_url" in cta_reps:
        assert cta_reps["cta_url"] == exp_url, (cta_reps, exp_url)
    if "cta_label" in cta_reps:
        assert cta_reps["cta_label"] == exp_label, (cta_reps, exp_label)

    # 7. CPU budget & 0% VRAM
    assert avg_ms < FAST_CPU_BUDGET_MS, f"FAST_CPU avg {avg_ms}ms >= 30ms ({timings})"
    assert vram_delta <= 32, f"FAST_CPU must not allocate VRAM (delta={vram_delta} MiB, total={vram_total})"


def test_scenario1_one_click_fixes_lift_score_and_clear_errors():
    """Apply every 1-click replacement (spelling / cliche / sentence split / court_tip / CTA) and re-audit."""
    draft = _defect_draft()
    before = _run_fast_audit(draft)
    cur = before
    applied = 0
    for _ in range(5):
        changed = False
        ordered = sorted(
            _all_issues(cur),
            key=lambda i: (0 if i.get("severity") == "error" else 1, 0 if _cat(i) == "SPELLING" else 1),
        )
        for iss in ordered:
            if _apply_fix(draft, iss):
                applied += 1
                changed = True
        cur = _run_fast_audit(draft)
        if not changed:
            break

    after_errors = [i for i in _all_issues(cur) if i.get("severity") == "error"]
    blob = json.dumps(draft, ensure_ascii=False).lower()
    REPORT["defect_after"] = {
        "score": int(cur["google_readiness_score"]),
        "passed": cur.get("passed_google_standard"),
        "patches": applied,
        "remaining_errors": len(after_errors),
        "title": draft["title"],
        "cta": (draft["cta_label"], draft["cta_url"]),
        "court_tip": draft["court_tip"],
    }
    print(f"\n[SCENARIO 1 AFTER FIXES] before={before['google_readiness_score']} -> {REPORT['defect_after']}")
    assert "livepool" not in blob
    assert all(b not in blob for b in BANNED_COMPOUNDS)
    assert draft["court_tip"].strip()[-1] in ".!?"
    assert "pickleball" not in (draft["cta_label"] + draft["cta_url"]).lower()
    assert int(cur["google_readiness_score"]) > int(before["google_readiness_score"])
    assert after_errors == [], f"Errors remain after 1-click fixes: {after_errors}"


def test_scenario1_audit_api_contract_via_testclient():
    """POST /api/admin/news/audit-content (FAST_CPU) exposes the new keyword / typo / CTA fields."""
    draft = _defect_draft()
    client = TestClient(main_mod.app)
    payload = {**draft, "mode": "FAST_CPU", "prompt": "livepool vs Chelsea"}
    r_warm = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
    assert r_warm.status_code == 200, r_warm.text
    r = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
    assert r.status_code == 200, r.text
    data = r.json()
    audit = data["audit"]
    assert int(audit["google_readiness_score"]) <= 70
    assert audit["passed_google_standard"] is False
    measured = _pick(data, "measured_focus_keyword", "audit") or _pick(data, "effective_focus_keyword", "audit")
    assert measured and "liverpool vs chelsea" in str(measured).lower(), f"measured keyword={measured!r}"
    assert str(measured).strip().lower() != "bóng đá"
    corrections = _pick(data, "typo_corrections", "audit") or []
    assert any(
        str(c.get("from", "")).lower() == "livepool" and c.get("to") == "Liverpool" for c in corrections
    ), corrections
    assert float(data.get("elapsed_ms") or 0.0) < 60.0, data.get("elapsed_ms")


# =============================================================================
# SCENARIO 2 + 3: AIR-GAPPED LIVE LOCAL OLLAMA GENERATION (Ca A / Ca B / Ca C) + VRAM
# =============================================================================

GEN_CASES: Dict[str, Dict[str, Any]] = {
    "A": {"prompt": "livepool vs Chelsea", "sport_type": "Bóng đá"},
    "B": {"prompt": "kỹ thuật đánh Dink Picklebal không rúc lưới", "sport_type": ""},
    "C": {"prompt": "bóng đá hôm nay", "sport_type": "Bóng đá"},
}


@pytest.fixture(scope="module")
def airgapped_generation() -> Dict[str, Any]:
    """Run all 3 live generations ONCE while fully air-gapped and VRAM-monitored."""
    before_covers = _snapshot_covers()
    gap = _AirGap()
    monitor = _VramMonitor(interval_s=0.25)
    results: Dict[str, Any] = {"cases": {}, "gap": gap}
    mp = pytest.MonkeyPatch()
    try:
        gap.install(mp)
        _assert_firewall_blocks_external(gap)
        client = TestClient(main_mod.app)
        monitor.start()
        for key, case in GEN_CASES.items():
            t0 = time.perf_counter()
            r = client.post(
                "/api/admin/news/generate-from-prompt",
                json={
                    "prompt": case["prompt"],
                    "sport_type": case["sport_type"],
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

    REPORT["generation"] = {
        k: _summarize_case(v) for k, v in results["cases"].items()
    }
    REPORT["peak_vram_mb"] = results["peak_vram_mb"]
    REPORT["airgap_blocked"] = list(gap.blocked)
    REPORT["airgap_allowed_hosts"] = sorted({a.split(":", 1)[1].split("/")[2] if "://" in a else a for a in gap.allowed})[:20]
    print("\n[AIR-GAPPED GENERATION]\n" + json.dumps(REPORT["generation"], ensure_ascii=False, indent=2))
    print(f"[AIR-GAP] blocked={gap.blocked} | peak_vram={results['peak_vram_mb']}/{results['total_vram_mb']} MiB")
    return results


def _summarize_case(case: Dict[str, Any]) -> Dict[str, Any]:
    body = case.get("body") or {}
    draft = body.get("draft") or {}
    audit = body.get("audit") or {}
    return {
        "status_code": case.get("status_code"),
        "elapsed_s": case.get("elapsed_s"),
        "title": draft.get("title"),
        "sport_type": draft.get("sport_type"),
        "effective_focus_keyword": _pick(body, "effective_focus_keyword", "draft", "audit"),
        "editorial_mode": _pick(body, "editorial_mode", "draft", "audit"),
        "inferred_sport_type": _pick(body, "inferred_sport_type", "draft", "audit"),
        "typo_corrections": _pick(body, "typo_corrections", "draft", "audit"),
        "summary_bullets": draft.get("summary_bullets"),
        "h2": [s.get("heading") for s in (draft.get("sections") or [])],
        "court_tip": draft.get("court_tip"),
        "cta_label": draft.get("cta_label"),
        "cta_url": draft.get("cta_url"),
        "thumbnail_url": draft.get("thumbnail_url"),
        "ai_model_used": draft.get("ai_model_used"),
        "used_fallback": draft.get("used_fallback"),
        "audit_score": audit.get("google_readiness_score"),
        "audit_passed": audit.get("passed_google_standard"),
        "audit_errors": [
            f"{_cat(i)}:{i.get('exact_text')}" for i in _all_issues(audit) if i.get("severity") == "error"
        ],
        "cover": case.get("cover"),
    }


def _case(gen: Dict[str, Any], key: str) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    case = gen["cases"][key]
    assert case["status_code"] == 200, f"Ca {key} generate-from-prompt failed: {case['body']}"
    body = case["body"]
    assert body.get("success") is True
    return body, body["draft"], body.get("audit") or {}


def _assert_common_article_shape(key: str, body: Dict[str, Any], draft: Dict[str, Any], case: Dict[str, Any]) -> None:
    assert len(str(draft["title"]).strip()) >= 15, draft["title"]
    assert isinstance(draft["summary_bullets"], list) and len(draft["summary_bullets"]) == 3
    assert isinstance(draft["sections"], list) and len(draft["sections"]) >= 2
    assert all(str(s.get("heading") or "").strip() and str(s.get("body") or "").strip() for s in draft["sections"])
    tip = str(draft["court_tip"]).strip()
    assert tip and tip[-1] in ".!?", f"Ca {key} court_tip incomplete: {tip!r}"
    assert _word_count(tip) >= 8, f"Ca {key} court_tip too short: {tip!r}"
    assert not re.search(r"https?://", json.dumps(draft, ensure_ascii=False)), "0 external URLs allowed in draft"
    assert draft.get("source_url") in (None, "")
    # Live Ollama, not the deterministic fallback
    assert draft.get("used_fallback") is False, f"Ca {key} fell back to deterministic template (Ollama not used)"
    assert "sporty-editorial-writer" in str(draft.get("ai_model_used") or ""), draft.get("ai_model_used")
    # Pillow .webp cover rendered cleanly and served locally
    assert str(draft["thumbnail_url"]).startswith("/api/news/covers/") and ".webp" in draft["thumbnail_url"]
    cov = case.get("cover") or {}
    assert cov.get("status") == 200 and "image/webp" in str(cov.get("ctype")), cov
    assert cov.get("format") == "WEBP" and tuple(cov.get("size") or ()) == (1200, 630), cov
    # CTA synced to resolved sport, matching FieldList.jsx defaults
    exp_label, exp_url = _cta_tuple(get_default_cta_for_sport(draft["sport_type"]))
    assert draft["cta_url"] == exp_url, f"Ca {key} cta_url {draft['cta_url']!r} != default {exp_url!r}"
    assert draft["cta_label"] == exp_label, f"Ca {key} cta_label {draft['cta_label']!r} != default {exp_label!r}"


def test_scenario2_airgap_firewall_and_internal_only_url_guard():
    """assert_internal_only_url rejects external news domains; internal SPORTY hosts pass; firewall blocks."""
    for bad in (
        "https://vnexpress.net/the-thao/liverpool-vs-chelsea.html",
        "https://news.google.com/rss",
        "http://8.8.8.8/x",
        "https://cdn.baongoai.vn/anh.jpg",
    ):
        with pytest.raises(ValueError) as exc:
            assert_internal_only_url(bad)
        assert "EXTERNAL_INTERNET_FETCH_FORBIDDEN" in str(exc.value)
    for ok in (
        "http://127.0.0.1:11434/api/generate",
        "http://localhost:5002/api/tournaments",
        "http://2-booking-service:5002/api/x",
        "http://ollama:11434/api/tags",
        "http://host.docker.internal:11434",
    ):
        assert_internal_only_url(ok)

    mp = pytest.MonkeyPatch()
    gap = _AirGap()
    try:
        gap.install(mp)
        _assert_firewall_blocks_external(gap)
        # internal loopback resolution still works while air-gapped
        assert socket.getaddrinfo("127.0.0.1", 11434)
    finally:
        mp.undo()

    # Offline HF / Transformers guards are set when local cache is used
    src_blob = "\n".join(
        p.read_text(encoding="utf-8", errors="ignore") for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts
    )
    assert "HF_HUB_OFFLINE" in src_blob and "TRANSFORMERS_OFFLINE" in src_blob


def test_scenario2_ca_a_livepool_vs_chelsea_airgapped(airgapped_generation):
    body, draft, audit = _case(airgapped_generation, "A")
    _assert_common_article_shape("A", body, draft, airgapped_generation["cases"]["A"])
    efk = _pick(body, "effective_focus_keyword", "draft", "audit")
    assert efk == "Liverpool vs Chelsea", f"effective_focus_keyword={efk!r}"
    corr = _pick(body, "typo_corrections", "draft", "audit") or []
    assert any(str(c.get("from", "")).lower() == "livepool" and c.get("to") == "Liverpool" for c in corr), corr
    assert draft["sport_type"] == "Bóng đá"
    blob = _content_blob(draft).lower()
    assert "livepool" not in blob, "Generated article still contains 'Livepool'"
    for banned in BANNED_COMPOUNDS:
        assert banned not in blob, f"Generated article contains banned compound {banned!r}"
    assert "liverpool" in blob and "chelsea" in blob
    assert not [i for i in _all_issues(audit) if _cat(i) == "SPELLING" and "livepool" in str(i.get("exact_text")).lower()]


def test_scenario2_ca_b_dink_pickleball_airgapped(airgapped_generation):
    body, draft, audit = _case(airgapped_generation, "B")
    _assert_common_article_shape("B", body, draft, airgapped_generation["cases"]["B"])
    corr = _pick(body, "typo_corrections", "draft", "audit") or []
    assert any(str(c.get("from", "")).lower() == "picklebal" and c.get("to") == "Pickleball" for c in corr), corr
    efk = str(_pick(body, "effective_focus_keyword", "draft", "audit") or "")
    assert "pickleball" in efk.lower() and "dink" in efk.lower(), f"effective_focus_keyword={efk!r}"
    assert efk.strip().lower() not in ("bóng đá", "pickleball")
    assert draft["sport_type"] == "Pickleball", f"sport_type should auto-infer Pickleball, got {draft['sport_type']!r}"
    blob = _content_blob(draft)
    assert not re.search(r"\bpicklebal\b", blob, flags=re.IGNORECASE), "Typo 'Picklebal' leaked into article"
    assert re.search(r"\bdink\b", blob, flags=re.IGNORECASE)
    assert "pickleball" in draft["cta_url"].lower() or "pickleball" in draft["cta_label"].lower()


def test_scenario2_ca_c_bong_da_hom_nay_internal_only_airgapped(airgapped_generation):
    body, draft, audit = _case(airgapped_generation, "C")
    _assert_common_article_shape("C", body, draft, airgapped_generation["cases"]["C"])
    mode = _pick(body, "editorial_mode", "draft", "audit")
    assert mode == "INTERNAL_MATCHDAY_TODAY", f"editorial_mode={mode!r}"
    efk = str(_pick(body, "effective_focus_keyword", "draft", "audit") or "")
    assert efk.strip().lower() == "bóng đá hôm nay", f"effective_focus_keyword={efk!r}"
    assert draft["sport_type"] == "Bóng đá"
    # 0% fabricated international fixtures / scores
    blob_low = json.dumps(
        {k: draft.get(k) for k in ("title", "summary_bullets", "sections", "court_tip")}, ensure_ascii=False
    ).lower()
    leaked = [e for e in INTERNATIONAL_ENTITIES if e in blob_low]
    assert not leaked, f"Fabricated international entities in internal-today article: {leaked}"
    internal_ctx = json.dumps(
        [_pick(body, "internal_today_context", "draft", "audit"), draft.get("locked_facts")], ensure_ascii=False
    )
    score_like = re.findall(r"(?<![\d/:.,])(\d{1,2})\s*[-–]\s*(\d{1,2})(?![\d/:.,]|\s*(?:h\b|giờ|người|phút|tuổi|%))", blob_low)
    fabricated = [f"{a}-{b}" for a, b in score_like if f"{a}-{b}" not in internal_ctx and f"{a} - {b}" not in internal_ctx]
    assert not fabricated, f"Possible fabricated scores {fabricated} not present in internal SPORTY context"


def test_scenario2_zero_external_network_attempts_during_generation(airgapped_generation):
    gap: _AirGap = airgapped_generation["gap"]
    assert gap.blocked == [], f"Application attempted external network access while air-gapped: {gap.blocked}"
    assert any("11434" in a for a in gap.allowed), "Expected live Local Ollama traffic on 127.0.0.1:11434"


def test_scenario3_rtx3050ti_peak_vram_under_3584_during_live_generation(airgapped_generation):
    peak = int(airgapped_generation["peak_vram_mb"])
    print(f"\n[SCENARIO 3 VRAM] peak={peak}/{airgapped_generation['total_vram_mb']} MiB samples={airgapped_generation['vram_samples']}")
    assert airgapped_generation["vram_samples"] >= 5
    assert 0 < peak < VRAM_BUDGET_MIB, f"Peak VRAM {peak} MiB >= {VRAM_BUDGET_MIB} MiB budget"


def test_scenario3_pillow_webp_cover_under_250ms_and_fast_cpu_under_30ms(tmp_path, monkeypatch):
    cdir = tmp_path / "news_covers"
    cdir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cover_mod, "NEWS_COVERS_DIR", cdir)
    vram_before, _ = _read_gpu_vram_mib()

    def _render(i: int, sport: str) -> Tuple[float, Dict[str, Any]]:
        t0 = time.perf_counter()
        out = cover_mod.render_editorial_cover(
            slug=f"qa-offline-cover-{i}",
            title="Liverpool vs Chelsea: bài học pressing cho đội bóng phong trào",
            sport_type=sport,
            origin_type="AI_TOPIC",
            category="Phân tích chiến thuật",
            badge_text="PHÂN TÍCH CHIẾN THUẬT",
        )
        return (time.perf_counter() - t0) * 1000.0, out

    _render(0, "Bóng đá")  # warm font + base cache
    timings: List[float] = []
    for i, sp in enumerate(CORE_FIVE_SPORTS, start=1):
        ms, out = _render(i, sp)
        timings.append(ms)
        fname = str(out.get("filename") or str(out.get("thumbnail_url", "")).split("?")[0].rsplit("/", 1)[-1])
        fpath = cdir / fname
        assert fpath.is_file(), f"Cover file missing: {fpath}"
        with Image.open(fpath) as im:
            assert im.format == "WEBP" and im.size == (1200, 630)
    vram_after, _ = _read_gpu_vram_mib()

    draft = _defect_draft()
    _run_fast_audit(draft)
    audit_ms: List[float] = []
    for _ in range(5):
        t0 = time.perf_counter()
        _run_fast_audit(draft)
        audit_ms.append((time.perf_counter() - t0) * 1000.0)

    REPORT["cover_ms"] = {"max": round(max(timings), 1), "avg": round(sum(timings) / len(timings), 1)}
    REPORT["fast_cpu_ms"] = {"max": round(max(audit_ms), 2), "avg": round(sum(audit_ms) / len(audit_ms), 2)}
    print(f"\n[SCENARIO 3 CPU] cover_ms={REPORT['cover_ms']} fast_cpu_ms={REPORT['fast_cpu_ms']} vram_delta={vram_after - vram_before}")
    assert max(timings) < COVER_BUDGET_MS, f"Pillow cover render {max(timings):.1f}ms >= 250ms ({timings})"
    assert sum(audit_ms) / len(audit_ms) < FAST_CPU_BUDGET_MS, audit_ms
    assert max(0, vram_after - vram_before) <= 32


# =============================================================================
# SCENARIO 4: 5-SPORT CTA SYNC (FieldList.jsx PARITY) & SQL SERVER COPYRIGHT LOCK
# =============================================================================


def test_scenario4_five_sport_cta_matches_fieldlist_and_frontend_shared():
    fl_src = FIELD_LIST_JSX.read_text(encoding="utf-8")
    # FieldList.jsx reads exactly these query params on /fields
    assert "searchParams.get('sport')" in fl_src
    assert "const normalizeSportKey" in fl_src and "const mapSportParamToCategoryId" in fl_src
    fieldlist_params = {"sport", "branchId", "branch", "voucher", "campaign", "phone"}
    expected_category = {
        "Bóng đá": "soccer",
        "Cầu lông": "badminton",
        "Tennis": "tennis",
        "Bóng rổ": "basketball",
    }
    shared_src = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")
    assert "getDefaultCtaForSport" in shared_src, "Frontend getDefaultCtaForSport() missing in newsroomShared.js"

    ctas: Dict[str, Tuple[str, str]] = {}
    for sp in CORE_FIVE_SPORTS:
        label, url = _cta_tuple(get_default_cta_for_sport(sp))
        ctas[sp] = (label, url)
        parts = urlsplit(url)
        assert parts.scheme == "" and parts.netloc == "", f"CTA must be internal relative URL: {url}"
        assert parts.path == "/fields", f"{sp} CTA must target /fields: {url}"
        qs = parse_qs(parts.query)
        assert set(qs) <= fieldlist_params, f"{sp} CTA uses params FieldList.jsx ignores: {set(qs) - fieldlist_params}"
        assert "sport" in qs and qs["sport"][0], f"{sp} CTA missing ?sport= : {url}"
        sport_val = qs["sport"][0]
        if sp in expected_category:
            assert _fieldlist_map_sport_param(sport_val) == expected_category[sp], (
                f"{sp}: ?sport={sport_val!r} maps to {_fieldlist_map_sport_param(sport_val)!r} in FieldList.jsx"
            )
        else:  # Pickleball has no dedicated FieldList category card; param must still identify Pickleball
            assert "pickleball" in _strip_diacritics(sport_val)
        assert _strip_diacritics(sp) in _strip_diacritics(label), f"{sp} CTA label mismatch: {label!r}"
        # Frontend newsroomShared.js parity (1-to-1)
        assert url in shared_src or url.replace("&", "&amp;") in shared_src, f"newsroomShared.js missing CTA URL {url!r}"
        assert label in shared_src, f"newsroomShared.js missing CTA label {label!r}"
    REPORT["ctas"] = ctas
    assert len({u for _, u in ctas.values()}) == 5, f"CTA URLs must be distinct per sport: {ctas}"


def test_scenario4_kb_and_normalizer_cpu_contract():
    kb = load_sports_entities_kb()
    entries = kb.get("entities") if isinstance(kb, dict) else kb
    assert isinstance(entries, list) and len(entries) >= 25
    sports = {e.get("sport_type") for e in entries if isinstance(e, dict)}
    for sp in CORE_FIVE_SPORTS:
        assert sp in sports, f"KB missing sport {sp}"
    for e in entries:
        for k in ("canonical_name", "aliases_and_typos", "sport_type", "verified_tactical_facts", "lsi_keywords"):
            assert k in e, f"KB entry {e.get('canonical_name')} missing {k}"

    cases = {
        "livepool vs Chelsea": ("Liverpool vs Chelsea", "Bóng đá"),
        "kỹ thuật đánh Dink Picklebal không rúc lưới": (None, "Pickleball"),
        "bóng đá hôm nay": ("bóng đá hôm nay", "Bóng đá"),
    }
    normalize_prompt_and_extract_seo_plan("warmup prompt", sport_type="Bóng đá")
    for prompt, (exp_kw, exp_sport) in cases.items():
        t0 = time.perf_counter()
        plan = normalize_prompt_and_extract_seo_plan(prompt, sport_type="Bóng đá")
        ms = (time.perf_counter() - t0) * 1000.0
        assert ms < 15.0, f"Normalizer {ms:.2f}ms too slow for {prompt!r}"
        if exp_kw:
            assert plan["effective_focus_keyword"] == exp_kw, plan
        assert plan.get("inferred_sport_type") == exp_sport, plan
    plan_c = normalize_prompt_and_extract_seo_plan("bóng đá hôm nay", sport_type="Bóng đá")
    assert plan_c["editorial_mode"] == "INTERNAL_MATCHDAY_TODAY"
    plan_a = normalize_prompt_and_extract_seo_plan("livepool vs Chelsea", sport_type="Bóng đá")
    assert plan_a["editorial_mode"] == "TACTICAL_ENTITY_ANALYSIS"
    # Valid Vietnamese words must never be "corrected"
    plan_vn = normalize_prompt_and_extract_seo_plan("cách chọn vợt cầu lông cho người mới", sport_type="Cầu lông")
    assert plan_vn.get("typo_corrections") in ([], None), plan_vn.get("typo_corrections")


def test_scenario4_sqlserver_copyright_lock_persist_and_cleanup():
    """Persist a local-cover article into dbo.SportsNewsArticles and verify source_url IS NULL + local .webp."""
    before_covers = _snapshot_covers()
    client = TestClient(main_mod.app)
    created_id: Optional[int] = None
    tag = f"qaoff{int(time.time()) % 100000}"
    label, url = _cta_tuple(get_default_cta_for_sport("Bóng đá"))
    try:
        r_cov = client.post(
            "/api/admin/news/preview-cover",
            json={"title": f"Liverpool vs Chelsea: bài học pressing ({tag})", "sport_type": "Bóng đá", "category": "Phân tích chiến thuật"},
            headers=_admin_headers(),
        )
        assert r_cov.status_code == 200, r_cov.text
        thumb = str(r_cov.json()["thumbnail_url"])
        assert thumb.startswith("/api/news/covers/") and ".webp" in thumb

        r_pub = client.post(
            "/api/admin/news/articles/manual",
            json={
                "title": f"Liverpool vs Chelsea: bài học pressing cho đội phong trào ({tag})",
                "sport_type": "Bóng đá",
                "category": "Phân tích chiến thuật",
                "author_label": "Ban Biên Tập SPORTY",
                "summary_bullets": [
                    "Liverpool dùng gegenpressing để đoạt lại bóng ngay sau khi mất quyền kiểm soát.",
                    "Chelsea giữ cự ly đội hình gọn để hạn chế khoảng trống giữa các tuyến.",
                    "Đội bóng phong trào trên sân 7 người có thể áp dụng nguyên tắc pressing theo nhóm.",
                ],
                "sections": [
                    {"heading": "Pressing tầm cao theo nhóm", "body": "Ba cầu thủ gần bóng nhất cùng dâng lên để khóa đường chuyền ngắn."},
                    {"heading": "Giữ cự ly đội hình", "body": "Khoảng cách giữa hàng thủ và hàng tiền vệ nên duy trì dưới 15 mét."},
                ],
                "court_tip": "Khởi động kỹ cổ chân và khớp gối ít nhất 10 phút trước khi ra sân bóng đá 7 người cuối tuần.",
                "cta_label": label,
                "cta_url": url,
                "thumbnail_url": thumb,
                "cover_template": str(r_cov.json().get("cover_template") or "split_magazine"),
                "origin_type": "ADMIN_MANUAL",
                "publish_action": "SAVE_DRAFT",
            },
            headers=_admin_headers(),
        )
        assert r_pub.status_code == 200, r_pub.text
        art = r_pub.json()["article"]
        created_id = int(art["id"])
        assert art.get("source_url") is None

        rows = _db_query(
            "SELECT id, source_url, thumbnail_url, origin_type, cta_url FROM dbo.SportsNewsArticles WHERE id = %s",
            (created_id,),
        )
        assert len(rows) == 1, f"Article {created_id} not persisted in MSSQL dbo.SportsNewsArticles"
        row = rows[0]
        assert row["source_url"] is None
        assert str(row["thumbnail_url"]).startswith("/api/news/covers/") and ".webp" in str(row["thumbnail_url"])
        assert row["origin_type"] == "ADMIN_MANUAL"
        assert row["cta_url"] == url

        # CHECK constraint still blocks an external source_url / hotlinked image (rolled back)
        conn = _db_connect()
        try:
            for col, val in (("source_url", "https://vnexpress.net/x.html"), ("thumbnail_url", "https://cdn.baongoai.vn/a.jpg")):
                blocked = False
                with conn.cursor() as cur:
                    try:
                        cur.execute(f"UPDATE dbo.SportsNewsArticles SET {col} = %s WHERE id = %s", (val, created_id))
                        conn.rollback()
                    except Exception:
                        blocked = True
                        conn.rollback()
                assert blocked, f"MSSQL CHECK constraint failed to block external {col}"
        finally:
            conn.close()
        assert _db_query("SELECT source_url FROM dbo.SportsNewsArticles WHERE id = %s", (created_id,))[0]["source_url"] is None
    finally:
        if created_id is not None:
            client.delete(f"/api/admin/news/articles/{created_id}", headers=_admin_headers())
            left = _db_query("SELECT COUNT(*) AS cnt FROM dbo.SportsNewsArticles WHERE id = %s", (created_id,))
            if int(left[0]["cnt"]) != 0:
                conn = _db_connect()
                try:
                    with conn.cursor() as cur:
                        cur.execute("DELETE FROM dbo.SportsNewsArticles WHERE id = %s", (created_id,))
                    conn.commit()
                finally:
                    conn.close()
        _cleanup_new_covers(before_covers)
    assert int(_db_query("SELECT COUNT(*) AS cnt FROM dbo.SportsNewsArticles WHERE id = %s", (created_id,))[0]["cnt"]) == 0


# =============================================================================
# SCENARIO 5: FULL SYSTEM COMPILATION & FRONTEND REGRESSION
# =============================================================================


def test_scenario5_py_compile_all_ai_service_python():
    py_files = sorted(p for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(py_files) >= 55
    targets = [str(p) for p in py_files] + [str(Path(__file__).resolve())]
    proc = subprocess.run(
        [sys.executable, "-m", "py_compile", *targets],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    REPORT["py_compile"] = f"{len(targets)} files, rc={proc.returncode}"
    assert proc.returncode == 0, f"py_compile failed:\n{proc.stdout}\n{proc.stderr}"
    json.loads(KB_JSON_PATH.read_text(encoding="utf-8"))


def test_scenario5_frontend_typography_and_vite_build():
    typo = subprocess.run(
        ["node", "scripts/check-vi-typography.mjs"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    typo_out = f"{typo.stdout}\n{typo.stderr}"
    assert typo.returncode == 0, f"check-vi-typography.mjs failed:\n{typo_out}"
    assert "0 font/line-height/clipping violations" in typo_out or "PASS" in typo_out

    build = subprocess.run(
        ["node", "./node_modules/vite/bin/vite.js", "build"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=600,
    )
    build_out = f"{build.stdout}\n{build.stderr}"
    REPORT["vite_build"] = (build.returncode, build_out.strip().splitlines()[-1:] if build_out.strip() else [])
    assert build.returncode == 0, f"vite build failed:\n{build_out[-4000:]}"
    assert "built in" in build_out


def test_zz_print_final_report():
    """Emit the collected metrics as JSON for the coordinator report (always passes)."""
    print("\n[QA-OFFLINE FINAL REPORT]\n" + json.dumps(REPORT, ensure_ascii=False, indent=2, default=str))
