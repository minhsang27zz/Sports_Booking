"""
SPORTY Autonomous AI Newsroom v2.0 — Phase 1 RSS Decommission & 0% Scraping Audit
File: datasets-and-tests/test_phase1_rss_decommission_audit.py

Verifies complete decommission of legacy RSS/newspaper scraping infrastructure:
  1. Static audit across `services/4-ai-service/app/`, `services/4-ai-service/requirements.txt`,
     and `frontend/src/` confirming ZERO forbidden scraping libraries/terms.
  2. Dedicated editorial persona Modelfile (`services/4-ai-service/Modelfile.sporty-editorial`)
     exists and inherits `FROM sporty-booking-agent:latest` (0 MB VRAM swap).
  3. Live MSSQL `sporty_ai_db` integrity audit (with clean rolled-back constraint probe):
     - 0 non-AI rows in `dbo.SportsNewsArticles`
     - `CK_SportsNewsArticles_OriginOnlyAI` exists and rejects invalid `origin_type`
     - Legacy `dbo.SportsNewsSeenHashes` table dropped
     - >= 5 `PUBLISHED` original AI articles covering all 5 core sports.
"""

from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any, Dict, List

import pymssql
import pytest
from dotenv import load_dotenv

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
AI_APP_DIR = AI_SERVICE_DIR / "app"
AI_REQUIREMENTS_FILE = AI_SERVICE_DIR / "requirements.txt"
EDITORIAL_MODELFILE = AI_SERVICE_DIR / "Modelfile.sporty-editorial"
FRONTEND_SRC_DIR = REPO_ROOT / "frontend" / "src"

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

CORE_FIVE_SPORTS = ("Bóng đá", "Cầu lông", "Pickleball", "Tennis", "Bóng rổ")
VALID_AI_ORIGINS = ("ADMIN_MANUAL", "AI_EVENT", "AI_TOPIC", "AI_COMMUNITY_DIGEST", "AI_EVENT_BRIEF")

FORBIDDEN_SCRAPING_TERMS = (
    "feedparser",
    "trafilatura",
    "BeautifulSoup",
    "DIRECT_RSS_FEEDS",
    "GOOGLE_NEWS_RSS",
    "GOOGLE_NEWS_FEED",
    "news.google.com",
    "RSS_ONLY",
    "vnexpress",
    "tuoitre",
    "dantri",
    "thanhnien",
    "batchexecute",
    "Đọc bài gốc",
)

FORBIDDEN_SCRAPING_RE = re.compile(
    "|".join(re.escape(term) for term in FORBIDDEN_SCRAPING_TERMS),
    re.IGNORECASE,
)

SCANNABLE_TEXT_SUFFIXES = {
    ".py",
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".mjs",
    ".cjs",
    ".css",
    ".scss",
    ".html",
    ".json",
    ".txt",
    ".yml",
    ".yaml",
}


def _db_connect(db_name: str = "sporty_ai_db"):
    return pymssql.connect(
        server=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "1433")),
        user=os.getenv("DB_USER", "sa"),
        password=os.getenv("DB_PASSWORD", "123456"),
        database=db_name,
        timeout=15,
        login_timeout=15,
    )


def _db_query(sql_text: str, params: tuple = (), db_name: str = "sporty_ai_db") -> List[Dict[str, Any]]:
    conn = _db_connect(db_name)
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql_text, params)
            return cur.fetchall() or []
    finally:
        conn.close()


def _scan_directory_for_forbidden_terms(base_dir: Path) -> List[str]:
    assert base_dir.is_dir(), f"Expected directory to exist: {base_dir}"
    violations: List[str] = []
    scanned_count = 0
    for path in sorted(base_dir.rglob("*")):
        if not path.is_file():
            continue
        if any(part in {"__pycache__", "node_modules", ".git", "dist", "build"} for part in path.parts):
            continue
        if path.suffix.lower() not in SCANNABLE_TEXT_SUFFIXES:
            continue
        scanned_count += 1
        content = path.read_text(encoding="utf-8", errors="ignore")
        for line_no, line in enumerate(content.splitlines(), start=1):
            match = FORBIDDEN_SCRAPING_RE.search(line)
            if match:
                rel = path.relative_to(REPO_ROOT).as_posix()
                violations.append(f"{rel}:{line_no}: matched forbidden term {match.group(0)!r}")
    assert scanned_count > 0, f"No scannable source files found under {base_dir}"
    return violations


# =============================================================================
# 1. STATIC 0% SCRAPING / PRESS AUDIT
# =============================================================================


def test_zero_scraping_terms_in_ai_service_app():
    """All files in services/4-ai-service/app/ must contain 0 forbidden scraping libs or press terms."""
    violations = _scan_directory_for_forbidden_terms(AI_APP_DIR)
    assert violations == [], "Forbidden scraping/press references found in 4-ai-service/app:\n" + "\n".join(violations)


def test_zero_scraping_libs_in_ai_service_requirements():
    """services/4-ai-service/requirements.txt must contain 0 scraping packages (feedparser, trafilatura, BeautifulSoup, etc.)."""
    assert AI_REQUIREMENTS_FILE.is_file(), f"Missing {AI_REQUIREMENTS_FILE}"
    req_text = AI_REQUIREMENTS_FILE.read_text(encoding="utf-8")
    hits = FORBIDDEN_SCRAPING_RE.findall(req_text)
    assert hits == [], f"Forbidden scraping terms found in requirements.txt: {hits}"
    assert "beautifulsoup4" not in req_text.lower()
    assert "bs4" not in req_text.lower()


