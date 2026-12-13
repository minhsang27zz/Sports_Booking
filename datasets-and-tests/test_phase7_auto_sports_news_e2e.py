"""
=============================================================================
SPORTY AUTONOMOUS AI NEWSROOM v2.0 — GIAI ĐOẠN 5 FINAL SIGN-OFF E2E SUITE (E2E-1..E2E-7)
File: datasets-and-tests/test_phase7_auto_sports_news_e2e.py

Zero legacy RSS tests. Covers all 7 final sign-off scenarios with 100% clean teardown:
  - E2E-1: Whole-monorepo static zero-copyright scan (16 forbidden strings incl. `sggp` = 0 matches)
  - E2E-2: Live MSSQL `sporty_ai_db` 3-CHECK copyright lock rolled-back probes + SeenHashes dropped
  - E2E-3: Live `:5004` `ADMIN_MANUAL` + EXIF-stripped 1200x630 WebP upload + `rerender-cover` (?v= 200)
  - E2E-4: `SCHEDULED -> PUBLISHED` (VN UTC+7), `expires_at -> ARCHIVED`, `ROLLING_ARCHIVE` (cap=40
           protecting `is_pinned=1`), `ARCHIVED` permalink 200 vs `HIDDEN` 404, `auto_publish_enabled=0`
  - E2E-5: `linked_entity_ref` closed/expired CTA (`is_entity_active==False`) + `SportsNewsDetail.jsx`
           `attributionTracker` (`AI_NEWSROOM` / `SPORTS_NEWS`)
  - E2E-6: LIVE 3-Article Sequential Local Ollama (`sporty-editorial-writer:latest`) + 3 distinct Pillow
           WebP templates + CONCURRENT Live Booking Chatbot (`POST :5004/api/ai/chat`) + continuous
           `nvidia-smi` VRAM stress monitoring (`peak_vram_mb < 3584 MiB`)
  - E2E-7: Live `GET http://127.0.0.1:5004/api/news`: >= 5 articles covering all 5 sports, 100%
           `source_url == None`, 100% local `.webp` HTTP 200 `image/webp`, and accent-insensitive `?q=`.
=============================================================================
"""

from __future__ import annotations

import asyncio
import base64
import datetime
import hashlib
import hmac
import io
import json
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock

import httpx
import pymssql
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
AI_REQUIREMENTS = AI_SERVICE_DIR / "requirements.txt"
LIVE_COVERS_DIR = AI_SERVICE_DIR / "data" / "news_covers"
FRONTEND_DIR = REPO_ROOT / "frontend"
FRONTEND_SRC = FRONTEND_DIR / "src"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.extensions.internal_event_harvester as harvester_mod
import app.extensions.local_article_generator as generator_mod
import app.extensions.news_cover_renderer as cover_mod
import app.main as main_mod
from app.extensions.internal_event_harvester import CLOSED_EVENT_CTA_LABEL
from app.extensions.local_article_generator import compute_semantic_fingerprint
from app.extensions.sports_news_engine import (
    SportsNewsEngine,
    _fmt_dt_db,
    now_vn_naive,
)

LIVE_AI_URL = os.getenv("SPORTY_AI_URL", "http://127.0.0.1:5004").rstrip("/")
CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
SELF_CREATED_ORIGINS = (
    "ADMIN_MANUAL",
    "AI_EVENT",
    "AI_TOPIC",
    "AI_COMMUNITY_DIGEST",
    "AI_EVENT_BRIEF",
)

FORBIDDEN_16_TERMS = (
    "feedparser",
    "trafilatura",
    "BeautifulSoup",
    "DIRECT_RSS_FEEDS",
    "GOOGLE_NEWS_RSS",
    "news.google.com",
    "batchexecute",
    "RSS_ONLY",
    "REPLACE_PREVIOUS_BATCH",
    "vnexpress",
    "tuoitre",
    "dantri",
    "thanhnien",
    "vietnamnet",
    "bongdaplus",
    "sggp",
    "Đọc bài gốc",
)
FORBIDDEN_16_RE = re.compile(
    "|".join(re.escape(term) for term in FORBIDDEN_16_TERMS),
    re.IGNORECASE,
)


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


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
            "fullName": "Phase7 SignOff",
            "exp": int(time.time()) + 1800,
        }
    )
    sig = hmac.new(
        main_mod.JWT_SECRET.encode("utf-8"),
        f"{header}.{payload}".encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{header}.{payload}.{base64.urlsafe_b64encode(sig).decode('ascii').rstrip('=')}"


def _make_jpeg_with_exif_bytes(width: int = 1280, height: int = 720) -> bytes:
    img = Image.new("RGB", (width, height), (20, 118, 88))
    exif = Image.Exif()
    exif[0x010F] = "CAMERA_SECRET_BRAND"
    exif[0x013B] = "Private Photographer 0909123456"
    exif[0x010E] = "Private GPS Tag"
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90, exif=exif.tobytes())
    raw = buf.getvalue()
    with Image.open(io.BytesIO(raw)) as probe:
        assert probe.info.get("exif"), "Test JPEG must embed EXIF before upload"
    return raw


