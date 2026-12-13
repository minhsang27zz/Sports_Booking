"""
SPORTY - Local Fixtures, Results & Standings Store (Stage 4, Component 2)
File: services/4-ai-service/app/extensions/sports_fixtures_store.py

Kho lịch thi đấu / kết quả / bảng xếp hạng lưu trên máy (Air-Gap Safe):
- MSSQL `sporty_ai_db` (`dbo.SportsFixtures`, `dbo.SportsStandings`) + SQLite parity
  (`SportsFixtures`, `SportsStandings`) trong cùng file fallback của Tòa soạn.
- Ghi: MSSQL (nếu kết nối được) + luôn ghi gương sang SQLite để tra cứu khi DB chính/mạng tắt.
- Đọc: ảnh chụp RAM (hợp nhất MSSQL + SQLite theo `external_key`, ưu tiên bản `synced_at` mới hơn)
  -> mọi hàm tra cứu chạy CPU thuần < 10ms.
- Chỉ lưu SỐ LIỆU có cấu trúc: đội, giờ đá, tỉ số, phút / cầu thủ / loại sự kiện, chỉ số đội.
  Mọi giá trị chứa đường dẫn bị từ chối (Admin) hoặc tước bỏ (đồng bộ). Ràng buộc
  `CK_SportsFixtures_no_urls` khóa ở tầng DB.
"""

from __future__ import annotations

import copy
import csv
import datetime
import hashlib
import io
import json
import logging
import os
import re
import sqlite3
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

logger = logging.getLogger("sporty_fixtures_store")

VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
SERVICE_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = SERVICE_ROOT / "data"
DEFAULT_SQLITE_PATH = DATA_DIR / "sports_news_fallback.db"
SPORTS_ENTITIES_KB_PATH = DATA_DIR / "sports_entities_kb.json"

STALE_AFTER_HOURS = 24.0
SNAPSHOT_TTL_SECONDS = 120.0
MSSQL_RETRY_AFTER_SECONDS = 120.0
NATURAL_KEY_WINDOW_HOURS = 36.0
MAX_CSV_BYTES = 1_000_000
MAX_CSV_ROWS = 2000

FIXTURE_STATUSES = ("UPCOMING", "LIVE", "FINISHED")
DATA_SOURCES = ("SYNC_SCOREBOARD", "ADMIN_MANUAL", "ADMIN_CSV")
DEFAULT_SPORT = "Bóng đá"

# 8 giải hỗ trợ đồng bộ (cùng slug với Tầng C) + nhãn hiển thị tiếng Việt
COMPETITION_LABELS: Dict[str, str] = {
    "eng.1": "Ngoại hạng Anh (Premier League)",
    "uefa.champions": "UEFA Champions League",
    "esp.1": "La Liga",
    "ita.1": "Serie A",
    "ger.1": "Bundesliga",
    "fra.1": "Ligue 1",
    "uefa.europa": "UEFA Europa League",
    "vie.1": "V-League 1",
}

_COMPETITION_ALIASES: Dict[str, Tuple[str, ...]] = {
    "eng.1": (
        "premier league", "ngoai hang anh", "epl", "english premier league",
        "ngoai hang anh (premier league)", "giai ngoai hang anh", "nha", "eng.1",
    ),
    "uefa.champions": (
        "champions league", "uefa champions league", "cup c1", "c1", "ucl",
        "champion league", "uefa.champions",
    ),
    "uefa.europa": ("europa league", "uefa europa league", "cup c2", "c2", "uel", "uefa.europa"),
    "esp.1": ("la liga", "laliga", "vdqg tay ban nha", "primera division", "esp.1"),
    "ita.1": ("serie a", "seriea", "vdqg y", "giai vdqg italia", "vdqg italia", "ita.1"),
    "ger.1": ("bundesliga", "vdqg duc", "giai bong da duc", "ger.1"),
    "fra.1": ("ligue 1", "vdqg phap", "ligue1", "fra.1"),
    "vie.1": (
        "v-league 1", "v-league", "v.league", "v.league 1", "vleague", "v league", "v league 1",
        "vdqg viet nam", "vie.1",
    ),
}

# Viết tắt phổ biến của Admin Việt Nam (bổ sung cho sports_entities_kb.json)
_EXTRA_TEAM_ALIASES: Dict[str, str] = {
    "mu": "Manchester United",
    "m.u": "Manchester United",
    "man u": "Manchester United",
    "manchester utd": "Manchester United",
    "mc": "Manchester City",
    "spurs": "Tottenham Hotspur",
    "psg": "Paris Saint-Germain",
    "bayern": "Bayern Munich",
    "bayern munchen": "Bayern Munich",
    "internazionale": "Inter Milan",
    "inter": "Inter Milan",
    "atletico de madrid": "Atletico Madrid",
    "atletico": "Atletico Madrid",
    "dortmund": "Borussia Dortmund",
    "leverkusen": "Bayer Leverkusen",
}

# Token quá chung không được dùng để khớp mờ tên đội
_GENERIC_TEAM_TOKENS = frozenset({
    "fc", "cf", "ac", "as", "sc", "clb", "the", "united", "city", "real", "club", "de", "la",
    "manchester", "athletic", "sporting", "fk", "afc", "cd", "ud", "rc", "ss", "ssc", "vfb", "vfl",
})

_URL_LIKE_RE = re.compile(
    r"(?:https?:|ftp:|//|www\.|\b[a-z0-9-]+\.(?:com|net|org|vn|io|co|uk|info|biz|tv|me|app|xyz)\b|"
    r"\S+\.(?:png|jpe?g|gif|svg|webp)\b)",
    re.IGNORECASE,
)

_VN_FOLD_TRANS = str.maketrans({"đ": "d", "Đ": "d"})

# ---------------------------------------------------------------------------
# Runtime configuration & state
# ---------------------------------------------------------------------------

_STATE_LOCK = threading.RLock()
_CONFIG: Dict[str, Any] = {
    "sqlite_path": DEFAULT_SQLITE_PATH,
    "force_sqlite": os.getenv("SPORTY_FIXTURES_FORCE_SQLITE", "0").strip().lower() in ("1", "true", "yes", "on"),
}
_SCHEMA_READY: Dict[str, bool] = {"sqlite": False, "mssql": False}
_MSSQL_DOWN_UNTIL: List[float] = [0.0]
_SNAPSHOT: Dict[str, Any] = {"loaded_at": 0.0, "fixtures": [], "standings": {}, "source": "EMPTY"}
_TEAM_ALIAS_CACHE: Dict[str, Any] = {}


def configure_store(
    sqlite_path: Optional[Any] = None,
    force_sqlite: Optional[bool] = None,
) -> Dict[str, Any]:
    """Cấu hình đường dẫn SQLite / ép chạy SQLite (dùng cho test cô lập). Reset cache & schema flags."""
    with _STATE_LOCK:
        if sqlite_path is not None:
            _CONFIG["sqlite_path"] = Path(sqlite_path)
        if force_sqlite is not None:
            _CONFIG["force_sqlite"] = bool(force_sqlite)
        _SCHEMA_READY["sqlite"] = False
        _SCHEMA_READY["mssql"] = False
        _MSSQL_DOWN_UNTIL[0] = 0.0
        invalidate_cache()
        return {"sqlite_path": str(_CONFIG["sqlite_path"]), "force_sqlite": bool(_CONFIG["force_sqlite"])}


def reset_store() -> Dict[str, Any]:
    """Khôi phục cấu hình mặc định (SQLite fallback path + env SPORTY_FIXTURES_FORCE_SQLITE)."""
    env_force = os.getenv("SPORTY_FIXTURES_FORCE_SQLITE", "0").strip().lower() in ("1", "true", "yes", "on")
    return configure_store(sqlite_path=DEFAULT_SQLITE_PATH, force_sqlite=env_force)


def invalidate_cache() -> None:
    with _STATE_LOCK:
        _SNAPSHOT["loaded_at"] = 0.0


def _sync_state_path() -> Path:
    return Path(_CONFIG["sqlite_path"]).parent / "fixtures_sync_state.json"


def _read_sync_state() -> Dict[str, Any]:
    p = _sync_state_path()
    try:
        if p.is_file():
            data = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def record_sync_result(
    *,
    success: bool,
    error: Optional[str] = None,
    per_league: Optional[Dict[str, Any]] = None,
    provider: Optional[str] = None,
) -> Dict[str, Any]:
    """Lưu trạng thái lần đồng bộ gần nhất (thời điểm thử, thành công, lỗi) vào file JSON nhỏ cạnh DB SQLite."""
    with _STATE_LOCK:
        state = _read_sync_state()
        now_s = _iso_vn(now_vn_naive())
        state["last_attempt_at"] = now_s
        if success:
            state["last_success_at"] = now_s
        state["last_error"] = (str(error)[:200] if error else None)
        if per_league is not None:
            state["per_league"] = _scrub_value(per_league)
        if provider:
            state["provider"] = str(provider)[:60]
        try:
            p = _sync_state_path()
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        except Exception as exc:
            logger.debug("[FixturesStore] sync state write warning: %s", exc)
        return state


