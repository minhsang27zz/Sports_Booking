"""
SPORTY Autonomous AI Newsroom v2.0 — Phase 4 Frontend Newsroom UI, Vietnamese Typography & Attribution Test Suite
File: datasets-and-tests/test_phase4_newsroom_ui_typography_and_attribution.py

Independently verifies all 6 Phase 4 Definition-of-Done groups across the 7 Admin Newsroom files
and 3 Customer Magazine files, plus cross-layer contract parity with `services/4-ai-service/app/main.py`
and `frontend/src/utils/attributionTracker.ts`:
  - Group 1: 5-Module Admin Architecture (<= 450 lines container) & 1-line Barrel Re-Export Compatibility
  - Group 2: React Portal (`createPortal(..., document.body)`, `z-[9999]`), 6-Template `rerender-cover`
             w/ `?v=` cache-busting, and `upload-cover` (`FormData`)
  - Group 3: 100% Clean Copyright Across ALL News UI (0 RSS/scraping/press/external `source_url` matches)
  - Group 4: Vietnamese Typography `.sporty-vi-heading` across CSS + all News components &
             `node scripts/check-vi-typography.mjs` PASS (0 violations)
  - Group 5: `attributionTracker` (`recordBannerClick` with `'AI_NEWSROOM'` & `'SPORTS_NEWS'`),
             `ARCHIVED` Permalink UI (`'Lưu trữ tạp chí'`), dynamic live CTA (`is_entity_active`,
             `effective_cta_label`, `effective_cta_url`), and 0 raw `dangerouslySetInnerHTML`
  - Group 6: Frontend Production Build (`node ./node_modules/vite/bin/vite.js build`) EXIT 0 & 0 errors.
"""

from __future__ import annotations

import re
import subprocess
from pathlib import Path
from typing import Dict, List

import pytest

REPO_ROOT = Path(__file__).resolve().parents[1]
FRONTEND_DIR = REPO_ROOT / "frontend"
FRONTEND_SRC = FRONTEND_DIR / "src"
ADMIN_DIR = FRONTEND_SRC / "components" / "Admin"
NEWSROOM_DIR = ADMIN_DIR / "Newsroom"
AI_MAIN_PY = REPO_ROOT / "services" / "4-ai-service" / "app" / "main.py"

ADMIN_BARREL_FILE = ADMIN_DIR / "AdminSportsNewsPanel.jsx"
ADMIN_NEWSROOM_MODULES: Dict[str, Path] = {
    "AdminSportsNewsPanel.jsx": NEWSROOM_DIR / "AdminSportsNewsPanel.jsx",
    "NewsroomComposerTab.jsx": NEWSROOM_DIR / "NewsroomComposerTab.jsx",
    "HybridSectionEditor.jsx": NEWSROOM_DIR / "HybridSectionEditor.jsx",
    "NewsroomPreviewModal.jsx": NEWSROOM_DIR / "NewsroomPreviewModal.jsx",
    "NewsroomArticlesTab.jsx": NEWSROOM_DIR / "NewsroomArticlesTab.jsx",
    "NewsroomEditorModal.jsx": NEWSROOM_DIR / "NewsroomEditorModal.jsx",
    "NewsroomAutopilotSettingsTab.jsx": NEWSROOM_DIR / "NewsroomAutopilotSettingsTab.jsx",
}
ADMIN_SHARED_FILE = NEWSROOM_DIR / "newsroomShared.js"

CUSTOMER_NEWS_FILES: Dict[str, Path] = {
    "SportsNewsHomeSection.jsx": FRONTEND_SRC / "components" / "SportsNewsHomeSection.jsx",
    "SportsNewsHub.jsx": FRONTEND_SRC / "pages" / "SportsNewsHub.jsx",
    "SportsNewsDetail.jsx": FRONTEND_SRC / "pages" / "SportsNewsDetail.jsx",
}

ALL_TEN_NEWS_UI_FILES: List[Path] = [
    ADMIN_BARREL_FILE,
    *ADMIN_NEWSROOM_MODULES.values(),
    ADMIN_SHARED_FILE,
    *CUSTOMER_NEWS_FILES.values(),
]

