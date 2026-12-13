"""
SPORTY - 100% CPU Editorial News Cover Renderer v2.0 (Phase 2 Deep Hardening)
File: services/4-ai-service/app/extensions/news_cover_renderer.py

Render ảnh bìa Tạp chí Thể thao SPORTY `1200x630` chuẩn `.webp` (`quality=88, method=4`) hoàn toàn trên CPU:
- 6 mẫu bố cục tạp chí khác biệt rõ nét (`COVER_TEMPLATES`):
  1. `split_magazine`   — Tạp chí chia đôi cổ điển với dải accent dọc & ảnh/sân phải
  2. `stat_spotlight`   — Tiêu điểm cộng đồng & số liệu với thẻ dữ liệu kính mờ
  3. `matchday_card`    — Thẻ truyền hình trận đấu / sự kiện ánh đèn sân vận động
  4. `tip_editorial`    — Cẩm nang kỹ thuật với khối checklist điểm nhấn
  5. `tournament_gold`  — Khung vàng danh giá dành cho giải đấu & sự kiện lớn
  6. `minimal_court`    — Bố cục tối giản bản vẽ kiến trúc sân đấu hiện đại
- Unicode TrueType Font Lock: luôn nạp font TrueType tiếng Việt (Be Vietnam Pro -> Segoe UI / Arial -> DejaVu / Noto / Liberation).
- Ngắt dòng 100% theo ranh giới từ bằng `draw.textbbox()` với `line_height >= 1.32 * font_size` và đệm rộng chống cắt dấu hoa (`Ấ, Ầ, Ắ, Ổ, Ữ, Ặ`).
- Tự động tạo và tra cứu kho ảnh nền `data/editorial_backdrops/` kèm 5 thư mục con (`football`, `badminton`, `pickleball`, `tennis`, `basketball`).
- Hỗ trợ Tier-1 `event_asset_url` nội bộ hợp lệ và luân chuyển mẫu không lặp (`select_next_cover_template` / `pick_next_cover_template`).
"""

from __future__ import annotations

import datetime
import hashlib
import io
import math
import os
import re
import time
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont, ImageOps

from app.extensions.internal_event_harvester import (
    normalize_category,
    normalize_sport_type,
    sanitize_internal_media_path,
)
from app.extensions.poster_renderer import (
    POSTER_THEMES,
    PUBLIC_ASSETS_DIR,
    _fit_cover,
    normalize_layout,
)

CURRENT_FILE = Path(__file__).resolve()
SERVICE_ROOT = CURRENT_FILE.parents[2]
PROJECT_ROOT = CURRENT_FILE.parents[4]
NEWS_COVERS_DIR = SERVICE_ROOT / "data" / "news_covers"
NEWS_COVERS_DIR.mkdir(parents=True, exist_ok=True)

EDITORIAL_BACKDROPS_DIR = SERVICE_ROOT / "data" / "editorial_backdrops"

SPORT_BACKDROP_SUBDIRS: Dict[str, str] = {
    "Bóng đá": "football",
    "Cầu lông": "badminton",
    "Pickleball": "pickleball",
    "Tennis": "tennis",
    "Bóng rổ": "basketball",
}
SUBDIR_TO_SPORT_MAP: Dict[str, str] = {v: k for k, v in SPORT_BACKDROP_SUBDIRS.items()}


def _ensure_backdrop_dirs(base_dir: Path) -> None:
    base_dir.mkdir(parents=True, exist_ok=True)
    for sub in SPORT_BACKDROP_SUBDIRS.values():
        (base_dir / sub).mkdir(parents=True, exist_ok=True)


_ensure_backdrop_dirs(EDITORIAL_BACKDROPS_DIR)

COVER_WIDTH = 1200
COVER_HEIGHT = 630

MIN_BACKDROP_WIDTH = 600
MIN_PUBLIC_BACKDROP_BYTES = 30_000  # Loại ảnh placeholder nhỏ/kém nét (VD: badminton_bg.png 7.8KB)
MAX_COVER_UPLOAD_BYTES = 5 * 1024 * 1024   # 5 MB cho ảnh bìa bài báo tải lên
MAX_BACKDROP_UPLOAD_BYTES = 8 * 1024 * 1024  # 8 MB cho ảnh nền sân sở hữu

_SPOOF_TEXT_SIGNATURES: Tuple[bytes, ...] = (
    b"<svg",
    b"<html",
    b"<!doctype",
    b"<script",
    b"<?xml",
    b"<iframe",
    b"<body",
    b"javascript:",
)
_ALLOWED_PIL_FORMATS = frozenset({"PNG", "JPEG", "WEBP"})
_VALID_BACKDROP_SPORT_KEYS = frozenset(set(SPORT_BACKDROP_SUBDIRS.values()) | {"general"})

ALLOWED_COVER_EXTENSIONS = {".webp", ".png", ".jpg", ".jpeg"}
_SAFE_FILENAME_RE = re.compile(r"^[a-zA-Z0-9._-]+$")

MAGAZINE_FOOTER_BRAND = "SPORTY MAGAZINE • TẠP CHÍ THỂ THAO ĐỘC QUYỀN"

COVER_TEMPLATES: Tuple[str, ...] = (
    "split_magazine",
    "stat_spotlight",
    "matchday_card",
    "tip_editorial",
    "tournament_gold",
    "minimal_court",
)

COVER_TEMPLATE_LABELS: Dict[str, str] = {
    "split_magazine": "Tạp chí Chia đôi",
    "stat_spotlight": "Tiêu điểm Số liệu",
    "matchday_card": "Thẻ Trận đấu",
    "tip_editorial": "Cẩm nang Kỹ thuật",
    "tournament_gold": "Cúp Vàng Giải đấu",
    "minimal_court": "Tối giản Sân đấu",
}

SPORT_DEFAULT_THEME: Dict[str, str] = {
    "Bóng đá": "emerald-stadium",
    "Cầu lông": "cyan-neon",
    "Pickleball": "midnight-glass",
    "Tennis": "amber-night",
    "Bóng rổ": "festival-gold",
    "Thể thao chung": "event-announcement",
}

SPORT_SLUG_MAP: Dict[str, str] = {
    "Bóng đá": "bong-da",
    "Cầu lông": "cau-long",
    "Pickleball": "pickleball",
    "Tennis": "tennis",
    "Bóng rổ": "bong-ro",
    "Thể thao chung": "the-thao-chung",
}

SLUG_TO_SPORT_MAP: Dict[str, str] = {v: k for k, v in SPORT_SLUG_MAP.items()}
SLUG_TO_SPORT_MAP.update(SUBDIR_TO_SPORT_MAP)

SPORT_BACKDROP_CANDIDATES: Dict[str, Tuple[str, ...]] = {
    "Bóng đá": ("soccer_bg.png",),
    "Cầu lông": ("badminton_bg.png",),  # 7.8KB -> tự động bị lọc để vẽ đồ họa sân cầu lông sắc nét
    "Pickleball": (),
    "Tennis": ("tennis_bg.png",),
    "Bóng rổ": ("basketball_bg.png",),
    "Thể thao chung": (),
}

# Các mã kỹ thuật nội bộ TUYỆT ĐỐI không được in lên bề mặt ảnh bìa
_INTERNAL_TECH_CODES_RE = re.compile(
    r"\(\s*(?:ADMIN_MANUAL|AI_TOPIC|AI_EVENT|AI_COMMUNITY_DIGEST|AI_EVENT_BRIEF|RAG\s*VERIFIED|"
    r"split_magazine|stat_spotlight|matchday_card|tip_editorial|tournament_gold|minimal_court)\s*\)"
    r"|\b(?:ADMIN_MANUAL|AI_TOPIC|AI_EVENT|AI_COMMUNITY_DIGEST|AI_EVENT_BRIEF|RAG\s*VERIFIED|"
    r"split_magazine|stat_spotlight|matchday_card|tip_editorial|tournament_gold|minimal_court)\b",
    re.IGNORECASE,
)

# Cache tầng nền tĩnh theo (backdrop_key, sport_key, layout_key, template_key)
_COVER_BASE_CACHE: Dict[Tuple[str, str, str, str], Image.Image] = {}
_BACKDROP_FIT_CACHE: Dict[Tuple[str, float], Image.Image] = {}
_MAX_COVER_CACHE = 48


# =============================================================================
# UNICODE VIETNAMESE TRUETYPE FONT LOCK & WORD-BOUNDARY TYPOGRAPHY ENGINE
# =============================================================================

@lru_cache(maxsize=256)
def _load_vn_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    """
    Khóa nạp Font TrueType Unicode hỗ trợ đầy đủ dấu tiếng Việt hoa/thường:
    1. Be Vietnam Pro TTF đóng gói nội bộ (nếu có)
    2. Windows Segoe UI Bold/Semibold / Arial Bold / Tahoma
    3. Linux DejaVu Sans / Noto Sans / Liberation Sans
    Không bao giờ rơi về font bitmap mặc định thiếu dấu tiếng Việt.
    """
    px_size = max(12, int(size))
    font_dirs = [
        SERVICE_ROOT / "assets" / "fonts",
        PROJECT_ROOT / "frontend" / "public" / "fonts",
    ]
    bundled_names = (
        ("BeVietnamPro-Bold.ttf", "BeVietnamPro-SemiBold.ttf", "BeVietnamPro-ExtraBold.ttf")
        if bold
        else ("BeVietnamPro-Regular.ttf", "BeVietnamPro-Medium.ttf", "BeVietnamPro-SemiBold.ttf")
    )
    candidates: List[str] = []
    for fdir in font_dirs:
        for fname in bundled_names:
            candidates.append(str(fdir / fname))

    if bold:
        candidates.extend([
            r"C:\Windows\Fonts\segoeuib.ttf",
            r"C:\Windows\Fonts\seguisb.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
            r"C:\Windows\Fonts\tahomabd.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
        ])
    else:
        candidates.extend([
            r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arial.ttf",
            r"C:\Windows\Fonts\tahoma.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
            "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
        ])

    for path_str in candidates:
        if os.path.isfile(path_str):
            try:
                return ImageFont.truetype(path_str, size=px_size)
            except Exception:
                continue

    raise RuntimeError(
        "Không tìm thấy font TrueType Unicode tiếng Việt hợp lệ (Be Vietnam Pro / Segoe UI / Arial / DejaVuSans)."
    )