# ---------------------------------------------------------------------------
# Text / time helpers
# ---------------------------------------------------------------------------


def now_vn_naive() -> datetime.datetime:
    return datetime.datetime.now(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)


def _fold(text: Any) -> str:
    s = str(text or "").translate(_VN_FOLD_TRANS)
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn").lower()
    s = re.sub(r"[^a-z0-9.&+\- ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def _clean(text: Any, max_len: int = 160) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()[:max_len]


def _contains_url(val: Any) -> bool:
    if isinstance(val, str):
        return bool(_URL_LIKE_RE.search(val))
    if isinstance(val, dict):
        return any(_contains_url(k) or _contains_url(v) for k, v in val.items())
    if isinstance(val, (list, tuple)):
        return any(_contains_url(v) for v in val)
    return False


def _scrub_value(val: Any) -> Any:
    """Tước bỏ mọi chuỗi giống đường dẫn / tên miền / tên file ảnh trong số liệu đồng bộ."""
    if isinstance(val, str):
        out = _URL_LIKE_RE.sub("", val)
        out = re.sub(r"(?i)http", "", out)
        return re.sub(r"\s+", " ", out).strip()
    if isinstance(val, list):
        return [_scrub_value(v) for v in val]
    if isinstance(val, tuple):
        return [_scrub_value(v) for v in val]
    if isinstance(val, dict):
        return {(_scrub_value(k) if isinstance(k, str) else k): _scrub_value(v) for k, v in val.items()}
    return val


def _iso_vn(dt: Optional[datetime.datetime]) -> Optional[str]:
    if dt is None:
        return None
    return dt.replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%S") + "+07:00"


def _fmt_db(dt: datetime.datetime) -> str:
    return dt.replace(microsecond=0).strftime("%Y-%m-%d %H:%M:%S")


def parse_kickoff_vn(raw: Any) -> Optional[datetime.datetime]:
    """Phân tích giờ đá -> datetime naive giờ Việt Nam. Hỗ trợ ISO (có/không múi giờ), 'YYYY-MM-DD HH:MM',
    'DD/MM/YYYY HH:MM', 'HH:MM DD/MM/YYYY', 'DD/MM/YYYY' (mặc định 00:00)."""
    if raw is None:
        return None
    if isinstance(raw, datetime.datetime):
        dt = raw
        if dt.tzinfo is not None:
            dt = dt.astimezone(VIETNAM_TZ).replace(tzinfo=None)
        return dt.replace(microsecond=0)
    if isinstance(raw, datetime.date):
        return datetime.datetime(raw.year, raw.month, raw.day)
    text = str(raw).strip()
    if not text:
        return None
    iso = text.replace(" ", "T", 1) if re.match(r"^\d{4}-\d{2}-\d{2} \d", text) else text
    if iso.endswith(("Z", "z")):
        iso = iso[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(iso)
        if dt.tzinfo is not None:
            dt = dt.astimezone(VIETNAM_TZ).replace(tzinfo=None)
        return dt.replace(microsecond=0)
    except ValueError:
        pass
    m = re.match(r"^(\d{1,2}):(\d{2})\s+(\d{1,2})/(\d{1,2})/(\d{4})$", text)
    if m:
        hh, mi, dd, mo, yy = (int(x) for x in m.groups())
        try:
            return datetime.datetime(yy, mo, dd, hh, mi)
        except ValueError:
            return None
    m = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T]+(\d{1,2})[:hH](\d{2})?)?$", text)
    if m:
        dd, mo, yy = int(m.group(1)), int(m.group(2)), int(m.group(3))
        hh = int(m.group(4)) if m.group(4) else 0
        mi = int(m.group(5)) if m.group(5) else 0
        try:
            return datetime.datetime(yy, mo, dd, hh, mi)
        except ValueError:
            return None
    return None


def _parse_db_dt(val: Any) -> Optional[datetime.datetime]:
    if val is None or val == "":
        return None
    if isinstance(val, datetime.datetime):
        return val.replace(tzinfo=None, microsecond=0) if val.tzinfo is None else val.astimezone(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)
    return parse_kickoff_vn(val)


def _to_int_or_none(val: Any, lo: int = 0, hi: int = 99) -> Optional[int]:
    if val is None:
        return None
    s = str(val).strip()
    if s == "" or s.lower() in ("none", "null", "-"):
        return None
    try:
        n = int(float(s))
    except (TypeError, ValueError):
        raise ValueError(f"Giá trị số không hợp lệ: {s[:20]!r}")
    if not (lo <= n <= hi):
        raise ValueError(f"Giá trị số ngoài phạm vi {lo}-{hi}: {n}")
    return n


# ---------------------------------------------------------------------------
# Team / competition normalization (sports_entities_kb.json)
# ---------------------------------------------------------------------------


def _team_alias_map() -> Dict[str, str]:
    cached = _TEAM_ALIAS_CACHE.get("map")
    if cached is not None:
        return cached
    alias_map: Dict[str, str] = {}
    try:
        raw = json.loads(SPORTS_ENTITIES_KB_PATH.read_text(encoding="utf-8"))
        ents = raw.get("entities") if isinstance(raw, dict) else raw
        for ent in ents or []:
            if not isinstance(ent, dict) or str(ent.get("entity_type") or "").upper() != "CLUB":
                continue
            canonical = _clean(ent.get("canonical_name"), 120)
            if not canonical:
                continue
            names: List[str] = [canonical]
            for key in ("valid_aliases", "aliases_and_typos", "typo_variants", "strict_typos"):
                names.extend(str(x) for x in (ent.get(key) or []) if str(x).strip())
            for n in names:
                f = _fold(n)
                if f and f not in alias_map:
                    alias_map[f] = canonical
    except Exception as exc:
        logger.debug("[FixturesStore] KB load warning: %s", exc)
    for k, v in _EXTRA_TEAM_ALIASES.items():
        alias_map.setdefault(_fold(k), v)
    _TEAM_ALIAS_CACHE["map"] = alias_map
    return alias_map


def normalize_team_name(raw: Any) -> str:
    """Chuẩn hóa tên đội qua sports_entities_kb.json (alias, lỗi gõ) -> tên chuẩn; không khớp thì giữ nguyên đã làm sạch."""
    cleaned = _clean(raw, 120).strip(" ,;:|-")
    if not cleaned:
        return ""
    f = _fold(cleaned)
    amap = _team_alias_map()
    if f in amap:
        return amap[f]
    f2 = re.sub(r"\b(fc|cf|afc|clb)\b", "", f).strip()
    f2 = re.sub(r"\s+", " ", f2)
    if f2 and f2 in amap:
        return amap[f2]
    return cleaned


def competition_key(raw: Any) -> str:
    """Khóa giải đấu chuẩn (slug Tầng C nếu là 1 trong 8 giải hỗ trợ, ngược lại tên đã gấp dấu)."""
    f = _fold(raw)
    if not f:
        return ""
    if f in COMPETITION_LABELS:
        return f
    for slug, aliases in _COMPETITION_ALIASES.items():
        if f in aliases:
            return slug
        if _fold(COMPETITION_LABELS[slug]) == f:
            return slug
    for slug, aliases in _COMPETITION_ALIASES.items():
        for a in aliases:
            if len(a) >= 5 and re.search(r"(?<![a-z0-9])" + re.escape(a) + r"(?![a-z0-9])", f):
                return slug
    return f


def competition_label(raw: Any) -> str:
    key = competition_key(raw)
    if key in COMPETITION_LABELS:
        return COMPETITION_LABELS[key]
    return _clean(raw, 120)


def _team_key(name: str) -> str:
    return _fold(normalize_team_name(name))


def _team_matches_key(query_key: str, stored_key: str) -> bool:
    if not query_key or not stored_key:
        return False
    if query_key == stored_key:
        return True
    q_tokens = [t for t in query_key.split() if t not in _GENERIC_TEAM_TOKENS and len(t) >= 3]
    if not q_tokens:
        return False
    # query is a whole-word sub-phrase of the stored name ("brighton" in "brighton & hove albion")
    pattern = r"(?<![a-z0-9])" + re.escape(query_key) + r"(?![a-z0-9])"
    if re.search(pattern, stored_key):
        return True
    s_tokens = [t for t in stored_key.split() if t not in _GENERIC_TEAM_TOKENS and len(t) >= 3]
    if s_tokens and re.search(r"(?<![a-z0-9])" + re.escape(stored_key) + r"(?![a-z0-9])", query_key):
        return True
    return False


# ---------------------------------------------------------------------------
# Schema (MSSQL + SQLite parity)
# ---------------------------------------------------------------------------

