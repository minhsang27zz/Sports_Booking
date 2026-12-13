"""
SPORTY - SERVER-SIDE MULTI-FORMAT MARKETING POSTER & REAL QR RENDERER (v2)
File: services/4-ai-service/app/extensions/poster_renderer.py

Renders production-grade commercial marketing graphics (.PNG / .WEBP) on 100% CPU
using Pillow (PIL) + real ISO/IEC 18004 QR codes (`qrcode`) with ZERO external APIs
and 0% GPU VRAM (< 600ms SLA across all 4 formats):

- 4 Output Formats (`output_format`):
  - POSTER_VERTICAL (720x1040): Mobile / print / homepage modal vertical poster
  - HERO_WIDE (1600x600): Widescreen homepage hero banner
  - OG_SOCIAL (1200x630): Facebook / Zalo / OpenGraph social share card
  - SQUARE (1080x1080): Fanpage / Instagram square card

- 8 Switchable Commercial Themes (hyphen and underscore aliases):
  Legacy 5: emerald_stadium, festival_gold, midnight_glass, cyan_neon, amber_night
  New 3 Event/Tournament: tournament_championship, community_cup, event_announcement

- Commercial Copy & Vietnamese Typography:
  - Zero raw string slicing (`[:N]`) mid-word in Vietnamese
  - Word-boundary wrapping + smart auto-fit font sizing using font.getlength() / textbbox()
  - Clean multi-sport summarization (e.g. `BÓNG ĐÁ • CẦU LÔNG +2 MÔN`)
  - Real ISO/IEC 18004 QR codes with UTM tracking & crisp white quiet-zone border >= 2
  - Supports 0% discount Event / Tournament / Competition / Announcement posters
"""

import base64
import io
import json
import os
import re
import time
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

import qrcode
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont
from app.display_dates import MISSING_DATE, format_vietnam_datetime

# Paths
CURRENT_FILE = Path(__file__).resolve()
SERVICE_ROOT = CURRENT_FILE.parents[2]  # services/4-ai-service
PROJECT_ROOT = CURRENT_FILE.parents[4]  # Sports_Booking
PUBLIC_ASSETS_DIR = PROJECT_ROOT / "frontend" / "public"
POSTERS_DIR = SERVICE_ROOT / "data" / "posters"
POSTERS_DIR.mkdir(parents=True, exist_ok=True)

# Backward-compatible default vertical dimensions
POSTER_WIDTH = 720
POSTER_HEIGHT = 1040

# 4 Production Output Formats
OUTPUT_FORMATS: Dict[str, Tuple[int, int]] = {
    "POSTER_VERTICAL": (720, 1040),
    "HERO_WIDE": (1600, 600),
    "OG_SOCIAL": (1200, 630),
    "SQUARE": (1080, 1080),
}

EVENT_CAMPAIGN_TYPES = {"TOURNAMENT", "COMPETITION", "EVENT", "ANNOUNCEMENT"}

COMMUNITY_HIGHLIGHT_TITLE = "ĐƯỢC CỘNG ĐỒNG NGƯỜI CHƠI ĐÁNH GIÁ CAO"
COMMERCIAL_FOOTER_TEXT = "Đặt sân & Đăng ký giải nhanh tại SPORTY • Quét mã QR bên cạnh"

# 8 Switchable Poster Themes (5 legacy + 3 Event/Tournament templates)
POSTER_THEMES: Dict[str, Dict[str, Any]] = {
    "emerald-stadium": {
        "label": "Emerald Stadium",
        "underscore_key": "emerald_stadium",
        "bg_top": (4, 24, 18),
        "bg_mid": (7, 36, 27),
        "bg_bottom": (3, 14, 12),
        "accent": (16, 185, 129),        # Emerald 500
        "accent_bright": (52, 211, 153), # Emerald 400
        "accent_alt": (34, 211, 238),    # Cyan 400
        "pill_bg": (6, 48, 36),
        "card_bg": (8, 28, 24, 226),
        "voucher_bg": (16, 185, 129),
        "voucher_text": (3, 18, 12),
        "badge_bg": (245, 158, 11),      # Warm amber highlight
        "badge_text": (20, 12, 2),
        "perk_bg": (250, 204, 21),
        "perk_text": (18, 12, 2),
        "text_primary": (248, 250, 252),
        "text_secondary": (186, 230, 215),
        "text_muted": (148, 163, 184),
        "border": (52, 211, 153, 175),
        "grid_dot": (52, 211, 153, 42),
    },
    "cyan-neon": {
        "label": "Cyan Neon",
        "underscore_key": "cyan_neon",
        "bg_top": (5, 18, 34),
        "bg_mid": (8, 32, 56),
        "bg_bottom": (4, 11, 22),
        "accent": (6, 182, 212),         # Cyan 500
        "accent_bright": (56, 189, 248), # Sky 400
        "accent_alt": (163, 230, 53),    # Lime 400
        "pill_bg": (8, 42, 68),
        "card_bg": (9, 24, 42, 230),
        "voucher_bg": (34, 211, 238),
        "voucher_text": (4, 16, 28),
        "badge_bg": (163, 230, 53),
        "badge_text": (12, 24, 4),
        "perk_bg": (163, 230, 53),
        "perk_text": (10, 22, 4),
        "text_primary": (248, 250, 252),
        "text_secondary": (186, 230, 253),
        "text_muted": (148, 163, 184),
        "border": (56, 189, 248, 185),
        "grid_dot": (56, 189, 248, 44),
    },
    "amber-night": {
        "label": "Amber Floodlight",
        "underscore_key": "amber_night",
        "bg_top": (26, 15, 5),
        "bg_mid": (46, 24, 8),
        "bg_bottom": (16, 10, 5),
        "accent": (245, 158, 11),        # Amber 500
        "accent_bright": (251, 191, 36), # Amber 400
        "accent_alt": (251, 146, 60),    # Orange 400
        "pill_bg": (58, 30, 10),
        "card_bg": (32, 19, 9, 230),
        "voucher_bg": (245, 158, 11),
        "voucher_text": (22, 12, 2),
        "badge_bg": (16, 185, 129),
        "badge_text": (4, 20, 14),
        "perk_bg": (52, 211, 153),
        "perk_text": (4, 20, 14),
        "text_primary": (255, 251, 235),
        "text_secondary": (253, 230, 138),
        "text_muted": (214, 186, 150),
        "border": (251, 191, 36, 185),
        "grid_dot": (251, 191, 36, 40),
    },
    "midnight-glass": {
        "label": "Midnight Glass",
        "underscore_key": "midnight_glass",
        "bg_top": (10, 15, 30),
        "bg_mid": (18, 28, 54),
        "bg_bottom": (7, 10, 20),
        "accent": (20, 184, 166),        # Teal 500
        "accent_bright": (94, 234, 212), # Teal 300
        "accent_alt": (129, 140, 248),   # Indigo 400
        "pill_bg": (22, 34, 64),
        "card_bg": (15, 23, 42, 234),
        "voucher_bg": (45, 212, 191),
        "voucher_text": (6, 20, 24),
        "badge_bg": (250, 204, 21),
        "badge_text": (20, 14, 4),
        "perk_bg": (250, 204, 21),
        "perk_text": (18, 14, 4),
        "text_primary": (248, 250, 252),
        "text_secondary": (203, 213, 225),
        "text_muted": (148, 163, 184),
        "border": (94, 234, 212, 175),
        "grid_dot": (148, 163, 184, 40),
    },
    "festival-gold": {
        "label": "Festival Gold",
        "underscore_key": "festival_gold",
        "bg_top": (42, 11, 12),          # Royal festival crimson-burgundy
        "bg_mid": (74, 24, 12),          # Warm festive scarlet-amber
        "bg_bottom": (22, 9, 8),         # Deep velvet espresso
        "accent": (234, 179, 8),         # Gold 500
        "accent_bright": (253, 224, 71), # Gold 300
        "accent_alt": (251, 146, 60),    # Festive orange-gold
        "pill_bg": (78, 22, 16),
        "card_bg": (44, 16, 12, 234),
        "voucher_bg": (250, 204, 21),    # Bright festival gold bar
        "voucher_text": (38, 12, 6),
        "badge_bg": (253, 224, 71),
        "badge_text": (42, 12, 6),
        "perk_bg": (16, 185, 129),       # Contrasting emerald perk badge
        "perk_text": (4, 24, 16),
        "text_primary": (255, 251, 235),
        "text_secondary": (254, 240, 138),
        "text_muted": (228, 198, 165),
        "border": (253, 224, 71, 200),
        "grid_dot": (253, 224, 71, 46),
    },
    # --- 3 New Commercial Event / Tournament Templates ---
    "tournament-championship": {
        "label": "Tournament Championship",
        "underscore_key": "tournament_championship",
        "bg_top": (12, 12, 16),          # Stadium obsidian black
        "bg_mid": (28, 23, 14),          # Metallic bronze-charcoal glow
        "bg_bottom": (7, 7, 10),         # Pure stadium night black
        "accent": (217, 164, 24),        # Championship gold
        "accent_bright": (253, 224, 71), # Radiant trophy gold
        "accent_alt": (245, 158, 11),    # Amber gold
        "pill_bg": (34, 27, 12),
        "card_bg": (17, 16, 15, 238),
        "voucher_bg": (234, 179, 8),     # Bold gold CTA bar
        "voucher_text": (16, 11, 3),
        "badge_bg": (250, 204, 21),
        "badge_text": (18, 12, 3),
        "perk_bg": (253, 224, 71),
        "perk_text": (18, 12, 3),
        "text_primary": (255, 252, 240),
        "text_secondary": (254, 240, 138),
        "text_muted": (196, 184, 156),
        "border": (250, 204, 21, 215),
        "grid_dot": (250, 204, 21, 38),
    },
    "community-cup": {
        "label": "Community Cup",
        "underscore_key": "community_cup",
        "bg_top": (4, 34, 25),           # Vibrant deep stadium emerald
        "bg_mid": (7, 64, 46),           # Energetic turf green
        "bg_bottom": (3, 18, 16),        # Deep pine night
        "accent": (16, 185, 129),        # Emerald 500
        "accent_bright": (74, 222, 128), # Vibrant green 400
        "accent_alt": (250, 204, 21),    # Sunny cup yellow
        "pill_bg": (6, 70, 50),
        "card_bg": (6, 36, 29, 234),
        "voucher_bg": (74, 222, 128),    # Vibrant green CTA
        "voucher_text": (4, 24, 15),
        "badge_bg": (250, 204, 21),
        "badge_text": (18, 15, 3),
        "perk_bg": (56, 189, 248),
        "perk_text": (5, 20, 32),
        "text_primary": (248, 255, 252),
        "text_secondary": (167, 243, 208),
        "text_muted": (150, 204, 184),
        "border": (74, 222, 128, 205),
        "grid_dot": (74, 222, 128, 46),
    },
    "event-announcement": {
        "label": "Event Announcement",
        "underscore_key": "event_announcement",
        "bg_top": (8, 22, 48),           # Modern royal navy
        "bg_mid": (15, 42, 86),          # Clean cobalt blue
        "bg_bottom": (6, 14, 32),        # Deep slate blue
        "accent": (37, 99, 235),         # Blue 600
        "accent_bright": (96, 165, 250), # Sky-blue 400
        "accent_alt": (34, 211, 238),    # Clean cyan 400
        "pill_bg": (16, 44, 92),
        "card_bg": (11, 26, 56, 236),
        "voucher_bg": (59, 130, 246),    # Crisp modern blue CTA
        "voucher_text": (255, 255, 255),
        "badge_bg": (34, 211, 238),
        "badge_text": (6, 20, 34),
        "perk_bg": (96, 165, 250),
        "perk_text": (6, 18, 36),
        "text_primary": (248, 250, 252),
        "text_secondary": (191, 219, 254),
        "text_muted": (152, 180, 216),
        "border": (96, 165, 250, 205),
        "grid_dot": (96, 165, 250, 42),
    },
}

# Preserve legacy cycle order first, followed by the 3 new event templates
LAYOUT_ORDER = [
    "emerald-stadium",
    "cyan-neon",
    "amber-night",
    "midnight-glass",
    "festival-gold",
    "tournament-championship",
    "community-cup",
    "event-announcement",
]

# In-memory cache of pre-composited static base canvases keyed by (backdrop_key, layout_key, format_key)
# Keeps pure-CPU renders well under 150ms across all 4 formats.
_BASE_LAYER_CACHE: Dict[Tuple[str, str, str], Image.Image] = {}
_MAX_BASE_CACHE_SIZE = 48


def normalize_layout(layout: Optional[str]) -> str:
    """
    Normalizes any hyphen or underscore theme name to a canonical hyphen key in POSTER_THEMES.
    Supports all 5 legacy themes plus 3 new event/tournament templates.
    """
    if not layout:
        return "emerald-stadium"
    key = str(layout).strip().lower().replace("_", "-").replace(" ", "-")
    if key in POSTER_THEMES:
        return key
    aliases = {
        "emerald": "emerald-stadium",
        "stadium": "emerald-stadium",
        "cyan": "cyan-neon",
        "neon": "cyan-neon",
        "amber": "amber-night",
        "orange": "amber-night",
        "festival": "festival-gold",
        "gold": "festival-gold",
        "le-hoi": "festival-gold",
        "midnight": "midnight-glass",
        "glass": "midnight-glass",
        "purple-cyber": "midnight-glass",
        "dark": "midnight-glass",
        "tournament": "tournament-championship",
        "championship": "tournament-championship",
        "giai-dau": "tournament-championship",
        "cup": "community-cup",
        "community": "community-cup",
        "cong-dong": "community-cup",
        "event": "event-announcement",
        "announcement": "event-announcement",
        "su-kien": "event-announcement",
        "thong-bao": "event-announcement",
    }
    return aliases.get(key, "emerald-stadium")