def _query_gpu_vram_used_mib() -> Optional[int]:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=5,
        ).strip()
        return int(out.splitlines()[0].strip())
    except Exception:
        return None


def _cover_filename_from_url(url: Optional[str]) -> Optional[str]:
    if not url:
        return None
    clean = str(url).split("?", 1)[0].strip()
    if not clean.startswith("/api/news/covers/"):
        return None
    return clean.rsplit("/", 1)[-1] or None


def _insert_iso_article(engine: SportsNewsEngine, slug: str, **overrides: Any) -> Dict[str, Any]:
    now_dt = now_vn_naive()
    sp = str(overrides.get("sport_type") or "Bóng đá")
    rec: Dict[str, Any] = {
        "slug": slug,
        "sport_type": sp,
        "category": "Cẩm nang kỹ thuật",
        "title": f"Cẩm nang {sp} SPORTY ({slug})",
        "summary_bullets": [
            f"Ý chính 1 hướng dẫn kỹ thuật {sp} phong trào tại SPORTY.",
            f"Ý chính 2 kiểm soát thể lực và bước di chuyển trên sân {sp}.",
            "Ý chính 3 khởi động động và giãn cơ sau trận đúng chuẩn.",
        ],
        "digest_content": f"Bài viết nội bộ SPORTY về kỹ thuật và chiến thuật {sp}.",
        "sections": [
            {"heading": f"Nguyên tắc nền tảng {sp}", "body": "Giữ tư thế cân bằng và quan sát tình huống sớm."},
            {"heading": "Duy trì thể lực cuối tuần", "body": "Bù nước điện giải đều đặn giữa các hiệp thi đấu."},
        ],
        "court_tip": f"Khởi động kỹ khớp cổ chân và vai trước trận {sp}.",
        "thumbnail_url": "/api/news/covers/placeholder.webp?v=1",
        "cover_template": "split_magazine",
        "source_name": "Ban Biên Tập SPORTY",
        "author_label": "Ban Biên Tập SPORTY",
        "reading_time_min": 2,
        "is_pinned": False,
        "status": "PUBLISHED",
        "published_at": now_dt,
        "origin_type": "AI_TOPIC",
        "publish_mode": "AUTO",
        "quality_score": 95,
        "cta_url": "/fields",
        "cta_label": f"Đặt sân {sp} SPORTY",
        "is_manual": False,
    }
    rec.update(overrides)
    return engine._insert_article_record(rec)


# =============================================================================
# E2E-1: WHOLE-MONOREPO STATIC ZERO-COPYRIGHT SCAN (ALL 16 FORBIDDEN STRINGS)
# =============================================================================


def test_e2e_1_whole_monorepo_zero_copyright_scan():
    """E2E-1: Scan requirements.txt, all 4-ai-service/app/**, and all frontend News UI files for 0 matches across 16 forbidden strings."""
    scan_targets: List[Path] = [AI_REQUIREMENTS]
    for p in sorted(AI_APP_DIR.rglob("*")):
        if p.is_file() and "__pycache__" not in p.parts and p.suffix.lower() in {".py", ".txt", ".json", ".yml", ".yaml"}:
            scan_targets.append(p)

    frontend_news = [
        FRONTEND_SRC / "components" / "Admin" / "AdminSportsNewsPanel.jsx",
        FRONTEND_SRC / "components" / "SportsNewsHomeSection.jsx",
        FRONTEND_SRC / "pages" / "SportsNewsHub.jsx",
        FRONTEND_SRC / "pages" / "SportsNewsDetail.jsx",
    ]
    newsroom_dir = FRONTEND_SRC / "components" / "Admin" / "Newsroom"
    assert newsroom_dir.is_dir()
    for p in sorted(newsroom_dir.rglob("*")):
        if p.is_file() and p.suffix.lower() in {".js", ".jsx", ".ts", ".tsx"}:
            frontend_news.append(p)
    scan_targets.extend(frontend_news)

    violations: List[str] = []
    for path in scan_targets:
        assert path.is_file(), f"Missing target file: {path}"
        text = path.read_text(encoding="utf-8", errors="ignore")
        rel = path.relative_to(REPO_ROOT).as_posix()
        for line_no, line in enumerate(text.splitlines(), start=1):
            m = FORBIDDEN_16_RE.search(line)
            if m:
                violations.append(f"{rel}:{line_no}: forbidden {m.group(0)!r}")

    assert violations == [], "Zero-copyright scan failed:\n" + "\n".join(violations)
    req_low = AI_REQUIREMENTS.read_text(encoding="utf-8").lower()
    assert "beautifulsoup4" not in req_low and "bs4" not in req_low
    harvester_src = (AI_APP_DIR / "extensions" / "internal_event_harvester.py").read_text(encoding="utf-8")
    assert "weather_service" not in harvester_src