MSSQL_SCHEMA_STATEMENTS: Tuple[str, ...] = (
    """
    IF OBJECT_ID(N'dbo.SportsFixtures', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.SportsFixtures (
            id INT IDENTITY(1,1) PRIMARY KEY,
            external_key NVARCHAR(80) NULL,
            league_slug NVARCHAR(40) NULL,
            sport_type NVARCHAR(30) NOT NULL,
            competition NVARCHAR(120) NOT NULL,
            season NVARCHAR(20) NULL,
            home_team NVARCHAR(120) NOT NULL,
            away_team NVARCHAR(120) NOT NULL,
            kickoff_vn DATETIME2 NOT NULL,
            status NVARCHAR(20) NOT NULL,
            home_score INT NULL,
            away_score INT NULL,
            halftime_score NVARCHAR(10) NULL,
            key_events_json NVARCHAR(MAX) NULL,
            team_stats_json NVARCHAR(MAX) NULL,
            venue NVARCHAR(160) NULL,
            data_source NVARCHAR(20) NOT NULL,
            synced_at DATETIME2 NOT NULL,
            CONSTRAINT CK_SportsFixtures_no_urls CHECK (
                ISNULL(key_events_json, '') NOT LIKE '%http%'
                AND ISNULL(team_stats_json, '') NOT LIKE '%http%'
                AND ISNULL(venue, '') NOT LIKE '%http%'
                AND competition NOT LIKE '%http%'
                AND home_team NOT LIKE '%http%'
                AND away_team NOT LIKE '%http%'
            ),
            CONSTRAINT CK_SportsFixtures_status CHECK (status IN ('UPCOMING', 'LIVE', 'FINISHED')),
            CONSTRAINT CK_SportsFixtures_source CHECK (data_source IN ('SYNC_SCOREBOARD', 'ADMIN_MANUAL', 'ADMIN_CSV'))
        );
    END;
    """,
    """
    IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_SportsFixtures_no_urls')
        ALTER TABLE dbo.SportsFixtures WITH CHECK ADD CONSTRAINT CK_SportsFixtures_no_urls CHECK (
            ISNULL(key_events_json, '') NOT LIKE '%http%'
            AND ISNULL(team_stats_json, '') NOT LIKE '%http%'
            AND ISNULL(venue, '') NOT LIKE '%http%'
        );
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsFixtures_external_key' AND object_id = OBJECT_ID(N'dbo.SportsFixtures'))
        CREATE INDEX IX_SportsFixtures_external_key ON dbo.SportsFixtures(external_key);
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsFixtures_kickoff' AND object_id = OBJECT_ID(N'dbo.SportsFixtures'))
        CREATE INDEX IX_SportsFixtures_kickoff ON dbo.SportsFixtures(kickoff_vn);
    """,
    """
    IF OBJECT_ID(N'dbo.SportsStandings', N'U') IS NULL
    BEGIN
        CREATE TABLE dbo.SportsStandings (
            id INT IDENTITY(1,1) PRIMARY KEY,
            league_slug NVARCHAR(40) NULL,
            competition NVARCHAR(120) NOT NULL,
            season NVARCHAR(20) NULL,
            group_name NVARCHAR(60) NULL,
            rank INT NOT NULL,
            team NVARCHAR(120) NOT NULL,
            played INT NULL,
            won INT NULL,
            drawn INT NULL,
            lost INT NULL,
            goals_for INT NULL,
            goals_against INT NULL,
            goal_diff INT NULL,
            points INT NULL,
            synced_at DATETIME2 NOT NULL,
            CONSTRAINT CK_SportsStandings_no_urls CHECK (team NOT LIKE '%http%' AND ISNULL(group_name, '') NOT LIKE '%http%')
        );
        CREATE INDEX IX_SportsStandings_competition ON dbo.SportsStandings(competition, rank);
    END;
    """,
)

SQLITE_SCHEMA_SCRIPT = """
CREATE TABLE IF NOT EXISTS SportsFixtures (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_key TEXT NULL,
    league_slug TEXT NULL,
    sport_type TEXT NOT NULL,
    competition TEXT NOT NULL,
    season TEXT NULL,
    home_team TEXT NOT NULL,
    away_team TEXT NOT NULL,
    kickoff_vn TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('UPCOMING', 'LIVE', 'FINISHED')),
    home_score INTEGER NULL,
    away_score INTEGER NULL,
    halftime_score TEXT NULL,
    key_events_json TEXT NULL,
    team_stats_json TEXT NULL,
    venue TEXT NULL,
    data_source TEXT NOT NULL CHECK (data_source IN ('SYNC_SCOREBOARD', 'ADMIN_MANUAL', 'ADMIN_CSV')),
    synced_at TEXT NOT NULL,
    CONSTRAINT CK_SportsFixtures_no_urls CHECK (
        COALESCE(key_events_json, '') NOT LIKE '%http%'
        AND COALESCE(team_stats_json, '') NOT LIKE '%http%'
        AND COALESCE(venue, '') NOT LIKE '%http%'
        AND competition NOT LIKE '%http%'
        AND home_team NOT LIKE '%http%'
        AND away_team NOT LIKE '%http%'
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS UX_SportsFixtures_external_key ON SportsFixtures(external_key);
CREATE INDEX IF NOT EXISTS IX_SportsFixtures_kickoff ON SportsFixtures(kickoff_vn);

CREATE TABLE IF NOT EXISTS SportsStandings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    league_slug TEXT NULL,
    competition TEXT NOT NULL,
    season TEXT NULL,
    group_name TEXT NULL,
    rank INTEGER NOT NULL,
    team TEXT NOT NULL,
    played INTEGER NULL,
    won INTEGER NULL,
    drawn INTEGER NULL,
    lost INTEGER NULL,
    goals_for INTEGER NULL,
    goals_against INTEGER NULL,
    goal_diff INTEGER NULL,
    points INTEGER NULL,
    synced_at TEXT NOT NULL,
    CONSTRAINT CK_SportsStandings_no_urls CHECK (team NOT LIKE '%http%' AND COALESCE(group_name, '') NOT LIKE '%http%')
);
CREATE INDEX IF NOT EXISTS IX_SportsStandings_competition ON SportsStandings(competition, rank);
"""


def ensure_fixtures_schema_mssql(cursor: Any) -> None:
    """Tạo dbo.SportsFixtures + dbo.SportsStandings (idempotent) trên cursor MSSQL có sẵn (gọi từ ensure_schema_migrations)."""
    for stmt in MSSQL_SCHEMA_STATEMENTS:
        cursor.execute(stmt)


def ensure_fixtures_schema_sqlite(conn: sqlite3.Connection) -> None:
    """Tạo SportsFixtures + SportsStandings (idempotent) trên kết nối SQLite có sẵn (gọi từ _ensure_sqlite_schema)."""
    conn.executescript(SQLITE_SCHEMA_SCRIPT)


def _sqlite_conn() -> sqlite3.Connection:
    path = Path(_CONFIG["sqlite_path"])
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    if not _SCHEMA_READY["sqlite"]:
        ensure_fixtures_schema_sqlite(conn)
        conn.commit()
        _SCHEMA_READY["sqlite"] = True
    return conn


def _mssql_conn() -> Any:
    if _CONFIG["force_sqlite"]:
        return None
    if time.monotonic() < _MSSQL_DOWN_UNTIL[0]:
        return None
    try:
        from app.database.connection import get_connection
        conn = get_connection()
    except Exception as exc:
        logger.debug("[FixturesStore] MSSQL import/connect warning: %s", exc)
        conn = None
    if conn is None:
        _MSSQL_DOWN_UNTIL[0] = time.monotonic() + MSSQL_RETRY_AFTER_SECONDS
        return None
    if not _SCHEMA_READY["mssql"]:
        try:
            with conn.cursor() as cur:
                ensure_fixtures_schema_mssql(cur)
            conn.commit()
            _SCHEMA_READY["mssql"] = True
        except Exception as exc:
            logger.warning("[FixturesStore] MSSQL schema warning: %s", exc)
            try:
                conn.close()
            except Exception:
                pass
            _MSSQL_DOWN_UNTIL[0] = time.monotonic() + MSSQL_RETRY_AFTER_SECONDS
            return None
    return conn


def ensure_schema() -> Dict[str, bool]:
    """Đảm bảo bảng tồn tại trên SQLite (luôn) và MSSQL (nếu kết nối được)."""
    out = {"sqlite": False, "mssql": False}
    try:
        c = _sqlite_conn()
        c.close()
        out["sqlite"] = True
    except Exception as exc:
        logger.warning("[FixturesStore] SQLite schema warning: %s", exc)
    m = _mssql_conn()
    if m is not None:
        out["mssql"] = True
        try:
            m.close()
        except Exception:
            pass
    return out


# ---------------------------------------------------------------------------
# Row <-> dict conversion
# ---------------------------------------------------------------------------

_FIXTURE_COLUMNS = (
    "external_key", "league_slug", "sport_type", "competition", "season", "home_team", "away_team",
    "kickoff_vn", "status", "home_score", "away_score", "halftime_score", "key_events_json",
    "team_stats_json", "venue", "data_source", "synced_at",
)

_STANDING_COLUMNS = (
    "league_slug", "competition", "season", "group_name", "rank", "team", "played", "won", "drawn", "lost",
    "goals_for", "goals_against", "goal_diff", "points", "synced_at",
)


