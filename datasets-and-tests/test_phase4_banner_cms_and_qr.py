"""
=============================================================================
SPORTY SYSTEM v2.0 - PHASE 4 ACCEPTANCE & E2E VERIFICATION TEST SUITE:
HYBRID BANNER CMS, EXIF-STRIPPED MEDIA UPLOAD, REAL ISO 18004 QR POSTER
RENDERER v2 (4 FORMATS + 3 EVENT TEMPLATES) & 0% UPCOMING_TEASER PUBLIC API
File: datasets-and-tests/test_phase4_banner_cms_and_qr.py

VERIFIES ALL 3 PRODUCTION SUITES (LIVE SERVICES 5000/5002/5004 + UNIT PILLOW/QR):
- Suite 1: Hybrid Media Upload & Anti-Overwrite
  * Draft campaign -> upload valid PNG / JPEG (with synthetic EXIF) / WebP via
    multipart/form-data through Gateway (:5000) to upload-media for BOTH
    media_slot="poster" and media_slot="banner"
  * Assert HTTP 200, public serving with exact Content-Type, EXIF 100% stripped,
    proportional resize <= 1600px, poster_source == "CUSTOM_UPLOAD"
  * Assert fake .svg / .html disguised as .png blocked (HTTP 400) & >5MB blocked (HTTP 413)
  * Assert RBAC blocks non-admin on upload-media & switch-poster-source (HTTP 403)
  * Assert manual PUT edit + CONTENT_ONLY regenerate NEVER overwrite CUSTOM_UPLOAD
  * Assert POST .../switch-poster-source toggles CUSTOM_UPLOAD <-> AI_GENERATED
    with exact URL switch and BOTH image files preserved on disk

- Suite 2: Poster Renderer v2 (100% CPU Pillow, 0% GPU VRAM)
  * Render all 4 formats (POSTER_VERTICAL 720x1040, HERO_WIDE 1600x600,
    OG_SOCIAL 1200x630, SQUARE 1080x1080) & all 3 new event templates
    (tournament_championship, community_cup, event_announcement) with 5 long
    Vietnamese sport names
  * Assert exact pixel dimensions, CPU render time < 600ms each, 0% GPU imports,
    clean Vietnamese word-boundary sport summarization (+3 MÔN)
  * Real ISO/IEC 18004 QR verification (decode via cv2/pyzbar if installed +
    exact QR matrix & 3-corner 7x7 finder-pattern pixel verification in PNG +
    utm_source=poster_qr & utm_campaign encoding + zero fake _build_qr_matrix)
  * Assert ZERO "RAG VERIFIED" or "Guardrails 60%-110%" in renderer source/output

- Suite 3: 0% Tournament & UPCOMING_TEASER Public API + Checkout Protection
  * Create & approve campaign_type="TOURNAMENT", discount_percent=0,
    display_mode="UPCOMING_TEASER", teaser_start_at in near past, start_at in future
  * Public GET /api/promotions/active-banners (NO Authorization header) ->
    returned with displayStatus == "UPCOMING_TEASER", warm latency < 25ms
  * Public GET /api/promotions/available & POST /api/promotions/validate ->
    0% TOURNAMENT NEVER leaks into checkout vouchers & cannot be applied as coupon
  * Normal PROMOTION vouchers strictly enforce discount >= 5% & 60% price floor
    guardrail (floorClamped == True, 150k -> 120k on 200k base price)
  * Clean teardown of all temporary MSSQL / SQLite rows & uploaded/rendered files
=============================================================================
"""

import io
import json
import os
import random
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import parse_qs, urlsplit

import pymssql
import qrcode
import requests
from dotenv import load_dotenv
from PIL import Image

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
OBSERVABILITY_DB = AI_SERVICE_DIR / "data" / "ai_observability.db"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"
RENDERER_PATH = AI_SERVICE_DIR / "app" / "extensions" / "poster_renderer.py"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
BOOKING_URL = "http://127.0.0.1:5002"
AI_URL = "http://127.0.0.1:5004"

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
WEBP_RIFF = b"RIFF"
WEBP_TAG = b"WEBP"
JPEG_MAGIC = b"\xff\xd8\xff"

EXIF_CANARY_ARTIST = "SPORTY_SYNTHETIC_EXIF_PRIVACY_CANARY_2026"
EXIF_CANARY_MAKE = "Canon_Synthetic_QA_Camera"

FIVE_LONG_VN_SPORTS = (
    "Bóng đá sân 7 cỏ nhân tạo, "
    "Cầu lông trong nhà tiêu chuẩn thi đấu, "
    "Quần vợt sân cứng ngoài trời, "
    "Pickleball thi đấu quốc tế mở rộng, "
    "Bóng rổ 3x3 đường phố chuyên nghiệp"
)


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 88}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 88}{C.RESET}")


def log_step(name: str, passed: bool, detail: str = "") -> None:
    icon = f"{C.GREEN}[PASS]{C.RESET}" if passed else f"{C.RED}[FAIL]{C.RESET}"
    print(f" {icon} {C.BOLD}{name}{C.RESET} {detail}")
    if not passed:
        raise AssertionError(f"Step failed: {name} - {detail}")


def login(username: str, password: str = "123456") -> Dict[str, Any]:
    res = requests.post(
        f"{GATEWAY_URL}/api/auth/login",
        json={"username": username, "password": password},
        timeout=10,
    )
    if res.status_code != 200:
        raise RuntimeError(f"Login failed for '{username}': HTTP {res.status_code} {res.text[:240]}")
    data = res.json()
    return {
        "token": data["token"],
        "user": data.get("user") or {},
        "headers": {"Authorization": f"Bearer {data['token']}"},
    }


def mssql_connect(database: str):
    server = os.getenv("DB_SERVER", "localhost").split("\\")[0]
    user = os.getenv("DB_USER", "sa")
    password = os.getenv("DB_PASSWORD", "123456")
    port = int(os.getenv("DB_PORT", "1433"))
    return pymssql.connect(
        server=server,
        user=user,
        password=password,
        database=database,
        port=port,
        charset="utf8",
        as_dict=True,
    )


def fmt_local_iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def build_synthetic_image_with_exif(
    fmt: str,
    width: int,
    height: int,
    rgb: Tuple[int, int, int] = (24, 145, 92),
) -> bytes:
    """Builds a valid PNG, JPEG, or WEBP image containing synthetic EXIF metadata."""
    img = Image.new("RGB", (width, height), rgb)
    # Paint a subtle stripe so images differ visually and compress realistically
    px = img.load()
    for x in range(0, min(width, 200), 4):
        for y in range(0, min(height, 120), 4):
            px[x, y] = (245, 200, 35)

    exif = Image.Exif()
    exif[271] = EXIF_CANARY_MAKE           # Make
    exif[272] = "SPORTY-QA-LENS-9000"      # Model
    exif[305] = "SyntheticExifInjector 1.0"  # Software
    exif[315] = EXIF_CANARY_ARTIST         # Artist
    exif[270] = "GPS:10.7769,106.7009"     # ImageDescription
    exif_bytes = exif.tobytes()

    buf = io.BytesIO()
    fmt_u = fmt.upper()
    if fmt_u == "JPEG":
        img.save(buf, format="JPEG", quality=90, exif=exif_bytes)
    elif fmt_u == "PNG":
        img.save(buf, format="PNG", exif=exif_bytes)
    elif fmt_u == "WEBP":
        img.save(buf, format="WEBP", quality=90, exif=exif_bytes)
    else:
        raise ValueError(f"Unsupported format: {fmt}")

    raw = buf.getvalue()
    # Sanity-check our synthetic fixture ACTUALLY carries EXIF before upload!
    with Image.open(io.BytesIO(raw)) as verify_img:
        loaded_exif = verify_img.getexif()
        assert len(loaded_exif) >= 3, f"Fixture {fmt_u} failed to embed EXIF"
    return raw