# =============================================================================
# E2E-2: LIVE MSSQL `sporty_ai_db` 3-CHECK COPYRIGHT LOCK (ROLLBACK PROBES)
# =============================================================================


def test_e2e_2_live_mssql_3_check_copyright_lock_rollback():
    """E2E-2: Verify 0 RSS/external rows, SeenHashes dropped, and all 3 CHECK constraints block violations in live MSSQL."""
    bad_cnt = _db_query(
        """
        SELECT COUNT(*) AS cnt
        FROM dbo.SportsNewsArticles
        WHERE origin_type IS NULL
           OR origin_type NOT IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
           OR source_url IS NOT NULL
           OR (thumbnail_url IS NOT NULL AND (thumbnail_url LIKE 'http://%' OR thumbnail_url LIKE 'https://%' OR thumbnail_url LIKE '//%'))
        """
    )[0]["cnt"]
    assert int(bad_cnt) == 0

    seen_hashes = _db_query("SELECT OBJECT_ID(N'dbo.SportsNewsSeenHashes', N'U') AS obj_id")[0]["obj_id"]
    assert seen_hashes is None

    rows = _db_query(
        """
        SELECT name, is_disabled
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
        """
    )
    active_cks = {r["name"] for r in rows if int(r["is_disabled"]) == 0}
    for ck_name in (
        "CK_SportsNews_SelfCreatedOrigin",
        "CK_SportsNews_NoExternalSourceUrl",
        "CK_SportsNews_NoExternalImageHotlink",
    ):
        assert ck_name in active_cks, f"Missing active CHECK constraint {ck_name}"

    probes = [
        (
            "CK_SportsNews_SelfCreatedOrigin",
            ("e2e2-probe-origin", "Bóng đá", "Cẩm nang kỹ thuật", "Probe", "[]", "Body", "Ban Biên Tập SPORTY", None, None, "RSS_SYNC", "DRAFT"),
        ),
        (
            "CK_SportsNews_NoExternalSourceUrl",
            ("e2e2-probe-src", "Bóng đá", "Cẩm nang kỹ thuật", "Probe", "[]", "Body", "Ban Biên Tập SPORTY", "https://tuoitre.vn/the-thao.htm", None, "AI_TOPIC", "DRAFT"),
        ),
        (
            "CK_SportsNews_NoExternalImageHotlink",
            ("e2e2-probe-img", "Bóng đá", "Cẩm nang kỹ thuật", "Probe", "[]", "Body", "Ban Biên Tập SPORTY", None, "https://cdn.baongoai.vn/anh.jpg", "AI_TOPIC", "DRAFT"),
        ),
    ]
    conn = _db_connect()
    try:
        for ck_name, params in probes:
            blocked = False
            err_text = ""
            with conn.cursor() as cur:
                try:
                    cur.execute(
                        """
                        INSERT INTO dbo.SportsNewsArticles (
                            slug, sport_type, category, title, summary_bullets_json, digest_content,
                            source_name, source_url, thumbnail_url, origin_type, status, published_at
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, SYSDATETIME())
                        """,
                        params,
                    )
                    conn.rollback()
                except Exception as exc:
                    blocked = True
                    err_text = str(exc)
                    conn.rollback()
            assert blocked is True, f"{ck_name} failed to block illegal INSERT"
            assert ck_name in err_text or "547" in err_text or "CHECK" in err_text.upper()
    finally:
        conn.close()


# =============================================================================
# E2E-3: LIVE `:5004` `ADMIN_MANUAL` + EXIF UPLOAD + `rerender-cover` (?v= 200)
# =============================================================================


