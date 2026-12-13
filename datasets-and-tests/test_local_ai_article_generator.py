"""
SPORTY Autonomous AI Newsroom v2.0 — Comprehensive Pytest Verification Suite (Phase 5)
File: datasets-and-tests/test_local_ai_article_generator.py

100% isolated from live MSSQL & live disk covers (uses SQLite tmp_path + tmp cover/backdrop dirs).
Covers all v2.0 architecture layers and acceptance criteria:
  - Group A: 0% Scraping/Copyright Static Guard & InternalEventHarvester v2.0
             (category, expires_at, linked_entity_ref, weekly community digest,
             check_linked_entity_status, offline ConnectError fallback with 0 external URLs)
  - Group B: 5-Layer Auto-Publish Quality Gate, verified_facts grounding, CPU TF-IDF
             Semantic Dedup (< 0.72), Polite GPU Lock release during retry, and
             sporty-editorial-writer:latest defaults (LocalArticleGenerator v2.0)
  - Group C: 6-Template 1200x630 WebP Cover Engine (< 250ms warm, ?v= cache-buster,
             non-repeating rotation, skipping tiny badminton_bg.png) & Owned Backdrops CRUD
  - Group D: SportsNewsEngine v2.0 (DB CHECK blocking non-AI origin, no SeenHashes table,
             60 seeded VN topics w/ verified_facts, threshold-gated auto-publish >=85 vs <85,
             SCHEDULED->PUBLISHED & expires_at->ARCHIVED sweep, ROLLING_ARCHIVE cap,
             ARCHIVED permalink HTTP 200 vs DRAFT/NEEDS_REVIEW/SCHEDULED/HIDDEN 404)
  - Group E: FastAPI TestClient v2.0 Route, Admin Role-1 RBAC (403), linked_entity_status,
             backdrops/covers serving + anti-traversal defense.
"""

from __future__ import annotations

import ast
import asyncio
import base64
import datetime
import hashlib
import hmac
import io
import json
import re
import socket
import sqlite3
import sys
import time
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import AsyncMock

import httpx
import pytest
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_ROOT = REPO_ROOT / "services" / "4-ai-service"
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

import app.extensions.internal_event_harvester as harvester_mod
import app.extensions.local_article_generator as generator_mod
import app.extensions.news_cover_renderer as cover_mod
import app.extensions.sports_news_engine as engine_mod
from app.extensions.internal_event_harvester import (
    EDITORIAL_CATEGORIES,
    INTERNAL_ALLOWED_HOSTS,
    InternalEventHarvester,
    assert_internal_only_url,
    normalize_sport_type,
)
from app.extensions.local_article_generator import (
    DEFAULT_AUTHOR_LABEL,
    DEFAULT_EDITORIAL_MODEL,
    VALID_ORIGIN_TYPES,
    LocalArticleGenerator,
    _article_gen_lock,
    compute_semantic_fingerprint,
    max_semantic_similarity,
    validate_generated_article,
)
from app.extensions.news_cover_renderer import (
    COVER_TEMPLATES,
    _resolve_highres_backdrop,
    delete_editorial_backdrop,
    list_editorial_backdrops,
    pick_next_cover_template,
    render_editorial_cover,
    sanitize_cover_filename,
    save_editorial_backdrop,
)
from app.extensions.sports_news_engine import (
    CORE_FIVE_SPORTS,
    DEFAULT_SEED_TOPICS,
    DEFAULT_SETTINGS,
    SportsNewsEngine,
    now_vn_naive,
)


# ---------------------------------------------------------------------------
# Shared Helpers & Isolated Fixtures
# ---------------------------------------------------------------------------