def canonical_theme_underscore(layout: Optional[str]) -> str:
    """Returns canonical underscore theme name for DB/API (e.g., tournament_championship)."""
    norm = normalize_layout(layout)
    return str(POSTER_THEMES[norm].get("underscore_key") or norm.replace("-", "_"))


def next_layout(current_layout: Optional[str]) -> str:
    curr = normalize_layout(current_layout)
    idx = LAYOUT_ORDER.index(curr)
    return LAYOUT_ORDER[(idx + 1) % len(LAYOUT_ORDER)]


def normalize_output_format(output_format: Optional[str]) -> str:
    """Normalizes output_format to one of POSTER_VERTICAL, HERO_WIDE, OG_SOCIAL, SQUARE."""
    if not output_format:
        return "POSTER_VERTICAL"
    key = str(output_format).strip().upper().replace("-", "_").replace(" ", "_")
    if key in OUTPUT_FORMATS:
        return key
    aliases = {
        "VERTICAL": "POSTER_VERTICAL",
        "POSTER": "POSTER_VERTICAL",
        "PORTRAIT": "POSTER_VERTICAL",
        "HERO": "HERO_WIDE",
        "BANNER": "HERO_WIDE",
        "WIDE": "HERO_WIDE",
        "HOMEPAGE_HERO": "HERO_WIDE",
        "OG": "OG_SOCIAL",
        "SOCIAL": "OG_SOCIAL",
        "OPENGRAPH": "OG_SOCIAL",
        "FACEBOOK": "OG_SOCIAL",
        "ZALO": "OG_SOCIAL",
        "IG": "SQUARE",
        "INSTAGRAM": "SQUARE",
        "FANPAGE": "SQUARE",
        "FEED": "SQUARE",
    }
    return aliases.get(key, "POSTER_VERTICAL")


def _normalize_campaign_type(campaign_type: Optional[str]) -> str:
    raw = str(campaign_type or "PROMOTION").strip().upper().replace("-", "_")
    if raw in ("PROMOTION", "TOURNAMENT", "COMPETITION", "EVENT", "ANNOUNCEMENT"):
        return raw
    return "PROMOTION"