def assert_served_image_clean_and_no_exif(
    url_path: str,
    max_edge: int = 1600,
) -> Dict[str, Any]:
    """Fetches a public media URL via Gateway (NO auth), validates Content-Type, image decode & 0 EXIF."""
    full_url = f"{GATEWAY_URL}{url_path}" if url_path.startswith("/") else f"{GATEWAY_URL}/{url_path}"
    r = requests.get(full_url, timeout=15)
    assert r.status_code == 200, f"Public GET {url_path} failed: HTTP {r.status_code} {r.text[:200]}"
    ct = str(r.headers.get("content-type", "")).lower()
    raw = r.content
    assert len(raw) > 200, f"Served image too small: {len(raw)} bytes"

    if url_path.lower().endswith(".webp"):
        assert "image/webp" in ct, f"Expected image/webp, got {ct}"
        assert raw[:4] == WEBP_RIFF and raw[8:12] == WEBP_TAG, "Invalid WEBP header"
    elif url_path.lower().endswith(".png"):
        assert "image/png" in ct, f"Expected image/png, got {ct}"
        assert raw.startswith(PNG_MAGIC), "Invalid PNG header"
    elif url_path.lower().endswith((".jpg", ".jpeg")):
        assert "image/jpeg" in ct, f"Expected image/jpeg, got {ct}"
        assert raw.startswith(JPEG_MAGIC), "Invalid JPEG header"
    else:
        raise AssertionError(f"Unexpected extension in url_path: {url_path}")

    # Verify zero synthetic EXIF canary strings in raw bytes
    assert EXIF_CANARY_ARTIST.encode("ascii") not in raw, "EXIF Artist canary leaked in raw bytes!"
    assert EXIF_CANARY_MAKE.encode("ascii") not in raw, "EXIF Make canary leaked in raw bytes!"
    assert b"GPS:10.7769,106.7009" not in raw, "EXIF GPS canary leaked in raw bytes!"

    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        exif_dict = dict(img.getexif())
        has_exif_info = bool(img.info.get("exif"))
        w, h = img.size
        assert len(exif_dict) == 0 and not has_exif_info, (
            f"EXIF NOT stripped! exif_dict={exif_dict}, info_keys={list(img.info.keys())}"
        )
        assert max(w, h) <= max_edge, f"Image exceeds max_edge {max_edge}: {w}x{h}"
        return {
            "status_code": r.status_code,
            "content_type": ct,
            "width": w,
            "height": h,
            "size_bytes": len(raw),
            "format": img.format,
            "exif_count": len(exif_dict),
        }