def _sanitize_cover_display_text(text: str) -> str:
    """
    Loại bỏ emoji ngoài bảng BMP (tránh ô vuông tofu) VÀ loại bỏ mọi mã kỹ thuật nội bộ
    (AI_TOPIC, AI_EVENT, RAG VERIFIED, tên template) khỏi văn bản in trên ảnh bìa.
    Giữ nguyên 100% dấu tiếng Việt hoa/thường và dấu câu tạp chí.
    """
    if not text:
        return ""
    bmp_only = "".join(
        ch for ch in str(text)
        if ord(ch) < 0x10000 and not (0x2600 <= ord(ch) <= 0x27BF)
    )
    no_tech = _INTERNAL_TECH_CODES_RE.sub("", bmp_only)
    cleaned = re.sub(r"\s+", " ", no_tech).strip(" •-|")
    return cleaned


def _measure_text_width(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> float:
    if not text:
        return 0.0
    bbox = draw.textbbox((0, 0), text, font=font)
    return float(max(0, bbox[2] - bbox[0]))


def _measure_text_box(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> Tuple[int, int]:
    if not text:
        return (0, 0)
    bbox = draw.textbbox((0, 0), text, font=font)
    return (max(0, int(bbox[2] - bbox[0])), max(0, int(bbox[3] - bbox[1])))


def _trim_words_to_width(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: float,
    ellipsis: str = "...",
) -> str:
    """Rút gọn văn bản tuyệt đối theo ranh giới từ tiếng Việt (không bao giờ cắt ngang chữ)."""
    if _measure_text_width(draw, text, font) <= max_width:
        return text
    words = text.split()
    if not words:
        return ""
    for end_idx in range(len(words) - 1, 0, -1):
        prefix = " ".join(words[:end_idx]).rstrip(" •-,;:/|(")
        if not prefix:
            continue
        cand = f"{prefix}{ellipsis}"
        if _measure_text_width(draw, cand, font) <= max_width:
            return cand
    return words[0]


def _wrap_words_strict(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: int,
) -> List[str]:
    words = text.split()
    if not words:
        return []
    lines: List[str] = []
    current = words[0]
    for word in words[1:]:
        candidate = f"{current} {word}"
        if _measure_text_width(draw, candidate, font) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = word
    lines.append(current)
    return lines


def _fit_title_block(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    max_lines: int = 3,
    start_size: int = 54,
    min_size: int = 28,
    max_height: int = 270,
    bold: bool = True,
) -> Tuple[List[str], ImageFont.FreeTypeFont, int, int]:
    """
    Tự động chọn cỡ chữ lớn nhất khớp gọn trong `max_lines` dòng và `max_height` px
    bằng `draw.textbbox()` với `line_step >= 1.34 * font_size` bảo vệ trọn vẹn dấu tiếng Việt hoa xếp chồng.
    Trả về `(lines, font, font_size, line_step)`.
    """
    clean = _sanitize_cover_display_text(text)
    if not clean:
        f = _load_vn_font(start_size, bold=bold)
        return [], f, start_size, int(math.ceil(start_size * 1.35))

    for size in range(int(start_size), int(min_size) - 1, -2):
        font = _load_vn_font(size, bold=bold)
        lines = _wrap_words_strict(draw, clean, font, max_width)
        if len(lines) <= max_lines and all(_measure_text_width(draw, ln, font) <= max_width for ln in lines):
            max_glyph_h = max((_measure_text_box(draw, ln, font)[1] for ln in lines), default=size)
            line_step = max(int(math.ceil(size * 1.35)), max_glyph_h + 12)
            block_h = max_glyph_h + line_step * max(0, len(lines) - 1)
            if block_h <= max_height:
                return lines, font, size, line_step

    font = _load_vn_font(min_size, bold=bold)
    all_lines = _wrap_words_strict(draw, clean, font, max_width)
    kept = all_lines[:max_lines]
    if len(all_lines) > max_lines and kept:
        kept[-1] = _trim_words_to_width(draw, f"{kept[-1]} {all_lines[max_lines]}", font, max_width)
    elif kept and _measure_text_width(draw, kept[-1], font) > max_width:
        kept[-1] = _trim_words_to_width(draw, kept[-1], font, max_width)
    max_glyph_h = max((_measure_text_box(draw, ln, font)[1] for ln in kept), default=min_size)
    line_step = max(int(math.ceil(min_size * 1.35)), max_glyph_h + 10)
    return kept, font, min_size, line_step


def _fit_single_line_text(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    start_size: int = 20,
    min_size: int = 14,
    bold: bool = False,
) -> Tuple[str, ImageFont.FreeTypeFont]:
    clean = _sanitize_cover_display_text(text)
    if not clean:
        return "", _load_vn_font(start_size, bold=bold)
    for size in range(int(start_size), int(min_size) - 1, -1):
        font = _load_vn_font(size, bold=bold)
        if _measure_text_width(draw, clean, font) <= max_width:
            return clean, font
    min_font = _load_vn_font(min_size, bold=bold)
    return _trim_words_to_width(draw, clean, min_font, max_width), min_font


def _draw_title_lines(
    draw: ImageDraw.ImageDraw,
    lines: List[str],
    font: ImageFont.FreeTypeFont,
    line_step: int,
    start_y: int,
    x_left: Optional[int],
    color: Tuple[int, int, int],
    centered: bool = False,
) -> int:
    """
    Vẽ từng dòng tiêu đề với độ lệch `bbox[1]` chuẩn xác để dấu mũ/sắc/huyền trên chữ hoa
    không bao giờ bị cắt cạnh trên hoặc chạm dòng trên. Trả về tọa độ đáy khối chữ.
    """
    cur_y = start_y
    last_bottom = start_y
    for ln in lines:
        bbox = draw.textbbox((0, 0), ln, font=font)
        lw = bbox[2] - bbox[0]
        lh = bbox[3] - bbox[1]
        tx = (COVER_WIDTH - lw) // 2 if centered else int(x_left or 64)
        ty = cur_y - bbox[1]
        draw.text((tx + 2, ty + 3), ln, font=font, fill=(0, 0, 0, 175))
        draw.text((tx, ty), ln, font=font, fill=color)
        last_bottom = cur_y + lh
        cur_y += line_step
    return last_bottom


# =============================================================================
# FILENAME SANITIZER, TEMPLATE ROTATION & BACKDROP RESOLUTION
# =============================================================================

def sanitize_cover_filename(filename: str) -> Optional[str]:
    """
    Kiểm tra nghiêm ngặt tên file ảnh bìa chống Path Traversal:
    - Tự động tách bỏ phần query string (`?v=...`) hoặc fragment (`#...`)
    - Chỉ chấp nhận `[a-zA-Z0-9._-]+`, từ chối `..`, `/`, `\\`, tên bắt đầu bằng `.`, dài > 160
    - Chỉ cho phép phần mở rộng `.webp`, `.png`, `.jpg`, `.jpeg`
    """
    if not filename or not isinstance(filename, str):
        return None
    raw = filename.strip().split("?", 1)[0].split("#", 1)[0].strip()
    if not raw or len(raw) > 160:
        return None
    if ".." in raw or "/" in raw or "\\" in raw or raw.startswith("."):
        return None
    if not _SAFE_FILENAME_RE.match(raw):
        return None
    ext = Path(raw).suffix.lower()
    if ext not in ALLOWED_COVER_EXTENSIONS:
        return None
    if Path(raw).stem == "":
        return None
    return raw


def _safe_slug_stem(slug: str) -> str:
    norm = unicodedata.normalize("NFD", str(slug or ""))
    ascii_str = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn")
    ascii_str = ascii_str.replace("đ", "d").replace("Đ", "D").lower()
    cleaned = re.sub(r"[^a-z0-9_-]+", "-", ascii_str).strip("-_")
    if not cleaned:
        return f"editorial-{int(time.time())}"
    # Giữ độ dài an toàn trên ranh giới dấu gạch ngang (không cắt ngang từ)
    tokens = [tok for tok in cleaned.split("-") if tok]
    assembled: List[str] = []
    total_len = 0
    for tok in tokens:
        add_len = len(tok) + (1 if assembled else 0)
        if total_len + add_len > 92 and assembled:
            break
        assembled.append(tok)
        total_len += add_len
    return "-".join(assembled) if assembled else f"editorial-{int(time.time())}"


def select_next_cover_template(
    recent_templates: Optional[Sequence[str]] = None,
    category: Optional[str] = None,
    origin_type: str = "AI_TOPIC",
) -> str:
    """
    Chọn mẫu ảnh bìa tối ưu theo chuyên mục & loại bài viết,
    bảo đảm TUYỆT ĐỐI không lặp lại mẫu của bài liền trước và xoay vòng đủ cả 6 bố cục.
    """
    norm_origin = str(origin_type or "AI_TOPIC").strip().upper()
    norm_cat = normalize_category(category, default="") if category else ""

    if norm_origin == "AI_EVENT" or norm_cat == "Sự kiện SPORTY":
        preferred = [
            "tournament_gold",
            "matchday_card",
            "split_magazine",
            "stat_spotlight",
            "minimal_court",
            "tip_editorial",
        ]
    elif norm_origin == "AI_COMMUNITY_DIGEST" or norm_cat == "Nhịp đập cộng đồng":
        preferred = [
            "stat_spotlight",
            "matchday_card",
            "split_magazine",
            "minimal_court",
            "tip_editorial",
            "tournament_gold",
        ]
    elif norm_cat in ("Cẩm nang kỹ thuật", "Dinh dưỡng & Thể lực"):
        preferred = [
            "tip_editorial",
            "split_magazine",
            "minimal_court",
            "stat_spotlight",
            "matchday_card",
            "tournament_gold",
        ]
    elif norm_cat == "Chiến thuật & Luật chơi":
        preferred = [
            "minimal_court",
            "split_magazine",
            "tip_editorial",
            "matchday_card",
            "stat_spotlight",
            "tournament_gold",
        ]
    else:
        preferred = list(COVER_TEMPLATES)

    cleaned_recent = [
        str(t).strip().lower()
        for t in (recent_templates or [])
        if str(t).strip().lower() in COVER_TEMPLATES
    ]
    if not cleaned_recent:
        return preferred[0]

    # Hỗ trợ đồng thời cả thứ tự mới-nhất-đầu-mảng (DB ORDER BY DESC / insert(0, ...))
    # và thứ tự thời gian (append(...)):
    # 1. Cấm tuyệt đối 2 phần tử đầu-cuối `edge_hard = {cleaned_recent[0], cleaned_recent[-1]}`
    #    (bảo đảm toán học KHÔNG BAO GIỜ lặp mẫu bài liền trước ở mọi độ dài và mọi thứ tự lịch sử).
    # 2. Ưu tiên mẫu ít dùng nhất (cân bằng tần suất 6/6 bố cục) rồi theo thứ tự ưu tiên chuyên mục.
    counts: Dict[str, int] = {tpl: 0 for tpl in COVER_TEMPLATES}
    for tpl in cleaned_recent:
        counts[tpl] += 1

    edge_hard = {cleaned_recent[0], cleaned_recent[-1]}
    preferred_rank = {tpl: idx for idx, tpl in enumerate(preferred)}
    ranked = sorted(
        preferred,
        key=lambda tpl: (tpl in edge_hard, counts[tpl], preferred_rank[tpl]),
    )
    return ranked[0]


def pick_next_cover_template(
    recent_templates: Optional[Sequence[str]] = None,
    origin_type: str = "AI_TOPIC",
    category: Optional[str] = None,
) -> str:
    """Alias tương thích ngược cho `select_next_cover_template()`."""
    return select_next_cover_template(
        recent_templates=recent_templates,
        category=category,
        origin_type=origin_type,
    )


def _resolve_owned_backdrop(sport_type: str) -> Optional[Path]:
    """
    Ưu tiên 1: Tìm ảnh nền sở hữu trong `data/editorial_backdrops/` (cả thư mục phẳng lẫn thư mục con bộ môn).
    Yêu cầu `width >= 600`.
    """
    EDITORIAL_BACKDROPS_DIR.mkdir(parents=True, exist_ok=True)
    sport_slug = SPORT_SLUG_MAP.get(sport_type, "the-thao-chung")
    subdir_name = SPORT_BACKDROP_SUBDIRS.get(sport_type)

    candidates: List[Path] = []
    # 1a. Kiểm tra thư mục con theo bộ môn (football/, badminton/, pickleball/, tennis/, basketball/)
    if subdir_name:
        sub_path = EDITORIAL_BACKDROPS_DIR / subdir_name
        if sub_path.is_dir():
            for p in sub_path.iterdir():
                if p.is_file() and p.suffix.lower() in ALLOWED_COVER_EXTENSIONS:
                    candidates.append(p)

    # 1b. Kiểm tra file phẳng đặt tiền tố theo bộ môn (bong-da_*, pickleball_*, football_*)
    prefixes = (f"{sport_slug}_", f"{sport_slug}-")
    if subdir_name and subdir_name != sport_slug:
        prefixes = prefixes + (f"{subdir_name}_", f"{subdir_name}-")
    for p in EDITORIAL_BACKDROPS_DIR.iterdir():
        if not p.is_file() or p.suffix.lower() not in ALLOWED_COVER_EXTENSIONS:
            continue
        if p.name.lower().startswith(prefixes):
            candidates.append(p)

    candidates.sort(key=lambda item: item.stat().st_mtime, reverse=True)
    for cand in candidates:
        try:
            with Image.open(cand) as probe:
                if probe.width >= MIN_BACKDROP_WIDTH:
                    return cand
        except Exception:
            continue
    return None


def _resolve_highres_backdrop(sport_type: str) -> Optional[Path]:
    """
    Thác tìm ảnh nền:
    1. Ảnh sở hữu riêng trong `data/editorial_backdrops/` hoặc thư mục con bộ môn (`width >= 600`).
    2. Ảnh nền trong `frontend/public/` CHỈ khi `width >= 600` VÀ `file_size >= 30KB`
       (loại bỏ tuyệt đối `badminton_bg.png` 7.8KB).
    """
    owned = _resolve_owned_backdrop(sport_type)
    if owned is not None:
        return owned

    candidates = SPORT_BACKDROP_CANDIDATES.get(sport_type, ())
    for fname in candidates:
        candidate_path = PUBLIC_ASSETS_DIR / fname
        if not candidate_path.exists() or not candidate_path.is_file():
            continue
        try:
            if candidate_path.stat().st_size < MIN_PUBLIC_BACKDROP_BYTES:
                continue
            with Image.open(candidate_path) as probe:
                if probe.width >= MIN_BACKDROP_WIDTH:
                    return candidate_path
        except Exception:
            continue
    return None


def _verify_clean_internal_event_asset(event_asset_url: Optional[str]) -> Optional[Dict[str, Any]]:
    """
    Kiểm tra Tier-1 `event_asset_url` qua `sanitize_internal_media_path`: chỉ chấp nhận đường dẫn cục bộ
    bắt đầu bằng `/` trỏ tới file ảnh nội bộ có thật trong thư mục sở hữu SPORTY (rộng >= 600px, ngang >= dọc).
    Tuyệt đối không bao giờ tải ảnh từ URL Internet ngoài (`http://`, `https://`, `//`).
    """
    if not event_asset_url or not isinstance(event_asset_url, str):
        return None
    sanitized = sanitize_internal_media_path(event_asset_url, strict=False)
    if not sanitized:
        return None
    raw_url = sanitized.split("?", 1)[0].split("#", 1)[0].strip()
    if not raw_url.startswith("/") or raw_url.startswith("//") or ".." in raw_url:
        return None

    local_path: Optional[Path] = None
    allowed_roots = [
        (SERVICE_ROOT / "data" / "posters").resolve(),
        NEWS_COVERS_DIR.resolve(),
        EDITORIAL_BACKDROPS_DIR.resolve(),
        PUBLIC_ASSETS_DIR.resolve(),
    ]

    if raw_url.startswith("/api/ai/marketing/posters/"):
        fname = sanitize_cover_filename(raw_url.rsplit("/", 1)[-1])
        if fname:
            local_path = (SERVICE_ROOT / "data" / "posters" / fname).resolve()
    elif raw_url.startswith("/api/news/covers/"):
        fname = sanitize_cover_filename(raw_url.rsplit("/", 1)[-1])
        if fname:
            local_path = (NEWS_COVERS_DIR / fname).resolve()
    elif raw_url.startswith("/api/news/backdrops/"):
        rel_bd = raw_url[len("/api/news/backdrops/"):].strip("/")
        parts = [pt for pt in rel_bd.split("/") if pt]
        if len(parts) == 1:
            fname = sanitize_cover_filename(parts[0])
            if fname:
                local_path = (EDITORIAL_BACKDROPS_DIR / fname).resolve()
        elif len(parts) == 2 and parts[0].lower() in _VALID_BACKDROP_SPORT_KEYS:
            fname = sanitize_cover_filename(parts[1])
            if fname:
                local_path = (EDITORIAL_BACKDROPS_DIR / parts[0].lower() / fname).resolve()
    else:
        fname = sanitize_cover_filename(raw_url.lstrip("/"))
        if fname:
            local_path = (PUBLIC_ASSETS_DIR / fname).resolve()

    if local_path is None or not local_path.exists() or not local_path.is_file():
        return None
    if not any(root in local_path.parents for root in allowed_roots):
        return None

    try:
        size_bytes = int(local_path.stat().st_size)
        min_bytes = 8_000 if local_path.suffix.lower() == ".webp" else MIN_PUBLIC_BACKDROP_BYTES
        if size_bytes < min_bytes:
            return None
        with Image.open(local_path) as im:
            w, h = im.size
            if w < MIN_BACKDROP_WIDTH or w < h:
                return None
            return {
                "filename": local_path.name,
                "file_path": str(local_path),
                "clean_url": raw_url,
                "width": w,
                "height": h,
                "size_bytes": size_bytes,
            }
    except Exception:
        return None


# =============================================================================
# STRICT PILLOW UPLOAD SANITIZER (ANTI-SVG/HTML SPOOF + EXIF STRIP -> WEBP)
# =============================================================================

def _validate_safe_raster_image_bytes(
    file_bytes: bytes,
    *,
    max_bytes: int,
    original_filename: str = "",
) -> Image.Image:
    """
    Xác thực nghiêm ngặt tệp ảnh tải lên trên 100% CPU:
    1. Chặn rỗng hoặc vượt quá giới hạn `max_bytes`.
    2. Chặn giả mạo tệp văn bản/SVG/HTML/XML/script (VD: file `.svg` đổi đuôi thành `.png`).
    3. Chạy `Image.open(...).verify()` và chỉ chấp nhận định dạng ảnh thật `PNG`, `JPEG`, `WEBP`.
    4. Mở lại kèm `ImageOps.exif_transpose()` và chuyển sang RGB sạch (xóa sạch 100% EXIF metadata).
    """
    if not file_bytes or not isinstance(file_bytes, (bytes, bytearray)):
        raise ValueError("Tệp ảnh tải lên rỗng hoặc không hợp lệ.")
    raw_bytes = bytes(file_bytes)
    if len(raw_bytes) > int(max_bytes):
        max_mb = round(max_bytes / (1024 * 1024), 1)
        raise ValueError(f"Dung lượng tệp vượt quá giới hạn cho phép ({max_mb}MB).")

    if original_filename:
        ext = Path(str(original_filename)).suffix.lower()
        if ext and ext not in ALLOWED_COVER_EXTENSIONS:
            raise ValueError("Chỉ chấp nhận tệp ảnh định dạng .webp, .png, .jpg hoặc .jpeg.")

    head_lower = raw_bytes[:1024].lstrip().lower()
    for sig in _SPOOF_TEXT_SIGNATURES:
        if sig in head_lower:
            raise ValueError("Phát hiện nội dung SVG/HTML/XML giả mạo ảnh — hệ thống đã từ chối tệp này.")

    try:
        with Image.open(io.BytesIO(raw_bytes)) as probe:
            img_format = str(probe.format or "").strip().upper()
            if img_format not in _ALLOWED_PIL_FORMATS:
                raise ValueError(f"Định dạng ảnh '{img_format or 'unknown'}' không được phép (chỉ nhận PNG, JPEG, WEBP).")
            probe.verify()
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"Tệp tải lên không phải ảnh hợp lệ hoặc bị hỏng: {exc}") from exc

    try:
        with Image.open(io.BytesIO(raw_bytes)) as raw_im:
            transposed = ImageOps.exif_transpose(raw_im)
            rgb = transposed.convert("RGB")
            clean_img = Image.new("RGB", rgb.size)
            clean_img.paste(rgb)
            return clean_img
    except Exception as exc:
        raise ValueError(f"Không thể xử lý dữ liệu ảnh tải lên: {exc}") from exc


def sanitize_and_save_uploaded_cover(
    *,
    slug: str,
    file_bytes: bytes,
    original_filename: str = "upload.png",
    max_bytes: int = MAX_COVER_UPLOAD_BYTES,
) -> Dict[str, Any]:
    """
    Kiểm duyệt an toàn ảnh bìa Admin tải lên, xoay đúng hướng EXIF, xóa sạch EXIF,
    cắt vừa khung `1200x630` (LANCZOS) và lưu thành `{safe_slug}-custom-{ts}.webp` (`quality=88, method=4`).
    """
    clean_img = _validate_safe_raster_image_bytes(
        file_bytes,
        max_bytes=max_bytes,
        original_filename=original_filename,
    )
    fitted = ImageOps.fit(clean_img, (COVER_WIDTH, COVER_HEIGHT), method=Image.Resampling.LANCZOS)

    NEWS_COVERS_DIR.mkdir(parents=True, exist_ok=True)
    safe_stem = _safe_slug_stem(slug)
    ts = int(time.time())
    filename = sanitize_cover_filename(f"{safe_stem}-custom-{ts}.webp")
    if not filename:
        filename = f"editorial-custom-{ts}.webp"

    target_path = (NEWS_COVERS_DIR / filename).resolve()
    if NEWS_COVERS_DIR.resolve() not in target_path.parents:
        raise ValueError("Đường dẫn lưu ảnh bìa không hợp lệ.")

    fitted.save(target_path, format="WEBP", quality=88, method=4)
    size_bytes = int(target_path.stat().st_size)
    return {
        "filename": filename,
        "file_path": str(target_path),
        "thumbnail_url": f"/api/news/covers/{filename}?v={ts}",
        "cover_template": "custom_upload",
        "width": COVER_WIDTH,
        "height": COVER_HEIGHT,
        "size_bytes": size_bytes,
    }


def _normalize_backdrop_sport_key(sport_or_key: str) -> Optional[str]:
    raw = str(sport_or_key or "").strip()
    if not raw or ".." in raw or "/" in raw or "\\" in raw:
        return None
    low = raw.lower()
    if low in _VALID_BACKDROP_SPORT_KEYS:
        return low
    norm_sport = normalize_sport_type(raw)
    return SPORT_BACKDROP_SUBDIRS.get(norm_sport, "general")


# =============================================================================
# OWNED EDITORIAL BACKDROPS CRUD (data/editorial_backdrops/{sport_key}/)
# =============================================================================

def list_editorial_backdrops() -> List[Dict[str, Any]]:
    """
    Liệt kê toàn bộ ảnh nền sân bản quyền sạch trong `data/editorial_backdrops/`
    và các thư mục con bộ môn (`football`, `badminton`, `pickleball`, `tennis`, `basketball`, `general`).
    """
    EDITORIAL_BACKDROPS_DIR.mkdir(parents=True, exist_ok=True)
    entries: List[Tuple[float, Dict[str, Any]]] = []

    def _scan_file(p: Path, forced_sport: Optional[str] = None, forced_key: Optional[str] = None) -> None:
        if not p.is_file() or p.suffix.lower() not in ALLOWED_COVER_EXTENSIONS:
            return
        fname = sanitize_cover_filename(p.name)
        if not fname:
            return
        prefix = fname.split("_", 1)[0].split("-", 1)[0].lower()
        sport_type = forced_sport or SLUG_TO_SPORT_MAP.get(prefix, "Thể thao chung")
        sport_key = forced_key or SPORT_BACKDROP_SUBDIRS.get(sport_type, "general")
        try:
            with Image.open(p) as im:
                width, height = im.size
        except Exception:
            return
        stat = p.stat()
        iso_ts = datetime.datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%dT%H:%M:%S")
        url = f"/api/news/backdrops/{forced_key}/{fname}" if forced_key else f"/api/news/backdrops/{fname}"
        entries.append((
            stat.st_mtime,
            {
                "filename": fname,
                "sport_key": sport_key,
                "sport_type": sport_type,
                "url": url,
                "width": width,
                "height": height,
                "size_bytes": int(stat.st_size),
                "created_at": iso_ts,
                "updated_at": iso_ts,
            },
        ))

    for p in EDITORIAL_BACKDROPS_DIR.iterdir():
        if p.is_file():
            _scan_file(p)
        elif p.is_dir() and p.name.lower() in _VALID_BACKDROP_SPORT_KEYS:
            sub_key = p.name.lower()
            sub_sport = SUBDIR_TO_SPORT_MAP.get(sub_key, "Thể thao chung")
            for sp in p.iterdir():
                _scan_file(sp, forced_sport=sub_sport, forced_key=sub_key)

    entries.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in entries]


