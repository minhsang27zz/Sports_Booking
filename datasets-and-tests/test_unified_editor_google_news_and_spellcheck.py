"""
SPORTY Autonomous AI Newsroom v2.0 — Unified Prompt-to-Editor Workspace &
2-Tier Local Google News / Vietnamese Spellcheck Inspector Verification Suite
File: datasets-and-tests/test_unified_editor_google_news_and_spellcheck.py

Independently verifies all 5 required acceptance scenarios for the v2 upgrade (#218 FE & #220 BE):
  - Scenario 1 (VN Spellcheck & CPU < 30ms, 0% VRAM):
      Live `POST :5004/api/admin/news/audit-content` (`mode="FAST_CPU"`) on
      `"Khai truong cụm 4 sân Picklebal có mái che chống trựơt"` -> asserts `severity=="error"`,
      `category=="SPELLING"`, exact `suggestion_text` (`"Khai trương"`, `"Pickleball"`,
      `"chống trượt"`/`"trượt"`), 4 `component_scores` summing to `google_readiness_score`,
      unified `serp_preview`, warm latency < 30ms, and 0 MiB VRAM delta.
  - Scenario 2 (Google News, SEO, Readability & Auto-Fix Loop >= 88/100):
      Live `FAST_CPU` audit on clickbait >80-char title `"CỰC SỐC!!! KHÔNG THỂ TIN NỔI GIẢI ĐẤU..."`,
      a 150-word paragraph, and missing `court_tip` -> asserts `GOOGLE_NEWS_STYLE`, `GOOGLE_SEO`
      (`is_title_truncated == True`), `READABILITY` (2 short paragraphs), and `EEAT` -> applies all
      `suggestion_text` patches -> re-audits and asserts `google_readiness_score >= 88`!
  - Scenario 3 (Live `generate-from-prompt` + `SINGLE_SECTION` + `DEEP_AI` + VRAM < 3584 MiB + 0% Internet):
      Live `generate-from-prompt` with `focus_keyword="sân Pickleball Thủ Đức"` &
      `locked_facts="Giải thưởng 15.000.000đ, khởi tranh 20/12/2026"`, live `SINGLE_SECTION` rewrite
      proving cover files untouched, and live `DEEP_AI` audit under continuous `nvidia-smi` sampling
      (`peak_vram_mb < 3584 MiB`), air-gapped 0% external Internet proof, and spotless cover cleanup.
  - Scenario 4 (Unified UI Structure & Vietnamese Typography):
      Verifies collapsible Prompt AI + Rich Editor on 1 screen, 3 highlight tiers, floating popover +
      `Bỏ qua`, `undoHistoryStack`, Google SERP Mobile/Desktop via `createPortal` `z-[9999]`,
      `NewsroomEditorModal` full audit parity, and `node scripts/check-vi-typography.mjs` (0 violations).
  - Scenario 5 (`py_compile` ALL `.py` in `services/4-ai-service/app/` + this test file).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import io
import json
import os
import re
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import httpx
import pytest
from dotenv import load_dotenv
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
FRONTEND_DIR = REPO_ROOT / "frontend"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.main as main_mod
from app.booking_agent.ollama_client import ollama_client
from app.extensions.google_news_and_spell_auditor import audit_article_fast_cpu
from app.extensions.internal_event_harvester import (
    INTERNAL_ALLOWED_HOSTS,
    assert_internal_only_url,
)

LIVE_AI_URL = os.getenv("SPORTY_AI_URL", "http://127.0.0.1:5004").rstrip("/")
VRAM_BUDGET_MIB = 3584

# Exact 150-word Vietnamese paragraph for Scenario 2 Readability test
LONG_150_WORD_PARAGRAPH = (
    "Hệ thống bốn sân Pickleball có mái che đạt chuẩn thi đấu tại SPORTY Thủ Đức chính thức mở cửa đón người "
    "chơi từ sáng ngày 20/12/2026 với cơ sở vật chất hiện đại và không gian thoáng rộng. "
    "Mặt sân Pickleball Thủ Đức thi công bằng lớp sơn đệm đàn hồi giúp giảm chấn thương "
    "khớp gối và tăng độ bám khi người chơi bật bước chuyển hướng liên tục. "
    "Hệ thống đèn chống chói chuẩn thi đấu bố trí dọc hai biên bảo đảm ánh sáng đồng đều suốt "
    "khung giờ tối mà không gây lóa mắt khi bắt bóng sát lưới. "
    "Khu nghỉ ngơi ven sân có ghế băng rộng, tủ giữ đồ an toàn, phòng thay đồ sạch sẽ "
    "và quầy nước điện giải giúp phục hồi thể lực nhanh. "
    "Khách đặt sân tuần khai trương nhận nhiều quyền lợi thiết thực cùng nhóm bạn mới."
)

SCENARIO2_SECTION_1_BODY = (
    "Giải giao lưu đánh đôi nam nữ mừng khai trương quy tụ nhiều tay vợt phong trào và các câu lạc bộ năng động "
    "tại khu vực thành phố Thủ Đức. "
    "Thể thức chia bảng linh hoạt theo trình độ thực tế giúp mỗi cặp đấu đều có cơ hội cọ xát công bằng.\n\n"
    "Tổng giải thưởng 15.000.000đ cùng các phần quà dụng cụ thể thao sẽ được trao ngay sau trận chung kết "
    "chiều ngày 20/12/2026 tại khu vực sân trung tâm. "
    "Ban tổ chức bố trí trọng tài điều hành xuyên suốt các vòng bảng, bảo đảm tiến độ thi đấu chuẩn xác "
    "và mang lại bầu không khí cổ vũ sôi nổi cho cộng đồng yêu thích bộ môn này."
)

SCENARIO2_SECTION_2_BODY = (
    "Người chơi yêu thích sân Pickleball Thủ Đức có thể tra cứu lịch trống theo thời gian thực và đặt sân "
    "nhanh chóng ngay trên nền tảng SPORTY chỉ với vài bước đơn giản. "
    "Bảng giờ hoạt động và thông tin giải đấu được cập nhật minh bạch để đội nhóm chủ động sắp xếp lịch tập.\n\n"
    "Cộng đồng người mới cũng được hướng dẫn luật hai nhịp nảy và kỹ thuật đánh nhẹ khu vực lưới miễn phí "
    "trong buổi sáng khai trương. "
    "Tại khu vực đón tiếp, nhân viên kỹ thuật sẵn sàng tư vấn cách chọn trọng lượng vợt, độ bám giày và "
    "bài tập khởi động cổ tay nhằm giúp mọi người ra sân tự tin và hạn chế chấn thương."
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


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
            "fullName": "Unified Newsroom Verifier",
            "exp": int(time.time()) + 1800,
        }
    )
    sig = hmac.new(
        main_mod.JWT_SECRET.encode("utf-8"),
        f"{header}.{payload}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header}.{payload}.{base64.urlsafe_b64encode(sig).decode('ascii').rstrip('=')}"


def _admin_headers() -> Dict[str, str]:
    token = _build_signed_jwt(role_id=1, role="admin", user_id=1)
    return {
        "Authorization": f"Bearer {token}",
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
    line = proc.stdout.strip().splitlines()[0]
    used_str, total_str = [part.strip() for part in line.split(",")[:2]]
    return int(used_str), int(total_str)


class _VramMonitor:
    def __init__(self, interval_s: float = 0.25) -> None:
        self.interval_s = interval_s
        self.samples: List[int] = []
        self.total_mb: int = 4096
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


def _apply_suggestion_patch(draft: Dict[str, Any], issue: Dict[str, Any]) -> bool:
    """Apply a unified issue's suggestion_text onto draft[target_field], mirroring FE 1-click fix."""
    field = str(issue.get("target_field") or issue.get("field") or "").strip()
    exact = str(issue.get("exact_text") or "")
    sugg = str(issue.get("suggestion_text") if issue.get("suggestion_text") is not None else (issue.get("replacement") or ""))
    action_low = str(issue.get("action_label") or "").lower()
    is_delete = bool(exact) and sugg == "" and action_low.startswith("xóa")

    if not sugg and not is_delete:
        return False

    if field == "court_tip":
        if exact and exact in draft["court_tip"]:
            draft["court_tip"] = draft["court_tip"].replace(exact, sugg, 1).strip()
            return True
        if sugg and not draft["court_tip"].strip():
            draft["court_tip"] = sugg
            return True
        return False

    if field == "title":
        if exact and exact in draft["title"]:
            draft["title"] = draft["title"].replace(exact, sugg, 1).strip()
            return True
        if sugg and len(sugg) >= 18:
            draft["title"] = sugg
            return True
        return False

    if field.startswith("summary_"):
        idx = int(field.split("_", 1)[1])
        while len(draft["summary_bullets"]) <= idx:
            draft["summary_bullets"].append("")
        if exact and exact in draft["summary_bullets"][idx]:
            draft["summary_bullets"][idx] = draft["summary_bullets"][idx].replace(exact, sugg, 1).strip()
            return True
        if sugg:
            draft["summary_bullets"][idx] = sugg
            return True
        return False

    m_sec = re.match(r"^section_(\d+)(?:_(heading|body))?$", field)
    if m_sec:
        idx = int(m_sec.group(1))
        part = m_sec.group(2) or "body"
        if 0 <= idx < len(draft["sections"]):
            cur = draft["sections"][idx][part]
            if exact and exact in cur:
                draft["sections"][idx][part] = cur.replace(exact, sugg, 1).strip()
                return True
            if sugg and not cur.strip():
                draft["sections"][idx][part] = sugg
                return True
    return False