def _make_valid_png_bytes(width: int = 800, height: int = 450, color=(16, 185, 129)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_valid_webp_bytes(width: int = 800, height: int = 450, color=(14, 165, 233)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="WEBP", quality=85)
    return buf.getvalue()


def _make_clean_editorial_payload(
    *,
    title: str = "Cẩm nang làm chủ bước tách chân và kiểm soát nhịp độ trên sân phong trào SPORTY",
    extra_text: str = "",
) -> Dict[str, Any]:
    suffix = f" {extra_text}".strip()
    return {
        "title": title,
        "summary_bullets": [
            "Bước tách chân đúng nhịp giúp người chơi phản xạ linh hoạt theo mọi hướng trên sân.",
            "Kiểm soát cổ tay mềm và điểm chạm ổn định giúp điều bóng chính xác suốt set đấu.",
            "Khởi động kỹ khớp cổ chân, khớp gối và vai giúp hạn chế chấn thương cuối tuần.",
        ],
        "sections": [
            {
                "heading": "Tầm quan trọng của tư thế chuẩn bị và nhịp tách chân",
                "body": (
                    "Trong thi đấu phong trào hiện đại, bước tách chân trước khoảnh khắc đối phương chạm bóng "
                    "là nền tảng giúp người chơi bứt tốc mượt mà theo cả bốn hướng trên sân. Khi trọng tâm được "
                    "hạ thấp vừa phải và dồn đều lên mũi bàn chân, bạn sẽ tiết kiệm thể lực đáng kể đồng thời "
                    "giảm áp lực lên khớp gối xuyên suốt trận đấu kéo dài.\n\n"
                    "Thực tế trên sân cho thấy nhiều tay chơi phong trào thường đứng thẳng chân và chỉ bắt đầu "
                    "chạy khi bóng đã qua lưới, dẫn tới thế bị động và phải với tay đỡ bóng thiếu ổn định. "
                    "Chỉ cần rèn thói quen bật nhẹ ngay thời điểm đối thủ vung vợt, biên độ phản xạ của bạn "
                    "sẽ cải thiện rõ rệt qua từng tuần luyện tập đều đặn."
                    + (f" {suffix}" if suffix else "")
                ),
            },
            {
                "heading": "Kiểm soát nhịp độ và đọc tình huống cùng đồng đội",
                "body": (
                    "Thay vì vội vàng dứt điểm ở những pha bóng khó, việc kiên nhẫn giữ nhịp rally và quan sát "
                    "khoảng trống trên mặt sân giúp đội bạn làm chủ hoàn toàn thế trận chiến thuật. Giao tiếp "
                    "ngắn gọn, rõ ràng giữa các thành viên là chìa khóa tránh va chạm và bọc lót hiệu quả.\n\n"
                    "Khi một người chủ động đẩy cao gây áp lực gần lưới, đồng đội phía sau cần nhanh chóng "
                    "điều chỉnh vị trí về trục giữa để bịt khoảng trống phòng thủ. Sự ăn ý trong từng bước "
                    "chuyển đổi công thủ sẽ buộc đối phương rơi vào thế chống đỡ kéo dài và dễ mắc lỗi tự đánh hỏng."
                ),
            },
            {
                "heading": "Kỹ thuật kiểm soát cổ tay và điểm chạm ổn định",
                "body": (
                    "Một cú đánh chất lượng bắt đầu từ cách thả lỏng cổ tay, giữ chắc mặt vợt ở góc chuẩn và "
                    "đón bóng ngay phía trước thân người. Khi lực được truyền liền mạch từ bàn chân qua hông "
                    "lên vai, bóng sẽ đi sâu và có quỹ đạo ổn định mà không cần dùng quá nhiều sức cánh tay.\n\n"
                    "Người chơi nên dành thêm thời gian tập lặp lại các bài điều bóng chéo sân và dọc biên ở "
                    "tốc độ trung bình trước khi tăng dần cường độ. Thói quen giữ nhịp thở đều đặn khi chạm bóng "
                    "cũng giúp giảm căng cứng cơ vai và duy trì độ chính xác cao ở những điểm số bản lề."
                ),
            },
            {
                "heading": "Lộ trình rèn luyện đều đặn và phục hồi sau trận",
                "body": (
                    "Người chơi nên dành ít nhất mười phút khởi động động trước trận và kết hợp giãn cơ tĩnh "
                    "nhẹ nhàng sau khi rời sân để cơ bắp hồi phục nhanh. Việc bổ sung nước cùng điện giải hợp lý "
                    "sẽ duy trì sự tỉnh táo và cảm giác thi đấu ổn định trong những game quyết định.\n\n"
                    "Bên cạnh thời lượng tập trên sân, giấc ngủ đủ và lịch thi đấu phân bổ hợp lý giữa các "
                    "ngày trong tuần đóng vai trò quan trọng giúp khớp cổ chân và vùng lưng dưới tránh quá tải. "
                    "Hãy ghi chú lại những điểm mạnh, điểm yếu sau mỗi buổi đánh để điều chỉnh giáo án phù hợp."
                ),
            },
        ],
        "practical_tip": (
            "Hãy luyện bài tập di chuyển hình sao kết hợp kiểm soát hơi thở trong mười phút đầu mỗi buổi "
            "ra sân cùng đồng đội trên hệ thống sân SPORTY."
        ),
    }


def _build_signed_jwt(payload: Dict[str, Any], secret: str) -> str:
    header = {"alg": "HS256", "typ": "JWT"}

    def _b64(obj: Dict[str, Any]) -> str:
        raw = json.dumps(obj, separators=(",", ":")).encode("utf-8")
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")

    h_b64 = _b64(header)
    p_b64 = _b64(payload)
    sig = hmac.new(secret.encode("utf-8"), f"{h_b64}.{p_b64}".encode("utf-8"), hashlib.sha256).digest()
    s_b64 = base64.urlsafe_b64encode(sig).rstrip(b"=").decode("ascii")
    return f"{h_b64}.{p_b64}.{s_b64}"


@pytest.fixture()
def isolated_media_dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Dict[str, Path]:
    covers_dir = tmp_path / "news_covers"
    backdrops_dir = tmp_path / "editorial_backdrops"
    covers_dir.mkdir(parents=True, exist_ok=True)
    backdrops_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(cover_mod, "NEWS_COVERS_DIR", covers_dir)
    monkeypatch.setattr(cover_mod, "EDITORIAL_BACKDROPS_DIR", backdrops_dir)
    cover_mod._COVER_BASE_CACHE.clear()
    return {"covers": covers_dir, "backdrops": backdrops_dir}


@pytest.fixture()
def isolated_engine(tmp_path: Path, isolated_media_dirs: Dict[str, Path]) -> SportsNewsEngine:
    db_path = tmp_path / "sports_news_v2_test.db"
    engine = SportsNewsEngine(sqlite_path=db_path, force_sqlite=True)
    engine.ensure_schema_migrations()
    return engine


# ===========================================================================
# GROUP A: 0% Scraping Guard & InternalEventHarvester v2.0
# ===========================================================================


def test_zero_scraping_imports_in_ai_service_modules():
    """Group 1: AST + sys.modules 0% crawl-import audit across ALL files in services/4-ai-service/app/."""
    forbidden_modules = {"feedparser", "trafilatura", "bs4", "beautifulsoup4", "beautifulsoup"}
    forbidden_re = re.compile(
        r"feedparser|trafilatura|BeautifulSoup|DIRECT_RSS_FEEDS|GOOGLE_NEWS_RSS|GOOGLE_NEWS_FEED|news\.google\.com|RSS_ONLY|vnexpress|tuoitre|dantri|thanhnien|vietnamnet|bongdaplus|sggp|batchexecute",
        re.IGNORECASE,
    )

    # 1. sys.modules runtime guard (0 forbidden crawl libs loaded)
    loaded_forbidden = [
        mod_name
        for mod_name in sys.modules
        if mod_name.split(".", 1)[0].lower() in forbidden_modules
    ]
    assert loaded_forbidden == [], f"Forbidden scraping module loaded in sys.modules: {loaded_forbidden}"

    # 2. AST import scan + text scan across ALL .py files in services/4-ai-service/app/
    app_dir = AI_SERVICE_ROOT / "app"
    py_files = sorted(p for p in app_dir.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(py_files) >= 50
    for p in py_files:
        text = p.read_text(encoding="utf-8-sig")
        hit = forbidden_re.search(text)
        assert hit is None, f"Forbidden scraping token {hit.group(0)!r} found in {p.relative_to(REPO_ROOT)}"
        tree = ast.parse(text, filename=str(p))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    root = alias.name.split(".", 1)[0].lower()
                    assert root not in forbidden_modules, f"AST Import {alias.name!r} forbidden in {p}"
            elif isinstance(node, ast.ImportFrom):
                root = (node.module or "").split(".", 1)[0].lower()
                assert root not in forbidden_modules, f"AST ImportFrom {node.module!r} forbidden in {p}"
                for alias in node.names:
                    assert alias.name.lower() not in forbidden_modules, f"AST imported name {alias.name!r} forbidden in {p}"

    # 3. requirements.txt scan
    req_text = (AI_SERVICE_ROOT / "requirements.txt").read_text(encoding="utf-8")
    assert forbidden_re.search(req_text) is None
    assert "beautifulsoup4" not in req_text.lower() and "bs4" not in req_text.lower()


def test_harvester_v2_event_enrichment_and_weekly_community_digest(monkeypatch: pytest.MonkeyPatch):
    """Verify v2.0 event enrichment (category, expires_at, linked_entity_ref) and weekly community digest."""
    assert normalize_sport_type("football") == "Bóng đá"
    assert normalize_sport_type("badminton") == "Cầu lông"
    assert normalize_sport_type("pickleball đôi nam nữ") == "Pickleball"
    assert normalize_sport_type("Quần vợt") == "Tennis"
    assert normalize_sport_type("basketball 3x3") == "Bóng rổ"

    requested_urls: List[str] = []

    class _FakeResponse:
        def __init__(self, status_code: int, payload: Any):
            self.status_code = status_code
            self._payload = payload

        def json(self) -> Any:
            return self._payload

    class _FakeAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str, *args, **kwargs):
            requested_urls.append(url)
            if url.endswith("/api/tournaments"):
                return _FakeResponse(
                    200,
                    {
                        "tournaments": [
                            {
                                "id": 101,
                                "slug": "sporty-pickleball-open-2026",
                                "title": "SPORTY Pickleball Open 2026",
                                "sport_type": "pickleball",
                                "status": "REGISTRATION_OPEN",
                                "branch_name": "SPORTY Quận 7",
                                "max_participants": 32,
                                "confirmed_count": 26,
                                "remaining_slots": 6,
                                "effective_entry_fee": 350000,
                                "prize_pool_text": "15.000.000đ + Cúp vô địch",
                                "event_start_at": "2026-12-20T08:00:00",
                                "registration_deadline": "2026-12-18T22:00:00",
                                "format": "GROUP_KNOCKOUT",
                                "banner_wide_url": "/api/ai/marketing/posters/pb_open_hero.png",
                            }
                        ]
                    },
                )
            if url.endswith("/api/promotions/active-banners"):
                return _FakeResponse(
                    200,
                    {
                        "banners": [
                            {
                                "id": 202,
                                "campaignCode": "HAPPY_BADMINTON_20",
                                "voucherCode": "CAULONG20",
                                "bannerHeadline": "Ưu Đãi Giờ Vàng Cầu Lông Giảm 20%",
                                "bannerSubtext": "Áp dụng khung giờ 10:00-15:00 tại SPORTY Thủ Đức",
                                "sportTypes": "badminton",
                                "discountPercent": 20,
                                "branchName": "SPORTY Thủ Đức",
                                "endTime": "2026-12-30T23:59:00",
                                "posterImagePath": "/api/ai/marketing/posters/badminton_20.png",
                            }
                        ]
                    },
                )
            if url.endswith("/api/leaderboard"):
                return _FakeResponse(
                    200,
                    {
                        "month": "2026-12",
                        "top_active_month": [
                            {
                                "full_name": "Nguyễn Minh Quân",
                                "favorite_sports": "tennis",
                                "bookings_count": 24,
                                "checked_in_count": 22,
                            }
                        ],
                        "top_elo": [{"full_name": "Lê Quốc Bảo", "elo_rating": 1820}],
                        "top_fair_play": [{"full_name": "Nguyễn Minh Quân", "fair_play_score": 99}],
                    },
                )
            if url.endswith("/api/matchmaking"):
                return _FakeResponse(
                    200,
                    {
                        "posts": [
                            {
                                "id": 501,
                                "sport_type": "football",
                                "status": "OPEN",
                                "branch_name": "SPORTY Quận 1",
                                "title": "Tìm 2 đồng đội đá sân 7 tối thứ Sáu",
                            }
                        ]
                    },
                )
            if url.endswith("/api/branches"):
                return _FakeResponse(200, {"branches": [{"id": 1, "name": "SPORTY Quận 1"}]})
            return _FakeResponse(404, {})

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _FakeAsyncClient)

    harvester = InternalEventHarvester(
        booking_service_url="http://127.0.0.1:5002",
        identity_service_url="http://127.0.0.1:5001",
    )
    monkeypatch.setattr(harvester, "_fetch_local_marketing_campaigns", AsyncMock(return_value=[]))

    events = asyncio.run(harvester.harvest_events(include_weather=True))
    assert len(events) >= 5
    assert all(u.startswith("http://127.0.0.1:") for u in requested_urls)

    for ev in events:
        assert ev["category"] in EDITORIAL_CATEGORIES
        assert "expires_at" in ev
        assert ev.get("linked_entity_ref")

    by_type = {ev["event_type"]: ev for ev in events}
    assert by_type["TOURNAMENT"]["linked_entity_ref"] == "TOURNAMENT:sporty-pickleball-open-2026"
    assert by_type["TOURNAMENT"]["category"] == "Sự kiện SPORTY"
    assert by_type["TOURNAMENT"]["expires_at"] is not None
    assert by_type["WEATHER"]["expires_at"] is not None

    digest = asyncio.run(harvester.harvest_weekly_community_digest())
    assert digest["category"] == "Nhịp đập cộng đồng"
    assert digest["expires_at"] is not None
    assert digest["linked_entity_ref"]
    assert isinstance(digest["fact_bullets"], list) and len(digest["fact_bullets"]) >= 2