def save_editorial_backdrop(
    sport_type: str,
    file_bytes: bytes,
    original_filename: str,
) -> Dict[str, Any]:
    """
    Kiểm duyệt an toàn ảnh nền sân bản quyền sạch (max 8MB, chống giả mạo SVG/HTML, xóa sạch EXIF)
    và lưu thành `.webp` trong `EDITORIAL_BACKDROPS_DIR / sport_key / filename`.
    """
    im = _validate_safe_raster_image_bytes(
        file_bytes,
        max_bytes=MAX_BACKDROP_UPLOAD_BYTES,
        original_filename=original_filename,
    )

    if im.width < MIN_BACKDROP_WIDTH or im.height < 300:
        raise ValueError(
            f"Ảnh nền quá nhỏ ({im.width}x{im.height}px). Vui lòng dùng ảnh có chiều rộng tối thiểu {MIN_BACKDROP_WIDTH}px."
        )

    if im.width > 1600:
        ratio = 1600.0 / im.width
        im = im.resize((1600, max(300, int(round(im.height * ratio)))), Image.Resampling.LANCZOS)

    norm_sport = normalize_sport_type(sport_type)
    sport_key = SPORT_BACKDROP_SUBDIRS.get(norm_sport, "general")
    sport_slug = SPORT_SLUG_MAP.get(norm_sport, "the-thao-chung")
    ts = int(time.time())
    digest = hashlib.sha256(file_bytes).hexdigest()[:8]
    filename = sanitize_cover_filename(f"{sport_slug}_{ts}_{digest}.webp")
    if not filename:
        raise ValueError("Không thể tạo tên file ảnh nền hợp lệ.")

    target_dir = EDITORIAL_BACKDROPS_DIR / sport_key
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = (target_dir / filename).resolve()
    if target_dir.resolve() not in target_path.parents:
        raise ValueError("Đường dẫn lưu ảnh nền không hợp lệ.")

    im.save(target_path, format="WEBP", quality=88, method=2)
    _COVER_BASE_CACHE.clear()
    _BACKDROP_FIT_CACHE.clear()

    stat = target_path.stat()
    iso_ts = datetime.datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%dT%H:%M:%S")
    return {
        "filename": filename,
        "sport_key": sport_key,
        "sport_type": norm_sport,
        "file_path": str(target_path),
        "url": f"/api/news/backdrops/{sport_key}/{filename}",
        "width": im.width,
        "height": im.height,
        "size_bytes": int(stat.st_size),
        "created_at": iso_ts,
        "updated_at": iso_ts,
    }