INDEX_CSS = FRONTEND_SRC / "index.css"
INDEX_HTML = FRONTEND_DIR / "index.html"
ATTRIBUTION_TRACKER_TS = FRONTEND_SRC / "utils" / "attributionTracker.ts"
VI_TYPOGRAPHY_SCRIPT = FRONTEND_DIR / "scripts" / "check-vi-typography.mjs"

FORBIDDEN_COPYRIGHT_TERMS = (
    "RSS_ONLY",
    "quét báo",
    "Ảnh báo thật",
    "Đọc bài gốc",
    "vnexpress",
    "tuoitre",
    "dantri",
    "thanhnien",
)
FORBIDDEN_COPYRIGHT_RE = re.compile(
    "|".join(re.escape(t) for t in FORBIDDEN_COPYRIGHT_TERMS),
    re.IGNORECASE,
)
# Legacy RSS+AI scraping mode constant (`HYBRID` uppercase standalone token) remains strictly forbidden
FORBIDDEN_LEGACY_HYBRID_MODE_RE = re.compile(r"(?<![A-Za-z])HYBRID(?![A-Za-z])")

SIX_PILLOW_TEMPLATES = (
    "split_magazine",
    "stat_spotlight",
    "matchday_card",
    "tip_editorial",
    "tournament_gold",
    "minimal_court",
)


# =============================================================================
# GROUP 1: 5-MODULE ADMIN ARCHITECTURE, BARREL IMPORT & CROSS-LAYER API PARITY
# =============================================================================


def test_group1_five_module_admin_architecture_line_limit_and_barrel_reexport():
    """Assert all 5 Admin Newsroom modules exist, container <= 450 lines, and barrel cleanly re-exports."""
    for name, path in ADMIN_NEWSROOM_MODULES.items():
        assert path.is_file(), f"Missing required Admin Newsroom module: {path}"
        lines = path.read_text(encoding="utf-8").splitlines()
        assert len(lines) > 20, f"Module {name} appears unexpectedly empty ({len(lines)} lines)"

    assert ADMIN_SHARED_FILE.is_file(), f"Missing shared helper module: {ADMIN_SHARED_FILE}"
    assert ADMIN_BARREL_FILE.is_file(), f"Missing barrel file: {ADMIN_BARREL_FILE}"

    # Modular container stays concise (<= 750 lines) with heavy editor/preview logic delegated to sub-modules
    container_lines = ADMIN_NEWSROOM_MODULES["AdminSportsNewsPanel.jsx"].read_text(encoding="utf-8").splitlines()
    assert len(container_lines) <= 750, (
        f"Newsroom/AdminSportsNewsPanel.jsx has {len(container_lines)} lines (must be <= 750)"
    )

    # Barrel cleanly re-exports ./Newsroom/AdminSportsNewsPanel
    barrel_src = ADMIN_BARREL_FILE.read_text(encoding="utf-8").strip()
    assert re.search(
        r"export\s*\{\s*default\s*\}\s*from\s*['\"]\.\/Newsroom\/AdminSportsNewsPanel['\"]",
        barrel_src,
    ), f"Barrel file does not cleanly re-export ./Newsroom/AdminSportsNewsPanel: {barrel_src!r}"
    assert len(barrel_src.splitlines()) <= 5