def test_harvester_offline_degradation_and_check_linked_entity_status(monkeypatch: pytest.MonkeyPatch):
    """Verify offline ConnectError graceful fallback (0 external URLs) and live entity status detection."""
    attempted_urls: List[str] = []

    class _OfflineAsyncClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str, *args, **kwargs):
            attempted_urls.append(url)
            raise httpx.ConnectError("Service offline")

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _OfflineAsyncClient)

    harvester = InternalEventHarvester(
        booking_service_url="http://127.0.0.1:5002",
        identity_service_url="http://127.0.0.1:5001",
    )
    monkeypatch.setattr(harvester, "_fetch_local_marketing_campaigns", AsyncMock(return_value=[]))

    events = asyncio.run(harvester.harvest_events(include_weather=True))
    assert len(events) == 1
    assert events[0]["event_type"] == "WEATHER"
    assert all(u.startswith("http://127.0.0.1:") for u in attempted_urls)

    # Graceful active=True when service unreachable or empty ref
    st_offline = asyncio.run(harvester.check_linked_entity_status("TOURNAMENT:some-cup"))
    assert st_offline["active"] is True
    st_empty = asyncio.run(harvester.check_linked_entity_status(None))
    assert st_empty["active"] is True

    # Detect FULL/CANCELLED tournament -> active=False
    class _ClosedTournamentClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str, *args, **kwargs):
            class _Resp:
                status_code = 200
                content = b"{}"

                def json(self):
                    if url.endswith("/cup-da-dong"):
                        return {"tournament": {"slug": "cup-da-dong", "status": "FULL", "remaining_slots": 0}}
                    return {"tournament": {"slug": "cup-dang-mo", "status": "REGISTRATION_OPEN", "remaining_slots": 5}}

            return _Resp()

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _ClosedTournamentClient)
    st_closed = asyncio.run(harvester.check_linked_entity_status("TOURNAMENT:cup-da-dong"))
    assert st_closed["active"] is False
    assert st_closed["status"] == "FULL"

    st_open = asyncio.run(harvester.check_linked_entity_status("TOURNAMENT:cup-dang-mo"))
    assert st_open["active"] is True


# ===========================================================================
# GROUP B: 5-Layer Auto-Publish Quality Gate, verified_facts, Dedup & Polite Lock
# ===========================================================================


def test_validate_5layer_gate_rejects_leakage_spam_cjk_and_invalid_origin():
    assert len(EDITORIAL_CATEGORIES) == 6
    assert set(VALID_ORIGIN_TYPES) == {
        "ADMIN_MANUAL",
        "AI_EVENT",
        "AI_TOPIC",
        "AI_COMMUNITY_DIGEST",
        "AI_EVENT_BRIEF",
    }
    assert DEFAULT_EDITORIAL_MODEL == "sporty-editorial-writer:latest"
    assert DEFAULT_AUTHOR_LABEL == "Ban Biên Tập SPORTY"

    # Reject legacy origin 'RSS_SYNC' with ValueError
    gen = LocalArticleGenerator()
    with pytest.raises(ValueError):
        asyncio.run(
            gen.generate_article(
                mode="RSS_SYNC",
                sport_type="Bóng đá",
                topic="Test invalid origin",
            )
        )

    # Layer 1: CJK garbage rejected
    bad_cjk = _make_clean_editorial_payload(extra_text="体育运动比赛精彩")
    gate_cjk = validate_generated_article(bad_cjk, mode="AI_TOPIC", topic="Cầu lông")
    assert gate_cjk["passed"] is False
    assert gate_cjk["auto_publish_eligible"] is False

    # Layer 2: Chatbot leakage rejected
    bad_bot = _make_clean_editorial_payload(
        extra_text="Bạn muốn đặt sân ngay tối nay không? Vui lòng cung cấp ngày giờ để tôi kiểm tra."
    )
    gate_bot = validate_generated_article(bad_bot, mode="AI_TOPIC", topic="Pickleball")
    assert gate_bot["passed"] is False
    assert gate_bot["auto_publish_eligible"] is False

    # Layer 2: Gambling spam rejected
    bad_spam = _make_clean_editorial_payload(
        extra_text="Nhận định soi kèo nhà cái chuẩn xác hôm nay cùng tỷ lệ tài xỉu hấp dẫn."
    )
    gate_spam = validate_generated_article(bad_spam, mode="AI_TOPIC", topic="Bóng đá")
    assert gate_spam["passed"] is False
    assert gate_spam["auto_publish_eligible"] is False


def test_validate_verified_facts_grounding_on_ai_topic_and_event():
    """Layer 3 checks numeric grounding against verified_facts even in AI_TOPIC mode."""
    vfacts = [
        "Vợt cầu lông 4U có trọng lượng tiêu chuẩn khoảng 80–84 gram.",
        "Người mới nên chọn mức căng cước từ 9kg đến 10.5kg với lệ phí đan khoảng 200.000đ.",
    ]

    clean_art = _make_clean_editorial_payload(
        title="Chọn trọng lượng vợt cầu lông 4U và mức căng cước chuẩn cho người mới",
        extra_text="Chi phí đan cước tham khảo khoảng 200.000đ phù hợp người chơi phong trào.",
    )
    ok_gate = validate_generated_article(
        clean_art,
        mode="AI_TOPIC",
        topic="Chọn vợt cầu lông",
        verified_facts=vfacts,
    )
    assert ok_gate["passed"] is True
    assert ok_gate["ungrounded_numbers"] == []
    assert ok_gate["auto_publish_eligible"] is True

    hallucinated_topic = _make_clean_editorial_payload(
        title="Chọn vợt cầu lông giảm sốc 85% giá 9.500.000đ sau trận thắng 5-0",
        extra_text="Ưu đãi 85% trị giá 9.500.000đ sau tỷ số 5-0 không hề có trong dữ kiện chuẩn.",
    )
    bad_gate = validate_generated_article(
        hallucinated_topic,
        mode="AI_TOPIC",
        topic="Chọn vợt cầu lông",
        verified_facts=vfacts,
        min_auto_publish_score=85,
    )
    assert len(bad_gate["ungrounded_numbers"]) >= 3
    assert bad_gate["quality_score"] < 85
    assert bad_gate["auto_publish_eligible"] is False