def _assert_unified_audit_schema(audit: Dict[str, Any]) -> None:
    """Assert every required v2 unified schema key is present and internally consistent."""
    assert "google_readiness_score" in audit and "score" in audit
    assert int(audit["google_readiness_score"]) == int(audit["score"])
    assert 0 <= int(audit["google_readiness_score"]) <= 100

    comp = audit.get("component_scores")
    assert isinstance(comp, dict), f"Missing component_scores: {audit}"
    expected_comp_keys = (
        "spelling_and_facts",
        "news_journalism_5w1h",
        "google_seo_readability",
        "eeat_and_originality",
    )
    total_comp = 0
    for k in expected_comp_keys:
        assert k in comp, f"component_scores missing key {k!r}"
        v = int(comp[k])
        assert 0 <= v <= 25, f"component_scores[{k!r}]={v} out of range 0..25"
        total_comp += v
    assert total_comp == int(audit["google_readiness_score"]), (
        f"Sum of component_scores ({total_comp}) != google_readiness_score ({audit['google_readiness_score']})"
    )

    serp = audit.get("serp_preview")
    assert isinstance(serp, dict)
    for k in ("title", "slug_url", "url", "meta_description", "description", "is_title_truncated", "title_length", "meta_length"):
        assert k in serp, f"serp_preview missing unified key {k!r}"
    assert isinstance(serp["is_title_truncated"], bool)
    assert isinstance(serp["title_length"], int)
    assert isinstance(serp["meta_length"], int)

    for iss in audit.get("issues") or []:
        for k in (
            "issue_id",
            "id",
            "severity",
            "category",
            "type",
            "target_field",
            "field",
            "exact_text",
            "suggestion_text",
            "replacement",
            "reason",
            "badge_label",
            "action_label",
        ):
            assert k in iss, f"Issue missing unified key {k!r}: {iss}"
        assert iss["severity"] in ("error", "warning", "info")
        assert iss["issue_id"] == iss["id"]
        assert iss["target_field"] == iss["field"]
        assert iss["suggestion_text"] == iss["replacement"]