def test_e2e_3_live_admin_manual_exif_upload_and_rerender_cover():
    """E2E-3: Live :5004 ADMIN_MANUAL create + EXIF-stripped upload-cover + rerender-cover across templates w/ clean teardown."""
    admin_h = {"Authorization": f"Bearer {_build_signed_jwt(role_id=1, role='admin', user_id=1)}"}
    tag = f"e2e3{int(time.time()) % 100000}"
    title = f"Cẩm Nang Tự Viết Cầu Lông SPORTY ({tag})"
    bullets = [
        f"Ý 1 nguyên văn biên tập viên SPORTY ({tag}).",
        "Ý 2 bảo toàn 100% nội dung thủ công không qua AI.",
        "Ý 3 giữ cổ tay thả lỏng và bước chân linh hoạt.",
    ]
    sections = [
        {"heading": "Kiểm soát lưới chủ động", "body": f"Nội dung nguyên văn 1 ({tag}) tạo trực tiếp qua CMS thủ công."},
        {"heading": "Bọc lót phòng thủ đôi", "body": f"Nội dung nguyên văn 2 ({tag}) không có bất kỳ link báo ngoài nào."},
    ]
    tip = f"Mẹo ra sân ({tag}): xoay kỹ cổ tay 5 phút trước giờ đánh."

    created_id: Optional[int] = None
    created_files: set[str] = set()

    with httpx.Client(timeout=20.0) as hc:
        try:
            r_create = hc.post(
                f"{LIVE_AI_URL}/api/admin/news/articles/manual",
                headers=admin_h,
                json={
                    "title": title,
                    "sport_type": "Cầu lông",
                    "category": "Cẩm nang kỹ thuật",
                    "author_label": "Ban Biên Tập SPORTY",
                    "summary_bullets": bullets,
                    "sections": sections,
                    "court_tip": tip,
                    "cta_label": "Đặt sân Cầu lông SPORTY",
                    "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
                    "cover_template": "minimal_court",
                    "publish_action": "PUBLISH_NOW",
                },
            )
            assert r_create.status_code == 200, r_create.text
            art = r_create.json()["article"]
            created_id = int(art["id"])
            slug = art["slug"]
            f0 = _cover_filename_from_url(art.get("thumbnail_url"))
            if f0:
                created_files.add(f0)

            assert art["origin_type"] == "ADMIN_MANUAL"
            assert art["status"] == "PUBLISHED"
            assert art.get("source_url") is None
            assert art.get("ai_model_used") is None
            assert art["title"] == title
            assert art["summary_bullets"] == bullets
            assert art["sections"] == sections
            assert art["court_tip"] == tip

            # 1. EXIF-laden JPEG -> 1200x630 WebP with 0 EXIF bytes
            r_up = hc.post(
                f"{LIVE_AI_URL}/api/admin/news/articles/{created_id}/upload-cover",
                headers=admin_h,
                files={"file": ("real_court.jpg", _make_jpeg_with_exif_bytes(), "image/jpeg")},
            )
            assert r_up.status_code == 200, r_up.text
            up_url = r_up.json()["thumbnail_url"]
            assert r_up.json()["cover_template"] == "custom_upload"
            f_up = _cover_filename_from_url(up_url)
            if f_up:
                created_files.add(f_up)

            r_img = hc.get(f"{LIVE_AI_URL}{up_url}")
            assert r_img.status_code == 200
            assert r_img.headers.get("content-type", "").startswith("image/webp")
            assert b"CAMERA_SECRET_BRAND" not in r_img.content
            with Image.open(io.BytesIO(r_img.content)) as im:
                assert im.format == "WEBP"
                assert im.size == (1200, 630)
                assert not im.info.get("exif") and len(im.getexif()) == 0

            # 2. 1-click rerender-cover across multiple templates -> ?v=... returns HTTP 200 image/webp
            for tpl in ("tournament_gold", "stat_spotlight"):
                r_re = hc.post(
                    f"{LIVE_AI_URL}/api/admin/news/articles/{created_id}/rerender-cover",
                    headers=admin_h,
                    json={"cover_template": tpl},
                )
                assert r_re.status_code == 200, r_re.text
                re_art = r_re.json()["article"]
                assert re_art["cover_template"] == tpl
                re_url = re_art["thumbnail_url"]
                assert ".webp?v=" in re_url
                f_re = _cover_filename_from_url(re_url)
                if f_re:
                    created_files.add(f_re)
                r_re_img = hc.get(f"{LIVE_AI_URL}{re_url}")
                assert r_re_img.status_code == 200
                assert r_re_img.headers.get("content-type", "").startswith("image/webp")

            # Verify public visibility
            assert hc.get(f"{LIVE_AI_URL}/api/news/{slug}").status_code == 200
        finally:
            if created_id is not None:
                try:
                    hc.delete(f"{LIVE_AI_URL}/api/admin/news/articles/{created_id}", headers=admin_h)
                except Exception:
                    pass
            for fname in created_files:
                fpath = LIVE_COVERS_DIR / fname
                try:
                    if fpath.is_file():
                        fpath.unlink()
                except Exception:
                    pass


# =============================================================================
# E2E-4: LIFECYCLE VN UTC+7, ROLLING_ARCHIVE (40), PERMALINK & AUTO_PUBLISH=0
# =============================================================================