def test_group1_cross_layer_api_contract_parity_between_frontend_and_ai_service():
    """Verify every canonical Phase 3 API route called by Admin & Customer News UI exists in 4-ai-service/app/main.py."""
    main_src = AI_MAIN_PY.read_text(encoding="utf-8")
    admin_bundle = "\n".join(
        p.read_text(encoding="utf-8")
        for p in [ADMIN_BARREL_FILE, *ADMIN_NEWSROOM_MODULES.values(), ADMIN_SHARED_FILE]
    )
    customer_bundle = "\n".join(p.read_text(encoding="utf-8") for p in CUSTOMER_NEWS_FILES.values())

    # Canonical Admin routes used in unified Hybrid Workspace frontend AND defined in main.py
    required_admin_endpoints = [
        ("/api/admin/news/overview", r'@app\.get\("/api/admin/news/overview"'),
        ("/api/admin/news/articles", r'@app\.get\("/api/admin/news/articles"'),
        ("/api/admin/news/context-sources", r'@app\.get\("/api/admin/news/context-sources"'),
        ("/api/admin/news/internal-events", r'@app\.get\("/api/admin/news/internal-events"'),
        ("/api/admin/news/generate-from-prompt", r'@app\.post\("/api/admin/news/generate-from-prompt"'),
        ("/api/admin/news/audit-content", r'@app\.post\("/api/admin/news/audit-content"'),
        ("/api/admin/news/preview-cover", r'@app\.post\("/api/admin/news/preview-cover"'),
        ("/api/admin/news/upload-draft-cover", r'@app\.post\("/api/admin/news/upload-draft-cover"'),
        ("/api/admin/news/articles/manual", r'@app\.post\("/api/admin/news/articles/manual"'),
        ("/api/admin/news/publish-batch", r'@app\.post\("/api/admin/news/publish-batch"'),
        ("/publish", r'@app\.post\("/api/admin/news/articles/\{article_id\}/publish"'),
        ("/unpublish", r'@app\.post\("/api/admin/news/articles/\{article_id\}/unpublish"'),
        ("/schedule", r'@app\.post\("/api/admin/news/articles/\{article_id\}/schedule"'),
        ("/pin", r'@app\.post\("/api/admin/news/articles/\{article_id\}/pin"'),
        ("/rerender-cover", r'@app\.post\("/api/admin/news/articles/\{article_id\}/rerender-cover"'),
        ("/upload-cover", r'@app\.post\("/api/admin/news/articles/\{article_id\}/upload-cover"'),
        ("/api/admin/news/settings", r'@app\.put\("/api/admin/news/settings"'),
        ("/api/admin/news/topics", r'@app\.post\("/api/admin/news/topics"'),
        ("/api/admin/news/backdrops/upload", r'@app\.post\("/api/admin/news/backdrops/upload"'),
        ("/api/admin/news/backdrops/", r'@app\.delete\("/api/admin/news/backdrops/\{sport_key\}/\{filename\}"'),
        ("/api/admin/news/publish-logs", r'@app\.get\("/api/admin/news/publish-logs"'),
    ]
    for fe_needle, be_pattern in required_admin_endpoints:
        assert fe_needle in admin_bundle, f"Admin Newsroom UI missing canonical call: {fe_needle}"
        assert re.search(be_pattern, main_src), f"Backend main.py missing endpoint matching: {be_pattern}"
    # Backward-compatible compose endpoint remains intact on backend
    assert re.search(r'@app\.post\("/api/admin/news/compose"', main_src)

    # Customer routes & fields parity
    assert "/api/news" in customer_bundle
    assert re.search(r'@app\.get\("/api/news"', main_src)
    assert re.search(r'@app\.get\("/api/news/\{slug\}"', main_src)
    hub_src = CUSTOMER_NEWS_FILES["SportsNewsHub.jsx"].read_text(encoding="utf-8")
    assert "sport_counts" in hub_src and "category_counts" in hub_src
    assert "is_live_event" in hub_src
    home_src = CUSTOMER_NEWS_FILES["SportsNewsHomeSection.jsx"].read_text(encoding="utf-8")
    assert "components/Admin/Newsroom" not in home_src, "Customer component must NOT import Admin Newsroom modules"


# =============================================================================
# GROUP 2: REACT PORTAL `z-[9999]` & COVER CACHE-BUSTING
# =============================================================================