def test_validate_layer4_cpu_tfidf_semantic_dedup_threshold():
    """Layer 4 CPU TF-IDF semantic dedup blocks near-duplicate articles (>= 0.72) from auto-publish."""
    art_a = _make_clean_editorial_payload(
        title="Kỹ thuật đánh Dink mềm tay và kiểm soát khu vực Kitchen trong Pickleball"
    )
    fp_a = compute_semantic_fingerprint(art_a["title"], art_a["summary_bullets"], "Pickleball", "Cẩm nang kỹ thuật")

    # Near-identical duplicate -> similarity >= 0.72 -> auto_publish_eligible False
    dup_sim = max_semantic_similarity(fp_a, [fp_a])
    assert dup_sim >= 0.72
    gate_dup = validate_generated_article(
        art_a,
        mode="AI_TOPIC",
        topic=art_a["title"],
        recent_fingerprints=[fp_a],
    )
    assert gate_dup["max_similarity"] >= 0.72
    assert gate_dup["auto_publish_eligible"] is False

    # Distinct topic -> similarity < 0.72 -> auto_publish_eligible True
    distinct_art = {
        "title": "Dinh dưỡng bù điện giải và giãn cơ sau các trận bóng rổ cường độ cao",
        "summary_bullets": [
            "Uống nước pha điện giải từng ngụm nhỏ giúp bù natri và kali bị mất qua mồ hôi.",
            "Bữa ăn phục hồi sau bóng rổ cần kết hợp đạm nạc với tinh bột hấp thu chậm.",
            "Giãn cơ đùi sau và bắp chân trong 8 phút giúp giảm đau nhức cơ ngày hôm sau.",
        ],
        "sections": [
            {
                "heading": "Chiến lược bù nước và điện giải trong bóng rổ",
                "body": (
                    "Thi đấu bóng rổ 3x3 hay 5x5 dưới cường độ cao khiến cơ thể mất nhiều mồ hôi và khoáng chất "
                    "quan trọng như natri, kali và magiê. Người chơi nên bổ sung nước lọc xen kẽ dung dịch điện giải "
                    "trước, trong và ngay sau hiệp đấu để tránh chuột rút và duy trì tốc độ phản xạ.\n\n"
                    "Thay vì đợi tới lúc khát mới uống một lượng lớn, hãy chia thành từng ngụm nhỏ đều đặn mỗi "
                    "quãng nghỉ hội ý giữa các hiệp. Cách tiếp nước khoa học này giúp dạ dày hấp thu êm ái, "
                    "giữ thân nhiệt ổn định và hạn chế cảm giác nặng bụng khi tăng tốc phản công nhanh."
                ),
            },
            {
                "heading": "Bữa ăn phục hồi cơ bắp sau giờ thi đấu",
                "body": (
                    "Trong khung 45 phút sau khi rời sân bóng rổ, việc nạp đủ protein từ ức gà, trứng hoặc sữa "
                    "kết hợp carbohydrate từ khoai lang và yến mạch giúp tái tạo glycogen nhanh chóng. Hạn chế "
                    "đồ uống có cồn hoặc thức ăn quá nhiều dầu mỡ để cơ thể ngủ sâu và hồi phục toàn diện.\n\n"
                    "Nếu thi đấu vào buổi tối muộn, một ly sữa chua Hy Lạp ăn kèm chuối chín hoặc sinh tố đạm "
                    "nhẹ sẽ cung cấp đủ axit amin thiết yếu mà không gây đầy bụng trước giờ đi ngủ. Bữa sáng "
                    "hôm sau nên bổ sung thêm rau xanh giàu chất chống oxy hóa nhằm giảm viêm cơ tự nhiên."
                ),
            },
            {
                "heading": "Quy trình giãn cơ tĩnh ngăn ngừa căng cứng",
                "body": (
                    "Các động tác kéo giãn cơ gân kheo, cơ tứ đầu đùi, bắp chân và vùng vai giúp nhịp tim "
                    "hạ xuống êm ái sau những pha bật nhảy tranh bóng rổ. Duy trì thói quen này mỗi buổi chơi "
                    "giúp khớp gối bền bỉ hơn cho các trận đấu cuối tuần kế tiếp.\n\n"
                    "Mỗi tư thế giãn cơ nên được giữ ổn định trong khoảng hai mươi đến ba mươi giây kết hợp "
                    "hít thở chậm sâu để giải tỏa áp lực tích tụ ở nhóm cơ chân. Không nên giật mạnh hay cố ép "
                    "biên độ vượt ngưỡng dễ chịu vì điều đó có thể gây tổn thương vi sợi cơ không đáng có."
                ),
            },
            {
                "heading": "Theo dõi giấc ngủ và nhịp sinh học cho cầu thủ phong trào",
                "body": (
                    "Phục hồi sau bóng rổ không dừng lại ở dinh dưỡng hay giãn cơ mà còn phụ thuộc lớn vào chất "
                    "lượng giấc ngủ ban đêm. Khi ngủ sâu đủ bảy đến tám tiếng, cơ thể tiết ra hormone tăng trưởng "
                    "hỗ trợ sửa chữa mô cơ và củng cố trí nhớ vận động sau những buổi tập chiến thuật.\n\n"
                    "Cầu thủ phong trào nên sắp xếp tối thiểu một đến hai ngày nghỉ chủ động xen kẽ mỗi tuần "
                    "bằng các bài đi bộ nhẹ hoặc đạp xe thả lỏng. Nhờ đó, đôi chân luôn giữ được sức bật tốt "
                    "và hạn chế tối đa nguy cơ đau gân bánh chè hay lật cổ chân."
                ),
            },
        ],
        "practical_tip": "Chuẩn bị sẵn bình nước điện giải mát và dành 8 phút giãn cơ tĩnh ngay sau trận bóng rổ.",
    }
    fp_distinct = compute_semantic_fingerprint(
        distinct_art["title"], distinct_art["summary_bullets"], "Bóng rổ", "Dinh dưỡng & Thể lực"
    )
    t0_dedup = time.perf_counter()
    sim_distinct = max_semantic_similarity(fp_distinct, [fp_a])
    dedup_ms = (time.perf_counter() - t0_dedup) * 1000.0
    assert dedup_ms < 10.0, f"CPU semantic dedup took {dedup_ms:.2f}ms (expected < 10ms)"
    assert sim_distinct < 0.72

    t0_50 = time.perf_counter()
    assert max_semantic_similarity(fp_distinct, [fp_a] * 50) < 0.72
    assert ((time.perf_counter() - t0_50) * 1000.0) < 100.0

    gate_distinct = validate_generated_article(
        distinct_art,
        mode="AI_TOPIC",
        topic=distinct_art["title"],
        recent_fingerprints=[fp_a],
    )
    assert gate_distinct["max_similarity"] < 0.72
    assert gate_distinct["auto_publish_eligible"] is True


def test_generate_article_v2_defaults_and_polite_gpu_lock_release(monkeypatch: pytest.MonkeyPatch):
    """Verify sporty-editorial-writer default, v2 output fields, and GPU lock RELEASED during retry sleep."""
    sleep_lock_states: List[bool] = []
    call_count = 0

    async def _tracked_sleep(delay: float):
        sleep_lock_states.append(_article_gen_lock.locked())

    monkeypatch.setattr(generator_mod.asyncio, "sleep", _tracked_sleep)

    class _PoliteRetryClient:
        model = "sporty-booking-agent:latest"

        async def list_available_models(self, force_refresh: bool = False):
            return {
                "online": True,
                "default_model": self.model,
                "models": [
                    {"name": "sporty-editorial-writer:latest", "size_gb": 1.9},
                    {"name": "sporty-booking-agent:latest", "size_gb": 1.9},
                ],
            }

        async def generate_json(self, **kwargs):
            nonlocal call_count
            call_count += 1
            assert kwargs["model_override"] == "sporty-editorial-writer:latest"
            assert _article_gen_lock.locked() is True
            if call_count == 1:
                return _make_clean_editorial_payload(
                    extra_text="Bạn muốn đặt sân ngay không? Vui lòng cung cấp ngày giờ."
                )
            return _make_clean_editorial_payload(
                title="Bí quyết giữ nhịp phòng thủ đôi cầu lông hiệu quả cuối tuần"
            )

    gen = LocalArticleGenerator(client=_PoliteRetryClient())
    res = asyncio.run(
        gen.generate_article(
            mode="AI_TOPIC",
            sport_type="Cầu lông",
            category="Chiến thuật & Luật chơi",
            topic="Phòng thủ đánh đôi cầu lông hiệu quả",
        )
    )
    assert call_count == 2
    assert sleep_lock_states == [False], f"GPU lock MUST be released during retry sleep, got {sleep_lock_states}"
    assert res["ai_model_used"] == "sporty-editorial-writer:latest"
    assert res["used_fallback"] is False
    assert res["category"] == "Chiến thuật & Luật chơi"
    assert res["author_label"] == "Ban Biên Tập SPORTY"
    assert res["auto_publish_eligible"] is True
    assert res["quality_score"] >= 85
    assert res["semantic_fingerprint"]


def test_generate_article_deterministic_fallback_never_auto_publishes(monkeypatch: pytest.MonkeyPatch):
    """Fallback drafts must have auto_publish_eligible=False (routed to NEEDS_REVIEW, never blind auto-publish)."""
    monkeypatch.setattr(generator_mod.asyncio, "sleep", AsyncMock(return_value=None))

    class _FailingClient:
        model = "sporty-booking-agent:latest"

        async def list_available_models(self, force_refresh: bool = False):
            return {"online": False, "default_model": self.model, "models": []}

        async def generate_json(self, **kwargs):
            return None

    gen = LocalArticleGenerator(client=_FailingClient())
    fb = asyncio.run(
        gen.generate_article(
            mode="AI_COMMUNITY_DIGEST",
            sport_type="Bóng rổ",
            topic="Tổng kết nhịp đập cộng đồng SPORTY tuần này",
            fact_bullets=["Hệ thống ghi nhận 12 kèo bóng rổ đang mở tại SPORTY Thủ Đức."],
            allow_deterministic_fallback=True,
        )
    )
    assert fb["used_fallback"] is True
    assert fb["auto_publish_eligible"] is False
    assert fb["quality_score"] < 85

    with pytest.raises(RuntimeError):
        asyncio.run(
            gen.generate_article(
                mode="AI_TOPIC",
                sport_type="Tennis",
                topic="Cải thiện cú giao bóng một",
                allow_deterministic_fallback=False,
            )
        )


# ===========================================================================
# GROUP C: 6-Template WebP Cover Engine & Owned Backdrops CRUD
# ===========================================================================