def test_e2e_4_lifecycle_vn_tz_rolling_archive_permalink_and_auto_publish_toggle(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    """E2E-4: SCHEDULED->PUBLISHED (VN UTC+7), expires_at->ARCHIVED, ROLLING_ARCHIVE(40) w/ pin, ARCHIVED 200 vs HIDDEN 404, auto_publish=0."""
    cdir = tmp_path / "news_covers"
    bdir = tmp_path / "editorial_backdrops"
    cdir.mkdir(parents=True, exist_ok=True)
    bdir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cover_mod, "NEWS_COVERS_DIR", cdir)
    monkeypatch.setattr(cover_mod, "EDITORIAL_BACKDROPS_DIR", bdir)

    engine = SportsNewsEngine(sqlite_path=tmp_path / "e2e4_lifecycle.db", force_sqlite=True)
    engine.ensure_schema_migrations()
    monkeypatch.setattr(main_mod, "sports_news_engine", engine)
    admin_h = {"Authorization": f"Bearer {_build_signed_jwt(role_id=1, role='admin', user_id=1)}"}
    client = TestClient(main_mod.app)

    # 1. SCHEDULED -> PUBLISHED in VN UTC+7
    now_dt = now_vn_naive()
    sched_art = _insert_iso_article(
        engine,
        "e2e4-scheduled-vn",
        status="SCHEDULED",
        scheduled_publish_at=now_dt + datetime.timedelta(minutes=25),
    )
    assert client.get(f"/api/news/{sched_art['slug']}").status_code == 404

    sconn = engine._get_sqlite_conn()
    try:
        sconn.execute(
            "UPDATE SportsNewsArticles SET scheduled_publish_at = ? WHERE id = ?",
            (_fmt_dt_db(now_dt - datetime.timedelta(minutes=1)), sched_art["id"]),
        )
        sconn.commit()
    finally:
        sconn.close()

    sw1 = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sw1["scheduled_released_count"] == 1
    assert client.get(f"/api/news/{sched_art['slug']}").status_code == 200

    # 2. expires_at -> ARCHIVED, permalink HTTP 200 (is_archived=True), unpublish -> HIDDEN 404
    exp_art = _insert_iso_article(
        engine,
        "e2e4-expired-permalink",
        origin_type="AI_EVENT",
        status="PUBLISHED",
        expires_at=now_dt - datetime.timedelta(minutes=3),
    )
    sw2 = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sw2["expired_archived_count"] == 1
    assert exp_art["slug"] not in {it["slug"] for it in client.get("/api/news", params={"limit": 50}).json()["items"]}
    r_arch = client.get(f"/api/news/{exp_art['slug']}")
    assert r_arch.status_code == 200 and r_arch.json()["is_archived"] is True

    r_unpub = client.post(f"/api/admin/news/articles/{exp_art['id']}/unpublish", headers=admin_h)
    assert r_unpub.status_code == 200 and r_unpub.json()["article"]["status"] == "HIDDEN"
    assert client.get(f"/api/news/{exp_art['slug']}").status_code == 404

    # 3. ROLLING_ARCHIVE cap=40 protecting oldest is_pinned=1 (0 hard deletes)
    assert engine.get_settings()["max_active_articles"] == 40
    oldest_pinned = _insert_iso_article(
        engine,
        "e2e4-oldest-pinned",
        status="PUBLISHED",
        is_pinned=True,
        published_at=now_dt - datetime.timedelta(days=5),
    )
    # Already 1 unpinned PUBLISHED (e2e4-scheduled-vn); add 40 more unpinned -> total 41 unpinned + 1 pinned
    for idx in range(40):
        _insert_iso_article(
            engine,
            f"e2e4-unpinned-{idx:02d}",
            status="PUBLISHED",
            is_pinned=False,
            published_at=now_dt - datetime.timedelta(hours=idx + 1),
        )
    total_rows_before = len(engine.list_admin_articles(limit=100)["articles"])
    sw3 = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sw3["rolling_archived_count"] == 1
    assert len(engine.list_admin_articles(limit=100)["articles"]) == total_rows_before  # 0 hard deletes
    assert engine.get_article_by_id(oldest_pinned["id"])["status"] == "PUBLISHED"
    assert engine.get_article_by_slug("e2e4-unpinned-39")["status"] == "ARCHIVED"
    assert client.get("/api/news/e2e4-unpinned-39").status_code == 200

    # 4. auto_publish_enabled = 0 gate (CRON_AUTOPILOT skips & AUTO_GATE holds out of public feed)
    r_off = client.put("/api/admin/news/settings", headers=admin_h, json={"auto_publish_enabled": False})
    assert r_off.status_code == 200
    skip_res = asyncio.run(engine.run_autopilot_publish_batch(trigger_source="CRON_AUTOPILOT", count=1, use_llm=False))
    assert skip_res["status"] == "SKIPPED_AUTOPILOT_DISABLED"

    async def _fake_gen(**kwargs):
        title = "Bí quyết giữ nhịp bóng trên sân Tennis phong trào SPORTY"
        bullets = ["Ý một.", "Ý hai.", "Ý ba."]
        return {
            "title": title,
            "sport_type": "Tennis",
            "category": "Cẩm nang kỹ thuật",
            "summary_bullets": bullets,
            "sections": [
                {"heading": "Mục 1", "body": "Nội dung chuẩn biên tập SPORTY về kỹ thuật Tennis phong trào."},
                {"heading": "Mục 2", "body": "Phối hợp bước tách chân và giữ cổ tay ổn định cuối tuần."},
            ],
            "court_tip": "Khởi động vai 5 phút trước trận.",
            "practical_tip": "Khởi động vai 5 phút trước trận.",
            "digest_content": "Nội dung chuẩn biên tập SPORTY về kỹ thuật Tennis phong trào.",
            "reading_time_min": 2,
            "word_count": 420,
            "ai_model_used": "sporty-editorial-writer:latest",
            "used_fallback": False,
            "quality_score": 96,
            "quality_warnings": [],
            "critical_errors": [],
            "auto_publish_eligible": True,
            "max_similarity": 0.1,
            "semantic_fingerprint": compute_semantic_fingerprint(title, bullets, "Tennis", "Cẩm nang kỹ thuật"),
            "author_label": "Ban Biên Tập SPORTY",
            "cta_url": "/fields",
            "cta_label": "Đặt sân Tennis SPORTY",
        }

    monkeypatch.setattr(generator_mod.local_article_generator, "generate_article", _fake_gen)
    r_comp = client.post(
        "/api/admin/news/compose",
        headers=admin_h,
        json={"mode": "AI_TOPIC", "sport_type": "Tennis", "topic": "Kỹ thuật giao bóng Tennis", "publish_action": "AUTO_GATE"},
    )
    assert r_comp.status_code == 200
    held_art = r_comp.json()["article"]
    assert held_art["status"] in ("NEEDS_REVIEW", "DRAFT")
    assert client.get(f"/api/news/{held_art['slug']}").status_code == 404
    assert client.post(f"/api/admin/news/articles/{held_art['id']}/publish", headers=admin_h).status_code == 200
    assert client.get(f"/api/news/{held_art['slug']}").status_code == 200