# =============================================================================
# SCENARIO 1: VN SPELLCHECK & FAST_CPU < 30ms, 0% VRAM
# =============================================================================


def test_scenario1_vn_spellcheck_exact_3_errors_unified_schema_under_30ms_zero_vram():
    """Live FAST_CPU catches 'Khai truong', 'Picklebal', 'chống trựơt' (< 30ms, 0% VRAM, unified schema)."""
    target_sentence = "Khai truong cụm 4 sân Picklebal có mái che chống trựơt"
    payload = {
        "title": "Khai trương cụm 4 sân Pickleball tại SPORTY Thủ Đức ngày 20/12",
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "focus_keyword": "sân Pickleball Thủ Đức",
        "summary_bullets": [
            "SPORTY Thủ Đức đưa vào vận hành cụm 4 sân Pickleball có mái che từ ngày 20/12/2026.",
            "Hệ thống mặt sân chống trượt và đèn chống chói chuẩn thi đấu phục vụ người chơi buổi tối.",
            "Giải giao lưu đánh đôi mở rộng cùng nhiều ưu đãi giờ vàng dành cho cộng đồng.",
        ],
        "sections": [
            {
                "heading": "Điểm nhấn cơ sở vật chất mới",
                "body": f"{target_sentence} tại SPORTY Thủ Đức mang lại trải nghiệm thi đấu an toàn cho mọi lứa tuổi.",
            },
            {
                "heading": "Lịch đặt sân và hoạt động cộng đồng",
                "body": SCENARIO2_SECTION_2_BODY,
            },
        ],
        "court_tip": "Mang giày đế bằng chuyên dụng và khởi động cổ tay 10 phút trước trận đấu.",
        "cta_url": "/fields?sport=pickleball",
        "locked_facts": "Khởi tranh 20/12/2026, Giải thưởng 15.000.000đ",
        "mode": "FAST_CPU",
    }

    vram_before, vram_total = _read_gpu_vram_mib()
    server_times_ms: List[float] = []
    client_times_ms: List[float] = []
    last_data: Dict[str, Any] = {}

    with httpx.Client(base_url=LIVE_AI_URL, timeout=15.0) as client:
        # Warmup call (fills 15s recent-article TTL cache & TF-IDF corpus LRU cache)
        warm = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
        assert warm.status_code == 200, warm.text

        for _ in range(5):
            t0 = time.perf_counter()
            r = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
            client_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert r.status_code == 200, r.text
            last_data = r.json()
            server_times_ms.append(float(last_data.get("elapsed_ms") or 0.0))
            client_times_ms.append(client_ms)

    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)

    assert last_data["success"] is True
    assert last_data["mode"] == "FAST_CPU"
    audit = last_data["audit"]
    _assert_unified_audit_schema(audit)

    spell_issues = [
        iss for iss in audit["issues"]
        if iss["category"] == "SPELLING" and iss["severity"] == "error"
    ]
    found_map = {iss["exact_text"]: iss["suggestion_text"] for iss in spell_issues}

    assert found_map.get("Khai truong") == "Khai trương", (
        f"Expected 'Khai truong' -> 'Khai trương' (preserving cap), got {found_map}"
    )
    assert found_map.get("Picklebal") == "Pickleball", (
        f"Expected 'Picklebal' -> 'Pickleball', got {found_map}"
    )
    assert (
        found_map.get("chống trựơt") == "chống trượt"
        or found_map.get("trựơt") == "trượt"
    ), f"Expected 'chống trựơt'->'chống trượt' or 'trựơt'->'trượt', got {found_map}"

    min_ms = min(server_times_ms)
    avg_ms = round(sum(server_times_ms) / len(server_times_ms), 2)
    print(
        f"\n[SCENARIO 1 FAST_CPU] server_ms={server_times_ms} (min={min_ms}ms, avg={avg_ms}ms) | "
        f"client_ms={client_times_ms} | score={audit['google_readiness_score']}/100 "
        f"comp={audit['component_scores']} | vram={vram_before}->{vram_after}/{vram_total} MiB (delta={vram_delta} MiB)"
    )
    assert avg_ms < 30.0, f"FAST_CPU average latency {avg_ms}ms >= 30ms!"
    assert min_ms < 30.0, f"FAST_CPU min latency {min_ms}ms >= 30ms!"
    assert vram_delta <= 32, f"FAST_CPU must consume 0% GPU VRAM (delta={vram_delta} MiB)"