def test_cover_renderer_all_6_webp_templates_rotation_and_cache_buster(isolated_media_dirs: Dict[str, Path]):
    """Render all 6 WebP templates (1200x630), verify rotation, ?v= cache-buster, and badminton_bg.png skip."""
    assert len(COVER_TEMPLATES) == 6
    assert _resolve_highres_backdrop("Cầu lông") is None

    # Verify non-repeating template rotation across 6 consecutive picks
    picked_seq: List[str] = []
    for _ in range(6):
        nxt = pick_next_cover_template(recent_templates=picked_seq, origin_type="AI_TOPIC")
        assert nxt in COVER_TEMPLATES
        if picked_seq:
            assert nxt != picked_seq[-1]
        picked_seq.append(nxt)
    assert len(set(picked_seq)) == 6

    sports_cycle = list(CORE_FIVE_SPORTS) + ["Pickleball"]
    # First pass renders all 6 templates across all 5 sports (warming photo/font cache),
    # then verify warm render latency strictly < 250ms for every single template!
    warm_times: List[float] = []
    for pass_num in (1, 2):
        for idx, tpl in enumerate(COVER_TEMPLATES):
            sport = sports_cycle[idx]
            res = render_editorial_cover(
                slug=f"verify-v2-cover-p{pass_num}-{idx}-{tpl}",
                title=f"Tạp chí SPORTY: Chiến thuật & kỹ thuật {sport} chuẩn phong trào ({tpl})",
                sport_type=sport,
                origin_type="AI_EVENT" if tpl == "tournament_gold" else "AI_TOPIC",
                category="Cẩm nang kỹ thuật",
                template=tpl,
            )
            assert res["width"] == 1200
            assert res["height"] == 630
            assert res["cover_template"] == tpl
            assert res["size_bytes"] > 5_000
            assert re.match(r"^/api/news/covers/[a-zA-Z0-9._-]+\.webp\?v=\d+$", res["thumbnail_url"])
            if pass_num == 2:
                warm_times.append(float(res["render_ms"]))
                assert res["render_ms"] < 400.0, f"Warm template {tpl} took {res['render_ms']}ms (>= 400ms)"

            out_path = Path(res["file_path"])
            assert out_path.exists() and out_path.parent == isolated_media_dirs["covers"]
            with Image.open(out_path) as img:
                assert img.format == "WEBP"
                assert img.size == (1200, 630)
    assert (sum(warm_times) / len(warm_times)) < 250.0, f"Avg warm render too slow: {warm_times}"


def test_editorial_backdrops_crud_and_sanitize_filename(isolated_media_dirs: Dict[str, Path]):
    # Query-stripping & traversal defense
    assert sanitize_cover_filename("cover-01.webp?v=1796723600") == "cover-01.webp"
    assert sanitize_cover_filename("hero_02.png?v=999") == "hero_02.png"
    for bad in ("", "../secret.webp", "..\\a.png", "a/b.webp", ".hidden.webp", "evil.svg", "a..b.webp"):
        assert sanitize_cover_filename(bad) is None

    # Backdrops CRUD in isolated temp dir
    assert list_editorial_backdrops() == []
    with pytest.raises(ValueError):
        save_editorial_backdrop("Pickleball", b"<svg>bad</svg>", "evil.png")
    with pytest.raises(ValueError):
        save_editorial_backdrop("Pickleball", _make_valid_png_bytes(width=200, height=120), "tiny.png")

    saved = save_editorial_backdrop("Pickleball", _make_valid_png_bytes(width=900, height=520), "court_pb.png")
    assert saved["sport_type"] == "Pickleball"
    assert saved["filename"].endswith(".webp")
    assert saved["width"] >= 600

    listed = list_editorial_backdrops()
    assert len(listed) == 1 and listed[0]["filename"] == saved["filename"]
    # Owned backdrop takes precedence for Pickleball (Phase 3: stored under editorial_backdrops/{sport_key}/{filename})
    assert _resolve_highres_backdrop("Pickleball") == isolated_media_dirs["backdrops"] / saved["sport_key"] / saved["filename"]

    assert delete_editorial_backdrop(saved["filename"]) is True
    assert delete_editorial_backdrop(saved["filename"]) is False


# ===========================================================================
# GROUP D: SportsNewsEngine v2.0 (Isolated SQLite tmp_path DB)
# ===========================================================================