# =============================================================================
# E2E-5: CLOSED/EXPIRED `linked_entity_ref` CTA & `attributionTracker`
# =============================================================================


def test_e2e_5_live_cta_closed_entity_and_attribution_tracker(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    """E2E-5: Verify closed/expired linked_entity_ref CTA rewrite & SportsNewsDetail attributionTracker integration."""
    engine = SportsNewsEngine(sqlite_path=tmp_path / "e2e5_cta.db", force_sqlite=True)
    engine.ensure_schema_migrations()
    monkeypatch.setattr(main_mod, "sports_news_engine", engine)
    harvester_mod.internal_event_harvester.clear_cta_state_cache()

    class _ClosedResp:
        status_code = 200
        content = b'{"tournament":{"status":"FULL","remaining_slots":0}}'

        def json(self):
            return {"tournament": {"slug": "cup-closed-e2e5", "status": "FULL", "remaining_slots": 0}}

    class _MockBooking:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url: str, *args, **kwargs):
            return _ClosedResp()

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _MockBooking)

    _insert_iso_article(
        engine,
        "e2e5-closed-tournament",
        origin_type="AI_EVENT",
        category="Sự kiện SPORTY",
        linked_entity_ref="TOURNAMENT:cup-closed-e2e5",
        cta_label="Đăng ký giải ngay",
        cta_url="/events/cup-closed-e2e5",
        expires_at=now_vn_naive() + datetime.timedelta(days=2),
    )

    client = TestClient(main_mod.app)
    r = client.get("/api/news/e2e5-closed-tournament")
    assert r.status_code == 200
    body = r.json()
    assert body["is_entity_active"] is False
    assert body["effective_cta_label"] == CLOSED_EVENT_CTA_LABEL
    assert body["effective_cta_url"] == "/events"

    # Verify SportsNewsDetail.jsx attributionTracker wiring (AI_NEWSROOM / SPORTS_NEWS)
    detail_src = (FRONTEND_SRC / "pages" / "SportsNewsDetail.jsx").read_text(encoding="utf-8")
    assert "recordBannerClick" in detail_src
    assert re.search(
        r"recordBannerClick\s*\(\s*\{[^}]*campaign_code\s*:\s*['\"]AI_NEWSROOM['\"][^}]*placement\s*:\s*['\"]SPORTS_NEWS['\"]",
        detail_src,
        flags=re.DOTALL,
    )
    assert "is_entity_active" in detail_src and "effective_cta_label" in detail_src and "effective_cta_url" in detail_src


# =============================================================================
# E2E-6: LIVE 3-ARTICLE + CONCURRENT BOOKING CHATBOT + RTX 3050 Ti VRAM STRESS
# =============================================================================


