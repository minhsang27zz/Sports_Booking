"""
SPORTY Autonomous AI Newsroom v2.0 — Phase 2 Editorial Gate, Semantic Dedup & WebP Covers Test Suite
File: datasets-and-tests/test_phase2_editorial_gate_dedup_and_webp_covers.py

100% isolated from live MSSQL and live disk covers (`tmp_path` SQLite + `tmp_path` media dirs).
Thoroughly covers all 6 Phase 2 verification groups:
  - Group 1: Pillow 6-Layout WebP Cover Performance & Quality (30 covers = 6 layouts x 5 sports,
             1200x630 WEBP, 8KB..350KB, avg < 250ms, 6 distinct pixel hashes/sport,
             non-repeating 12-article template rotation, FastAPI TestClient image/webp + traversal defense)
  - Group 2: Zero Hard Truncation & VN Font Protection (0 ImageFont.load_default(),
             0 hard title slicing `title[:N]`, word-boundary Vietnamese wrapping with stacked diacritics)
  - Group 3: 5-Layer Editorial Quality Gate (`evaluate_article_quality_gate`: clean 380-550 words pass,
             fabricated numbers -> UNGROUNDED_NUMERIC_CLAIM, chatbot leakage / CJK / Cyrillic / external URL)
  - Group 4: CPU Semantic Deduplication (`cosine >= 0.72` against 50 recent articles:
             paraphrased near-duplicate -> SEMANTIC_DUPLICATE_DETECTED, distinct angle -> clean pass)
  - Group 5: `harvest_weekly_community_digest()` PII Safety & Lifecycle Metadata
             (offline fallback + mocked internal responses injecting phone/email/address ->
             origin_type, category, future VN expires_at, internal cta_url, allowed_numbers, facts_bullets,
             0 phone `0\\d{9}`, 0 email addresses, 0 personal address leaks)
  - Group 6: End-to-End Integration & Hardware Budget
             (SportsNewsEngine on isolated SQLite DB -> PUBLISHED + .webp cover + category/cover_template/
             semantic_fingerprint/quality_score>=85 persisted in DB, NEEDS_REVIEW isolation,
             all 4-ai-service/app/*.py `py_compile`, RTX 3050 Ti VRAM < 3584 MiB check).
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import json
import py_compile
import re
import sqlite3
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional
from unittest.mock import AsyncMock

import httpx
import pytest
from PIL import Image, ImageDraw, ImageFont

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_ROOT = REPO_ROOT / "services" / "4-ai-service"
if str(AI_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_ROOT))

import app.extensions.internal_event_harvester as harvester_mod
import app.extensions.local_article_generator as generator_mod
import app.extensions.news_cover_renderer as cover_mod
from app.extensions.internal_event_harvester import (
    InternalEventHarvester,
    harvest_weekly_community_digest,
)
from app.extensions.local_article_generator import (
    compute_semantic_fingerprint,
    evaluate_article_quality_gate,
)
from app.extensions.news_cover_renderer import (
    COVER_TEMPLATES,
    _fit_title_block,
    _load_vn_font,
    _trim_words_to_width,
    _wrap_words_strict,
    render_editorial_cover,
    select_next_cover_template,
)
from app.extensions.sports_news_engine import SportsNewsEngine

LONG_STACKED_VN_TITLE = (
    "NÂNG TẦM CHIẾN THUẬT ĐÁNH ĐÔI CẦU LÔNG & BÍ QUYẾT GIỮ THỂ LỰC BỀN BỈ CUỐI TUẦN"
)
ALL_SIX_LAYOUTS = (
    "split_magazine",
    "stat_spotlight",
    "matchday_card",
    "tip_editorial",
    "tournament_gold",
    "minimal_court",
)
ALL_FIVE_SPORTS = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
)
VN_TZ = datetime.timezone(datetime.timedelta(hours=7))


# ---------------------------------------------------------------------------
# Isolated Fixtures & Helpers
# ---------------------------------------------------------------------------


@pytest.fixture()
def isolated_cover_dirs(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Dict[str, Path]:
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
def isolated_engine(tmp_path: Path, isolated_cover_dirs: Dict[str, Path]) -> SportsNewsEngine:
    db_path = tmp_path / "phase2_isolated_news.db"
    engine = SportsNewsEngine(sqlite_path=db_path, force_sqlite=True)
    engine.ensure_schema_migrations()
    return engine


def _make_clean_tournament_article(extra_section_prefix: str = "") -> Dict[str, Any]:
    """Build a 380-550 word clean Vietnamese editorial article grounded in entry_fee=200.000đ & 16 đội."""
    lead = f"{extra_section_prefix.strip()} " if extra_section_prefix.strip() else ""
    sec1_body = (
        f"{lead}Giải cầu lông phong trào mở rộng tại hệ thống sân SPORTY đang nhận được sự hưởng ứng sôi nổi "
        "từ cộng đồng người chơi yêu thích vận động cuối tuần. Với quy mô đúng 16 đội tranh tài chia bảng "
        "và mức lệ phí tham dự 200.000đ mỗi cặp vận động viên, giải đấu tạo ra sân chơi minh bạch, vừa túi tiền "
        "nhưng vẫn bảo đảm mặt thảm tiêu chuẩn cùng hệ thống đèn chiếu sáng chống chói chuyên nghiệp. "
        "Mỗi trận đấu là dịp quý giá để các cặp đôi cọ xát thực chiến, rèn tâm lý bản lĩnh và kết nối thêm "
        "nhiều người bạn mới có cùng niềm đam mê cầu lông."
    )
    sec2_body = (
        "Trong đánh đôi cầu lông hiện đại, sự ăn ý khi chuyển đổi giữa đội hình tấn công trước sau và đội hình "
        "phòng thủ song song quyết định trực tiếp nhịp độ của từng ván đấu. Khi đồng đội tung pha đập cầu uy lực "
        "từ cuối sân, người đứng trên cần chủ động giữ mặt vợt cao sát lưới để kịp thời chặn các đường trả cầu "
        "ngắn và gây áp lực liên tục. Ngược lại, ngay khi buộc phải nâng cầu cao sâu về cuối sân đối phương, "
        "cả hai thành viên nên lập tức tách ngang chia đều hai nửa mặt sân để bọc lót gọn gàng và hạn chế khoảng trống."
    )
    sec3_body = (
        "Để duy trì phong độ bền bỉ qua nhiều lượt trận liên tiếp cùng 16 đội giàu năng lượng, các tay vợt cần "
        "chú trọng bài khởi động động cho khớp cổ chân, khớp gối và nhóm cơ xoay vai ngay trước giờ thi đấu. "
        "Bên cạnh việc kiểm tra độ bám của giày chuyên dụng và độ căng dây vợt quen tay, bổ sung nước lọc xen kẽ "
        "điện giải từng ngụm nhỏ giữa các quãng nghỉ sẽ giúp hạn chế chuột rút, giữ cảm giác cổ tay mềm mại và "
        "độ tỉnh táo cao ở những điểm số quyết định."
    )
    return {
        "title": "Giải Cầu Lông SPORTY Mở Rộng Quy Tụ 16 Đội Tranh Tài Đầy Kịch Tính Cuối Tuần",
        "sport_type": "Cầu lông",
        "summary_bullets": [
            "Giải đấu quy tụ đúng 16 đội phong trào tranh tài sôi nổi trên hệ thống mặt sân thảm chuẩn SPORTY.",
            "Lệ phí tham dự 200.000đ mỗi đôi giúp người chơi dễ dàng góp mặt cọ xát và giao lưu cộng đồng.",
            "Làm chủ chuyển đổi đội hình công thủ và khởi động kỹ các khớp giúp duy trì thể lực bền bỉ suốt giải.",
        ],
        "sections": [
            {"heading": "Toàn cảnh giải đấu quy tụ 16 đội cùng mức lệ phí 200.000đ", "body": sec1_body},
            {"heading": "Chiến thuật chuyển đổi công thủ nhịp nhàng trong đánh đôi", "body": sec2_body},
            {"heading": "Chuẩn bị thể lực, trang bị và giữ nhịp thi đấu ổn định", "body": sec3_body},
        ],
        "court_tip": (
            "Hãy có mặt tại sân sớm để khởi động kỹ khớp cổ chân, xoay vai bằng dây kháng lực và tập phản xạ lưới "
            "cùng đồng đội trước khi bước vào trận đấu mở màn tại SPORTY."
        ),
    }


def _count_article_words(article: Dict[str, Any]) -> int:
    parts = (
        [article.get("title", "")]
        + list(article.get("summary_bullets") or [])
        + [f"{s.get('heading', '')} {s.get('body', '')}" for s in (article.get("sections") or [])]
        + [article.get("court_tip") or article.get("practical_tip") or ""]
    )
    return len(" ".join(p for p in parts if p).split())


def _build_50_recent_articles(anchor_article: Dict[str, Any]) -> List[Dict[str, Any]]:
    sports = list(ALL_FIVE_SPORTS)
    categories = (
        "Cẩm nang kỹ thuật",
        "Chiến thuật & Luật chơi",
        "Dụng cụ & Sân bãi",
        "Dinh dưỡng & Thể lực",
        "Nhịp đập cộng đồng",
    )
    recent: List[Dict[str, Any]] = []
    for idx in range(49):
        sp = sports[idx % len(sports)]
        cat = categories[idx % len(categories)]
        t = f"Chuyên đề rèn luyện {sp} kỳ {idx + 1}: Nâng cao phản xạ và sức bền thi đấu"
        bullets = [
            f"Gợi ý bài tập {sp} kỳ {idx + 1} giúp người chơi phong trào cải thiện độ dẻo dai.",
            f"Phân tích lỗi di chuyển thường gặp trên mặt sân {sp} cùng cách khắc phục nhanh.",
            "Lịch nghỉ ngơi và bổ sung điện giải hợp lý sau mỗi buổi vận động cuối tuần.",
        ]
        recent.append(
            {
                "slug": f"chuyen-de-the-thao-ky-{idx + 1}",
                "title": t,
                "sport_type": sp,
                "category": cat,
                "summary_bullets": bullets,
                "semantic_fingerprint": compute_semantic_fingerprint(t, bullets, sp, cat),
            }
        )
    recent.append(anchor_article)
    assert len(recent) == 50
    return recent


# =============================================================================
# GROUP 1: PILLOW 6-LAYOUT WEBP COVER PERFORMANCE & QUALITY (0% VRAM, < 250ms)
# =============================================================================


def test_group1_render_30_webp_covers_6_layouts_x_5_sports_quality_speed_and_distinct_hashes(
    isolated_cover_dirs: Dict[str, Path],
):
    """Render 6 layouts x 5 sports = 30 covers with long stacked-diacritic VN title; verify WEBP, 1200x630, size, speed, hashes."""
    assert tuple(COVER_TEMPLATES) == ALL_SIX_LAYOUTS

    all_render_ms: List[float] = []
    hashes_by_sport: Dict[str, set] = {sport: set() for sport in ALL_FIVE_SPORTS}
    rendered_count = 0

    for sport in ALL_FIVE_SPORTS:
        for layout in ALL_SIX_LAYOUTS:
            res = render_editorial_cover(
                slug=f"phase2-cover-{layout}-{sport}",
                title=LONG_STACKED_VN_TITLE,
                sport_type=sport,
                origin_type="AI_EVENT" if layout == "tournament_gold" else "AI_TOPIC",
                category="Chiến thuật & Luật chơi",
                template=layout,
            )
            rendered_count += 1
            out_path = Path(res["file_path"])
            assert out_path.exists() and out_path.parent == isolated_cover_dirs["covers"]
            assert res["cover_template"] == layout
            assert res["width"] == 1200
            assert res["height"] == 630

            size_bytes = int(res["size_bytes"])
            assert 8192 < size_bytes < 358400, (
                f"Cover size out of bounds for {sport}/{layout}: {size_bytes} bytes"
            )
            all_render_ms.append(float(res["render_ms"]))

            with Image.open(out_path) as img:
                assert img.format == "WEBP", f"Expected WEBP for {sport}/{layout}, got {img.format}"
                assert img.size == (1200, 630)
                pixel_hash = hashlib.sha256(img.convert("RGB").tobytes()).hexdigest()
                hashes_by_sport[sport].add(pixel_hash)

    assert rendered_count == 30
    avg_ms = sum(all_render_ms) / len(all_render_ms)
    assert avg_ms < 250.0, f"Average cover render time {avg_ms:.1f}ms exceeded 250ms budget"

    for sport, hash_set in hashes_by_sport.items():
        assert len(hash_set) == 6, (
            f"Expected 6 distinct pixel hashes across 6 layouts for {sport}, got {len(hash_set)}"
        )


def test_group1_select_next_cover_template_never_repeats_across_12_articles():
    """Verify select_next_cover_template NEVER repeats immediately preceding template across a 12-article sequence."""
    # Test chronological order (newest appended at end)
    seq_chronological: List[str] = []
    for _ in range(12):
        nxt = select_next_cover_template(
            recent_templates=seq_chronological,
            category="Cẩm nang kỹ thuật",
            origin_type="AI_TOPIC",
        )
        assert nxt in ALL_SIX_LAYOUTS
        if seq_chronological:
            assert nxt != seq_chronological[-1], (
                f"Chronological 12-article sequence repeated {nxt!r} immediately: {seq_chronological + [nxt]}"
            )
        seq_chronological.append(nxt)
    assert len(set(seq_chronological[:6])) == 6

    # Test newest-first order (newest inserted at index 0, matching DB ORDER BY published_at DESC)
    seq_newest_first: List[str] = []
    for _ in range(12):
        nxt = select_next_cover_template(
            recent_templates=seq_newest_first,
            category="Sự kiện SPORTY",
            origin_type="AI_EVENT",
        )
        assert nxt in ALL_SIX_LAYOUTS
        if seq_newest_first:
            assert nxt != seq_newest_first[0], (
                f"Newest-first 12-article sequence repeated {nxt!r} immediately: {[nxt] + seq_newest_first}"
            )
        seq_newest_first.insert(0, nxt)
    assert len(set(seq_newest_first[-6:])) == 6
    assert len(set(seq_newest_first)) == 6

    # Test production sliding-window usage (recent_templates = last 3 published, newest first)
    sliding_history: List[str] = []
    for _ in range(12):
        nxt = select_next_cover_template(
            recent_templates=sliding_history[:3],
            category="Cẩm nang kỹ thuật",
            origin_type="AI_TOPIC",
        )
        assert nxt in ALL_SIX_LAYOUTS
        if sliding_history:
            assert nxt != sliding_history[0], (
                f"Sliding-window 12-article sequence repeated {nxt!r} immediately: {[nxt] + sliding_history}"
            )
        sliding_history.insert(0, nxt)
    assert len(set(sliding_history)) >= 4


def test_group1_fastapi_cover_endpoint_serves_webp_and_blocks_path_traversal(
    isolated_cover_dirs: Dict[str, Path],
):
    """Verify FastAPI GET /api/news/covers/{filename}.webp?v=123 returns 200 image/webp and traversal returns 400/404."""
    from fastapi.testclient import TestClient
    import app.main as main_mod

    rendered = render_editorial_cover(
        slug="testclient-webp-endpoint-check",
        title=LONG_STACKED_VN_TITLE,
        sport_type="Cầu lông",
        origin_type="AI_TOPIC",
        template="split_magazine",
    )
    filename = rendered["filename"]
    assert filename.endswith(".webp")

    client = TestClient(main_mod.app)

    ok_resp = client.get(f"/api/news/covers/{filename}?v=123")
    assert ok_resp.status_code == 200
    assert ok_resp.headers.get("content-type", "").startswith("image/webp")
    assert len(ok_resp.content) > 8192

    for bad_path in (
        "/api/news/covers/..%2F..%2Fmain.py",
        "/api/news/covers/../../main.py",
        "/api/news/covers/..%5Cmain.py",
        "/api/news/covers/foo..bar.webp",
        "/api/news/covers/.hidden.webp",
        "/api/news/covers/evil.svg",
        "/api/news/covers/nonexistent-cover-xyz.webp",
    ):
        resp = client.get(bad_path)
        assert resp.status_code in (400, 404), f"Expected 400/404 for {bad_path}, got {resp.status_code}"


# =============================================================================
# GROUP 2: ZERO HARD TRUNCATION & VN FONT PROTECTION
# =============================================================================


def test_group2_static_scan_zero_load_default_and_zero_hard_title_slicing():
    """Static source scan of news_cover_renderer.py: 0 ImageFont.load_default() and 0 hard title slicing."""
    renderer_path = AI_SERVICE_ROOT / "app" / "extensions" / "news_cover_renderer.py"
    source = renderer_path.read_text(encoding="utf-8")

    assert "ImageFont.load_default" not in source, "news_cover_renderer.py must NOT call ImageFont.load_default()"
    assert ".load_default(" not in source, "news_cover_renderer.py must NOT call load_default()"

    hard_slice_hits = re.findall(r"\b(?:clean_)?title\s*\[\s*:\s*\d+\s*\]", source)
    assert hard_slice_hits == [], f"Hard title slicing detected in news_cover_renderer.py: {hard_slice_hits}"


def test_group2_vietnamese_word_wrapping_and_unicode_font_protection():
    """Unit-test VN word wrapping on long stacked-diacritic titles ensuring words are never split mid-word."""
    font_bold = _load_vn_font(42, bold=True)
    font_reg = _load_vn_font(20, bold=False)
    assert isinstance(font_bold, ImageFont.FreeTypeFont)
    assert isinstance(font_reg, ImageFont.FreeTypeFont)

    canvas = Image.new("RGBA", (1200, 630), (0, 0, 0, 255))
    draw = ImageDraw.Draw(canvas)

    sample_titles = [
        LONG_STACKED_VN_TITLE,
        "BÍ QUYẾT NÂNG CẤP CÚ GIAO BÓNG XOÁY LÊN & CHIẾN THUẬT DI CHUYỂN TỐI ƯU TRÊN SÂN TENNIS ĐẤT NỆN",
        "TỔNG KẾT GIẢI ĐẤU PICKLEBALL ĐÔI NAM NỮ MỞ RỘNG CÙNG CỘNG ĐỒNG VẬN ĐỘNG VIÊN PHONG TRÀO SPORTY CUỐI TUẦN NÀY",
    ]

    for title in sample_titles:
        orig_words = set(title.split())

        # Direct strict word wrap
        wrapped = _wrap_words_strict(draw, title, font_bold, max_width=640)
        assert wrapped
        reassembled = " ".join(wrapped).split()
        assert reassembled == title.split(), "Strict word wrapping altered or split Vietnamese words"

        # Auto-fitting multi-line title block (even under narrow widths where ellipsis trimming kicks in)
        for narrow_w in (675, 420):
            lines, fitted_font, fitted_size, line_step = _fit_title_block(
                draw,
                title,
                max_width=narrow_w,
                max_lines=3,
                start_size=50,
                min_size=26,
                max_height=265,
            )
            assert 1 <= len(lines) <= 3
            assert isinstance(fitted_font, ImageFont.FreeTypeFont)
            assert line_step >= int(fitted_size * 1.34), (
                f"line_step {line_step} too tight for stacked VN diacritics at font size {fitted_size}"
            )
            for ln in lines:
                tokens = ln.rstrip(".").split()
                for tok in tokens:
                    clean_tok = tok.rstrip(".,;:!?")
                    if clean_tok:
                        assert clean_tok in orig_words, (
                            f"Mid-word split detected in wrapped line {ln!r}: token {tok!r} not in original words"
                        )

        # Single-line word-boundary trimmer
        trimmed = _trim_words_to_width(draw, title, font_bold, max_width=400)
        for tok in trimmed.removesuffix("...").split():
            assert tok.rstrip("•-,;:/|(") in orig_words or tok in orig_words


# =============================================================================
# GROUP 3: 5-LAYER EDITORIAL QUALITY GATE (`evaluate_article_quality_gate`)
# =============================================================================


def test_group3_quality_gate_clean_grounded_article_passes():
    """Clean 380-550 word grounded article (entry_fee=200.000đ, 16 đội, 3 bullets, 3 H2, court_tip) passes >= 85 -> PUBLISHED."""
    article = _make_clean_tournament_article()
    word_count = _count_article_words(article)
    assert 380 <= word_count <= 550, f"Test fixture word count must be 380-550, got {word_count}"

    fact_sheet = {
        "title": "Giải Cầu Lông SPORTY Mở Rộng 2026",
        "sport_type": "Cầu lông",
        "category": "Sự kiện SPORTY",
        "facts_bullets": [
            "Giải đấu quy tụ tối đa 16 đội phong trào tranh tài tại SPORTY.",
            "Lệ phí tham dự: 200.000đ mỗi đôi vận động viên.",
        ],
        "allowed_numbers": ["16", "200.000đ", "2026"],
    }

    gate = evaluate_article_quality_gate(
        article,
        mode="AI_EVENT",
        topic=fact_sheet["title"],
        fact_sheet=fact_sheet,
    )
    assert gate["quality_score"] >= 85
    assert gate["critical_errors"] == []
    assert gate["auto_publish_eligible"] is True
    assert gate["recommended_status"] == "PUBLISHED"


def test_group3_quality_gate_blocks_fabricated_numbers_and_voucher():
    """Fact sheet allows only giảm 15%; article fabricates 'giảm sốc 50% chỉ còn 99.000đ với mã VIP999' -> UNGROUNDED_NUMERIC_CLAIM."""
    promo_fact_sheet = {
        "title": "Ưu đãi giờ vàng SPORTY giảm 15%",
        "sport_type": "Cầu lông",
        "category": "Sự kiện SPORTY",
        "facts_bullets": [
            "Chương trình ưu đãi giảm 15% tiền thuê sân khung giờ thấp điểm tại hệ thống SPORTY.",
            "Quy mô sự kiện giao lưu cuối tuần gồm 16 đội tham dự với lệ phí 200.000đ.",
        ],
        "allowed_numbers": ["15%", "16", "200.000đ"],
    }
    fabricated_article = _make_clean_tournament_article(
        extra_section_prefix="Đặc biệt chương trình đang giảm sốc 50% chỉ còn 99.000đ với mã VIP999 cho người đăng ký hôm nay."
    )

    gate = evaluate_article_quality_gate(
        fabricated_article,
        mode="AI_EVENT",
        topic=promo_fact_sheet["title"],
        fact_sheet=promo_fact_sheet,
    )
    assert "UNGROUNDED_NUMERIC_CLAIM" in gate["critical_errors"]
    assert gate["auto_publish_eligible"] is False
    assert gate["recommended_status"] == "NEEDS_REVIEW"
    ungrounded = " ".join(gate["ungrounded_numbers"])
    assert "50%" in ungrounded
    assert "99.000" in ungrounded
    assert "VIP999" in ungrounded


@pytest.mark.parametrize(
    "case_name,injected_snippet,expected_error_code",
    [
        (
            "chatbot_leakage",
            "Dạ anh/chị muốn đặt sân mấy giờ ạ để em kiểm tra lịch trống ngay bây giờ.",
            "CHATBOT_PERSONA_LEAKAGE",
        ),
        (
            "cjk_leakage",
            "Cộng đồng yêu thích 运动 đang tập luyện rất sôi nổi vào cuối tuần này.",
            "FOREIGN_SCRIPT_LEAKAGE",
        ),
        (
            "cyrillic_leakage",
            "Tinh thần rèn luyện Спорт giúp người chơi nâng cao sức khỏe tim mạch rõ rệt.",
            "FOREIGN_SCRIPT_LEAKAGE",
        ),
        (
            "external_press_link",
            "Người đọc có thể xem thêm tin tức thể thao tại https://vnexpress.net/the-thao-hom-nay ngay.",
            "EXTERNAL_SOURCE_LEAKAGE",
        ),
    ],
)
def test_group3_quality_gate_blocks_chatbot_cjk_cyrillic_and_external_links(
    case_name: str,
    injected_snippet: str,
    expected_error_code: str,
):
    """Chatbot leakage, CJK, Cyrillic, and external press links MUST all be blocked to NEEDS_REVIEW."""
    fact_sheet = {
        "title": "Giải Cầu Lông SPORTY Mở Rộng",
        "sport_type": "Cầu lông",
        "facts_bullets": [
            "Quy mô 16 đội tranh tài tại SPORTY.",
            "Lệ phí tham dự 200.000đ mỗi đôi.",
        ],
        "allowed_numbers": ["16", "200.000đ"],
    }
    dirty_article = _make_clean_tournament_article(extra_section_prefix=injected_snippet)
    gate = evaluate_article_quality_gate(
        dirty_article,
        mode="AI_EVENT",
        topic=fact_sheet["title"],
        fact_sheet=fact_sheet,
    )
    assert expected_error_code in gate["critical_errors"], (
        f"Case {case_name}: expected {expected_error_code} in {gate['critical_errors']}"
    )
    assert gate["auto_publish_eligible"] is False
    assert gate["recommended_status"] == "NEEDS_REVIEW"


# =============================================================================
# GROUP 4: CPU SEMANTIC DEDUPLICATION (cosine >= 0.72 AGAINST 50 ARTICLES)
# =============================================================================


def test_group4_cpu_semantic_dedup_blocks_paraphrase_and_allows_distinct_angle():
    """Against 50 recent articles, paraphrased near-duplicate is blocked (>=0.72 / >=0.80) while distinct angle passes cleanly."""
    existing_anchor = {
        "slug": "ky-thuat-danh-dink-pickleball-vung-kitchen",
        "title": "Kỹ Thuật Đánh Dink Mềm Tay Và Kiểm Soát Khu Vực Kitchen Trong Pickleball",
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "summary_bullets": [
            "Cú đánh Dink mềm tay đưa bóng rơi sát lưới vào vùng Kitchen khiến đối thủ không thể tấn công mạnh.",
            "Giữ cổ tay ổn định, gập nhẹ gối và chạm bóng phía trước thân người giúp kiểm soát quỹ đạo chính xác.",
            "Kiên nhẫn giữ nhịp rally trong vùng Kitchen mở ra cơ hội kết thúc điểm gọn gàng khi bóng nảy cao.",
        ],
    }
    existing_anchor["semantic_fingerprint"] = compute_semantic_fingerprint(
        existing_anchor["title"],
        existing_anchor["summary_bullets"],
        existing_anchor["sport_type"],
        existing_anchor["category"],
    )
    recent_50 = _build_50_recent_articles(existing_anchor)

    # 1. Paraphrased near-duplicate -> blocked with SEMANTIC_DUPLICATE_DETECTED
    paraphrased_article = {
        "title": "Bí Quyết Đánh Dink Mềm Tay Và Kiểm Soát Vùng Kitchen Trong Pickleball",
        "sport_type": "Pickleball",
        "summary_bullets": [
            "Cú đánh Dink mềm tay giúp bóng rơi sát lưới vào khu vực Kitchen khiến đối thủ khó tấn công mạnh.",
            "Giữ cổ tay ổn định, hạ trọng tâm gối và tiếp xúc bóng phía trước thân người để điều hướng chính xác.",
            "Kiên trì giữ nhịp rally quanh vùng Kitchen tạo cơ hội dứt điểm hiệu quả khi đối phương đánh bóng bổng.",
        ],
        "sections": [
            {
                "heading": "Tư thế chuẩn bị khi thực hiện cú đánh Dink trong vùng Kitchen",
                "body": (
                    "Trong bộ môn Pickleball hiện đại, kỹ thuật đánh Dink mềm tay tại ranh giới khu vực Kitchen là "
                    "nền tảng chiến thuật quan trọng bậc nhất. Khi người chơi hạ thấp trọng tâm, giữ mặt vợt hơi mở "
                    "và đưa bóng vòng cung nhẹ qua mép lưới, đối thủ buộc phải đánh bóng từ vị trí thấp và không thể "
                    "tung ra cú đập uy lực. Việc duy trì nhịp thở đều cùng bước chân nhỏ linh hoạt giúp bạn luôn sẵn "
                    "sàng phản xạ trước những pha bỏ nhỏ chéo sân liên tục."
                ),
            },
            {
                "heading": "Kiểm soát cổ tay và lực chạm bóng mềm mại",
                "body": (
                    "Sai lầm phổ biến nhất của người mới tập Pickleball là vẩy cổ tay quá nhiều khi đánh Dink, "
                    "khiến quỹ đạo bóng bay cao dễ bị đối phương dứt điểm ngay trên lưới. Thay vào đó, hãy khóa nhẹ "
                    "cổ tay và đẩy bóng bằng chuyển động êm từ khớp vai kết hợp lực nhún của hai chân để bóng rơi gọn "
                    "với độ nảy thấp, buộc đối thủ mắc lỗi tự đánh hỏng."
                ),
            },
            {
                "heading": "Chiến thuật kéo giãn đội hình đối thủ bằng Dink chéo sân",
                "body": (
                    "Khi đã làm chủ được cú Dink cơ bản, hãy luân phiên đánh chéo sân vào chân không thuận của đối thủ "
                    "để kéo họ rời khỏi vị trí trung tâm. Sự kiên nhẫn qua từng pha bóng bền tại vạch Kitchen sẽ mở ra "
                    "khoảng trống lớn dọc biên giúp bạn và đồng đội ghi điểm quyết định."
                ),
            },
        ],
        "court_tip": "Hãy luyện bài đánh Dink liên tục qua lại trong vùng Kitchen trước mỗi trận Pickleball tại SPORTY.",
    }
    gate_dup = evaluate_article_quality_gate(
        paraphrased_article,
        mode="AI_TOPIC",
        topic=paraphrased_article["title"],
        recent_articles=recent_50,
    )
    assert gate_dup["similarity_score"] >= 0.72 or gate_dup["title_similarity"] >= 0.80
    assert "SEMANTIC_DUPLICATE_DETECTED" in gate_dup["critical_errors"]
    assert gate_dup["matched_slug"] == "ky-thuat-danh-dink-pickleball-vung-kitchen"
    assert gate_dup["auto_publish_eligible"] is False
    assert gate_dup["recommended_status"] == "NEEDS_REVIEW"

    # 2. Distinct angle & category -> similarity < 0.72, passes cleanly -> PUBLISHED
    distinct_article = {
        "title": "Dinh Dưỡng Bù Điện Giải Và Phục Hồi Cơ Bắp Sau Các Trận Bóng Rổ Cường Độ Cao",
        "sport_type": "Bóng rổ",
        "summary_bullets": [
            "Uống nước pha điện giải từng ngụm nhỏ giúp bù khoáng chất natri và kali mất qua mồ hôi khi bật nhảy.",
            "Bữa ăn phục hồi sau bóng rổ nên kết hợp nguồn đạm nạc với tinh bột hấp thu chậm trong khung giờ vàng.",
            "Dành thời gian giãn cơ gân kheo, bắp chân và khớp cổ chân giúp giảm căng cứng cơ vào sáng hôm sau.",
        ],
        "sections": [
            {
                "heading": "Chiến lược bù nước và chất điện giải trong suốt trận bóng rổ",
                "body": (
                    "Thi đấu bóng rổ với nhịp độ lên công về thủ liên tục cùng hàng loạt pha bật nhảy tranh bóng "
                    "khiến cơ thể tiêu hao lượng lớn mồ hôi và khoáng chất thiết yếu như natri, kali và magiê. "
                    "Người chơi không nên đợi tới lúc khát khô mới uống mà cần bổ sung từng ngụm nhỏ nước lọc xen kẽ "
                    "dung dịch điện giải nhẹ giữa các quãng nghỉ hiệp để giữ nhịp tim ổn định và ngăn ngừa chuột rút.\n\n"
                    "Nếu thi đấu trong điều kiện thời tiết nóng ẩm hoặc sân ngoài trời, lượng nước thất thoát có thể "
                    "tăng nhanh gấp đôi so với tập nhẹ. Chuẩn bị sẵn chai nước có chia vạch dung tích giúp vận động "
                    "viên chủ động kiểm soát lượng chất lỏng nạp vào đều đặn và giữ vững sự tập trung ở hiệp cuối."
                ),
            },
            {
                "heading": "Xây dựng bữa ăn phục hồi cơ bắp khoa học sau giờ rời sân",
                "body": (
                    "Ngay sau khi kết thúc buổi thi đấu bóng rổ, cơ bắp ở trạng thái cần nạp lại nguồn glycogen dự trữ "
                    "và axit amin để sửa chữa các sợi cơ vận động mạnh. Một bữa ăn nhẹ cân bằng gồm ức gà áp chảo, trứng, "
                    "sữa chua kết hợp khoai lang hoặc bánh mì nguyên cám giúp cơ thể hồi phục nhanh mà không gây đầy bụng "
                    "hay ảnh hưởng tới giấc ngủ buổi tối.\n\n"
                    "Hạn chế các loại nước ngọt nhiều đường tinh luyện hoặc đồ ăn chiên rán nhiều dầu mỡ ngay sau khi "
                    "rời sân vì chúng làm chậm quá trình hấp thu dinh dưỡng. Bổ sung thêm trái cây tươi giàu vitamin C "
                    "và chất chống oxy hóa sẽ giúp giảm cảm giác đau mỏi cơ rõ rệt vào ngày hôm sau."
                ),
            },
            {
                "heading": "Quy trình giãn cơ tĩnh bảo vệ khớp gối và cổ chân bền bỉ",
                "body": (
                    "Những cú tiếp đất liên tục trên sàn bóng rổ tạo áp lực không nhỏ lên khớp gối, gân Achilles và "
                    "vùng lưng dưới. Dành ra vài phút thả lỏng bằng các động tác kéo giãn cơ đùi trước, cơ gân kheo "
                    "và xoay nhẹ cổ chân sẽ giúp hạ nhịp tim êm ái, giải tỏa độ căng cơ và duy trì phong độ ổn định "
                    "cho những buổi giao lưu tiếp theo.\n\n"
                    "Mỗi động tác kéo giãn nên được giữ ổn định trong khoảng hai mươi đến ba mươi giây kết hợp nhịp "
                    "thở sâu chậm rãi, tuyệt đối không giật mạnh vượt quá biên độ tự nhiên của khớp. Thói quen nhỏ "
                    "này giúp đôi chân nhẹ nhàng hơn đáng kể khi quay lại thi đấu vào cuối tuần."
                ),
            },
            {
                "heading": "Sắp xếp giấc ngủ sâu và ngày nghỉ chủ động hợp lý",
                "body": (
                    "Phục hồi toàn diện sau những trận bóng rổ căng thẳng không chỉ phụ thuộc vào thực đơn dinh dưỡng "
                    "mà còn đòi hỏi giấc ngủ chất lượng từ bảy đến tám tiếng mỗi đêm. Trong lúc ngủ sâu, cơ thể tái "
                    "tạo các vi sợi cơ bị tổn thương và củng cố phản xạ phối hợp tay mắt cho những cú ném rổ chuẩn xác.\n\n"
                    "Bên cạnh đó, hãy xen kẽ ít nhất một đến hai ngày vận động nhẹ như đi bộ thư giãn hoặc bơi chậm "
                    "giữa các buổi thi đấu cường độ cao. Phân bổ lịch tập hợp lý trên hệ thống sân SPORTY sẽ giúp "
                    "người chơi duy trì niềm vui vận động lâu dài mà không lo chấn thương quá tải."
                ),
            },
        ],
        "court_tip": "Chuẩn bị sẵn bình nước điện giải mát bên ghế chờ và giãn cơ đùi, bắp chân ngay sau trận bóng rổ trên sân SPORTY.",
    }
    gate_distinct = evaluate_article_quality_gate(
        distinct_article,
        mode="AI_TOPIC",
        topic=distinct_article["title"],
        recent_articles=recent_50,
    )
    assert gate_distinct["similarity_score"] < 0.72
    assert gate_distinct["critical_errors"] == []
    assert gate_distinct["quality_score"] >= 85
    assert gate_distinct["auto_publish_eligible"] is True
    assert gate_distinct["recommended_status"] == "PUBLISHED"


# =============================================================================
# GROUP 5: `harvest_weekly_community_digest()` PII SAFETY & LIFECYCLE METADATA
# =============================================================================


def _assert_digest_contract_and_zero_pii(digest: Dict[str, Any]) -> None:
    assert isinstance(digest, dict)
    assert digest.get("origin_type") == "AI_COMMUNITY_DIGEST"
    assert digest.get("category") == "Nhịp đập cộng đồng"

    # expires_at must be a valid future VN datetime
    raw_exp = digest.get("expires_at")
    assert isinstance(raw_exp, str) and raw_exp.strip()
    parsed_exp = datetime.datetime.fromisoformat(raw_exp)
    if parsed_exp.tzinfo is None:
        parsed_exp = parsed_exp.replace(tzinfo=VN_TZ)
    now_vn = datetime.datetime.now(VN_TZ)
    assert parsed_exp > now_vn, f"Expected future VN expires_at, got {parsed_exp} <= {now_vn}"

    # Internal CTA URL only
    cta_url = str(digest.get("cta_url") or "")
    assert cta_url.startswith("/") and not cta_url.startswith("//")

    # Grounding fields populated
    assert isinstance(digest.get("allowed_numbers"), list) and len(digest["allowed_numbers"]) >= 1
    assert isinstance(digest.get("facts_bullets"), list) and len(digest["facts_bullets"]) >= 2

    # Strict full-JSON regex scan for 0 phone numbers and 0 emails
    serialized = json.dumps(digest, ensure_ascii=False)
    phone_hits = re.findall(r"(?<!\d)0\d{9}(?!\d)", serialized)
    email_hits = re.findall(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}", serialized)
    assert phone_hits == [], f"PII phone leak in community digest JSON: {phone_hits}"
    assert email_hits == [], f"PII email leak in community digest JSON: {email_hits}"
    assert "0912345678" not in serialized
    assert "secret@gmail.com" not in serialized
    assert "123 Lê Lợi" not in serialized


def test_group5_harvest_weekly_community_digest_offline_fallback(monkeypatch: pytest.MonkeyPatch):
    """Verify module-level harvest_weekly_community_digest() offline graceful mode meets full contract & 0 PII."""

    class _OfflineClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str, *args, **kwargs):
            raise httpx.ConnectError("Offline test environment")

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _OfflineClient)
    monkeypatch.setattr(
        harvester_mod.internal_event_harvester,
        "_fetch_local_marketing_campaigns",
        AsyncMock(return_value=[]),
    )

    digest = asyncio.run(harvest_weekly_community_digest())
    _assert_digest_contract_and_zero_pii(digest)


def test_group5_harvest_weekly_community_digest_strips_injected_pii_phone_email_address(
    monkeypatch: pytest.MonkeyPatch,
):
    """Mock internal responses intentionally containing phone='0912345678', email='secret@gmail.com', address='123 Lê Lợi' -> 0 PII leaks."""

    class _FakeResp:
        def __init__(self, status_code: int, payload: Any):
            self.status_code = status_code
            self._payload = payload

        def json(self) -> Any:
            return self._payload

    class _PiiInjectedClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def get(self, url: str, *args, **kwargs):
            if url.endswith("/api/tournaments"):
                return _FakeResp(
                    200,
                    {
                        "tournaments": [
                            {
                                "id": 77,
                                "slug": "sporty-badminton-cup-2026",
                                "title": "Giải Cầu Lông SPORTY Cup — LH 0912345678 secret@gmail.com",
                                "sport_type": "badminton",
                                "status": "REGISTRATION_OPEN",
                                "branch_name": "SPORTY Quận 7",
                                "max_participants": 16,
                                "remaining_slots": 4,
                                "prize_pool_text": "10.000.000đ + Cúp vàng (secret@gmail.com)",
                                "phone": "0912345678",
                                "email": "secret@gmail.com",
                                "address": "123 Lê Lợi",
                            }
                        ]
                    },
                )
            if url.endswith("/api/leaderboard"):
                return _FakeResp(
                    200,
                    {
                        "month": "2026-12",
                        "top_elo": [
                            {
                                "full_name": "Nguyễn Hoàng Nam 0912345678",
                                "elo_rating": 1780,
                                "phone": "0912345678",
                                "email": "secret@gmail.com",
                                "address": "123 Lê Lợi",
                            }
                        ],
                        "top_fair_play": [
                            {
                                "full_name": "Trần Minh Anh secret@gmail.com",
                                "fair_play_score": 99,
                                "phone": "0912345678",
                                "email": "secret@gmail.com",
                                "address": "123 Lê Lợi",
                            }
                        ],
                    },
                )
            if url.endswith("/api/matchmaking"):
                return _FakeResp(
                    200,
                    {
                        "posts": [
                            {
                                "id": 10,
                                "sport_type": "pickleball",
                                "status": "open",
                                "title": "Kèo Pickleball tối nay gọi 0912345678",
                                "phone": "0912345678",
                                "email": "secret@gmail.com",
                                "address": "123 Lê Lợi",
                            }
                        ]
                    },
                )
            if url.endswith("/api/branches"):
                return _FakeResp(
                    200,
                    {
                        "branches": [
                            {
                                "id": 1,
                                "name": "SPORTY Quận 1 (0912345678)",
                                "phone": "0912345678",
                                "email": "secret@gmail.com",
                                "address": "123 Lê Lợi",
                            }
                        ]
                    },
                )
            return _FakeResp(200, {})

    monkeypatch.setattr(harvester_mod.httpx, "AsyncClient", _PiiInjectedClient)

    harvester = InternalEventHarvester(
        booking_service_url="http://127.0.0.1:5002",
        identity_service_url="http://127.0.0.1:5001",
    )
    monkeypatch.setattr(harvester, "_fetch_local_marketing_campaigns", AsyncMock(return_value=[]))

    digest = asyncio.run(harvester.harvest_weekly_community_digest())
    _assert_digest_contract_and_zero_pii(digest)
    assert digest["meta"]["active_tournaments_count"] == 1
    assert digest["meta"]["open_matches_count"] == 1
    assert digest["meta"]["elo_leaders_count"] == 1


# =============================================================================
# GROUP 6: END-TO-END INTEGRATION (ISOLATED SQLITE) & HARDWARE/COMPILE BUDGET
# =============================================================================


def test_group6_e2e_engine_generation_persists_published_article_and_webp_cover(
    isolated_engine: SportsNewsEngine,
    isolated_cover_dirs: Dict[str, Path],
    monkeypatch: pytest.MonkeyPatch,
):
    """End-to-end SportsNewsEngine generation on isolated SQLite DB persists PUBLISHED, .webp cover, and v2 metadata."""

    class _MockEditorialOllama:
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
            return _make_clean_tournament_article()

    monkeypatch.setattr(generator_mod.local_article_generator, "client", _MockEditorialOllama())
    monkeypatch.setattr(generator_mod.asyncio, "sleep", AsyncMock(return_value=None))

    fact_sheet = {
        "title": "Giải Cầu Lông SPORTY Mở Rộng",
        "sport_type": "Cầu lông",
        "category": "Sự kiện SPORTY",
        "facts_bullets": [
            "Giải đấu quy tụ 16 đội tranh tài sôi nổi tại SPORTY.",
            "Lệ phí tham dự: 200.000đ mỗi cặp vận động viên.",
        ],
        "allowed_numbers": ["16", "200.000đ"],
        "cta_url": "/events/giai-cau-long-sporty",
        "cta_label": "Đăng ký giải Cầu lông ngay",
    }

    res = asyncio.run(
        isolated_engine.generate_local_article(
            mode="AI_EVENT",
            sport_type="Cầu lông",
            category="Sự kiện SPORTY",
            topic=fact_sheet["title"],
            fact_sheet=fact_sheet,
            auto_gate_publish=True,
            is_manual=False,
            trigger_source="PHASE2_E2E_TEST",
        )
    )

    assert res["success"] is True
    art = res["article"]
    assert art["status"] == "PUBLISHED"
    assert art["quality_score"] >= 85
    assert art["category"] == "Sự kiện SPORTY"
    assert art["cover_template"] in ALL_SIX_LAYOUTS
    assert isinstance(art["semantic_fingerprint"], str) and len(art["semantic_fingerprint"]) > 20
    assert ".webp?v=" in str(art["thumbnail_url"])

    # Verify .webp cover file exists on isolated temp disk and is valid 1200x630 WEBP
    cover_filename = str(art["thumbnail_url"]).split("?", 1)[0].rsplit("/", 1)[-1]
    cover_file = isolated_cover_dirs["covers"] / cover_filename
    assert cover_file.is_file()
    with Image.open(cover_file) as im:
        assert im.format == "WEBP"
        assert im.size == (1200, 630)

    # Verify raw persisted row in isolated SQLite DB
    conn = isolated_engine._get_sqlite_conn()
    try:
        row = conn.execute(
            """
            SELECT status, category, cover_template, semantic_fingerprint, quality_score, thumbnail_url
            FROM SportsNewsArticles
            WHERE id = ?
            """,
            (art["id"],),
        ).fetchone()
    finally:
        conn.close()

    assert row is not None
    assert row["status"] == "PUBLISHED"
    assert row["category"] == "Sự kiện SPORTY"
    assert row["cover_template"] in ALL_SIX_LAYOUTS
    assert len(str(row["semantic_fingerprint"] or "")) > 20
    assert int(row["quality_score"]) >= 85
    assert ".webp" in str(row["thumbnail_url"])


def test_group6_all_ai_service_python_files_compile_and_vram_within_budget():
    """Verify py_compile across ALL .py files in services/4-ai-service/app/ and GPU VRAM < 3584 MiB (when GPU present)."""
    app_dir = AI_SERVICE_ROOT / "app"
    py_files = sorted(p for p in app_dir.rglob("*.py") if "__pycache__" not in p.parts)
    assert len(py_files) > 0

    compile_errors: List[str] = []
    for py_file in py_files:
        try:
            py_compile.compile(str(py_file), doraise=True)
        except Exception as exc:
            compile_errors.append(f"{py_file.name}: {exc}")
    assert compile_errors == [], "py_compile errors found:\n" + "\n".join(compile_errors)

    # Optional RTX 3050 Ti 4GB VRAM safety check
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            text=True,
            timeout=5,
        ).strip()
        vram_mib: Optional[int] = int(out.splitlines()[0].strip())
    except Exception:
        vram_mib = None

    if vram_mib is not None:
        assert vram_mib < 3584, f"GPU VRAM exceeded 3.5 GB (3584 MiB) budget: {vram_mib} MiB"