def test_engine_v2_schema_check_blocks_rss_sync_and_seeds_60_topics(isolated_engine: SportsNewsEngine):
    """Criterion 2 & 4: DB CHECK blocks 'RSS_SYNC', no SeenHashes table, 60 seeded topics with verified_facts."""
    sconn = isolated_engine._get_sqlite_conn()
    try:
        tables = {
            r["name"]
            for r in sconn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert "SportsNewsSeenHashes" not in tables
        assert "SportsNewsPublishLogs" in tables

        # DB CHECK constraint MUST reject 'RSS_SYNC'
        with pytest.raises(sqlite3.IntegrityError):
            sconn.execute(
                """
                INSERT INTO SportsNewsArticles (
                    slug, sport_type, category, title, summary_bullets_json, digest_content,
                    source_name, origin_type, status, published_at
                ) VALUES (
                    'blocked-rss-row', 'Bóng đá', 'Cẩm nang kỹ thuật', 'Test', '[]', 'Body',
                    'Test', 'RSS_SYNC', 'DRAFT', '2026-12-08 10:00:00'
                )
                """
            )
    finally:
        sconn.close()

    settings = isolated_engine.get_settings()
    assert settings["schema_version"] == 2
    assert settings["auto_publish_enabled"] is True
    assert settings["min_auto_publish_score"] == 85
    assert settings["publish_hours_csv"] == "5,10,15"
    assert settings["publish_minute"] == 30
    assert settings["articles_per_run"] == 1
    assert settings["max_active_articles"] == 40
    assert settings["article_model"] == "sporty-editorial-writer:latest"
    assert settings["balance_five_sports"] is True

    topics = isolated_engine.list_topics()
    assert len(DEFAULT_SEED_TOPICS) == 60
    assert len(topics) == 60
    per_sport: Dict[str, int] = {}
    for t in topics:
        per_sport[t["sport_type"]] = per_sport.get(t["sport_type"], 0) + 1
        assert t["category"] in EDITORIAL_CATEGORIES
        assert len(str(t.get("verified_facts") or "").strip()) >= 10
        assert int(t.get("cooldown_days") or 0) >= 1
    for sport in CORE_FIVE_SPORTS:
        assert per_sport.get(sport) == 12


def test_engine_v2_threshold_gated_auto_publish_and_publish_logs(
    isolated_engine: SportsNewsEngine,
    isolated_media_dirs: Dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
):
    """Criterion 3 & 4: >=85 + eligible -> auto PUBLISHED; <85 / warning -> NEEDS_REVIEW; logged to PublishLogs."""
    monkeypatch.setattr(harvester_mod.internal_event_harvester, "harvest_events", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "harvest_weekly_community_digest",
        AsyncMock(return_value=None),
    )

    score_plan = iter([
        (95, True, [], "Bài gốc đạt chuẩn tự động xuất bản trên Tạp chí SPORTY"),
        (72, False, ["Phát hiện mốc tiền chưa có trong dữ liệu sự thật nguồn."], "Bài nháp có cảnh báo số liệu cần Admin rà soát"),
    ])

    async def _fake_gen(**kwargs):
        sc, eligible, warns, title = next(score_plan)
        payload = _make_clean_editorial_payload(title=title)
        digest = "\n\n".join(f"{s['heading']}\n{s['body']}" for s in payload["sections"])
        return {
            "title": payload["title"],
            "sport_type": kwargs.get("sport_type") or "Pickleball",
            "category": kwargs.get("category") or "Cẩm nang kỹ thuật",
            "summary_bullets": payload["summary_bullets"],
            "sections": payload["sections"],
            "practical_tip": payload["practical_tip"],
            "digest_content": digest,
            "reading_time_min": 2,
            "word_count": len(digest.split()),
            "ai_model_used": "sporty-editorial-writer:latest",
            "used_fallback": False,
            "quality_score": sc,
            "quality_warnings": warns,
            "auto_publish_eligible": eligible,
            "max_similarity": 0.12,
            "semantic_fingerprint": compute_semantic_fingerprint(payload["title"], payload["summary_bullets"]),
            "author_label": "Ban Biên Tập SPORTY AI",
            "cta_url": "/fields",
            "cta_label": "Đặt sân ngay",
        }

    monkeypatch.setattr(generator_mod.local_article_generator, "generate_article", _fake_gen)

    # Batch 1: score 95 -> auto PUBLISHED
    r1 = asyncio.run(isolated_engine.run_publish_batch(trigger_source="TEST_AUTO_PASS", max_articles=1))
    assert r1["success"] is True
    assert r1["auto_published_count"] == 1
    assert r1["needs_review_count"] == 0
    assert r1["articles"][0]["status"] == "PUBLISHED"
    assert r1["articles"][0]["publish_mode"] == "AUTO"
    assert r1["articles"][0]["auto_published_at"] is not None
    assert r1["articles"][0]["thumbnail_url"].endswith(".webp") or ".webp?v=" in r1["articles"][0]["thumbnail_url"]

    # Batch 2: score 72 -> NEEDS_REVIEW (NOT in public feed)
    r2 = asyncio.run(isolated_engine.run_publish_batch(trigger_source="TEST_AUTO_GATE", max_articles=1))
    assert r2["success"] is True
    assert r2["auto_published_count"] == 0
    assert r2["needs_review_count"] == 1
    assert r2["articles"][0]["status"] == "NEEDS_REVIEW"

    # Public feed shows ONLY the auto-published article
    feed = isolated_engine.get_public_feed()
    assert feed["total"] == 1
    assert feed["items"][0]["id"] == r1["articles"][0]["id"]

    logs = isolated_engine.list_publish_logs(limit=10)
    assert len(logs) == 2
    assert logs[0]["needs_review_count"] == 1
    assert logs[1]["auto_published_count"] == 1


def test_engine_v2_sweep_scheduled_expired_rolling_archive_and_permalink(isolated_engine: SportsNewsEngine):
    """Criterion 6: SCHEDULED->PUBLISHED, expires_at->ARCHIVED, ROLLING_ARCHIVE cap, ARCHIVED permalink 200."""
    now_dt = now_vn_naive()
    past_dt = now_dt - datetime.timedelta(hours=2)
    future_dt = now_dt + datetime.timedelta(days=5)

    def _insert_row(slug: str, **overrides):
        rec = {
            "slug": slug,
            "sport_type": "Pickleball",
            "category": "Sự kiện SPORTY",
            "title": f"Bài tạp chí {slug}",
            "summary_bullets": ["Ý một.", "Ý hai.", "Ý ba."],
            "digest_content": "Nội dung bài tạp chí SPORTY kiểm thử vòng đời xuất bản và lưu trữ.",
            "thumbnail_url": "/api/news/covers/sample.webp?v=1",
            "cover_template": "split_magazine",
            "source_name": "Ban Biên Tập SPORTY AI",
            "author_label": "Ban Biên Tập SPORTY AI",
            "reading_time_min": 2,
            "is_pinned": False,
            "status": "PUBLISHED",
            "published_at": now_dt,
            "origin_type": "AI_EVENT",
            "publish_mode": "AUTO",
            "is_manual": False,
        }
        rec.update(overrides)
        return isolated_engine._insert_article_record(rec)

    due_sched = _insert_row("due-scheduled", status="SCHEDULED", scheduled_publish_at=past_dt)
    future_sched = _insert_row("future-scheduled", status="SCHEDULED", scheduled_publish_at=future_dt)
    exp_unpinned = _insert_row("expired-promo", status="PUBLISHED", expires_at=past_dt, is_pinned=False)
    exp_pinned = _insert_row("expired-pinned", status="PUBLISHED", expires_at=past_dt, is_pinned=True)
    draft_row = _insert_row("internal-draft", status="DRAFT")
    review_row = _insert_row("internal-review", status="NEEDS_REVIEW")
    hidden_row = _insert_row("internal-hidden", status="HIDDEN")

    sweep = isolated_engine.sweep_expired_and_scheduled()
    assert sweep["released_scheduled"] == 1
    assert sweep["archived_expired"] == 2

    assert isolated_engine.get_article_by_id(due_sched["id"])["status"] == "PUBLISHED"
    assert isolated_engine.get_article_by_id(future_sched["id"])["status"] == "SCHEDULED"
    assert isolated_engine.get_article_by_id(exp_unpinned["id"])["status"] == "ARCHIVED"
    # Phase 3 spec: ALL expired articles (expires_at < now_vn) archive cleanly even if pinned;
    # is_pinned=1 protects unexpired articles from ROLLING_ARCHIVE cap eviction.
    assert isolated_engine.get_article_by_id(exp_pinned["id"])["status"] == "ARCHIVED"

    # Permalink preservation: ARCHIVED hidden from feed, yet get_article_by_slug returns it with is_archived=True
    feed_slugs = {a["slug"] for a in isolated_engine.get_public_feed(limit=50)["items"]}
    assert "expired-promo" not in feed_slugs
    assert "due-scheduled" in feed_slugs

    archived_detail = isolated_engine.get_article_by_slug("expired-promo")
    assert archived_detail is not None
    assert archived_detail["is_archived"] is True
    assert archived_detail["status"] == "ARCHIVED"

    # Internal statuses MUST return None (HTTP 404 on API)
    for blocked_slug in ("future-scheduled", "internal-draft", "internal-review", "internal-hidden"):
        assert isolated_engine.get_article_by_slug(blocked_slug) is None

    # ROLLING_ARCHIVE cap (max_active_articles=10 with 12 unpinned PUBLISHED -> oldest 2 become ARCHIVED, 0 deleted)
    isolated_engine.update_settings({"max_active_articles": 10})
    for idx in range(11):
        _insert_row(
            f"rolling-pub-{idx}",
            status="PUBLISHED",
            published_at=now_dt - datetime.timedelta(minutes=idx + 1),
        )
    archived_by_cap = isolated_engine._enforce_rolling_archive_cap(10)
    assert archived_by_cap == 2
    # Verify NO hard deletes occurred — rows moved to ARCHIVED
    oldest = isolated_engine.get_article_by_slug("rolling-pub-10")
    assert oldest is not None and oldest["status"] == "ARCHIVED" and oldest["is_archived"] is True


# ===========================================================================
# GROUP E: FastAPI TestClient v2.0 Contract, RBAC & Public Permalink Tests
# ===========================================================================


@pytest.fixture()
def api_v2_ctx(isolated_engine: SportsNewsEngine, isolated_media_dirs: Dict[str, Path], monkeypatch: pytest.MonkeyPatch):
    from fastapi.testclient import TestClient
    import app.main as main_mod

    monkeypatch.setattr(main_mod, "sports_news_engine", isolated_engine)

    fake_event = {
        "event_key": "tournament:cup-tennis-mua-thu",
        "event_type": "TOURNAMENT",
        "source_event_id": "cup-tennis-mua-thu",
        "sport_type": "Tennis",
        "category": "Sự kiện SPORTY",
        "title": "Cúp Tennis Mùa Thu SPORTY Quận 7",
        "subtitle": "Còn 5/24 suất tham dự",
        "fact_bullets": [
            "Khởi tranh ngày 22/12 tại SPORTY Quận 7.",
            "Lệ phí 400.000đ mỗi cặp đôi thi đấu.",
        ],
        "existing_image_url": None,
        "cta_url": "/events/cup-tennis-mua-thu",
        "cta_label": "Đăng ký Cúp Tennis ngay",
        "expires_at": "2026-12-23T22:00:00",
        "linked_entity_ref": "TOURNAMENT:cup-tennis-mua-thu",
        "freshness_score": 95,
    }
    fake_digest = {
        "event_key": "community_digest:2026-W50",
        "event_type": "COMMUNITY_DIGEST",
        "source_event_id": "community-digest-2026-W50",
        "sport_type": "Thể thao chung",
        "category": "Nhịp đập cộng đồng",
        "title": "Nhịp Đập Cộng Đồng SPORTY Tuần 50",
        "subtitle": "Tổng kết kèo đấu và bảng xếp hạng ELO",
        "fact_bullets": ["Có 18 kèo giao lưu mở trong tuần qua."],
        "existing_image_url": None,
        "cta_url": "/matchmaking",
        "cta_label": "Tham gia sàn cáp kèo SPORTY",
        "expires_at": "2026-12-15T23:59:00",
        "linked_entity_ref": "MATCHMAKING:live",
        "freshness_score": 82,
    }

    monkeypatch.setattr(harvester_mod.internal_event_harvester, "harvest_events", AsyncMock(return_value=[fake_event]))
    monkeypatch.setattr(harvester_mod.internal_event_harvester, "get_event_by_key", AsyncMock(return_value=fake_event))
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "harvest_weekly_community_digest",
        AsyncMock(return_value=fake_digest),
    )
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "check_linked_entity_status",
        AsyncMock(return_value={"active": False, "status": "FULL", "reason": "Giải đấu đã đủ suất đăng ký"}),
    )
    monkeypatch.setattr(
        main_mod.ollama_client,
        "list_available_models",
        AsyncMock(
            return_value={
                "online": True,
                "default_model": "sporty-editorial-writer:latest",
                "models": [
                    {"name": "sporty-editorial-writer:latest", "size_gb": 1.9, "family": "qwen2", "parameter_size": "3.1B"},
                    {"name": "sporty-booking-agent:latest", "size_gb": 1.9, "family": "qwen2", "parameter_size": "3.1B"},
                ],
            }
        ),
    )

    async def _fake_gen(**kwargs):
        payload = _make_clean_editorial_payload(
            title=f"Tạp chí {kwargs.get('sport_type', 'Tennis')}: {str(kwargs.get('topic', ''))[:55]}"
        )
        digest = "\n\n".join(f"{s['heading']}\n{s['body']}" for s in payload["sections"])
        return {
            "title": payload["title"],
            "sport_type": kwargs.get("sport_type") or "Tennis",
            "category": kwargs.get("category") or "Sự kiện SPORTY",
            "summary_bullets": payload["summary_bullets"],
            "sections": payload["sections"],
            "practical_tip": payload["practical_tip"],
            "digest_content": digest,
            "reading_time_min": 2,
            "word_count": len(digest.split()),
            "ai_model_used": kwargs.get("model_override") or "sporty-editorial-writer:latest",
            "used_fallback": False,
            "quality_score": 96,
            "quality_warnings": [],
            "auto_publish_eligible": True,
            "max_similarity": 0.14,
            "semantic_fingerprint": compute_semantic_fingerprint(payload["title"], payload["summary_bullets"]),
            "author_label": "Ban Biên Tập SPORTY AI",
            "cta_url": kwargs.get("cta_url") or "/events/cup-tennis-mua-thu",
            "cta_label": kwargs.get("cta_label") or "Đăng ký ngay",
        }

    monkeypatch.setattr(generator_mod.local_article_generator, "generate_article", _fake_gen)

    now_ts = int(time.time())
    admin_jwt = _build_signed_jwt(
        {"userId": 1, "role": "admin", "role_id": 1, "fullName": "Admin QA", "exp": now_ts + 3600},
        main_mod.JWT_SECRET,
    )
    customer_jwt = _build_signed_jwt(
        {"userId": 99, "role": "user", "role_id": 3, "fullName": "Customer QA", "exp": now_ts + 3600},
        main_mod.JWT_SECRET,
    )

    return {
        "client": TestClient(main_mod.app),
        "admin_headers": {"Authorization": f"Bearer {admin_jwt}"},
        "customer_headers": {"Authorization": f"Bearer {customer_jwt}"},
        "engine": isolated_engine,
    }