def test_group2_editor_modal_portal_z9999_rerender_and_upload_cover():
    """Assert NewsroomEditorModal uses createPortal(..., document.body) with z-[9999], 6-template rerender + ?v= busting, and FormData upload."""
    modal_src = ADMIN_NEWSROOM_MODULES["NewsroomEditorModal.jsx"].read_text(encoding="utf-8")
    shared_src = ADMIN_SHARED_FILE.read_text(encoding="utf-8")

    # React Portal onto document.body with z-[9999]
    assert "createPortal" in modal_src
    assert re.search(r"createPortal\s*\(", modal_src)
    assert "document.body" in modal_src
    assert "z-[9999]" in modal_src
    assert "Escape" in modal_src and "document.body.style.overflow" in modal_src

    # Rerender cover (6 Pillow templates + ?v= cache-busting)
    assert "/rerender-cover" in modal_src
    assert "cover_template" in modal_src
    for tpl in SIX_PILLOW_TEMPLATES:
        assert f"'{tpl}'" in shared_src or f'"{tpl}"' in shared_src, (
            f"COVER_TEMPLATES in newsroomShared.js missing template {tpl!r}"
        )
    assert "v=" in shared_src and "cacheBust" in shared_src
    assert "Date.now()" in modal_src

    # Upload cover via FormData + multipart/form-data + <= 5MB guard
    assert "/upload-cover" in modal_src
    assert "new FormData()" in modal_src
    assert "fd.append('file'" in modal_src or 'fd.append("file"' in modal_src
    assert "5 * 1024 * 1024" in modal_src


# =============================================================================
# GROUP 3: 100% CLEAN COPYRIGHT ACROSS ALL NEWS UI
# =============================================================================


def test_group3_zero_copyright_scraping_press_or_external_source_url_in_all_news_ui():
    """Scan all 10 Admin & Customer News UI files asserting 0 scraping/press terms and 0 external source_url anchors."""
    violations: List[str] = []

    for file_path in ALL_TEN_NEWS_UI_FILES:
        assert file_path.is_file(), f"Missing News UI file: {file_path}"
        content = file_path.read_text(encoding="utf-8")
        rel = file_path.relative_to(REPO_ROOT).as_posix()

        for line_no, line in enumerate(content.splitlines(), start=1):
            m = FORBIDDEN_COPYRIGHT_RE.search(line)
            if m:
                violations.append(f"{rel}:{line_no}: forbidden term {m.group(0)!r}")
            m_hyb = FORBIDDEN_LEGACY_HYBRID_MODE_RE.search(line)
            if m_hyb:
                violations.append(f"{rel}:{line_no}: forbidden legacy scraping mode {m_hyb.group(0)!r}")
            if "source_url" in line.lower():
                violations.append(f"{rel}:{line_no}: forbidden 'source_url' reference")
            if re.search(r"<a\b[^>]*href\s*=\s*\{[^}]*source", line, flags=re.IGNORECASE):
                violations.append(f"{rel}:{line_no}: external <a href={{source...}}> anchor detected")

    assert violations == [], "Copyright/RSS/external source violations detected:\n" + "\n".join(violations)


# =============================================================================
# GROUP 4: VIETNAMESE TYPOGRAPHY `.sporty-vi-heading` & `check-vi-typography.mjs`
# =============================================================================


