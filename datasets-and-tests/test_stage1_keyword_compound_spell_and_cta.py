"""
SPORTY Stage 1/3 — 50+ Entity KB, Vietnamese Compound/Calque Spell Audit, Prompt Entity Normalization,
5-Sport CTA Sync & Live Local Ollama "livepool vs Chelsea" Verification Suite
File: datasets-and-tests/test_stage1_keyword_compound_spell_and_cta.py

Scenarios:
  1. Exact "Livepool vs Chelsea" 6-defect audit (FAST_CPU < 30ms warm, 0 MiB VRAM):
     score <= 70 + has_critical_errors, spelling_error_count >= 3 (Livepool / Kịch Trạng / Đáng Ngưỡng Chấp /
     Cuộc So Đấu Chiến Thắng / "ghi bàn từ các vị trí không thường trực"), "bữa tiệc" repetition
     (GOOGLE_NEWS_STYLE), "Câu văn dài" (NOT "Đoạn văn dài") 2-sentence split, truncated court_tip error,
     mismatched Pickleball CTA error. 1-click fixes -> no errors, spelling_error_count == 0, score >= 85.
  2. 50+ entity KB schema + prompt entity normalization / effective_focus_keyword.
  3. 5-sport CTA sync (FieldList.jsx parity) + `_ensure_complete_vietnamese_sentence`.
  4. LIVE Local Ollama generation for "livepool vs Chelsea" on the running :5004 service
     (+ POST /api/admin/news/rerender-cover, .webp on disk, peak VRAM < 3584 MiB). Full draft is printed and
     saved to `%TEMP%/stage1_livepool_vs_chelsea_draft.json`.
  5. py_compile across services/4-ai-service/app/, check-vi-typography.mjs, vite build.

Run:  py -m pytest datasets-and-tests/test_stage1_keyword_compound_spell_and_cta.py -v -s
Env:  STAGE1_AI_BASE_URL (default http://127.0.0.1:5004)
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
from dotenv import load_dotenv
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
KB_JSON_PATH = AI_SERVICE_DIR / "data" / "sports_entities_kb.json"
FRONTEND_DIR = REPO_ROOT / "frontend"
FIELD_LIST_JSX = FRONTEND_DIR / "src" / "pages" / "FieldList.jsx"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"
LIVE_BASE_URL = os.getenv("STAGE1_AI_BASE_URL", "http://127.0.0.1:5004").rstrip("/")
DRAFT_DUMP_PATH = Path(tempfile.gettempdir()) / "stage1_livepool_vs_chelsea_draft.json"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

from app.extensions.google_news_and_spell_auditor import audit_article_fast_cpu  # noqa: E402
from app.extensions.local_article_generator import _ensure_complete_vietnamese_sentence  # noqa: E402
from app.extensions.sports_entity_normalizer import (  # noqa: E402
    get_default_cta_for_sport,
    load_sports_entities_kb,
    normalize_prompt_and_extract_seo_plan,
)

VRAM_BUDGET_MIB = 3584
FAST_CPU_BUDGET_MS = 30.0
CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
BANNED_COMPOUNDS = (
    "kịch trạng",
    "ngưỡng chấp",
    "so đấu chiến thắng",
    "cuộc so đấu",
    "vị trí không thường trực",
)
REQUIRED_KB_FIELDS = (
    "entity_id",
    "canonical_name",
    "sport_type",
    "entity_type",
    "typo_variants",
    "valid_aliases",
    "lsi_keywords",
    "verified_tactical_facts",
)
REQUIRED_KB_ENTITIES = (
    # Football
    "Liverpool", "Chelsea", "Arsenal", "Manchester United", "Manchester City", "Tottenham Hotspur",
    "Newcastle United", "Aston Villa", "Real Madrid", "Barcelona", "Atletico Madrid", "Bayern Munich",
    "Borussia Dortmund", "Bayer Leverkusen", "Inter Milan", "AC Milan", "Juventus", "Napoli",
    "Paris Saint-Germain", "Premier League", "Champions League", "Europa League", "La Liga", "Serie A",
    "Bundesliga", "V-League", "ASEAN Cup", "Sân bóng 7 người", "Sân bóng 5 người", "Sân cỏ nhân tạo",
    # Pickleball / Badminton / Tennis / Basketball
    "Pickleball", "Non-Volley Zone (Kitchen)", "Third Shot Drop", "Dink", "DUPR", "Paddle Carbon",
    "Cầu lông", "BWF", "Thảm sân BWF", "Smash cầu lông", "Tennis", "ATP", "Grand Slam", "Serve & Volley",
    "Tie-break", "Topspin", "Bóng rổ", "NBA", "FIBA 3x3", "Pick and Roll",
)

# Shared report collector (printed by the final summary test for the coordinator report)
REPORT: Dict[str, Any] = {}

# =============================================================================
# EXACT STAGE 1/3 "Livepool vs Chelsea" DEFECT PAYLOAD
# =============================================================================

S1_TITLE = "Livepool vs Chelsea: Bữa Tiệc Thể Thao tại Premier League"
S1_LONG_SENTENCE = (
    "Trận đấu giữa Livepool và Chelsea trên sân Anfield diễn ra với cường độ cao ngay từ những phút đầu tiên, "
    "hứa hẹn mang đến một bữa tiệc bóng đá thực sự cho người hâm mộ trên cả nước."
)  # 39 words
S1_SHORT_SENTENCE = "Hai đội liên tục tạo ra sức ép lên khung thành."  # 11 words
S1_PARAGRAPH_50 = f"{S1_LONG_SENTENCE} {S1_SHORT_SENTENCE}"  # 50 words
S1_COURT_TIP = (
    "Nếu bạn muốn tận hưởng một trải nghiệm bóng đá thực thụ, hãy tìm kiếm các trận đấu như Livepool vs C"
)
S1_HEADINGS = (
    "Cuộc Đối Đầu Đẳng Cấp",
    "Kịch Trạng Phản Công",
    "Đội Hình Đáng Ngưỡng Chấp",
    "Cuộc So Đấu Chiến Thắng",
)


def _s1_draft() -> Dict[str, Any]:
    return {
        "title": S1_TITLE,
        "sport_type": "Bóng đá",
        "category": "Phân tích chiến thuật",
        "summary_bullets": [
            "Liverpool và Chelsea bước vào trận cầu tâm điểm vòng đấu Premier League với nhiều toan tính chiến thuật.",
            "Hàng tiền vệ hai đội quyết định thế trận ở khu vực giữa sân bằng pressing tầm cao.",
            "Người chơi sân 7 người có thể rút ra bài học giữ cự ly đội hình và chuyển trạng thái nhanh.",
        ],
        "sections": [
            {"heading": S1_HEADINGS[0], "body": S1_PARAGRAPH_50},
            {
                "heading": S1_HEADINGS[1],
                "body": (
                    "Chelsea chủ động lùi sâu rồi phản công nhanh qua hai hành lang cánh. "
                    "Đội khách còn ghi bàn từ các vị trí không thường trực khiến hàng thủ chủ nhà lúng túng. "
                    "Đây là bữa tiệc chuyển trạng thái đáng xem với người mê chiến thuật.\n\n"
                    "Ở khu vực giữa sân, bộ đôi tiền vệ trung tâm phải liên tục xoay trở để thoát khỏi bẫy áp sát "
                    "tầm cao. Những đường chuyền một chạm ra sau lưng hậu vệ biên giúp mở ra khoảng trống rộng lớn "
                    "cho tiền đạo cánh bứt tốc. Sự kỷ luật trong khâu giữ cự ly đội hình là điểm tựa quan trọng "
                    "giúp hai đội hạn chế các pha mất bóng nguy hiểm ngay trước vòng cấm."
                ),
            },
            {
                "heading": S1_HEADINGS[2],
                "body": (
                    "Liverpool sở hữu băng ghế dự bị chất lượng với nhiều phương án thay người. "
                    "Mỗi lần tung quân tiếp viện là một bữa tiệc chiến thuật thú vị cho các huấn luyện viên phong trào.\n\n"
                    "Khi thể lực của các trụ cột bắt đầu suy giảm sau giờ nghỉ, việc bổ sung cầu thủ giàu tốc độ "
                    "ở hai cánh lập tức đẩy cao nhịp độ trận đấu. Những tình huống hoán đổi vị trí linh hoạt giữa "
                    "tiền vệ tấn công và tiền đạo cắm buộc hàng phòng ngự đối phương phải phân tán sự tập trung. "
                    "Đây cũng là bài học xoay tua nhân sự rất thực tế cho các đội bóng phong trào thi đấu dày đặc."
                ),
            },
            {
                "heading": S1_HEADINGS[3],
                "body": (
                    "Những phút cuối trận là bữa tiệc cảm xúc khi hai đội dồn lên tìm bàn thắng. "
                    "Khán giả tại Anfield được thưởng thức bữa tiệc pressing tầm cao suốt chín mươi phút.\n\n"
                    "Từ góc độ người chơi sân cỏ nhân tạo 7 người, khả năng duy trì sự tập trung ở mười phút cuối "
                    "thường tạo ra khác biệt lớn nhất. Các cầu thủ phong trào cần phân phối sức bền hợp lý, kết hợp "
                    "giao tiếp bọc lót rõ ràng giữa thủ môn và trung vệ thòng. Khởi động kỹ khớp cổ chân và bổ sung "
                    "đủ nước trước giờ ra sân sẽ giúp đôi chân giữ vững cảm giác bóng đến tận tiếng còi mãn cuộc."
                ),
            },
        ],
        "court_tip": S1_COURT_TIP,
        "cta_label": "Đặt sân Pickleball SPORTY ngay",
        "cta_url": "/fields?sport=Pickleball",
        "focus_keyword": "",
        "locked_facts": "",
    }


# =============================================================================
# Helpers
# =============================================================================


def _jwt_secret() -> str:
    try:
        import app.main as main_mod  # noqa: WPS433

        return str(main_mod.JWT_SECRET)
    except Exception:  # pragma: no cover
        return os.getenv("JWT_SECRET", "")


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
            "fullName": "Stage1 Newsroom QA",
            "exp": int(time.time()) + 3600,
        }
    )
    sig = hmac.new(_jwt_secret().encode("utf-8"), f"{header}.{payload}".encode("ascii"), hashlib.sha256).digest()
    return f"{header}.{payload}.{base64.urlsafe_b64encode(sig).decode('ascii').rstrip('=')}"


def _admin_headers() -> Dict[str, str]:
    return {"Authorization": f"Bearer {_build_signed_jwt()}", "x-user-role": "admin", "x-user-id": "1"}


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


def _pick(container: Dict[str, Any], key: str, *nested: str) -> Any:
    if isinstance(container, dict) and container.get(key) not in (None, ""):
        return container.get(key)
    for nk in nested:
        sub = container.get(nk) if isinstance(container, dict) else None
        if isinstance(sub, dict) and sub.get(key) not in (None, ""):
            return sub.get(key)
    return None


def _cta_tuple(cta: Any) -> Tuple[str, str]:
    if isinstance(cta, dict):
        return str(cta.get("cta_label") or cta.get("label") or ""), str(cta.get("cta_url") or cta.get("url") or "")
    if isinstance(cta, (list, tuple)) and len(cta) >= 2:
        a, b = str(cta[0]), str(cta[1])
        return (a, b) if b.startswith("/") else (b, a)
    raise AssertionError(f"Unsupported CTA shape: {cta!r}")


def _strip_diacritics(raw: str) -> str:
    s = unicodedata.normalize("NFD", str(raw or ""))
    s = re.sub(r"[\u0300-\u036f]", "", s).replace("đ", "d").replace("Đ", "D")
    return s.lower().strip()


def _fieldlist_normalize_sport_key(raw: str) -> str:
    """1-to-1 Python port of FieldList.jsx `normalizeSportKey`."""
    s = _strip_diacritics(raw)
    if not s:
        return ""
    if s == "all" or "tat ca" in s:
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


def _word_count(text: str) -> int:
    return len(str(text or "").split())


def _apply_fix(draft: Dict[str, Any], iss: Dict[str, Any]) -> bool:
    """Mirror frontend `applyAuditIssueFix` (title / summary_X / section_X_heading|body / court_tip / cta / cta_*)."""
    field = _field(iss)
    if field == "cta":
        rec = iss.get("recommended_cta")
        label, url = _cta_tuple(rec) if rec else _cta_tuple(get_default_cta_for_sport(draft["sport_type"]))
        if (draft.get("cta_label"), draft.get("cta_url")) == (label, url):
            return False
        draft["cta_label"], draft["cta_url"] = label, url
        return True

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


def _apply_all_one_click_fixes(draft: Dict[str, Any], max_rounds: int = 6) -> Tuple[Dict[str, Any], int]:
    cur = _run_fast_audit(draft)
    applied = 0
    for _ in range(max_rounds):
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
    return cur, applied


ARTICLE_CONTENT_FIELDS = ("title", "summary_bullets", "sapo", "sections", "court_tip", "cta_label", "cta_url")


def _content_blob(draft: Dict[str, Any]) -> str:
    return json.dumps({k: draft.get(k) for k in ARTICLE_CONTENT_FIELDS}, ensure_ascii=False)


def _snapshot_covers() -> Set[str]:
    if not LIVE_COVERS_DIR.is_dir():
        return set()
    return {p.name for p in LIVE_COVERS_DIR.iterdir() if p.is_file()}


def _cover_path_from_url(url: str) -> Path:
    return LIVE_COVERS_DIR / str(url).split("?")[0].rsplit("/", 1)[-1]


# =============================================================================
# SCENARIO 1: EXACT "Livepool vs Chelsea" 6-DEFECT AUDIT & ANTI-FAKE-95/100
# =============================================================================


def test_scenario1_payload_is_exact():
    assert _word_count(S1_LONG_SENTENCE) == 39, _word_count(S1_LONG_SENTENCE)
    assert _word_count(S1_PARAGRAPH_50) == 50, _word_count(S1_PARAGRAPH_50)
    draft = _s1_draft()
    assert [s["heading"] for s in draft["sections"]] == list(S1_HEADINGS)
    bodies = " ".join(s["body"] for s in draft["sections"]).lower()
    assert bodies.count("bữa tiệc") == 5, bodies.count("bữa tiệc")
    assert "ghi bàn từ các vị trí không thường trực" in bodies
    assert draft["court_tip"].endswith("Livepool vs C")


def test_scenario1_livepool_defect_audit_cpu_under_30ms_zero_vram():
    draft = _s1_draft()
    vram_before, vram_total = _read_gpu_vram_mib()
    _run_fast_audit(draft)  # warmup (KB + regex caches)
    timings: List[float] = []
    audit: Dict[str, Any] = {}
    for _ in range(9):
        t0 = time.perf_counter()
        audit = _run_fast_audit(draft)
        timings.append((time.perf_counter() - t0) * 1000.0)
    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)

    issues = _all_issues(audit)
    score = int(audit.get("google_readiness_score", audit.get("score")))
    avg_ms = round(sum(timings) / len(timings), 2)
    REPORT["s1_before"] = {
        "score": score,
        "has_critical_errors": audit.get("has_critical_errors"),
        "spelling_error_count": audit.get("spelling_error_count"),
        "long_sentence_count": audit.get("long_sentence_count"),
        "long_paragraph_count": audit.get("long_paragraph_count"),
        "error_count": audit.get("error_count"),
        "warning_count": audit.get("warning_count"),
        "measured_focus_keyword": audit.get("measured_focus_keyword"),
        "keyword_density_pct": audit.get("keyword_density_pct"),
        "avg_ms": avg_ms,
        "min_ms": round(min(timings), 2),
        "max_ms": round(max(timings), 2),
        "vram_before_mib": vram_before,
        "vram_delta_mib": vram_delta,
        "issues": [
            f"{_cat(i)}/{i.get('severity')} @{_field(i)}: {i.get('exact_text')!r} -> {str(i.get('replacement'))[:110]!r}"
            for i in issues
        ],
    }
    print("\n[S1 BEFORE]\n" + json.dumps(REPORT["s1_before"], ensure_ascii=False, indent=2))

    # 0. Summary metric contract
    for key in (
        "measured_focus_keyword", "keyword_density_pct", "has_critical_errors", "spelling_error_count",
        "long_sentence_count", "long_paragraph_count", "error_count", "warning_count", "google_readiness_score",
    ):
        assert key in audit, f"audit missing Stage 1/3 metric {key!r}"
    assert int(audit["score"]) == int(audit["google_readiness_score"])
    for iss in issues:
        assert "suggestion_text" in iss and "replacement" in iss, iss
        assert iss["suggestion_text"] == iss["replacement"], f"suggestion_text != replacement: {iss}"
    errors = [i for i in issues if i.get("severity") == "error"]
    assert int(audit["error_count"]) == len(errors)
    assert int(audit["warning_count"]) == len([i for i in issues if i.get("severity") == "warning"])

    # 1. Anti-fake ceiling
    assert score <= 70, f"Defect article must score <= 70/100 (got {score})"
    assert audit["has_critical_errors"] is True
    assert audit.get("passed_google_standard") in (False, None)
    assert audit.get("status_label") != "ĐẠT TIÊU CHUẨN GOOGLE NEWS"

    # 2. SPELLING (>= 3): Livepool, Kịch Trạng, (Đáng) Ngưỡng Chấp, Cuộc So Đấu Chiến Thắng, "không thường trực"
    spell = [i for i in issues if _cat(i) == "SPELLING" and i.get("severity") == "error"]
    assert int(audit["spelling_error_count"]) >= 3, audit["spelling_error_count"]
    assert int(audit["spelling_error_count"]) == len([i for i in issues if _cat(i) == "SPELLING"])

    livepool = [i for i in spell if "livepool" in str(i.get("exact_text") or "").lower()]
    assert livepool, f"Missing SPELLING 'Livepool': {spell}"
    assert all("Liverpool" in str(i.get("replacement") or "") for i in livepool), livepool
    assert "title" in {_field(i) for i in livepool}, "Livepool in title not flagged"
    assert any("liverpool" in str(i.get("reason") or i.get("message") or "").lower() for i in livepool), livepool

    def _spell_hit(needle: str, field: Optional[str] = None) -> List[Dict[str, Any]]:
        hits = [i for i in spell if needle in str(i.get("exact_text") or "").lower()]
        if field:
            hits = [i for i in hits if _field(i) == field]
        return hits

    kich = _spell_hit("kịch trạng", "section_1_heading")
    assert kich, f"'Kịch Trạng' heading not flagged: {spell}"
    assert all("kịch trạng" not in str(i["replacement"]).lower() for i in kich)
    assert "Thế Trận Kịch Tính" in kich[0]["replacement"], f"Heading Title Case not preserved: {kich[0]['replacement']!r}"

    nguong = _spell_hit("ngưỡng chấp", "section_2_heading")
    assert nguong, f"'Đáng Ngưỡng Chấp' heading not flagged: {spell}"
    assert all("ngưỡng chấp" not in str(i["replacement"]).lower() for i in nguong)

    so_dau = _spell_hit("so đấu", "section_3_heading")
    assert so_dau, f"'Cuộc So Đấu Chiến Thắng' heading not flagged: {spell}"
    assert all("so đấu" not in str(i["replacement"]).lower() for i in so_dau)

    thuong_truc = _spell_hit("không thường trực", "section_1_body")
    assert thuong_truc, f"'ghi bàn từ các vị trí không thường trực' not flagged: {spell}"
    assert all("không thường trực" not in str(i["replacement"]).lower() for i in thuong_truc)

    # 3. "bữa tiệc" repetition -> GOOGLE_NEWS_STYLE
    style = [i for i in issues if _cat(i) == "GOOGLE_NEWS_STYLE" and "bữa tiệc" in _issue_text(i).lower()]
    assert style, f"'bữa tiệc' repetition not caught: {[(_cat(i), _issue_text(i)[:80]) for i in issues]}"

    # 4. "Câu văn dài" (NOT "Đoạn văn dài") on section_0_body with a valid 2-sentence split
    sec0_read = [i for i in issues if _cat(i) == "READABILITY" and _field(i) == "section_0_body"]
    long_sent = [i for i in sec0_read if "Câu văn dài" in _issue_text(i)]
    assert long_sent, f"Expected 'Câu văn dài' on 39-word sentence: {sec0_read}"
    assert not [i for i in sec0_read if "Đoạn văn dài" in _issue_text(i)], "~50-word paragraph flagged 'Đoạn văn dài'"
    assert int(audit["long_sentence_count"]) >= 1
    assert int(audit["long_paragraph_count"]) == 0, audit["long_paragraph_count"]
    ls = long_sent[0]
    assert ls.get("severity") == "warning", ls
    reason = str(ls.get("reason") or ls.get("message") or "")
    assert re.search(r"Câu văn dài \(\d+ từ > 35 từ\)\. Google News khuyên tách thành 2 câu ngắn dễ đọc\.", reason), reason
    rep = str(ls.get("suggestion_text"))
    assert rep == str(ls.get("replacement"))
    rep_sents = [s for s in re.split(r"(?<=[.!?])\s+", rep.strip()) if s.strip()]
    assert len(rep_sents) == 2, f"Long-sentence fix must be exactly 2 sentences: {rep!r}"
    assert all(_word_count(s) <= 35 for s in rep_sents), [(_word_count(s), s) for s in rep_sents]
    assert rep_sents[1][0].isupper(), f"2nd sentence must be capitalized: {rep_sents[1]!r}"
    exact_ls = str(ls.get("exact_text") or "")
    assert exact_ls and exact_ls in S1_PARAGRAPH_50, "exact_text must be a verbatim span of the body"

    # 5. Truncated court_tip -> error
    tip = [i for i in issues if _field(i) == "court_tip" and i.get("severity") == "error"]
    assert tip, f"Truncated court_tip not flagged: {[_field(i) for i in issues]}"
    tip_reps = [str(i.get("replacement") or "").strip() for i in tip]
    assert any(r and r[-1] in ".!?" and not r.endswith("vs C") for r in tip_reps), tip_reps

    # 6. Mismatched Pickleball CTA -> error
    exp_label, exp_url = _cta_tuple(get_default_cta_for_sport("Bóng đá"))
    cta = [i for i in issues if _field(i) in ("cta", "cta_label", "cta_url") and i.get("severity") == "error"]
    assert cta, f"Mismatched Pickleball CTA not flagged: {[_field(i) for i in issues]}"
    cta_main = [i for i in cta if _field(i) == "cta"]
    if cta_main:
        rec = cta_main[0].get("recommended_cta")
        assert rec, cta_main[0]
        assert _cta_tuple(rec) == (exp_label, exp_url), rec

    # 7. CPU < 30ms warm & 0 MiB VRAM
    assert avg_ms < FAST_CPU_BUDGET_MS, f"FAST_CPU avg {avg_ms}ms >= 30ms ({timings})"
    assert vram_delta <= 32, f"FAST_CPU must not allocate VRAM (delta={vram_delta} MiB, total={vram_total})"


def test_scenario1_one_click_fixes_reach_85_and_clear_spelling():
    draft = _s1_draft()
    before = _run_fast_audit(draft)
    after, applied = _apply_all_one_click_fixes(draft)
    after_errors = [i for i in _all_issues(after) if i.get("severity") == "error"]
    blob = _content_blob(draft).lower()
    REPORT["s1_after"] = {
        "score_before": int(before["google_readiness_score"]),
        "score_after": int(after["google_readiness_score"]),
        "has_critical_errors": after.get("has_critical_errors"),
        "spelling_error_count": after.get("spelling_error_count"),
        "patches_applied": applied,
        "remaining_issues": [f"{_cat(i)}/{i.get('severity')} @{_field(i)}: {i.get('exact_text')!r}" for i in _all_issues(after)],
        "fixed_title": draft["title"],
        "fixed_headings": [s["heading"] for s in draft["sections"]],
        "fixed_court_tip": draft["court_tip"],
        "fixed_cta": (draft["cta_label"], draft["cta_url"]),
    }
    print("\n[S1 AFTER 1-CLICK FIXES]\n" + json.dumps(REPORT["s1_after"], ensure_ascii=False, indent=2))

    assert "livepool" not in blob
    for banned in BANNED_COMPOUNDS:
        assert banned not in blob, f"banned compound {banned!r} survived 1-click fixes"
    assert "Liverpool" in draft["title"]
    assert draft["court_tip"].strip()[-1] in ".!?" and not draft["court_tip"].strip().endswith("vs C")
    assert (draft["cta_label"], draft["cta_url"]) == _cta_tuple(get_default_cta_for_sport("Bóng đá"))
    assert after["has_critical_errors"] is False, f"Errors remain: {after_errors}"
    assert after_errors == []
    assert int(after["spelling_error_count"]) == 0
    assert int(after["google_readiness_score"]) >= 85, f"score after fixes = {after['google_readiness_score']}"
    assert int(after["google_readiness_score"]) > int(before["google_readiness_score"])


# =============================================================================
# SCENARIO 2: 50+ ENTITY KB & PROMPT ENTITY NORMALIZATION
# =============================================================================


def _kb_entries() -> List[Dict[str, Any]]:
    kb = load_sports_entities_kb()
    entries = kb.get("entities") if isinstance(kb, dict) else kb
    assert isinstance(entries, list)
    return [e for e in entries if isinstance(e, dict)]


def test_scenario2_kb_has_50_plus_entities_with_full_schema():
    raw = json.loads(KB_JSON_PATH.read_text(encoding="utf-8"))
    raw_entries = raw.get("entities") if isinstance(raw, dict) else raw
    entries = _kb_entries()
    assert len(entries) >= 50 and len(raw_entries) >= 50, f"KB has {len(entries)} entities (< 50)"
    ids = [e.get("entity_id") for e in entries]
    assert len(ids) == len(set(ids)), "entity_id must be unique"
    for e in entries:
        missing = [k for k in REQUIRED_KB_FIELDS if k not in e]
        assert not missing, f"KB entity {e.get('canonical_name')!r} missing {missing}"
        assert str(e["entity_id"]).strip() and str(e["canonical_name"]).strip()
        assert e["entity_type"] in ("CLUB", "LEAGUE", "TECHNIQUE", "SURFACE"), (e["canonical_name"], e["entity_type"])
        for list_key in ("typo_variants", "valid_aliases", "lsi_keywords", "verified_tactical_facts"):
            assert isinstance(e[list_key], list), (e["canonical_name"], list_key)
        assert "aliases_and_typos" in e, f"{e['canonical_name']} lost backward-compatible aliases_and_typos"
    names = {e["canonical_name"] for e in entries}
    missing_names = [n for n in REQUIRED_KB_ENTITIES if n not in names]
    assert not missing_names, f"KB missing required entities: {missing_names}"
    sports = {e["sport_type"] for e in entries}
    for sp in CORE_FIVE_SPORTS:
        assert sp in sports, f"KB missing sport {sp}"

    by_name = {e["canonical_name"]: e for e in entries}
    typo_low = lambda n: {str(t).lower() for t in by_name[n]["typo_variants"]}  # noqa: E731
    for t in ("livepool", "liverpol", "liverpoool", "livrepool"):
        assert t in typo_low("Liverpool"), f"Liverpool typo_variants missing {t}"
    for t in ("chealsea", "chelse", "chlesea"):
        assert t in typo_low("Chelsea"), f"Chelsea typo_variants missing {t}"
    for t in ("arsenall", "aresnal"):
        assert t in typo_low("Arsenal"), f"Arsenal typo_variants missing {t}"
    for t in ("premiere league", "primier league"):
        assert t in typo_low("Premier League"), f"Premier League typo_variants missing {t}"
    for t in ("picklebal", "pickeball", "pickelball"):
        assert t in typo_low("Pickleball"), f"Pickleball typo_variants missing {t}"
    assert {"The Kop", "LFC"} <= set(by_name["Liverpool"]["valid_aliases"])
    assert "The Blues" in by_name["Chelsea"]["valid_aliases"]
    assert "Pháo thủ" in by_name["Arsenal"]["valid_aliases"]
    REPORT["kb"] = {"entities": len(entries), "sports": sorted(sports)}


def _assert_correction_keys(corrections: List[Dict[str, Any]]) -> None:
    for c in corrections:
        for k in ("original", "corrected", "from", "to", "canonical_name"):
            assert k in c, f"typo_corrections item missing {k!r}: {c}"


def test_scenario2_livepool_vs_chelsea_prompt_normalization():
    normalize_prompt_and_extract_seo_plan("warmup prompt", sport_type="Bóng đá")
    t0 = time.perf_counter()
    plan = normalize_prompt_and_extract_seo_plan("livepool vs Chelsea", sport_type="Bóng đá", explicit_focus_keyword="")
    ms = (time.perf_counter() - t0) * 1000.0
    REPORT.setdefault("normalizer", {})["livepool vs Chelsea"] = {**{k: plan.get(k) for k in (
        "normalized_prompt", "effective_focus_keyword", "inferred_sport_type", "intent_type", "typo_corrections")}, "ms": round(ms, 2)}
    assert plan["normalized_prompt"] == "Liverpool vs Chelsea", plan
    assert plan["effective_focus_keyword"] == "Liverpool vs Chelsea", plan
    assert plan["inferred_sport_type"] == "Bóng đá"
    corr = plan.get("typo_corrections") or []
    _assert_correction_keys(corr)
    assert any(str(c["original"]).lower() == "livepool" and c["corrected"] == "Liverpool" for c in corr), corr
    assert plan.get("intent_type") in ("MATCH_ANALYSIS", "DAILY_ROUNDUP", "SKILL_OR_GEAR_GUIDE", "EVENT_OR_PROMO"), plan
    assert plan.get("intent_type") == "MATCH_ANALYSIS", plan.get("intent_type")
    assert isinstance(plan.get("lsi_keywords"), list) and plan["lsi_keywords"]
    assert "entity_facts" in plan
    assert ms < 15.0, f"normalizer {ms:.2f}ms"

    # explicit_focus_keyword == sport_type must be ignored in favour of the real prompt topic
    plan_sport_kw = normalize_prompt_and_extract_seo_plan(
        "livepool vs Chelsea", sport_type="Bóng đá", explicit_focus_keyword="Bóng đá"
    )
    assert plan_sport_kw["effective_focus_keyword"] == "Liverpool vs Chelsea", plan_sport_kw


def test_scenario2_arsenal_vs_chealsea_command_verb_stripping():
    plan = normalize_prompt_and_extract_seo_plan(
        "tóm tắt diễn biến trận đấu của arsenal vs chealsea", sport_type="Bóng đá", explicit_focus_keyword=""
    )
    REPORT.setdefault("normalizer", {})["arsenal vs chealsea"] = {k: plan.get(k) for k in (
        "normalized_prompt", "effective_focus_keyword", "inferred_sport_type", "intent_type", "typo_corrections")}
    corr = plan.get("typo_corrections") or []
    _assert_correction_keys(corr)
    corrected = {str(c["corrected"]) for c in corr}
    assert "Chelsea" in corrected, corr
    assert "Arsenal" in str(plan["normalized_prompt"]) and "Chelsea" in str(plan["normalized_prompt"]), plan
    assert "chealsea" not in str(plan["normalized_prompt"]).lower()
    assert plan["effective_focus_keyword"] == "Arsenal vs Chelsea", plan


def test_scenario2_picklebal_prompt_infers_pickleball():
    plan = normalize_prompt_and_extract_seo_plan("cách chọn vợt Picklebal đỡ mỏi cổ tay", sport_type=None, explicit_focus_keyword="")
    REPORT.setdefault("normalizer", {})["picklebal"] = {k: plan.get(k) for k in (
        "normalized_prompt", "effective_focus_keyword", "inferred_sport_type", "intent_type", "typo_corrections")}
    corr = plan.get("typo_corrections") or []
    _assert_correction_keys(corr)
    assert any(str(c["original"]).lower() == "picklebal" and c["corrected"] == "Pickleball" for c in corr), corr
    assert "Pickleball" in plan["normalized_prompt"] and not re.search(r"\bpicklebal\b", plan["normalized_prompt"], re.I)
    assert plan["inferred_sport_type"] == "Pickleball", plan
    # Valid Vietnamese words must never be "corrected"
    plan_vn = normalize_prompt_and_extract_seo_plan("cách chọn vợt cầu lông cho người mới", sport_type="Cầu lông")
    assert plan_vn.get("typo_corrections") in ([], None), plan_vn.get("typo_corrections")


# =============================================================================
# SCENARIO 3: 5-SPORT CTA SYNC & _ensure_complete_vietnamese_sentence
# =============================================================================


def test_scenario3_five_sport_cta_matches_fieldlist_and_frontend():
    fl_src = FIELD_LIST_JSX.read_text(encoding="utf-8")
    assert "searchParams.get('sport')" in fl_src
    assert "const normalizeSportKey" in fl_src and "const mapSportParamToCategoryId" in fl_src
    fieldlist_params = {"sport", "branchId", "branch", "voucher", "campaign", "phone"}
    expected_category = {"Bóng đá": "soccer", "Cầu lông": "badminton", "Tennis": "tennis", "Bóng rổ": "basketball"}
    shared_src = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")
    assert "getDefaultCtaForSport" in shared_src

    ctas: Dict[str, Tuple[str, str]] = {}
    for sp in CORE_FIVE_SPORTS:
        label, url = _cta_tuple(get_default_cta_for_sport(sp))
        ctas[sp] = (label, url)
        parts = urlsplit(url)
        assert parts.scheme == "" and parts.netloc == "" and parts.path == "/fields", url
        qs = parse_qs(parts.query)
        assert set(qs) <= fieldlist_params, f"{sp} CTA uses params FieldList.jsx ignores: {set(qs) - fieldlist_params}"
        sport_val = qs["sport"][0]
        if sp in expected_category:
            assert _fieldlist_map_sport_param(sport_val) == expected_category[sp], (sp, sport_val)
        else:
            assert "pickleball" in _strip_diacritics(sport_val)
        assert _strip_diacritics(sp) in _strip_diacritics(label), f"{sp} CTA label mismatch: {label!r}"
        assert url in shared_src, f"newsroomShared.js missing CTA URL {url!r}"
        assert label in shared_src, f"newsroomShared.js missing CTA label {label!r}"
    assert len({u for _, u in ctas.values()}) == 5, ctas
    REPORT["ctas"] = ctas


def test_scenario3_ensure_complete_vietnamese_sentence_repairs_truncated_tip():
    bullet = _ensure_complete_vietnamese_sentence(S1_COURT_TIP, "Bóng đá")
    tip = _ensure_complete_vietnamese_sentence(S1_COURT_TIP, "Bóng đá", is_court_tip=True)
    REPORT["complete_sentence"] = {"default": bullet, "court_tip": tip}
    print(f"\n[S3 COMPLETE SENTENCE] default={bullet!r}\n                      court_tip={tip!r}")
    for out in (bullet, tip):
        s = str(out).strip()
        assert s and s[-1] in ".!?", f"Not a complete sentence: {s!r}"
        assert not re.search(r"\bvs\.?\s+[A-Za-zÀ-ỹ]{1,2}[.!?]?$", s), f"Still truncated: {s!r}"
    assert _word_count(tip) >= 15
    assert "livepool" not in tip.lower()
    # Already-complete tips are preserved
    good = (
        "Trước khi ra sân bóng đá 7 người cuối tuần, hãy khởi động kỹ cổ chân và khớp gối ít nhất 10 phút "
        "để giảm nguy cơ chấn thương khi tăng tốc."
    )
    assert _ensure_complete_vietnamese_sentence(good, "Bóng đá", is_court_tip=True) == good


# =============================================================================
# SCENARIO 4: LIVE LOCAL OLLAMA GENERATION ON :5004 FOR "livepool vs Chelsea"
# =============================================================================


@pytest.fixture(scope="module")
def live_generation() -> Dict[str, Any]:
    with httpx.Client(base_url=LIVE_BASE_URL, timeout=httpx.Timeout(900.0, connect=10.0)) as client:
        try:
            health = client.get("/openapi.json")
        except httpx.HTTPError as exc:  # pragma: no cover
            pytest.fail(f"AI service {LIVE_BASE_URL} unreachable: {exc}")
        assert health.status_code == 200, health.text[:300]
        paths = set((health.json() or {}).get("paths", {}).keys())

        monitor = _VramMonitor(interval_s=0.25)
        monitor.start()
        t0 = time.perf_counter()
        try:
            r = client.post(
                "/api/admin/news/generate-from-prompt",
                json={
                    "prompt": "livepool vs Chelsea",
                    "sport_type": "Bóng đá",
                    "category": "",
                    "tone": "magazine",
                    "length_preset": "standard",
                    "target_scope": "FULL_ARTICLE",
                },
                headers=_admin_headers(),
            )
        finally:
            peak, total = monitor.stop()
        elapsed_s = round(time.perf_counter() - t0, 2)
        body = r.json() if r.headers.get("content-type", "").startswith("application/json") else {"raw": r.text}

        draft = (body or {}).get("draft") or {}
        thumb = str(draft.get("thumbnail_url") or "")
        cover_http: Dict[str, Any] = {}
        if thumb.startswith("/api/news/covers/"):
            rc = client.get(thumb)
            cover_http = {"status": rc.status_code, "ctype": rc.headers.get("content-type", "")}
            if rc.status_code == 200:
                with Image.open(io.BytesIO(rc.content)) as im:
                    cover_http.update({"format": im.format, "size": im.size})

        before_rerender = _snapshot_covers()
        rr = client.post(
            "/api/admin/news/rerender-cover",
            json={
                "title": draft.get("title") or "Liverpool vs Chelsea: thế trận pressing tầm cao tại Anfield",
                "sport_type": draft.get("sport_type") or "Bóng đá",
                "category": draft.get("category") or "Phân tích chiến thuật",
                "cover_template": draft.get("cover_template") or "",
                "current_template": draft.get("cover_template") or "",
            },
            headers=_admin_headers(),
        )
        rerender_body = rr.json() if rr.headers.get("content-type", "").startswith("application/json") else {"raw": rr.text}

    result = {
        "status_code": r.status_code,
        "body": body,
        "elapsed_s": elapsed_s,
        "peak_vram_mb": peak,
        "total_vram_mb": total,
        "vram_samples": len(monitor.samples),
        "cover_http": cover_http,
        "paths": paths,
        "rerender_status": rr.status_code,
        "rerender_body": rerender_body,
    }

    # Remove only the extra rerender-cover file (keep the generated draft cover for the report)
    rr_thumb = str((rerender_body or {}).get("thumbnail_url") or "")
    if rr_thumb and rr_thumb.split("?")[0] != thumb.split("?")[0]:
        p = _cover_path_from_url(rr_thumb)
        if p.name not in before_rerender and p.is_file():
            result["rerender_file_existed"] = True
            try:
                p.unlink()
            except OSError:
                pass

    audit = (body or {}).get("audit") or {}
    full = {
        "title": draft.get("title"),
        "summary_bullets": draft.get("summary_bullets"),
        "sapo": draft.get("sapo"),
        "sections": draft.get("sections"),
        "court_tip": draft.get("court_tip"),
        "cta_label": draft.get("cta_label"),
        "cta_url": draft.get("cta_url"),
        "sport_type": draft.get("sport_type"),
        "category": draft.get("category"),
        "thumbnail_url": thumb,
        "cover_file": str(_cover_path_from_url(thumb)) if thumb else None,
        "ai_model_used": draft.get("ai_model_used"),
        "used_fallback": draft.get("used_fallback"),
        "audit_score": audit.get("google_readiness_score", audit.get("score")),
        "audit_has_critical_errors": audit.get("has_critical_errors"),
        "audit_issues": [f"{_cat(i)}/{i.get('severity')} @{_field(i)}: {i.get('exact_text')!r}" for i in _all_issues(audit)],
        "typo_corrections": _pick(body, "typo_corrections", "draft", "audit"),
        "effective_focus_keyword": _pick(body, "effective_focus_keyword", "draft", "audit"),
        "inferred_sport_type": _pick(body, "inferred_sport_type", "draft", "audit"),
        "intent_type": _pick(body, "intent_type", "draft", "audit"),
        "elapsed_s": elapsed_s,
        "peak_vram_mb": peak,
        "rerender_cover": {"status": rr.status_code, "thumbnail_url": rr_thumb},
    }
    try:
        DRAFT_DUMP_PATH.write_text(json.dumps(full, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError:
        pass
    REPORT["live_generation"] = full
    print("\n[S4 LIVE OLLAMA DRAFT — livepool vs Chelsea]\n" + json.dumps(full, ensure_ascii=False, indent=2))
    print(f"[S4] saved -> {DRAFT_DUMP_PATH}")
    return result


def _live_ok(gen: Dict[str, Any]) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    assert gen["status_code"] == 200, f"generate-from-prompt failed: {json.dumps(gen['body'], ensure_ascii=False)[:1500]}"
    body = gen["body"]
    assert body.get("success") is True, body
    return body, body["draft"]


def test_scenario4_live_server_exposes_stage1_routes(live_generation):
    paths = live_generation["paths"]
    for p in (
        "/api/admin/news/generate-from-prompt",
        "/api/admin/news/audit-content",
        "/api/admin/news/rerender-cover",
        "/api/admin/news/preview-cover",
        "/api/admin/news/articles/{article_id}/rerender-cover",
    ):
        assert p in paths, f":5004 not serving latest code — missing route {p}"


def test_scenario4_live_livepool_vs_chelsea_article_is_clean(live_generation):
    body, draft = _live_ok(live_generation)
    blob = _content_blob(draft)
    low = blob.lower()
    assert "Liverpool" in blob, "Generated article must mention 'Liverpool'"
    assert "chelsea" in low
    assert "livepool" not in low, "Generated article still contains 'Livepool'"
    bad_liver = sorted({t for t in re.findall(r"\b[Ll]iv[a-z]*o[a-z]*l\b", blob) if t.lower() != "liverpool"})
    assert not bad_liver, f"Generated article contains misspelled Liverpool variants: {bad_liver}"
    live_audit = body.get("audit") or {}
    live_spell = [f"@{_field(i)}: {i.get('exact_text')!r}" for i in _all_issues(live_audit) if _cat(i) == "SPELLING"]
    assert not live_spell, f"Returned draft still has SPELLING errors the generator should auto-fix: {live_spell}"
    assert int(live_audit.get("spelling_error_count") or 0) == 0, live_audit.get("spelling_error_count")
    for banned in BANNED_COMPOUNDS:
        assert banned not in low, f"Generated article contains banned compound {banned!r}"
    assert len(str(draft["title"]).strip()) >= 15
    assert isinstance(draft.get("sections"), list) and len(draft["sections"]) >= 2
    assert all(str(s.get("heading") or "").strip() and str(s.get("body") or "").strip() for s in draft["sections"])
    tip = str(draft.get("court_tip") or "").strip()
    assert tip and tip[-1] in ".!?" and _word_count(tip) >= 8, f"court_tip incomplete: {tip!r}"
    assert not re.search(r"\bvs\.?\s+[A-Za-zÀ-ỹ]{1,2}[.!?]?$", tip), tip
    assert draft.get("sport_type") == "Bóng đá"
    exp_label, exp_url = _cta_tuple(get_default_cta_for_sport("Bóng đá"))
    assert draft["cta_url"] == exp_url, (draft["cta_url"], exp_url)
    assert draft["cta_label"] == exp_label, (draft["cta_label"], exp_label)
    assert not re.search(r"https?://", blob), "0 external URLs allowed in draft"
    efk = _pick(body, "effective_focus_keyword", "draft", "audit")
    assert efk == "Liverpool vs Chelsea", efk
    corr = _pick(body, "typo_corrections", "draft", "audit") or []
    _assert_correction_keys(corr)
    assert any(str(c["original"]).lower() == "livepool" and c["corrected"] == "Liverpool" for c in corr), corr
    assert _pick(body, "intent_type", "draft", "audit"), "intent_type missing from generate-from-prompt"
    assert _pick(body, "inferred_sport_type", "draft", "audit") == "Bóng đá"
    assert isinstance(_pick(body, "lsi_keywords", "draft", "audit"), list)


def test_scenario4_live_webp_cover_on_disk_and_rerender_endpoint(live_generation):
    _, draft = _live_ok(live_generation)
    thumb = str(draft.get("thumbnail_url") or "")
    assert thumb.startswith("/api/news/covers/") and ".webp" in thumb, thumb
    path = _cover_path_from_url(thumb)
    assert path.is_file(), f".webp cover not on disk: {path}"
    with Image.open(path) as im:
        assert im.format == "WEBP"
    cov = live_generation["cover_http"]
    assert cov.get("status") == 200 and "image/webp" in str(cov.get("ctype")), cov

    assert live_generation["rerender_status"] == 200, live_generation["rerender_body"]
    rr_thumb = str((live_generation["rerender_body"] or {}).get("thumbnail_url") or "")
    assert rr_thumb.startswith("/api/news/covers/") and ".webp" in rr_thumb, live_generation["rerender_body"]


def test_scenario4_live_peak_vram_under_3584(live_generation):
    peak = int(live_generation["peak_vram_mb"])
    print(f"\n[S4 VRAM] peak={peak}/{live_generation['total_vram_mb']} MiB samples={live_generation['vram_samples']}")
    assert live_generation["vram_samples"] >= 3
    assert 0 < peak < VRAM_BUDGET_MIB, f"Peak VRAM {peak} MiB >= {VRAM_BUDGET_MIB} MiB"


# =============================================================================
# SCENARIO 5: FULL SYSTEM COMPILATION, TYPOGRAPHY & BUILD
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
        timeout=180,
    )
    REPORT["py_compile"] = {"files": len(targets), "rc": proc.returncode}
    assert proc.returncode == 0, f"py_compile failed:\n{proc.stdout}\n{proc.stderr}"
    json.loads(KB_JSON_PATH.read_text(encoding="utf-8"))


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
    REPORT["vite_build"] = {"rc": build.returncode, "tail": out.strip().splitlines()[-1:]}
    assert build.returncode == 0, f"vite build failed:\n{out[-4000:]}"
    assert "built in" in out


def test_zz_print_final_report():
    print("\n[STAGE1-QA FINAL REPORT]\n" + json.dumps(REPORT, ensure_ascii=False, indent=2, default=str))