def test_api_v2_admin_rbac_blocks_unauthenticated_and_customer(api_v2_ctx: Dict[str, Any]):
    client = api_v2_ctx["client"]
    cust_h = api_v2_ctx["customer_headers"]

    admin_routes = [
        ("GET", "/api/admin/news/dashboard", {}),
        ("PUT", "/api/admin/news/settings", {"json": {"min_auto_publish_score": 88}}),
        ("POST", "/api/admin/news/publish-batch", {"json": {"max_articles": 1}}),
        ("POST", "/api/admin/news/sync-now", {"json": {"max_articles": 1}}),
        ("GET", "/api/admin/news/internal-events", {}),
        ("POST", "/api/admin/news/generate-article", {"json": {"mode": "AI_TOPIC", "sport_type": "Tennis", "topic": "Test"}}),
        ("PUT", "/api/admin/news/articles/1", {"json": {"title": "New"}}),
        ("PATCH", "/api/admin/news/articles/1", {"json": {"status": "PUBLISHED"}}),
        ("POST", "/api/admin/news/articles/1/unpublish", {}),
        ("POST", "/api/admin/news/articles/1/schedule", {"json": {"scheduled_publish_at": "2026-12-25T10:00:00"}}),
        ("POST", "/api/admin/news/articles/1/regenerate-cover", {"json": {"template": "tournament_gold"}}),
        ("POST", "/api/admin/news/articles/1/upload-cover", {"files": {"file": ("a.png", _make_valid_png_bytes(), "image/png")}}),
        ("DELETE", "/api/admin/news/articles/1", {}),
        ("GET", "/api/admin/news/topics", {}),
        ("POST", "/api/admin/news/topics", {"json": {"sport_type": "Tennis", "topic_title": "Test"}}),
        ("GET", "/api/admin/news/backdrops", {}),
        ("POST", "/api/admin/news/backdrops", {"data": {"sport_type": "Tennis"}, "files": {"file": ("b.png", _make_valid_png_bytes(), "image/png")}}),
        ("GET", "/api/admin/news/publish-logs", {}),
    ]

    for method, path, kwargs in admin_routes:
        r_unauth = client.request(method, path, **kwargs)
        assert r_unauth.status_code in (401, 403), f"Unauth {method} {path} returned {r_unauth.status_code}"
        r_cust = client.request(method, path, headers=cust_h, **kwargs)
        assert r_cust.status_code == 403, f"Customer {method} {path} returned {r_cust.status_code}"


def test_api_v2_full_newsroom_contract_and_public_endpoints(api_v2_ctx: Dict[str, Any]):
    client = api_v2_ctx["client"]
    admin_h = api_v2_ctx["admin_headers"]

    # 1. GET /api/admin/news/internal-events (events + weekly_digest + ollama_models)
    r_ev = client.get("/api/admin/news/internal-events", headers=admin_h)
    assert r_ev.status_code == 200
    ev_data = r_ev.json()
    assert ev_data["ollama_online"] is True
    assert ev_data["default_model"] == "sporty-editorial-writer:latest"
    assert ev_data["weekly_digest"]["category"] == "Nhịp đập cộng đồng"
    assert len(ev_data["events"]) == 1

    # 2. POST /api/admin/news/generate-article (PUBLISH + cover_template + linked_entity_ref)
    r_gen = client.post(
        "/api/admin/news/generate-article",
        headers=admin_h,
        json={
            "mode": "AI_EVENT",
            "sport_type": "Tennis",
            "category": "Sự kiện SPORTY",
            "event_key": "tournament:cup-tennis-mua-thu",
            "cover_template": "stat_spotlight",
            "publish_action": "PUBLISH",
            "generate_cover": True,
        },
    )
    assert r_gen.status_code == 200
    art = r_gen.json()["article"]
    aid = art["id"]
    slug = art["slug"]
    assert art["status"] == "PUBLISHED"
    assert art["cover_template"] == "stat_spotlight"
    assert ".webp?v=" in art["thumbnail_url"]

    # 3. Public GET /api/news?category=... and GET /api/news/{slug} with live linked_entity_status
    r_feed = client.get("/api/news", params={"sport": "Tennis", "category": "Sự kiện SPORTY"})
    assert r_feed.status_code == 200
    assert r_feed.json()["total"] == 1

    r_detail = client.get(f"/api/news/{slug}")
    assert r_detail.status_code == 200
    d_json = r_detail.json()
    assert d_json["linked_entity_status"]["active"] is False
    assert d_json["linked_entity_status"]["status"] == "FULL"
    assert d_json["is_archived"] is False

    # 4. Public GET /api/news/covers/{filename}?v=...
    r_cov = client.get(art["thumbnail_url"])
    assert r_cov.status_code == 200
    assert r_cov.headers["content-type"] == "image/webp"
    assert "max-age=86400" in r_cov.headers.get("cache-control", "")

    # 5. Archive article -> hidden from /api/news, STILL HTTP 200 on /api/news/{slug} with is_archived=True
    r_arch = client.patch(f"/api/admin/news/articles/{aid}", headers=admin_h, json={"status": "ARCHIVED"})
    assert r_arch.status_code == 200
    assert client.get("/api/news").json()["total"] == 0
    r_arch_detail = client.get(f"/api/news/{slug}")
    assert r_arch_detail.status_code == 200
    assert r_arch_detail.json()["is_archived"] is True

    # 6. Unpublish (HIDDEN) & Schedule (SCHEDULED) -> HTTP 404 on /api/news/{slug}
    r_unpub = client.post(f"/api/admin/news/articles/{aid}/unpublish", headers=admin_h)
    assert r_unpub.status_code == 200
    assert r_unpub.json()["article"]["status"] == "HIDDEN"
    assert client.get(f"/api/news/{slug}").status_code == 404

    r_sched = client.post(
        f"/api/admin/news/articles/{aid}/schedule",
        headers=admin_h,
        json={"scheduled_publish_at": "2026-12-28T05:30:00"},
    )
    assert r_sched.status_code == 200
    assert r_sched.json()["article"]["status"] == "SCHEDULED"
    assert client.get(f"/api/news/{slug}").status_code == 404

    # 7. Regenerate cover with explicit template & Upload custom cover
    r_regen = client.post(
        f"/api/admin/news/articles/{aid}/regenerate-cover",
        headers=admin_h,
        json={"template": "tournament_gold"},
    )
    assert r_regen.status_code == 200
    assert r_regen.json()["article"]["cover_template"] == "tournament_gold"
    assert client.get(r_regen.json()["article"]["thumbnail_url"]).status_code == 200

    r_up_bad = client.post(
        f"/api/admin/news/articles/{aid}/upload-cover",
        headers=admin_h,
        files={"file": ("evil.png", b"not-a-png", "image/png")},
    )
    assert r_up_bad.status_code == 400
    r_up_ok = client.post(
        f"/api/admin/news/articles/{aid}/upload-cover",
        headers=admin_h,
        files={"file": ("custom.webp", _make_valid_webp_bytes(), "image/webp")},
    )
    assert r_up_ok.status_code == 200
    assert client.get(r_up_ok.json()["thumbnail_url"]).status_code == 200

    # 8. Backdrops CRUD + Public GET /api/news/backdrops/{filename}
    r_bd_up = client.post(
        "/api/admin/news/backdrops",
        headers=admin_h,
        data={"sport_type": "Tennis"},
        files={"file": ("tennis_court.png", _make_valid_png_bytes(width=900, height=520), "image/png")},
    )
    assert r_bd_up.status_code == 200
    bd = r_bd_up.json()["backdrop"]
    assert bd["preview_url"].startswith("/api/news/backdrops/")
    assert client.get(bd["preview_url"]).status_code == 200
    assert client.get("/api/admin/news/backdrops", headers=admin_h).json()["total"] == 1
    assert client.delete(f"/api/admin/news/backdrops/{bd['filename']}", headers=admin_h).status_code == 200

    # 9. Topics CRUD with verified_facts & cooldown_days + Publish Batch + Publish Logs + Dashboard
    r_tp_create = client.post(
        "/api/admin/news/topics",
        headers=admin_h,
        json={
            "sport_type": "Pickleball",
            "category": "Cẩm nang kỹ thuật",
            "topic_title": "Kỹ thuật giữ thăng bằng khi đón bóng volley trên lưới",
            "verified_facts": "Vùng Kitchen rộng 2.13m tính từ lưới mỗi bên; không được đánh volley khi chân chạm vạch.",
            "cooldown_days": 21,
            "priority": 9,
        },
    )
    assert r_tp_create.status_code == 200
    tid = r_tp_create.json()["topic"]["id"]
    assert r_tp_create.json()["topic"]["cooldown_days"] == 21
    assert client.patch(f"/api/admin/news/topics/{tid}", headers=admin_h, json={"status": "PAUSED"}).status_code == 200
    assert client.delete(f"/api/admin/news/topics/{tid}", headers=admin_h).status_code == 200

    r_batch = client.post("/api/admin/news/publish-batch", headers=admin_h, json={"max_articles": 1})
    assert r_batch.status_code == 200
    assert r_batch.json()["auto_published_count"] == 1

    r_logs = client.get("/api/admin/news/publish-logs", headers=admin_h)
    assert r_logs.status_code == 200
    assert len(r_logs.json()["publish_logs"]) >= 1

    r_dash = client.get("/api/admin/news/dashboard", headers=admin_h)
    assert r_dash.status_code == 200
    dash = r_dash.json()
    assert len(dash["topics"]) == 60
    assert len(dash["categories"]) == 6
    assert len(dash["cover_templates"]) == 6
    assert len(dash["publish_logs"]) >= 1