def _sanitize_key_events(events: Any) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for ev in (events or []):
        if not isinstance(ev, dict):
            continue
        try:
            minute = int(ev.get("minute") or 0)
        except (TypeError, ValueError):
            minute = 0
        try:
            extra = int(ev.get("extra_minute") or 0)
        except (TypeError, ValueError):
            extra = 0
        disp = _clean(ev.get("minute_display"), 10) or (f"{minute}+{extra}'" if extra else (f"{minute}'" if minute else ""))
        player = _clean(ev.get("player_name") or ev.get("player"), 80)
        kind = re.sub(r"[^A-Z_]", "", str(ev.get("event_kind") or "GOAL").upper())[:20] or "GOAL"
        item = {
            "minute": minute,
            "extra_minute": extra,
            "minute_display": disp,
            "player_name": player,
            "team_name": normalize_team_name(ev.get("team_name")) if ev.get("team_name") else "",
            "event_kind": kind,
        }
        out.append(_scrub_value(item))
    out.sort(key=lambda e: (int(e.get("minute") or 0), int(e.get("extra_minute") or 0)))
    return out[:40]


def _sanitize_team_stats(stats: Any) -> Dict[str, Any]:
    if not isinstance(stats, dict):
        return {}
    clean: Dict[str, Any] = {}
    for k, v in stats.items():
        key = re.sub(r"[^a-z0-9_]", "", str(k).lower())[:40]
        if not key:
            continue
        if isinstance(v, (int, float)) and not isinstance(v, bool):
            clean[key] = v
        elif isinstance(v, dict):
            sub = {}
            for tk, tv in v.items():
                if isinstance(tv, (int, float)) and not isinstance(tv, bool):
                    sub[_clean(normalize_team_name(tk), 120)] = tv
            if sub:
                clean[key] = sub
    return _scrub_value(clean)