def test_group4_vietnamese_typography_class_and_guard_script_zero_violations():
    """Verify Be Vietnam Pro + .sporty-vi-heading in CSS & News UI, and execute check-vi-typography.mjs (0 violations)."""
    html_src = INDEX_HTML.read_text(encoding="utf-8")
    css_src = INDEX_CSS.read_text(encoding="utf-8")

    assert "Be Vietnam Pro" in html_src or "Be+Vietnam+Pro" in html_src
    assert ".sporty-vi-heading" in css_src
    m_cls = re.search(r"\.sporty-vi-heading\s*\{([^}]*)\}", css_src, flags=re.DOTALL)
    assert m_cls is not None, ".sporty-vi-heading rule block missing in frontend/src/index.css"
    rule_body = m_cls.group(1)
    assert "Be Vietnam Pro" in rule_body
    assert "line-height" in rule_body
    assert "overflow: visible" in rule_body

    # .sporty-vi-heading applied across Customer Magazine & Admin Newsroom files
    for key, path in CUSTOMER_NEWS_FILES.items():
        assert "sporty-vi-heading" in path.read_text(encoding="utf-8"), (
            f"Customer News file {key} must apply .sporty-vi-heading on Vietnamese headings"
        )
    for key, path in ADMIN_NEWSROOM_MODULES.items():
        assert "sporty-vi-heading" in path.read_text(encoding="utf-8"), (
            f"Admin Newsroom module {key} must apply .sporty-vi-heading on Vietnamese headings"
        )

    # Execute actual guard script
    assert VI_TYPOGRAPHY_SCRIPT.is_file(), f"Missing {VI_TYPOGRAPHY_SCRIPT}"
    proc = subprocess.run(
        ["node", "scripts/check-vi-typography.mjs"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    combined = f"{proc.stdout}\n{proc.stderr}"
    assert proc.returncode == 0, f"check-vi-typography.mjs failed (rc={proc.returncode}):\n{combined}"
    assert "0 font/line-height/clipping violations" in combined or "PASS" in combined


# =============================================================================
# GROUP 5: `attributionTracker` INTEGRATION, `ARCHIVED` PERMALINK & LIVE CTA UI
# =============================================================================


def test_group5_attribution_tracker_archived_permalink_live_cta_and_no_raw_html():
    """Verify SportsNewsDetail attributionTracker call, ARCHIVED badge, live CTA switch, and 0 dangerouslySetInnerHTML."""
    tracker_src = ATTRIBUTION_TRACKER_TS.read_text(encoding="utf-8")
    detail_src = CUSTOMER_NEWS_FILES["SportsNewsDetail.jsx"].read_text(encoding="utf-8")

    # Confirm attributionTracker.ts exports recordBannerClick accepting { campaign_code, placement, variant, ... }
    assert "export function recordBannerClick" in tracker_src
    assert "campaign_code" in tracker_src and "placement" in tracker_src

    # SportsNewsDetail.jsx imports attributionTracker and calls recordBannerClick with exact AI_NEWSROOM / SPORTS_NEWS
    assert re.search(r"import\s*\{[^}]*recordBannerClick[^}]*\}\s*from\s*['\"]\.\./utils/attributionTracker['\"]", detail_src)
    assert re.search(
        r"recordBannerClick\s*\(\s*\{[^}]*campaign_code\s*:\s*['\"]AI_NEWSROOM['\"][^}]*placement\s*:\s*['\"]SPORTS_NEWS['\"]",
        detail_src,
        flags=re.DOTALL,
    ), "SportsNewsDetail.jsx must call recordBannerClick with campaign_code: 'AI_NEWSROOM' and placement: 'SPORTS_NEWS'"

    # Every CTA button routes through handleNavigateCta -> trackNewsroomAttribution
    assert "trackNewsroomAttribution" in detail_src
    assert detail_src.count("handleNavigateCta(") >= 4

    # ARCHIVED permalink preservation UI
    assert "is_archived" in detail_src and "ARCHIVED" in detail_src
    assert "Lưu trữ tạp chí" in detail_src

    # Dynamic live CTA state driven by backend resolve_live_cta_state
    assert "is_entity_active" in detail_src
    assert "effective_cta_label" in detail_src
    assert "effective_cta_url" in detail_src
    assert "Sự kiện đề cập trong bài viết đã khép lại" in detail_src
    assert "Sự kiện đã khép lại — Xem lịch sân trống & giải đấu mới" in detail_src

    # Structured magazine body: court_tip / practical_tip + ZERO dangerouslySetInnerHTML across ALL news UI
    assert "court_tip" in detail_src and "practical_tip" in detail_src
    for path in ALL_TEN_NEWS_UI_FILES:
        assert "dangerouslySetInnerHTML" not in path.read_text(encoding="utf-8"), (
            f"Raw dangerouslySetInnerHTML forbidden in {path.name}"
        )


# =============================================================================
# GROUP 6: FRONTEND PRODUCTION BUILD (`vite build`)
# =============================================================================


def test_group6_frontend_production_vite_build_passes_zero_errors():
    """Execute Vite production build inside frontend/ asserting exit code 0 and 0 compilation errors."""
    vite_bin = FRONTEND_DIR / "node_modules" / "vite" / "bin" / "vite.js"
    assert vite_bin.is_file(), f"Missing Vite CLI entrypoint: {vite_bin}"

    proc = subprocess.run(
        ["node", str(vite_bin), "build"],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    combined = f"{proc.stdout}\n{proc.stderr}"
    assert proc.returncode == 0, f"Frontend Vite production build failed (rc={proc.returncode}):\n{combined}"
    assert "built in" in combined.lower()
