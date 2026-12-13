"""
Local Uploaded Video & Trailer Manager for SPORTY Hero & Campaigns.

Design:
- Zero external auto-embedded stock video links; Admin uploads local MP4 / WebM / MOV
  videos directly from their computer.
- Strict magic-byte validation (MP4/MOV ftyp, WebM EBML) & configurable size limit (50MB).
- HTTP Range (206 Partial Content) streaming so browsers play, loop & seek smoothly.
- Idempotent MSSQL table `dbo.HeroMediaSettings` (singleton id=1) + SQLite fallback.
- 0% GPU VRAM, 0 extra Docker containers.
"""

from __future__ import annotations

import datetime
import json
import logging
import os
import re
import sqlite3
import time
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Set, Tuple
from urllib.parse import unquote

from fastapi import HTTPException, Request, UploadFile
from fastapi.responses import Response, StreamingResponse

from app.database.connection import get_connection

logger = logging.getLogger("sporty_hero_media")

CURRENT_FILE = Path(__file__).resolve()
SERVICE_ROOT = CURRENT_FILE.parents[2]
DATA_DIR = SERVICE_ROOT / "data"
VIDEOS_DIR = DATA_DIR / "marketing_videos"
VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
FALLBACK_SQLITE = DATA_DIR / "marketing_copilot_fallback.db"

# Default 300MB so heavy HD/4K full-audio Campaign & Homepage Trailer videos upload smoothly.
# Uploads stream to disk in 1MB chunks (< 2MB RAM peak) to protect 16GB RAM hardware.
MAX_VIDEO_MB = int(os.getenv("MAX_MARKETING_VIDEO_MB", "300") or "300")
MAX_VIDEO_BYTES = MAX_VIDEO_MB * 1024 * 1024
UPLOAD_STREAM_CHUNK_BYTES = 1024 * 1024  # 1MB chunked disk streaming

ALLOWED_VIDEO_EXTS = {".mp4", ".webm", ".mov"}
EXT_TO_MIME = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
}
VALID_HERO_SLOTS = {
    "default_background",
    "default_trailer",
    "football",
    "badminton",
    "basketball",
    "tennis",
    "pickleball",
}
SPORT_SLOTS = {"football", "badminton", "basketball", "tennis", "pickleball"}
SPORT_SLOT_LABELS = {
    "football": "Bóng đá",
    "badminton": "Cầu lông",
    "basketball": "Bóng rổ",
    "tennis": "Tennis",
    "pickleball": "Pickleball",
}


def _detect_video_header(header_bytes: bytes, original_filename: str, content_type: Optional[str]) -> Tuple[str, str]:
    """Validates video magic bytes from initial header chunk & returns (ext, mime_type)."""
    if not header_bytes or len(header_bytes) < 16:
        raise HTTPException(status_code=400, detail="Tệp video rỗng hoặc bị hỏng.")

    header = header_bytes[:32]
    orig_ext = Path(original_filename or "").suffix.lower()

    # WebM / Matroska EBML header: 1A 45 DF A3
    if header.startswith(b"\x1a\x45\xdf\xa3"):
        return ".webm", "video/webm"

    # ISO Base Media File Format (MP4 / MOV): 'ftyp' at bytes 4..8 (or within first 16 bytes)
    if b"ftyp" in header[:16]:
        if orig_ext == ".mov" or (content_type and "quicktime" in content_type.lower()):
            return ".mov", "video/quicktime"
        return ".mp4", "video/mp4"

    raise HTTPException(
        status_code=400,
        detail="Định dạng tệp không hợp lệ. Vui lòng chọn tệp video .mp4, .webm hoặc .mov thật từ máy tính.",
    )


def _detect_video_format(raw_bytes: bytes, original_filename: str, content_type: Optional[str]) -> Tuple[str, str]:
    """Validates video magic bytes & size from raw bytes."""
    if not raw_bytes or len(raw_bytes) < 16:
        raise HTTPException(status_code=400, detail="Tệp video rỗng hoặc bị hỏng.")

    if len(raw_bytes) > MAX_VIDEO_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Dung lượng video vượt giới hạn {MAX_VIDEO_MB}MB. Vui lòng nén nhẹ hơn hoặc cắt bớt thời lượng.",
        )

    return _detect_video_header(raw_bytes[:32], original_filename, content_type)