def test_zero_scraping_terms_in_frontend_src():
    """All files in frontend/src/ must contain 0 forbidden scraping terms or 'Đọc bài gốc' UI leftovers."""
    violations = _scan_directory_for_forbidden_terms(FRONTEND_SRC_DIR)
    assert violations == [], "Forbidden scraping/press references found in frontend/src:\n" + "\n".join(violations)


# =============================================================================
# 2. EDITORIAL MODELFILE INHERITANCE AUDIT
# =============================================================================


def test_editorial_modelfile_exists_and_inherits_booking_agent():
    """services/4-ai-service/Modelfile.sporty-editorial must exist and inherit FROM sporty-booking-agent:latest."""
    assert EDITORIAL_MODELFILE.is_file(), f"Missing Modelfile: {EDITORIAL_MODELFILE}"
    content = EDITORIAL_MODELFILE.read_text(encoding="utf-8")
    from_lines = [line.strip() for line in content.splitlines() if line.strip().upper().startswith("FROM ")]
    assert from_lines, "Modelfile.sporty-editorial is missing a FROM directive"
    assert from_lines[0] == "FROM sporty-booking-agent:latest", (
        f"Expected 'FROM sporty-booking-agent:latest' (shared GGUF, 0 MB VRAM swap), got {from_lines[0]!r}"
    )
    assert "SYSTEM" in content, "Modelfile.sporty-editorial must define a dedicated editorial SYSTEM prompt"


# =============================================================================
# 3. LIVE MSSQL sporty_ai_db DECOMMISSION & CHECK CONSTRAINT AUDIT
# =============================================================================


def test_live_mssql_zero_non_ai_rows_and_seen_hashes_dropped():
    """Verify sporty_ai_db has 0 non-self-created articles, 0 source_url rows, and legacy dbo.SportsNewsSeenHashes is dropped."""
    non_ai_rows = _db_query(
        """
        SELECT COUNT(*) AS cnt
        FROM dbo.SportsNewsArticles
        WHERE origin_type IS NULL
           OR origin_type NOT IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
           OR source_url IS NOT NULL
        """
    )[0]["cnt"]
    assert int(non_ai_rows) == 0, f"Expected 0 non-self-created/external rows in dbo.SportsNewsArticles, found {non_ai_rows}"

    seen_hashes_obj = _db_query("SELECT OBJECT_ID(N'dbo.SportsNewsSeenHashes', N'U') AS obj_id")[0]["obj_id"]
    assert seen_hashes_obj is None, "Legacy table dbo.SportsNewsSeenHashes must be dropped"


def test_live_mssql_origin_check_constraint_blocks_invalid_origin():
    """Verify CK_SportsNews_SelfCreatedOrigin exists and rejects non-self-created origin_type (rolled back)."""
    constraints = _db_query(
        """
        SELECT name, is_disabled
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
          AND name = N'CK_SportsNews_SelfCreatedOrigin'
        """
    )
    assert len(constraints) == 1, "CHECK constraint CK_SportsNews_SelfCreatedOrigin is missing"
    assert int(constraints[0]["is_disabled"]) == 0, "CK_SportsNews_SelfCreatedOrigin must be enabled"

    conn = _db_connect()
    blocked_by_check = False
    try:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    INSERT INTO dbo.SportsNewsArticles (
                        slug, sport_type, category, title, summary_bullets_json, digest_content,
                        source_name, origin_type, status, published_at
                    ) VALUES (
                        'phase1-audit-invalid-origin-probe', N'Bóng đá', N'Cẩm nang kỹ thuật',
                        N'Audit Probe', N'[]', N'Audit Probe Body',
                        N'Audit', 'RSS_SYNC', 'DRAFT', SYSDATETIME()
                    )
                    """
                )
                conn.rollback()
            except Exception as exc:
                blocked_by_check = True
                assert "CK_SportsNews_SelfCreatedOrigin" in str(exc) or "CHECK" in str(exc).upper()
                conn.rollback()
    finally:
        conn.close()

    assert blocked_by_check is True, "CK_SportsNews_SelfCreatedOrigin MUST block invalid origin_type='RSS_SYNC'"


def test_live_mssql_published_ai_articles_cover_all_five_sports():
    """Verify >= 5 PUBLISHED original AI articles in sporty_ai_db covering all 5 core sports."""
    rows = _db_query(
        """
        SELECT id, slug, sport_type, origin_type, status
        FROM dbo.SportsNewsArticles
        WHERE status = 'PUBLISHED'
        """
    )
    assert len(rows) >= 5, f"Expected >= 5 PUBLISHED AI articles in sporty_ai_db, found {len(rows)}"

    for row in rows:
        assert row["origin_type"] in VALID_AI_ORIGINS, (
            f"Published article id={row['id']} has non-AI origin_type={row['origin_type']!r}"
        )

    covered_sports = {str(r.get("sport_type") or "").strip() for r in rows}
    missing = [sport for sport in CORE_FIVE_SPORTS if sport not in covered_sports]
    assert missing == [], f"Live PUBLISHED AI articles are missing core sports: {missing} (found: {covered_sports})"