def test_e2e_6_live_3_article_concurrent_booking_chatbot_and_vram_stress(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    """E2E-6: 3 real sequential Local Ollama articles + 3 distinct WebP templates + concurrent :5004 Booking Chatbot + peak VRAM < 3584 MiB."""
    cdir = tmp_path / "news_covers"
    bdir = tmp_path / "editorial_backdrops"
    cdir.mkdir(parents=True, exist_ok=True)
    bdir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cover_mod, "NEWS_COVERS_DIR", cdir)
    monkeypatch.setattr(cover_mod, "EDITORIAL_BACKDROPS_DIR", bdir)
    cover_mod._COVER_BASE_CACHE.clear()
    monkeypatch.setattr(harvester_mod.internal_event_harvester, "harvest_events", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "harvest_weekly_community_digest",
        AsyncMock(return_value=None),
    )

    # Intercept render_editorial_cover to record exact per-article WebP render_ms
    orig_render = cover_mod.render_editorial_cover
    render_ms_list: List[float] = []

    def _tracked_render(*args, **kwargs):
        out = orig_render(*args, **kwargs)
        render_ms_list.append(float(out.get("render_ms") or 0.0))
        return out

    monkeypatch.setattr(cover_mod, "render_editorial_cover", _tracked_render)

    engine = SportsNewsEngine(sqlite_path=tmp_path / "e2e6_stress.db", force_sqlite=True)
    engine.ensure_schema_migrations()

    baseline_vram = _query_gpu_vram_used_mib()
    assert baseline_vram is not None, "nvidia-smi must be available on RTX 3050 Ti host"
    vram_samples: List[int] = [baseline_vram]
    stop_vram = threading.Event()

    def _vram_sampler():
        while not stop_vram.is_set():
            v = _query_gpu_vram_used_mib()
            if v is not None:
                vram_samples.append(v)
            stop_vram.wait(0.4)

    # Concurrent Booking Chatbot worker hitting live :5004 POST /api/ai/chat AND live Ollama sporty-booking-agent:latest
    chat_result: Dict[str, Any] = {}

    def _concurrent_booking_chatbot():
        time.sleep(2.0)  # overlap directly with active Local Ollama editorial inference
        t_chat0 = time.perf_counter()
        try:
            with httpx.Client(timeout=90.0) as hc:
                # 1. Live :5004 Booking Chatbot endpoint (omit session_id to open a clean guest session)
                r_chat = hc.post(
                    f"{LIVE_AI_URL}/api/ai/chat",
                    json={
                        "message": "Chính sách bãi giữ xe và tiện ích sân tại SPORTY như thế nào?",
                    },
                )
                chat_result["status_code"] = r_chat.status_code
                chat_result["latency_ms"] = round((time.perf_counter() - t_chat0) * 1000.0, 1)
                if r_chat.status_code == 200:
                    data = r_chat.json()
                    chat_result["reply_len"] = len(str(data.get("reply_message") or "").strip())
                    chat_result["route"] = data.get("route") or data.get("source")

                # 2. Direct concurrent inference on sporty-booking-agent:latest (verifies shared GGUF 0 MB VRAM swap)
                t_llm0 = time.perf_counter()
                r_agent = hc.post(
                    "http://127.0.0.1:11434/api/generate",
                    json={
                        "model": "sporty-booking-agent:latest",
                        "prompt": "Trả lời ngắn gọn 2 câu tiếng Việt: Khách muốn đặt sân cầu lông tối thứ Bảy cần cung cấp thông tin gì?",
                        "stream": False,
                        "options": {"num_ctx": 2048, "num_predict": 96},
                    },
                )
                chat_result["booking_agent_status"] = r_agent.status_code
                chat_result["booking_agent_latency_ms"] = round((time.perf_counter() - t_llm0) * 1000.0, 1)
                if r_agent.status_code == 200:
                    chat_result["booking_agent_reply_len"] = len(str(r_agent.json().get("response") or "").strip())
        except Exception as exc:
            chat_result["error"] = str(exc)

    sampler_thread = threading.Thread(target=_vram_sampler, daemon=True)
    chat_thread = threading.Thread(target=_concurrent_booking_chatbot, daemon=True)
    sampler_thread.start()
    chat_thread.start()

    target_sports = ("Bóng đá", "Cầu lông", "Pickleball")
    article_durations_s: List[float] = []
    batch_results: List[Dict[str, Any]] = []
    try:
        for sp in target_sports:
            t0 = time.perf_counter()
            b_res = asyncio.run(
                engine.run_autopilot_publish_batch(
                    trigger_source="E2E6_STRESS_BATCH",
                    count=1,
                    force_sport=sp,
                    use_llm=True,
                )
            )
            article_durations_s.append(round(time.perf_counter() - t0, 2))
            batch_results.append(b_res)
        chat_thread.join(timeout=95.0)
    finally:
        stop_vram.set()
        sampler_thread.join(timeout=3.0)
        cover_mod._COVER_BASE_CACHE.clear()

    after_vram = _query_gpu_vram_used_mib()
    if after_vram is not None:
        vram_samples.append(after_vram)

    # Assert all 3 articles generated via real Local Ollama with 3 distinct non-repeating WebP templates
    assert len(batch_results) == 3
    assert all(b.get("success") is True and b.get("attempted_count") == 1 for b in batch_results)

    created_articles = engine.list_admin_articles(limit=10)["articles"]
    assert len(created_articles) == 3
    templates_used = [a["cover_template"] for a in created_articles]
    assert len(set(templates_used)) == 3, f"Expected 3 distinct non-repeating WebP templates, got {templates_used}"
    for art in created_articles:
        assert art["ai_model_used"] == "sporty-editorial-writer:latest"
        assert art.get("source_url") is None
        fname = _cover_filename_from_url(art.get("thumbnail_url"))
        assert fname and (cdir / fname).is_file()

    # Assert 3 SportsNewsPublishLogs entries recorded
    logs = engine.list_publish_logs(limit=10)
    stress_logs = [l for l in logs if l.get("trigger_source") == "E2E6_STRESS_BATCH"]
    assert len(stress_logs) == 3

    # Assert concurrent Booking Chatbot + sporty-booking-agent:latest replied cleanly (0 timeout, 0 CUDA OOM)
    assert "error" not in chat_result, f"Concurrent Booking Chatbot failed: {chat_result}"
    assert chat_result.get("status_code") == 200, f"Concurrent Booking Chatbot HTTP {chat_result}"
    assert int(chat_result.get("reply_len") or 0) > 10
    assert chat_result.get("booking_agent_status") == 200, f"Concurrent sporty-booking-agent HTTP {chat_result}"
    assert int(chat_result.get("booking_agent_reply_len") or 0) > 10

    # Assert hardware VRAM budget strictly < 3584 MiB (< 3.5GB)
    peak_vram = max(vram_samples)
    assert peak_vram < 3584, f"Peak VRAM {peak_vram} MiB exceeded 3584 MiB RTX 3050 Ti budget!"

    metrics = {
        "baseline_vram_mb": baseline_vram,
        "peak_vram_mb": peak_vram,
        "after_vram_mb": after_vram,
        "vram_samples": len(vram_samples),
        "article_durations_s": article_durations_s,
        "avg_article_gen_s": round(sum(article_durations_s) / len(article_durations_s), 2),
        "avg_webp_render_ms": round(sum(render_ms_list) / len(render_ms_list), 2) if render_ms_list else 0.0,
        "templates_used": templates_used,
        "chatbot_status": chat_result.get("status_code"),
        "chatbot_latency_ms": chat_result.get("latency_ms"),
        "chatbot_route": chat_result.get("route"),
        "chatbot_reply_len": chat_result.get("reply_len"),
        "booking_agent_status": chat_result.get("booking_agent_status"),
        "booking_agent_latency_ms": chat_result.get("booking_agent_latency_ms"),
        "booking_agent_reply_len": chat_result.get("booking_agent_reply_len"),
    }
    print(f"\nE2E6_STRESS_METRICS={json.dumps(metrics, ensure_ascii=False)}")