async def save_uploaded_video_stream(
    upload_file: UploadFile,
    original_filename: str,
    content_type: Optional[str],
    prefix: str,
    old_public_url: Optional[str] = None,
    referenced_urls: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    """
    Streams an uploaded video directly to disk in 1MB chunks (< 2MB RAM peak)
    so heavy 100–300MB HD/4K campaign trailers upload safely without RAM spikes.
    """
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    safe_prefix = re.sub(r"[^A-Za-z0-9_-]", "_", str(prefix or "video"))[:56].strip("_") or "video"
    ts = int(time.time() * 1000)
    tmp_path = (VIDEOS_DIR / f".{safe_prefix}_{ts}.part").resolve()

    total_bytes = 0
    ext = ".mp4"
    mime = "video/mp4"
    first_chunk_checked = False

    try:
        with open(tmp_path, "wb") as out_fh:
            while True:
                chunk = await upload_file.read(UPLOAD_STREAM_CHUNK_BYTES)
                if not chunk:
                    break
                if not first_chunk_checked:
                    ext, mime = _detect_video_header(chunk, original_filename, content_type)
                    first_chunk_checked = True
                total_bytes += len(chunk)
                if total_bytes > MAX_VIDEO_BYTES:
                    raise HTTPException(
                        status_code=413,
                        detail=f"Dung lượng video vượt giới hạn {MAX_VIDEO_MB}MB. Vui lòng nén nhẹ hơn hoặc chọn tệp nhỏ hơn {MAX_VIDEO_MB}MB.",
                    )
                out_fh.write(chunk)

        if not first_chunk_checked or total_bytes < 16:
            raise HTTPException(status_code=400, detail="Tệp video rỗng hoặc bị hỏng.")

        filename = f"{safe_prefix}_{ts}{ext}"
        dest = (VIDEOS_DIR / filename).resolve()
        os.replace(str(tmp_path), str(dest))
    except Exception:
        try:
            tmp_path.unlink(missing_ok=True)
        except Exception:
            pass
        raise

    if old_public_url:
        if referenced_urls is not None:
            delete_video_file_if_unreferenced(old_public_url, referenced_urls)
        else:
            delete_video_file_by_url(old_public_url)

    public_url = f"/api/ai/marketing/videos/{filename}"
    return {
        "filename": filename,
        "public_url": public_url,
        "mime_type": mime,
        "size_bytes": total_bytes,
        "size_mb": round(total_bytes / (1024 * 1024), 2),
    }


def save_uploaded_video_file(
    raw_bytes: bytes,
    original_filename: str,
    content_type: Optional[str],
    prefix: str,
    old_public_url: Optional[str] = None,
    referenced_urls: Optional[Set[str]] = None,
) -> Dict[str, Any]:
    """Validates and writes uploaded video to disk; cleans up replaced file if inside VIDEOS_DIR."""
    ext, mime = _detect_video_format(raw_bytes, original_filename, content_type)
    VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
    safe_prefix = re.sub(r"[^A-Za-z0-9_-]", "_", str(prefix or "video"))[:56].strip("_") or "video"
    ts = int(time.time() * 1000)
    filename = f"{safe_prefix}_{ts}{ext}"
    dest = (VIDEOS_DIR / filename).resolve()
    dest.write_bytes(raw_bytes)

    if old_public_url:
        if referenced_urls is not None:
            delete_video_file_if_unreferenced(old_public_url, referenced_urls)
        else:
            delete_video_file_by_url(old_public_url)

    public_url = f"/api/ai/marketing/videos/{filename}"
    return {
        "filename": filename,
        "public_url": public_url,
        "mime_type": mime,
        "size_bytes": len(raw_bytes),
        "size_mb": round(len(raw_bytes) / (1024 * 1024), 2),
    }


def resolve_video_disk_path(filename: str) -> Path:
    """Safely resolves a video filename strictly inside VIDEOS_DIR."""
    raw = unquote(str(filename or "").split("?", 1)[0].split("#", 1)[0]).strip()
    if not raw or "/" in raw or "\\" in raw or ".." in raw or "\x00" in raw:
        raise HTTPException(status_code=404, detail="Đường dẫn video không hợp lệ.")
    clean = Path(raw).name
    if not clean or clean != raw or clean in (".", "..") or Path(clean).suffix.lower() not in ALLOWED_VIDEO_EXTS:
        raise HTTPException(status_code=404, detail="Không tìm thấy tệp video.")
    base = VIDEOS_DIR.resolve()
    candidate = (base / clean).resolve()
    try:
        candidate.relative_to(base)
    except ValueError:
        raise HTTPException(status_code=404, detail="Đường dẫn video không hợp lệ.")
    if not candidate.is_file():
        raise HTTPException(status_code=404, detail="Tệp video không tồn tại.")
    return candidate


def normalize_video_public_url(public_url: Optional[str]) -> Optional[str]:
    """Canonicalizes any local marketing video URL to `/api/ai/marketing/videos/<filename>`."""
    raw = str(public_url or "").strip()
    if not raw or "/api/ai/marketing/videos/" not in raw:
        return None
    tail = unquote(raw.split("/api/ai/marketing/videos/", 1)[-1].split("?", 1)[0].split("#", 1)[0]).strip()
    if not tail or "/" in tail or "\\" in tail or ".." in tail or "\x00" in tail:
        return None
    if Path(tail).suffix.lower() not in ALLOWED_VIDEO_EXTS:
        return None
    return f"/api/ai/marketing/videos/{tail}"


def validate_existing_library_video_url(video_url: str) -> Tuple[str, Path]:
    """
    Strictly verifies that `video_url` points to `/api/ai/marketing/videos/<filename>`,
    resolves strictly inside VIDEOS_DIR without traversal, and exists on disk.
    """
    raw = str(video_url or "").strip()
    clean_raw = raw.split("?", 1)[0].split("#", 1)[0].strip()
    prefix = "/api/ai/marketing/videos/"
    if not clean_raw.startswith(prefix):
        raise HTTPException(
            status_code=400,
            detail="Đường dẫn video không hợp lệ. Phải có dạng /api/ai/marketing/videos/<filename>.",
        )
    fname = unquote(clean_raw[len(prefix):]).strip()
    if not fname or "/" in fname or "\\" in fname or ".." in fname or "\x00" in fname:
        raise HTTPException(
            status_code=400,
            detail="Tên tệp video không hợp lệ.",
        )
    if Path(fname).suffix.lower() not in ALLOWED_VIDEO_EXTS:
        raise HTTPException(
            status_code=400,
            detail="Định dạng tệp video không được hỗ trợ. Chỉ chấp nhận .mp4, .webm, .mov.",
        )
    disk_path = resolve_video_disk_path(fname)
    return f"{prefix}{disk_path.name}", disk_path


def delete_video_file_by_url(public_url: Optional[str]) -> bool:
    norm = normalize_video_public_url(public_url)
    if not norm:
        return False
    fname = norm.split("/api/ai/marketing/videos/", 1)[-1]
    try:
        p = resolve_video_disk_path(fname)
        p.unlink(missing_ok=True)
        return True
    except Exception:
        return False


def delete_video_file_if_unreferenced(
    public_url: Optional[str],
    referenced_urls: Set[str],
) -> bool:
    """
    Reference-counted safe delete: unlinks the physical file in `data/marketing_videos/`
    ONLY IF zero other campaigns and zero HeroMediaSettings fields still reference `public_url`.
    """
    norm_target = normalize_video_public_url(public_url)
    if not norm_target:
        return False
    normalized_refs: Set[str] = set()
    for ref in referenced_urls or set():
        norm_ref = normalize_video_public_url(ref)
        if norm_ref:
            normalized_refs.add(norm_ref)
    if norm_target in normalized_refs:
        return False
    return delete_video_file_by_url(norm_target)


def collect_hero_settings_video_urls(settings: Optional[Dict[str, Any]]) -> Set[str]:
    """Collects all canonical local video URLs referenced by HeroMediaSettings."""
    refs: Set[str] = set()
    if not settings:
        return refs
    for candidate in (
        settings.get("default_background_video_url"),
        settings.get("default_trailer_video_url"),
    ):
        norm = normalize_video_public_url(candidate)
        if norm:
            refs.add(norm)
    for sp_url in (settings.get("sport_videos") or {}).values():
        norm = normalize_video_public_url(sp_url)
        if norm:
            refs.add(norm)
    return refs


def collect_campaigns_video_urls(campaigns: Optional[List[Dict[str, Any]]]) -> Set[str]:
    """Collects all canonical local video URLs referenced by a list of campaigns."""
    refs: Set[str] = set()
    for camp in campaigns or []:
        ev = camp.get("event_metadata")
        if isinstance(ev, str):
            try:
                ev = json.loads(ev)
            except Exception:
                ev = {}
        if not isinstance(ev, dict):
            continue
        for key in ("video_url", "promo_video_url"):
            norm = normalize_video_public_url(ev.get(key))
            if norm:
                refs.add(norm)
    return refs


def build_range_video_response(request: Request, filename: str) -> Response:
    """Streams local MP4/WebM/MOV video supporting HTTP 206 Partial Content Range requests."""
    path = resolve_video_disk_path(filename)
    file_size = path.stat().st_size
    ext = path.suffix.lower()
    mime = EXT_TO_MIME.get(ext, "video/mp4")
    range_header = request.headers.get("range") or request.headers.get("Range")

    chunk_size = 256 * 1024

    def _iter_file(start: int, end: int) -> Iterator[bytes]:
        with open(path, "rb") as fh:
            fh.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                data = fh.read(min(chunk_size, remaining))
                if not data:
                    break
                remaining -= len(data)
                yield data

    if range_header:
        m = re.match(r"bytes=(\d*)-(\d*)", range_header.strip(), re.IGNORECASE)
        if m:
            start_s, end_s = m.group(1), m.group(2)
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else file_size - 1
            if start >= file_size:
                return Response(
                    status_code=416,
                    headers={"Content-Range": f"bytes */{file_size}"},
                )
            end = min(end, file_size - 1)
            length = end - start + 1
            return StreamingResponse(
                _iter_file(start, end),
                status_code=206,
                media_type=mime,
                headers={
                    "Content-Range": f"bytes {start}-{end}/{file_size}",
                    "Accept-Ranges": "bytes",
                    "Content-Length": str(length),
                    "Cache-Control": "public, max-age=86400",
                },
            )

    return StreamingResponse(
        _iter_file(0, file_size - 1),
        status_code=200,
        media_type=mime,
        headers={
            "Accept-Ranges": "bytes",
            "Content-Length": str(file_size),
            "Cache-Control": "public, max-age=86400",
        },
    )


class HeroMediaSettingsService:
    """Manages singleton `dbo.HeroMediaSettings` (MSSQL primary + SQLite fallback)."""

    def __init__(self) -> None:
        self._schema_ready = False

    def ensure_schema(self) -> None:
        if self._schema_ready:
            return
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        IF OBJECT_ID(N'[dbo].[HeroMediaSettings]', N'U') IS NULL
                        BEGIN
                            CREATE TABLE dbo.HeroMediaSettings (
                                id INT PRIMARY KEY CHECK (id = 1),
                                enabled BIT NOT NULL DEFAULT 1,
                                apply_to_promotions BIT NOT NULL DEFAULT 1,
                                default_background_video_url NVARCHAR(500) NULL,
                                default_trailer_video_url NVARCHAR(500) NULL,
                                sport_videos_json NVARCHAR(MAX) NULL,
                                updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
                            );
                        END;
                        IF NOT EXISTS (SELECT 1 FROM dbo.HeroMediaSettings WHERE id = 1)
                        BEGIN
                            INSERT INTO dbo.HeroMediaSettings (id, enabled, apply_to_promotions, sport_videos_json)
                            VALUES (1, 1, 1, N'{}');
                        END;
                        """
                    )
                conn.commit()
                self._schema_ready = True
                return
            except Exception as exc:
                logger.warning(f"MSSQL HeroMediaSettings migration warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        # SQLite fallback
        sconn = sqlite3.connect(str(FALLBACK_SQLITE), timeout=5.0)
        try:
            sconn.execute(
                """
                CREATE TABLE IF NOT EXISTS hero_media_settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    enabled INTEGER NOT NULL DEFAULT 1,
                    apply_to_promotions INTEGER NOT NULL DEFAULT 1,
                    default_background_video_url TEXT NULL,
                    default_trailer_video_url TEXT NULL,
                    sport_videos_json TEXT NULL,
                    updated_at TEXT NOT NULL
                )
                """
            )
            sconn.execute(
                """
                INSERT OR IGNORE INTO hero_media_settings (id, enabled, apply_to_promotions, sport_videos_json, updated_at)
                VALUES (1, 1, 1, '{}', ?)
                """,
                (datetime.datetime.now().isoformat(),),
            )
            sconn.commit()
            self._schema_ready = True
        finally:
            sconn.close()

    def _default_payload(self) -> Dict[str, Any]:
        return {
            "success": True,
            "enabled": True,
            "apply_to_promotions": True,
            "default_background_video_url": None,
            "default_trailer_video_url": None,
            "sport_videos": {},
            "max_video_mb": MAX_VIDEO_MB,
            "updated_at": None,
        }

    def _hydrate(self, row: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        if not row:
            return self._default_payload()
        raw_sport = row.get("sport_videos_json") or "{}"
        try:
            parsed_sport = json.loads(raw_sport) if isinstance(raw_sport, str) else dict(raw_sport)
            if not isinstance(parsed_sport, dict):
                parsed_sport = {}
        except Exception:
            parsed_sport = {}
        clean_sport = {
            k: str(v).strip()
            for k, v in parsed_sport.items()
            if k in SPORT_SLOTS and v and str(v).strip()
        }
        updated_at = row.get("updated_at")
        if isinstance(updated_at, datetime.datetime):
            updated_at = updated_at.isoformat()
        return {
            "success": True,
            "enabled": bool(row.get("enabled", True)),
            "apply_to_promotions": bool(row.get("apply_to_promotions", True)),
            "default_background_video_url": str(row.get("default_background_video_url") or "").strip() or None,
            "default_trailer_video_url": str(row.get("default_trailer_video_url") or "").strip() or None,
            "sport_videos": clean_sport,
            "max_video_mb": MAX_VIDEO_MB,
            "updated_at": updated_at,
        }

    def get_settings(self) -> Dict[str, Any]:
        self.ensure_schema()
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute("SELECT TOP 1 * FROM dbo.HeroMediaSettings WITH (NOLOCK) WHERE id = 1")
                    row = cur.fetchone()
                return self._hydrate(row)
            except Exception as exc:
                logger.warning(f"MSSQL get HeroMediaSettings warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(FALLBACK_SQLITE), timeout=5.0)
        try:
            sconn.row_factory = sqlite3.Row
            row = sconn.execute("SELECT * FROM hero_media_settings WHERE id = 1").fetchone()
            return self._hydrate(dict(row) if row else None)
        finally:
            sconn.close()

    def _save_state(self, state: Dict[str, Any]) -> Dict[str, Any]:
        self.ensure_schema()
        enabled_int = 1 if state.get("enabled", True) else 0
        apply_promo_int = 1 if state.get("apply_to_promotions", True) else 0
        bg_url = state.get("default_background_video_url") or None
        tr_url = state.get("default_trailer_video_url") or None
        sport_json = json.dumps(state.get("sport_videos") or {}, ensure_ascii=False)

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE dbo.HeroMediaSettings
                        SET enabled = %s,
                            apply_to_promotions = %s,
                            default_background_video_url = %s,
                            default_trailer_video_url = %s,
                            sport_videos_json = %s,
                            updated_at = SYSDATETIME()
                        WHERE id = 1
                        """,
                        (enabled_int, apply_promo_int, bg_url, tr_url, sport_json),
                    )
                conn.commit()
                return self.get_settings()
            except Exception as exc:
                logger.warning(f"MSSQL save HeroMediaSettings warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = sqlite3.connect(str(FALLBACK_SQLITE), timeout=5.0)
        try:
            sconn.execute(
                """
                UPDATE hero_media_settings
                SET enabled = ?, apply_to_promotions = ?, default_background_video_url = ?,
                    default_trailer_video_url = ?, sport_videos_json = ?, updated_at = ?
                WHERE id = 1
                """,
                (enabled_int, apply_promo_int, bg_url, tr_url, sport_json, datetime.datetime.now().isoformat()),
            )
            sconn.commit()
            return self.get_settings()
        finally:
            sconn.close()

    def update_flags(
        self,
        enabled: Optional[bool] = None,
        apply_to_promotions: Optional[bool] = None,
    ) -> Dict[str, Any]:
        cur = self.get_settings()
        if enabled is not None:
            cur["enabled"] = bool(enabled)
        if apply_to_promotions is not None:
            cur["apply_to_promotions"] = bool(apply_to_promotions)
        return self._save_state(cur)

    def _query_all_campaign_video_urls_from_db(self) -> Set[str]:
        """Queries event_metadata_json across ALL campaigns in DB so ref-count never misses a row."""
        refs: Set[str] = set()
        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        "SELECT event_metadata_json FROM dbo.MarketingCampaigns WITH (NOLOCK) WHERE event_metadata_json IS NOT NULL"
                    )
                    rows = cur.fetchall() or []
                for row in rows:
                    raw = row.get("event_metadata_json")
                    if not raw:
                        continue
                    try:
                        ev = json.loads(raw) if isinstance(raw, str) else raw
                    except Exception:
                        continue
                    if isinstance(ev, dict):
                        for key in ("video_url", "promo_video_url"):
                            norm = normalize_video_public_url(ev.get(key))
                            if norm:
                                refs.add(norm)
                return refs
            except Exception as exc:
                logger.warning(f"MSSQL query campaign video refs warning: {exc}")
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        if FALLBACK_SQLITE.exists():
            sconn = sqlite3.connect(str(FALLBACK_SQLITE), timeout=5.0)
            try:
                sconn.row_factory = sqlite3.Row
                rows = sconn.execute(
                    "SELECT event_metadata_json FROM marketing_campaigns_copilot WHERE event_metadata_json IS NOT NULL"
                ).fetchall()
                for row in rows:
                    raw = row["event_metadata_json"]
                    if not raw:
                        continue
                    try:
                        ev = json.loads(raw) if isinstance(raw, str) else raw
                    except Exception:
                        continue
                    if isinstance(ev, dict):
                        for key in ("video_url", "promo_video_url"):
                            norm = normalize_video_public_url(ev.get(key))
                            if norm:
                                refs.add(norm)
            except Exception as exc:
                logger.warning(f"SQLite query campaign video refs warning: {exc}")
            finally:
                sconn.close()
        return refs

    def get_all_referenced_video_urls(
        self,
        campaigns: Optional[List[Dict[str, Any]]] = None,
        settings_override: Optional[Dict[str, Any]] = None,
    ) -> Set[str]:
        """Returns the full set of canonical local video URLs referenced by HeroMediaSettings + all campaigns."""
        settings = settings_override if settings_override is not None else self.get_settings()
        refs = collect_hero_settings_video_urls(settings)
        refs.update(self._query_all_campaign_video_urls_from_db())
        if campaigns is not None:
            refs.update(collect_campaigns_video_urls(campaigns))
        return refs

    def upload_hero_video(
        self,
        raw_bytes: bytes,
        original_filename: str,
        content_type: Optional[str],
        slot: str = "default_background",
    ) -> Dict[str, Any]:
        norm_slot = str(slot or "default_background").strip().lower()
        if norm_slot not in VALID_HERO_SLOTS:
            raise HTTPException(
                status_code=400,
                detail=f"Vị trí video '{slot}' không hợp lệ. Chỉ hỗ trợ: {', '.join(sorted(VALID_HERO_SLOTS))}.",
            )
        cur = self.get_settings()
        old_url: Optional[str] = None
        if norm_slot == "default_background":
            old_url = cur.get("default_background_video_url")
        elif norm_slot == "default_trailer":
            old_url = cur.get("default_trailer_video_url")
        else:
            old_url = (cur.get("sport_videos") or {}).get(norm_slot)

        saved = save_uploaded_video_file(
            raw_bytes=raw_bytes,
            original_filename=original_filename,
            content_type=content_type,
            prefix=f"hero_{norm_slot}",
            old_public_url=None,
        )

        if norm_slot == "default_background":
            cur["default_background_video_url"] = saved["public_url"]
        elif norm_slot == "default_trailer":
            cur["default_trailer_video_url"] = saved["public_url"]
        else:
            sv = dict(cur.get("sport_videos") or {})
            sv[norm_slot] = saved["public_url"]
            cur["sport_videos"] = sv

        updated = self._save_state(cur)
        cleaned_old_file = False
        if old_url and normalize_video_public_url(old_url) != normalize_video_public_url(saved["public_url"]):
            referenced_urls = self.get_all_referenced_video_urls(settings_override=updated)
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)
        return {
            **updated,
            "uploaded_slot": norm_slot,
            "uploaded": saved,
            "cleaned_old_file": cleaned_old_file,
        }

    async def upload_hero_video_stream(
        self,
        upload_file: UploadFile,
        original_filename: str,
        content_type: Optional[str],
        slot: str = "default_background",
    ) -> Dict[str, Any]:
        norm_slot = str(slot or "default_background").strip().lower()
        if norm_slot not in VALID_HERO_SLOTS:
            raise HTTPException(
                status_code=400,
                detail=f"Vị trí video '{slot}' không hợp lệ. Chỉ hỗ trợ: {', '.join(sorted(VALID_HERO_SLOTS))}.",
            )
        cur = self.get_settings()
        old_url: Optional[str] = None
        if norm_slot == "default_background":
            old_url = cur.get("default_background_video_url")
        elif norm_slot == "default_trailer":
            old_url = cur.get("default_trailer_video_url")
        else:
            old_url = (cur.get("sport_videos") or {}).get(norm_slot)

        saved = await save_uploaded_video_stream(
            upload_file=upload_file,
            original_filename=original_filename,
            content_type=content_type,
            prefix=f"hero_{norm_slot}",
            old_public_url=None,
        )

        if norm_slot == "default_background":
            cur["default_background_video_url"] = saved["public_url"]
        elif norm_slot == "default_trailer":
            cur["default_trailer_video_url"] = saved["public_url"]
        else:
            sv = dict(cur.get("sport_videos") or {})
            sv[norm_slot] = saved["public_url"]
            cur["sport_videos"] = sv

        updated = self._save_state(cur)
        cleaned_old_file = False
        if old_url and normalize_video_public_url(old_url) != normalize_video_public_url(saved["public_url"]):
            referenced_urls = self.get_all_referenced_video_urls(settings_override=updated)
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)
        return {
            **updated,
            "uploaded_slot": norm_slot,
            "uploaded": saved,
            "cleaned_old_file": cleaned_old_file,
        }

    def assign_default_video(self, video_url: str) -> Dict[str, Any]:
        """Assigns an existing video file in VIDEOS_DIR as the Homepage default background video."""
        canonical_url, disk_path = validate_existing_library_video_url(video_url)
        cur = self.get_settings()
        old_url = cur.get("default_background_video_url")
        cur["default_background_video_url"] = canonical_url
        updated = self._save_state(cur)

        cleaned_old_file = False
        if old_url and normalize_video_public_url(old_url) != canonical_url:
            referenced_urls = self.get_all_referenced_video_urls(settings_override=updated)
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)

        st = disk_path.stat()
        return {
            **updated,
            "assigned_slot": "default_background",
            "assigned": {
                "filename": disk_path.name,
                "public_url": canonical_url,
                "mime_type": EXT_TO_MIME.get(disk_path.suffix.lower(), "video/mp4"),
                "size_bytes": int(st.st_size),
                "size_mb": round(st.st_size / (1024 * 1024), 2),
            },
            "cleaned_old_file": cleaned_old_file,
        }

    def remove_hero_video(self, slot: str) -> Dict[str, Any]:
        norm_slot = str(slot or "").strip().lower()
        if norm_slot not in VALID_HERO_SLOTS:
            raise HTTPException(status_code=400, detail=f"Vị trí video '{slot}' không hợp lệ.")
        cur = self.get_settings()
        old_url: Optional[str] = None
        if norm_slot == "default_background":
            old_url = cur.get("default_background_video_url")
            cur["default_background_video_url"] = None
        elif norm_slot == "default_trailer":
            old_url = cur.get("default_trailer_video_url")
            cur["default_trailer_video_url"] = None
        else:
            sv = dict(cur.get("sport_videos") or {})
            old_url = sv.pop(norm_slot, None)
            cur["sport_videos"] = sv
        updated = self._save_state(cur)
        cleaned_old_file = False
        if old_url:
            referenced_urls = self.get_all_referenced_video_urls(settings_override=updated)
            cleaned_old_file = delete_video_file_if_unreferenced(old_url, referenced_urls)
        return {
            **updated,
            "cleaned_old_file": cleaned_old_file,
        }

    def _inspect_disk_video(self, public_url: Optional[str]) -> Dict[str, Any]:
        fname = ""
        if public_url and "/api/ai/marketing/videos/" in str(public_url):
            fname = str(public_url).split("/api/ai/marketing/videos/", 1)[-1].split("?", 1)[0]
        if not fname:
            return {"filename": "", "size_bytes": 0, "size_mb": 0.0, "file_exists": False, "mtime_iso": None}
        try:
            p = resolve_video_disk_path(fname)
            st = p.stat()
            return {
                "filename": p.name,
                "size_bytes": int(st.st_size),
                "size_mb": round(st.st_size / (1024 * 1024), 2),
                "file_exists": True,
                "mtime_iso": datetime.datetime.fromtimestamp(st.st_mtime).isoformat(),
            }
        except Exception:
            return {"filename": fname, "size_bytes": 0, "size_mb": 0.0, "file_exists": False, "mtime_iso": None}

    def build_video_library(self, campaigns: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        Builds a unified list of EVERY video managed in SPORTY:
        - Homepage Default Background & Default Trailer
        - Per-Sport Background Videos (legacy if present)
        - Per-Campaign Background & Trailer Videos (with live status & campaign title)
        - Any unattached video files sitting in data/marketing_videos/ so Admin can audit/clean storage
        - `reusable_files`: deduplicated list of ALL valid video files in VIDEOS_DIR sorted newest first
          with `used_by_count` and `used_by_labels` for clean Admin picker modals.
        """
        settings = self.get_settings()
        items: List[Dict[str, Any]] = []
        linked_filenames: Set[str] = set()
        usage_by_filename: Dict[str, List[str]] = {}

        def _append_item(
            item_id: str,
            scope: str,
            scope_label: str,
            role: str,
            slot: str,
            public_url: str,
            usage_label: str,
            updated_at: Optional[str] = None,
            extra: Optional[Dict[str, Any]] = None,
        ) -> None:
            info = self._inspect_disk_video(public_url)
            if info["filename"]:
                linked_filenames.add(info["filename"])
                usage_by_filename.setdefault(info["filename"], []).append(usage_label)
            row: Dict[str, Any] = {
                "id": item_id,
                "scope": scope,
                "scope_label": scope_label,
                "role": role,
                "slot": slot,
                "public_url": public_url,
                "filename": info["filename"] or Path(public_url).name,
                "size_bytes": info["size_bytes"],
                "size_mb": info["size_mb"],
                "file_exists": info["file_exists"],
                "updated_at": updated_at or info["mtime_iso"],
            }
            if extra:
                row.update(extra)
            items.append(row)

        # 1. Homepage default background & trailer
        if settings.get("default_background_video_url"):
            _append_item(
                item_id="hero:default_background",
                scope="HOMEPAGE",
                scope_label="Trang chủ mặc định",
                role="background",
                slot="default_background",
                public_url=str(settings["default_background_video_url"]),
                usage_label="Trang chủ mặc định",
                updated_at=settings.get("updated_at"),
                extra={"is_live": bool(settings.get("enabled", True))},
            )
        if settings.get("default_trailer_video_url"):
            _append_item(
                item_id="hero:default_trailer",
                scope="HOMEPAGE",
                scope_label="Trang chủ mặc định",
                role="trailer",
                slot="default_trailer",
                public_url=str(settings["default_trailer_video_url"]),
                usage_label="Trang chủ (Trailer)",
                updated_at=settings.get("updated_at"),
                extra={"is_live": True},
            )

        # 2. Per-sport homepage videos
        for sp_key, sp_url in (settings.get("sport_videos") or {}).items():
            if not sp_url:
                continue
            sp_label = SPORT_SLOT_LABELS.get(sp_key, sp_key)
            _append_item(
                item_id=f"sport:{sp_key}",
                scope="SPORT",
                scope_label=f"Bộ môn: {sp_label}",
                role="background",
                slot=sp_key,
                public_url=str(sp_url),
                usage_label=f"Bộ môn: {sp_label}",
                updated_at=settings.get("updated_at"),
                extra={"sport_key": sp_key, "is_live": bool(settings.get("enabled", True))},
            )

        # 3. Campaign videos + lightweight campaign picker list
        campaigns_options: List[Dict[str, Any]] = []
        for camp in campaigns or []:
            code = str(camp.get("campaign_code") or "").strip()
            if not code:
                continue
            title = str(camp.get("campaign_title") or camp.get("homepage_banner_headline") or code).strip()
            ctype = str(camp.get("campaign_type") or "PROMOTION").upper()
            lifecycle = str(camp.get("lifecycle_status") or "").upper()
            sync_st = str(camp.get("sync_status") or "").upper()
            is_live = sync_st in ("SYNCED_BOOKING_SERVICE", "SYNCED") and lifecycle not in ("REVOKED", "EXPIRED", "ENDED")
            ev = camp.get("event_metadata") if isinstance(camp.get("event_metadata"), dict) else {}
            bg_url = str(ev.get("video_url") or "").strip() or None
            tr_url = str(ev.get("promo_video_url") or "").strip() or None

            if lifecycle not in ("REVOKED", "EXPIRED", "ENDED"):
                campaigns_options.append(
                    {
                        "campaign_code": code,
                        "campaign_title": title,
                        "campaign_type": ctype,
                        "lifecycle_status": lifecycle or sync_st,
                        "is_live": is_live,
                        "video_url": bg_url,
                        "promo_video_url": tr_url,
                    }
                )

            if bg_url:
                _append_item(
                    item_id=f"camp:{code}:background",
                    scope="CAMPAIGN",
                    scope_label=title,
                    role="background",
                    slot="background",
                    public_url=bg_url,
                    usage_label=f"Chiến dịch: {title}",
                    updated_at=camp.get("updated_at") or camp.get("created_at"),
                    extra={
                        "campaign_code": code,
                        "campaign_title": title,
                        "campaign_type": ctype,
                        "lifecycle_status": lifecycle or sync_st,
                        "is_live": is_live,
                    },
                )
            if tr_url:
                _append_item(
                    item_id=f"camp:{code}:trailer",
                    scope="CAMPAIGN",
                    scope_label=title,
                    role="trailer",
                    slot="trailer",
                    public_url=tr_url,
                    usage_label=f"Chiến dịch (Trailer): {title}",
                    updated_at=camp.get("updated_at") or camp.get("created_at"),
                    extra={
                        "campaign_code": code,
                        "campaign_title": title,
                        "campaign_type": ctype,
                        "lifecycle_status": lifecycle or sync_st,
                        "is_live": is_live,
                    },
                )

        # Enrich linked items with reference counts
        for it in items:
            fname = it.get("filename") or ""
            labels = list(usage_by_filename.get(fname, []))
            it["used_by_count"] = len(labels)
            it["used_by_labels"] = labels

        # 4. Scan disk for ALL valid video files (deduplicated, sorted newest first)
        VIDEOS_DIR.mkdir(parents=True, exist_ok=True)
        disk_files = [
            p
            for p in VIDEOS_DIR.iterdir()
            if p.is_file() and p.suffix.lower() in ALLOWED_VIDEO_EXTS
        ]
        disk_files.sort(key=lambda x: x.stat().st_mtime, reverse=True)

        reusable_files: List[Dict[str, Any]] = []
        for p in disk_files:
            st = p.stat()
            updated_iso = datetime.datetime.fromtimestamp(st.st_mtime).isoformat()
            size_bytes = int(st.st_size)
            size_mb = round(size_bytes / (1024 * 1024), 2)
            public_url = f"/api/ai/marketing/videos/{p.name}"
            labels = list(usage_by_filename.get(p.name, []))
            reusable_files.append(
                {
                    "filename": p.name,
                    "public_url": public_url,
                    "size_bytes": size_bytes,
                    "size_mb": size_mb,
                    "updated_at": updated_iso,
                    "used_by_count": len(labels),
                    "used_by_labels": labels,
                }
            )
            if p.name not in linked_filenames:
                items.append(
                    {
                        "id": f"orphan:{p.name}",
                        "scope": "ORPHAN",
                        "scope_label": "Tệp lưu trữ chưa gắn",
                        "role": "trailer" if "trailer" in p.name.lower() else "background",
                        "slot": "orphan",
                        "public_url": public_url,
                        "filename": p.name,
                        "size_bytes": size_bytes,
                        "size_mb": size_mb,
                        "file_exists": True,
                        "is_live": False,
                        "updated_at": updated_iso,
                        "used_by_count": 0,
                        "used_by_labels": [],
                    }
                )

        # Compute physical storage across unique disk files (no double-counting reused videos)
        total_bytes = sum(int(f.get("size_bytes") or 0) for f in reusable_files)
        summary = {
            "total_videos": len(items),
            "reusable_files_count": len(reusable_files),
            "homepage_videos": sum(1 for i in items if i["scope"] == "HOMEPAGE"),
            "sport_videos": sum(1 for i in items if i["scope"] == "SPORT"),
            "campaign_videos": sum(1 for i in items if i["scope"] == "CAMPAIGN"),
            "orphan_videos": sum(1 for i in items if i["scope"] == "ORPHAN"),
            "total_size_bytes": total_bytes,
            "total_size_mb": round(total_bytes / (1024 * 1024), 2),
        }

        return {
            "success": True,
            "max_video_mb": MAX_VIDEO_MB,
            "summary": summary,
            "items": items,
            "reusable_files": reusable_files,
            "campaigns_options": campaigns_options,
        }

    def delete_orphan_video_file(self, filename: str, campaigns: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        Deletes an unlinked video file from disk safely.
        Strictly rejects with HTTP 409 if `used_by_count > 0` (referenced by Homepage or any campaign).
        """
        raw = unquote(str(filename or "").split("?", 1)[0].split("#", 1)[0]).strip()
        if not raw or "/" in raw or "\\" in raw or ".." in raw or "\x00" in raw:
            raise HTTPException(status_code=400, detail="Tên tệp video không hợp lệ.")
        p = resolve_video_disk_path(raw)
        canonical_url = f"/api/ai/marketing/videos/{p.name}"

        lib = self.build_video_library(campaigns)
        entry = next((f for f in lib["reusable_files"] if f["filename"] == p.name), None)
        if entry and int(entry.get("used_by_count") or 0) > 0:
            labels_preview = ", ".join((entry.get("used_by_labels") or [])[:3])
            raise HTTPException(
                status_code=409,
                detail=f"Không thể xóa tệp video '{p.name}' vì đang được sử dụng ({entry['used_by_count']} vị trí: {labels_preview}). Vui lòng gỡ khỏi Trang chủ/Chiến dịch trước khi xóa.",
            )

        all_refs = self.get_all_referenced_video_urls(campaigns=campaigns)
        if canonical_url in all_refs:
            raise HTTPException(
                status_code=409,
                detail=f"Không thể xóa tệp video '{p.name}' vì đang được sử dụng bởi Trang chủ hoặc Chiến dịch.",
            )

        p.unlink(missing_ok=True)
        return {"success": True, "deleted_filename": p.name}


hero_media_service = HeroMediaSettingsService()