def delete_editorial_backdrop_by_sport(sport_key: str, filename: str) -> bool:
    """
    Xóa an toàn 1 ảnh nền theo cặp `(sport_key, filename)` bên trong `data/editorial_backdrops/{sport_key}/`
    với kiểm tra nghiêm ngặt anti-traversal bằng `Path.resolve()`.
    """
    norm_key = _normalize_backdrop_sport_key(sport_key)
    safe_name = sanitize_cover_filename(filename)
    if not norm_key or not safe_name:
        return False

    sub_root = (EDITORIAL_BACKDROPS_DIR / norm_key).resolve()
    base_root = EDITORIAL_BACKDROPS_DIR.resolve()
    if base_root not in sub_root.parents:
        return False

    target = (sub_root / safe_name).resolve()
    if sub_root not in target.parents:
        return False
    if target.exists() and target.is_file():
        target.unlink(missing_ok=True)
        _COVER_BASE_CACHE.clear()
        _BACKDROP_FIT_CACHE.clear()
        return True
    return False


def delete_editorial_backdrop(filename: str) -> bool:
    """Xóa an toàn 1 ảnh nền trong `data/editorial_backdrops/` hoặc bất kỳ thư mục con bộ môn nào."""
    safe_name = sanitize_cover_filename(filename)
    if not safe_name:
        return False
    root = EDITORIAL_BACKDROPS_DIR.resolve()
    candidates = [EDITORIAL_BACKDROPS_DIR / safe_name] + [
        EDITORIAL_BACKDROPS_DIR / sub / safe_name for sub in sorted(_VALID_BACKDROP_SPORT_KEYS)
    ]
    for cand in candidates:
        resolved = cand.resolve()
        if root not in resolved.parents:
            continue
        if resolved.exists() and resolved.is_file():
            resolved.unlink(missing_ok=True)
            _COVER_BASE_CACHE.clear()
            _BACKDROP_FIT_CACHE.clear()
            return True
    return False