def test_api_v2_covers_and_backdrops_path_traversal_defense(api_v2_ctx: Dict[str, Any]):
    client = api_v2_ctx["client"]
    for prefix in ("/api/news/covers", "/api/news/backdrops"):
        assert client.get(f"{prefix}/malicious.svg").status_code == 400
        assert client.get(f"{prefix}/.hidden.webp").status_code == 400
        assert client.get(f"{prefix}/foo..bar.webp").status_code == 400
        assert client.get(f"{prefix}/..%2F..%2Fmain.py").status_code in (400, 404)
        assert client.get(f"{prefix}/missing-file-2026.webp").status_code == 404


# ===========================================================================
# GROUP 6 & 7: AIR-GAPPED OFFLINE PROOF ("RÚT DÂY MẠNG") & 13-HOST FIREWALL
# ===========================================================================


def test_group6_air_gapped_offline_proof_zero_external_packets(
    isolated_engine: SportsNewsEngine,
    isolated_media_dirs: Dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
):
    """Group 6 ('Rút Dây Mạng'): Block ALL sockets outside 13 internal hosts; run full TopicQueue -> Local Ollama -> 5-Layer Gate -> WebP."""
    allowed_socket_hosts = set(INTERNAL_ALLOWED_HOSTS) | {"::1", "0.0.0.0", ""}
    external_attempts: List[str] = []

    orig_create_connection = socket.create_connection
    orig_getaddrinfo = socket.getaddrinfo

    def _norm_host(raw_host) -> str:
        if isinstance(raw_host, (bytes, bytearray)):
            return raw_host.decode("ascii", errors="ignore").strip().lower()
        return str(raw_host or "").strip().lower()

    def _airgap_create_connection(address, *args, **kwargs):
        raw_h = address[0] if isinstance(address, (tuple, list)) else address
        host = _norm_host(raw_h)
        if host not in allowed_socket_hosts:
            external_attempts.append(f"create_connection:{host}")
            raise AssertionError(f"EXTERNAL_NETWORK_LEAK_DETECTED: create_connection({host!r})")
        return orig_create_connection(address, *args, **kwargs)

    def _airgap_getaddrinfo(host, port, *args, **kwargs):
        h = _norm_host(host)
        if h not in allowed_socket_hosts:
            external_attempts.append(f"getaddrinfo:{h}")
            raise AssertionError(f"EXTERNAL_NETWORK_LEAK_DETECTED: getaddrinfo({h!r})")
        return orig_getaddrinfo(host, port, *args, **kwargs)

    monkeypatch.setattr(socket, "create_connection", _airgap_create_connection)
    monkeypatch.setattr(socket, "getaddrinfo", _airgap_getaddrinfo)
    # Force empty events/digest so SportsNewsEngine MUST pull a seeded TopicQueue entry w/ verified_facts
    monkeypatch.setattr(harvester_mod.internal_event_harvester, "harvest_events", AsyncMock(return_value=[]))
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "harvest_weekly_community_digest",
        AsyncMock(return_value=None),
    )

    topics = isolated_engine.list_topics(sport="Pickleball", is_active=True)
    assert len(topics) >= 12 and all(len(t["verified_facts"]) >= 80 for t in topics)

    batch = asyncio.run(
        isolated_engine.run_autopilot_publish_batch(
            trigger_source="AIRGAP_OFFLINE_PROOF",
            count=1,
            force_sport="Pickleball",
            use_llm=True,
        )
    )
    assert external_attempts == [], f"External Internet packet attempted during air-gapped cycle: {external_attempts}"
    assert batch["success"] is True
    assert batch["attempted_count"] == 1
    assert batch["auto_published_count"] + batch["needs_review_count"] == 1

    all_articles = isolated_engine.list_admin_articles(limit=10)["articles"]
    assert len(all_articles) == 1
    art = all_articles[0]
    assert art["origin_type"] == "AI_TOPIC"
    assert art["ai_model_used"] == "sporty-editorial-writer:latest"
    assert art.get("source_url") is None
    assert ".webp?v=" in (art.get("thumbnail_url") or "")
    cover_fname = art["thumbnail_url"].split("?", 1)[0].rsplit("/", 1)[-1]
    assert (isolated_media_dirs["covers"] / cover_fname).is_file()


def test_group7_internal_only_firewall_13_hosts_and_external_blocks():
    """Group 7: Verify INTERNAL_ALLOWED_HOSTS contains all 13 SPORTY hosts & assert_internal_only_url blocks external APIs/press."""
    expected_13_hosts = {
        "localhost",
        "127.0.0.1",
        "host.docker.internal",
        "api-gateway",
        "1-identity-catalog-service",
        "2-booking-service",
        "3-payment-service",
        "4-ai-service",
        "identity-catalog-service",
        "booking-service",
        "payment-service",
        "ai-service",
        "ollama",
    }
    assert set(INTERNAL_ALLOWED_HOSTS) == expected_13_hosts
    assert len(INTERNAL_ALLOWED_HOSTS) == 13

    for host in sorted(expected_13_hosts):
        url = f"http://{host}:5002/api/health"
        assert assert_internal_only_url(url) == url

    for ext_url in (
        "https://vnexpress.net/the-thao.rss",
        "https://news.google.com/rss",
        "https://api.openai.com/v1/chat/completions",
        "https://generativelanguage.googleapis.com/v1/models",
        "https://sggp.org.vn/the-thao/",
    ):
        with pytest.raises(ValueError, match="EXTERNAL_INTERNET_FETCH_FORBIDDEN"):
            assert_internal_only_url(ext_url)
