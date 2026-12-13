"""
SPORTY Autonomous AI Newsroom v2.0 — Phase 3 Schema, Scheduler, Lifecycle & Newsroom APIs Verification Suite
File: datasets-and-tests/test_phase3_schema_scheduler_and_newsroom_apis.py

100% isolated from live MSSQL writes and live disk covers (`tmp_path` SQLite + `tmp_path` media dirs)
for all mutation tests, plus clean read-only audits against live MSSQL `sporty_ai_db` and live `:5004`.

Covers all 7 Phase 3 verification groups:
  - Group 1: Schema v2.0 columns & defaults + 60 Verified Topic Seeds (`12x5 sports`, `6 categories`)
             + live MSSQL `dbo.SportsNewsTopicQueue` >= 60 active topics audit
  - Group 2: `SCHEDULED -> PUBLISHED` in strict Vietnam UTC+7 timezone (`parse_vn_datetime`,
             +30m hidden/404 -> -1m sweep -> PUBLISHED/200 + `SCHEDULED_RELEASE` log + no-op 0 logs)
  - Group 3: `expires_at -> ARCHIVED` & Zalo Permalink protection (`GET /api/news/{slug}` 200 w/ `is_archived=True`,
             absent from `GET /api/news`, then `unpublish` -> `HIDDEN` -> HTTP 404)
  - Group 4: `ROLLING_ARCHIVE` & `is_pinned = 1` protection (cap=3: 1 oldest pinned + 4 unpinned ->
             oldest unpinned archived, 0 hard deletes, oldest pinned remains PUBLISHED 100%)
  - Group 5: Live CTA state (`resolve_live_cta_state`: FULL/CANCELLED/expired rewrite + 30s TTL cache
             + fail-open) & Vietnamese accent-insensitive search (`?q=cau long`, `?category=...`)
  - Group 6: 1-Click Rerender Cover, Safe EXIF-Stripped 1200x630 WebP Upload + Anti-SVG 400,
             Owned Backdrops `{sport_key}/{filename}` CRUD, and Hot `APScheduler` Reload + Settings Validation
  - Group 7: Autopilot E2E `POST /api/admin/news/publish-batch`, `SportsNewsPublishLogs` audit,
             live `:5004` scheduler status, and RTX 3050 Ti VRAM `< 3584 MiB` budget check.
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
import time
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import AsyncMock

import httpx
import pymssql
import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_ROOT = REPO_ROOT / "services" / "4-ai-service"
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

load_dotenv(AI_SERVICE_ROOT / ".env")
load_dotenv(REPO_ROOT / ".env")

import app.extensions.internal_event_harvester as harvester_mod
import app.extensions.local_article_generator as generator_mod
import app.extensions.news_cover_renderer as cover_mod
import app.main as main_mod
from app.extensions.editorial_topic_seeds import (
    CANONICAL_FIVE_SPORTS,
    CANONICAL_SIX_CATEGORIES,
    EDITORIAL_TOPIC_SEEDS,
    get_topic_seed_distribution,
)
from app.extensions.internal_event_harvester import (
    CLOSED_EVENT_CTA_LABEL,
    InternalEventHarvester,
)
from app.extensions.local_article_generator import compute_semantic_fingerprint
from app.extensions.sports_news_engine import (
    SportsNewsEngine,
    _fmt_dt_db,
    now_vn_naive,
    parse_vn_datetime,
)

CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
SIX_CATEGORIES = (
    "Sự kiện SPORTY",
    "Cẩm nang kỹ thuật",
    "Chiến thuật & Luật chơi",
    "Dụng cụ & Sân bãi",
    "Dinh dưỡng & Thể lực",
    "Nhịp đập cộng đồng",
)
LIVE_AI_URL = os.getenv("SPORTY_AI_URL", "http://127.0.0.1:5004").rstrip("/")


# ---------------------------------------------------------------------------
# Helpers & Isolated Fixtures
# ---------------------------------------------------------------------------


def _db_query_live(sql_text: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = pymssql.connect(
        server=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "1433")),
        user=os.getenv("DB_USER", "sa"),
        password=os.getenv("DB_PASSWORD", "123456"),
        database="sporty_ai_db",
        timeout=15,
        login_timeout=15,
    )
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql_text, params)
            return cur.fetchall() or []
    finally:
        conn.close()


def _build_signed_jwt(payload: Dict[str, Any], secret: str) -> str:
    def _b64(obj: Dict[str, Any]) -> str:
        raw = json.dumps(obj, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")

    header_b64 = _b64({"alg": "HS256", "typ": "JWT"})
    payload_b64 = _b64(payload)
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return f"{header_b64}.{payload_b64}.{sig_b64}"


def _make_jpeg_with_exif_bytes(width: int = 1000, height: int = 600) -> bytes:
    """Create a real JPEG containing explicit EXIF Artist/Make/UserComment metadata."""
    img = Image.new("RGB", (width, height), (28, 124, 84))
    exif = Image.Exif()
    exif[0x010F] = "SPORTY_SECRET_CAMERA_MAKE"  # Make
    exif[0x013B] = "Sensitive Author PII 0912345678"  # Artist
    exif[0x010E] = "GPS Location Secret"  # ImageDescription
    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=90, exif=exif.tobytes())
    raw = buf.getvalue()
    # Sanity-check our fixture actually embeds EXIF before upload
    with Image.open(io.BytesIO(raw)) as probe:
        assert probe.info.get("exif"), "Fixture JPEG must include EXIF before upload"
    return raw


def _make_valid_png_bytes(width: int = 960, height: int = 540, color=(20, 96, 175)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_clean_generated_payload(
    *,
    title: str,
    sport_type: str = "Cầu lông",
    category: str = "Cẩm nang kỹ thuật",
    cta_url: str = "/fields",
    cta_label: str = "Đặt sân thể thao SPORTY ngay",
) -> Dict[str, Any]:
    bullets = [
        f"Nắm vững nhịp bước chân cơ bản và cách giữ thăng bằng linh hoạt khi tập {sport_type} cuối tuần.",
        f"Tối ưu kỹ thuật phối hợp cùng đồng đội trên mặt sân đạt chuẩn SPORTY cho cộng đồng {sport_type}.",
        "Thực hiện đầy đủ bài khởi động động và bù nước điện giải giúp duy trì thể lực bền bỉ suốt buổi.",
    ]
    sections = [
        {
            "heading": f"Nguyên tắc nền tảng khi luyện tập {sport_type} phong trào",
            "body": (
                f"Để tiến bộ đều đặn ở bộ môn {sport_type}, người chơi phong trào cần xây dựng nền tảng tư thế "
                "chuẩn bị vững vàng, hạ nhẹ trọng tâm gối và duy trì ánh mắt quan sát đường bóng liên tục. "
                "Việc giữ nhịp thở đều đặn kết hợp các bước di chuyển nhỏ gọn giúp bạn chủ động đón bóng sớm, "
                "giảm đáng kể áp lực lên khớp cổ chân và kiểm soát nhịp trận đấu tự tin hơn trên hệ thống sân SPORTY."
            ),
        },
        {
            "heading": "Chiến thuật phối hợp nhịp nhàng và kiểm soát khu vực trọng yếu",
            "body": (
                "Trong thi đấu thực tế, khả năng đọc tình huống sớm và giữ cự ly đội hình hợp lý quan trọng không "
                "kém sức mạnh cú đánh. Khi đồng đội chủ động gây áp lực từ tuyến sau, người đứng gần lưới cần sẵn "
                "sàng bịt góc trả ngắn và chuyển đổi nhanh sang trạng thái phòng thủ song song ngay khi đối phương "
                "tung đường bóng bổng sâu về cuối sân."
            ),
        },
        {
            "heading": "Bí quyết giữ sức bền và bảo vệ khớp sau mỗi buổi vận động",
            "body": (
                "Trước giờ thi đấu, hãy dành thời gian xoay kỹ cổ tay, khớp vai, khớp hông và chạy bước nhỏ làm "
                "nóng cơ thể toàn diện. Trong suốt buổi chơi, bổ sung từng ngụm nước lọc xen kẽ điện giải đều đặn "
                "và kết thúc bằng vài phút giãn cơ tĩnh sẽ giúp cơ bắp phục hồi nhanh chóng, sẵn sàng cho những "
                "trận giao lưu tiếp theo cùng bạn bè."
            ),
        },
    ]
    digest = "\n\n".join(f"{s['heading']}\n{s['body']}" for s in sections)
    return {
        "title": title,
        "sport_type": sport_type,
        "category": category,
        "summary_bullets": bullets,
        "sections": sections,
        "practical_tip": f"Khởi động kỹ khớp cổ chân và vai trước khi bước vào trận {sport_type} tại hệ thống sân SPORTY.",
        "court_tip": f"Khởi động kỹ khớp cổ chân và vai trước khi bước vào trận {sport_type} tại hệ thống sân SPORTY.",
        "digest_content": digest,
        "reading_time_min": 2,
        "word_count": len(digest.split()),
        "ai_model_used": "sporty-editorial-writer:latest",
        "used_fallback": False,
        "quality_score": 95,
        "quality_warnings": [],
        "critical_errors": [],
        "auto_publish_eligible": True,
        "max_similarity": 0.12,
        "semantic_fingerprint": compute_semantic_fingerprint(title, bullets, sport_type, category),
        "author_label": "Ban Biên Tập SPORTY AI",
        "cta_url": cta_url,
        "cta_label": cta_label,
    }


def _insert_sample_article(
    engine: SportsNewsEngine,
    slug: str,
    **overrides: Any,
) -> Dict[str, Any]:
    now_dt = now_vn_naive()
    sp = str(overrides.get("sport_type") or "Cầu lông")
    rec: Dict[str, Any] = {
        "slug": slug,
        "sport_type": sp,
        "category": "Cẩm nang kỹ thuật",
        "title": f"Cẩm nang {sp} SPORTY: {slug}",
        "summary_bullets": [
            f"Tư thế chuẩn bị linh hoạt giúp tăng tốc độ phản xạ trên sân {sp}.",
            f"Kiểm soát kỹ thuật mượt mà nâng cao độ chính xác khi thi đấu {sp}.",
            "Khởi động kỹ khớp vai và cổ chân bảo vệ thể lực bền bỉ cuối tuần.",
        ],
        "digest_content": (
            f"Bài viết biên tập gốc SPORTY hướng dẫn kỹ thuật chơi {sp} phong trào, "
            "cách giữ bước chân nhanh nhẹn và phân bổ thể lực hợp lý trên sân."
        ),
        "sections": [
            {"heading": f"Tư thế thi đấu {sp} chủ động", "body": "Hạ trọng tâm nhẹ và duy trì nhịp di chuyển linh hoạt."},
            {"heading": "Phối hợp chuyển đổi công thủ", "body": "Giữ cự ly hợp lý và chủ động điều tiết nhịp trận đấu."},
        ],
        "court_tip": f"Khởi động xoay khớp kỹ 5 phút trước trận {sp} tại SPORTY.",
        "thumbnail_url": "/api/news/covers/placeholder.webp?v=1",
        "cover_template": "split_magazine",
        "source_name": "Ban Biên Tập SPORTY AI",
        "author_label": "Ban Biên Tập SPORTY AI",
        "reading_time_min": 2,
        "is_pinned": False,
        "status": "PUBLISHED",
        "published_at": now_dt,
        "origin_type": "AI_TOPIC",
        "publish_mode": "AUTO",
        "quality_score": 94,
        "cta_url": "/fields",
        "cta_label": f"Đặt sân {sp} SPORTY",
        "is_manual": False,
    }
    rec.update(overrides)
    return engine._insert_article_record(rec)


@pytest.fixture()
def isolated_media_dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Dict[str, Path]:
    covers_dir = tmp_path / "news_covers"
    backdrops_dir = tmp_path / "editorial_backdrops"
    covers_dir.mkdir(parents=True, exist_ok=True)
    backdrops_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cover_mod, "NEWS_COVERS_DIR", covers_dir)
    monkeypatch.setattr(cover_mod, "EDITORIAL_BACKDROPS_DIR", backdrops_dir)
    cover_mod._COVER_BASE_CACHE.clear()
    yield {"covers": covers_dir, "backdrops": backdrops_dir}
    cover_mod._COVER_BASE_CACHE.clear()


@pytest.fixture()
def isolated_engine(tmp_path: Path, isolated_media_dirs: Dict[str, Path]) -> SportsNewsEngine:
    db_path = tmp_path / "phase3_isolated_newsroom.db"
    engine = SportsNewsEngine(sqlite_path=db_path, force_sqlite=True)
    engine.ensure_schema_migrations()
    yield engine
    try:
        if hasattr(engine, "shutdown_scheduler"):
            engine.shutdown_scheduler()
        elif getattr(engine, "_scheduler", None) is not None and engine._scheduler.running:
            engine._scheduler.shutdown(wait=False)
    except Exception:
        pass


@pytest.fixture()
def phase3_api_ctx(
    isolated_engine: SportsNewsEngine,
    isolated_media_dirs: Dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
) -> Dict[str, Any]:
    monkeypatch.setattr(main_mod, "sports_news_engine", isolated_engine)
    harvester_mod.internal_event_harvester.clear_cta_state_cache()

    now_ts = int(time.time())
    admin_jwt = _build_signed_jwt(
        {"userId": 1, "role": "admin", "role_id": 1, "fullName": "Phase3 Admin", "exp": now_ts + 3600},
        main_mod.JWT_SECRET,
    )
    customer_jwt = _build_signed_jwt(
        {"userId": 88, "role": "user", "role_id": 3, "fullName": "Phase3 User", "exp": now_ts + 3600},
        main_mod.JWT_SECRET,
    )
    return {
        "client": TestClient(main_mod.app),
        "engine": isolated_engine,
        "media": isolated_media_dirs,
        "admin_headers": {"Authorization": f"Bearer {admin_jwt}"},
        "customer_headers": {"Authorization": f"Bearer {customer_jwt}"},
    }


# =============================================================================
# GROUP 1: SCHEMA v2.0 & 60+ VERIFIED TOPICS AUDIT
# =============================================================================


def test_group1_schema_v2_columns_defaults_and_60_editorial_topic_seeds(isolated_engine: SportsNewsEngine):
    """Verify v2.0 columns & defaults across all 4 tables plus exact 60 seeds (12x5 sports x 6 categories)."""
    # 1. Verify EDITORIAL_TOPIC_SEEDS module exact 5x6 matrix
    assert len(EDITORIAL_TOPIC_SEEDS) == 60
    dist = get_topic_seed_distribution()
    assert dist["total"] == 60
    for sp in CANONICAL_FIVE_SPORTS:
        assert dist["by_sport"][sp] == 12, f"Expected 12 seeds for {sp}, got {dist['by_sport'].get(sp)}"
    for cat in CANONICAL_SIX_CATEGORIES:
        assert dist["by_category"][cat] == 10, f"Expected 10 seeds for {cat}, got {dist['by_category'].get(cat)}"

    cell_counts = Counter((t["sport_type"], t["category"]) for t in EDITORIAL_TOPIC_SEEDS)
    for sp in CORE_FIVE_SPORTS:
        for cat in SIX_CATEGORIES:
            assert cell_counts[(sp, cat)] == 2, f"Expected 2 seeds for ({sp}, {cat}), got {cell_counts[(sp, cat)]}"

    for seed in EDITORIAL_TOPIC_SEEDS:
        assert len(str(seed.get("verified_facts") or "").strip()) >= 80
        assert str(seed.get("cta_url") or "").startswith("/")
        assert int(seed.get("cooldown_days") or 0) == 30
        assert seed.get("target_tone") in ("MAGAZINE", "HYPE", "BEGINNER")

    # 2. Verify isolated SQLite v2.0 columns & defaults
    sconn = isolated_engine._get_sqlite_conn()
    try:
        def _cols(tbl: str) -> set[str]:
            return {r["name"] for r in sconn.execute(f"PRAGMA table_info({tbl})").fetchall()}

        art_cols = _cols("SportsNewsArticles")
        for col in (
            "category", "origin_type", "status", "cover_template", "publish_mode",
            "scheduled_publish_at", "auto_published_at", "expires_at", "linked_entity_ref",
            "author_label", "semantic_fingerprint", "quality_score", "quality_warnings_json",
            "sections_json", "court_tip", "cta_label", "cta_url",
        ):
            assert col in art_cols, f"SportsNewsArticles missing v2 column {col}"

        set_cols = _cols("SportsNewsSettings")
        for col in (
            "auto_publish_enabled", "min_auto_publish_score", "publish_hours_csv",
            "publish_minute", "articles_per_run", "max_active_articles",
            "purge_mode", "article_model", "balance_five_sports", "updated_at",
        ):
            assert col in set_cols, f"SportsNewsSettings missing v2 column {col}"

        top_cols = _cols("SportsNewsTopicQueue")
        for col in (
            "sport_type", "category", "topic_title", "editorial_angle", "target_tone",
            "verified_facts", "cta_label", "cta_url", "cooldown_days", "priority",
            "is_active", "times_used", "last_used_at", "created_at", "updated_at",
        ):
            assert col in top_cols, f"SportsNewsTopicQueue missing v2 column {col}"

        log_cols = _cols("SportsNewsPublishLogs")
        for col in (
            "run_code", "trigger_source", "attempted_count", "auto_published_count",
            "needs_review_count", "dedup_rejected_count", "scheduled_released_count",
            "expired_archived_count", "rolling_archived_count", "avg_quality_score",
            "peak_vram_mb", "duration_ms", "status", "details_json", "error_message", "created_at",
        ):
            assert col in log_cols, f"SportsNewsPublishLogs missing v2 column {col}"
    finally:
        sconn.close()

    cfg = isolated_engine.get_settings()
    assert cfg["publish_hours_csv"] == "5,10,15"
    assert cfg["publish_minute"] == 30
    assert cfg["min_auto_publish_score"] == 85
    assert cfg["max_active_articles"] == 40
    assert cfg["purge_mode"] == "ROLLING_ARCHIVE"
    assert cfg["article_model"] == "sporty-editorial-writer:latest"
    assert cfg["balance_five_sports"] is True

    topics = isolated_engine.list_topics()
    assert len(topics) == 60
    assert all(len(t["verified_facts"]) >= 80 for t in topics)


def test_group1_live_mssql_v2_schema_and_60_plus_active_verified_topics():
    """Read-only audit of live MSSQL sporty_ai_db schema v2.0 defaults & >=60 active verified topics."""
    # Settings singleton
    settings_rows = _db_query_live("SELECT TOP 1 * FROM dbo.SportsNewsSettings WHERE id = 1")
    assert len(settings_rows) == 1
    s = settings_rows[0]
    assert str(s["publish_hours_csv"]).strip() == "5,10,15"
    assert int(s["publish_minute"]) == 30
    assert int(s["min_auto_publish_score"]) == 85
    assert int(s["max_active_articles"]) == 40
    assert str(s["purge_mode"]).strip().upper() == "ROLLING_ARCHIVE"
    assert str(s["article_model"]).strip() == "sporty-editorial-writer:latest"

    # Required v2 columns on all 4 MSSQL tables
    expected_cols = {
        "SportsNewsArticles": {
            "category", "origin_type", "status", "cover_template", "publish_mode",
            "scheduled_publish_at", "auto_published_at", "expires_at", "linked_entity_ref",
            "author_label", "semantic_fingerprint", "quality_score", "court_tip", "cta_label", "cta_url",
        },
        "SportsNewsTopicQueue": {
            "category", "editorial_angle", "target_tone", "verified_facts",
            "cta_label", "cta_url", "cooldown_days", "priority", "is_active", "times_used",
        },
        "SportsNewsPublishLogs": {
            "run_code", "trigger_source", "scheduled_released_count", "expired_archived_count",
            "rolling_archived_count", "avg_quality_score", "peak_vram_mb", "duration_ms", "details_json",
        },
    }
    for tbl, required in expected_cols.items():
        cols = {
            str(r["COLUMN_NAME"])
            for r in _db_query_live(
                "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = %s",
                (tbl,),
            )
        }
        missing = required - cols
        assert not missing, f"Live MSSQL dbo.{tbl} missing columns: {missing}"

    # >= 60 active topics covering all 5 sports (>=12 each) & all 6 categories, 100% LEN(verified_facts) >= 40
    topic_rows = _db_query_live(
        """
        SELECT id, sport_type, category, topic_title, verified_facts, is_active, status
        FROM dbo.SportsNewsTopicQueue
        WHERE is_active = 1
        """
    )
    assert len(topic_rows) >= 60, f"Expected >= 60 active topics in live MSSQL, got {len(topic_rows)}"

    by_sport = Counter(str(r["sport_type"]).strip() for r in topic_rows)
    by_cat = Counter(str(r["category"]).strip() for r in topic_rows)
    for sp in CORE_FIVE_SPORTS:
        assert by_sport[sp] >= 12, f"Live MSSQL sport '{sp}' has only {by_sport[sp]} active topics (< 12)"
    for cat in SIX_CATEGORIES:
        assert by_cat[cat] >= 1, f"Live MSSQL missing active topics in category '{cat}'"

    short_facts = [
        (r["id"], len(str(r.get("verified_facts") or "").strip()))
        for r in topic_rows
        if len(str(r.get("verified_facts") or "").strip()) < 40
    ]
    assert short_facts == [], f"Active topics with verified_facts < 40 chars: {short_facts[:5]}"


# =============================================================================
# GROUP 2: `SCHEDULED -> PUBLISHED` IN VIETNAM UTC+7 TIMEZONE
# =============================================================================


def test_group2_vn_timezone_parser_and_scheduled_to_published_lifecycle_with_noop_suppression(
    phase3_api_ctx: Dict[str, Any],
):
    """Verify UTC+7 conversion, +30m SCHEDULED hidden/404 -> -1m sweep PUBLISHED/200 + SCHEDULED_RELEASE log + 0 no-op logs."""
    # Strict UTC+7 conversion checks (zero 7-hour drift)
    dt_utc_z = parse_vn_datetime("2026-12-08T00:00:00Z")
    dt_vn_offset = parse_vn_datetime("2026-12-08T07:00:00+07:00")
    dt_vn_naive = parse_vn_datetime("2026-12-08T07:00:00")
    assert dt_utc_z == datetime.datetime(2026, 12, 8, 7, 0, 0)
    assert dt_vn_offset == dt_utc_z
    assert dt_vn_naive == dt_utc_z

    client: TestClient = phase3_api_ctx["client"]
    engine: SportsNewsEngine = phase3_api_ctx["engine"]
    admin_h = phase3_api_ctx["admin_headers"]

    # Insert draft then schedule +30 min future Vietnam time via API
    art = _insert_sample_article(engine, "scheduled-vn-release-check", status="DRAFT")
    aid = art["id"]
    slug = art["slug"]

    future_vn = now_vn_naive() + datetime.timedelta(minutes=30)
    future_iso_vn = future_vn.strftime("%Y-%m-%dT%H:%M:%S+07:00")
    r_sched = client.post(
        f"/api/admin/news/articles/{aid}/schedule",
        headers=admin_h,
        json={"scheduled_publish_at": future_iso_vn},
    )
    assert r_sched.status_code == 200
    assert r_sched.json()["article"]["status"] == "SCHEDULED"

    # Before due time: absent from public feed, direct slug returns HTTP 404
    feed_before = client.get("/api/news", params={"limit": 50}).json()
    assert slug not in {it["slug"] for it in feed_before["items"]}
    assert client.get(f"/api/news/{slug}").status_code == 404

    # No-op sweep before due time must write ZERO empty log rows
    noop_before = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert noop_before["total_changed"] == 0
    assert len(engine.list_publish_logs(limit=20)) == 0

    # Move scheduled_publish_at to -1 min past VN & run sweep
    past_vn = now_vn_naive() - datetime.timedelta(minutes=1)
    sconn = engine._get_sqlite_conn()
    try:
        sconn.execute(
            "UPDATE SportsNewsArticles SET scheduled_publish_at = ? WHERE id = ?",
            (_fmt_dt_db(past_vn), aid),
        )
        sconn.commit()
    finally:
        sconn.close()

    sweep = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sweep["scheduled_released_count"] == 1
    assert sweep["total_changed"] == 1

    # Now PUBLISHED: appears in public feed & direct detail returns HTTP 200
    feed_after = client.get("/api/news", params={"limit": 50}).json()
    assert slug in {it["slug"] for it in feed_after["items"]}
    r_detail = client.get(f"/api/news/{slug}")
    assert r_detail.status_code == 200
    assert r_detail.json()["status"] == "PUBLISHED"
    assert r_detail.json()["is_archived"] is False

    # Audit log recorded SCHEDULED_RELEASE
    logs = engine.list_publish_logs(limit=20)
    assert len(logs) == 1
    assert logs[0]["trigger_source"] == "SCHEDULED_RELEASE"
    assert logs[0]["scheduled_released_count"] == 1

    # Immediate repeat sweep (no-op) writes ZERO additional empty log rows
    noop_after = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert noop_after["total_changed"] == 0
    assert len(engine.list_publish_logs(limit=20)) == 1


# =============================================================================
# GROUP 3: `expires_at -> ARCHIVED` & ZALO PERMALINK PROTECTION
# =============================================================================


def test_group3_expired_event_archives_preserving_permalink_and_unpublish_hides_404(
    phase3_api_ctx: Dict[str, Any],
):
    """Expired event -> ARCHIVED (absent from feed, direct slug HTTP 200 is_archived=True); unpublish -> HIDDEN (HTTP 404)."""
    client: TestClient = phase3_api_ctx["client"]
    engine: SportsNewsEngine = phase3_api_ctx["engine"]
    admin_h = phase3_api_ctx["admin_headers"]

    past_exp = now_vn_naive() - datetime.timedelta(minutes=2)
    art = _insert_sample_article(
        engine,
        "expired-event-zalo-permalink",
        origin_type="AI_EVENT",
        category="Sự kiện SPORTY",
        status="PUBLISHED",
        expires_at=past_exp,
    )
    aid = art["id"]
    slug = art["slug"]

    sweep = engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sweep["expired_archived_count"] == 1

    # Vanishes from public feed
    feed_slugs = {it["slug"] for it in client.get("/api/news", params={"limit": 50}).json()["items"]}
    assert slug not in feed_slugs

    # Direct Zalo/Facebook permalink STILL returns HTTP 200 with is_archived=True
    r_perm = client.get(f"/api/news/{slug}")
    assert r_perm.status_code == 200
    body = r_perm.json()
    assert body["status"] == "ARCHIVED"
    assert body["is_archived"] is True

    # Audit log recorded MAINTENANCE_SWEEP
    logs = engine.list_publish_logs(limit=10)
    assert any(l["trigger_source"] == "MAINTENANCE_SWEEP" and l["expired_archived_count"] == 1 for l in logs)

    # Admin emergency unpublish -> HIDDEN -> direct slug immediately returns HTTP 404
    r_unpub = client.post(f"/api/admin/news/articles/{aid}/unpublish", headers=admin_h)
    assert r_unpub.status_code == 200
    assert r_unpub.json()["article"]["status"] == "HIDDEN"
    assert client.get(f"/api/news/{slug}").status_code == 404


# =============================================================================
# GROUP 4: `ROLLING_ARCHIVE` & `is_pinned = 1` PROTECTION
# =============================================================================


def test_group4_rolling_archive_preserves_pinned_and_never_hard_deletes(isolated_engine: SportsNewsEngine):
    """With cap=3, 1 oldest pinned + 4 unpinned PUBLISHED -> oldest unpinned ARCHIVED, 0 hard deletes, pinned stays PUBLISHED."""
    now_dt = now_vn_naive()

    # Configure ROLLING_ARCHIVE with cap=3 in isolated SQLite settings
    sconn = isolated_engine._get_sqlite_conn()
    try:
        sconn.execute(
            "UPDATE SportsNewsSettings SET max_active_articles = 3, purge_mode = 'ROLLING_ARCHIVE' WHERE id = 1"
        )
        sconn.commit()
    finally:
        sconn.close()

    # Oldest article is PINNED (published 10 hours ago)
    oldest_pinned = _insert_sample_article(
        isolated_engine,
        "rolling-oldest-pinned",
        status="PUBLISHED",
        is_pinned=True,
        published_at=now_dt - datetime.timedelta(hours=10),
    )
    # 4 unpinned articles published at -4h, -3h, -2h, -1h
    unpinned_rows = []
    for idx, hrs_ago in enumerate((4, 3, 2, 1), start=1):
        row = _insert_sample_article(
            isolated_engine,
            f"rolling-unpinned-{idx}",
            status="PUBLISHED",
            is_pinned=False,
            published_at=now_dt - datetime.timedelta(hours=hrs_ago),
        )
        unpinned_rows.append(row)

    total_before = len(isolated_engine.list_admin_articles(limit=100)["articles"])
    assert total_before == 5

    sweep = isolated_engine.run_editorial_lifecycle_sweep(log_if_changed=True)
    assert sweep["rolling_archived_count"] == 1

    # Total DB row count unchanged (0 hard deletes!)
    total_after = len(isolated_engine.list_admin_articles(limit=100)["articles"])
    assert total_after == total_before == 5

    # Oldest pinned MUST remain PUBLISHED 100%
    pinned_after = isolated_engine.get_article_by_id(oldest_pinned["id"])
    assert pinned_after["status"] == "PUBLISHED"
    assert pinned_after["is_pinned"] is True

    # Oldest unpinned (-4h) moved to ARCHIVED; 3 newest unpinned stay PUBLISHED
    assert isolated_engine.get_article_by_id(unpinned_rows[0]["id"])["status"] == "ARCHIVED"
    for newest in unpinned_rows[1:]:
        assert isolated_engine.get_article_by_id(newest["id"])["status"] == "PUBLISHED"

    # Archived permalink still works (HTTP 200 equivalent)
    arch_perm = isolated_engine.get_article_by_slug("rolling-unpinned-1")
    assert arch_perm is not None and arch_perm["is_archived"] is True


# =============================================================================
# GROUP 5: LIVE CTA STATE (`resolve_live_cta_state`) & ACCENT-INSENSITIVE SEARCH
# =============================================================================


def test_group5_live_cta_state_rewrites_closed_events_caches_ttl_and_accent_insensitive_search(
    phase3_api_ctx: Dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
):
    """Verify FULL/CANCELLED/expired CTA rewrite on GET /api/news/{slug}, 30s TTL cache, fail-open, and `?q=cau long`."""
    client: TestClient = phase3_api_ctx["client"]
    engine: SportsNewsEngine = phase3_api_ctx["engine"]

    # Mock booking-service HTTP responses for FULL, CANCELLED, and ACTIVE tournaments
    http_calls: List[str] = []

    class _FakeResp:
        def __init__(self, status_code: int, payload: Dict[str, Any]):
            self.status_code = status_code
            self._payload = payload
            self.content = json.dumps(payload).encode("utf-8")

        def json(self) -> Dict[str, Any]:
            return self._payload

    class _MockBookingClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, url: str, *args, **kwargs):
            http_calls.append(url)
            if url.endswith("/api/tournaments/cup-full-2026"):
                return _FakeResp(200, {"tournament": {"slug": "cup-full-2026", "status": "FULL", "remaining_slots": 0}})
            if url.endswith("/api/tournaments/cup-cancelled-2026"):
                return _FakeResp(200, {"tournament": {"slug": "cup-cancelled-2026", "status": "CANCELLED"}})
            if url.endswith("/api/tournaments/cup-open-2026"):
                return _FakeResp(
                    200,
                    {"tournament": {"slug": "cup-open-2026", "status": "REGISTRATION_OPEN", "remaining_slots": 6}},
                )
            if url.endswith("/api/tournaments/cup-offline-2026"):
                raise httpx.ConnectError("Booking service temporarily offline")
            return _FakeResp(404, {"message": "Not found"})

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _MockBookingClient)
    harvester_mod.internal_event_harvester.clear_cta_state_cache()

    future_exp = now_vn_naive() + datetime.timedelta(days=5)
    past_exp = now_vn_naive() - datetime.timedelta(hours=1)

    _insert_sample_article(
        engine,
        "cta-tournament-full",
        sport_type="Cầu lông",
        category="Sự kiện SPORTY",
        origin_type="AI_EVENT",
        title="Giải Cầu Lông Đôi Nam Nữ SPORTY Mùa Thu",
        linked_entity_ref="TOURNAMENT:cup-full-2026",
        cta_label="Đăng ký thi đấu ngay",
        cta_url="/events/cup-full-2026",
        expires_at=future_exp,
    )
    _insert_sample_article(
        engine,
        "cta-tournament-cancelled",
        sport_type="Tennis",
        category="Sự kiện SPORTY",
        origin_type="AI_EVENT",
        title="Giải Tennis Giao Hữu Cuối Tuần",
        linked_entity_ref="TOURNAMENT:cup-cancelled-2026",
        cta_label="Đăng ký Tennis ngay",
        cta_url="/events/cup-cancelled-2026",
        expires_at=future_exp,
    )
    _insert_sample_article(
        engine,
        "cta-promo-expired",
        sport_type="Pickleball",
        category="Sự kiện SPORTY",
        origin_type="AI_EVENT",
        status="ARCHIVED",
        title="Ưu đãi giờ vàng Pickleball giảm 15%",
        linked_entity_ref="PROMOTION:GOLD15",
        cta_label="Nhận mã giảm 15%",
        cta_url="/fields?sport=Pickleball",
        expires_at=past_exp,
    )
    _insert_sample_article(
        engine,
        "cta-tournament-open",
        sport_type="Cầu lông",
        category="Cẩm nang kỹ thuật",
        origin_type="AI_EVENT",
        title="Bí quyết tập cầu lông chuẩn bị giải mở rộng",
        linked_entity_ref="TOURNAMENT:cup-open-2026",
        cta_label="Đăng ký giải Cầu lông mở rộng",
        cta_url="/events/cup-open-2026",
        expires_at=future_exp,
    )

    # 1. FULL tournament -> inactive CTA rewritten to closed label + /events
    r_full = client.get("/api/news/cta-tournament-full")
    assert r_full.status_code == 200
    d_full = r_full.json()
    assert d_full["is_entity_active"] is False
    assert d_full["effective_cta_label"] == CLOSED_EVENT_CTA_LABEL
    assert d_full["effective_cta_url"] == "/events"
    assert d_full["linked_entity_status"]["status"] == "FULL"

    # 30s TTL cache verification: second request for same FULL ref makes ZERO new HTTP calls
    calls_before = len(http_calls)
    r_full_cached = client.get("/api/news/cta-tournament-full")
    assert r_full_cached.status_code == 200
    assert r_full_cached.json()["is_entity_active"] is False
    assert len(http_calls) == calls_before

    # 2. CANCELLED tournament -> inactive CTA rewritten to /events
    r_canc = client.get("/api/news/cta-tournament-cancelled")
    assert r_canc.status_code == 200
    d_canc = r_canc.json()
    assert d_canc["is_entity_active"] is False
    assert d_canc["effective_cta_label"] == CLOSED_EVENT_CTA_LABEL
    assert d_canc["effective_cta_url"] == "/events"
    assert d_canc["linked_entity_status"]["status"] == "CANCELLED"

    # 3. Expired promotion (expires_at < now_vn) -> short-circuits inactive CTA to /fields
    r_exp = client.get("/api/news/cta-promo-expired")
    assert r_exp.status_code == 200
    d_exp = r_exp.json()
    assert d_exp["is_archived"] is True
    assert d_exp["is_entity_active"] is False
    assert d_exp["effective_cta_label"] == CLOSED_EVENT_CTA_LABEL
    assert d_exp["effective_cta_url"] == "/fields"

    # 4. Active tournament -> keeps original CTA
    r_open = client.get("/api/news/cta-tournament-open")
    assert r_open.status_code == 200
    d_open = r_open.json()
    assert d_open["is_entity_active"] is True
    assert d_open["effective_cta_label"] == "Đăng ký giải Cầu lông mở rộng"
    assert d_open["effective_cta_url"] == "/events/cup-open-2026"

    # 5. Offline booking service fail-open directly on harvester
    h = InternalEventHarvester(booking_service_url="http://127.0.0.1:5002")
    fail_open = asyncio.run(
        h.resolve_live_cta_state(
            linked_entity_ref="TOURNAMENT:cup-offline-2026",
            cta_label="Xem giải",
            cta_url="/events/cup-offline-2026",
        )
    )
    assert fail_open["is_entity_active"] is True
    assert fail_open["effective_cta_url"] == "/events/cup-offline-2026"

    # 6. Vietnamese accent-insensitive search (`?q=cau long`) + category filter
    r_q = client.get("/api/news", params={"q": "cau long"})
    assert r_q.status_code == 200
    q_data = r_q.json()
    q_slugs = {it["slug"] for it in q_data["items"]}
    assert q_slugs == {"cta-tournament-full", "cta-tournament-open"}
    assert "sport_counts" in q_data and "category_counts" in q_data

    r_cat = client.get("/api/news", params={"q": "cau long", "category": "Cẩm nang kỹ thuật"})
    assert r_cat.status_code == 200
    assert [it["slug"] for it in r_cat.json()["items"]] == ["cta-tournament-open"]


# =============================================================================
# GROUP 6: 1-CLICK RERENDER, EXIF-STRIPPED WEBP UPLOAD, BACKDROPS & HOT APSCHEDULER
# =============================================================================


def test_group6_rerender_exif_strip_upload_backdrops_and_hot_apscheduler_reload(
    phase3_api_ctx: Dict[str, Any],
):
    """Verify 1-click rerender, EXIF-stripped 1200x630 WebP upload + anti-SVG 400, backdrops CRUD, and hot APScheduler reload."""
    client: TestClient = phase3_api_ctx["client"]
    engine: SportsNewsEngine = phase3_api_ctx["engine"]
    media: Dict[str, Path] = phase3_api_ctx["media"]
    admin_h = phase3_api_ctx["admin_headers"]

    art = _insert_sample_article(engine, "phase3-cover-and-upload-check", cover_template="split_magazine")
    aid = art["id"]

    # 1. 1-Click Rerender Cover -> switches template & produces valid .webp?v=...
    r_rerender = client.post(
        f"/api/admin/news/articles/{aid}/rerender-cover",
        headers=admin_h,
        json={"cover_template": "tournament_gold"},
    )
    assert r_rerender.status_code == 200
    rer_art = r_rerender.json()["article"]
    assert rer_art["cover_template"] == "tournament_gold"
    assert re.match(r"^/api/news/covers/[a-zA-Z0-9._-]+\.webp\?v=\d+$", rer_art["thumbnail_url"])
    r_cov_serve = client.get(rer_art["thumbnail_url"])
    assert r_cov_serve.status_code == 200
    assert r_cov_serve.headers["content-type"].startswith("image/webp")

    # 2. Safe EXIF-stripped upload-cover -> 1200x630 WEBP, cover_template=='custom_upload', 0 EXIF bytes
    jpeg_with_exif = _make_jpeg_with_exif_bytes()
    r_up_ok = client.post(
        f"/api/admin/news/articles/{aid}/upload-cover",
        headers=admin_h,
        files={"file": ("camera_shot.jpg", jpeg_with_exif, "image/jpeg")},
    )
    assert r_up_ok.status_code == 200
    up_body = r_up_ok.json()
    assert up_body["cover_template"] == "custom_upload"
    assert re.match(r"^/api/news/covers/[a-zA-Z0-9._-]+-custom-\d+\.webp\?v=\d+$", up_body["thumbnail_url"])

    uploaded_fname = up_body["thumbnail_url"].split("?")[0].rsplit("/", 1)[-1]
    saved_cover_path = media["covers"] / uploaded_fname
    assert saved_cover_path.is_file()
    raw_webp = saved_cover_path.read_bytes()
    assert b"SPORTY_SECRET_CAMERA_MAKE" not in raw_webp
    assert b"Sensitive Author PII" not in raw_webp
    with Image.open(saved_cover_path) as im:
        assert im.format == "WEBP"
        assert im.size == (1200, 630)
        assert not im.info.get("exif"), "Uploaded WebP cover MUST have 0 EXIF bytes"
        assert len(im.getexif()) == 0

    # Spoofed SVG renamed as .png MUST be rejected with HTTP 400
    svg_spoof = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    r_up_svg = client.post(
        f"/api/admin/news/articles/{aid}/upload-cover",
        headers=admin_h,
        files={"file": ("spoofed.png", svg_spoof, "image/png")},
    )
    assert r_up_svg.status_code == 400

    # 3. Backdrops upload -> list -> public serve -> delete by {sport_key}/{filename} roundtrip
    r_bd_bad = client.post(
        "/api/admin/news/backdrops/upload",
        headers=admin_h,
        data={"sport_type": "Pickleball"},
        files={"file": ("fake_backdrop.png", svg_spoof, "image/png")},
    )
    assert r_bd_bad.status_code == 400

    r_bd_up = client.post(
        "/api/admin/news/backdrops/upload",
        headers=admin_h,
        data={"sport_type": "Pickleball"},
        files={"file": ("court_pb_hd.png", _make_valid_png_bytes(1000, 560), "image/png")},
    )
    assert r_bd_up.status_code == 200
    bd = r_bd_up.json()["backdrop"]
    assert bd["sport_key"] == "pickleball"
    assert bd["filename"].endswith(".webp")
    assert bd["url"] == f"/api/news/backdrops/pickleball/{bd['filename']}"

    r_bd_list = client.get("/api/admin/news/backdrops", headers=admin_h)
    assert r_bd_list.status_code == 200
    assert r_bd_list.json()["total"] == 1
    assert r_bd_list.json()["backdrops"][0]["sport_key"] == "pickleball"

    r_bd_pub = client.get(bd["url"])
    assert r_bd_pub.status_code == 200
    assert r_bd_pub.headers["content-type"].startswith("image/webp")

    r_bd_del = client.delete(f"/api/admin/news/backdrops/{bd['sport_key']}/{bd['filename']}", headers=admin_h)
    assert r_bd_del.status_code == 200
    assert client.get("/api/admin/news/backdrops", headers=admin_h).json()["total"] == 0
    assert client.get(bd["url"]).status_code == 404

    # 4. Hot APScheduler reload via PUT /api/admin/news/settings + GET /api/admin/news/overview + validation
    async def _verify_hot_scheduler_reload() -> None:
        engine.start_scheduler()
        try:
            transport = httpx.ASGITransport(app=main_mod.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
                r_put_ok = await ac.put(
                    "/api/admin/news/settings",
                    headers=admin_h,
                    json={
                        "publish_hours_csv": "6,12,18",
                        "publish_minute": 15,
                        "min_auto_publish_score": 88,
                        "articles_per_run": 2,
                        "max_active_articles": 50,
                    },
                )
                assert r_put_ok.status_code == 200

                r_ov = await ac.get("/api/admin/news/overview", headers=admin_h)
                assert r_ov.status_code == 200
                ov = r_ov.json()
                assert ov["settings"]["publish_hours_csv"] == "6,12,18"
                assert ov["settings"]["publish_minute"] == 15
                assert ov["settings"]["min_auto_publish_score"] == 88
                assert ov["scheduler"]["running"] is True
                job_ids = {j["id"] for j in ov["scheduler"]["jobs"]}
                assert "newsroom_autopilot_cron" in job_ids
                assert "newsroom_lifecycle_ticker" in job_ids
                assert ov["scheduler"]["next_run_at"] is not None

                # Out-of-range settings rejected with 400/422
                for bad_payload in (
                    {"min_auto_publish_score": 50},
                    {"min_auto_publish_score": 99},
                    {"publish_hours_csv": "25,30"},
                    {"publish_minute": 75},
                    {"articles_per_run": 5},
                    {"max_active_articles": 5},
                ):
                    r_bad = await ac.put("/api/admin/news/settings", headers=admin_h, json=bad_payload)
                    assert r_bad.status_code in (400, 422), (
                        f"Expected 400/422 for invalid settings {bad_payload}, got {r_bad.status_code}"
                    )
        finally:
            if hasattr(engine, "shutdown_scheduler"):
                engine.shutdown_scheduler()
            elif getattr(engine, "_scheduler", None) is not None and engine._scheduler.running:
                engine._scheduler.shutdown(wait=False)

    asyncio.run(_verify_hot_scheduler_reload())


# =============================================================================
# GROUP 7: AUTOPILOT E2E `POST /api/admin/news/publish-batch`, LOGS & LIVE VRAM
# =============================================================================


def test_group7_autopilot_publish_batch_e2e_and_publish_logs(
    phase3_api_ctx: Dict[str, Any],
    monkeypatch: pytest.MonkeyPatch,
):
    """POST /api/admin/news/publish-batch (count=1) -> auto-publishes PUBLISHED onto GET /api/news & logs audit metrics."""
    client: TestClient = phase3_api_ctx["client"]
    admin_h = phase3_api_ctx["admin_headers"]

    # Mock harvester offline/empty events & digest to force TopicQueue selection deterministically
    monkeypatch.setattr(harvester_mod.internal_event_harvester, "harvest_events", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "harvest_weekly_community_digest",
        AsyncMock(return_value=None),
    )

    async def _fake_generate(**kwargs):
        return _make_clean_generated_payload(
            title=str(kwargs.get("topic") or "Chiến thuật thi đấu thể thao phong trào SPORTY"),
            sport_type=str(kwargs.get("sport_type") or "Cầu lông"),
            category=str(kwargs.get("category") or "Cẩm nang kỹ thuật"),
            cta_url=str(kwargs.get("cta_url") or "/fields"),
            cta_label=str(kwargs.get("cta_label") or "Đặt sân SPORTY ngay"),
        )

    monkeypatch.setattr(generator_mod.local_article_generator, "generate_article", _fake_generate)

    r_batch = client.post(
        "/api/admin/news/publish-batch",
        headers=admin_h,
        json={"count": 1, "force_sport": "Cầu lông"},
    )
    assert r_batch.status_code == 200
    batch = r_batch.json()
    assert batch["success"] is True
    assert batch["auto_published_count"] == 1
    assert batch["run_code"]

    # Article appears on public GET /api/news with .webp cover
    r_feed = client.get("/api/news", params={"sport": "Cầu lông"})
    assert r_feed.status_code == 200
    items = r_feed.json()["items"]
    assert len(items) == 1
    assert items[0]["status"] == "PUBLISHED"
    assert items[0]["quality_score"] >= 85
    assert ".webp?v=" in items[0]["thumbnail_url"]
    assert client.get(items[0]["thumbnail_url"]).status_code == 200

    # SportsNewsPublishLogs audit persisted
    r_logs = client.get("/api/admin/news/publish-logs", headers=admin_h)
    assert r_logs.status_code == 200
    logs = r_logs.json()["publish_logs"]
    assert len(logs) >= 1
    latest = logs[0]
    assert latest["run_code"] == batch["run_code"]
    assert latest["auto_published_count"] == 1
    assert latest["avg_quality_score"] >= 85
    assert latest["duration_ms"] > 0


def test_group7_live_5004_scheduler_and_rtx3050ti_vram_budget():
    """Verify live :5004 APScheduler jobs (newsroom_autopilot_cron + newsroom_lifecycle_ticker) and GPU VRAM < 3584 MiB."""
    # 1. Live :5004 Admin overview (signed with local JWT_SECRET)
    now_ts = int(time.time())
    admin_jwt = _build_signed_jwt(
        {"userId": 1, "role": "admin", "role_id": 1, "fullName": "Live Check", "exp": now_ts + 300},
        main_mod.JWT_SECRET,
    )
    with httpx.Client(timeout=10.0) as hc:
        r_pub = hc.get(f"{LIVE_AI_URL}/api/news", params={"limit": 10})
        assert r_pub.status_code == 200
        assert len(r_pub.json().get("items") or []) >= 5

        r_ov = hc.get(
            f"{LIVE_AI_URL}/api/admin/news/overview",
            headers={"Authorization": f"Bearer {admin_jwt}"},
        )
        assert r_ov.status_code == 200
        ov = r_ov.json()
        sched = ov["scheduler"]
        assert sched["running"] is True
        assert sched["timezone"] == "Asia/Ho_Chi_Minh"
        job_ids = {j["id"] for j in (sched.get("jobs") or [])}
        assert "newsroom_autopilot_cron" in job_ids
        assert "newsroom_lifecycle_ticker" in job_ids
        assert ov["topics_summary"]["active"] >= 60

    # 2. Live nvidia-smi VRAM check (< 3584 MiB budget on RTX 3050 Ti 4GB)
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
        text=True,
        timeout=5,
    ).strip()
    used_mib, total_mib = [int(x.strip()) for x in out.splitlines()[0].split(",")[:2]]
    assert total_mib >= 3584
    assert used_mib < 3584, f"Live VRAM {used_mib} MiB exceeded 3584 MiB hardware budget"