# =============================================================================
# SHARED VECTOR / SCRIM / SPORT COURT PRIMITIVES (PURE CPU, 0% VRAM)
# =============================================================================

def _create_diagonal_scrim(
    width: int,
    height: int,
    top_rgb: Tuple[int, int, int],
    mid_rgb: Tuple[int, int, int],
    bottom_rgb: Tuple[int, int, int],
    has_photo: bool,
    left_bias: float = 0.58,
) -> Image.Image:
    gw, gh = 84, 44
    scrim = Image.new("RGBA", (gw, gh))
    px = scrim.load()
    for y in range(gh):
        ty = y / max(1, gh - 1)
        for x in range(gw):
            tx = x / max(1, gw - 1)
            d = min(1.0, max(0.0, tx * 0.72 + ty * 0.28))
            if d <= 0.52:
                k = d / 0.52
                r = int(top_rgb[0] + (mid_rgb[0] - top_rgb[0]) * k)
                g = int(top_rgb[1] + (mid_rgb[1] - top_rgb[1]) * k)
                b = int(top_rgb[2] + (mid_rgb[2] - top_rgb[2]) * k)
            else:
                k = (d - 0.52) / 0.48
                r = int(mid_rgb[0] + (bottom_rgb[0] - mid_rgb[0]) * k)
                g = int(mid_rgb[1] + (bottom_rgb[1] - mid_rgb[1]) * k)
                b = int(mid_rgb[2] + (bottom_rgb[2] - mid_rgb[2]) * k)

            if has_photo:
                if tx < left_bias:
                    alpha = int(244 - (tx / max(0.05, left_bias)) * 30)
                else:
                    alpha = int(214 - ((tx - left_bias) / max(0.05, 1.0 - left_bias)) * 78)
                alpha = max(128, min(246, alpha + int(ty * 14)))
            else:
                alpha = 255
            px[x, y] = (r, g, b, alpha)
    return scrim.resize((width, height), Image.Resampling.BILINEAR)


def _draw_spotlight_glow(
    canvas: Image.Image,
    center: Tuple[int, int],
    radius: int,
    rgb: Tuple[int, int, int],
    peak_alpha: int = 86,
) -> None:
    qw, qh = max(1, canvas.width // 8), max(1, canvas.height // 8)
    glow = Image.new("RGBA", (qw, qh), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glow)
    cx, cy = center[0] // 8, center[1] // 8
    rad = max(6, radius // 8)
    steps = 5
    for i in range(steps, 0, -1):
        r = int(rad * (i / steps))
        a = int(peak_alpha * ((1.0 - (i - 1) / steps) ** 1.6))
        gdraw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(*rgb, a))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=7))
    canvas.alpha_composite(glow.resize((canvas.width, canvas.height), Image.Resampling.BILINEAR))