def _row_to_fixture(row: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    kick = _parse_db_dt(row.get("kickoff_vn"))
    synced = _parse_db_dt(row.get("synced_at"))
    if kick is None:
        return None
    try:
        events = json.loads(row.get("key_events_json") or "[]")
    except Exception:
        events = []
    try:
        stats = json.loads(row.get("team_stats_json") or "{}")
    except Exception:
        stats = {}
    return {
        "id": int(row.get("id") or 0),
        "external_key": str(row.get("external_key") or ""),
        "league_slug": str(row.get("league_slug") or ""),
        "competition": str(row.get("competition") or ""),
        "season": str(row.get("season") or "") or None,
        "sport_type": str(row.get("sport_type") or DEFAULT_SPORT),
        "home_team": str(row.get("home_team") or ""),
        "away_team": str(row.get("away_team") or ""),
        "kickoff_vn": _iso_vn(kick),
        "status": str(row.get("status") or "UPCOMING"),
        "home_score": None if row.get("home_score") is None else int(row["home_score"]),
        "away_score": None if row.get("away_score") is None else int(row["away_score"]),
        "halftime_score": str(row.get("halftime_score") or "") or None,
        "key_events": events if isinstance(events, list) else [],
        "team_stats": stats if isinstance(stats, dict) else {},
        "venue": str(row.get("venue") or ""),
        "data_source": str(row.get("data_source") or "ADMIN_MANUAL"),
        "synced_at": _iso_vn(synced),
        "_kick": kick,
        "_synced": synced,
    }


def _compute_is_stale(fx: Dict[str, Any], now: Optional[datetime.datetime] = None) -> bool:
    now = now or now_vn_naive()
    synced = fx.get("_synced")
    kick = fx.get("_kick")
    status = fx.get("status")
    if status == "FINISHED" and fx.get("home_score") is not None:
        return False
    if synced is None:
        return True
    if (now - synced).total_seconds() > STALE_AFTER_HOURS * 3600.0:
        return True
    # UPCOMING/LIVE match whose kickoff passed > 3h ago but no result stored yet => outdated
    if kick is not None and status in ("UPCOMING", "LIVE") and (now - kick).total_seconds() > 3 * 3600.0:
        return True
    return False


def _public(fx: Dict[str, Any], now: Optional[datetime.datetime] = None) -> Dict[str, Any]:
    out = {k: copy.deepcopy(v) for k, v in fx.items() if not k.startswith("_")}
    out["is_stale"] = _compute_is_stale(fx, now)
    return out


# ---------------------------------------------------------------------------
# Snapshot (RAM) — union of MSSQL + SQLite by external_key
# ---------------------------------------------------------------------------


def _fetch_all_rows(conn: Any, is_mssql: bool) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    fx_sql = "SELECT * FROM {t}".format(t="dbo.SportsFixtures" if is_mssql else "SportsFixtures")
    st_sql = "SELECT * FROM {t}".format(t="dbo.SportsStandings" if is_mssql else "SportsStandings")
    if is_mssql:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(fx_sql)
            fx_rows = list(cur.fetchall() or [])
            cur.execute(st_sql)
            st_rows = list(cur.fetchall() or [])
    else:
        fx_rows = [dict(r) for r in conn.execute(fx_sql).fetchall()]
        st_rows = [dict(r) for r in conn.execute(st_sql).fetchall()]
    return fx_rows, st_rows


def _load_snapshot(force: bool = False) -> Dict[str, Any]:
    with _STATE_LOCK:
        if not force and _SNAPSHOT["loaded_at"] and (time.monotonic() - _SNAPSHOT["loaded_at"]) < SNAPSHOT_TTL_SECONDS:
            return _SNAPSHOT
        sources: List[Tuple[str, List[Dict[str, Any]], List[Dict[str, Any]]]] = []
        try:
            sconn = _sqlite_conn()
            try:
                fr, sr = _fetch_all_rows(sconn, False)
                sources.append(("SQLITE", fr, sr))
            finally:
                sconn.close()
        except Exception as exc:
            logger.warning("[FixturesStore] SQLite read warning: %s", exc)
        mconn = _mssql_conn()
        if mconn is not None:
            try:
                fr, sr = _fetch_all_rows(mconn, True)
                sources.append(("MSSQL", fr, sr))
            except Exception as exc:
                logger.warning("[FixturesStore] MSSQL read warning: %s", exc)
                _MSSQL_DOWN_UNTIL[0] = time.monotonic() + MSSQL_RETRY_AFTER_SECONDS
            finally:
                try:
                    mconn.close()
                except Exception:
                    pass

        by_key: Dict[str, Dict[str, Any]] = {}
        standings_by_comp: Dict[str, Dict[str, Any]] = {}
        for src_name, fx_rows, st_rows in sources:
            for r in fx_rows:
                fx = _row_to_fixture(r)
                if fx is None:
                    continue
                key = fx["external_key"] or f"{src_name}:{fx['id']}"
                prev = by_key.get(key)
                if prev is None or (fx.get("_synced") or datetime.datetime.min) >= (prev.get("_synced") or datetime.datetime.min):
                    fx["_home_k"] = _fold(fx["home_team"])
                    fx["_away_k"] = _fold(fx["away_team"])
                    fx["_comp_k"] = fx["league_slug"] or competition_key(fx["competition"])
                    by_key[key] = fx
            # standings: group by competition key, prefer newest synced_at batch
            grouped: Dict[str, List[Dict[str, Any]]] = {}
            for r in st_rows:
                ck = str(r.get("league_slug") or "") or competition_key(r.get("competition"))
                grouped.setdefault(ck, []).append(r)
            for ck, rows in grouped.items():
                newest = max((_parse_db_dt(r.get("synced_at")) or datetime.datetime.min) for r in rows)
                prev = standings_by_comp.get(ck)
                if prev is not None and (prev.get("_synced") or datetime.datetime.min) > newest:
                    continue
                rows_sorted = sorted(rows, key=lambda r: (str(r.get("group_name") or ""), int(r.get("rank") or 0)))
                standings_by_comp[ck] = {
                    "competition": str(rows_sorted[0].get("competition") or ""),
                    "league_slug": str(rows_sorted[0].get("league_slug") or ""),
                    "season": str(rows_sorted[0].get("season") or "") or None,
                    "rows": [
                        {
                            "rank": int(r.get("rank") or 0),
                            "team": str(r.get("team") or ""),
                            "played": r.get("played"),
                            "won": r.get("won"),
                            "drawn": r.get("drawn"),
                            "lost": r.get("lost"),
                            "goals_for": r.get("goals_for"),
                            "goals_against": r.get("goals_against"),
                            "goal_diff": r.get("goal_diff"),
                            "points": r.get("points"),
                            **({"group": str(r.get("group_name"))} if r.get("group_name") else {}),
                        }
                        for r in rows_sorted
                    ],
                    "_synced": newest if newest != datetime.datetime.min else None,
                }

        fixtures = sorted(by_key.values(), key=lambda f: f["_kick"])
        _SNAPSHOT["fixtures"] = fixtures
        _SNAPSHOT["standings"] = standings_by_comp
        _SNAPSHOT["source"] = "+".join(s[0] for s in sources) or "EMPTY"
        _SNAPSHOT["loaded_at"] = time.monotonic()
        return _SNAPSHOT


def _all_fixtures() -> List[Dict[str, Any]]:
    return list(_load_snapshot()["fixtures"])


def _fixture_has_team(fx: Dict[str, Any], team_key: str) -> bool:
    return _team_matches_key(team_key, fx.get("_home_k", "")) or _team_matches_key(team_key, fx.get("_away_k", ""))


def _competition_matches(fx_comp_key: str, query: Optional[str]) -> bool:
    if not query:
        return True
    qk = competition_key(query)
    if not qk:
        return True
    if qk == fx_comp_key:
        return True
    if qk not in COMPETITION_LABELS and fx_comp_key not in COMPETITION_LABELS:
        return qk in fx_comp_key or fx_comp_key in qk
    return False


def _sport_matches(fx: Dict[str, Any], sport_type: Optional[str]) -> bool:
    if not sport_type:
        return True
    return _fold(fx.get("sport_type")) == _fold(sport_type)


# ---------------------------------------------------------------------------
# Public lookup API (CPU < 10ms from RAM snapshot)
# ---------------------------------------------------------------------------


def get_next_fixture(team: str, sport_type: str = DEFAULT_SPORT) -> Optional[Dict[str, Any]]:
    """Trận sắp tới (hoặc đang đá) gần nhất của đội."""
    tk = _team_key(team)
    if not tk:
        return None
    now = now_vn_naive()
    floor = now - datetime.timedelta(hours=3)
    for fx in _all_fixtures():
        if fx["status"] == "FINISHED" or fx["_kick"] < floor:
            continue
        if not _sport_matches(fx, sport_type) or not _fixture_has_team(fx, tk):
            continue
        return _public(fx, now)
    return None


def get_last_result(team: str, sport_type: str = DEFAULT_SPORT) -> Optional[Dict[str, Any]]:
    """Kết quả gần nhất (FINISHED, có tỉ số) của đội."""
    tk = _team_key(team)
    if not tk:
        return None
    now = now_vn_naive()
    for fx in reversed(_all_fixtures()):
        if fx["status"] != "FINISHED" or fx.get("home_score") is None or fx.get("away_score") is None:
            continue
        if fx["_kick"] > now + datetime.timedelta(hours=1):
            continue
        if not _sport_matches(fx, sport_type) or not _fixture_has_team(fx, tk):
            continue
        return _public(fx, now)
    return None


def _coerce_bound(val: Any, end_of_day: bool = False) -> Optional[datetime.datetime]:
    if val is None or val == "":
        return None
    if isinstance(val, datetime.date) and not isinstance(val, datetime.datetime):
        base = datetime.datetime(val.year, val.month, val.day)
        return base + datetime.timedelta(hours=23, minutes=59, seconds=59) if end_of_day else base
    dt = parse_kickoff_vn(val)
    if dt is not None and end_of_day and isinstance(val, str) and re.match(r"^\d{4}-\d{2}-\d{2}$", val.strip()):
        dt = dt + datetime.timedelta(hours=23, minutes=59, seconds=59)
    return dt


def get_fixtures(
    team: Optional[str] = None,
    competition: Optional[str] = None,
    date_from: Any = None,
    date_to: Any = None,
    status: Optional[str] = None,
    limit: int = 20,
) -> List[Dict[str, Any]]:
    """Danh sách trận lọc theo đội / giải / khoảng ngày / trạng thái (tăng dần theo giờ đá; FINISHED giảm dần)."""
    tk = _team_key(team) if team else ""
    dfrom = _coerce_bound(date_from)
    dto = _coerce_bound(date_to, end_of_day=True)
    st = str(status or "").strip().upper() or None
    if st and st not in FIXTURE_STATUSES:
        st = None
    now = now_vn_naive()
    rows = _all_fixtures()
    if st == "FINISHED":
        rows = list(reversed(rows))
    out: List[Dict[str, Any]] = []
    lim = max(1, min(500, int(limit or 20)))
    for fx in rows:
        if tk and not _fixture_has_team(fx, tk):
            continue
        if competition and not _competition_matches(fx["_comp_k"], competition):
            continue
        if dfrom and fx["_kick"] < dfrom:
            continue
        if dto and fx["_kick"] > dto:
            continue
        if st and fx["status"] != st:
            continue
        out.append(_public(fx, now))
        if len(out) >= lim:
            break
    return out


def get_fixtures_by_scope(
    team: Optional[str] = None,
    competition: Optional[str] = None,
    scope: Optional[str] = "upcoming",
    limit: int = 20,
) -> List[Dict[str, Any]]:
    """Tiện ích cho API Admin: scope = upcoming | recent | all."""
    sc = str(scope or "upcoming").strip().lower()
    now = now_vn_naive()
    if sc in ("recent", "past", "results", "finished"):
        return get_fixtures(team=team, competition=competition, date_to=now, status="FINISHED", limit=limit)
    if sc == "all":
        return get_fixtures(team=team, competition=competition, limit=limit)
    tk = _team_key(team) if team else ""
    floor = now - datetime.timedelta(hours=3)
    out: List[Dict[str, Any]] = []
    lim = max(1, min(500, int(limit or 20)))
    for fx in _all_fixtures():
        if fx["status"] == "FINISHED" or fx["_kick"] < floor:
            continue
        if tk and not _fixture_has_team(fx, tk):
            continue
        if competition and not _competition_matches(fx["_comp_k"], competition):
            continue
        out.append(_public(fx, now))
        if len(out) >= lim:
            break
    return out


def get_head_to_head(team_a: str, team_b: str, limit: int = 5) -> List[Dict[str, Any]]:
    """Các lần đối đầu đã kết thúc giữa 2 đội (mới nhất trước)."""
    ka, kb = _team_key(team_a), _team_key(team_b)
    if not ka or not kb:
        return []
    now = now_vn_naive()
    out: List[Dict[str, Any]] = []
    for fx in reversed(_all_fixtures()):
        if fx["status"] != "FINISHED" or fx.get("home_score") is None:
            continue
        h, a = fx.get("_home_k", ""), fx.get("_away_k", "")
        if (_team_matches_key(ka, h) and _team_matches_key(kb, a)) or (_team_matches_key(kb, h) and _team_matches_key(ka, a)):
            out.append(_public(fx, now))
            if len(out) >= max(1, int(limit or 5)):
                break
    return out


def get_standings(competition: str) -> Optional[Dict[str, Any]]:
    """Bảng xếp hạng đã lưu của giải: {competition, season, rows, synced_at, is_stale}."""
    if not competition:
        return None
    snap = _load_snapshot()
    qk = competition_key(competition)
    entry = snap["standings"].get(qk)
    if entry is None and qk not in COMPETITION_LABELS:
        for ck, ent in snap["standings"].items():
            if qk and (qk in ck or ck in qk):
                entry = ent
                break
    if entry is None:
        return None
    synced = entry.get("_synced")
    now = now_vn_naive()
    return {
        "competition": entry["competition"],
        "league_slug": entry.get("league_slug") or None,
        "season": entry.get("season"),
        "rows": copy.deepcopy(entry["rows"]),
        "synced_at": _iso_vn(synced),
        "is_stale": synced is None or (now - synced).total_seconds() > STALE_AFTER_HOURS * 3600.0,
    }


def fixture_to_match_telemetry(fixture: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Chuyển 1 fixture dict sang cấu trúc match_telemetry của Stage 2 (Tầng A/C)."""
    fx = fixture or {}
    kick = parse_kickoff_vn(fx.get("kickoff_vn"))
    events = _sanitize_key_events(fx.get("key_events") or [])
    for e in events:
        e["player"] = e.get("player_name", "")
    comp = str(fx.get("competition") or "")
    return _scrub_value({
        "source": "LOCAL_FIXTURES_STORE",
        "data_source": str(fx.get("data_source") or ""),
        "league_name_vi": competition_label(comp) if comp else "",
        "competition": comp,
        "kickoff_vn": kick.strftime("%H:%M %d/%m/%Y") if kick else "",
        "kickoff_iso_vn": kick.strftime("%Y-%m-%dT%H:%M:%S") if kick else "",
        "match_status": str(fx.get("status") or "UPCOMING"),
        "home_team": str(fx.get("home_team") or ""),
        "away_team": str(fx.get("away_team") or ""),
        "home_score": fx.get("home_score"),
        "away_score": fx.get("away_score"),
        "halftime_score": fx.get("halftime_score"),
        "timeline_events": events,
        "key_events": list(events),
        "team_stats": dict(fx.get("team_stats") or {}),
        "venue_name": str(fx.get("venue") or ""),
        "synced_at": fx.get("synced_at"),
        "is_stale": bool(fx.get("is_stale", False)),
    })


def get_sync_status() -> Dict[str, Any]:
    """Trạng thái kho: lần cập nhật gần nhất, cũ hay không, số trận theo giải, lỗi đồng bộ gần nhất."""
    snap = _load_snapshot()
    state = _read_sync_state()
    now = now_vn_naive()
    per: Dict[str, Dict[str, Any]] = {}
    newest_any: Optional[datetime.datetime] = None
    for fx in snap["fixtures"]:
        ck = fx["_comp_k"] or _fold(fx["competition"])
        item = per.setdefault(ck, {
            "competition": competition_label(fx["competition"]) or fx["competition"],
            "league_slug": ck if ck in COMPETITION_LABELS else None,
            "fixtures_count": 0,
            "upcoming_count": 0,
            "finished_count": 0,
            "last_sync_at": None,
            "_last": None,
            "standings_rows": 0,
        })
        item["fixtures_count"] += 1
        if fx["status"] == "FINISHED":
            item["finished_count"] += 1
        elif fx["_kick"] >= now - datetime.timedelta(hours=3):
            item["upcoming_count"] += 1
        s = fx.get("_synced")
        if s and (item["_last"] is None or s > item["_last"]):
            item["_last"] = s
        if s and (newest_any is None or s > newest_any):
            newest_any = s
    for ck, ent in snap["standings"].items():
        item = per.setdefault(ck, {
            "competition": ent["competition"],
            "league_slug": ck if ck in COMPETITION_LABELS else None,
            "fixtures_count": 0,
            "upcoming_count": 0,
            "finished_count": 0,
            "last_sync_at": None,
            "_last": None,
            "standings_rows": 0,
        })
        item["standings_rows"] = len(ent["rows"])
        s = ent.get("_synced")
        if s and (item["_last"] is None or s > item["_last"]):
            item["_last"] = s
        if s and (newest_any is None or s > newest_any):
            newest_any = s
    per_list = []
    for item in per.values():
        item["last_sync_at"] = _iso_vn(item.pop("_last"))
        per_list.append(item)
    per_list.sort(key=lambda x: (x["league_slug"] is None, list(COMPETITION_LABELS).index(x["league_slug"]) if x["league_slug"] in COMPETITION_LABELS else 99, x["competition"]))

    last_success = parse_kickoff_vn(state.get("last_success_at")) if state.get("last_success_at") else None
    candidates = [d for d in (last_success, newest_any) if d is not None]
    last_sync = max(candidates) if candidates else None
    total_upcoming = sum(int(p["upcoming_count"]) for p in per_list)
    return {
        "last_sync_at": _iso_vn(last_sync),
        "last_attempt_at": state.get("last_attempt_at"),
        "last_success_at": state.get("last_success_at"),
        "last_error": state.get("last_error"),
        "is_stale": last_sync is None or (now - last_sync).total_seconds() > STALE_AFTER_HOURS * 3600.0,
        "total_fixtures": len(snap["fixtures"]),
        "total_upcoming": total_upcoming,
        "standings_competitions": len(snap["standings"]),
        "per_competition": per_list,
        "per_league_last_run": state.get("per_league") or {},
        "provider": state.get("provider"),
        "storage": snap.get("source"),
        "offline_only": os.getenv("SPORTY_OFFLINE_ONLY", "0").strip().lower() in ("1", "true", "yes", "on"),
        "supported_competitions": [{"league_slug": k, "competition": v} for k, v in COMPETITION_LABELS.items()],
    }


# ---------------------------------------------------------------------------
# Write path (MSSQL + SQLite mirror)
# ---------------------------------------------------------------------------


def _natural_key_hash(home: str, away: str, kick: datetime.datetime) -> str:
    raw = f"{_fold(home)}|{_fold(away)}|{kick.strftime('%Y-%m-%d')}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def _find_natural_match(home: str, away: str, kick: datetime.datetime) -> Optional[Dict[str, Any]]:
    hk, ak = _fold(home), _fold(away)
    window = NATURAL_KEY_WINDOW_HOURS * 3600.0
    for fx in _load_snapshot()["fixtures"]:
        if fx.get("_home_k") == hk and fx.get("_away_k") == ak and abs((fx["_kick"] - kick).total_seconds()) <= window:
            return fx
    return None


def _execute_upsert(conn: Any, is_mssql: bool, row: Dict[str, Any]) -> str:
    table = "dbo.SportsFixtures" if is_mssql else "SportsFixtures"
    ph = "%s" if is_mssql else "?"
    upd_cols = [c for c in _FIXTURE_COLUMNS if c != "external_key"]
    set_sql = ", ".join(f"{c} = {ph}" for c in upd_cols)
    params_upd = tuple(row[c] for c in upd_cols) + (row["external_key"],)
    ins_sql = f"INSERT INTO {table} ({', '.join(_FIXTURE_COLUMNS)}) VALUES ({', '.join([ph] * len(_FIXTURE_COLUMNS))})"
    params_ins = tuple(row[c] for c in _FIXTURE_COLUMNS)
    if is_mssql:
        with conn.cursor() as cur:
            cur.execute(f"UPDATE {table} SET {set_sql} WHERE external_key = {ph}", params_upd)
            if (cur.rowcount or 0) > 0:
                return "updated"
            cur.execute(ins_sql, params_ins)
            return "inserted"
    cur = conn.execute(f"UPDATE {table} SET {set_sql} WHERE external_key = {ph}", params_upd)
    if (cur.rowcount or 0) > 0:
        return "updated"
    conn.execute(ins_sql, params_ins)
    return "inserted"


def _write_fixture_rows(rows: Sequence[Dict[str, Any]]) -> Dict[str, int]:
    """Upsert danh sách hàng đã chuẩn hóa vào MSSQL (nếu có) + SQLite. Trả số inserted/updated (theo kho chính)."""
    counts = {"inserted": 0, "updated": 0}
    if not rows:
        return counts
    sqlite_counts = {"inserted": 0, "updated": 0}
    mssql_counts: Optional[Dict[str, int]] = None
    with _STATE_LOCK:
        sconn = _sqlite_conn()
        try:
            for r in rows:
                sqlite_counts[_execute_upsert(sconn, False, r)] += 1
            sconn.commit()
        except Exception:
            sconn.rollback()
            raise
        finally:
            sconn.close()
        mconn = _mssql_conn()
        if mconn is not None:
            try:
                mssql_counts = {"inserted": 0, "updated": 0}
                for r in rows:
                    mssql_counts[_execute_upsert(mconn, True, r)] += 1
                mconn.commit()
            except Exception as exc:
                logger.warning("[FixturesStore] MSSQL write warning (SQLite mirror kept): %s", exc)
                try:
                    mconn.rollback()
                except Exception:
                    pass
                mssql_counts = None
            finally:
                try:
                    mconn.close()
                except Exception:
                    pass
        invalidate_cache()
    counts.update(mssql_counts or sqlite_counts)
    return counts


def _build_row(
    payload: Dict[str, Any],
    data_source: str,
    *,
    strict_urls: bool,
    synced_at: Optional[datetime.datetime] = None,
) -> Dict[str, Any]:
    """Chuẩn hóa + kiểm tra 1 trận. strict_urls=True (Admin): ValueError khi có URL; False (đồng bộ): tước bỏ."""
    if not isinstance(payload, dict):
        raise ValueError("Dữ liệu trận đấu phải là object.")
    if strict_urls:
        for fname in ("competition", "home_team", "away_team", "venue", "kickoff_vn", "status", "sport_type",
                      "home_score", "away_score", "season", "key_events", "team_stats", "notes"):
            if _contains_url(payload.get(fname)):
                raise ValueError(f"URL_NOT_ALLOWED: Trường '{fname}' chứa đường dẫn — kho lịch đấu chỉ nhận số liệu, không nhận liên kết.")
    else:
        payload = _scrub_value(payload)

    comp_raw = _clean(payload.get("competition") or payload.get("league") or payload.get("league_name_vi"), 120)
    home = normalize_team_name(payload.get("home_team"))
    away = normalize_team_name(payload.get("away_team"))
    missing = [n for n, v in (("competition", comp_raw), ("home_team", home), ("away_team", away)) if not v]
    kick = parse_kickoff_vn(payload.get("kickoff_vn") or payload.get("kickoff") or payload.get("kickoff_iso_vn"))
    if kick is None:
        missing.append("kickoff_vn")
    if missing:
        raise ValueError(f"Thiếu hoặc sai định dạng trường bắt buộc: {', '.join(missing)}")
    if _fold(home) == _fold(away):
        raise ValueError("Đội nhà và đội khách không được trùng nhau.")

    league_slug = _clean(payload.get("league_slug"), 40)
    ck = league_slug if league_slug in COMPETITION_LABELS else competition_key(comp_raw)
    if ck in COMPETITION_LABELS:
        league_slug = ck
        comp_label = COMPETITION_LABELS[ck]
    else:
        league_slug = ""
        comp_label = comp_raw

    hs = _to_int_or_none(payload.get("home_score"), 0, 50)
    as_ = _to_int_or_none(payload.get("away_score"), 0, 50)
    if (hs is None) != (as_ is None):
        raise ValueError("Cần nhập đủ tỉ số cả 2 đội (home_score và away_score) hoặc để trống cả hai.")
    now = now_vn_naive()
    status = str(payload.get("status") or payload.get("match_status") or "").strip().upper()
    if status not in FIXTURE_STATUSES:
        if hs is not None and kick <= now:
            status = "FINISHED"
        elif kick <= now <= kick + datetime.timedelta(hours=2, minutes=15) and hs is not None:
            status = "LIVE"
        else:
            status = "UPCOMING"
    if status == "UPCOMING":
        hs, as_ = (hs, as_) if (hs is not None and kick <= now) else (None, None)
        if hs is not None:
            status = "FINISHED"

    sport = _clean(payload.get("sport_type"), 30) or DEFAULT_SPORT
    venue = _clean(payload.get("venue") or payload.get("venue_name"), 160)
    season = re.sub(r"[^0-9/\-]", "", str(payload.get("season") or ""))[:20]
    ht = str(payload.get("halftime_score") or "").strip()
    ht = ht if re.fullmatch(r"\d{1,2}-\d{1,2}", ht) else ""
    events = _sanitize_key_events(payload.get("key_events") or payload.get("timeline_events") or [])
    stats = _sanitize_team_stats(payload.get("team_stats") or {})

    ext = _clean(payload.get("external_key"), 80)
    if not ext:
        match = _find_natural_match(home, away, kick)
        ext = match["external_key"] if (match and match.get("external_key")) else f"ADM:{_natural_key_hash(home, away, kick)}"
    ext = re.sub(r"[^A-Za-z0-9:._\-]", "", ext)[:80]

    row = {
        "external_key": ext,
        "league_slug": league_slug or None,
        "sport_type": sport,
        "competition": comp_label[:120],
        "season": season or None,
        "home_team": home[:120],
        "away_team": away[:120],
        "kickoff_vn": _fmt_db(kick),
        "status": status,
        "home_score": hs,
        "away_score": as_,
        "halftime_score": ht or None,
        "key_events_json": json.dumps(events, ensure_ascii=False) if events else None,
        "team_stats_json": json.dumps(stats, ensure_ascii=False) if stats else None,
        "venue": venue or None,
        "data_source": data_source if data_source in DATA_SOURCES else "ADMIN_MANUAL",
        "synced_at": _fmt_db(synced_at or now),
    }
    for col in ("key_events_json", "team_stats_json", "venue"):
        if row[col] and "http" in str(row[col]).lower():
            if strict_urls:
                raise ValueError(f"URL_NOT_ALLOWED: Trường '{col}' chứa đường dẫn.")
            row[col] = None
    return row


def upsert_manual_fixture(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Admin nhập tay 1 trận (ADMIN_MANUAL). ValueError nếu thiếu trường / có URL. Trả về fixture dict đã lưu."""
    row = _build_row(payload, "ADMIN_MANUAL", strict_urls=True)
    counts = _write_fixture_rows([row])
    saved = _find_by_external_key(row["external_key"])
    result = saved or _public(_row_to_fixture(dict(row, id=0)) or {}, None)
    result["action"] = "inserted" if counts.get("inserted") else "updated"
    return result


def _find_by_external_key(ext: str) -> Optional[Dict[str, Any]]:
    for fx in _load_snapshot(force=True)["fixtures"]:
        if fx.get("external_key") == ext:
            return _public(fx)
    return None


def upsert_synced_fixtures(
    matches: Iterable[Dict[str, Any]],
    *,
    league_slug: Optional[str] = None,
    season: Optional[str] = None,
) -> Dict[str, Any]:
    """Ghi các trận đã qua bộ lọc số liệu thuần (SYNC_SCOREBOARD). Tước mọi URL; bỏ qua trận lỗi."""
    rows: List[Dict[str, Any]] = []
    errors: List[str] = []
    now = now_vn_naive()
    for m in matches or []:
        if not isinstance(m, dict):
            continue
        ev_id = re.sub(r"[^A-Za-z0-9_-]", "", str(m.get("event_id") or ""))
        payload = {
            "external_key": f"SB:{league_slug or 'x'}:{ev_id}" if ev_id else "",
            "league_slug": league_slug or "",
            "competition": (COMPETITION_LABELS.get(league_slug or "") or m.get("league_name_vi") or m.get("competition") or ""),
            "season": season or m.get("season") or "",
            "sport_type": DEFAULT_SPORT,
            "home_team": m.get("home_team"),
            "away_team": m.get("away_team"),
            "kickoff_vn": m.get("kickoff_iso_vn") or m.get("kickoff_vn"),
            "status": m.get("match_status") or m.get("status"),
            "home_score": m.get("home_score"),
            "away_score": m.get("away_score"),
            "halftime_score": m.get("halftime_score"),
            "key_events": m.get("key_events") or m.get("timeline_events") or [],
            "team_stats": m.get("team_stats") or {},
            "venue": m.get("venue_name") or m.get("venue") or "",
        }
        try:
            rows.append(_build_row(payload, "SYNC_SCOREBOARD", strict_urls=False, synced_at=now))
        except ValueError as ve:
            errors.append(str(ve)[:160])
    counts = _write_fixture_rows(rows)
    return {"inserted": counts["inserted"], "updated": counts["updated"], "skipped": len(errors), "errors": errors[:10]}


def replace_standings(
    competition: str,
    rows: Sequence[Dict[str, Any]],
    *,
    season: Optional[str] = None,
    league_slug: Optional[str] = None,
) -> int:
    """Thay toàn bộ bảng xếp hạng của 1 giải bằng bản mới (chỉ số liệu: hạng, đội, trận, thắng/hòa/thua, HS, điểm)."""
    ck = league_slug if league_slug in COMPETITION_LABELS else competition_key(competition)
    comp_label = COMPETITION_LABELS.get(ck) or _clean(competition, 120)
    slug = ck if ck in COMPETITION_LABELS else None
    season_s = re.sub(r"[^0-9/\-]", "", str(season or ""))[:20] or None
    now_s = _fmt_db(now_vn_naive())
    clean_rows: List[Tuple[Any, ...]] = []

    def _iv(v: Any, lo: int = -999, hi: int = 999) -> Optional[int]:
        try:
            return _to_int_or_none(v, lo, hi)
        except ValueError:
            return None

    for idx, r in enumerate(rows or []):
        if not isinstance(r, dict):
            continue
        team = normalize_team_name(_scrub_value(_clean(r.get("team"), 120)))
        if not team or "http" in team.lower():
            continue
        group = _scrub_value(_clean(r.get("group") or r.get("group_name"), 60)) or None
        rank = _iv(r.get("rank"), 0, 400) or (idx + 1)
        clean_rows.append((
            slug, comp_label, season_s, group, rank, team,
            _iv(r.get("played"), 0, 200), _iv(r.get("won"), 0, 200), _iv(r.get("drawn"), 0, 200), _iv(r.get("lost"), 0, 200),
            _iv(r.get("goals_for"), 0, 500), _iv(r.get("goals_against"), 0, 500), _iv(r.get("goal_diff"), -500, 500),
            _iv(r.get("points"), -50, 400), now_s,
        ))
    if not clean_rows:
        return 0

    def _apply(conn: Any, is_mssql: bool) -> None:
        table = "dbo.SportsStandings" if is_mssql else "SportsStandings"
        ph = "%s" if is_mssql else "?"
        del_sql = f"DELETE FROM {table} WHERE competition = {ph}" + (f" OR league_slug = {ph}" if slug else "")
        del_params: Tuple[Any, ...] = (comp_label, slug) if slug else (comp_label,)
        ins_sql = f"INSERT INTO {table} ({', '.join(_STANDING_COLUMNS)}) VALUES ({', '.join([ph] * len(_STANDING_COLUMNS))})"
        if is_mssql:
            with conn.cursor() as cur:
                cur.execute(del_sql, del_params)
                for p in clean_rows:
                    cur.execute(ins_sql, p)
        else:
            conn.execute(del_sql, del_params)
            conn.executemany(ins_sql, clean_rows)

    with _STATE_LOCK:
        sconn = _sqlite_conn()
        try:
            _apply(sconn, False)
            sconn.commit()
        except Exception:
            sconn.rollback()
            raise
        finally:
            sconn.close()
        mconn = _mssql_conn()
        if mconn is not None:
            try:
                _apply(mconn, True)
                mconn.commit()
            except Exception as exc:
                logger.warning("[FixturesStore] MSSQL standings write warning (SQLite mirror kept): %s", exc)
                try:
                    mconn.rollback()
                except Exception:
                    pass
            finally:
                try:
                    mconn.close()
                except Exception:
                    pass
        invalidate_cache()
    return len(clean_rows)


CSV_REQUIRED_COLUMNS = ("competition", "home_team", "away_team", "kickoff_vn")
CSV_OPTIONAL_COLUMNS = ("home_score", "away_score", "venue", "status", "sport_type")


def import_fixtures_csv(file_bytes: Any) -> Dict[str, Any]:
    """
    Import CSV lịch đấu (ADMIN_CSV). Cột bắt buộc: competition,home_team,away_team,kickoff_vn;
    tùy chọn: home_score,away_score,venue[,status,sport_type].
    - Thiếu cột bắt buộc -> từ chối cả file.
    - Có bất kỳ ô nào chứa đường dẫn -> từ chối cả file (0 hàng được ghi), liệt kê từng hàng vi phạm.
    - Hàng thiếu giá trị / sai định dạng -> bỏ qua hàng đó, các hàng hợp lệ vẫn được nhập.
    Trả về {success, inserted, updated, errors:[{row, message}], total_rows, rejected}.
    """
    result: Dict[str, Any] = {"success": False, "inserted": 0, "updated": 0, "errors": [], "total_rows": 0, "rejected": False}
    if isinstance(file_bytes, str):
        file_bytes = file_bytes.encode("utf-8")
    if not file_bytes:
        result["errors"].append({"row": 0, "message": "File CSV trống."})
        result["rejected"] = True
        return result
    if len(file_bytes) > MAX_CSV_BYTES:
        result["errors"].append({"row": 0, "message": f"File CSV vượt quá {MAX_CSV_BYTES // 1000} KB."})
        result["rejected"] = True
        return result
    text: Optional[str] = None
    for enc in ("utf-8-sig", "utf-16", "cp1258", "latin-1"):
        try:
            text = file_bytes.decode(enc)
            if enc == "utf-16" and "\x00" in text:
                continue
            break
        except Exception:
            continue
    if text is None:
        result["errors"].append({"row": 0, "message": "Không đọc được mã hóa file CSV (khuyên dùng UTF-8)."})
        result["rejected"] = True
        return result
    sample = text[:2048]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
        delimiter = dialect.delimiter
    except Exception:
        delimiter = ","
    reader = csv.reader(io.StringIO(text), delimiter=delimiter)
    try:
        header = next(reader)
    except StopIteration:
        result["errors"].append({"row": 0, "message": "File CSV không có dòng tiêu đề."})
        result["rejected"] = True
        return result
    cols = [re.sub(r"[^a-z_]", "", _fold(h).replace(" ", "_")) for h in header]
    missing_cols = [c for c in CSV_REQUIRED_COLUMNS if c not in cols]
    if missing_cols:
        result["errors"].append({
            "row": 1,
            "message": "Thiếu cột bắt buộc: " + ", ".join(missing_cols)
            + ". Cột yêu cầu: competition,home_team,away_team,kickoff_vn[,home_score,away_score,venue].",
        })
        result["rejected"] = True
        return result

    parsed: List[Tuple[int, Dict[str, Any]]] = []
    url_errors: List[Dict[str, Any]] = []
    for line_no, cells in enumerate(reader, start=2):
        if not any(str(c).strip() for c in cells):
            continue
        if len(parsed) + len(url_errors) >= MAX_CSV_ROWS:
            result["errors"].append({"row": line_no, "message": f"Vượt quá {MAX_CSV_ROWS} hàng; phần còn lại bị bỏ qua."})
            break
        rec = {cols[i]: (cells[i].strip() if i < len(cells) else "") for i in range(len(cols)) if cols[i]}
        if any(_contains_url(v) for v in rec.values()) or any(_contains_url(c) for c in cells[len(cols):]):
            url_errors.append({"row": line_no, "message": "URL_NOT_ALLOWED: Hàng chứa đường dẫn — kho lịch đấu chỉ nhận số liệu."})
            continue
        parsed.append((line_no, rec))
    result["total_rows"] = len(parsed) + len(url_errors)
    if url_errors:
        result["errors"] = url_errors + result["errors"]
        result["rejected"] = True
        result["message"] = "File CSV bị từ chối vì chứa đường dẫn (URL). Không có hàng nào được nhập."
        return result

    rows: List[Dict[str, Any]] = []
    seen_keys: Dict[str, int] = {}
    for line_no, rec in parsed:
        try:
            row = _build_row(rec, "ADMIN_CSV", strict_urls=True)
        except ValueError as ve:
            result["errors"].append({"row": line_no, "message": str(ve)[:200]})
            continue
        if row["external_key"] in seen_keys:
            rows[seen_keys[row["external_key"]]] = row
            continue
        seen_keys[row["external_key"]] = len(rows)
        rows.append(row)
    if rows:
        counts = _write_fixture_rows(rows)
        result["inserted"] = counts["inserted"]
        result["updated"] = counts["updated"]
    result["success"] = bool(rows)
    result["message"] = (
        f"Đã nhập {result['inserted']} trận mới, cập nhật {result['updated']} trận"
        + (f", bỏ qua {len(result['errors'])} hàng lỗi." if result["errors"] else ".")
    )
    return result


def delete_fixture(key_or_id: Any) -> bool:
    """Xóa 1 trận theo id (int) hoặc external_key (str) trên cả 2 kho."""
    if key_or_id is None:
        return False
    is_int_id = isinstance(key_or_id, int) or (isinstance(key_or_id, str) and key_or_id.strip().isdigit())
    ext = ""
    row_id: Optional[int] = None
    if is_int_id:
        row_id = int(key_or_id)
        for fx in _load_snapshot()["fixtures"]:
            if fx.get("id") == row_id and fx.get("external_key"):
                ext = str(fx["external_key"])
                break
    else:
        ext = re.sub(r"[^A-Za-z0-9:._\-]", "", str(key_or_id or ""))[:80]
        if not ext:
            return False
    deleted = False
    with _STATE_LOCK:
        sconn = _sqlite_conn()
        try:
            if ext:
                cur = sconn.execute("DELETE FROM SportsFixtures WHERE external_key = ?", (ext,))
                deleted = (cur.rowcount or 0) > 0
            if row_id is not None and not deleted:
                cur = sconn.execute("DELETE FROM SportsFixtures WHERE id = ?", (row_id,))
                deleted = (cur.rowcount or 0) > 0
            sconn.commit()
        finally:
            sconn.close()
        mconn = _mssql_conn()
        if mconn is not None:
            try:
                with mconn.cursor() as c2:
                    if ext:
                        c2.execute("DELETE FROM dbo.SportsFixtures WHERE external_key = %s", (ext,))
                        deleted = deleted or (c2.rowcount or 0) > 0
                    elif row_id is not None:
                        c2.execute("DELETE FROM dbo.SportsFixtures WHERE id = %s", (row_id,))
                        deleted = deleted or (c2.rowcount or 0) > 0
                mconn.commit()
            except Exception as exc:
                logger.warning("[FixturesStore] MSSQL delete warning: %s", exc)
            finally:
                try:
                    mconn.close()
                except Exception:
                    pass
        invalidate_cache()
    return deleted


def clear_fixtures(data_source: Optional[str] = None, include_standings: bool = False) -> int:
    """Xóa dữ liệu lịch thi đấu (lọc theo data_source nếu có) và tùy chọn bảng xếp hạng (dùng cho test/dọn kho)."""
    ds = str(data_source or "").strip().upper() or None
    if ds and ds not in DATA_SOURCES:
        raise ValueError(f"data_source không hợp lệ: {ds}")
    removed = 0
    with _STATE_LOCK:
        sconn = _sqlite_conn()
        try:
            if ds:
                cur = sconn.execute("DELETE FROM SportsFixtures WHERE data_source = ?", (ds,))
            else:
                cur = sconn.execute("DELETE FROM SportsFixtures")
            removed = int(cur.rowcount or 0)
            if include_standings:
                sconn.execute("DELETE FROM SportsStandings")
            sconn.commit()
        finally:
            sconn.close()
        mconn = _mssql_conn()
        if mconn is not None:
            try:
                with mconn.cursor() as c2:
                    if ds:
                        c2.execute("DELETE FROM dbo.SportsFixtures WHERE data_source = %s", (ds,))
                    else:
                        c2.execute("DELETE FROM dbo.SportsFixtures")
                    removed = max(removed, int(c2.rowcount or 0))
                    if include_standings:
                        c2.execute("DELETE FROM dbo.SportsStandings")
                mconn.commit()
            except Exception as exc:
                logger.warning("[FixturesStore] MSSQL clear warning: %s", exc)
            finally:
                try:
                    mconn.close()
                except Exception:
                    pass
        invalidate_cache()
    return removed


__all__ = [
    "COMPETITION_LABELS",
    "CSV_REQUIRED_COLUMNS",
    "CSV_OPTIONAL_COLUMNS",
    "configure_store",
    "reset_store",
    "invalidate_cache",
    "ensure_schema",
    "ensure_fixtures_schema_mssql",
    "ensure_fixtures_schema_sqlite",
    "normalize_team_name",
    "competition_key",
    "competition_label",
    "parse_kickoff_vn",
    "get_next_fixture",
    "get_last_result",
    "get_fixtures",
    "get_fixtures_by_scope",
    "get_head_to_head",
    "get_standings",
    "fixture_to_match_telemetry",
    "get_sync_status",
    "record_sync_result",
    "upsert_manual_fixture",
    "upsert_synced_fixtures",
    "replace_standings",
    "import_fixtures_csv",
    "delete_fixture",
    "clear_fixtures",
]
