"""
SPORTY Autonomous AI Newsroom v2.0 — Hybrid Workspace (MANUAL + AI OLLAMA)
& Google News / Vietnamese Spell Auditor E2E Verification Suite
File: datasets-and-tests/test_hybrid_newsroom_workspace_and_google_audit.py

Independently verifies all 5 acceptance criteria for the Hybrid Newsroom redesign:
  1. Cross-Layer API Contract Parity (`frontend/src/components/Admin/Newsroom/`,
     `api-gateway/src/routes/gateway.proxy.ts`, `services/4-ai-service/app/main.py`,
     `google_news_and_spell_auditor.py`) + Live Admin JWT RBAC on `:5004`.
  2. Criterion 1 (`FAST_CPU` < 30ms, 0% GPU VRAM): Live `POST :5004/api/admin/news/audit-content`
     catching `"Picklebal"` -> `"Pickleball"`, splitting a 142-word paragraph into 2 halves < 120 words,
     returning all 5 checklist rows (`spelling`, `eeat`, `readability`, `seo_keywords`, `copyright`),
     and measuring warm server latency < 30ms with 0% VRAM allocation.
  3. Criterion 2 (Live Ollama `generate-from-prompt` + `AI_OPTIMIZE` + VRAM < 3584 MiB + 0% Internet):
     Live `POST :5004/api/admin/news/generate-from-prompt` + `AI_OPTIMIZE` under continuous `nvidia-smi`
     VRAM monitoring (`peak_vram_mb < 3584 MiB`), verifying structured draft, internal WebP cover,
     locked-fact preservation, and 0% external network requests.
  4. Criterion 3 (1-Click Fix -> Re-Audit >= 90 -> Preview/Upload Cover -> Publish -> Public API -> Cleanup):
     Apply spelling & paragraph-split fixes -> re-audit `score >= 90` & `passed_google_standard == True` ->
     verify `preview-cover` & `upload-draft-cover` (anti-SVG 400 + EXIF-stripped 1200x630 WebP) ->
     publish `PUBLISHED` -> verify live `GET /api/news` & `GET /api/news/{slug}` (`source_url == None`,
     HTTP 200 `image/webp`) -> spotless DB & disk cleanup.
  5. Criterion 4 & 5: Unified Hybrid UI structure, Portal `z-[9999]`, `node scripts/check-vi-typography.mjs`
     (0 violations), and `py -m py_compile` across ALL `.py` files under `services/4-ai-service/app/`.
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
import pymssql
import pytest
from dotenv import load_dotenv
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
AI_MAIN_PY = AI_APP_DIR / "main.py"
AUDITOR_PY = AI_APP_DIR / "extensions" / "google_news_and_spell_auditor.py"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
FRONTEND_DIR = REPO_ROOT / "frontend"
NEWSROOM_DIR = FRONTEND_DIR / "src" / "components" / "Admin" / "Newsroom"
GATEWAY_PROXY_TS = REPO_ROOT / "api-gateway" / "src" / "routes" / "gateway.proxy.ts"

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

# ---------------------------------------------------------------------------
# Sample Editorial Article with intentional "Picklebal" typo & EXACT 142-word paragraph
# ---------------------------------------------------------------------------

LONG_142_WORD_PARAGRAPH = (
    "Cụm bốn sân Picklebal có mái che tiêu chuẩn thi đấu tại SPORTY Thủ Đức chính thức đi vào hoạt động "
    "từ ngày 20/12 để phục vụ cộng đồng thể thao khu vực. "
    "Mặt sân có lớp phủ đệm chống trượt giúp giảm áp lực lên đầu gối và cổ chân khi người chơi "
    "di chuyển ngang liên tục ở tốc độ cao. "
    "Hệ thống đèn pha chống chói công suất cao bố trí dọc hai biên ngang bảo đảm ánh sáng đồng đều suốt "
    "khung giờ tối mà không gây lóa mắt khi bắt bóng trên lưới. "
    "Khu vực nghỉ ngơi ven sân có mái thoáng, ghế băng rộng, tủ đồ cá nhân an toàn và quầy nước điện giải "
    "giúp người chơi hồi phục thể lực nhanh. "
    "Khách đặt sân giờ vàng nhận ưu đãi giảm 20% phí thuê sân."
)

SAMPLE_LOCKED_FACTS = [
    "Khai trương ngày 20/12 tại SPORTY Thủ Đức",
    "Cụm 4 sân có mái che tiêu chuẩn thi đấu",
    "Ưu đãi giảm 20% phí thuê sân giờ vàng",
]

SAMPLE_TITLE = "Khai trương cụm 4 sân Pickleball tại SPORTY Thủ Đức ngày 20/12"
SAMPLE_BULLETS = [
    "SPORTY Thủ Đức đưa vào vận hành cụm 4 sân có mái che tiêu chuẩn thi đấu từ ngày 20/12.",
    "Mặt sân đệm nhiều tầng chống trượt cùng hệ thống đèn chống chói hỗ trợ chơi tối an toàn.",
    "Người chơi đặt sân khung giờ vàng tuần đầu nhận ưu đãi giảm 20% và giao lưu cộng đồng.",
]
SAMPLE_SECTION_1_BODY = (
    "Bên cạnh việc nâng cấp hạ tầng mặt sân, ban quản lý cụm sân tổ chức buổi giao lưu đánh đôi nam nữ "
    "mở rộng cho nhiều trình độ. "
    "Lịch thi đấu chia bảng linh hoạt theo trình độ thực tế để mỗi cặp đấu có nhiều lượt chạm bóng bổ ích. "
    "Các tay vợt mới lần đầu cầm vợt đều được xếp cặp hợp lý để tự tin nhập cuộc.\n\n"
    "Đội ngũ trọng tài tại chỗ luôn sẵn sàng hướng dẫn luật hai nhịp nảy và cách kiểm soát khu vực lưới "
    "an toàn trong ngày hội ra mắt. "
    "Mỗi bảng đấu bố trí khung giờ hợp lý để vận động viên nghỉ hồi sức và trao đổi kỹ thuật thả bóng mềm. "
    "Người chơi nhanh chóng làm quen với độ nảy tiêu chuẩn trên bề mặt sân mới tại SPORTY Thủ Đức. "
    "Tinh thần giao lưu cởi mở giúp cộng đồng địa phương gắn kết bền chặt hơn sau từng vòng đấu."
)
SAMPLE_SECTION_2_BODY = (
    "Người chơi có thể kiểm tra lịch trống theo từng khung giờ, chọn sân yêu thích và giữ chỗ nhanh qua "
    "hệ thống đặt sân trực tuyến của SPORTY. "
    "Mọi thông tin về chính sách giảm 20% trong khung giờ vàng đều hiển thị rõ ràng trước khi thanh toán. "
    "Lịch xác nhận được gửi tức thì về tài khoản giúp đội nhóm chủ động sắp xếp thời gian di chuyển.\n\n"
    "Khách đăng ký theo nhóm bạn hoặc câu lạc bộ còn được hỗ trợ ghép kèo giao lưu cuối tuần để duy trì "
    "thói quen vận động đều đặn. "
    "Quầy dịch vụ tại sân cung cấp sẵn bóng thi đấu chính hãng cùng nhiều mẫu vợt dùng thử. "
    "Bãi giữ xe rộng rãi ngay lối vào giúp buổi tập luyện diễn ra thuận tiện từ đầu tới cuối. "
    "Nhân viên vận hành túc trực suốt khung giờ tối để hỗ trợ mượn dụng cụ và điều chỉnh ánh sáng kịp thời."
)
SAMPLE_COURT_TIP = (
    "Nên mang giày thể thao đế bằng bám sân tốt, khởi động kỹ cổ tay và khớp gối ít nhất 10 phút trước khi "
    "ra sân để hạn chế căng cơ."
)


# ---------------------------------------------------------------------------
# Helpers: JWT, VRAM Sampler, Live DB, Cover Snapshot & EXIF Image Builder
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
            "fullName": "Hybrid Newsroom Verifier",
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


def _customer_headers() -> Dict[str, str]:
    token = _build_signed_jwt(role_id=2, role="customer", user_id=99)
    return {
        "Authorization": f"Bearer {token}",
        "x-user-role": "customer",
        "x-user-id": "99",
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


def _make_jpeg_with_exif(width: int = 1280, height: int = 720) -> bytes:
    img = Image.new("RGB", (width, height), (18, 128, 92))
    exif = Image.Exif()
    exif[0x010F] = "SPORTY-Camera-Exif-Leak-Test"
    exif[0x0131] = "SecretGPSFirmware"
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90, exif=exif.tobytes())
    return buf.getvalue()


def _db_count_article_by_id(article_id: int) -> int:
    conn = pymssql.connect(
        server=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "1433")),
        user=os.getenv("DB_USER", "sa"),
        password=os.getenv("DB_PASSWORD", "123456"),
        database="sporty_ai_db",
        timeout=10,
    )
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute("SELECT COUNT(*) AS cnt FROM dbo.SportsNewsArticles WHERE id = %s", (int(article_id),))
            return int(cur.fetchone()["cnt"])
    finally:
        conn.close()


def _apply_issue_fix_to_draft(draft: Dict[str, Any], issue: Dict[str, Any]) -> bool:
    """Mirror frontend `applyAuditIssueFix` for exact 1-click fix application."""
    field = str(issue.get("field") or "")
    exact = str(issue.get("exact_text") or "")
    rep = str(issue.get("replacement") if issue.get("replacement") is not None else "")
    if not exact:
        return False

    if field == "title" and exact in draft["title"]:
        draft["title"] = draft["title"].replace(exact, rep, 1)
        return True
    if field.startswith("summary_"):
        idx = int(field.split("_", 1)[1])
        if 0 <= idx < len(draft["summary_bullets"]) and exact in draft["summary_bullets"][idx]:
            draft["summary_bullets"][idx] = draft["summary_bullets"][idx].replace(exact, rep, 1)
            return True
    if field.startswith("section_") and field.endswith("_heading"):
        idx = int(field.split("_")[1])
        if 0 <= idx < len(draft["sections"]) and exact in draft["sections"][idx]["heading"]:
            draft["sections"][idx]["heading"] = draft["sections"][idx]["heading"].replace(exact, rep, 1)
            return True
    if field.startswith("section_") and field.endswith("_body"):
        idx = int(field.split("_")[1])
        if 0 <= idx < len(draft["sections"]) and exact in draft["sections"][idx]["body"]:
            draft["sections"][idx]["body"] = draft["sections"][idx]["body"].replace(exact, rep, 1)
            return True
    if field == "court_tip" and exact in draft["court_tip"]:
        draft["court_tip"] = draft["court_tip"].replace(exact, rep, 1)
        return True
    return False


# =============================================================================
# TEST 1: CROSS-LAYER CONTRACT AUDIT (#208 FE vs #209 BE vs API GATEWAY) + RBAC
# =============================================================================


def test_cross_layer_contract_parity_and_live_rbac():
    """Verify exact route & field contract parity across FE, API Gateway, and BE + live Admin JWT RBAC."""
    main_src = AI_MAIN_PY.read_text(encoding="utf-8")
    auditor_src = AUDITOR_PY.read_text(encoding="utf-8")
    gateway_src = GATEWAY_PROXY_TS.read_text(encoding="utf-8")
    composer_src = (NEWSROOM_DIR / "NewsroomComposerTab.jsx").read_text(encoding="utf-8")
    panel_src = (NEWSROOM_DIR / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    editor_src = (NEWSROOM_DIR / "HybridSectionEditor.jsx").read_text(encoding="utf-8")
    preview_src = (NEWSROOM_DIR / "NewsroomPreviewModal.jsx").read_text(encoding="utf-8")
    shared_src = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")

    fe_bundle = "\n".join([panel_src, composer_src, editor_src, preview_src, shared_src])

    # 1. All 5 new Hybrid endpoints + core persistence endpoints exist in BE and FE
    contract_routes = [
        ("/api/admin/news/context-sources", r'@app\.get\("/api/admin/news/context-sources"'),
        ("/api/admin/news/generate-from-prompt", r'@app\.post\("/api/admin/news/generate-from-prompt"'),
        ("/api/admin/news/audit-content", r'@app\.post\("/api/admin/news/audit-content"'),
        ("/api/admin/news/preview-cover", r'@app\.post\("/api/admin/news/preview-cover"'),
        ("/api/admin/news/upload-draft-cover", r'@app\.post\("/api/admin/news/upload-draft-cover"'),
        ("/api/admin/news/articles/manual", r'@app\.post\("/api/admin/news/articles/manual"'),
    ]
    for route_str, be_regex in contract_routes:
        assert route_str in fe_bundle, f"Frontend missing route call: {route_str}"
        assert re.search(be_regex, main_src), f"Backend main.py missing route: {be_regex}"

    # Backward-compatible /compose & PUT /articles/{article_id}
    assert re.search(r'@app\.post\("/api/admin/news/compose"', main_src)
    assert re.search(r'@app\.put\("/api/admin/news/articles/\{article_id\}"', main_src)
    assert "/api/admin/news/articles/${editingArticle.id}" in composer_src

    # 2. Exact Audit JSON schema keys match between auditor.py and newsroomShared.js / HybridSectionEditor.jsx
    for key in (
        "passed_google_standard",
        "status_label",
        "word_count",
        "keyword_stats",
        "checklist",
        "serp_preview",
        "exact_text",
        "replacement",
        "badge_label",
        "action_label",
        "optimized_draft",
    ):
        assert key in auditor_src or key in main_src, f"Backend missing contract field: {key}"
        assert key in fe_bundle, f"Frontend missing contract field: {key}"

    for chk_key in ("spelling", "eeat", "readability", "seo_keywords", "copyright"):
        assert f'"{chk_key}"' in auditor_src
        assert chk_key in shared_src
    for comp_key in ("spelling_and_facts", "news_journalism_5w1h", "google_seo_readability", "eeat_and_originality"):
        assert comp_key in auditor_src and comp_key in editor_src and comp_key in shared_src

    # 3. API Gateway proxies all /api/admin/news/* with Admin JWT + 120s timeout
    assert "path.startsWith('/api/admin/news/')" in gateway_src
    assert "requireAdminJwtMiddleware" in gateway_src
    assert "proxyTimeout: 120000" in gateway_src

    # 4. Live :5004 Admin JWT RBAC (unauth & customer -> 403; admin -> 200 on /context-sources)
    with httpx.Client(base_url=LIVE_AI_URL, timeout=20.0) as client:
        for method, path, body in (
            ("GET", "/api/admin/news/context-sources", None),
            ("POST", "/api/admin/news/audit-content", {"title": "Test", "mode": "FAST_CPU"}),
            ("POST", "/api/admin/news/preview-cover", {"title": "Test"}),
            ("POST", "/api/admin/news/generate-from-prompt", {"prompt": "Test prompt"}),
        ):
            r_unauth = client.request(method, path, json=body)
            assert r_unauth.status_code in (401, 403), f"Unauth {method} {path} returned {r_unauth.status_code}"
            r_cust = client.request(method, path, json=body, headers=_customer_headers())
            assert r_cust.status_code == 403, f"Customer {method} {path} returned {r_cust.status_code}"

        r_ctx = client.get("/api/admin/news/context-sources", headers=_admin_headers())
        assert r_ctx.status_code == 200, r_ctx.text
        ctx_data = r_ctx.json()
        assert ctx_data["success"] is True
        assert isinstance(ctx_data["events"], list)
        assert isinstance(ctx_data["topics"], list) and len(ctx_data["topics"]) >= 60
        assert ctx_data["ollama_online"] is True
        assert "default_model" in ctx_data and ctx_data["default_model"]


# =============================================================================
# TEST 2: CRITERION 1 — FAST_CPU < 30ms & 0% VRAM ON "Picklebal" + 142-WORD PARA
# =============================================================================


def test_criterion1_fast_cpu_under_30ms_zero_vram_spelling_and_142_word_split():
    """Live FAST_CPU audit detects 'Picklebal' -> 'Pickleball', splits 142-word paragraph, < 30ms, 0% VRAM."""
    para_words = len(LONG_142_WORD_PARAGRAPH.split())
    assert para_words == 142, f"Expected exact 142-word test paragraph, got {para_words}"

    payload = {
        "title": SAMPLE_TITLE,
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "summary_bullets": list(SAMPLE_BULLETS),
        "sections": [
            {"heading": "Cơ sở vật chất chuẩn thi đấu quốc tế", "body": LONG_142_WORD_PARAGRAPH},
            {"heading": "Lịch giao lưu đánh đôi mở rộng", "body": SAMPLE_SECTION_1_BODY},
            {"heading": "Hướng dẫn đặt sân trực tuyến nhận ưu đãi", "body": SAMPLE_SECTION_2_BODY},
        ],
        "court_tip": SAMPLE_COURT_TIP,
        "cta_url": "/fields?sport=pickleball",
        "locked_facts": list(SAMPLE_LOCKED_FACTS),
        "mode": "FAST_CPU",
    }

    vram_before, vram_total = _read_gpu_vram_mib()
    server_times_ms: List[float] = []
    client_times_ms: List[float] = []
    last_body: Dict[str, Any] = {}

    with httpx.Client(base_url=LIVE_AI_URL, timeout=15.0) as client:
        # Warmup call (populates 15s recent-articles TTL cache & TF-IDF corpus LRU cache)
        warm = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
        assert warm.status_code == 200, warm.text

        # 5 measured warm calls
        for _ in range(5):
            t0 = time.perf_counter()
            resp = client.post("/api/admin/news/audit-content", json=payload, headers=_admin_headers())
            client_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            assert resp.status_code == 200, resp.text
            last_body = resp.json()
            server_times_ms.append(float(last_body.get("elapsed_ms") or 0.0))
            client_times_ms.append(client_ms)

    vram_after, _ = _read_gpu_vram_mib()
    vram_delta = max(0, vram_after - vram_before)

    assert last_body["success"] is True
    assert last_body["mode"] == "FAST_CPU"
    audit = last_body["audit"]

    # 1. All 5 checklist items present with accurate status
    checklist = audit["checklist"]
    for key in ("spelling", "eeat", "readability", "seo_keywords", "copyright"):
        assert key in checklist, f"Missing checklist key: {key}"
        assert "ok" in checklist[key] and "summary" in checklist[key]
    assert checklist["spelling"]["ok"] is False
    assert checklist["readability"]["ok"] is False
    assert checklist["copyright"]["ok"] is True

    # 2. SPELLING issue for 'Picklebal' -> 'Pickleball'
    issues = audit["issues"]
    spell_hits = [
        iss for iss in issues
        if iss.get("type") == "SPELLING" and iss.get("exact_text") == "Picklebal"
    ]
    assert len(spell_hits) == 1, f"Expected exact SPELLING issue for 'Picklebal', got: {issues}"
    assert spell_hits[0]["replacement"] == "Pickleball"
    assert spell_hits[0]["severity"] == "error"
    assert spell_hits[0]["field"] == "section_0_body"
    assert audit["passed_google_standard"] is False

    # 3. READABILITY issue splitting 142-word paragraph into 2 paragraphs < 120 words each
    read_hits = [
        iss for iss in issues
        if iss.get("type") == "READABILITY" and iss.get("field") == "section_0_body"
    ]
    assert len(read_hits) >= 1, f"Expected READABILITY issue on 142-word paragraph, got: {issues}"
    rep_para = read_hits[0]["replacement"]
    assert "\n\n" in rep_para, "READABILITY replacement must split long paragraph with '\\n\\n'"
    split_parts = [p.strip() for p in rep_para.split("\n\n") if p.strip()]
    assert len(split_parts) == 2, f"Expected 2 split paragraphs, got {len(split_parts)}"
    for idx, part in enumerate(split_parts):
        wc = len(part.split())
        assert wc < 120, f"Split paragraph #{idx} still has {wc} words (must be < 120)"

    # 4. SERP preview & keyword_stats
    assert audit["serp_preview"]["title"]
    assert audit["serp_preview"]["url"].startswith("https://sporty.vn/news/")
    assert audit["serp_preview"]["description"]
    assert len(audit["keyword_stats"]["keywords"]) >= 1

    # 5. Latency < 30ms & 0% GPU VRAM allocation
    min_server_ms = min(server_times_ms)
    avg_server_ms = round(sum(server_times_ms) / len(server_times_ms), 2)
    print(
        f"\n[FAST_CPU METRICS] server_ms={server_times_ms} (min={min_server_ms}ms, avg={avg_server_ms}ms) | "
        f"client_rtt_ms={client_times_ms} | vram={vram_before}->{vram_after}/{vram_total} MiB (delta={vram_delta} MiB)"
    )
    assert avg_server_ms < 30.0, f"FAST_CPU average server latency {avg_server_ms}ms exceeded 30ms budget"
    assert min_server_ms < 30.0, f"FAST_CPU min server latency {min_server_ms}ms exceeded 30ms budget"
    assert vram_delta <= 32, f"FAST_CPU must use 0% GPU VRAM (unexpected delta {vram_delta} MiB)"


# =============================================================================
# TEST 3: CRITERION 2 — LIVE OLLAMA generate-from-prompt + AI_OPTIMIZE + VRAM < 3.5GB + 0% INTERNET
# =============================================================================


def test_criterion2_live_ollama_generate_and_ai_optimize_vram_under_3584_zero_internet(monkeypatch):
    """Live Ollama generate-from-prompt + AI_OPTIMIZE under continuous nvidia-smi VRAM check + air-gapped proof."""
    before_covers = _snapshot_covers()
    monitor = _VramMonitor(interval_s=0.25)

    # 0% external Internet proof for local auditor & Ollama endpoint
    assert_internal_only_url(str(ollama_client.base_url))
    orig_getaddrinfo = socket.getaddrinfo

    def _airgapped_getaddrinfo(host, *args, **kwargs):
        host_str = host.decode("ascii", errors="ignore") if isinstance(host, (bytes, bytearray)) else str(host)
        if host_str.lower() not in INTERNAL_ALLOWED_HOSTS:
            raise OSError(f"EXTERNAL_NETWORK_BLOCKED: {host_str}")
        return orig_getaddrinfo(host, *args, **kwargs)

    # Verify in-process FAST_CPU audit makes 0 external network calls
    monkeypatch.setattr(socket, "getaddrinfo", _airgapped_getaddrinfo)
    local_audit = audit_article_fast_cpu(
        title=SAMPLE_TITLE,
        sport_type="Pickleball",
        category="Sự kiện SPORTY",
        summary_bullets=list(SAMPLE_BULLETS),
        sections=[{"heading": "Mục 1", "body": LONG_142_WORD_PARAGRAPH}],
        court_tip=SAMPLE_COURT_TIP,
        cta_url="/fields?sport=pickleball",
        locked_facts="\n".join(SAMPLE_LOCKED_FACTS),
    )
    assert any(i["exact_text"] == "Picklebal" for i in local_audit["issues"])

    monitor.start()
    try:
        with httpx.Client(base_url=LIVE_AI_URL, timeout=110.0) as client:
            # 1. Live POST /api/admin/news/generate-from-prompt
            gen_payload = {
                "prompt": (
                    "Viết bài phóng sự thể thao chuẩn Google News về lễ khai trương cụm 4 sân Pickleball "
                    "có mái che tiêu chuẩn thi đấu tại SPORTY Thủ Đức ngày 20/12, nêu bật ưu đãi giảm 20% "
                    "giờ vàng và hoạt động giao lưu đánh đôi nam nữ."
                ),
                "sport_type": "Pickleball",
                "category": "Sự kiện SPORTY",
                "author_label": "Ban Biên Tập SPORTY",
                "locked_facts": list(SAMPLE_LOCKED_FACTS),
            }
            r_gen = client.post(
                "/api/admin/news/generate-from-prompt",
                json=gen_payload,
                headers=_admin_headers(),
            )
            assert r_gen.status_code == 200, r_gen.text
            gen_data = r_gen.json()
            assert gen_data["success"] is True
            draft = gen_data["draft"]
            gen_audit = gen_data["audit"]

            assert isinstance(draft["title"], str) and len(draft["title"].strip()) >= 12
            assert isinstance(draft["summary_bullets"], list) and len(draft["summary_bullets"]) == 3
            assert isinstance(draft["sections"], list) and len(draft["sections"]) >= 2
            assert all(s.get("heading") and s.get("body") for s in draft["sections"])
            assert isinstance(draft["court_tip"], str) and len(draft["court_tip"].strip()) >= 10
            assert str(draft["cta_url"]).startswith("/")
            assert not re.search(r"https?://", json.dumps(draft, ensure_ascii=False))

            thumb_url = str(draft["thumbnail_url"])
            assert thumb_url.startswith("/api/news/covers/") and ".webp" in thumb_url
            r_cov = client.get(thumb_url)
            assert r_cov.status_code == 200
            assert "image/webp" in r_cov.headers.get("content-type", "").lower()
            with Image.open(io.BytesIO(r_cov.content)) as im:
                assert im.size == (1200, 630)

            assert isinstance(gen_audit, dict)
            assert "score" in gen_audit and "checklist" in gen_audit and "serp_preview" in gen_audit

            # 2. Live POST /api/admin/news/audit-content (mode="AI_OPTIMIZE")
            opt_payload = {
                "title": SAMPLE_TITLE,
                "sport_type": "Pickleball",
                "category": "Sự kiện SPORTY",
                "summary_bullets": list(SAMPLE_BULLETS),
                "sections": [
                    {"heading": "Cơ sở vật chất chuẩn thi đấu quốc tế", "body": LONG_142_WORD_PARAGRAPH},
                    {"heading": "Lịch giao lưu đánh đôi mở rộng", "body": SAMPLE_SECTION_1_BODY},
                    {"heading": "Hướng dẫn đặt sân trực tuyến nhận ưu đãi", "body": SAMPLE_SECTION_2_BODY},
                ],
                "court_tip": SAMPLE_COURT_TIP,
                "cta_url": "/fields?sport=pickleball",
                "locked_facts": list(SAMPLE_LOCKED_FACTS),
                "mode": "AI_OPTIMIZE",
            }
            r_opt = client.post(
                "/api/admin/news/audit-content",
                json=opt_payload,
                headers=_admin_headers(),
            )
            assert r_opt.status_code == 200, r_opt.text
            opt_data = r_opt.json()
            assert opt_data["success"] is True
            assert opt_data["mode"] == "AI_OPTIMIZE"
            opt_draft = opt_data["optimized_draft"]
            opt_audit = opt_data["audit"]

            opt_all_text = json.dumps(opt_draft, ensure_ascii=False)
            assert "Picklebal " not in opt_all_text and "Picklebal," not in opt_all_text
            assert "Pickleball" in opt_all_text
            for sec in opt_draft["sections"]:
                for p in [x.strip() for x in str(sec.get("body") or "").split("\n\n") if x.strip()]:
                    assert len(p.split()) <= 120, f"Optimized paragraph still > 120 words ({len(p.split())})"
            assert opt_audit["score"] >= 85, f"Expected AI_OPTIMIZE score >= 85, got {opt_audit['score']}"
            assert opt_audit["passed_google_standard"] is True
            assert opt_audit["checklist"]["spelling"]["ok"] is True
            assert opt_audit["checklist"]["copyright"]["ok"] is True
    finally:
        peak_vram_mb, total_vram_mb = monitor.stop()
        removed = _cleanup_new_covers(before_covers)

    print(
        f"\n[LIVE OLLAMA + AI_OPTIMIZE] generate_model={draft.get('ai_model_used')} "
        f"(fallback={draft.get('used_fallback')}) | ai_opt_used_ollama={opt_data.get('used_ollama')} "
        f"opt_score={opt_audit['score']}/100 | peak_vram={peak_vram_mb}/{total_vram_mb} MiB "
        f"(samples={len(monitor.samples)}, cleaned_covers={removed})"
    )
    assert peak_vram_mb < VRAM_BUDGET_MIB, (
        f"Live VRAM peak {peak_vram_mb} MiB exceeded {VRAM_BUDGET_MIB} MiB (< 3.5GB) limit!"
    )


# =============================================================================
# TEST 4: CRITERION 3 — 1-CLICK FIX -> RE-AUDIT >= 90 -> PUBLISH -> PUBLIC API -> CLEANUP
# =============================================================================


def test_criterion3_fix_reaudit_ge90_publish_public_feed_and_spotless_cleanup():
    """Apply 1-click fixes -> Re-audit >= 90 -> Preview/Upload Cover -> Publish -> Verify Public API -> Cleanup."""
    before_covers = _snapshot_covers()
    created_article_id: Optional[int] = None

    working_draft: Dict[str, Any] = {
        "title": SAMPLE_TITLE,
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "summary_bullets": list(SAMPLE_BULLETS),
        "sections": [
            {"heading": "Cơ sở vật chất chuẩn thi đấu quốc tế", "body": LONG_142_WORD_PARAGRAPH},
            {"heading": "Lịch giao lưu đánh đôi mở rộng", "body": SAMPLE_SECTION_1_BODY},
            {"heading": "Hướng dẫn đặt sân trực tuyến nhận ưu đãi", "body": SAMPLE_SECTION_2_BODY},
        ],
        "court_tip": SAMPLE_COURT_TIP,
        "cta_label": "Đặt sân Pickleball SPORTY Thủ Đức",
        "cta_url": "/fields?branch=thu-duc&sport=pickleball",
        "locked_facts": list(SAMPLE_LOCKED_FACTS),
    }

    try:
        with httpx.Client(base_url=LIVE_AI_URL, timeout=30.0) as client:
            # 1. Initial audit detects SPELLING & READABILITY issues
            r_init = client.post(
                "/api/admin/news/audit-content",
                json={**working_draft, "mode": "FAST_CPU"},
                headers=_admin_headers(),
            )
            assert r_init.status_code == 200, r_init.text
            init_audit = r_init.json()["audit"]
            assert init_audit["passed_google_standard"] is False

            # Apply spelling first, then readability (mirroring user clicking 1-click inline pills)
            spell_issues = [i for i in init_audit["issues"] if i["type"] == "SPELLING"]
            assert len(spell_issues) >= 1
            for iss in spell_issues:
                assert _apply_issue_fix_to_draft(working_draft, iss) is True

            # Re-audit so READABILITY exact_text matches post-spelling body, then click "Tự ngắt đoạn"
            r_mid = client.post(
                "/api/admin/news/audit-content",
                json={**working_draft, "mode": "FAST_CPU"},
                headers=_admin_headers(),
            )
            assert r_mid.status_code == 200
            mid_audit = r_mid.json()["audit"]
            read_issues = [i for i in mid_audit["issues"] if i["type"] == "READABILITY"]
            assert len(read_issues) >= 1
            for iss in read_issues:
                assert _apply_issue_fix_to_draft(working_draft, iss) is True

            # 2. Re-audit after applying both 1-click fixes -> score >= 90 & passed_google_standard == True
            r_after = client.post(
                "/api/admin/news/audit-content",
                json={**working_draft, "mode": "FAST_CPU"},
                headers=_admin_headers(),
            )
            assert r_after.status_code == 200, r_after.text
            after_audit = r_after.json()["audit"]
            assert after_audit["score"] >= 90, f"Expected score >= 90 after fixes, got {after_audit}"
            assert after_audit["passed_google_standard"] is True
            assert after_audit["status_label"] == "ĐẠT TIÊU CHUẨN GOOGLE NEWS"
            assert after_audit["checklist"]["spelling"]["ok"] is True
            assert after_audit["checklist"]["readability"]["ok"] is True
            assert after_audit["checklist"]["copyright"]["ok"] is True
            assert [i for i in after_audit["issues"] if i["severity"] == "error"] == []

            # 3. Preview Cover (1200x630 WebP) & Upload Draft Cover (anti-SVG 400 + EXIF-stripped WebP)
            r_prev = client.post(
                "/api/admin/news/preview-cover",
                json={
                    "title": working_draft["title"],
                    "sport_type": working_draft["sport_type"],
                    "category": working_draft["category"],
                    "cover_template": "tournament_gold",
                },
                headers=_admin_headers(),
            )
            assert r_prev.status_code == 200, r_prev.text
            prev_data = r_prev.json()
            assert prev_data["cover_template"] == "tournament_gold"
            assert prev_data["width"] == 1200 and prev_data["height"] == 630
            assert str(prev_data["thumbnail_url"]).startswith("/api/news/covers/")

            # Spoofed SVG rejected with HTTP 400
            r_svg = client.post(
                "/api/admin/news/upload-draft-cover",
                files={"file": ("evil.png", b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "image/png")},
                data={"title": working_draft["title"]},
                headers=_admin_headers(),
            )
            assert r_svg.status_code == 400, f"Expected 400 for spoofed SVG, got {r_svg.status_code}"

            # Valid EXIF JPEG -> EXIF-stripped 1200x630 WebP
            r_up = client.post(
                "/api/admin/news/upload-draft-cover",
                files={"file": ("court.jpg", _make_jpeg_with_exif(), "image/jpeg")},
                data={"title": working_draft["title"]},
                headers=_admin_headers(),
            )
            assert r_up.status_code == 200, r_up.text
            up_data = r_up.json()
            assert up_data["cover_template"] == "custom_upload"
            assert up_data["width"] == 1200 and up_data["height"] == 630
            uploaded_thumb = str(up_data["thumbnail_url"])
            assert uploaded_thumb.startswith("/api/news/covers/") and ".webp" in uploaded_thumb

            r_img_check = client.get(uploaded_thumb)
            assert r_img_check.status_code == 200
            assert "image/webp" in r_img_check.headers.get("content-type", "").lower()
            assert b"SPORTY-Camera-Exif-Leak-Test" not in r_img_check.content
            with Image.open(io.BytesIO(r_img_check.content)) as im:
                assert im.size == (1200, 630)
                assert len(im.getexif()) == 0

            # 4. Publish PUBLISHED via POST /api/admin/news/articles/manual
            pub_payload = {
                "title": working_draft["title"],
                "sport_type": working_draft["sport_type"],
                "category": working_draft["category"],
                "author_label": "Ban Biên Tập SPORTY",
                "summary_bullets": working_draft["summary_bullets"],
                "sections": working_draft["sections"],
                "court_tip": working_draft["court_tip"],
                "cta_label": working_draft["cta_label"],
                "cta_url": working_draft["cta_url"],
                "fact_brief": working_draft["locked_facts"],
                "thumbnail_url": prev_data["thumbnail_url"],
                "cover_template": "tournament_gold",
                "quality_score": after_audit["score"],
                "origin_type": "ADMIN_MANUAL",
                "publish_action": "PUBLISH_NOW",
            }
            r_pub = client.post(
                "/api/admin/news/articles/manual",
                json=pub_payload,
                headers=_admin_headers(),
            )
            assert r_pub.status_code == 200, r_pub.text
            pub_art = r_pub.json()["article"]
            created_article_id = int(pub_art["id"])
            slug = str(pub_art["slug"])
            assert pub_art["status"] == "PUBLISHED"
            assert pub_art.get("source_url") is None
            assert pub_art["thumbnail_url"] == prev_data["thumbnail_url"]

            # 5. Public GET /api/news & GET /api/news/{slug}
            r_feed = client.get("/api/news", params={"sport": "Pickleball", "limit": 20})
            assert r_feed.status_code == 200, r_feed.text
            feed_items = r_feed.json().get("items") or r_feed.json().get("articles") or []
            matched_feed = [a for a in feed_items if a.get("slug") == slug]
            assert len(matched_feed) == 1, f"Published article slug={slug} not found in public /api/news"
            assert matched_feed[0].get("source_url") is None

            r_detail = client.get(f"/api/news/{slug}")
            assert r_detail.status_code == 200, r_detail.text
            detail = r_detail.json().get("article") or r_detail.json()
            assert detail["title"] == working_draft["title"]
            assert detail.get("source_url") is None
            assert len(detail["summary_bullets"]) == 3
            assert "Pickleball" in detail["digest_content"]
            assert "Picklebal " not in detail["digest_content"]
            assert detail["court_tip"] == SAMPLE_COURT_TIP

            r_pub_cov = client.get(detail["thumbnail_url"])
            assert r_pub_cov.status_code == 200
            assert "image/webp" in r_pub_cov.headers.get("content-type", "").lower()

            print(
                f"\n[CRITERION 3 E2E] init_score={init_audit['score']} -> post_fix_score={after_audit['score']}/100 "
                f"({after_audit['status_label']}) | published id={created_article_id} slug={slug}"
            )
    finally:
        # Spotless teardown: delete test DB row & unlink all temp preview/draft covers
        if created_article_id is not None:
            with httpx.Client(base_url=LIVE_AI_URL, timeout=15.0) as cleanup_client:
                r_del = cleanup_client.delete(
                    f"/api/admin/news/articles/{created_article_id}",
                    headers=_admin_headers(),
                )
                assert r_del.status_code == 200, f"Cleanup DELETE failed: {r_del.text}"
            assert _db_count_article_by_id(created_article_id) == 0, "Test article still exists in live DB!"
        _cleanup_new_covers(before_covers)
        assert _snapshot_covers() == before_covers, "Temp cover files leaked in data/news_covers/!"


# =============================================================================
# TEST 5: CRITERION 4 — UNIFIED HYBRID UI STRUCTURE & VIETNAMESE TYPOGRAPHY
# =============================================================================


def test_criterion4_unified_hybrid_ui_structure_portals_and_vi_typography():
    """Verify Hybrid Workspace UI structure, Portal z-[9999] modals, and 0 check-vi-typography.mjs violations."""
    panel_src = (NEWSROOM_DIR / "AdminSportsNewsPanel.jsx").read_text(encoding="utf-8")
    composer_src = (NEWSROOM_DIR / "NewsroomComposerTab.jsx").read_text(encoding="utf-8")
    editor_src = (NEWSROOM_DIR / "HybridSectionEditor.jsx").read_text(encoding="utf-8")
    shared_src = (NEWSROOM_DIR / "newsroomShared.js").read_text(encoding="utf-8")
    preview_src = (NEWSROOM_DIR / "NewsroomPreviewModal.jsx").read_text(encoding="utf-8")
    articles_src = (NEWSROOM_DIR / "NewsroomArticlesTab.jsx").read_text(encoding="utf-8")

    # 1. AdminSportsNewsPanel: Zen Minimalist header + status pills + exact 3 underline tabs + editingArticle
    assert "Tòa soạn SPORTY" in panel_src
    assert "Soạn Thảo &amp; Sáng Tác AI" in panel_src or "Soạn Thảo & Sáng Tác AI" in panel_src
    assert "Tòa soạn SPORTY • Soạn thảo &amp; Trợ lý AI" in panel_src or "Tòa soạn SPORTY • Soạn thảo & Trợ lý AI" in panel_src
    assert "sporty-vi-heading" in panel_src
    assert "Đang hiển thị" in panel_src
    assert "Lượt đọc" in panel_src
    assert "Cần duyệt" in panel_src
    assert "✍️ Soạn thảo" in panel_src
    assert "📚 Bài viết (" in panel_src
    assert "⚙️ Cài đặt" in panel_src
    assert "editingArticle" in panel_src

    # 2. NewsroomComposerTab: Zen Prompt AI box, DB fact-lock Portal z-[9999], 450ms debounce, 3 right cards
    assert "xl:grid-cols-12" in composer_src
    assert "Bạn muốn AI viết về chủ đề gì?" in composer_src
    assert "AI sinh bản thảo (Ollama)" in composer_src
    assert "Dữ liệu DB:" in composer_src
    assert "createPortal(" in composer_src and "document.body" in composer_src and "z-[9999]" in composer_src
    assert "450" in composer_src
    assert "Tóm tắt (Sapo / Meta Description)" in composer_src
    assert "ẢNH BÌA BÀI BÁO (16:9)" in composer_src
    assert "Chọn mẫu bìa" in composer_src
    assert "KIỂM ĐỊNH GOOGLE NEWS" in composer_src
    assert "AI Tự động tối ưu" in composer_src
    assert "XUẤT BẢN" in composer_src
    assert "DUYỆT &amp; ĐĂNG BÀI" in composer_src or "DUYỆT & ĐĂNG BÀI" in composer_src
    assert "STEP 1" not in composer_src and "STEP 2" not in composer_src and "STEP 3" not in composer_src

    # 3. HybridSectionEditor: native <textarea> Telex/VNI safety + Zen soft inline error strips + 1-click fixes
    assert "<textarea" in editor_src
    assert "decoration-wavy" in shared_src or "decoration-wavy" in editor_src
    assert "border-amber-400" in editor_src
    assert "ZenInlineIssueStrip" in editor_src
    assert "InlineFixPill" in editor_src
    assert "Sửa nhanh" in editor_src
    assert "Tự ngắt" in editor_src

    # 4. NewsroomPreviewModal: createPortal(..., document.body) + z-[9999] + 2 tabs (Google SERP & SPORTY Magazine)
    assert "createPortal(" in preview_src
    assert "document.body" in preview_src
    assert "z-[9999]" in preview_src
    assert "Mô phỏng Google SERP" in preview_src
    assert "Giao diện Tạp chí SPORTY" in preview_src

    # 5. NewsroomArticlesTab: loads into Tab 1 workspace AND keeps cover modal
    assert "onEditInWorkspace" in articles_src and "Biên tập" in articles_src
    assert "Đổi bìa" in articles_src

    # 6. Zero raw dangerouslySetInnerHTML across all Newsroom files
    for p in NEWSROOM_DIR.glob("*.js*"):
        assert "dangerouslySetInnerHTML" not in p.read_text(encoding="utf-8"), (
            f"Forbidden dangerouslySetInnerHTML in {p.name}"
        )

    # 7. Run Vietnamese typography guard script -> 0 violations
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
# TEST 6: CRITERION 5 — py_compile ALL 4-ai-service/app/**/*.py + THIS TEST FILE
# =============================================================================


def test_criterion5_py_compile_all_ai_service_app_and_test_file():
    """Compile every .py file under services/4-ai-service/app/ and this test file asserting 0 syntax errors."""
    py_files = sorted(
        p for p in AI_APP_DIR.rglob("*.py") if "__pycache__" not in p.parts
    )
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