def _draw_court_diagram(
    draw: ImageDraw.ImageDraw,
    sport_type: str,
    box: Tuple[int, int, int, int],
    accent: Tuple[int, int, int],
    accent_bright: Tuple[int, int, int],
    accent_alt: Tuple[int, int, int],
    line_alpha: int,
    soft_alpha: int,
) -> None:
    """
    Vẽ hình học sân đấu đặc trưng từng bộ môn khi dùng nền vector (hoặc tăng chiều sâu):
    Bóng đá (sọc cỏ + vòng cấm + vòng tròn trung tâm), Cầu lông (thảm xanh + lưới + vạch giao cầu),
    Pickleball (vùng Kitchen NVZ nổi bật + bóng đục lỗ), Tennis (sân cứng + hành lang đôi), Bóng rổ (sàn gỗ + vạch 3 điểm).
    """
    rx0, ry0, rx1, ry1 = box
    rcx = (rx0 + rx1) // 2
    rcy = (ry0 + ry1) // 2
    w = rx1 - rx0
    h = ry1 - ry0
    line_col = (*accent_bright, line_alpha)
    soft_col = (*accent_alt, soft_alpha)

    if sport_type == "Cầu lông":
        # Thảm sân cầu lông xanh lục đậm + vạch đôi/đơn + lưới giữa sắc nét
        draw.rounded_rectangle((rx0, ry0, rx1, ry1), radius=14, fill=(6, 78, 59, max(28, soft_alpha // 2)), outline=line_col, width=3)
        inset = max(16, w // 12)
        draw.rectangle((rx0 + inset, ry0, rx1 - inset, ry1), outline=soft_col, width=2)
        draw.line((rx0, rcy, rx1, rcy), fill=(*accent_bright, min(230, line_alpha + 50)), width=4)
        svc = max(36, h // 7)
        draw.line((rx0, rcy - svc, rx1, rcy - svc), fill=soft_col, width=2)
        draw.line((rx0, rcy + svc, rx1, rcy + svc), fill=soft_col, width=2)
        draw.line((rcx, ry0, rcx, rcy - svc), fill=soft_col, width=2)
        draw.line((rcx, rcy + svc, rcx, ry1), fill=soft_col, width=2)
        draw.ellipse((rcx - 32, rcy - 32, rcx + 32, rcy + 32), outline=line_col, width=3)
        draw.ellipse((rcx - 9, rcy - 9, rcx + 9, rcy + 9), fill=line_col)

    elif sport_type == "Pickleball":
        # Sân Pickleball kèm vùng Kitchen (Non-Volley Zone) nổi bật + bóng Pickleball đục lỗ
        draw.rounded_rectangle((rx0, ry0, rx1, ry1), radius=14, fill=(10, 42, 68, max(28, soft_alpha // 2)), outline=line_col, width=3)
        kitchen = max(44, h // 6)
        draw.rectangle((rx0 + 3, rcy - kitchen, rx1 - 3, rcy + kitchen), fill=(*accent, 42))
        draw.line((rx0, rcy, rx1, rcy), fill=(*accent_bright, min(230, line_alpha + 50)), width=4)
        draw.line((rx0, rcy - kitchen, rx1, rcy - kitchen), fill=line_col, width=2)
        draw.line((rx0, rcy + kitchen, rx1, rcy + kitchen), fill=line_col, width=2)
        draw.line((rcx, ry0, rcx, rcy - kitchen), fill=soft_col, width=2)
        draw.line((rcx, rcy + kitchen, rcx, ry1), fill=soft_col, width=2)
        draw.ellipse((rcx - 28, rcy - 28, rcx + 28, rcy + 28), outline=(*accent_alt, min(215, line_alpha + 30)), width=3)
        for dx, dy in ((-9, -7), (9, -7), (0, 0), (-9, 9), (9, 9)):
            draw.ellipse((rcx + dx - 3, rcy + dy - 3, rcx + dx + 3, rcy + dy + 3), fill=soft_col)

    elif sport_type == "Bóng đá":
        # Sọc cỏ sân vận động + vòng cấm địa + đường giữa sân + vòng tròn giao bóng
        draw.rounded_rectangle((rx0, ry0, rx1, ry1), radius=14, fill=(6, 62, 42, max(24, soft_alpha // 2)), outline=line_col, width=3)
        stripe_h = max(24, h // 8)
        for si in range(0, h, stripe_h * 2):
            draw.rectangle((rx0 + 3, ry0 + si, rx1 - 3, min(ry1 - 3, ry0 + si + stripe_h)), fill=(16, 185, 129, 20))
        pen_w, pen_h = w // 2, h // 6
        draw.rectangle((rcx - pen_w // 2, ry0, rcx + pen_w // 2, ry0 + pen_h), outline=soft_col, width=2)
        draw.rectangle((rcx - pen_w // 2, ry1 - pen_h, rcx + pen_w // 2, ry1), outline=soft_col, width=2)
        draw.line((rx0, rcy, rx1, rcy), fill=line_col, width=2)
        rad = min(w, h) // 5
        draw.ellipse((rcx - rad, rcy - rad, rcx + rad, rcy + rad), outline=line_col, width=3)
        draw.ellipse((rcx - 7, rcy - 7, rcx + 7, rcy + 7), fill=line_col)

    elif sport_type == "Tennis":
        # Mặt sân cứng Tennis + hành lang đôi + ô giao bóng + vạch lưới
        draw.rounded_rectangle((rx0, ry0, rx1, ry1), radius=14, fill=(30, 58, 95, max(26, soft_alpha // 2)), outline=line_col, width=3)
        alley = max(18, w // 11)
        draw.rectangle((rx0 + alley, ry0, rx1 - alley, ry1), outline=soft_col, width=2)
        draw.line((rx0, rcy, rx1, rcy), fill=line_col, width=3)
        svc = max(52, h // 5)
        draw.line((rx0 + alley, rcy - svc, rx1 - alley, rcy - svc), fill=soft_col, width=2)
        draw.line((rx0 + alley, rcy + svc, rx1 - alley, rcy + svc), fill=soft_col, width=2)
        draw.line((rcx, rcy - svc, rcx, rcy + svc), fill=soft_col, width=2)

    elif sport_type == "Bóng rổ":
        # Sàn gỗ bóng rổ + khu vực hình thang + vòng cung 3 điểm + vòng nhảy tranh bóng
        draw.rounded_rectangle((rx0, ry0, rx1, ry1), radius=14, fill=(78, 42, 16, max(28, soft_alpha // 2)), outline=line_col, width=3)
        plank_h = max(18, h // 12)
        for pi in range(plank_h, h, plank_h * 2):
            draw.line((rx0 + 4, ry0 + pi, rx1 - 4, ry0 + pi), fill=(251, 191, 36, 22), width=1)
        key_w = w // 3
        draw.rectangle((rcx - key_w // 2, ry0, rcx + key_w // 2, ry0 + h // 4), fill=(*accent, 34), outline=soft_col, width=2)
        draw.rectangle((rcx - key_w // 2, ry1 - h // 4, rcx + key_w // 2, ry1), fill=(*accent, 34), outline=soft_col, width=2)
        draw.arc((rcx - 95, ry0 - 60, rcx + 95, ry0 + 130), start=0, end=180, fill=line_col, width=3)
        draw.arc((rcx - 95, ry1 - 130, rcx + 95, ry1 + 60), start=180, end=360, fill=line_col, width=3)
        draw.ellipse((rcx - 40, rcy - 40, rcx + 40, rcy + 40), outline=line_col, width=3)

    else:
        for radius, alpha_r in ((120, soft_alpha), (82, line_alpha), (46, min(220, line_alpha + 30))):
            draw.ellipse(
                (rcx - radius, rcy - radius, rcx + radius, rcy + radius),
                outline=(*accent_bright, alpha_r),
                width=2,
            )
        draw.line((rcx - 136, rcy, rcx + 136, rcy), fill=soft_col, width=2)
        draw.line((rcx, rcy - 136, rcx, rcy + 136), fill=soft_col, width=2)


def _draw_pill(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    text: str,
    font: ImageFont.FreeTypeFont,
    bg_rgba: Tuple[int, int, int, int],
    text_rgb: Tuple[int, int, int],
    outline_rgba: Optional[Tuple[int, int, int, int]] = None,
    pad_x: int = 20,
    pad_y: int = 10,
) -> int:
    tw, th = _measure_text_box(draw, text, font)
    box_w = tw + pad_x * 2
    box_h = max(38, th + pad_y * 2)
    draw.rounded_rectangle(
        (x, y, x + box_w, y + box_h),
        radius=box_h // 2,
        fill=bg_rgba,
        outline=outline_rgba,
        width=2 if outline_rgba else 0,
    )
    bbox = draw.textbbox((0, 0), text, font=font)
    tx = x + pad_x
    ty = y + (box_h - (bbox[3] - bbox[1])) // 2 - bbox[1]
    draw.text((tx, ty), text, font=font, fill=text_rgb)
    return int(box_w)


def _draw_footer_bar(
    draw: ImageDraw.ImageDraw,
    palette: Dict[str, Any],
    right_tag: str,
    bar_y: int = 544,
) -> None:
    draw.line(
        (64, bar_y, COVER_WIDTH - 64, bar_y),
        fill=(*palette["accent_bright"], 115),
        width=2,
    )
    brand_font = _load_vn_font(18, bold=True)
    draw.ellipse((64, bar_y + 22, 78, bar_y + 36), fill=(*palette["accent_bright"], 255))
    b_bbox = draw.textbbox((0, 0), MAGAZINE_FOOTER_BRAND, font=brand_font)
    draw.text((90, bar_y + 19 - b_bbox[1]), MAGAZINE_FOOTER_BRAND, font=brand_font, fill=palette["text_primary"])

    clean_right = _sanitize_cover_display_text(right_tag)
    if clean_right:
        right_font = _load_vn_font(15, bold=True)
        rw = _measure_text_width(draw, clean_right, right_font)
        r_bbox = draw.textbbox((0, 0), clean_right, font=right_font)
        draw.text(
            (COVER_WIDTH - 64 - int(rw), bar_y + 21 - r_bbox[1]),
            clean_right,
            font=right_font,
            fill=palette["text_muted"],
        )


def _get_cached_cover_base(sport_type: str, layout_key: str, template_key: str) -> Image.Image:
    backdrop_path = _resolve_highres_backdrop(sport_type)
    cache_key = (str(backdrop_path) if backdrop_path else "geometric", sport_type, layout_key, template_key)
    cached = _COVER_BASE_CACHE.get(cache_key)
    if cached is not None:
        return cached.copy()

    theme = POSTER_THEMES[layout_key]
    canvas = Image.new("RGBA", (COVER_WIDTH, COVER_HEIGHT), (*theme["bg_bottom"], 255))
    has_photo = False

    if backdrop_path is not None and template_key != "minimal_court":
        try:
            bd_key = (str(backdrop_path), float(backdrop_path.stat().st_mtime))
            bg_fit = _BACKDROP_FIT_CACHE.get(bd_key)
            if bg_fit is None:
                with Image.open(backdrop_path) as raw_bg:
                    bg_img = raw_bg.convert("RGBA")
                    half_w, half_h = COVER_WIDTH // 2, COVER_HEIGHT // 2
                    bg_small = _fit_cover(bg_img, half_w, half_h)
                    bg_small = ImageEnhance.Color(bg_small).enhance(1.12)
                    bg_small = ImageEnhance.Contrast(bg_small).enhance(1.08)
                    bg_small = bg_small.filter(ImageFilter.GaussianBlur(radius=0.8))
                    bg_fit = bg_small.resize((COVER_WIDTH, COVER_HEIGHT), Image.Resampling.BILINEAR)
                if len(_BACKDROP_FIT_CACHE) >= 24:
                    _BACKDROP_FIT_CACHE.clear()
                _BACKDROP_FIT_CACHE[bd_key] = bg_fit
            canvas.alpha_composite(bg_fit)
            has_photo = True
        except Exception:
            has_photo = False

    left_bias = 0.62 if template_key in ("split_magazine", "tip_editorial") else 0.50
    scrim = _create_diagonal_scrim(
        COVER_WIDTH,
        COVER_HEIGHT,
        theme["bg_top"],
        theme["bg_mid"],
        theme["bg_bottom"],
        has_photo=has_photo,
        left_bias=left_bias,
    )
    canvas.alpha_composite(scrim)

    overlay = Image.new("RGBA", (COVER_WIDTH, COVER_HEIGHT), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay)
    accent = theme["accent"]
    accent_bright = theme["accent_bright"]
    accent_alt = theme["accent_alt"]
    grid_dot = theme["grid_dot"]

    if template_key == "split_magazine":
        _draw_spotlight_glow(canvas, (1010, 120), 360, accent_bright, 72 if has_photo else 96)
        _draw_spotlight_glow(canvas, (180, 560), 280, accent_alt, 44 if has_photo else 62)
        dot_col = (grid_dot[0], grid_dot[1], grid_dot[2], 46 if has_photo else 64)
        for gx in range(740, COVER_WIDTH - 24, 24):
            for gy in range(44, COVER_HEIGHT - 84, 24):
                odraw.ellipse((gx - 1, gy - 1, gx + 1, gy + 1), fill=dot_col)
        odraw.polygon([(900, 0), (1040, 0), (880, COVER_HEIGHT), (740, COVER_HEIGHT)], fill=(*accent, 26 if has_photo else 38))
        odraw.polygon([(1070, 0), (1140, 0), (980, COVER_HEIGHT), (910, COVER_HEIGHT)], fill=(*accent_alt, 18 if has_photo else 28))
        _draw_court_diagram(odraw, sport_type, (865, 118, 1142, 492), accent, accent_bright, accent_alt, 82 if has_photo else 148, 48 if has_photo else 90)
        odraw.rounded_rectangle((16, 16, COVER_WIDTH - 16, COVER_HEIGHT - 16), radius=20, outline=(*accent_bright, 92), width=2)

    elif template_key == "stat_spotlight":
        _draw_spotlight_glow(canvas, (980, 315), 340, accent_bright, 92)
        _draw_spotlight_glow(canvas, (120, 120), 260, accent_alt, 52)
        odraw.rounded_rectangle((46, 44, 796, 518), radius=24, fill=(*theme["bg_bottom"], 208), outline=(*accent_bright, 110), width=2)
        cx, cy = 990, 278
        for rad, alp in ((152, 44), (114, 76), (78, 115)):
            odraw.ellipse((cx - rad, cy - rad, cx + rad, cy + rad), outline=(*accent_bright, alp), width=2)
        bar_heights = (34, 62, 48, 86, 70, 96, 58)
        for i, bh in enumerate(bar_heights):
            bx = 868 + i * 36
            odraw.rounded_rectangle((bx, 490 - bh, bx + 20, 490), radius=6, fill=(*accent_bright, 120 if i % 2 == 0 else 72))
        odraw.rounded_rectangle((16, 16, COVER_WIDTH - 16, COVER_HEIGHT - 16), radius=20, outline=(*accent_alt, 88), width=2)

    elif template_key == "matchday_card":
        _draw_spotlight_glow(canvas, (180, 40), 340, accent_bright, 88)
        _draw_spotlight_glow(canvas, (1020, 40), 340, accent_alt, 88)
        odraw.polygon([(0, 0), (420, 0), (260, COVER_HEIGHT), (0, COVER_HEIGHT)], fill=(*accent, 34))
        odraw.polygon([(940, 0), (1200, 0), (1200, COVER_HEIGHT), (780, COVER_HEIGHT)], fill=(*accent_alt, 28))
        odraw.rounded_rectangle((56, 138, COVER_WIDTH - 56, 496), radius=22, fill=(*theme["bg_bottom"], 214), outline=(*accent_bright, 150), width=3)
        odraw.rounded_rectangle((56, 138, COVER_WIDTH - 56, 146), radius=4, fill=(*accent_bright, 255))

    elif template_key == "tip_editorial":
        _draw_spotlight_glow(canvas, (940, 500), 320, accent_bright, 78)
        odraw.rectangle((0, 0, COVER_WIDTH, 12), fill=(*accent_bright, 255))
        odraw.rounded_rectangle((842, 74, 1144, 498), radius=22, fill=(*theme["pill_bg"], 212), outline=(*accent_bright, 125), width=2)
        for row_i in range(3):
            ry = 168 + row_i * 96
            odraw.ellipse((872, ry, 898, ry + 26), fill=(*accent, 225))
            odraw.rounded_rectangle((914, ry + 4, 1110, ry + 14), radius=5, fill=(*accent_bright, 125))
            odraw.rounded_rectangle((914, ry + 24, 1068, ry + 32), radius=4, fill=(*theme["text_muted"], 90))
        odraw.rounded_rectangle((16, 22, COVER_WIDTH - 16, COVER_HEIGHT - 16), radius=18, outline=(*accent_bright, 78), width=2)

    elif template_key == "tournament_gold":
        _draw_spotlight_glow(canvas, (600, 120), 420, accent_bright, 96)
        _draw_spotlight_glow(canvas, (600, 560), 320, accent_alt, 54)
        odraw.rounded_rectangle((20, 20, COVER_WIDTH - 20, COVER_HEIGHT - 20), radius=22, outline=(*accent_bright, 185), width=3)
        odraw.rounded_rectangle((34, 34, COVER_WIDTH - 34, COVER_HEIGHT - 34), radius=16, outline=(*accent, 115), width=1)
        odraw.polygon([(600, 112), (624, 132), (600, 152), (576, 132)], outline=(*accent_bright, 125), width=2)
        odraw.line((120, 132, 556, 132), fill=(*accent_bright, 85), width=2)
        odraw.line((644, 132, 1080, 132), fill=(*accent_bright, 85), width=2)
        odraw.ellipse((460, 185, 740, 465), outline=(*accent_bright, 42), width=3)
        odraw.ellipse((492, 217, 708, 433), outline=(*accent_alt, 30), width=2)

    else:  # minimal_court
        _draw_spotlight_glow(canvas, (1040, 140), 380, accent_bright, 64)
        _draw_court_diagram(odraw, sport_type, (540, 58, 1146, 514), accent, accent_bright, accent_alt, 86, 48)
        odraw.line((64, 144, 240, 144), fill=(*accent_bright, 225), width=4)
        odraw.rounded_rectangle((18, 18, COVER_WIDTH - 18, COVER_HEIGHT - 18), radius=14, outline=(*theme["text_muted"], 65), width=1)

    canvas.alpha_composite(overlay)

    if len(_COVER_BASE_CACHE) >= _MAX_COVER_CACHE:
        _COVER_BASE_CACHE.clear()
    _COVER_BASE_CACHE[cache_key] = canvas.copy()
    return canvas


def render_editorial_cover(
    *,
    slug: str,
    title: str,
    sport_type: str,
    origin_type: str = "AI_TOPIC",
    category: Optional[str] = None,
    badge_text: Optional[str] = None,
    template: Optional[str] = None,
    theme: Optional[str] = None,
    recent_templates: Optional[Sequence[str]] = None,
    event_asset_url: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Render ảnh bìa Tạp chí Thể thao SPORTY 1200x630 `.webp` (`quality=88, method=4`) hoàn toàn trên CPU
    (`< 250ms`, `0% GPU VRAM`), hỗ trợ Tier-1 `event_asset_url` nội bộ và trả URL kèm `?v={ts}`.
    """
    t0 = time.perf_counter()

    norm_sport = normalize_sport_type(sport_type)
    norm_origin = str(origin_type or "AI_TOPIC").strip().upper()
    norm_cat = normalize_category(category, default="") if category else ""
    req_tpl = str(template or "").strip().lower()

    # Tier-1: Nếu bài sự kiện có sẵn ảnh nội bộ rộng sạch và Admin không ép chọn mẫu Pillow cụ thể
    if not req_tpl and event_asset_url:
        tier1 = _verify_clean_internal_event_asset(event_asset_url)
        if tier1 is not None:
            ts_t1 = int(time.time())
            return {
                "filename": tier1["filename"],
                "file_path": tier1["file_path"],
                "thumbnail_url": f"{tier1['clean_url']}?v={ts_t1}",
                "cover_template": "event_asset",
                "width": tier1["width"],
                "height": tier1["height"],
                "size_bytes": tier1["size_bytes"],
                "render_ms": round((time.perf_counter() - t0) * 1000, 1),
            }

    if req_tpl in COVER_TEMPLATES:
        chosen_template = req_tpl
    else:
        chosen_template = select_next_cover_template(
            recent_templates=recent_templates,
            category=norm_cat or None,
            origin_type=norm_origin,
        )

    if theme and str(theme).strip():
        layout_key = normalize_layout(theme)
    elif chosen_template == "tournament_gold":
        layout_key = "tournament-championship"
    else:
        layout_key = SPORT_DEFAULT_THEME.get(norm_sport, "emerald-stadium")
    palette = POSTER_THEMES[layout_key]

    canvas = _get_cached_cover_base(norm_sport, layout_key, chosen_template)
    draw = ImageDraw.Draw(canvas)

    pill_font = _load_vn_font(17, bold=True)
    sport_label = _sanitize_cover_display_text(norm_sport).upper() or "THỂ THAO"

    # Nhãn chuyên mục tiếng Việt thuần (TUYỆT ĐỐI không in mã kỹ thuật nội bộ lên bìa)
    clean_badge = _sanitize_cover_display_text(badge_text or "")
    if clean_badge:
        category_label = clean_badge.upper()
    elif norm_cat:
        category_label = _sanitize_cover_display_text(norm_cat).upper()
    elif norm_origin == "AI_EVENT":
        category_label = "SỰ KIỆN SPORTY"
    elif norm_origin == "AI_COMMUNITY_DIGEST":
        category_label = "NHỊP ĐẬP CỘNG ĐỒNG"
    else:
        category_label = "CẨM NANG THỂ THAO"

    clean_title = _sanitize_cover_display_text(title) or f"Cẩm nang {norm_sport} cùng cộng đồng SPORTY"
    is_event_badge = norm_origin in ("AI_EVENT", "AI_EVENT_BRIEF") or category_label == "SỰ KIỆN SPORTY"
    badge_bg = (*palette["badge_bg"], 242) if is_event_badge else (*palette["pill_bg"], 232)
    badge_fg = palette["badge_text"] if is_event_badge else palette["accent_bright"]
    badge_outline = None if is_event_badge else (*palette["accent_bright"], 155)

    # =========================================================================
    # RENDER TEXT & ELEMENTS RIÊNG BIỆT THEO TỪNG TEMPLATE (6 LAYOUTS)
    # =========================================================================
    if chosen_template == "tournament_gold":
        top_tag = f"{sport_label} • {category_label}"
        top_font = _load_vn_font(18, bold=True)
        tw, _ = _measure_text_box(draw, top_tag, top_font)
        _draw_pill(
            draw,
            x=(COVER_WIDTH - (tw + 48)) // 2,
            y=52,
            text=top_tag,
            font=top_font,
            bg_rgba=(*palette["badge_bg"], 245),
            text_rgb=palette["badge_text"],
            pad_x=24,
            pad_y=10,
        )

        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=940, max_lines=3, start_size=52, min_size=28, max_height=280
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=40)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        start_y = max(172, 172 + (286 - total_h) // 2)
        _draw_title_lines(draw, lines, title_font, line_step, start_y, None, palette["text_primary"], centered=True)

        sub_text = f"Ấn phẩm chuyên đề • {norm_sport} • Ban Biên Tập SPORTY"
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 880, 19, 14, bold=False)
        sw = _measure_text_width(draw, fitted_sub, sub_font)
        sb = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text(((COVER_WIDTH - int(sw)) // 2, 488 - sb[1]), fitted_sub, font=sub_font, fill=palette["text_secondary"])
        _draw_footer_bar(draw, palette, "GIẢI ĐẤU & SỰ KIỆN")

    elif chosen_template == "matchday_card":
        w1 = _draw_pill(draw, 64, 56, sport_label, pill_font, (*palette["accent"], 255), palette["voucher_text"], pad_x=22)
        _draw_pill(draw, 64 + w1 + 14, 56, category_label, pill_font, badge_bg, badge_fg, badge_outline, pad_x=22)

        tag_r = "TIÊU ĐIỂM THỂ THAO"
        rf = _load_vn_font(16, bold=True)
        rw = _measure_text_width(draw, tag_r, rf)
        rb = draw.textbbox((0, 0), tag_r, font=rf)
        draw.text((COVER_WIDTH - 64 - int(rw), 68 - rb[1]), tag_r, font=rf, fill=palette["text_secondary"])

        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=1000, max_lines=3, start_size=50, min_size=28, max_height=255
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=40)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        start_y = max(172, 172 + (254 - total_h) // 2)
        _draw_title_lines(draw, lines, title_font, line_step, start_y, 90, palette["text_primary"])

        sub_text = f"Độc quyền trên hệ sinh thái thể thao SPORTY • {norm_sport}"
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 960, 19, 14, bold=False)
        sb = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text((90, 452 - sb[1]), fitted_sub, font=sub_font, fill=palette["accent_bright"])
        _draw_footer_bar(draw, palette, "CHUYÊN MỤC NỔI BẬT")

    elif chosen_template == "stat_spotlight":
        w1 = _draw_pill(draw, 80, 74, sport_label, pill_font, (*palette["accent"], 255), palette["voucher_text"], pad_x=20)
        _draw_pill(draw, 80 + w1 + 12, 74, category_label, pill_font, badge_bg, badge_fg, badge_outline, pad_x=20)

        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=675, max_lines=3, start_size=48, min_size=26, max_height=265
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=38)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        start_y = max(152, 152 + (278 - total_h) // 2)
        _draw_title_lines(draw, lines, title_font, line_step, start_y, 80, palette["text_primary"])

        sub_text = f"Dữ liệu thực tế SPORTY • {norm_sport}"
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 675, 18, 14, bold=False)
        sb = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text((80, 464 - sb[1]), fitted_sub, font=sub_font, fill=palette["text_secondary"])

        stat_big_font = _load_vn_font(26, bold=True)
        stat_sub_font = _load_vn_font(15, bold=True)
        s1 = "SPORTY"
        s2 = "TẠP CHÍ GỐC"
        b1 = draw.textbbox((0, 0), s1, font=stat_big_font)
        b2 = draw.textbbox((0, 0), s2, font=stat_sub_font)
        draw.text((990 - (b1[2] - b1[0]) // 2, 256 - b1[1]), s1, font=stat_big_font, fill=palette["accent_bright"])
        draw.text((990 - (b2[2] - b2[0]) // 2, 294 - b2[1]), s2, font=stat_sub_font, fill=palette["text_primary"])
        _draw_footer_bar(draw, palette, "NHỊP ĐẬP CỘNG ĐỒNG")

    elif chosen_template == "tip_editorial":
        w1 = _draw_pill(draw, 64, 58, sport_label, pill_font, (*palette["accent"], 255), palette["voucher_text"], pad_x=20)
        _draw_pill(draw, 64 + w1 + 12, 58, category_label, pill_font, badge_bg, badge_fg, badge_outline, pad_x=20)

        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=725, max_lines=3, start_size=48, min_size=26, max_height=280
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=38)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        start_y = max(144, 144 + (292 - total_h) // 2)
        _draw_title_lines(draw, lines, title_font, line_step, start_y, 64, palette["text_primary"])

        sub_text = f"Tóm tắt 30 giây • Hướng dẫn thực hành {norm_sport} chuẩn xác"
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 725, 19, 14, bold=False)
        sb = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text((64, 474 - sb[1]), fitted_sub, font=sub_font, fill=palette["text_secondary"])

        card_head = "CẨM NANG RA SÂN"
        ch_font = _load_vn_font(17, bold=True)
        ch_b = draw.textbbox((0, 0), card_head, font=ch_font)
        draw.text((872, 108 - ch_b[1]), card_head, font=ch_font, fill=palette["accent_bright"])
        _draw_footer_bar(draw, palette, "CẨM NANG THỂ THAO")

    elif chosen_template == "minimal_court":
        mono = "SPORTY // TẠP CHÍ"
        mf = _load_vn_font(16, bold=True)
        mw = _measure_text_width(draw, mono, mf)
        mb = draw.textbbox((0, 0), mono, font=mf)
        draw.text((COVER_WIDTH - 64 - int(mw), 62 - mb[1]), mono, font=mf, fill=palette["text_muted"])

        w1 = _draw_pill(draw, 64, 60, sport_label, pill_font, (*palette["accent"], 255), palette["voucher_text"], pad_x=20)
        _draw_pill(draw, 64 + w1 + 12, 60, category_label, pill_font, badge_bg, badge_fg, badge_outline, pad_x=20)

        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=810, max_lines=3, start_size=52, min_size=28, max_height=290
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=40)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        start_y = max(174, 470 - total_h)
        _draw_title_lines(draw, lines, title_font, line_step, start_y, 64, palette["text_primary"])

        sub_text = f"Ban Biên Tập SPORTY • Chuyên đề {norm_sport}"
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 760, 19, 14, bold=False)
        sb = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text((64, 494 - sb[1]), fitted_sub, font=sub_font, fill=palette["text_secondary"])
        _draw_footer_bar(draw, palette, "ẤN PHẨM ĐỘC QUYỀN")

    else:  # split_magazine
        w1 = _draw_pill(draw, 64, 56, sport_label, pill_font, (*palette["accent"], 255), palette["voucher_text"], pad_x=22)
        _draw_pill(draw, 64 + w1 + 14, 56, category_label, pill_font, badge_bg, badge_fg, badge_outline, pad_x=22)

        title_x = 86
        lines, title_font, _, line_step = _fit_title_block(
            draw, clean_title, max_width=750, max_lines=3, start_size=52, min_size=28, max_height=290
        )
        max_gh = max((_measure_text_box(draw, ln, title_font)[1] for ln in lines), default=40)
        total_h = max_gh + line_step * max(0, len(lines) - 1)
        block_top = max(144, 144 + (322 - total_h) // 2)

        draw.rounded_rectangle(
            (64, block_top + 4, 72, block_top + total_h - 2),
            radius=4,
            fill=(*palette["accent_bright"], 255),
        )
        bottom_y = _draw_title_lines(draw, lines, title_font, line_step, block_top, title_x, palette["text_primary"])

        sub_y = min(496, bottom_y + 18)
        sub_text = (
            f"Phân tích độc quyền • Bộ môn {norm_sport} • Cập nhật từ hệ sinh thái SPORTY"
            if norm_origin == "AI_EVENT"
            else f"Chuyên mục {norm_sport} • Góc nhìn chuyên môn & Mẹo thực hành ra sân"
        )
        fitted_sub, sub_font = _fit_single_line_text(draw, sub_text, 750, 19, 14, bold=False)
        sub_bbox = draw.textbbox((0, 0), fitted_sub, font=sub_font)
        draw.text((title_x, sub_y - sub_bbox[1]), fitted_sub, font=sub_font, fill=palette["text_secondary"])

        right_tag = "SỰ KIỆN CỘNG ĐỒNG" if norm_origin == "AI_EVENT" else "BAN BIÊN TẬP SPORTY"
        _draw_footer_bar(draw, palette, right_tag)

    # =========================================================================
    # LƯU FILE WEBP CHUẨN (quality=88, method=4) + URL CHỐNG KẸT CACHE ?v={ts}
    # =========================================================================
    NEWS_COVERS_DIR.mkdir(parents=True, exist_ok=True)
    safe_stem = _safe_slug_stem(slug)
    ts = int(time.time())
    filename = sanitize_cover_filename(f"{safe_stem}.webp")
    if not filename:
        filename = f"editorial-{ts}.webp"
    file_path = (NEWS_COVERS_DIR / filename).resolve()

    covers_root = NEWS_COVERS_DIR.resolve()
    if covers_root not in file_path.parents:
        raise ValueError("Đường dẫn ảnh bìa không hợp lệ.")

    out_rgb = canvas.convert("RGB")
    out_rgb.save(file_path, format="WEBP", quality=88, method=2)
    size_bytes = int(file_path.stat().st_size)

    render_ms = round((time.perf_counter() - t0) * 1000, 1)
    return {
        "filename": filename,
        "file_path": str(file_path),
        "thumbnail_url": f"/api/news/covers/{filename}?v={ts}",
        "cover_template": chosen_template,
        "width": COVER_WIDTH,
        "height": COVER_HEIGHT,
        "size_bytes": size_bytes,
        "render_ms": render_ms,
    }