# =============================================================================
# E2E-7: LIVE `:5004` PUBLIC FEED (5 SPORTS, 0% SOURCE_URL, WEBP 200, `?q=`)
# =============================================================================


def test_e2e_7_live_public_feed_5_sports_webp_and_accent_insensitive_search():
    """E2E-7: Verify live :5004 GET /api/news >=5 articles across 5 sports, 100% source_url=None, real .webp 200, & `?q=` search."""
    with httpx.Client(timeout=15.0) as hc:
        r = hc.get(f"{LIVE_AI_URL}/api/news", params={"limit": 50})
        assert r.status_code == 200
        items = r.json().get("items") or []
        assert len(items) >= 5

        sports_found = {str(it.get("sport_type") or "").strip() for it in items}
        for sp in CORE_FIVE_SPORTS:
            assert sp in sports_found, f"Missing live published article for {sp}"

        for it in items:
            assert it.get("origin_type") in SELF_CREATED_ORIGINS
            assert it.get("source_url") is None
            thumb = str(it.get("thumbnail_url") or "")
            assert thumb.startswith("/api/news/covers/") and ".webp" in thumb
            fname = _cover_filename_from_url(thumb)
            assert fname and (LIVE_COVERS_DIR / fname).is_file()
            rc = hc.get(f"{LIVE_AI_URL}{thumb}")
            assert rc.status_code == 200
            assert rc.headers.get("content-type", "").startswith("image/webp")
            with Image.open(io.BytesIO(rc.content)) as im:
                assert im.format == "WEBP"

        # Accent-insensitive Vietnamese search on live :5004
        for q_str, expected_sport in (("cau long", "Cầu lông"), ("bong da", "Bóng đá")):
            rq = hc.get(f"{LIVE_AI_URL}/api/news", params={"q": q_str})
            assert rq.status_code == 200
            q_items = rq.json().get("items") or []
            assert any(it.get("sport_type") == expected_sport for it in q_items), (
                f"Accent-insensitive search ?q={q_str!r} did not return {expected_sport}"
            )