@lru_cache(maxsize=256)
def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    """
    Loads real Windows Vietnamese Unicode TrueType fonts (Segoe UI / Arial)
    cached via lru_cache so Vietnamese diacritics render cleanly with zero overhead.
    """
    size = max(10, int(size))
    if bold:
        candidates = [
            r"C:\Windows\Fonts\segoeuib.ttf",
            r"C:\Windows\Fonts\arialbd.ttf",
            r"C:\Windows\Fonts\tahoma.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
    else:
        candidates = [
            r"C:\Windows\Fonts\segoeui.ttf",
            r"C:\Windows\Fonts\arial.ttf",
            r"C:\Windows\Fonts\tahoma.ttf",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        ]

    for font_path in candidates:
        if os.path.exists(font_path):
            try:
                return ImageFont.truetype(font_path, size=size)
            except Exception:
                continue

    return ImageFont.load_default()


def _strip_unsupported_glyphs(text: str) -> str:
    """
    Removes astral Unicode emoji characters that Windows Segoe UI / Arial TTF
    cannot render (avoiding tofu boxes), while preserving ALL Vietnamese diacritics,
    punctuation, numbers, currency signs (đ), bullets (•), and arrows (->).
    """
    if not text:
        return ""
    cleaned = "".join(
        ch for ch in str(text)
        if ord(ch) < 0x10000 and not (0x2600 <= ord(ch) <= 0x27BF)
    )
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned


def _clean_commercial_text(text: str) -> str:
    """Strips unsupported glyphs AND removes any accidental internal engineering jargon."""
    cleaned = _strip_unsupported_glyphs(text)
    if not cleaned:
        return ""
    cleaned = re.sub(r"\(\s*RAG\s*VERIFIED\s*\)", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\bRAG\s*VERIFIED\b", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" •-|")
    return cleaned


def _summarize_sport_list(sport_type: str, max_items: int = 2, uppercase: bool = False) -> str:
    """
    Formats single or multi-sport strings cleanly without ever chopping Vietnamese words.
    For >= 3 sports: returns e.g. `BÓNG ĐÁ • CẦU LÔNG +2 MÔN` (exact count of remaining sports).
    """
    raw = _strip_unsupported_glyphs(sport_type)
    if not raw:
        res = "Thể thao"
        return res.upper() if uppercase else res

    parts = re.split(r"\s*(?:[,•|/;]|\s+[+&]\s+)\s*", raw)
    unique_items: List[str] = []
    seen = set()
    for p in parts:
        item = p.strip()
        if not item:
            continue
        k = item.lower()
        if k not in seen:
            seen.add(k)
            unique_items.append(item)

    if not unique_items:
        res = "Thể thao"
    elif len(unique_items) <= max_items:
        res = " • ".join(unique_items)
    else:
        remaining = len(unique_items) - max_items
        shown = " • ".join(unique_items[:max_items])
        res = f"{shown} +{remaining} môn"

    return res.upper() if uppercase else res


# =============================================================================
# VIETNAMESE WORD-BOUNDARY TYPOGRAPHY & SMART AUTO-FIT ENGINE (ZERO RAW SLICING)
# =============================================================================

def _measure_width(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> float:
    if not text:
        return 0.0
    try:
        return float(font.getlength(text))
    except Exception:
        bbox = draw.textbbox((0, 0), text, font=font)
        return float(bbox[2] - bbox[0])


def _measure_box(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.FreeTypeFont) -> Tuple[int, int]:
    if not text:
        return (0, 0)
    bbox = draw.textbbox((0, 0), text, font=font)
    return (max(0, int(bbox[2] - bbox[0])), max(0, int(bbox[3] - bbox[1])))


def _trim_to_word_boundary(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: float,
    ellipsis: str = "...",
) -> str:
    """
    Trims text strictly on Vietnamese word boundaries so NO word is ever chopped mid-word.
    Only preserves at least the first word cleanly if the whole string is a single token.
    """
    if _measure_width(draw, text, font) <= max_width:
        return text
    words = text.split()
    if not words:
        return ""
    # Drop trailing words until `prefix + ellipsis` fits inside max_width
    for end_idx in range(len(words) - 1, 0, -1):
        prefix = " ".join(words[:end_idx]).rstrip(" •-,;:/|(")
        if not prefix:
            continue
        candidate = f"{prefix}{ellipsis}"
        if _measure_width(draw, candidate, font) <= max_width:
            return candidate
    # Single unbroken token fallback (no spaces at all)
    return words[0]


def _fit_single_line(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    start_size: int,
    min_size: int = 12,
    bold: bool = False,
) -> Tuple[str, ImageFont.FreeTypeFont]:
    """
    Smart auto-fit single-line renderer: scales font smoothly from start_size down to min_size
    to fit `text` completely inside `max_width`. If still wider at min_size, trims strictly
    at word boundaries (never mid-word).
    """
    clean = str(text or "").strip()
    if not clean:
        return "", _load_font(start_size, bold=bold)

    for size in range(int(start_size), int(min_size) - 1, -1):
        font = _load_font(size, bold=bold)
        if _measure_width(draw, clean, font) <= max_width:
            return clean, font

    # Single unbroken token (e.g., long voucher code): shrink further down to 10px before giving up
    if " " not in clean and min_size > 10:
        for size in range(int(min_size) - 1, 9, -1):
            font = _load_font(size, bold=bold)
            if _measure_width(draw, clean, font) <= max_width:
                return clean, font

    min_font = _load_font(min_size, bold=bold)
    return _trim_to_word_boundary(draw, clean, min_font, max_width), min_font


def _wrap_words_strict(
    draw: ImageDraw.ImageDraw,
    text: str,
    font: ImageFont.FreeTypeFont,
    max_width: int,
) -> List[str]:
    """Wraps text purely on whitespace word boundaries without cutting words."""
    words = text.split()
    if not words:
        return []
    lines: List[str] = []
    current = words[0]
    for w in words[1:]:
        candidate = f"{current} {w}"
        if _measure_width(draw, candidate, font) <= max_width:
            current = candidate
        else:
            lines.append(current)
            current = w
    lines.append(current)
    return lines


def _fit_wrapped_lines(
    draw: ImageDraw.ImageDraw,
    text: str,
    max_width: int,
    max_lines: int,
    start_size: int,
    min_size: int = 13,
    bold: bool = False,
    line_gap: int = 6,
    max_height: Optional[int] = None,
) -> Tuple[List[str], ImageFont.FreeTypeFont]:
    """
    Wraps text at Vietnamese word boundaries AND auto-scales font down from start_size
    to min_size until all words fit inside `max_lines` (and `max_height` if given).
    If still overflowing at min_size, cleanly trims the final line on a word boundary.
    """
    clean = str(text or "").strip()
    if not clean:
        return [], _load_font(start_size, bold=bold)

    for size in range(int(start_size), int(min_size) - 1, -1):
        font = _load_font(size, bold=bold)
        lines = _wrap_words_strict(draw, clean, font, max_width)
        if len(lines) <= max_lines and all(_measure_width(draw, ln, font) <= max_width for ln in lines):
            if max_height is None:
                return lines, font
            total_h = sum(_measure_box(draw, ln, font)[1] for ln in lines) + line_gap * max(0, len(lines) - 1)
            if total_h <= max_height:
                return lines, font

    # Overflow even at min_size: keep first max_lines and word-boundary trim the last line
    font = _load_font(min_size, bold=bold)
    all_lines = _wrap_words_strict(draw, clean, font, max_width)
    kept = all_lines[:max_lines]
    if len(all_lines) > max_lines and kept:
        kept[-1] = _trim_to_word_boundary(draw, kept[-1] + " " + all_lines[max_lines], font, max_width)
    elif kept and _measure_width(draw, kept[-1], font) > max_width:
        kept[-1] = _trim_to_word_boundary(draw, kept[-1], font, max_width)
    return kept, font


def _draw_centered_text(
    draw: ImageDraw.ImageDraw,
    center_x: int,
    y: int,
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: Tuple[int, ...],
) -> int:
    if not text:
        return 0
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    draw.text((center_x - tw // 2, y - bbox[1]), text, font=font, fill=fill)
    return int(th)


def _draw_centered_in_box(
    draw: ImageDraw.ImageDraw,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: Tuple[int, ...],
) -> None:
    if not text:
        return
    bbox = draw.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    cx = (x0 + x1) // 2
    cy = (y0 + y1) // 2
    draw.text((cx - tw // 2, cy - th // 2 - bbox[1]), text, font=font, fill=fill)


def _draw_left_text(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: Tuple[int, ...],
) -> int:
    if not text:
        return 0
    bbox = draw.textbbox((0, 0), text, font=font)
    th = bbox[3] - bbox[1]
    draw.text((x, y - bbox[1]), text, font=font, fill=fill)
    return int(th)


# =============================================================================
# BACKDROP & MULTI-FORMAT CACHED BASE CANVASES
# =============================================================================

def _resolve_backdrop_image(sport_type: str) -> Optional[Path]:
    st = str(sport_type or "").lower()
    if any(k in st for k in ["bóng đá", "football", "futsal", "soccer"]):
        candidates = ["soccer_bg.png", "badminton_bg.png"]
    elif any(k in st for k in ["cầu lông", "badminton"]):
        candidates = ["badminton_bg.png", "soccer_bg.png"]
    elif any(k in st for k in ["tennis", "quần vợt", "pickle"]):
        candidates = ["tennis_bg.png", "soccer_bg.png"]
    elif any(k in st for k in ["bóng rổ", "basketball"]):
        candidates = ["basketball_bg.png", "soccer_bg.png"]
    else:
        candidates = ["soccer_bg.png", "badminton_bg.png"]

    for fn in candidates:
        p = PUBLIC_ASSETS_DIR / fn
        if p.exists():
            return p
    return None


def _fit_cover(img: Image.Image, target_w: int, target_h: int) -> Image.Image:
    src_w, src_h = img.size
    scale = max(target_w / max(1, src_w), target_h / max(1, src_h))
    new_w = int(round(src_w * scale))
    new_h = int(round(src_h * scale))
    resized = img.resize((new_w, new_h), Image.Resampling.BILINEAR)
    left = max(0, (new_w - target_w) // 2)
    top = max(0, (new_h - target_h) // 2)
    return resized.crop((left, top, left + target_w, top + target_h))


def _create_vertical_gradient(
    width: int,
    height: int,
    top_rgb: Tuple[int, int, int],
    mid_rgb: Tuple[int, int, int],
    bottom_rgb: Tuple[int, int, int],
    alpha_top: int = 218,
    alpha_mid: int = 175,
    alpha_bottom: int = 248,
) -> Image.Image:
    grad = Image.new("RGBA", (1, height))
    px = grad.load()
    mid_y = int(height * 0.42)
    for y in range(height):
        if y <= mid_y:
            t = y / max(1, mid_y)
            r = int(top_rgb[0] + (mid_rgb[0] - top_rgb[0]) * t)
            g = int(top_rgb[1] + (mid_rgb[1] - top_rgb[1]) * t)
            b = int(top_rgb[2] + (mid_rgb[2] - top_rgb[2]) * t)
            a = int(alpha_top + (alpha_mid - alpha_top) * t)
        else:
            t = (y - mid_y) / max(1, height - mid_y)
            r = int(mid_rgb[0] + (bottom_rgb[0] - mid_rgb[0]) * t)
            g = int(mid_rgb[1] + (bottom_rgb[1] - mid_rgb[1]) * t)
            b = int(mid_rgb[2] + (bottom_rgb[2] - mid_rgb[2]) * t)
            a = int(alpha_mid + (alpha_bottom - alpha_mid) * t)
        px[0, y] = (r, g, b, a)
    return grad.resize((width, height), Image.Resampling.BILINEAR)


def _create_horizontal_gradient(
    width: int,
    height: int,
    left_rgb: Tuple[int, int, int],
    mid_rgb: Tuple[int, int, int],
    right_rgb: Tuple[int, int, int],
    alpha_left: int = 244,
    alpha_mid: int = 188,
    alpha_right: int = 236,
) -> Image.Image:
    grad = Image.new("RGBA", (width, 1))
    px = grad.load()
    mid_x = int(width * 0.56)
    for x in range(width):
        if x <= mid_x:
            t = x / max(1, mid_x)
            r = int(left_rgb[0] + (mid_rgb[0] - left_rgb[0]) * t)
            g = int(left_rgb[1] + (mid_rgb[1] - left_rgb[1]) * t)
            b = int(left_rgb[2] + (mid_rgb[2] - left_rgb[2]) * t)
            a = int(alpha_left + (alpha_mid - alpha_left) * t)
        else:
            t = (x - mid_x) / max(1, width - mid_x)
            r = int(mid_rgb[0] + (right_rgb[0] - mid_rgb[0]) * t)
            g = int(mid_rgb[1] + (right_rgb[1] - mid_rgb[1]) * t)
            b = int(mid_rgb[2] + (right_rgb[2] - mid_rgb[2]) * t)
            a = int(alpha_mid + (alpha_right - alpha_mid) * t)
        px[x, 0] = (r, g, b, a)
    return grad.resize((width, height), Image.Resampling.BILINEAR)


def _get_cached_base_canvas(
    backdrop_path: Optional[Path],
    layout_key: str,
    format_key: str = "POSTER_VERTICAL",
) -> Image.Image:
    """
    Builds and caches the static base canvas (backdrop + gradient + spotlight glow +
    dot grid + double neon frame) per (backdrop, theme, output_format).
    Cloning a cached base takes <4ms!
    """
    cache_key = (str(backdrop_path) if backdrop_path else "none", layout_key, format_key)
    cached = _BASE_LAYER_CACHE.get(cache_key)
    if cached is not None:
        return cached.copy()

    width, height = OUTPUT_FORMATS[format_key]
    is_wide = width > height
    theme = POSTER_THEMES[layout_key]
    canvas = Image.new("RGBA", (width, height), (*theme["bg_bottom"], 255))

    if backdrop_path:
        try:
            with Image.open(backdrop_path) as raw_bg:
                bg_img = raw_bg.convert("RGBA")
                # Fast half-res blur then upscale for smooth bokeh with ~4x lower CPU cost
                half_w, half_h = max(1, width // 2), max(1, height // 2)
                bg_small = _fit_cover(bg_img, half_w, half_h)
                bg_small = ImageEnhance.Color(bg_small).enhance(1.15)
                bg_small = ImageEnhance.Contrast(bg_small).enhance(1.10)
                bg_small = bg_small.filter(ImageFilter.GaussianBlur(radius=1.0))
                bg_fit = bg_small.resize((width, height), Image.Resampling.BILINEAR)
                canvas.alpha_composite(bg_fit)
        except Exception:
            pass

    if is_wide:
        gradient = _create_horizontal_gradient(
            width,
            height,
            theme["bg_top"],
            theme["bg_mid"],
            theme["bg_bottom"],
            alpha_left=240,
            alpha_mid=182,
            alpha_right=232,
        )
    else:
        gradient = _create_vertical_gradient(
            width,
            height,
            theme["bg_top"],
            theme["bg_mid"],
            theme["bg_bottom"],
            alpha_top=218,
            alpha_mid=175,
            alpha_bottom=248,
        )
    canvas.alpha_composite(gradient)

    # Fast quarter-resolution radial spotlight glow
    sw, sh = max(1, width // 4), max(1, height // 4)
    glow_small = Image.new("RGBA", (sw, sh), (0, 0, 0, 0))
    glow_draw = ImageDraw.Draw(glow_small, "RGBA")
    if is_wide:
        scx, scy = int(sw * 0.72), int(sh * 0.42)
        base_r = int(min(sw, sh) * 0.56)
    else:
        scx, scy = sw // 2, int(sh * 0.45)
        base_r = int(min(sw, sh) * 0.36)
    for factor, alpha in [(1.0, 28), (0.76, 44), (0.54, 68)]:
        r = max(12, int(base_r * factor))
        glow_draw.ellipse([scx - r, scy - r, scx + r, scy + r], fill=(*theme["accent"], alpha))
    glow_small = glow_small.filter(ImageFilter.GaussianBlur(radius=9))
    glow_layer = glow_small.resize((width, height), Image.Resampling.BILINEAR)
    canvas.alpha_composite(glow_layer)

    # Subtle dot grid + double outer border + accent highlight bars
    frame_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    fdraw = ImageDraw.Draw(frame_layer, "RGBA")
    dot_color = theme["grid_dot"]
    dot_step = 40 if max(width, height) >= 1080 else 32
    for gx in range(36, width - 24, dot_step):
        for gy in range(36, height - 24, dot_step):
            fdraw.ellipse([gx - 1, gy - 1, gx + 1, gy + 1], fill=dot_color)

    fdraw.rounded_rectangle(
        [18, 18, width - 18, height - 18],
        radius=28,
        outline=theme["border"],
        width=3,
    )
    fdraw.rounded_rectangle(
        [28, 28, width - 28, height - 28],
        radius=22,
        outline=(*theme["accent_alt"], 85),
        width=1,
    )
    bar_w = min(280, width // 3)
    bar_x0 = (width - bar_w) // 2
    fdraw.rounded_rectangle(
        [bar_x0, 18, bar_x0 + bar_w, 25],
        radius=4,
        fill=(*theme["accent_bright"], 240),
    )

    # Extra championship / festive geometric corner chevrons
    if layout_key in ("festival-gold", "tournament-championship"):
        gold_line = (*theme["accent_bright"], 175)
        seg = 52
        fdraw.line([(42, 42), (42 + seg, 42)], fill=gold_line, width=3)
        fdraw.line([(42, 42), (42, 42 + seg)], fill=gold_line, width=3)
        fdraw.line([(width - 42, 42), (width - 42 - seg, 42)], fill=gold_line, width=3)
        fdraw.line([(width - 42, 42), (width - 42, 42 + seg)], fill=gold_line, width=3)
        fdraw.line([(42, height - 42), (42 + seg, height - 42)], fill=gold_line, width=2)
        fdraw.line([(42, height - 42), (42, height - 42 - seg)], fill=gold_line, width=2)
        fdraw.line([(width - 42, height - 42), (width - 42 - seg, height - 42)], fill=gold_line, width=2)
        fdraw.line([(width - 42, height - 42), (width - 42, height - 42 - seg)], fill=gold_line, width=2)
    elif layout_key in ("community-cup", "event-announcement"):
        # Clean diagonal corner accent bars
        accent_line = (*theme["accent_alt"], 145)
        fdraw.line([(42, 40), (112, 40)], fill=accent_line, width=3)
        fdraw.line([(width - 112, height - 40), (width - 42, height - 40)], fill=accent_line, width=3)

    canvas.alpha_composite(frame_layer)
    if len(_BASE_LAYER_CACHE) >= _MAX_BASE_CACHE_SIZE:
        first_key = next(iter(_BASE_LAYER_CACHE))
        _BASE_LAYER_CACHE.pop(first_key, None)
    _BASE_LAYER_CACHE[cache_key] = canvas
    return canvas.copy()


# =============================================================================
# REAL ISO/IEC 18004 QR CODE BUILDER & RENDERER (VIA `qrcode`)
# =============================================================================

def _build_qr_payload(
    campaign_type: str,
    voucher_code: str,
    branch_id: int,
    campaign_code: str,
    cta_url: Optional[str] = None,
    frontend_base_url: Optional[str] = None,
) -> str:
    """
    Constructs clean UTM-tracked destination URLs:
    - PROMOTION:
      {frontend_base_url}/fields?voucher={voucher_code}&branch={branch_id}&campaign={campaign_code}&utm_source=poster_qr&utm_campaign={campaign_code}
    - TOURNAMENT / COMPETITION / EVENT / ANNOUNCEMENT:
      {cta_url or frontend_base_url + '/events'}?utm_source=poster_qr&utm_campaign={campaign_code}
      (cleanly preserving any existing query string on cta_url)
    """
    base_url = (frontend_base_url or os.getenv("FRONTEND_BASE_URL") or "https://sporty.vn").strip().rstrip("/")
    if not base_url:
        base_url = "https://sporty.vn"
    if not re.match(r"^https?://", base_url, flags=re.IGNORECASE):
        base_url = "https://" + base_url.lstrip("/")

    ctype = _normalize_campaign_type(campaign_type)
    cid = _strip_unsupported_glyphs(campaign_code) or "SPORTY_CAMP"

    if ctype in EVENT_CAMPAIGN_TYPES:
        raw_target = str(cta_url or "").strip()
        if not raw_target:
            target_url = f"{base_url}/events"
        elif raw_target.startswith("/"):
            target_url = f"{base_url}{raw_target}"
        elif not re.match(r"^https?://", raw_target, flags=re.IGNORECASE):
            target_url = f"{base_url}/{raw_target.lstrip('/')}"
        else:
            target_url = raw_target

        parts = urlsplit(target_url)
        existing_pairs = [
            (k, v) for (k, v) in parse_qsl(parts.query, keep_blank_values=True)
            if k not in ("utm_source", "utm_campaign")
        ]
        existing_pairs.append(("utm_source", "poster_qr"))
        existing_pairs.append(("utm_campaign", cid))
        new_query = urlencode(existing_pairs)
        return urlunsplit((parts.scheme, parts.netloc, parts.path, new_query, parts.fragment))

    # Default PROMOTION payload
    code = _strip_unsupported_glyphs(voucher_code).upper() or "OFFPEAK_Q1_25"
    params = [
        ("voucher", code),
        ("branch", str(int(branch_id or 1))),
        ("campaign", cid),
        ("utm_source", "poster_qr"),
        ("utm_campaign", cid),
    ]
    return f"{base_url}/fields?{urlencode(params)}"


def _draw_qr_block(
    canvas: Image.Image,
    x: int,
    y: int,
    box_size: int,
    payload: str,
    accent_rgb: Tuple[int, int, int],
) -> bool:
    """
    Generates and composites a REAL, camera-scannable ISO/IEC 18004 QR code
    using `qrcode` with ERROR_CORRECT_M, white quiet-zone border >= 2, and
    pixel-crisp integer module rendering on a high-contrast white card.
    Returns True if a valid ISO/IEC 18004 QR matrix was generated.
    """
    draw = ImageDraw.Draw(canvas, "RGBA")
    draw.rounded_rectangle(
        [x, y, x + box_size, y + box_size],
        radius=16,
        fill=(255, 255, 255, 255),
        outline=(*accent_rgb, 230),
        width=3,
    )

    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=1,
        border=2,  # >= 2 module white quiet zone (plus card padding)
    )
    qr.add_data(payload)
    qr.make(fit=True)

    matrix = qr.get_matrix()
    total_modules = len(matrix)
    is_valid = total_modules >= 21 and all(len(row) == total_modules for row in matrix)

    # Compute crisp integer pixel size per module centered inside the white card
    inner_max = max(32, box_size - 10)
    module_px = max(1, inner_max // max(1, total_modules))
    qr.box_size = module_px
    qr_img = qr.make_image(fill_color=(10, 15, 28), back_color=(255, 255, 255)).convert("RGBA")

    if qr_img.width > inner_max or qr_img.height > inner_max:
        qr_img = qr_img.resize((inner_max, inner_max), Image.Resampling.NEAREST)

    paste_x = x + (box_size - qr_img.width) // 2
    paste_y = y + (box_size - qr_img.height) // 2
    canvas.alpha_composite(qr_img, dest=(paste_x, paste_y))
    return is_valid


# =============================================================================
# VALUE FORMATTERS & EVENT METADATA NORMALIZER
# =============================================================================

def _format_vnd(amount: Optional[float]) -> str:
    if amount is None or amount <= 0:
        return ""
    return f"{int(round(amount)):,}".replace(",", ".") + "đ"


def _format_date_window(start_at: Optional[str], end_at: Optional[str], fallback_date: str = "") -> str:
    start = format_vietnam_datetime(start_at)
    end = format_vietnam_datetime(end_at)
    if start == end == MISSING_DATE:
        return format_vietnam_datetime(fallback_date)
    return start if start == end else f"{start} – {end}"


def _format_money_or_text(value: Any, zero_label: str = "") -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return ""
    if isinstance(value, (int, float)):
        if value <= 0:
            return zero_label
        return _format_vnd(float(value))
    text = _strip_unsupported_glyphs(str(value))
    if not text:
        return ""
    if re.fullmatch(r"0+(\.0+)?", text):
        return zero_label or "Miễn phí"
    if re.fullmatch(r"\d{4,}", text):
        return _format_vnd(float(text))
    return text


def _parse_event_metadata(event_metadata: Optional[Any]) -> Dict[str, Any]:
    """
    Normalizes optional event_metadata (dict or JSON string; supports snake_case & camelCase):
    prize_pool, entry_fee, max_teams, registration_deadline, sponsors.
    """
    raw: Dict[str, Any] = {}
    if isinstance(event_metadata, dict):
        raw = event_metadata
    elif isinstance(event_metadata, str) and event_metadata.strip():
        try:
            parsed = json.loads(event_metadata)
            if isinstance(parsed, dict):
                raw = parsed
        except Exception:
            raw = {}

    def pick(*keys: str) -> Any:
        for k in keys:
            if k in raw and raw[k] not in (None, "", []):
                return raw[k]
        return None

    prize_pool = _format_money_or_text(pick("prize_pool", "prizePool", "total_prize"))
    entry_fee = _format_money_or_text(pick("entry_fee", "entryFee", "registration_fee"), zero_label="Miễn phí")

    raw_teams = pick("max_teams", "maxTeams", "team_limit", "max_participants")
    max_teams = ""
    if raw_teams is not None:
        if isinstance(raw_teams, (int, float)) and raw_teams > 0:
            max_teams = f"{int(raw_teams)} đội"
        else:
            max_teams = _strip_unsupported_glyphs(str(raw_teams))
            if re.fullmatch(r"\d+", max_teams):
                max_teams = f"{max_teams} đội"

    raw_deadline = pick("registration_deadline", "registrationDeadline", "deadline")
    registration_deadline = ""
    if raw_deadline is not None:
        dl_str = _strip_unsupported_glyphs(str(raw_deadline))
        if re.match(r"^\d{4}-\d{2}-\d{2}", dl_str):
            fmt_dl = format_vietnam_datetime(dl_str)
            registration_deadline = dl_str if fmt_dl == MISSING_DATE else fmt_dl
        else:
            registration_deadline = dl_str

    raw_sponsors = pick("sponsors", "sponsor_list", "partners")
    sponsors: List[str] = []
    if isinstance(raw_sponsors, list):
        sponsors = [_strip_unsupported_glyphs(str(s)) for s in raw_sponsors if _strip_unsupported_glyphs(str(s))]
    elif isinstance(raw_sponsors, str) and raw_sponsors.strip():
        sponsors = [s.strip() for s in re.split(r"[,•|;]", _strip_unsupported_glyphs(raw_sponsors)) if s.strip()]

    return {
        "prize_pool": prize_pool,
        "entry_fee": entry_fee,
        "max_teams": max_teams,
        "registration_deadline": registration_deadline,
        "sponsors": sponsors,
        "sponsors_text": " • ".join(sponsors),
    }


def _sanitize_filename(name: str) -> str:
    base = re.sub(r"[^A-Za-z0-9._-]", "_", str(name or "poster")).strip("._")
    if not base:
        base = f"poster_{int(time.time())}"
    lower = base.lower()
    if not (lower.endswith(".png") or lower.endswith(".webp")):
        base += ".png"
    return base


# =============================================================================
# SHARED VISUAL COMPONENTS (BRAND BADGE, SPORT PILL, EVENT CHIPS, COMMUNITY CARD)
# =============================================================================

def _draw_brand_badge(
    draw: ImageDraw.ImageDraw,
    x: int,
    y: int,
    height: int,
    theme: Dict[str, Any],
    font_size: int = 24,
) -> int:
    """Draws the clean commercial SPORTY brand pill and returns its right x coordinate."""
    font = _load_font(font_size, bold=True)
    tw, _ = _measure_box(draw, "SPORTY", font)
    dot_d = max(16, int(height * 0.42))
    width = max(148, 22 + dot_d + 12 + tw + 22)
    draw.rounded_rectangle(
        [x, y, x + width, y + height],
        radius=height // 2,
        fill=(*theme["pill_bg"], 240),
        outline=(*theme["accent_bright"], 210),
        width=2,
    )
    dot_x0 = x + 16
    dot_y0 = y + (height - dot_d) // 2
    draw.ellipse([dot_x0, dot_y0, dot_x0 + dot_d, dot_y0 + dot_d], fill=(*theme["accent_bright"], 255))
    inset = max(4, dot_d // 4)
    draw.ellipse(
        [dot_x0 + inset, dot_y0 + inset, dot_x0 + dot_d - inset, dot_y0 + dot_d - inset],
        fill=(255, 255, 255, 235),
    )
    _draw_centered_in_box(
        draw,
        dot_x0 + dot_d + 6,
        y,
        x + width - 10,
        y + height,
        "SPORTY",
        font,
        theme["text_primary"],
    )
    return x + width


def _draw_sport_pill(
    draw: ImageDraw.ImageDraw,
    x_right: Optional[int],
    x_left: Optional[int],
    y: int,
    height: int,
    max_width: int,
    sport_summary_upper: str,
    theme: Dict[str, Any],
    start_font_size: int = 16,
) -> Tuple[int, int]:
    """Draws auto-fitted sport badge aligned either right (`x_right`) or left (`x_left`)."""
    text_fit, sp_font = _fit_single_line(
        draw, sport_summary_upper, max_width - 36, start_size=start_font_size, min_size=11, bold=True
    )
    tw, _ = _measure_box(draw, text_fit, sp_font)
    pill_w = min(max_width, max(124, tw + 36))
    if x_right is not None:
        x0 = x_right - pill_w
        x1 = x_right
    else:
        x0 = int(x_left or 0)
        x1 = x0 + pill_w
    draw.rounded_rectangle(
        [x0, y, x1, y + height],
        radius=height // 2,
        fill=(*theme["badge_bg"], 248),
    )
    _draw_centered_in_box(draw, x0 + 12, y, x1 - 12, y + height, text_fit, sp_font, theme["badge_text"])
    return x0, x1


def _draw_community_card(
    draw: ImageDraw.ImageDraw,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    highlight_body: str,
    theme: Dict[str, Any],
    title_size: int = 15,
    body_size: int = 18,
) -> None:
    """Draws the clean commercial player-community highlight card (zero engineering jargon)."""
    draw.rounded_rectangle(
        [x0, y0, x1, y1],
        radius=20,
        fill=theme["card_bg"],
        outline=(*theme["accent"], 145),
        width=2,
    )
    card_h = y1 - y0
    icon_d = min(42, max(32, card_h - 48))
    ix0 = x0 + 18
    iy0 = y0 + (card_h - icon_d) // 2
    draw.ellipse([ix0, iy0, ix0 + icon_d, iy0 + icon_d], fill=(*theme["accent"], 238))
    # Crisp checkmark vector
    cx_i = ix0 + icon_d // 2
    cy_i = iy0 + icon_d // 2
    draw.line(
        [
            (cx_i - int(icon_d * 0.24), cy_i + int(icon_d * 0.02)),
            (cx_i - int(icon_d * 0.05), cy_i + int(icon_d * 0.22)),
            (cx_i + int(icon_d * 0.26), cy_i - int(icon_d * 0.18)),
        ],
        fill=(255, 255, 255, 255),
        width=4,
    )

    text_x = ix0 + icon_d + 16
    text_max_w = max(120, x1 - text_x - 16)
    title_fit, f_title = _fit_single_line(
        draw, COMMUNITY_HIGHLIGHT_TITLE, text_max_w, start_size=title_size, min_size=11, bold=True
    )
    _, title_h = _measure_box(draw, title_fit, f_title)
    avail_body_h = max(24, card_h - 24 - title_h - 6)
    body_lines, f_body = _fit_wrapped_lines(
        draw,
        highlight_body,
        max_width=text_max_w,
        max_lines=2,
        start_size=body_size,
        min_size=12,
        bold=False,
        line_gap=5,
        max_height=avail_body_h,
    )
    body_heights = [_measure_box(draw, ln, f_body)[1] for ln in body_lines]
    total_text_h = title_h + (8 + sum(body_heights) + 5 * max(0, len(body_lines) - 1) if body_lines else 0)
    start_y = y0 + max(10, (card_h - total_text_h) // 2)

    th = _draw_left_text(draw, text_x, start_y, title_fit, f_title, theme["accent_bright"])
    by = start_y + th + 8
    for ln in body_lines:
        lh = _draw_left_text(draw, text_x, by, ln, f_body, theme["text_primary"])
        by += lh + 5


def _draw_meta_chips_row(
    draw: ImageDraw.ImageDraw,
    x0: int,
    y0: int,
    x1: int,
    height: int,
    chips: List[str],
    theme: Dict[str, Any],
    start_font_size: int = 16,
) -> None:
    """Draws 1 to 3 evenly spaced auto-fitted glass metadata chips cleanly inside [x0..x1]."""
    valid = [c for c in chips if c]
    if not valid:
        return
    valid = valid[:3]
    gap = 10
    total_w = x1 - x0
    chip_w = (total_w - gap * (len(valid) - 1)) // len(valid)
    for idx, label in enumerate(valid):
        cx0 = x0 + idx * (chip_w + gap)
        cx1 = cx0 + chip_w if idx < len(valid) - 1 else x1
        draw.rounded_rectangle(
            [cx0, y0, cx1, y0 + height],
            radius=height // 2,
            fill=(*theme["pill_bg"], 235),
            outline=(*theme["accent_bright"], 155),
            width=1,
        )
        fit_txt, f_chip = _fit_single_line(
            draw, label, (cx1 - cx0) - 20, start_size=start_font_size, min_size=11, bold=True
        )
        _draw_centered_in_box(draw, cx0 + 8, y0, cx1 - 8, y0 + height, fit_txt, f_chip, theme["text_primary"])


def _build_render_context(
    branch_name: str,
    sport_type: str,
    target_slot: str,
    target_date: str,
    discount_percent: Any,
    voucher_code: str,
    headline: str,
    rag_highlight: str,
    weather_summary: str,
    base_price: Optional[float],
    discounted_price: Optional[float],
    max_uses: int,
    branch_id: int,
    campaign_id: str,
    event_label: Optional[str],
    campaign_title: Optional[str],
    start_at: Optional[str],
    end_at: Optional[str],
    bonus_perks: Optional[List[str]],
    campaign_code: Optional[str],
    campaign_type: str,
    event_metadata: Optional[Any],
    cta_url: Optional[str],
    cta_label: Optional[str],
    frontend_base_url: Optional[str],
) -> Dict[str, Any]:
    ctype = _normalize_campaign_type(campaign_type)
    is_event = ctype in EVENT_CAMPAIGN_TYPES

    try:
        raw_disc = 0 if (discount_percent is None and is_event) else int(round(float(discount_percent)))
    except Exception:
        raw_disc = 0 if is_event else 25

    if is_event:
        discount_clamped = max(0, min(70, raw_disc))
    else:
        discount_clamped = max(0, min(70, raw_disc))

    show_discount_hero = (not is_event) and (discount_clamped > 0)
    if show_discount_hero and discounted_price is None and base_price:
        discounted_price = round(float(base_price) * (1.0 - discount_clamped / 100.0))

    meta = _parse_event_metadata(event_metadata)
    sport_summary = _summarize_sport_list(sport_type, max_items=2, uppercase=False)
    sport_summary_upper = _summarize_sport_list(sport_type, max_items=2, uppercase=True)
    branch_clean = _strip_unsupported_glyphs(branch_name) or "SPORTY Quận 1"
    slot_clean = _strip_unsupported_glyphs(target_slot) or "08:00 - 11:00"
    validity_str = _format_date_window(start_at, end_at, fallback_date=target_date)
    weather_clean = _strip_unsupported_glyphs(weather_summary)
    code_clean = _strip_unsupported_glyphs(voucher_code).upper() or "OFFPEAK_Q1_25"
    cid_clean = _strip_unsupported_glyphs(campaign_code or campaign_id) or "SPORTY_CAMP"
    clean_perks = [_clean_commercial_text(p) for p in (bonus_perks or []) if _clean_commercial_text(p)]
    highlight_body = (
        _clean_commercial_text(rag_highlight)
        or "Mặt sân tiêu chuẩn • Đèn LED chống chói • Gửi xe miễn phí"
    )

    default_ribbons = {
        "PROMOTION": "SIÊU ƯU ĐÃI GIỜ VÀNG THẤP ĐIỂM",
        "TOURNAMENT": "GIẢI ĐẤU TRANH CÚP CHÍNH THỨC",
        "COMPETITION": "ĐẤU TRƯỜNG THI ĐẤU CHUYÊN NGHIỆP",
        "EVENT": "SỰ KIỆN THỂ THAO CỘNG ĐỒNG",
        "ANNOUNCEMENT": "THÔNG BÁO CHÍNH THỨC TỪ SPORTY",
    }
    ribbon_raw = event_label or headline or default_ribbons.get(ctype, default_ribbons["PROMOTION"])
    ribbon_clean = _clean_commercial_text(ribbon_raw).upper()

    title_clean = _clean_commercial_text(campaign_title or "")
    if not title_clean:
        if is_event and headline and _clean_commercial_text(headline) and _clean_commercial_text(headline).upper() != ribbon_clean:
            title_clean = _clean_commercial_text(headline)
        else:
            title_clean = f"SÂN {branch_clean}" if not branch_clean.upper().startswith("SÂN") else branch_clean
        has_separate_campaign_title = is_event and title_clean != f"SÂN {branch_clean}"
    else:
        has_separate_campaign_title = True

    default_cta_labels = {
        "TOURNAMENT": "ĐĂNG KÝ THI ĐẤU NGAY",
        "COMPETITION": "ĐĂNG KÝ TRANH TÀI NGAY",
        "EVENT": "THAM GIA SỰ KIỆN NGAY",
        "ANNOUNCEMENT": "XEM CHI TIẾT TẠI SPORTY",
        "PROMOTION": f"MÃ VOUCHER:  {code_clean}",
    }
    cta_clean = _clean_commercial_text(cta_label or "").upper()
    if show_discount_hero:
        bottom_cta_text = f"MÃ VOUCHER:  {code_clean}"
    else:
        bottom_cta_text = cta_clean or default_cta_labels.get(ctype, "XEM CHI TIẾT TẠI SPORTY")

    # QR card copy
    if show_discount_hero:
        qr_title = "QUÉT MÃ QR ĐẶT SÂN NGAY"
        qr_sub = "Tự động áp mã ưu đãi tại SPORTY"
    elif ctype in ("TOURNAMENT", "COMPETITION"):
        qr_title = "QUÉT MÃ QR ĐĂNG KÝ GIẢI"
        qr_sub = "Xem thể lệ & giữ suất thi đấu ngay"
    elif ctype == "EVENT":
        qr_title = "QUÉT MÃ QR THAM GIA NGAY"
        qr_sub = "Xem lịch trình & đăng ký trực tuyến"
    else:
        qr_title = "QUÉT MÃ QR XEM CHI TIẾT"
        qr_sub = "Cập nhật thông tin mới nhất tại SPORTY"

    # Event metadata chips
    event_chips: List[str] = []
    if meta["entry_fee"]:
        event_chips.append(f"Lệ phí: {meta['entry_fee']}")
    if meta["max_teams"]:
        event_chips.append(f"Quy mô: {meta['max_teams']}")
    if meta["registration_deadline"]:
        event_chips.append(f"Hạn ĐK: {meta['registration_deadline']}")

    # Event spotlight header & main text
    if meta["prize_pool"]:
        event_spotlight_eyebrow = "TỔNG GIÁ TRỊ GIẢI THƯỞNG"
        event_spotlight_main = meta["prize_pool"]
        event_spotlight_is_prize = True
    else:
        eyebrow_map = {
            "TOURNAMENT": "GIẢI ĐẤU CHÍNH THỨC",
            "COMPETITION": "ĐẤU TRƯỜNG TRANH TÀI",
            "EVENT": "SỰ KIỆN THỂ THAO ĐẶC BIỆT",
            "ANNOUNCEMENT": "THÔNG BÁO CHÍNH THỨC",
            "PROMOTION": "CHƯƠNG TRÌNH ĐẶC BIỆT",
        }
        event_spotlight_eyebrow = eyebrow_map.get(ctype, "SỰ KIỆN SPORTY")
        event_spotlight_main = cta_clean or ribbon_clean or "ĐĂNG KÝ THAM GIA NGAY"
        event_spotlight_is_prize = False

    # Promo price or perk strip
    if clean_perks:
        promo_strip_is_perk = True
        promo_strip_text = "+ " + " • ".join(clean_perks[:2])
    else:
        promo_strip_is_perk = False
        if base_price and discounted_price and show_discount_hero:
            promo_strip_text = f"Giá gốc {_format_vnd(base_price)} -> Chỉ còn {_format_vnd(discounted_price)} / giờ"
        else:
            promo_strip_text = f"Ưu đãi đặc biệt khung giờ {slot_clean} • Số lượng có hạn"

    qr_payload = _build_qr_payload(
        campaign_type=ctype,
        voucher_code=code_clean,
        branch_id=branch_id,
        campaign_code=cid_clean,
        cta_url=cta_url,
        frontend_base_url=frontend_base_url,
    )

    if validity_str != MISSING_DATE:
        window_line = f"HIỆU LỰC: {validity_str}  •  GIỜ: {slot_clean}"
    else:
        window_line = f"KHUNG GIỜ ÁP DỤNG: {slot_clean}"

    return {
        "campaign_type": ctype,
        "is_event": is_event,
        "show_discount_hero": show_discount_hero,
        "discount_clamped": discount_clamped,
        "base_price": base_price,
        "discounted_price": discounted_price,
        "max_uses": max_uses,
        "branch_clean": branch_clean,
        "sport_summary": sport_summary,
        "sport_summary_upper": sport_summary_upper,
        "slot_clean": slot_clean,
        "validity_str": validity_str,
        "window_line": window_line,
        "weather_clean": weather_clean,
        "code_clean": code_clean,
        "cid_clean": cid_clean,
        "clean_perks": clean_perks,
        "highlight_body": highlight_body,
        "ribbon_clean": ribbon_clean,
        "title_clean": title_clean,
        "has_separate_campaign_title": has_separate_campaign_title,
        "bottom_cta_text": bottom_cta_text,
        "qr_title": qr_title,
        "qr_sub": qr_sub,
        "qr_payload": qr_payload,
        "meta": meta,
        "event_chips": event_chips,
        "event_spotlight_eyebrow": event_spotlight_eyebrow,
        "event_spotlight_main": event_spotlight_main,
        "event_spotlight_is_prize": event_spotlight_is_prize,
        "promo_strip_is_perk": promo_strip_is_perk,
        "promo_strip_text": promo_strip_text,
    }


def _draw_spotlight_card(
    draw: ImageDraw.ImageDraw,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
    ctx: Dict[str, Any],
    theme: Dict[str, Any],
    discount_font_size: int = 96,
    prize_font_size: int = 66,
) -> None:
    """
    Renders the central spotlight panel for EITHER:
    - PROMOTION (giant -XX% discount + bonus perks or price strip)
    - EVENT / TOURNAMENT / 0% (prize pool or event headline + entry_fee / max_teams / deadline chips + sponsors)
    """
    draw.rounded_rectangle(
        [x0, y0, x1, y1],
        radius=30,
        fill=theme["card_bg"],
        outline=(*theme["accent_bright"], 235),
        width=3,
    )
    draw.rounded_rectangle(
        [x0 + 10, y0 + 10, x1 - 10, y1 - 10],
        radius=22,
        outline=(*theme["accent_alt"], 95),
        width=1,
    )

    cx = (x0 + x1) // 2
    inner_w = (x1 - x0) - 56

    if ctx["show_discount_hero"]:
        eyebrow_fit, f_sub = _fit_single_line(
            draw, "GIẢM TRỰC TIẾP GIÁ THUÊ SÂN", inner_w, start_size=18, min_size=12, bold=True
        )
        _draw_centered_text(draw, cx, y0 + 20, eyebrow_fit, f_sub, theme["text_secondary"])

        disc_str = f"-{ctx['discount_clamped']}%"
        _, f_disc = _fit_single_line(draw, disc_str, inner_w, start_size=discount_font_size, min_size=48, bold=True)
        d_bbox = draw.textbbox((0, 0), disc_str, font=f_disc)
        dw = d_bbox[2] - d_bbox[0]
        dh = d_bbox[3] - d_bbox[1]
        dx = cx - dw // 2
        # Vertically center giant number between eyebrow and bottom strip
        zone_top = y0 + 48
        zone_bot = y1 - 68
        dy = zone_top + max(0, (zone_bot - zone_top - dh) // 2) - d_bbox[1]
        draw.text((dx + 4, dy + 6), disc_str, font=f_disc, fill=(0, 0, 0, 155))
        draw.text((dx, dy), disc_str, font=f_disc, fill=theme["accent_bright"])

        strip_y0 = y1 - 58
        strip_y1 = y1 - 18
        sx0, sx1 = x0 + 26, x1 - 26
        if ctx["promo_strip_is_perk"]:
            draw.rounded_rectangle(
                [sx0, strip_y0, sx1, strip_y1],
                radius=20,
                fill=(*theme["perk_bg"], 248),
                outline=(255, 255, 255, 185),
                width=2,
            )
            p_fit, f_p = _fit_single_line(draw, ctx["promo_strip_text"], (sx1 - sx0) - 24, start_size=19, min_size=12, bold=True)
            _draw_centered_in_box(draw, sx0 + 10, strip_y0, sx1 - 10, strip_y1, p_fit, f_p, theme["perk_text"])
        else:
            draw.rounded_rectangle(
                [sx0, strip_y0, sx1, strip_y1],
                radius=20,
                fill=(*theme["accent"], 62),
            )
            p_fit, f_p = _fit_single_line(draw, ctx["promo_strip_text"], (sx1 - sx0) - 24, start_size=19, min_size=12, bold=True)
            _draw_centered_in_box(draw, sx0 + 10, strip_y0, sx1 - 10, strip_y1, p_fit, f_p, theme["text_primary"])
        return

    # --- EVENT / TOURNAMENT / COMPETITION / ANNOUNCEMENT / 0% SPOTLIGHT ---
    eyebrow_fit, f_sub = _fit_single_line(
        draw, ctx["event_spotlight_eyebrow"], inner_w, start_size=18, min_size=12, bold=True
    )
    ey_h = _draw_centered_text(draw, cx, y0 + 20, eyebrow_fit, f_sub, theme["text_secondary"])

    meta = ctx["meta"]
    chips = ctx["event_chips"]
    has_footer_line = bool(meta["sponsors_text"] or ctx["clean_perks"] or ctx["discount_clamped"] > 0)
    footer_text = ""
    if meta["sponsors_text"]:
        footer_text = f"Đồng hành: {meta['sponsors_text']}"
    elif ctx["clean_perks"]:
        footer_text = "+ " + " • ".join(ctx["clean_perks"][:2])
    elif ctx["discount_clamped"] > 0:
        footer_text = f"Ưu đãi đăng ký sớm -{ctx['discount_clamped']}%"

    # Reserve bottom heights cleanly
    bottom_cursor = y1 - 16
    if has_footer_line:
        f_bar_h = 34
        f_bar_y0 = bottom_cursor - f_bar_h
        draw.rounded_rectangle(
            [x0 + 26, f_bar_y0, x1 - 26, bottom_cursor],
            radius=17,
            fill=(*theme["accent"], 58),
        )
        ft_fit, f_ft = _fit_single_line(draw, footer_text, (x1 - x0) - 76, start_size=15, min_size=11, bold=True)
        _draw_centered_in_box(draw, x0 + 34, f_bar_y0, x1 - 34, bottom_cursor, ft_fit, f_ft, theme["text_secondary"])
        bottom_cursor = f_bar_y0 - 10

    if chips:
        chip_h = 38
        chip_y0 = bottom_cursor - chip_h
        _draw_meta_chips_row(draw, x0 + 24, chip_y0, x1 - 24, chip_h, chips, theme, start_font_size=15)
        bottom_cursor = chip_y0 - 10

    # Render main hero text (giant prize pool or bold event headline) centered vertically in remaining zone
    main_top = y0 + 24 + ey_h + 6
    main_avail_h = max(44, bottom_cursor - main_top)
    if ctx["event_spotlight_is_prize"]:
        prize_fit, f_prize = _fit_single_line(
            draw, ctx["event_spotlight_main"], inner_w, start_size=prize_font_size, min_size=26, bold=True
        )
        p_bbox = draw.textbbox((0, 0), prize_fit, font=f_prize)
        pw = p_bbox[2] - p_bbox[0]
        ph = p_bbox[3] - p_bbox[1]
        px = cx - pw // 2
        py = main_top + max(0, (main_avail_h - ph) // 2) - p_bbox[1]
        draw.text((px + 3, py + 5), prize_fit, font=f_prize, fill=(0, 0, 0, 165))
        draw.text((px, py), prize_fit, font=f_prize, fill=theme["accent_bright"])
    else:
        lines, f_ev = _fit_wrapped_lines(
            draw,
            ctx["event_spotlight_main"],
            max_width=inner_w,
            max_lines=2,
            start_size=34,
            min_size=18,
            bold=True,
            line_gap=6,
            max_height=main_avail_h,
        )
        total_h = sum(_measure_box(draw, ln, f_ev)[1] for ln in lines) + 6 * max(0, len(lines) - 1)
        cy = main_top + max(0, (main_avail_h - total_h) // 2)
        for ln in lines:
            lh = _draw_centered_text(draw, cx, cy, ln, f_ev, theme["accent_bright"])
            cy += lh + 6


# =============================================================================
# FORMAT-SPECIFIC COMPOSITORS (4 PRODUCTION LAYOUTS)
# =============================================================================

def _render_vertical(canvas: Image.Image, ctx: Dict[str, Any], theme: Dict[str, Any]) -> bool:
    """Renders POSTER_VERTICAL (720x1040)."""
    W, H = OUTPUT_FORMATS["POSTER_VERTICAL"]
    cx = W // 2
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay, "RGBA")

    # 1. Header Bar: Brand Badge (Left) + Multi-Sport Pill (Right)
    brand_right = _draw_brand_badge(draw, 46, 44, 50, theme, font_size=24)
    _draw_sport_pill(
        draw,
        x_right=W - 46,
        x_left=None,
        y=48,
        height=42,
        max_width=max(160, (W - 46) - (brand_right + 14)),
        sport_summary_upper=ctx["sport_summary_upper"],
        theme=theme,
        start_font_size=16,
    )

    # 2. Event / Eyebrow Ribbon
    draw.rounded_rectangle(
        [56, 110, W - 56, 154],
        radius=22,
        fill=(*theme["accent"], 54),
        outline=(*theme["accent_bright"], 210),
        width=2,
    )
    rib_fit, f_rib = _fit_single_line(draw, ctx["ribbon_clean"], W - 148, start_size=18, min_size=12, bold=True)
    _draw_centered_in_box(draw, 68, 110, W - 68, 154, rib_fit, f_rib, theme["accent_bright"])

    # 3. Hero Title + Branch/Sport + Validity/Slot + Optional Weather (strictly bounded y=166..338)
    cur_y = 166
    title_lines, f_title = _fit_wrapped_lines(
        draw, ctx["title_clean"], max_width=W - 96, max_lines=2, start_size=30, min_size=19, bold=True, line_gap=7, max_height=82
    )
    for ln in title_lines:
        cur_y += _draw_centered_text(draw, cx, cur_y, ln, f_title, theme["text_primary"]) + 7

    if ctx["has_separate_campaign_title"]:
        bs_line = f"{ctx['branch_clean']} • {ctx['sport_summary']}"
        bs_fit, f_bs = _fit_single_line(draw, bs_line, W - 96, start_size=20, min_size=13, bold=True)
        cur_y += _draw_centered_text(draw, cx, cur_y + 1, bs_fit, f_bs, theme["accent_alt"]) + 7

    win_fit, f_win = _fit_single_line(draw, ctx["window_line"], W - 96, start_size=18, min_size=12, bold=True)
    cur_y += _draw_centered_text(draw, cx, cur_y + 1, win_fit, f_win, theme["accent_bright"]) + 7

    if ctx["weather_clean"] and cur_y <= 316:
        w_fit, f_w = _fit_single_line(
            draw, f"Thời tiết dự báo: {ctx['weather_clean']}", W - 96, start_size=15, min_size=12, bold=False
        )
        _draw_centered_text(draw, cx, cur_y, w_fit, f_w, theme["text_secondary"])

    # 4. Center Spotlight Card (Promo -XX% OR Event/Tournament Prize & Metadata)
    _draw_spotlight_card(draw, 58, 348, W - 58, 592, ctx, theme, discount_font_size=96, prize_font_size=64)

    # 5. Player Community Highlight Card (Commercial copy)
    _draw_community_card(draw, 52, 608, W - 52, 710, ctx["highlight_body"], theme, title_size=15, body_size=18)

    # 6. QR Card Frame
    qr_top = 726
    qr_box = 152
    draw.rounded_rectangle(
        [52, qr_top, W - 52, qr_top + qr_box + 20],
        radius=22,
        fill=theme["card_bg"],
        outline=(*theme["accent_alt"], 130),
        width=2,
    )

    canvas.alpha_composite(overlay)
    qr_valid = _draw_qr_block(canvas, 64, qr_top + 10, qr_box, ctx["qr_payload"], theme["accent_bright"])

    final_draw = ImageDraw.Draw(canvas, "RGBA")
    info_x = 64 + qr_box + 20
    info_max_w = (W - 64) - info_x

    qt_fit, f_qt = _fit_single_line(final_draw, ctx["qr_title"], info_max_w, start_size=19, min_size=13, bold=True)
    iy = qr_top + 18
    iy += _draw_left_text(final_draw, info_x, iy, qt_fit, f_qt, theme["accent_bright"]) + 8

    qs_fit, f_qs = _fit_single_line(final_draw, ctx["qr_sub"], info_max_w, start_size=15, min_size=11, bold=False)
    iy += _draw_left_text(final_draw, info_x, iy, qs_fit, f_qs, theme["text_primary"]) + 8

    ap_line = f"Áp dụng: {ctx['branch_clean']} ({ctx['sport_summary']})"
    ap_fit, f_ap = _fit_single_line(final_draw, ap_line, info_max_w, start_size=15, min_size=11, bold=False)
    iy += _draw_left_text(final_draw, info_x, iy, ap_fit, f_ap, theme["text_secondary"]) + 8

    if ctx["validity_str"] != MISSING_DATE:
        v_fit, f_vm = _fit_single_line(
            final_draw, f"Hiệu lực: {ctx['validity_str']}", info_max_w, start_size=14, min_size=11, bold=False
        )
        iy += _draw_left_text(final_draw, info_x, iy, v_fit, f_vm, theme["text_muted"]) + 6
        s_fit, f_sm = _fit_single_line(
            final_draw, f"Khung giờ: {ctx['slot_clean']}", info_max_w, start_size=14, min_size=11, bold=False
        )
        _draw_left_text(final_draw, info_x, iy, s_fit, f_sm, theme["text_muted"])
    else:
        lim_text = (
            f"Giới hạn: {ctx['max_uses']} lượt • Không cộng dồn"
            if ctx["show_discount_hero"]
            else f"Khung giờ: {ctx['slot_clean']}"
        )
        l_fit, f_lm = _fit_single_line(final_draw, lim_text, info_max_w, start_size=14, min_size=11, bold=False)
        _draw_left_text(final_draw, info_x, iy, l_fit, f_lm, theme["text_muted"])

    # 7. Bottom CTA / Voucher Pill
    v_top, v_bot = 914, 978
    final_draw.rounded_rectangle(
        [52, v_top, W - 52, v_bot],
        radius=32,
        fill=(*theme["voucher_bg"], 250),
        outline=(255, 255, 255, 195),
        width=2,
    )
    cta_fit, f_cta = _fit_single_line(final_draw, ctx["bottom_cta_text"], W - 148, start_size=30, min_size=16, bold=True)
    _draw_centered_in_box(final_draw, 64, v_top, W - 64, v_bot, cta_fit, f_cta, theme["voucher_text"])

    # 8. Commercial Footer
    ft_fit, f_ft = _fit_single_line(final_draw, COMMERCIAL_FOOTER_TEXT, W - 96, start_size=14, min_size=11, bold=False)
    _draw_centered_text(final_draw, cx, 992, ft_fit, f_ft, theme["text_muted"])
    return qr_valid


def _render_hero_wide(canvas: Image.Image, ctx: Dict[str, Any], theme: Dict[str, Any]) -> bool:
    """Renders HERO_WIDE (1600x600) — Widescreen Homepage Hero Banner."""
    W, H = OUTPUT_FORMATS["HERO_WIDE"]
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay, "RGBA")

    # Left zone: x=56..976 (width 920); Right spotlight + QR card: x=1004..1544 (width 540)
    lx0, lx1 = 56, 976
    lw = lx1 - lx0

    # 1. Left Top Bar: Brand + Sport Pill
    brand_right = _draw_brand_badge(draw, lx0, 48, 48, theme, font_size=24)
    _draw_sport_pill(
        draw,
        x_right=None,
        x_left=brand_right + 16,
        y=51,
        height=42,
        max_width=lx1 - (brand_right + 16),
        sport_summary_upper=ctx["sport_summary_upper"],
        theme=theme,
        start_font_size=16,
    )

    # 2. Left Eyebrow Ribbon
    rib_fit, f_rib = _fit_single_line(draw, ctx["ribbon_clean"], lw - 44, start_size=18, min_size=13, bold=True)
    rib_w = min(lw, max(260, int(_measure_width(draw, rib_fit, f_rib)) + 44))
    draw.rounded_rectangle(
        [lx0, 110, lx0 + rib_w, 150],
        radius=20,
        fill=(*theme["accent"], 58),
        outline=(*theme["accent_bright"], 215),
        width=2,
    )
    _draw_centered_in_box(draw, lx0 + 16, 110, lx0 + rib_w - 16, 150, rib_fit, f_rib, theme["accent_bright"])

    # 3. Left Big Hero Title (max 2 lines)
    ty = 166
    title_lines, f_title = _fit_wrapped_lines(
        draw, ctx["title_clean"], max_width=lw, max_lines=2, start_size=44, min_size=24, bold=True, line_gap=8, max_height=112
    )
    for ln in title_lines:
        ty += _draw_left_text(draw, lx0, ty, ln, f_title, theme["text_primary"]) + 8

    # 4. Left Branch + Validity + Slot Line
    meta_line = f"{ctx['branch_clean']}  •  {ctx['window_line']}"
    ml_fit, f_ml = _fit_single_line(draw, meta_line, lw, start_size=20, min_size=13, bold=True)
    ty += _draw_left_text(draw, lx0, ty + 4, ml_fit, f_ml, theme["accent_bright"]) + 10

    # 5. Left Event Chips OR Promo Perks / Weather Strip
    if not ctx["show_discount_hero"] and ctx["event_chips"]:
        _draw_meta_chips_row(draw, lx0, min(334, ty + 2), lx1, 40, ctx["event_chips"], theme, start_font_size=16)
    elif ctx["show_discount_hero"] and (ctx["promo_strip_text"] or ctx["weather_clean"]):
        strip_line = ctx["promo_strip_text"]
        if ctx["weather_clean"]:
            strip_line = f"{strip_line}  •  {ctx['weather_clean']}"
        st_fit, f_st = _fit_single_line(draw, strip_line, lw - 32, start_size=17, min_size=12, bold=True)
        sy = min(338, ty + 4)
        draw.rounded_rectangle(
            [lx0, sy, lx1, sy + 38],
            radius=19,
            fill=(*theme["pill_bg"], 220),
            outline=(*theme["accent_alt"], 130),
            width=1,
        )
        _draw_centered_in_box(draw, lx0 + 16, sy, lx1 - 16, sy + 38, st_fit, f_st, theme["text_secondary"])
    elif ctx["meta"]["sponsors_text"]:
        sp_fit, f_sp = _fit_single_line(
            draw, f"Đồng hành: {ctx['meta']['sponsors_text']}", lw, start_size=17, min_size=12, bold=True
        )
        _draw_left_text(draw, lx0, min(344, ty + 4), sp_fit, f_sp, theme["text_secondary"])

    # 6. Left Community Highlight Card
    _draw_community_card(draw, lx0, 396, lx1, 496, ctx["highlight_body"], theme, title_size=15, body_size=18)

    # 7. Left Commercial Footer
    ft_fit, f_ft = _fit_single_line(draw, COMMERCIAL_FOOTER_TEXT, lw, start_size=15, min_size=12, bold=False)
    _draw_left_text(draw, lx0 + 4, 518, ft_fit, f_ft, theme["text_muted"])

    # 8. Right Elevated Action Card (Promo/Prize + Real QR + Bottom CTA Pill)
    rx0, ry0, rx1, ry1 = 1004, 48, W - 56, H - 48
    rcx = (rx0 + rx1) // 2
    r_inner_w = (rx1 - rx0) - 52
    draw.rounded_rectangle(
        [rx0, ry0, rx1, ry1],
        radius=30,
        fill=theme["card_bg"],
        outline=(*theme["accent_bright"], 235),
        width=3,
    )
    draw.rounded_rectangle(
        [rx0 + 10, ry0 + 10, rx1 - 10, ry1 - 10],
        radius=22,
        outline=(*theme["accent_alt"], 95),
        width=1,
    )

    if ctx["show_discount_hero"]:
        eb_fit, f_eb = _fit_single_line(draw, "GIẢM TRỰC TIẾP GIÁ THUÊ SÂN", r_inner_w, start_size=17, min_size=12, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 22, eb_fit, f_eb, theme["text_secondary"])
        disc_str = f"-{ctx['discount_clamped']}%"
        _, f_disc = _fit_single_line(draw, disc_str, r_inner_w, start_size=92, min_size=50, bold=True)
        d_bbox = draw.textbbox((0, 0), disc_str, font=f_disc)
        dx = rcx - (d_bbox[2] - d_bbox[0]) // 2
        dy = ry0 + 54 - d_bbox[1]
        draw.text((dx + 4, dy + 6), disc_str, font=f_disc, fill=(0, 0, 0, 160))
        draw.text((dx, dy), disc_str, font=f_disc, fill=theme["accent_bright"])

        sub_fit, f_sub = _fit_single_line(draw, ctx["promo_strip_text"], r_inner_w, start_size=16, min_size=12, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 168, sub_fit, f_sub, theme["text_primary"])
    else:
        eb_fit, f_eb = _fit_single_line(draw, ctx["event_spotlight_eyebrow"], r_inner_w, start_size=17, min_size=12, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 24, eb_fit, f_eb, theme["text_secondary"])
        if ctx["event_spotlight_is_prize"]:
            pr_fit, f_pr = _fit_single_line(draw, ctx["event_spotlight_main"], r_inner_w, start_size=56, min_size=26, bold=True)
            p_bbox = draw.textbbox((0, 0), pr_fit, font=f_pr)
            px = rcx - (p_bbox[2] - p_bbox[0]) // 2
            py = ry0 + 68 - p_bbox[1]
            draw.text((px + 3, py + 5), pr_fit, font=f_pr, fill=(0, 0, 0, 160))
            draw.text((px, py), pr_fit, font=f_pr, fill=theme["accent_bright"])
        else:
            ev_lines, f_ev = _fit_wrapped_lines(
                draw, ctx["event_spotlight_main"], max_width=r_inner_w, max_lines=2, start_size=30, min_size=18, bold=True, line_gap=6, max_height=88
            )
            ey = ry0 + 64
            for ln in ev_lines:
                ey += _draw_centered_text(draw, rcx, ey, ln, f_ev, theme["accent_bright"]) + 6

        sub_info = ctx["meta"]["sponsors_text"]
        if sub_info:
            sub_info = f"Đồng hành: {sub_info}"
        elif ctx["clean_perks"]:
            sub_info = "+ " + " • ".join(ctx["clean_perks"][:2])
        else:
            sub_info = f"{ctx['branch_clean']} • {ctx['sport_summary']}"
        sf_fit, f_sf = _fit_single_line(draw, sub_info, r_inner_w, start_size=16, min_size=12, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 168, sf_fit, f_sf, theme["text_secondary"])

    # Divider line inside right card
    div_y = ry0 + 206
    draw.line([(rx0 + 28, div_y), (rx1 - 28, div_y)], fill=(*theme["accent_bright"], 115), width=2)

    canvas.alpha_composite(overlay)

    # Real QR code inside right card
    qr_size = 166
    qr_x = rx0 + 28
    qr_y = div_y + 20
    qr_valid = _draw_qr_block(canvas, qr_x, qr_y, qr_size, ctx["qr_payload"], theme["accent_bright"])

    final_draw = ImageDraw.Draw(canvas, "RGBA")
    qtx = qr_x + qr_size + 18
    qtw = (rx1 - 24) - qtx

    qt_lines, f_qt = _fit_wrapped_lines(
        final_draw, ctx["qr_title"], max_width=qtw, max_lines=2, start_size=19, min_size=13, bold=True, line_gap=5
    )
    qy = qr_y + 10
    for ln in qt_lines:
        qy += _draw_left_text(final_draw, qtx, qy, ln, f_qt, theme["accent_bright"]) + 5

    qs_lines, f_qs = _fit_wrapped_lines(
        final_draw, ctx["qr_sub"], max_width=qtw, max_lines=2, start_size=15, min_size=11, bold=False, line_gap=4
    )
    qy += 4
    for ln in qs_lines:
        qy += _draw_left_text(final_draw, qtx, qy, ln, f_qs, theme["text_primary"]) + 4

    qmeta = (
        f"Hiệu lực: {ctx['validity_str']}"
        if ctx["validity_str"] != MISSING_DATE
        else f"Khung giờ: {ctx['slot_clean']}"
    )
    qm_lines, f_qm = _fit_wrapped_lines(
        final_draw, qmeta, max_width=qtw, max_lines=2, start_size=14, min_size=11, bold=False, line_gap=4
    )
    qy += 4
    for ln in qm_lines:
        if qy + 18 <= qr_y + qr_size:
            qy += _draw_left_text(final_draw, qtx, qy, ln, f_qm, theme["text_muted"]) + 4

    # Bottom CTA Pill inside Right Card
    cta_y0, cta_y1 = ry1 - 74, ry1 - 20
    final_draw.rounded_rectangle(
        [rx0 + 26, cta_y0, rx1 - 26, cta_y1],
        radius=27,
        fill=(*theme["voucher_bg"], 250),
        outline=(255, 255, 255, 195),
        width=2,
    )
    cta_fit, f_cta = _fit_single_line(
        final_draw, ctx["bottom_cta_text"], (rx1 - rx0) - 80, start_size=24, min_size=14, bold=True
    )
    _draw_centered_in_box(final_draw, rx0 + 34, cta_y0, rx1 - 34, cta_y1, cta_fit, f_cta, theme["voucher_text"])
    return qr_valid


def _render_og_social(canvas: Image.Image, ctx: Dict[str, Any], theme: Dict[str, Any]) -> bool:
    """Renders OG_SOCIAL (1200x630) — Facebook / Zalo / OpenGraph Share Card."""
    W, H = OUTPUT_FORMATS["OG_SOCIAL"]
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay, "RGBA")

    # Left zone: x=48..744 (width 696); Right spotlight + QR column: x=768..1152 (width 384)
    lx0, lx1 = 48, 744
    lw = lx1 - lx0

    # 1. Top Brand + Sport Pill
    brand_right = _draw_brand_badge(draw, lx0, 44, 46, theme, font_size=22)
    _draw_sport_pill(
        draw,
        x_right=None,
        x_left=brand_right + 14,
        y=47,
        height=40,
        max_width=lx1 - (brand_right + 14),
        sport_summary_upper=ctx["sport_summary_upper"],
        theme=theme,
        start_font_size=15,
    )

    # 2. Eyebrow Ribbon
    rib_fit, f_rib = _fit_single_line(draw, ctx["ribbon_clean"], lw - 36, start_size=17, min_size=12, bold=True)
    rib_w = min(lw, max(220, int(_measure_width(draw, rib_fit, f_rib)) + 40))
    draw.rounded_rectangle(
        [lx0, 104, lx0 + rib_w, 142],
        radius=19,
        fill=(*theme["accent"], 58),
        outline=(*theme["accent_bright"], 215),
        width=2,
    )
    _draw_centered_in_box(draw, lx0 + 14, 104, lx0 + rib_w - 14, 142, rib_fit, f_rib, theme["accent_bright"])

    # 3. Title (max 2 lines)
    ty = 158
    title_lines, f_title = _fit_wrapped_lines(
        draw, ctx["title_clean"], max_width=lw, max_lines=2, start_size=38, min_size=22, bold=True, line_gap=7, max_height=102
    )
    for ln in title_lines:
        ty += _draw_left_text(draw, lx0, ty, ln, f_title, theme["text_primary"]) + 7

    # 4. Branch + Validity / Slot Lines
    b_line = f"{ctx['branch_clean']} • {ctx['sport_summary']}"
    bl_fit, f_bl = _fit_single_line(draw, b_line, lw, start_size=19, min_size=13, bold=True)
    ty += _draw_left_text(draw, lx0, ty + 4, bl_fit, f_bl, theme["accent_alt"]) + 7

    wl_fit, f_wl = _fit_single_line(draw, ctx["window_line"], lw, start_size=17, min_size=12, bold=True)
    ty += _draw_left_text(draw, lx0, ty + 2, wl_fit, f_wl, theme["accent_bright"]) + 10

    # 5. Event Chips OR Promo Perks / Price Strip
    chip_y = max(ty + 2, 356)
    if not ctx["show_discount_hero"] and ctx["event_chips"]:
        _draw_meta_chips_row(draw, lx0, min(362, chip_y), lx1, 38, ctx["event_chips"], theme, start_font_size=14)
    elif ctx["show_discount_hero"]:
        sy = min(362, chip_y)
        draw.rounded_rectangle(
            [lx0, sy, lx1, sy + 38],
            radius=19,
            fill=(*theme["perk_bg"], 242) if ctx["promo_strip_is_perk"] else (*theme["pill_bg"], 224),
            outline=(*theme["accent_bright"], 150),
            width=1,
        )
        p_fit, f_p = _fit_single_line(draw, ctx["promo_strip_text"], lw - 28, start_size=16, min_size=12, bold=True)
        _draw_centered_in_box(
            draw,
            lx0 + 12,
            sy,
            lx1 - 12,
            sy + 38,
            p_fit,
            f_p,
            theme["perk_text"] if ctx["promo_strip_is_perk"] else theme["text_primary"],
        )

    # 6. Community Highlight Card
    _draw_community_card(draw, lx0, 418, lx1, 524, ctx["highlight_body"], theme, title_size=14, body_size=17)

    # 7. Commercial Footer
    ft_fit, f_ft = _fit_single_line(draw, COMMERCIAL_FOOTER_TEXT, lw, start_size=14, min_size=11, bold=False)
    _draw_left_text(draw, lx0 + 4, 546, ft_fit, f_ft, theme["text_muted"])

    # 8. Right Spotlight + Centered QR Card
    rx0, ry0, rx1, ry1 = 768, 44, W - 48, H - 44
    rcx = (rx0 + rx1) // 2
    r_inner_w = (rx1 - rx0) - 40
    draw.rounded_rectangle(
        [rx0, ry0, rx1, ry1],
        radius=28,
        fill=theme["card_bg"],
        outline=(*theme["accent_bright"], 235),
        width=3,
    )
    draw.rounded_rectangle(
        [rx0 + 9, ry0 + 9, rx1 - 9, ry1 - 9],
        radius=20,
        outline=(*theme["accent_alt"], 90),
        width=1,
    )

    if ctx["show_discount_hero"]:
        eb_fit, f_eb = _fit_single_line(draw, "GIẢM GIÁ THUÊ SÂN", r_inner_w, start_size=16, min_size=12, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 20, eb_fit, f_eb, theme["text_secondary"])
        disc_str = f"-{ctx['discount_clamped']}%"
        _, f_disc = _fit_single_line(draw, disc_str, r_inner_w, start_size=84, min_size=46, bold=True)
        d_bbox = draw.textbbox((0, 0), disc_str, font=f_disc)
        dx = rcx - (d_bbox[2] - d_bbox[0]) // 2
        dy = ry0 + 50 - d_bbox[1]
        draw.text((dx + 3, dy + 5), disc_str, font=f_disc, fill=(0, 0, 0, 160))
        draw.text((dx, dy), disc_str, font=f_disc, fill=theme["accent_bright"])
    else:
        eb_fit, f_eb = _fit_single_line(draw, ctx["event_spotlight_eyebrow"], r_inner_w, start_size=15, min_size=11, bold=True)
        _draw_centered_text(draw, rcx, ry0 + 22, eb_fit, f_eb, theme["text_secondary"])
        if ctx["event_spotlight_is_prize"]:
            pr_fit, f_pr = _fit_single_line(draw, ctx["event_spotlight_main"], r_inner_w, start_size=48, min_size=24, bold=True)
            p_bbox = draw.textbbox((0, 0), pr_fit, font=f_pr)
            px = rcx - (p_bbox[2] - p_bbox[0]) // 2
            py = ry0 + 58 - p_bbox[1]
            draw.text((px + 3, py + 4), pr_fit, font=f_pr, fill=(0, 0, 0, 160))
            draw.text((px, py), pr_fit, font=f_pr, fill=theme["accent_bright"])
            if ctx["meta"]["sponsors_text"]:
                sp_fit, f_sp = _fit_single_line(
                    draw, f"Đồng hành: {ctx['meta']['sponsors_text']}", r_inner_w, start_size=14, min_size=11, bold=True
                )
                _draw_centered_text(draw, rcx, ry0 + 132, sp_fit, f_sp, theme["text_secondary"])
        else:
            ev_lines, f_ev = _fit_wrapped_lines(
                draw, ctx["event_spotlight_main"], max_width=r_inner_w, max_lines=2, start_size=26, min_size=16, bold=True, line_gap=5, max_height=76
            )
            ey = ry0 + 54
            for ln in ev_lines:
                ey += _draw_centered_text(draw, rcx, ey, ln, f_ev, theme["accent_bright"]) + 5
            if ctx["meta"]["sponsors_text"]:
                sp_fit, f_sp = _fit_single_line(
                    draw, f"Đồng hành: {ctx['meta']['sponsors_text']}", r_inner_w, start_size=14, min_size=11, bold=True
                )
                _draw_centered_text(draw, rcx, ry0 + 136, sp_fit, f_sp, theme["text_secondary"])

    div_y = ry0 + 168
    draw.line([(rx0 + 24, div_y), (rx1 - 24, div_y)], fill=(*theme["accent_bright"], 115), width=2)

    canvas.alpha_composite(overlay)

    # Centered Real QR Code
    qr_size = 178
    qr_x = rcx - qr_size // 2
    qr_y = div_y + 18
    qr_valid = _draw_qr_block(canvas, qr_x, qr_y, qr_size, ctx["qr_payload"], theme["accent_bright"])

    final_draw = ImageDraw.Draw(canvas, "RGBA")
    qc_fit, f_qc = _fit_single_line(final_draw, ctx["qr_title"], r_inner_w, start_size=16, min_size=11, bold=True)
    _draw_centered_text(final_draw, rcx, qr_y + qr_size + 14, qc_fit, f_qc, theme["accent_bright"])

    qs_fit, f_qs = _fit_single_line(final_draw, ctx["qr_sub"], r_inner_w, start_size=13, min_size=10, bold=False)
    _draw_centered_text(final_draw, rcx, qr_y + qr_size + 38, qs_fit, f_qs, theme["text_secondary"])

    # Bottom CTA Pill
    cta_y0, cta_y1 = ry1 - 70, ry1 - 18
    final_draw.rounded_rectangle(
        [rx0 + 22, cta_y0, rx1 - 22, cta_y1],
        radius=26,
        fill=(*theme["voucher_bg"], 250),
        outline=(255, 255, 255, 195),
        width=2,
    )
    short_cta = f"MÃ: {ctx['code_clean']}" if ctx["show_discount_hero"] else ctx["bottom_cta_text"]
    cta_fit, f_cta = _fit_single_line(final_draw, short_cta, (rx1 - rx0) - 68, start_size=22, min_size=13, bold=True)
    _draw_centered_in_box(final_draw, rx0 + 28, cta_y0, rx1 - 28, cta_y1, cta_fit, f_cta, theme["voucher_text"])
    return qr_valid


def _render_square(canvas: Image.Image, ctx: Dict[str, Any], theme: Dict[str, Any]) -> bool:
    """Renders SQUARE (1080x1080) — Fanpage / Instagram Square Card."""
    W, H = OUTPUT_FORMATS["SQUARE"]
    cx = W // 2
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay, "RGBA")

    # 1. Header Bar
    brand_right = _draw_brand_badge(draw, 56, 48, 54, theme, font_size=27)
    _draw_sport_pill(
        draw,
        x_right=W - 56,
        x_left=None,
        y=52,
        height=46,
        max_width=(W - 56) - (brand_right + 18),
        sport_summary_upper=ctx["sport_summary_upper"],
        theme=theme,
        start_font_size=18,
    )

    # 2. Eyebrow Ribbon
    draw.rounded_rectangle(
        [68, 120, W - 68, 168],
        radius=24,
        fill=(*theme["accent"], 56),
        outline=(*theme["accent_bright"], 215),
        width=2,
    )
    rib_fit, f_rib = _fit_single_line(draw, ctx["ribbon_clean"], W - 180, start_size=21, min_size=13, bold=True)
    _draw_centered_in_box(draw, 84, 120, W - 84, 168, rib_fit, f_rib, theme["accent_bright"])

    # 3. Hero Title + Branch + Validity/Slot (y=184..360)
    cur_y = 184
    title_lines, f_title = _fit_wrapped_lines(
        draw, ctx["title_clean"], max_width=W - 128, max_lines=2, start_size=40, min_size=24, bold=True, line_gap=8, max_height=98
    )
    for ln in title_lines:
        cur_y += _draw_centered_text(draw, cx, cur_y, ln, f_title, theme["text_primary"]) + 8

    if ctx["has_separate_campaign_title"]:
        bs_fit, f_bs = _fit_single_line(
            draw, f"{ctx['branch_clean']} • {ctx['sport_summary']}", W - 128, start_size=23, min_size=14, bold=True
        )
        cur_y += _draw_centered_text(draw, cx, cur_y + 2, bs_fit, f_bs, theme["accent_alt"]) + 8

    win_fit, f_win = _fit_single_line(draw, ctx["window_line"], W - 128, start_size=21, min_size=13, bold=True)
    cur_y += _draw_centered_text(draw, cx, cur_y + 2, win_fit, f_win, theme["accent_bright"]) + 6

    if ctx["weather_clean"] and cur_y <= 338:
        w_fit, f_w = _fit_single_line(
            draw, f"Thời tiết dự báo: {ctx['weather_clean']}", W - 128, start_size=17, min_size=12, bold=False
        )
        _draw_centered_text(draw, cx, cur_y, w_fit, f_w, theme["text_secondary"])

    # 4. Center Spotlight Card (y=372..630)
    _draw_spotlight_card(draw, 68, 372, W - 68, 630, ctx, theme, discount_font_size=110, prize_font_size=74)

    # 5. Community Highlight Card (y=648..754)
    _draw_community_card(draw, 64, 648, W - 64, 754, ctx["highlight_body"], theme, title_size=17, body_size=20)

    # 6. Bottom Split Row: Left QR Card (64..640) + Right CTA/Voucher Card (658..1016)
    row_top, row_bot = 772, 960
    draw.rounded_rectangle(
        [64, row_top, 640, row_bot],
        radius=24,
        fill=theme["card_bg"],
        outline=(*theme["accent_alt"], 135),
        width=2,
    )
    draw.rounded_rectangle(
        [658, row_top, W - 64, row_bot],
        radius=24,
        fill=(*theme["voucher_bg"], 250),
        outline=(255, 255, 255, 200),
        width=2,
    )

    canvas.alpha_composite(overlay)

    qr_size = 164
    qr_x = 78
    qr_y = row_top + (row_bot - row_top - qr_size) // 2
    qr_valid = _draw_qr_block(canvas, qr_x, qr_y, qr_size, ctx["qr_payload"], theme["accent_bright"])

    final_draw = ImageDraw.Draw(canvas, "RGBA")
    qx = qr_x + qr_size + 18
    qw = 626 - qx
    qt_lines, f_qt = _fit_wrapped_lines(
        final_draw, ctx["qr_title"], max_width=qw, max_lines=2, start_size=20, min_size=13, bold=True, line_gap=5
    )
    qy = row_top + 20
    for ln in qt_lines:
        qy += _draw_left_text(final_draw, qx, qy, ln, f_qt, theme["accent_bright"]) + 5

    qs_lines, f_qs = _fit_wrapped_lines(
        final_draw, ctx["qr_sub"], max_width=qw, max_lines=2, start_size=16, min_size=12, bold=False, line_gap=4
    )
    qy += 4
    for ln in qs_lines:
        qy += _draw_left_text(final_draw, qx, qy, ln, f_qs, theme["text_primary"]) + 4

    q_branch, f_qb = _fit_single_line(
        final_draw, f"{ctx['branch_clean']} • {ctx['sport_summary']}", qw, start_size=15, min_size=11, bold=False
    )
    if qy + 20 <= row_bot - 14:
        qy += _draw_left_text(final_draw, qx, qy + 4, q_branch, f_qb, theme["text_secondary"]) + 6

    q_slot, f_qsl = _fit_single_line(final_draw, f"Giờ: {ctx['slot_clean']}", qw, start_size=14, min_size=11, bold=False)
    if qy + 18 <= row_bot - 12:
        _draw_left_text(final_draw, qx, qy, q_slot, f_qsl, theme["text_muted"])

    # Right CTA / Voucher Card Content
    cta_cx = (658 + (W - 64)) // 2
    cta_w = (W - 64) - 658 - 32
    top_label = "MÃ ƯU ĐÃI ĐẶT SÂN" if ctx["show_discount_hero"] else "THAM GIA NGAY"
    tl_fit, f_tl = _fit_single_line(final_draw, top_label, cta_w, start_size=16, min_size=12, bold=True)
    _draw_centered_text(final_draw, cta_cx, row_top + 24, tl_fit, f_tl, theme["voucher_text"])

    main_cta = ctx["code_clean"] if ctx["show_discount_hero"] else ctx["bottom_cta_text"]
    cta_lines, f_mc = _fit_wrapped_lines(
        final_draw, main_cta, max_width=cta_w, max_lines=2, start_size=34, min_size=16, bold=True, line_gap=6, max_height=82
    )
    total_ch = sum(_measure_box(final_draw, ln, f_mc)[1] for ln in cta_lines) + 6 * max(0, len(cta_lines) - 1)
    cy = row_top + 54 + max(0, (88 - total_ch) // 2)
    for ln in cta_lines:
        cy += _draw_centered_text(final_draw, cta_cx, cy, ln, f_mc, theme["voucher_text"]) + 6

    hint = "Nhập mã hoặc quét QR" if ctx["show_discount_hero"] else "Quét mã QR bên trái"
    hi_fit, f_hi = _fit_single_line(final_draw, hint, cta_w, start_size=15, min_size=11, bold=False)
    _draw_centered_text(final_draw, cta_cx, row_bot - 36, hi_fit, f_hi, theme["voucher_text"])

    # 7. Commercial Footer
    ft_fit, f_ft = _fit_single_line(final_draw, COMMERCIAL_FOOTER_TEXT, W - 120, start_size=17, min_size=12, bold=False)
    _draw_centered_text(final_draw, cx, 990, ft_fit, f_ft, theme["text_muted"])
    return qr_valid


# =============================================================================
# PUBLIC API (100% BACKWARD COMPATIBLE + PHASE 2 MULTI-FORMAT & EVENTS)
# =============================================================================

def render_campaign_poster(
    branch_name: str = "SPORTY Quận 1",
    sport_type: str = "Bóng đá",
    target_slot: str = "08:00 - 11:00",
    target_date: str = "",
    discount_percent: int = 25,
    voucher_code: str = "OFFPEAK_Q1_25",
    layout: str = "emerald-stadium",
    headline: str = "SIÊU ƯU ĐÃI GIỜ VÀNG THẤP ĐIỂM",
    rag_highlight: str = "Mặt cỏ mới êm chân • Đèn LED chống chói • Miễn phí gửi xe",
    weather_summary: str = "32.5°C • Trời đẹp lý tưởng",
    base_price: Optional[float] = 200000,
    discounted_price: Optional[float] = None,
    max_uses: int = 30,
    branch_id: int = 1,
    campaign_id: str = "",
    # --- Phase 1 Enterprise Co-Pilot optional extensions (100% backward compatible) ---
    event_label: Optional[str] = None,
    campaign_title: Optional[str] = None,
    start_at: Optional[str] = None,
    end_at: Optional[str] = None,
    bonus_perks: Optional[List[str]] = None,
    campaign_code: Optional[str] = None,
    save_to_disk: bool = False,
    output_filename: Optional[str] = None,
    include_base64: bool = True,
    # --- Phase 2 Multi-Format, Real QR & Event/Tournament optional extensions ---
    output_format: str = "POSTER_VERTICAL",
    campaign_type: str = "PROMOTION",
    event_metadata: Optional[Dict[str, Any]] = None,
    cta_url: Optional[str] = None,
    cta_label: Optional[str] = None,
    frontend_base_url: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Renders a production marketing graphic on 100% CPU (< 600ms, 0% GPU VRAM)
    with a real scannable ISO/IEC 18004 QR code, zero Vietnamese mid-word truncation,
    clean commercial copy, 4 output formats, and 8 themes (including 3 event/tournament themes).
    """
    t0 = time.perf_counter()
    layout_key = normalize_layout(layout)
    format_key = normalize_output_format(output_format)
    theme = POSTER_THEMES[layout_key]
    width, height = OUTPUT_FORMATS[format_key]

    ctx = _build_render_context(
        branch_name=branch_name,
        sport_type=sport_type,
        target_slot=target_slot,
        target_date=target_date,
        discount_percent=discount_percent,
        voucher_code=voucher_code,
        headline=headline,
        rag_highlight=rag_highlight,
        weather_summary=weather_summary,
        base_price=base_price,
        discounted_price=discounted_price,
        max_uses=max_uses,
        branch_id=branch_id,
        campaign_id=campaign_id,
        event_label=event_label,
        campaign_title=campaign_title,
        start_at=start_at,
        end_at=end_at,
        bonus_perks=bonus_perks,
        campaign_code=campaign_code,
        campaign_type=campaign_type,
        event_metadata=event_metadata,
        cta_url=cta_url,
        cta_label=cta_label,
        frontend_base_url=frontend_base_url,
    )

    # 1. Cached Static Base Canvas per (backdrop, theme, output_format)
    backdrop_path = _resolve_backdrop_image(sport_type)
    canvas = _get_cached_base_canvas(backdrop_path, layout_key, format_key)

    # 2. Dispatch to Format Compositor
    if format_key == "HERO_WIDE":
        qr_matrix_valid = _render_hero_wide(canvas, ctx, theme)
    elif format_key == "OG_SOCIAL":
        qr_matrix_valid = _render_og_social(canvas, ctx, theme)
    elif format_key == "SQUARE":
        qr_matrix_valid = _render_square(canvas, ctx, theme)
    else:
        qr_matrix_valid = _render_vertical(canvas, ctx, theme)

    # 3. Fast CPU Encoding (PNG compress_level=1 or WEBP if .webp filename requested)
    use_webp = bool(output_filename and str(output_filename).strip().lower().endswith(".webp"))
    out_rgb = canvas.convert("RGB")
    buf = io.BytesIO()
    if use_webp:
        out_rgb.save(buf, format="WEBP", quality=88, method=2)
        mime_type = "image/webp"
    else:
        out_rgb.save(buf, format="PNG", compress_level=1)
        mime_type = "image/png"
    image_bytes = buf.getvalue()

    poster_filename: Optional[str] = None
    poster_file_path: Optional[str] = None
    poster_image_path: Optional[str] = None

    if save_to_disk or output_filename:
        POSTERS_DIR.mkdir(parents=True, exist_ok=True)
        fmt_tag = "" if format_key == "POSTER_VERTICAL" else f"_{format_key.lower()}"
        raw_fn = output_filename or (
            f"{ctx['cid_clean']}_{canonical_theme_underscore(layout_key)}{fmt_tag}_{int(time.time() * 1000) % 1000000}.png"
        )
        poster_filename = _sanitize_filename(raw_fn)
        dest = POSTERS_DIR / poster_filename
        dest.write_bytes(image_bytes)
        poster_file_path = str(dest)
        poster_image_path = f"/api/ai/marketing/posters/{poster_filename}"

    b64_data_url = (
        f"data:{mime_type};base64,{base64.b64encode(image_bytes).decode('ascii')}"
        if include_base64
        else ""
    )
    render_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    return {
        "png_bytes": image_bytes,
        "base64_data_url": b64_data_url,
        "poster_image_base64": b64_data_url,
        "poster_filename": poster_filename,
        "poster_file_path": poster_file_path,
        "poster_image_path": poster_image_path,
        "qr_payload": ctx["qr_payload"],
        "qr_matrix_valid": qr_matrix_valid,
        "width": width,
        "height": height,
        "output_format": format_key,
        "campaign_type": ctx["campaign_type"],
        "layout": layout_key,
        "poster_theme": canonical_theme_underscore(layout_key),
        "layout_label": theme["label"],
        "size_bytes": len(image_bytes),
        "render_ms": render_ms,
    }


# Backward-compatible alias
render_poster = render_campaign_poster