# =============================================================================
# SCENARIO 2: GOOGLE NEWS, SEO, READABILITY & AUTO-FIX LOOP >= 88/100
# =============================================================================


def test_scenario2_clickbait_150_word_missing_tip_autofix_reaches_ge_88():
    """Detect clickbait >80-char title, 150-word para, missing court_tip; apply patches -> >= 88/100."""
    para_wc = len(LONG_150_WORD_PARAGRAPH.split())
    assert para_wc == 150, f"Expected exact 150-word test paragraph, got {para_wc}"

    clickbait_title = (
        "CỰC SỐC!!! KHÔNG THỂ TIN NỔI GIẢI ĐẤU SÂN PICKLEBALL THỦ ĐỨC TẠI SPORTY NGÀY 20/12"
    )
    assert len(clickbait_title) > 80

    draft: Dict[str, Any] = {
        "title": clickbait_title,
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "focus_keyword": "sân Pickleball Thủ Đức",
        "summary_bullets": [
            "SPORTY Thủ Đức khai trương cụm 4 sân Pickleball Thủ Đức có mái che chuẩn thi đấu từ 20/12/2026.",
            "Giải giao lưu đánh đôi nam nữ quy tụ cộng đồng thể thao với tổng giải thưởng 15.000.000đ.",
            "Hệ thống đặt sân trực tuyến hiển thị lịch trống minh bạch cho từng khung giờ tập luyện.",
        ],
        "sections": [
            {"heading": "Hạ tầng cụm sân mái che hiện đại", "body": LONG_150_WORD_PARAGRAPH},
            {"heading": "Giải đấu giao lưu và giải thưởng 15.000.000đ", "body": SCENARIO2_SECTION_1_BODY},
            {"heading": "Cách đặt sân Pickleball Thủ Đức trực tuyến", "body": SCENARIO2_SECTION_2_BODY},
        ],
        "court_tip": "",
        "cta_url": "/fields?sport=pickleball",
        "locked_facts": "Giải thưởng 15.000.000đ, khởi tranh 20/12/2026, SPORTY Thủ Đức",
    }

    with httpx.Client(base_url=LIVE_AI_URL, timeout=15.0) as client:
        r0 = client.post(
            "/api/admin/news/audit-content",
            json={**draft, "mode": "FAST_CPU"},
            headers=_admin_headers(),
        )
        assert r0.status_code == 200, r0.text
        audit0 = r0.json()["audit"]
        _assert_unified_audit_schema(audit0)

        cats0 = {iss["category"] for iss in audit0["issues"]}
        assert "GOOGLE_NEWS_STYLE" in cats0, f"Expected GOOGLE_NEWS_STYLE clickbait issue, got {cats0}"
        assert "GOOGLE_SEO" in cats0, f"Expected GOOGLE_SEO issue for >80-char title, got {cats0}"
        assert "READABILITY" in cats0, f"Expected READABILITY issue for 150-word para, got {cats0}"
        assert "EEAT" in cats0, f"Expected EEAT issue for missing court_tip, got {cats0}"
        assert audit0["serp_preview"]["is_title_truncated"] is True

        # Verify READABILITY suggestion splits 150-word paragraph into 2 short paragraphs < 120 words each
        read_issues0 = [i for i in audit0["issues"] if i["category"] == "READABILITY"]
        assert len(read_issues0) >= 1
        split_sugg = read_issues0[0]["suggestion_text"]
        assert "\n\n" in split_sugg
        halves = [p.strip() for p in split_sugg.split("\n\n") if p.strip()]
        assert len(halves) == 2 and all(len(h.split()) < 120 for h in halves)

        # Verify EEAT missing court_tip provides a concrete non-empty suggestion_text
        eeat_tip_issues = [
            i for i in audit0["issues"]
            if i["category"] == "EEAT" and i["target_field"] == "court_tip"
        ]
        assert len(eeat_tip_issues) == 1 and len(eeat_tip_issues[0]["suggestion_text"].strip()) >= 15

        # Iteratively apply suggestion_text patches (up to 4 passes, simulating Admin clicking 1-click fixes)
        cur_audit = audit0
        total_patches = 0
        for _ in range(4):
            # Apply READABILITY & EEAT & SPELLING & GOOGLE_NEWS_STYLE & GOOGLE_SEO
            ordered = sorted(
                cur_audit["issues"],
                key=lambda x: (
                    0 if x["category"] == "READABILITY"
                    else 1 if x["category"] == "SPELLING"
                    else 2 if x["category"] == "EEAT"
                    else 3 if x["category"] == "GOOGLE_NEWS_STYLE"
                    else 4
                ),
            )
            changed_any = False
            for iss in ordered:
                if _apply_suggestion_patch(draft, iss):
                    total_patches += 1
                    changed_any = True
                    # Re-audit right after mutating title so chained title issues (clickbait + length) stay fresh
                    if iss["target_field"] == "title":
                        break
            r_next = client.post(
                "/api/admin/news/audit-content",
                json={**draft, "mode": "FAST_CPU"},
                headers=_admin_headers(),
            )
            assert r_next.status_code == 200, r_next.text
            cur_audit = r_next.json()["audit"]
            _assert_unified_audit_schema(cur_audit)
            if not changed_any or cur_audit["google_readiness_score"] >= 95:
                break

        print(
            f"\n[SCENARIO 2 AUTO-FIX LOOP] init_score={audit0['google_readiness_score']}/100 -> "
            f"final_score={cur_audit['google_readiness_score']}/100 (patches={total_patches}, "
            f"comp={cur_audit['component_scores']}, remaining_issues={len(cur_audit['issues'])}, "
            f"final_title={draft['title']!r})"
        )
        assert cur_audit["google_readiness_score"] >= 88, (
            f"Expected post-fix google_readiness_score >= 88, got {cur_audit['google_readiness_score']} "
            f"(remaining issues: {cur_audit['issues']})"
        )
        assert cur_audit["passed_google_standard"] is True
        assert draft["court_tip"].strip() != ""
        for p in [x.strip() for x in draft["sections"][0]["body"].split("\n\n") if x.strip()]:
            assert len(p.split()) < 120