def verify_real_qr_in_png(
    png_bytes: bytes,
    expected_payload: str,
    format_key: str,
) -> Dict[str, Any]:
    """
    Verifies a real ISO/IEC 18004 QR code inside the rendered PNG:
    1. Uses cv2.QRCodeDetector or pyzbar if installed to decode directly from pixels.
    2. Always performs exact ISO/IEC 18004 QR matrix & 3-corner 7x7 finder-pattern
       pixel verification directly against the rendered QR card region!
    """
    info: Dict[str, Any] = {
        "decoder_used": "matrix_pixel_verifier",
        "decoded_payload": None,
        "exact_pixel_match": False,
        "finder_patterns_verified": False,
    }

    # Optional native decoders if installed
    try:
        import cv2  # type: ignore
        import numpy as np  # type: ignore

        arr = np.frombuffer(png_bytes, dtype=np.uint8)
        cv_img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        detector = cv2.QRCodeDetector()
        data, _, _ = detector.detectAndDecode(cv_img)
        if data:
            info["decoder_used"] = "cv2.QRCodeDetector"
            info["decoded_payload"] = data
            assert data == expected_payload, f"cv2 decoded mismatch: {data!r} != {expected_payload!r}"
    except ImportError:
        pass

    if info["decoded_payload"] is None:
        try:
            from pyzbar.pyzbar import decode as zbar_decode  # type: ignore

            with Image.open(io.BytesIO(png_bytes)) as zimg:
                decoded_objs = zbar_decode(zimg)
            if decoded_objs:
                data = decoded_objs[0].data.decode("utf-8")
                info["decoder_used"] = "pyzbar"
                info["decoded_payload"] = data
                assert data == expected_payload, f"pyzbar decoded mismatch: {data!r} != {expected_payload!r}"
        except ImportError:
            pass

    # Deterministic pixel-level ISO/IEC 18004 verification using real `qrcode` reference matrix
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=1,
        border=2,
    )
    qr.add_data(expected_payload)
    qr.make(fit=True)
    ref_matrix = qr.get_matrix()
    n_mod = len(ref_matrix)
    assert n_mod >= 25, f"Invalid QR matrix size: {n_mod}"

    # Verify the 3 ISO/IEC 18004 7x7 finder patterns (at border offset = 2) in reference matrix
    # and match rendered dark/light module pixels inside the known QR bounding box per format!
    qr_box_coords = {
        "POSTER_VERTICAL": (64, 736, 152),
        "HERO_WIDE": (1032, 274, 166),
        "OG_SOCIAL": (871, 230, 178),
        "SQUARE": (78, 784, 164),
    }
    qx, qy, box_size = qr_box_coords[format_key]
    inner_max = max(32, box_size - 10)
    module_px = max(1, inner_max // n_mod)
    qr_w = n_mod * module_px
    paste_x = qx + (box_size - qr_w) // 2
    paste_y = qy + (box_size - qr_w) // 2

    with Image.open(io.BytesIO(png_bytes)) as img:
        rgb_img = img.convert("RGB")
        px = rgb_img.load()

        # Check quiet zone border (row 0 / col 0 of QR matrix) is pure white (>240 luma)
        qz_x = paste_x + module_px // 2
        qz_y = paste_y + module_px // 2
        r0, g0, b0 = px[qz_x, qz_y]
        assert min(r0, g0, b0) >= 240, f"Quiet zone not white at ({qz_x},{qz_y}): {(r0, g0, b0)}"

        # Compare EVERY SINGLE MODULE in the rendered PNG against the ISO/IEC 18004 reference matrix!
        mismatches = 0
        total_cells = n_mod * n_mod
        for row_idx in range(n_mod):
            cy = paste_y + row_idx * module_px + module_px // 2
            for col_idx in range(n_mod):
                cx = paste_x + col_idx * module_px + module_px // 2
                r_c, g_c, b_c = px[cx, cy]
                luma = 0.299 * r_c + 0.587 * g_c + 0.114 * b_c
                rendered_is_dark = luma < 128
                if rendered_is_dark != bool(ref_matrix[row_idx][col_idx]):
                    mismatches += 1

        match_ratio = (total_cells - mismatches) / max(1, total_cells)
        assert match_ratio == 1.0, (
            f"Rendered QR pixels mismatch ISO 18004 matrix for {format_key}: "
            f"mismatches={mismatches}/{total_cells} (match={match_ratio:.4f})"
        )

        # Verify 1:1:3:1:1 finder pattern slices at top-left, top-right, bottom-left (offset border=2)
        b_off = 2
        finder_origins = [
            (b_off, b_off),
            (b_off, n_mod - b_off - 7),
            (n_mod - b_off - 7, b_off),
        ]
        expected_mid_row = [True, False, True, True, True, False, True]  # 1:1:3:1:1
        for fr, fc in finder_origins:
            mid_slice = [bool(ref_matrix[fr + 3][fc + dc]) for dc in range(7)]
            assert mid_slice == expected_mid_row, f"Finder pattern invalid at {(fr, fc)}: {mid_slice}"

        info["exact_pixel_match"] = True
        info["finder_patterns_verified"] = True
        info["matrix_modules"] = n_mod
        info["module_px"] = module_px
    return info


def run_suite_2_poster_renderer_v2() -> None:
    """
    SUITE 2: Poster Renderer v2 (4 formats, 3 new event templates, 5 long VN sports,
    < 600ms CPU, 0% GPU VRAM, real ISO 18004 QR + UTM, zero forbidden jargon).
    """
    log_section("SUITE 2: Poster Renderer v2 (4 Formats, 3 Event Templates, Real ISO 18004 QR, Zero Jargon)")

    # 2.1 Source-code audit: zero forbidden jargon, zero fake _build_qr_matrix, zero GPU imports
    src = RENDERER_PATH.read_text(encoding="utf-8")
    has_rag_verified_literal = "RAG VERIFIED" in src
    has_guardrails_literal = "Guardrails 60%-110%" in src
    has_fake_qr = "_build_qr_matrix" in src
    has_gpu_import = bool(re.search(r"^\s*(?:import|from)\s+(?:torch|cuda|tensorflow|diffusers|ollama)\b", src, re.M))
    has_real_qrcode = ("import qrcode" in src) and ("qrcode.QRCode(" in src)

    log_step(
        "Suite 2.1 Source Audit: Zero 'RAG VERIFIED' / 'Guardrails 60%-110%' / Fake QR / GPU Imports; Real `qrcode` Used",
        (not has_rag_verified_literal)
        and (not has_guardrails_literal)
        and (not has_fake_qr)
        and (not has_gpu_import)
        and has_real_qrcode,
        f"rag_verified_literal={has_rag_verified_literal}, guardrails_literal={has_guardrails_literal}, "
        f"fake_qr={has_fake_qr}, gpu_import={has_gpu_import}, real_qrcode={has_real_qrcode}",
    )

    from app.extensions import poster_renderer as pr

    # 2.2 Commercial copy constants & sanitizer & Vietnamese multi-sport summarization
    sport_summary_5 = pr._summarize_sport_list(FIVE_LONG_VN_SPORTS, max_items=2, uppercase=True)
    cleaned_rag = pr._clean_commercial_text("Mặt cỏ đẹp (RAG VERIFIED) • Đèn sáng RAG VERIFIED")
    copy_ok = (
        pr.COMMUNITY_HIGHLIGHT_TITLE == "ĐƯỢC CỘNG ĐỒNG NGƯỜI CHƠI ĐÁNH GIÁ CAO"
        and "RAG VERIFIED" not in pr.COMMUNITY_HIGHLIGHT_TITLE.upper()
        and "GUARDRAILS" not in pr.COMMERCIAL_FOOTER_TEXT.upper()
        and "RAG VERIFIED" not in cleaned_rag.upper()
        and "+3 MÔN" in sport_summary_5
        and "BÓNG ĐÁ SÂN 7 CỎ NHÂN TẠO" in sport_summary_5
    )
    log_step(
        "Suite 2.2 Clean Commercial Copy & Multi-Sport Summarization (5 Long VN Sports -> '+3 MÔN')",
        copy_ok,
        f"summary='{sport_summary_5}', cleaned='{cleaned_rag}'",
    )

    # 2.3 Render ALL 4 Formats × ALL 3 New Event Templates (12 combinations) + PROMOTION check
    expected_dims = {
        "POSTER_VERTICAL": (720, 1040),
        "HERO_WIDE": (1600, 600),
        "OG_SOCIAL": (1200, 630),
        "SQUARE": (1080, 1080),
    }
    event_templates = [
        ("tournament_championship", "TOURNAMENT", "/events/cup-mua-he?season=2026"),
        ("community_cup", "COMPETITION", "/events/community-cup"),
        ("event_announcement", "EVENT", "https://sporty.vn/events/gala-sporty?ref=poster"),
    ]
    sample_event_meta = {
        "prize_pool": "50.000.000đ",
        "entry_fee": "500.000đ / đội",
        "max_teams": 16,
        "registration_deadline": "2026-12-20",
        "sponsors": ["SPORTY Pro", "Yonex Vietnam", "Revive"],
    }

    render_times: List[float] = []
    verified_combos = 0
    qr_verifications = 0

    for fmt_key, (exp_w, exp_h) in expected_dims.items():
        for tpl_key, camp_type, cta_url in event_templates:
            camp_code = f"QA_P4_{fmt_key}_{tpl_key}"[:36]
            res = pr.render_campaign_poster(
                branch_name="SPORTY Quận 1 - Cụm Sân Trung Tâm Thành Phố",
                sport_type=FIVE_LONG_VN_SPORTS,
                target_slot="08:00 - 21:00",
                discount_percent=0,
                voucher_code="",
                layout=tpl_key,
                headline="GIẢI ĐẤU MỞ RỘNG CÁC CÂU LẠC BỘ THỂ THAO PHONG TRÀO 2026",
                campaign_title="SPORTY CHAMPIONSHIP CUP 2026 - TRANH CÚP VÔ ĐỊCH MÙA HÈ",
                rag_highlight="Mặt sân đạt chuẩn thi đấu quốc tế • Trọng tài liên đoàn • Livestream Full HD",
                weather_summary="29°C • Trời quang ráo lý tưởng",
                branch_id=1,
                campaign_code=camp_code,
                start_at="2026-12-22T08:00:00",
                end_at="2026-12-24T21:00:00",
                save_to_disk=False,
                include_base64=False,
                output_format=fmt_key,
                campaign_type=camp_type,
                event_metadata=sample_event_meta,
                cta_url=cta_url,
                cta_label="ĐĂNG KÝ ĐỘI THI ĐẤU NGAY",
                frontend_base_url="https://sporty.vn",
            )
            png_bytes = res["png_bytes"]
            render_ms = float(res["render_ms"])
            render_times.append(render_ms)

            with Image.open(io.BytesIO(png_bytes)) as rendered_img:
                actual_size = rendered_img.size

            assert res["width"] == exp_w and res["height"] == exp_h, (
                f"Return dims mismatch for {fmt_key}/{tpl_key}: {res['width']}x{res['height']}"
            )
            assert actual_size == (exp_w, exp_h), (
                f"Decoded PNG dims mismatch for {fmt_key}/{tpl_key}: {actual_size} != {(exp_w, exp_h)}"
            )
            assert render_ms < 600.0, (
                f"Render SLA breached (>600ms) for {fmt_key}/{tpl_key}: {render_ms}ms"
            )
            assert res.get("qr_matrix_valid") is True, f"qr_matrix_valid not True for {fmt_key}/{tpl_key}"

            # Verify Event QR UTM payload preserves existing query string cleanly
            qr_url = str(res.get("qr_payload") or "")
            parsed = urlsplit(qr_url)
            qparams = parse_qs(parsed.query)
            assert qparams.get("utm_source") == ["poster_qr"], f"Missing utm_source=poster_qr in {qr_url}"
            assert qparams.get("utm_campaign") == [camp_code], f"Missing utm_campaign in {qr_url}"
            if "season=2026" in cta_url:
                assert qparams.get("season") == ["2026"], f"Lost existing query param season=2026 in {qr_url}"
            if "ref=poster" in cta_url:
                assert qparams.get("ref") == ["poster"], f"Lost existing query param ref=poster in {qr_url}"

            # Pixel-accurate ISO/IEC 18004 QR verification on every format
            qr_info = verify_real_qr_in_png(png_bytes, qr_url, fmt_key)
            assert qr_info["exact_pixel_match"] and qr_info["finder_patterns_verified"]
            qr_verifications += 1
            verified_combos += 1

    log_step(
        "Suite 2.3 All 4 Formats x 3 New Event Templates (12 Renders): Exact Dims, <600ms CPU & Pixel-Exact ISO 18004 QR",
        verified_combos == 12 and qr_verifications == 12 and max(render_times) < 600.0,
        f"combos={verified_combos}/12, max_ms={max(render_times):.1f}ms, avg_ms={sum(render_times)/len(render_times):.1f}ms, "
        f"min_ms={min(render_times):.1f}ms",
    )

    # 2.4 Verify PROMOTION QR payload encodes voucher + branch + campaign + utm_source=poster_qr
    promo_res = pr.render_campaign_poster(
        branch_name="SPORTY Quận 1",
        sport_type="Bóng đá, Cầu lông, Tennis",
        target_slot="08:00 - 11:00",
        discount_percent=25,
        voucher_code="SPORTY25QA",
        layout="emerald_stadium",
        branch_id=1,
        campaign_code="CAMP_QR_PROMO_QA",
        save_to_disk=False,
        include_base64=False,
        output_format="HERO_WIDE",
        campaign_type="PROMOTION",
        frontend_base_url="https://sporty.vn",
    )
    promo_qr_url = str(promo_res.get("qr_payload") or "")
    promo_q = parse_qs(urlsplit(promo_qr_url).query)
    promo_qr_info = verify_real_qr_in_png(promo_res["png_bytes"], promo_qr_url, "HERO_WIDE")
    promo_qr_ok = (
        promo_res["width"] == 1600
        and promo_res["height"] == 600
        and float(promo_res["render_ms"]) < 600.0
        and promo_q.get("voucher") == ["SPORTY25QA"]
        and promo_q.get("branch") == ["1"]
        and promo_q.get("campaign") == ["CAMP_QR_PROMO_QA"]
        and promo_q.get("utm_source") == ["poster_qr"]
        and promo_q.get("utm_campaign") == ["CAMP_QR_PROMO_QA"]
        and promo_qr_info["exact_pixel_match"]
    )
    log_step(
        "Suite 2.4 PROMOTION HERO_WIDE (1600x600) Real ISO 18004 QR Encodes Voucher+Branch+Campaign+UTM",
        promo_qr_ok,
        f"render_ms={promo_res['render_ms']}ms, modules={promo_qr_info.get('matrix_modules')}, qr_url={promo_qr_url}",
    )


def run_phase4_full_suite() -> None:
    log_section("SPORTY v2.0 PHASE 4 VERIFICATION: BANNER CMS, HYBRID UPLOAD, POSTER v2 & UPCOMING_TEASER")
    t_suite_start = time.perf_counter()

    # =========================================================================
    # SUITE 2 FIRST (Pure CPU Unit + Pillow/QR verification — zero DB state)
    # =========================================================================
    run_suite_2_poster_renderer_v2()

    # =========================================================================
    # PRE-FLIGHT LIVE AUTH (GATEWAY PORT 5000)
    # =========================================================================
    log_section("PRE-FLIGHT: Live Services Auth & Health Check (Ports 5000 / 5002 / 5004)")
    admin_auth = login("admin", "123456")
    user_auth = login("user", "123456")
    log_step(
        "Setup 0.1 Auth Login via Gateway (:5000) (Admin Role 1 & User Role 3)",
        admin_auth["user"].get("role_id") == 1 and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}",
    )

    run_suffix = f"{int(time.time()) % 100000}_{random.randint(100, 999)}"
    created_campaign_codes: List[str] = []
    created_promotion_ids: List[int] = []
    created_voucher_codes: Set[str] = set()
    created_media_files: Set[str] = set()
    recorded_trace_ids: List[str] = []

    def track_media(url_or_path: Optional[str]) -> None:
        if not url_or_path:
            return
        s = str(url_or_path).strip()
        if "/posters/" in s:
            fname = s.rsplit("/", 1)[-1].split("?")[0]
            if fname:
                created_media_files.add(fname)

    try:
        # =====================================================================
        # SUITE 1: HYBRID MEDIA UPLOAD & ANTI-OVERWRITE (LIVE GATEWAY :5000)
        # =====================================================================
        log_section("SUITE 1: Hybrid Media Upload (PNG/JPG/WebP + EXIF Strip), Security & Anti-Overwrite")

        now_local = datetime.now()
        s1_code = f"CAMP_P4_MEDIA_{run_suffix}"
        s1_voucher = f"MEDIA20_{run_suffix}"[:22].upper()
        created_campaign_codes.append(s1_code)
        created_voucher_codes.add(s1_voucher)

        # 1.1 Create draft campaign
        r_draft1 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": s1_code,
                "voucher_code": s1_voucher,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "campaign_type": "PROMOTION",
                "admin_idea_prompt": "Chiến dịch bóng đá sáng cuối tuần tại Quận 1 giảm 20% tặng nước uống",
                "branch_id": 1,
                "branch_name": "SPORTY Quận 1",
                "sport_types": "Bóng đá",
                "applicable_time_window": "08:00-11:00",
                "start_at": fmt_local_iso(now_local + timedelta(hours=1)),
                "end_at": fmt_local_iso(now_local + timedelta(days=3)),
                "discount_percent": 20,
                "bonus_perks": ["Miễn phí nước uống"],
                "target_placements": ["HOMEPAGE_HERO", "COURT_GRID"],
                "poster_theme": "emerald_stadium",
            },
            timeout=60,
        )
        d1 = r_draft1.json() if "application/json" in r_draft1.headers.get("content-type", "") else {}
        camp1 = d1.get("campaign") or {}
        if d1.get("trace_id"):
            recorded_trace_ids.append(d1["trace_id"])
        ai_poster_v1 = str(d1.get("ai_poster_image_path") or camp1.get("ai_poster_image_path") or camp1.get("poster_image_path") or "")
        track_media(ai_poster_v1)

        log_step(
            "Suite 1.1 Draft v1 Created with AI Poster (poster_source == 'AI_GENERATED')",
            r_draft1.status_code == 200
            and d1.get("success") is True
            and camp1.get("poster_source") == "AI_GENERATED"
            and bool(ai_poster_v1),
            f"HTTP {r_draft1.status_code}, code={s1_code}, ai_poster={ai_poster_v1}",
        )

        # 1.2 RBAC guard on upload-media & switch-poster-source (User Role 3 -> HTTP 403)
        tiny_png = build_synthetic_image_with_exif("PNG", 400, 400)
        r_rbac_up = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=user_auth["headers"],
            files={"file": ("rbac_test.png", tiny_png, "image/png")},
            data={"media_slot": "poster"},
            timeout=15,
        )
        r_rbac_sw = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/switch-poster-source",
            headers=user_auth["headers"],
            json={"poster_source": "AI_GENERATED"},
            timeout=10,
        )
        log_step(
            "Suite 1.2 Gateway RBAC Blocks Non-Admin (User Role 3) on upload-media & switch-poster-source (HTTP 403)",
            r_rbac_up.status_code == 403 and r_rbac_sw.status_code == 403,
            f"upload_user_http={r_rbac_up.status_code}, switch_user_http={r_rbac_sw.status_code}",
        )

        # 1.3 Upload valid PNG (with EXIF) -> media_slot="poster"
        png_exif_bytes = build_synthetic_image_with_exif("PNG", 1000, 1400, rgb=(20, 110, 175))
        r_up_png = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("custom_poster_exif.png", png_exif_bytes, "image/png")},
            data={"media_slot": "poster"},
            timeout=20,
        )
        up_png = r_up_png.json() if r_up_png.status_code == 200 else {}
        png_custom_path = str(up_png.get("poster_image_path") or "")
        track_media(png_custom_path)
        served_png_info = assert_served_image_clean_and_no_exif(png_custom_path) if r_up_png.status_code == 200 else {}

        log_step(
            "Suite 1.3 Upload Valid PNG + Synthetic EXIF (slot='poster') -> HTTP 200, EXIF Stripped, CUSTOM_UPLOAD",
            r_up_png.status_code == 200
            and up_png.get("success") is True
            and up_png.get("poster_source") == "CUSTOM_UPLOAD"
            and up_png.get("custom_poster_image_path") == png_custom_path
            and up_png.get("ai_poster_image_path") == ai_poster_v1
            and served_png_info.get("exif_count") == 0,
            f"HTTP {r_up_png.status_code}, path={png_custom_path}, served={served_png_info}",
        )

        # 1.4 Upload valid Oversized-Dimension JPEG (2000x1200 + EXIF) -> media_slot="poster"
        # Verifies JPEG support, EXIF strip, AND proportional resize <= 1600px!
        jpg_exif_bytes = build_synthetic_image_with_exif("JPEG", 2000, 1200, rgb=(185, 90, 20))
        r_up_jpg = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("stadium_photo_2000x1200.jpg", jpg_exif_bytes, "image/jpeg")},
            data={"media_slot": "poster"},
            timeout=20,
        )
        up_jpg = r_up_jpg.json() if r_up_jpg.status_code == 200 else {}
        jpg_custom_path = str(up_jpg.get("poster_image_path") or "")
        track_media(jpg_custom_path)
        served_jpg_info = assert_served_image_clean_and_no_exif(jpg_custom_path, max_edge=1600) if r_up_jpg.status_code == 200 else {}

        log_step(
            "Suite 1.4 Upload Valid JPEG (2000x1200 + EXIF, slot='poster') -> HTTP 200, Resized <=1600px, 0 EXIF",
            r_up_jpg.status_code == 200
            and up_jpg.get("poster_source") == "CUSTOM_UPLOAD"
            and served_jpg_info.get("width") == 1600
            and served_jpg_info.get("height") == 960
            and served_jpg_info.get("exif_count") == 0,
            f"HTTP {r_up_jpg.status_code}, path={jpg_custom_path}, served_dims={served_jpg_info.get('width')}x{served_jpg_info.get('height')}, ct={served_jpg_info.get('content_type')}",
        )

        # 1.5 Upload valid WebP (1600x600 + EXIF) -> media_slot="banner"
        webp_exif_bytes = build_synthetic_image_with_exif("WEBP", 1600, 600, rgb=(16, 130, 95))
        r_up_webp = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("hero_banner_1600x600.webp", webp_exif_bytes, "image/webp")},
            data={"media_slot": "banner"},
            timeout=20,
        )
        up_webp = r_up_webp.json() if r_up_webp.status_code == 200 else {}
        banner_path = str(up_webp.get("banner_image_path") or "")
        track_media(banner_path)
        served_banner_info = assert_served_image_clean_and_no_exif(banner_path, max_edge=1600) if r_up_webp.status_code == 200 else {}

        log_step(
            "Suite 1.5 Upload Valid WebP (1600x600 + EXIF, slot='banner') -> HTTP 200, Banner Saved, Poster Intact, 0 EXIF",
            r_up_webp.status_code == 200
            and up_webp.get("media_slot") == "banner"
            and bool(banner_path)
            and up_webp.get("poster_source") == "CUSTOM_UPLOAD"
            and up_webp.get("custom_poster_image_path") == jpg_custom_path
            and served_banner_info.get("width") == 1600
            and served_banner_info.get("height") == 600
            and served_banner_info.get("exif_count") == 0,
            f"HTTP {r_up_webp.status_code}, banner={banner_path}, served={served_banner_info}",
        )

        # 1.6 Malicious / Oversized Payload Security Checks
        fake_svg = b'<svg xmlns="http://www.w3.org/2000/svg"><script>alert("xss")</script></svg>'
        r_svg = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("disguised_svg.png", fake_svg, "image/png")},
            data={"media_slot": "poster"},
            timeout=15,
        )

        fake_html = b"<!DOCTYPE html><html><body><script>document.cookie</script></body></html>"
        r_html = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("disguised_html.png", fake_html, "image/png")},
            data={"media_slot": "poster"},
            timeout=15,
        )

        # > 5MB payload (5MB + 64KB)
        oversized_payload = PNG_MAGIC + (b"\x00" * (5 * 1024 * 1024 + 65536))
        r_big = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/upload-media",
            headers=admin_auth["headers"],
            files={"file": ("too_large.png", oversized_payload, "image/png")},
            data={"media_slot": "poster"},
            timeout=30,
        )

        log_step(
            "Suite 1.6 Security Rejections: Fake .svg->400, Fake .html->400, >5MB Payload->413",
            r_svg.status_code == 400 and r_html.status_code == 400 and r_big.status_code == 413,
            f"svg_http={r_svg.status_code}, html_http={r_html.status_code}, big_http={r_big.status_code}",
        )

        # 1.7 Anti-Overwrite Guard: Manual PUT Edit of Title/Discount MUST NOT Overwrite CUSTOM_UPLOAD
        r_put = requests.put(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}",
            headers=admin_auth["headers"],
            json={
                "campaign_title": "BÓNG ĐÁ SÁNG CUỐI TUẦN QUẬN 1 - ƯU ĐÃI MỚI 22%",
                "discount_percent": 22,
                "homepage_banner_headline": "GIẢM 22% CA SÁNG - ẢNH TỰ THIẾT KẾ",
                "latest_revision_note": "QA chỉnh sửa tiêu đề và giảm giá 22%",
                "rerender_poster": True,  # Even if caller passes True, CUSTOM_UPLOAD must NEVER be overwritten!
            },
            timeout=20,
        )
        put_data = r_put.json() if r_put.status_code == 200 else {}
        put_camp = put_data.get("campaign") or {}
        if put_data.get("trace_id"):
            recorded_trace_ids.append(put_data["trace_id"])

        log_step(
            "Suite 1.7 Anti-Overwrite: Manual PUT Edit (Title/Discount) Preserves CUSTOM_UPLOAD & Custom Image",
            r_put.status_code == 200
            and put_camp.get("poster_source") == "CUSTOM_UPLOAD"
            and put_camp.get("poster_image_path") == jpg_custom_path
            and put_camp.get("custom_poster_image_path") == jpg_custom_path
            and put_camp.get("banner_image_path") == banner_path
            and float(put_camp.get("discount_percent") or 0) == 22.0,
            f"HTTP {r_put.status_code}, poster_source={put_camp.get('poster_source')}, "
            f"poster={put_camp.get('poster_image_path')}, discount={put_camp.get('discount_percent')}",
        )

        # 1.8 Anti-Overwrite Guard: CONTENT_ONLY Regenerate MUST NOT Overwrite CUSTOM_UPLOAD or Banner
        r_regen_content = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/regenerate",
            headers=admin_auth["headers"],
            json={
                "regenerate_scope": "CONTENT_ONLY",
                "revision_note": "Nhấn mạnh thêm sân cỏ êm chân và bãi giữ xe miễn phí",
            },
            timeout=60,
        )
        rc_data = r_regen_content.json() if r_regen_content.status_code == 200 else {}
        rc_camp = rc_data.get("campaign") or {}
        if rc_data.get("trace_id"):
            recorded_trace_ids.append(rc_data["trace_id"])

        log_step(
            "Suite 1.8 Anti-Overwrite: CONTENT_ONLY Regenerate Preserves CUSTOM_UPLOAD, Custom Poster & Banner",
            r_regen_content.status_code == 200
            and rc_camp.get("poster_source") == "CUSTOM_UPLOAD"
            and rc_camp.get("poster_image_path") == jpg_custom_path
            and rc_camp.get("custom_poster_image_path") == jpg_custom_path
            and rc_camp.get("banner_image_path") == banner_path,
            f"HTTP {r_regen_content.status_code}, v={rc_data.get('version_no')}, "
            f"poster_source={rc_camp.get('poster_source')}, poster={rc_camp.get('poster_image_path')}",
        )

        # 1.9 Switch Poster Source: CUSTOM_UPLOAD -> AI_GENERATED -> CUSTOM_UPLOAD (Both Files Preserved)
        r_sw_ai = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/switch-poster-source",
            headers=admin_auth["headers"],
            json={"poster_source": "AI_GENERATED"},
            timeout=15,
        )
        sw_ai = r_sw_ai.json() if r_sw_ai.status_code == 200 else {}

        r_sw_custom = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{s1_code}/switch-poster-source",
            headers=admin_auth["headers"],
            json={"poster_source": "CUSTOM_UPLOAD"},
            timeout=15,
        )
        sw_custom = r_sw_custom.json() if r_sw_custom.status_code == 200 else {}

        # Confirm BOTH files remain live & publicly reachable on disk!
        r_fetch_ai = requests.get(f"{GATEWAY_URL}{ai_poster_v1}", timeout=10)
        r_fetch_custom = requests.get(f"{GATEWAY_URL}{jpg_custom_path}", timeout=10)

        log_step(
            "Suite 1.9 POST .../switch-poster-source Toggles CUSTOM_UPLOAD <-> AI_GENERATED with Both Files Preserved",
            r_sw_ai.status_code == 200
            and sw_ai.get("poster_source") == "AI_GENERATED"
            and sw_ai.get("poster_image_path") == ai_poster_v1
            and sw_ai.get("custom_poster_image_path") == jpg_custom_path
            and r_sw_custom.status_code == 200
            and sw_custom.get("poster_source") == "CUSTOM_UPLOAD"
            and sw_custom.get("poster_image_path") == jpg_custom_path
            and sw_custom.get("ai_poster_image_path") == ai_poster_v1
            and r_fetch_ai.status_code == 200
            and r_fetch_custom.status_code == 200,
            f"to_ai={sw_ai.get('poster_image_path')}, back_to_custom={sw_custom.get('poster_image_path')}, "
            f"ai_http={r_fetch_ai.status_code}, custom_http={r_fetch_custom.status_code}",
        )

        # =====================================================================
        # SUITE 3: 0% TOURNAMENT & UPCOMING_TEASER PUBLIC API + CHECKOUT GUARD
        # =====================================================================
        log_section("SUITE 3: 0% Tournament & UPCOMING_TEASER Public API (<25ms) + Checkout Voucher Isolation")

        # 3.1 Verify PROMOTION still strictly rejects 0% and 65% discount
        r_promo_zero = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_type": "PROMOTION",
                "admin_idea_prompt": "Test promo 0% must be rejected",
                "branch_id": 1,
                "sport_types": "Bóng đá",
                "start_at": fmt_local_iso(now_local + timedelta(hours=1)),
                "end_at": fmt_local_iso(now_local + timedelta(days=2)),
                "discount_percent": 0,
            },
            timeout=15,
        )
        r_promo_high = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_type": "PROMOTION",
                "admin_idea_prompt": "Test promo 65% without floor override must be rejected",
                "branch_id": 1,
                "sport_types": "Bóng đá",
                "start_at": fmt_local_iso(now_local + timedelta(hours=1)),
                "end_at": fmt_local_iso(now_local + timedelta(days=2)),
                "discount_percent": 65,
                "allow_floor_override": False,
            },
            timeout=15,
        )
        log_step(
            "Suite 3.1 PROMOTION Guardrails Intact: 0% Blocked (400) & 65% Without Override Blocked (400)",
            r_promo_zero.status_code == 400 and r_promo_high.status_code == 400,
            f"promo_0_http={r_promo_zero.status_code}, promo_65_http={r_promo_high.status_code}",
        )

        # 3.2 Create & Approve 0% TOURNAMENT with UPCOMING_TEASER (teaser_start_at in near past, start_at in future)
        tourn_code = f"TOURN_P4_CUP_{run_suffix}"
        created_campaign_codes.append(tourn_code)
        teaser_start_dt = now_local - timedelta(minutes=15)
        tourn_start_dt = now_local + timedelta(days=2)
        tourn_end_dt = now_local + timedelta(days=6)

        tourn_meta = {
            "prize_pool": "50.000.000đ",
            "entry_fee": "500.000đ / đội",
            "max_teams": 16,
            "registration_deadline": (now_local + timedelta(days=1)).strftime("%Y-%m-%d"),
            "sponsors": "SPORTY Pro • Yonex Vietnam",
        }

        r_tourn_draft = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": tourn_code,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "campaign_type": "TOURNAMENT",
                "display_mode": "UPCOMING_TEASER",
                "teaser_start_at": fmt_local_iso(teaser_start_dt),
                "start_at": fmt_local_iso(tourn_start_dt),
                "end_at": fmt_local_iso(tourn_end_dt),
                "discount_percent": 0,
                "voucher_code": "",
                "priority": 98,
                "cta_label": "Đăng ký giải đấu ngay",
                "cta_url": "/events/sporty-championship-2026?season=summer",
                "event_metadata": tourn_meta,
                "admin_idea_prompt": (
                    "Tổ chức Giải Bóng Đá 7 Người SPORTY Championship Cup 2026 tại Quận 1, "
                    "tổng giải thưởng 50 triệu đồng, tối đa 16 đội tham gia, lệ phí 500k/đội"
                ),
                "branch_id": 1,
                "branch_name": "SPORTY Quận 1",
                "sport_types": "Bóng đá",
                "applicable_time_window": "08:00-21:00",
                "target_placements": [
                    "HOMEPAGE_HERO",
                    "HOMEPAGE_POPUP",
                    "TOP_TICKER",
                    "MATCHMAKING_BANNER",
                ],
                "poster_theme": "tournament_championship",
            },
            timeout=60,
        )
        td = r_tourn_draft.json() if "application/json" in r_tourn_draft.headers.get("content-type", "") else {}
        tcamp = td.get("campaign") or {}
        if td.get("trace_id"):
            recorded_trace_ids.append(td["trace_id"])
        track_media(td.get("poster_image_path") or tcamp.get("poster_image_path"))
        track_media(td.get("banner_image_path") or tcamp.get("banner_image_path"))

        log_step(
            "Suite 3.2 Draft 0% TOURNAMENT (UPCOMING_TEASER, tournament_championship) Created Successfully",
            r_tourn_draft.status_code == 200
            and td.get("success") is True
            and tcamp.get("campaign_type") == "TOURNAMENT"
            and tcamp.get("display_mode") == "UPCOMING_TEASER"
            and float(tcamp.get("discount_percent") or 0) == 0.0
            and int(tcamp.get("priority") or 0) == 98,
            f"HTTP {r_tourn_draft.status_code}, code={tourn_code}, type={tcamp.get('campaign_type')}, "
            f"discount={tcamp.get('discount_percent')}, display_mode={tcamp.get('display_mode')}",
        )

        # Approve & Sync TOURNAMENT -> 2-booking-service
        r_tourn_app = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{tourn_code}/approve",
            headers=admin_auth["headers"],
            json={"usage_limit": 0},
            timeout=20,
        )
        tapp = r_tourn_app.json() if r_tourn_app.status_code == 200 else {}
        if tapp.get("trace_id"):
            recorded_trace_ids.append(tapp["trace_id"])
        tbsync = tapp.get("booking_sync") or {}
        tourn_promo_id = tapp.get("booking_promotion_id") or tbsync.get("promotionId")
        if tourn_promo_id:
            created_promotion_ids.append(int(tourn_promo_id))
        tourn_internal_code = str(tbsync.get("voucherCode") or tcamp.get("voucher_code") or tourn_code).strip().upper()
        if tourn_internal_code:
            created_voucher_codes.add(tourn_internal_code)

        log_step(
            "Suite 3.3 Approve & Sync 0% TOURNAMENT -> SYNCED_BOOKING_SERVICE (SCHEDULED Teaser)",
            r_tourn_app.status_code == 200
            and tapp.get("success") is True
            and tapp.get("sync_status") == "SYNCED_BOOKING_SERVICE"
            and bool(tourn_promo_id),
            f"HTTP {r_tourn_app.status_code}, sync_status={tapp.get('sync_status')}, "
            f"promotionId={tourn_promo_id}, lifecycle={tbsync.get('lifecycleStatus')}, code={tourn_internal_code}",
        )

        # 3.4 Public GET /api/promotions/active-banners WITHOUT Authorization header + Warm Latency < 25ms
        # Warm-up calls on persistent keep-alive Session (NO Auth header)
        sess = requests.Session()
        for _ in range(2):
            _ = sess.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)
            _ = sess.get(f"{BOOKING_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)

        gw_times: List[float] = []
        bk_times: List[float] = []
        last_banners_resp = None
        for _ in range(5):
            t0 = time.perf_counter()
            r_b = sess.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)
            gw_times.append((time.perf_counter() - t0) * 1000.0)
            last_banners_resp = r_b

            t1 = time.perf_counter()
            _ = sess.get(f"{BOOKING_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)
            bk_times.append((time.perf_counter() - t1) * 1000.0)
        sess.close()

        min_gw_ms = min(gw_times)
        med_gw_ms = sorted(gw_times)[len(gw_times) // 2]
        avg_gw_ms = sum(gw_times) / len(gw_times)
        min_bk_ms = min(bk_times)
        med_bk_ms = sorted(bk_times)[len(bk_times) // 2]
        avg_bk_ms = sum(bk_times) / len(bk_times)

        ban_json = last_banners_resp.json() if (last_banners_resp and last_banners_resp.status_code == 200) else {}
        banners = ban_json.get("banners") or ban_json.get("data") or []
        matched_tourn = next((b for b in banners if b.get("campaignCode") == tourn_code), None)

        # Also check placement filtering for HOMEPAGE_POPUP, TOP_TICKER, MATCHMAKING_BANNER (and NOT COURT_GRID)
        r_pop = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_POPUP", timeout=10)
        r_tick = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=TOP_TICKER", timeout=10)
        r_mm = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=MATCHMAKING_BANNER&sport=Bóng%20đá", timeout=10)
        r_grid = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=COURT_GRID", timeout=10)

        in_pop = any(b.get("campaignCode") == tourn_code for b in (r_pop.json().get("banners") or []))
        in_tick = any(b.get("campaignCode") == tourn_code for b in (r_tick.json().get("banners") or []))
        in_mm = any(b.get("campaignCode") == tourn_code for b in (r_mm.json().get("banners") or []))
        not_in_grid = not any(b.get("campaignCode") == tourn_code for b in (r_grid.json().get("banners") or []))

        t_meta_out = (matched_tourn or {}).get("eventMetadata") or {}
        teaser_ok = (
            last_banners_resp is not None
            and last_banners_resp.status_code == 200
            and matched_tourn is not None
            and matched_tourn.get("displayStatus") == "UPCOMING_TEASER"
            and matched_tourn.get("campaignType") == "TOURNAMENT"
            and float(matched_tourn.get("discountPercent") or 0) == 0.0
            and int(matched_tourn.get("priority") or 0) == 98
            and matched_tourn.get("ctaLabel") == "Đăng ký giải đấu ngay"
            and matched_tourn.get("ctaUrl") == "/events/sporty-championship-2026?season=summer"
            and t_meta_out.get("prize_pool") == "50.000.000đ"
            and in_pop and in_tick and in_mm and not_in_grid
            and med_gw_ms < 25.0
            and med_bk_ms < 25.0
        )
        log_step(
            "Suite 3.4 PUBLIC GET /api/promotions/active-banners (NO Auth): UPCOMING_TEASER Returned, Placements Exact, Warm < 25ms",
            teaser_ok,
            f"displayStatus={(matched_tourn or {}).get('displayStatus')}, gw_med={med_gw_ms:.2f}ms(min={min_gw_ms:.2f}ms/avg={avg_gw_ms:.2f}ms), "
            f"bk_med={med_bk_ms:.2f}ms(min={min_bk_ms:.2f}ms/avg={avg_bk_ms:.2f}ms), placements=(pop={in_pop},tick={in_tick},mm={in_mm},!grid={not_in_grid})",
        )

        # 3.5 Strict Checkout Isolation: 0% TOURNAMENT MUST NOT leak into /api/promotions/available or validate
        r_avail = requests.get(f"{GATEWAY_URL}/api/promotions/available", timeout=10)
        avail_list = (r_avail.json() or {}).get("data") or []
        r_promos = requests.get(f"{GATEWAY_URL}/api/promotions", timeout=10)
        promos_list = (r_promos.json() or {}).get("data") or []

        leaked_avail = any(
            str(p.get("campaign_code") or p.get("campaignCode") or "") == tourn_code
            or str(p.get("code") or p.get("voucher_code") or "").upper() == tourn_internal_code
            for p in avail_list
        )
        leaked_promos = any(
            str(p.get("campaign_code") or p.get("campaignCode") or "") == tourn_code
            or str(p.get("code") or p.get("voucher_code") or "").upper() == tourn_internal_code
            for p in promos_list
        )

        # Attempt to apply tournament code at checkout validation (authenticated Customer JWT) -> MUST be blocked (HTTP 400)!
        r_val_tourn = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": tourn_internal_code,
                "fieldId": 1,
                "branchId": 1,
                "sportType": "Bóng đá",
                "originalPrice": 200000,
                "basePrice": 200000,
            },
            timeout=10,
        )
        log_step(
            "Suite 3.5 Checkout Protection: 0% TOURNAMENT Absent from /available & /promotions, Blocked on /validate (400)",
            r_avail.status_code == 200
            and r_promos.status_code == 200
            and not leaked_avail
            and not leaked_promos
            and r_val_tourn.status_code == 400,
            f"avail_cnt={len(avail_list)}, leaked_avail={leaked_avail}, leaked_promos={leaked_promos}, validate_http={r_val_tourn.status_code}",
        )

        # 3.6 Normal PROMOTION Voucher: Appears in /available & Preserves 60% Price Floor Guardrail!
        promo_code = f"PROMO_P4_FLR_{run_suffix}"
        promo_voucher = f"FLR25P4_{run_suffix}"[:22].upper()
        created_campaign_codes.append(promo_code)
        created_voucher_codes.add(promo_voucher)

        r_p_draft = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": promo_code,
                "voucher_code": promo_voucher,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "campaign_type": "PROMOTION",
                "display_mode": "LIVE",
                "start_at": fmt_local_iso(now_local - timedelta(minutes=10)),
                "end_at": fmt_local_iso(now_local + timedelta(days=2)),
                "discount_percent": 25,
                "bonus_perks": ["Miễn phí nước uống"],
                "price_floor_pct": 60.0,
                "allow_floor_override": False,
                "admin_idea_prompt": "Ưu đãi bóng đá ca sáng 08:00-11:00 tại Quận 1 giảm 25% tặng nước uống",
                "branch_id": 1,
                "branch_name": "SPORTY Quận 1",
                "sport_types": "Bóng đá",
                "applicable_time_window": "08:00-11:00",
                "target_placements": ["HOMEPAGE_HERO", "COURT_GRID"],
                "poster_theme": "emerald_stadium",
            },
            timeout=60,
        )
        pd = r_p_draft.json() if r_p_draft.status_code == 200 else {}
        if pd.get("trace_id"):
            recorded_trace_ids.append(pd["trace_id"])
        track_media(pd.get("poster_image_path") or (pd.get("campaign") or {}).get("poster_image_path"))

        r_p_app = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{promo_code}/approve",
            headers=admin_auth["headers"],
            json={
                "usage_limit": 30,
                "play_date_from": now_local.strftime("%Y-%m-%d"),
                "play_date_to": (now_local + timedelta(days=3)).strftime("%Y-%m-%d"),
            },
            timeout=20,
        )
        papp = r_p_app.json() if r_p_app.status_code == 200 else {}
        if papp.get("trace_id"):
            recorded_trace_ids.append(papp["trace_id"])
        p_promo_id = papp.get("booking_promotion_id") or (papp.get("booking_sync") or {}).get("promotionId")
        if p_promo_id:
            created_promotion_ids.append(int(p_promo_id))

        # Verify PROMOTION appears in /api/promotions/available
        r_avail2 = requests.get(f"{GATEWAY_URL}/api/promotions/available", timeout=10)
        avail_list2 = (r_avail2.json() or {}).get("data") or []
        promo_in_avail = any(
            str(p.get("code") or p.get("voucher_code") or "").upper() == promo_voucher
            for p in avail_list2
        )

        # Validate PROMOTION on dynamic off-peak slot (base=200k, dynamic=150k -> -25% would be 112.5k, MUST clamp to 120k = 60% floor!)
        play_date = (now_local + timedelta(days=1)).strftime("%Y-%m-%d")
        r_val_promo = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": promo_voucher,
                "fieldId": 1,
                "branchId": 1,
                "sportType": "Bóng đá",
                "date": play_date,
                "slots": [
                    {
                        "startTime": "09:00",
                        "endTime": "10:00",
                        "basePrice": 200000,
                        "effectivePrice": 150000,
                    }
                ],
            },
            timeout=10,
        )
        vp = r_val_promo.json() if r_val_promo.status_code == 200 else {}
        vp_slots = vp.get("slotBreakdown") or []
        s0 = vp_slots[0] if vp_slots else {}

        log_step(
            "Suite 3.6 Normal PROMOTION Appears in /available & Preserves 60% Price Floor (150k - 25% -> Clamped 120,000d)",
            r_p_draft.status_code == 200
            and r_p_app.status_code == 200
            and promo_in_avail
            and r_val_promo.status_code == 200
            and vp.get("valid") is True
            and vp.get("floorClamped") is True
            and float(s0.get("finalSlotPrice") or vp.get("finalPrice") or 0) == 120000.0,
            f"in_avail={promo_in_avail}, validate_http={r_val_promo.status_code}, "
            f"floorClamped={vp.get('floorClamped')}, finalPrice={vp.get('finalPrice')}, slot0={s0.get('finalSlotPrice')}",
        )

        # 3.7 BookingAdvisor async verification: separates PROMOTION coupons vs TOURNAMENT events
        import asyncio
        from app.booking_agent.booking_advisor import BookingAdvisor

        advisor = BookingAdvisor()

        async def _fetch_advisor_views():
            return await asyncio.gather(
                advisor.get_available_promotions(),
                advisor.get_active_events_and_tournaments(),
            )

        adv_promos, adv_events = asyncio.run(_fetch_advisor_views())
        adv_promo_leaked = any(
            str(p.get("campaign_code") or "") == tourn_code
            or str(p.get("code") or "").upper() == tourn_internal_code
            for p in adv_promos
        )
        adv_promo_found = any(str(p.get("code") or "").upper() == promo_voucher for p in adv_promos)
        adv_event_found = any(str(e.get("campaign_code") or "") == tourn_code for e in adv_events)

        log_step(
            "Suite 3.7 BookingAdvisor Separates Active PROMOTION Vouchers from 0% TOURNAMENT Events",
            (not adv_promo_leaked) and adv_promo_found and adv_event_found,
            f"adv_promos={len(adv_promos)} (tourn_leaked={adv_promo_leaked}, promo_found={adv_promo_found}), "
            f"adv_events={len(adv_events)} (tourn_found={adv_event_found})",
        )

    finally:
        # =====================================================================
        # CLEAN TEARDOWN: Remove all temporary test campaigns, promotions & files
        # =====================================================================
        log_section("CLEANUP: Tearing Down Temporary Phase 4 Test Campaigns, Promotions & Media Files")

        # 1. Clean sporty_booking_db promotions
        try:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor() as cur:
                    for pid in created_promotion_ids:
                        cur.execute("DELETE FROM dbo.promotions WHERE id = %s", (pid,))
                    for code in created_campaign_codes:
                        cur.execute("DELETE FROM dbo.promotions WHERE campaign_code = %s", (code,))
                    for vc in created_voucher_codes:
                        cur.execute("DELETE FROM dbo.promotions WHERE code = %s OR voucher_code = %s", (vc, vc))
                conn_bk.commit()
                log_step(
                    "Cleanup 4.1 Removed Temporary Promotions from sporty_booking_db",
                    True,
                    f"promotion_ids={created_promotion_ids}, campaign_codes={created_campaign_codes}",
                )
            finally:
                conn_bk.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_booking_db cleanup warning: {exc}{C.RESET}")

        # 2. Clean sporty_ai_db campaigns & revisions (via API + direct verify)
        ai_left = 0
        for code in created_campaign_codes:
            try:
                requests.delete(
                    f"{GATEWAY_URL}/api/ai/marketing/campaigns/{code}",
                    headers=admin_auth["headers"],
                    timeout=10,
                )
            except Exception:
                pass
        try:
            conn_ai = mssql_connect(os.getenv("AI_DB_NAME", "sporty_ai_db"))
            try:
                with conn_ai.cursor(as_dict=True) as cur:
                    for code in created_campaign_codes:
                        cur.execute("DELETE FROM dbo.MarketingCampaignRevisions WHERE campaign_code = %s", (code,))
                        cur.execute("DELETE FROM dbo.MarketingCampaigns WHERE campaign_code = %s", (code,))
                        cur.execute("SELECT COUNT(*) AS cnt FROM dbo.MarketingCampaigns WHERE campaign_code = %s", (code,))
                        ai_left += int((cur.fetchone() or {}).get("cnt") or 0)
                conn_ai.commit()
            finally:
                conn_ai.close()
            log_step(
                "Cleanup 4.2 Removed Temporary Campaigns & Revisions from sporty_ai_db",
                ai_left == 0,
                f"cleaned_codes={len(created_campaign_codes)}, remaining={ai_left}",
            )
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_ai_db cleanup warning: {exc}{C.RESET}")

        # 3. Clean SQLite observability rows
        try:
            sconn = sqlite3.connect(str(OBSERVABILITY_DB), timeout=5.0)
            try:
                for code in created_campaign_codes:
                    sconn.execute("DELETE FROM ai_marketing_active_learning WHERE campaign_code = ?", (code,))
                for tid in recorded_trace_ids:
                    sconn.execute("DELETE FROM ai_execution_traces WHERE trace_id = ?", (tid,))
                sconn.commit()
            finally:
                sconn.close()
            log_step(
                "Cleanup 4.3 Removed Temporary SQLite Trace & Active Learning Rows",
                True,
                f"traces={len(recorded_trace_ids)}",
            )
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] SQLite cleanup warning: {exc}{C.RESET}")

        # 4. Remove temporary poster/banner files on disk (including any prefixed with our test codes)
        removed_files = 0
        for fname in list(created_media_files):
            p = POSTERS_DIR / fname
            if p.is_file():
                try:
                    p.unlink()
                    removed_files += 1
                except Exception:
                    pass
        if POSTERS_DIR.is_dir():
            for code in created_campaign_codes:
                for p in POSTERS_DIR.glob(f"*{code}*"):
                    if p.is_file():
                        try:
                            p.unlink()
                            removed_files += 1
                        except Exception:
                            pass
        log_step(
            "Cleanup 4.4 Removed Temporary QA Poster & Uploaded Media Files",
            True,
            f"removed_files={removed_files}",
        )

    elapsed_total = round(time.perf_counter() - t_suite_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 88}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL PHASE 4 BANNER CMS, HYBRID UPLOAD, POSTER v2 & QR SUITES PASSED 100%! ({elapsed_total}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 88}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_phase4_full_suite()
    except Exception as exc:
        print(f"\n{C.BOLD}{C.RED}PHASE 4 VERIFICATION FAILED: {exc}{C.RESET}")
        sys.exit(1)