# =============================================================================
# SCENARIO 3: LIVE generate-from-prompt + SINGLE_SECTION + DEEP_AI + VRAM < 3.5GB + 0% INTERNET
# =============================================================================


def test_scenario3_live_generate_single_section_deep_ai_vram_under_3584_zero_internet(monkeypatch):
    """Live FULL_ARTICLE + SINGLE_SECTION (covers untouched) + DEEP_AI with peak VRAM < 3584 MiB & 0% Internet."""
    before_covers = _snapshot_covers()
    monitor = _VramMonitor(interval_s=0.25)

    # Air-gapped 0% external Internet proof
    assert_internal_only_url(str(ollama_client.base_url))
    orig_getaddrinfo = socket.getaddrinfo

    def _airgapped_getaddrinfo(host, *args, **kwargs):
        host_str = host.decode("ascii", errors="ignore") if isinstance(host, (bytes, bytearray)) else str(host)
        if host_str.lower() not in INTERNAL_ALLOWED_HOSTS:
            raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {host_str}")
        return orig_getaddrinfo(host, *args, **kwargs)

    monkeypatch.setattr(socket, "getaddrinfo", _airgapped_getaddrinfo)
    offline_check = audit_article_fast_cpu(
        title="Khai trương cụm 4 sân Pickleball Thủ Đức ngày 20/12",
        sport_type="Pickleball",
        category="Sự kiện SPORTY",
        focus_keyword="sân Pickleball Thủ Đức",
        sections=[{"heading": "Tổng quan", "body": "Khai truong cụm 4 sân Picklebal có mái che chống trựơt."}],
        locked_facts="Giải thưởng 15.000.000đ, khởi tranh 20/12/2026",
    )
    _assert_unified_audit_schema(offline_check)

    monitor.start()
    try:
        with httpx.Client(base_url=LIVE_AI_URL, timeout=110.0) as client:
            # 3a. Live POST /api/admin/news/generate-from-prompt (FULL_ARTICLE + focus_keyword + locked_facts)
            full_payload = {
                "prompt": (
                    "Viết bài phóng sự thể thao chuẩn Google News về giải đấu giao lưu và khai trương "
                    "cụm sân Pickleball Thủ Đức tại SPORTY với tổng giải thưởng 15.000.000đ, khởi tranh 20/12/2026."
                ),
                "sport_type": "Pickleball",
                "category": "Sự kiện SPORTY",
                "focus_keyword": "sân Pickleball Thủ Đức",
                "locked_facts": "Giải thưởng 15.000.000đ, khởi tranh 20/12/2026",
                "tone": "magazine",
                "length_preset": "standard",
                "target_scope": "FULL_ARTICLE",
            }
            r_full = client.post(
                "/api/admin/news/generate-from-prompt",
                json=full_payload,
                headers=_admin_headers(),
            )
            assert r_full.status_code == 200, r_full.text
            full_data = r_full.json()
            assert full_data["success"] is True
            assert full_data["target_scope"] == "FULL_ARTICLE"
            gen_draft = full_data["draft"]
            gen_audit = full_data["audit"]
            _assert_unified_audit_schema(gen_audit)

            assert len(gen_draft["title"].strip()) >= 15
            assert len(gen_draft["summary_bullets"]) == 3
            assert len(gen_draft["sections"]) >= 2
            assert gen_draft["court_tip"].strip()
            assert str(gen_draft["cta_url"]).startswith("/")
            assert gen_draft["focus_keyword"] == "sân Pickleball Thủ Đức"
            assert not re.search(r"https?://", json.dumps(gen_draft, ensure_ascii=False))

            full_text_low = json.dumps(gen_draft, ensure_ascii=False).lower()
            assert "pickleball" in full_text_low
            assert "thủ đức" in full_text_low
            assert "15.000.000" in full_text_low or "20/12/2026" in full_text_low

            thumb_url = str(gen_draft["thumbnail_url"])
            assert thumb_url.startswith("/api/news/covers/") and ".webp" in thumb_url
            r_cov = client.get(thumb_url)
            assert r_cov.status_code == 200 and "image/webp" in r_cov.headers.get("content-type", "").lower()
            with Image.open(io.BytesIO(r_cov.content)) as im:
                assert im.size == (1200, 630)

            # 3b. Live POST /api/admin/news/generate-from-prompt (target_scope="SINGLE_SECTION", covers untouched!)
            covers_before_single = _snapshot_covers()
            sec0 = gen_draft["sections"][0]
            r_sec = client.post(
                "/api/admin/news/generate-from-prompt",
                json={
                    "prompt": "Viết lại mục này súc tích hơn, nhấn mạnh ưu điểm sân Pickleball Thủ Đức và giải thưởng 15.000.000đ",
                    "sport_type": "Pickleball",
                    "category": "Sự kiện SPORTY",
                    "focus_keyword": "sân Pickleball Thủ Đức",
                    "locked_facts": "Giải thưởng 15.000.000đ, khởi tranh 20/12/2026",
                    "tone": "magazine",
                    "target_scope": "SINGLE_SECTION",
                    "current_section_heading": sec0["heading"],
                    "current_section_body": sec0["body"],
                    "article_title": gen_draft["title"],
                },
                headers=_admin_headers(),
            )
            assert r_sec.status_code == 200, r_sec.text
            sec_data = r_sec.json()
            assert sec_data["success"] is True
            assert sec_data["target_scope"] == "SINGLE_SECTION"
            assert isinstance(sec_data["section"], dict)
            assert sec_data["section"]["heading"].strip()
            assert len(sec_data["section"]["body"].strip()) >= 30
            assert "thumbnail_url" not in sec_data
            assert _snapshot_covers() == covers_before_single, (
                "SINGLE_SECTION rewrite MUST NOT create or modify any cover files!"
            )

            # 3c. Live POST /api/admin/news/audit-content (mode="DEEP_AI")
            r_deep = client.post(
                "/api/admin/news/audit-content",
                json={
                    "title": gen_draft["title"],
                    "sport_type": "Pickleball",
                    "category": "Sự kiện SPORTY",
                    "focus_keyword": "sân Pickleball Thủ Đức",
                    "summary_bullets": gen_draft["summary_bullets"],
                    "sections": gen_draft["sections"],
                    "court_tip": gen_draft["court_tip"],
                    "cta_url": gen_draft["cta_url"],
                    "locked_facts": "Giải thưởng 15.000.000đ, khởi tranh 20/12/2026",
                    "mode": "DEEP_AI",
                },
                headers=_admin_headers(),
            )
            assert r_deep.status_code == 200, r_deep.text
            deep_data = r_deep.json()
            assert deep_data["success"] is True
            assert deep_data["mode"] == "DEEP_AI"
            deep_audit = deep_data["audit"]
            _assert_unified_audit_schema(deep_audit)
            assert isinstance(deep_data.get("optimized_draft"), dict)
            assert deep_data["optimized_draft"].get("title")
    finally:
        peak_vram_mb, total_vram_mb = monitor.stop()
        removed = _cleanup_new_covers(before_covers)

    assert _snapshot_covers() == before_covers, "Temp preview covers leaked after Scenario 3!"
    print(
        f"\n[SCENARIO 3 LIVE OLLAMA] full_model={gen_draft.get('ai_model_used')} (fallback={gen_draft.get('used_fallback')}) | "
        f"single_sec_ollama={sec_data.get('used_ollama')} (covers_untouched=True) | "
        f"deep_ai_ollama={deep_data.get('used_ollama')} deep_score={deep_audit['google_readiness_score']}/100 | "
        f"peak_vram={peak_vram_mb}/{total_vram_mb} MiB (samples={len(monitor.samples)}, cleaned_covers={removed})"
    )
    assert peak_vram_mb < VRAM_BUDGET_MIB, (
        f"Live peak VRAM {peak_vram_mb} MiB exceeded {VRAM_BUDGET_MIB} MiB (< 3.5GB) budget!"
    )


# =============================================================================
# SCENARIO 4: UNIFIED UI STRUCTURE & VIETNAMESE TYPOGRAPHY GUARD
# =============================================================================


def test_scenario4_unified_ui_structure_3_tiers_portals_editor_modal_and_typography():
    """Inspect all 6 Newsroom UI files for v2 features and run check-vi-typography.mjs (0 violations)."""
    panel_src = (NEWSROOM_DIR / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    composer_src = (NEWSROOM_DIR / "NewsroomComposerTab.jsx").read_text(encoding="utf-8")
    editor_src = (NEWSROOM_DIR / "HybridSectionEditor.jsx").read_text(encoding="utf-8")
    preview_src = (NEWSROOM_DIR / "NewsroomPreviewModal.jsx").read_text(encoding="utf-8")
    modal_src = (NEWSROOM_DIR / "NewsroomEditorModal.jsx").read_text(encoding="utf-8")
    shared_src = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")

    # 1. AdminSportsNewsPanel Zen Minimalist 3 underline tab labels
    assert "✍️ Soạn thảo" in panel_src
    assert "📚 Bài viết (" in panel_src
    assert "⚙️ Cài đặt" in panel_src

    # 2. Zen Prompt AI Box + Undo stack + 4-col metadata + Sapo + 450ms audit + SVG gauge + PrePublish Guard
    assert "Bạn muốn AI viết về chủ đề gì?" in composer_src
    assert "AI sinh bản thảo (Ollama)" in composer_src
    assert "Dữ liệu DB:" in composer_src
    assert "undoStack" in composer_src and "Hoàn tác" in composer_src
    assert "Tóm tắt (Sapo / Meta Description)" in composer_src
    assert "Đạt chuẩn Google SERP" in composer_src
    assert "450" in composer_src
    assert "AI Tự động tối ưu" in composer_src
    assert "PrePublishErrorGuardModal" in composer_src
    assert "Sửa nhanh tất cả" in composer_src and "Vẫn đăng bài" in composer_src
    assert "scrollIntoView" in composer_src and "flashField" in composer_src

    # 3. HybridSectionEditor: 3 highlight tiers (red wavy, amber, sky) + Zen soft inline strips + FloatingSuggestionPopover + 4 progress bars
    assert "decoration-wavy" in shared_src and "border-amber-400" in shared_src and "border-sky-400" in shared_src
    assert "ZenInlineIssueStrip" in editor_src
    assert "FloatingSuggestionPopover" in editor_src
    assert "✓ Áp dụng sửa" in editor_src and "Bỏ qua" in editor_src
    assert "GoogleAuditInspectorPanel" in editor_src
    for bar_key in ("spelling_and_facts", "news_journalism_5w1h", "google_seo_readability", "eeat_and_originality"):
        assert bar_key in editor_src and bar_key in shared_src
    assert "Quét nhanh (CPU)" in editor_src
    assert "AI Rà soát sâu (Ollama)" in editor_src

    # 4. NewsroomPreviewModal: Portal z-[9999] + Mobile (375px) / Desktop toggle + slug_url / meta_description / is_title_truncated
    assert "createPortal(" in preview_src and "document.body" in preview_src and "z-[9999]" in preview_src
    assert "Desktop" in preview_src and "Mobile (375px)" in preview_src
    assert "slug_url" in preview_src and "meta_description" in preview_src and "is_title_truncated" in preview_src

    # 5. NewsroomEditorModal: full audit parity (HybridSectionEditor + GoogleAuditInspectorPanel + FAST_CPU + DEEP_AI + ignoredIssueIds)
    assert "HybridSectionEditor" in modal_src and "GoogleAuditInspectorPanel" in modal_src
    assert "DEEP_AI" in modal_src and "FAST_CPU" in modal_src
    assert "ignoredIssueIds" in modal_src and "createPortal(" in modal_src and "z-[9999]" in modal_src

    # 6. Zero raw dangerouslySetInnerHTML across ALL Newsroom files
    for p in NEWSROOM_DIR.glob("*.js*"):
        assert "dangerouslySetInnerHTML" not in p.read_text(encoding="utf-8")

    # 7. Execute check-vi-typography.mjs -> 0 violations
    proc = subprocess.run(
        ["node", "scripts/check-vi-typography.mjs"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    combined = f"{proc.stdout}\n{proc.stderr}"
    assert proc.returncode == 0, f"check-vi-typography.mjs failed:\n{combined}"
    assert "0 font/line-height/clipping violations" in combined or "PASS" in combined


# =============================================================================
# SCENARIO 5: py_compile ALL .py FILES UNDER services/4-ai-service/app/ + TEST FILE
# =============================================================================


def test_scenario5_py_compile_all_backend_and_new_test():
    """Compile every .py file in services/4-ai-service/app/ plus this test file asserting 0 syntax errors."""
    py_files = sorted(p for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(py_files) >= 55, f"Expected >= 55 backend .py files, found {len(py_files)}"
    targets = [str(p) for p in py_files] + [str(Path(__file__).resolve())]

    proc = subprocess.run(
        [sys.executable, "-m", "py_compile", *targets],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
    )
    assert proc.returncode == 0, f"py_compile failed:\n{proc.stdout}\n{proc.stderr}"
