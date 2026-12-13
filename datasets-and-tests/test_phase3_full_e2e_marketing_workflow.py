"""
=============================================================================
SPORTY SYSTEM - PHASE 3 FINAL ACCEPTANCE FULL E2E TEST SUITE:
CROSS-PHASE AI MARKETING CO-PILOT -> HOMEPAGE BANNER -> MULTI-SLOT 60% FLOOR
HOLD & VIETQR PAYMENT -> STAFF 1-TIME QR PERKS CHECK-IN -> LIVE METRICS -> REVOKE
File: datasets-and-tests/test_phase3_full_e2e_marketing_workflow.py

STRICTLY VERIFIES ALL 6 CROSS-PHASE WORKFLOW STEPS ACROSS RUNNING SERVICES
(Gateway 5000, Catalog 5001, Booking 5002, Payment 5003, AI 5004):
- Step 1: Admin Idea -> Draft v1 + Public PNG Poster (\x89PNG) + QR + Ragas >= 0.85
- Step 2: Admin Regenerate -> v2 Stateful Draft Merge (CONTENT_ONLY, zero repetition)
          & POSTER_ONLY -> v3 (emerald_stadium, stage4_ms < 500ms, 0 LLM calls)
- Step 3: Admin Approve & Publish -> SYNCED_BOOKING_SERVICE
          + PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER (NO JWT)
- Step 4: Customer Multi-Slot Hold (09:00-10:00 + 18:00-19:00) on Field 1 (base=200k)
          with dynamic prices (09:00=150k -25%, 18:00=220k +10%) + campaign voucher
          -> 09:00 clamped at 120,000d (floorClamped=True), 18:00 stays 220,000d,
          total lockedPrice == 340,000d, bonusPerks == ["Miễn phí nước uống"]
          -> Confirm booking -> GET /api/bookings/:id/payment-status == 340,000d
          + VietQR /api/payment/request == 340,000d -> PaymentConfirmed -> paid/confirmed
- Step 5: Staff 1-Time QR Check-in Perks Delivery (Scan #1 HTTP 200, is_used==1,
          campaignReward perksDelivered==True; Scan #2 HTTP 400 anti-fraud rejection)
          + Admin GET /api/ai/marketing/campaigns live used_count >= 1 & revenue >= 340,000d
- Step 6: Admin Revoke -> status=='REVOKED' -> Auto-Removed from Public Homepage Banners
          + Full Clean Teardown of all temporary MSSQL / SQLite rows & PNG posters
=============================================================================
"""

import json
import os
import random
import re
import sqlite3
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

import pymssql
import requests
from dotenv import load_dotenv

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
PAYMENT_SERVICE_DIR = REPO_ROOT / "services" / "3-payment-service"
OBSERVABILITY_DB = AI_SERVICE_DIR / "data" / "ai_observability.db"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"

load_dotenv(PAYMENT_SERVICE_DIR / ".env")
load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
CATALOG_URL = "http://127.0.0.1:5001"
BOOKING_URL = "http://127.0.0.1:5002"
PAYMENT_URL = "http://127.0.0.1:5003"
AI_URL = "http://127.0.0.1:5004"

INTERNAL_SECRET = os.getenv("INTERNAL_SERVICE_SECRET", "sporty_internal_secret_2026")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

FIELD_ID = 1  # San bong co nhan tao A (Branch 1, Bong Da, base_price = 200,000d)
EXPECTED_BASE_PRICE = 200000
PERK_FREE_DRINK = "Miễn phí nước uống"


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 86}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 86}{C.RESET}")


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


def detect_vietnamese_repetition(text: str) -> Optional[str]:
    if not text or len(text.strip()) < 30:
        return "too_short_or_empty"
    sentences = [
        re.sub(r"\s+", " ", s).strip().lower()
        for s in re.split(r"[.!?\n]+", text)
        if len(s.strip()) >= 18
    ]
    seen: Set[str] = set()
    for s in sentences:
        if s in seen:
            return f"duplicate_sentence:{s[:40]}"
        seen.add(s)

    norm = re.sub(r"[^\wÀ-ỹ\s]", " ", text.lower())
    norm = re.sub(r"\s+", " ", norm).strip()
    if re.search(r"\b(\S+(?:\s+\S+){2,6})\s+\1\b", norm):
        return "consecutive_phrase_repetition"

    words = norm.split()
    counts: Dict[str, int] = {}
    for i in range(max(0, len(words) - 3)):
        gram = " ".join(words[i : i + 4])
        counts[gram] = counts.get(gram, 0) + 1
        if counts[gram] >= 3:
            return f"ngram_loop:{gram}"
    return None


def pick_conflict_free_play_date(now_local: datetime, field_id: int) -> str:
    """
    Pick a play date inside [NOW + 1 day, NOW + 2 days] (preferring NOW + 1 day)
    where field_id has no conflicting bookings or holds on 09:00-10:00 or 18:00-19:00.
    """
    candidates = [
        (now_local + timedelta(days=1)).strftime("%Y-%m-%d"),
        (now_local + timedelta(days=2)).strftime("%Y-%m-%d"),
    ]
    conn = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
    try:
        with conn.cursor(as_dict=True) as cur:
            for d in candidates:
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.bookings
                    WHERE field_id = %s AND booking_date = %s
                      AND status NOT IN ('cancelled', 'canceled', 'expired')
                      AND (
                        (start_time < '10:00:00' AND end_time > '09:00:00')
                        OR (start_time < '19:00:00' AND end_time > '18:00:00')
                      )
                    """,
                    (field_id, d),
                )
                bk_cnt = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.booking_holds
                    WHERE field_id = %s AND booking_date = %s
                      AND expires_at > GETDATE()
                      AND (
                        (start_time < '10:00:00' AND end_time > '09:00:00')
                        OR (start_time < '19:00:00' AND end_time > '18:00:00')
                      )
                    """,
                    (field_id, d),
                )
                hd_cnt = int((cur.fetchone() or {}).get("cnt") or 0)
                if bk_cnt == 0 and hd_cnt == 0:
                    return d
    finally:
        conn.close()
    return candidates[0]


def run_phase3_full_e2e() -> None:
    log_section("SPORTY PHASE 3 FULL E2E VERIFICATION: 6-STEP CROSS-PHASE MARKETING WORKFLOW")
    t_suite_start = time.perf_counter()

    now_local = datetime.now()
    test_play_date = pick_conflict_free_play_date(now_local, FIELD_ID)
    run_suffix = f"{int(time.time()) % 100000}_{random.randint(100, 999)}"
    proposed_campaign_code = f"CAMP_P3_E2E_{run_suffix}"
    proposed_voucher_code = f"LHVH25P3_{run_suffix}"[:24].upper()
    dyn_proposal_code = f"PROP_P3_E2E_{run_suffix}"

    # Track all QA artifacts for 100% clean teardown
    created_campaign_code: Optional[str] = None
    created_voucher_code: Optional[str] = None
    created_promotion_id: Optional[int] = None
    created_booking_id: Optional[int] = None
    created_hold_token: Optional[str] = None
    created_payment_id: Optional[int] = None
    created_poster_files: Set[str] = set()
    recorded_trace_ids: List[str] = []
    synced_dynamic_date: Optional[str] = None

    # -------------------------------------------------------------------------
    # PRE-FLIGHT: AUTH + SERVICES + FIELD 1 ANCHOR PRICE
    # -------------------------------------------------------------------------
    admin_auth = login("admin", "123456")
    staff_auth = login("staff", "123456")
    user_auth = login("user", "123456")
    log_step(
        "Setup 0.1 Auth Login via Gateway Port 5000 (Admin Role 1, Staff Role 2, User Role 3)",
        admin_auth["user"].get("role_id") == 1
        and staff_auth["user"].get("role_id") == 2
        and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, staff_id={staff_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}",
    )

    r_f1 = requests.get(f"{CATALOG_URL}/api/fields/{FIELD_ID}", timeout=10)
    f1_data = (r_f1.json() or {}).get("data") or {}
    f1_price = float(f1_data.get("price_per_hour") or 0)
    f1_branch = int(f1_data.get("branch_id") or 0)
    log_step(
        "Setup 0.2 Verify Field 1 Catalog Anchor Base Price == 200,000d (Port 5001)",
        r_f1.status_code == 200 and f1_price == EXPECTED_BASE_PRICE and f1_branch == 1,
        f"name='{f1_data.get('name')}', branch_id={f1_branch}, base_price={f1_price:,.0f}d, play_date={test_play_date}",
    )

    try:
        # =====================================================================
        # STEP 1: ADMIN IDEA -> DRAFT v1 + PUBLIC PNG POSTER + QR + RAGAS >= 0.85
        # =====================================================================
        log_section("STEP 1: Admin Idea -> Draft v1 + Public PNG Poster + Dynamic QR")

        start_dt = now_local - timedelta(minutes=10)
        end_dt = now_local + timedelta(days=2)

        draft_payload = {
            "campaign_code": proposed_campaign_code,
            "voucher_code": proposed_voucher_code,
            "source_mode": "ADMIN_IDEA_COPILOT",
            "admin_idea_prompt": (
                "Sắp đến ngày 24/11/2026 có Lễ hội Văn hóa tại Quận 1, tổ chức chiến dịch "
                "bóng đá & cầu lông ca sáng 08:00-11:00, giảm 25% + Miễn phí nước uống"
            ),
            "branch_id": 1,
            "branch_name": "SPORTY Quận 1",
            "sport_types": "Bóng đá, Cầu lông",
            "applicable_time_window": "08:00-11:00",
            "start_at": fmt_local_iso(start_dt),
            "end_at": fmt_local_iso(end_dt),
            "discount_percent": 25,
            "bonus_perks": [PERK_FREE_DRINK],
            "price_floor_pct": 60.0,
            "allow_floor_override": False,
            "target_placements": ["HOMEPAGE_BANNER", "COURT_GRID"],
            "poster_theme": "festival_gold",
        }

        t_s1 = time.perf_counter()
        r_draft = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json=draft_payload,
            timeout=60,
        )
        s1_ms = round((time.perf_counter() - t_s1) * 1000.0, 2)
        d1 = r_draft.json() if "application/json" in r_draft.headers.get("content-type", "") else {}
        camp1 = d1.get("campaign") or {}

        created_campaign_code = str(d1.get("campaign_code") or camp1.get("campaign_code") or proposed_campaign_code)
        created_voucher_code = str(camp1.get("voucher_code") or proposed_voucher_code).strip().upper()
        if d1.get("trace_id"):
            recorded_trace_ids.append(d1["trace_id"])
        v1_poster_path = str(d1.get("poster_image_path") or camp1.get("poster_image_path") or "")
        if v1_poster_path:
            created_poster_files.add(v1_poster_path.rsplit("/", 1)[-1])

        faith1 = float(d1.get("ragas_faithfulness") or camp1.get("ragas_faithfulness") or 0.0)
        guard1 = str(d1.get("guardrail_status") or camp1.get("guardrail_status") or "")
        social1 = str(camp1.get("social_post_content") or "")
        rep1 = detect_vietnamese_repetition(social1)
        qr_payload1 = str(d1.get("qr_payload") or "")

        log_step(
            "Step 1.1 Draft v1 Created (version_no==1, ragas_faithfulness>=0.85, Guardrail PASS, QR Ready)",
            r_draft.status_code == 200
            and d1.get("success") is True
            and d1.get("version_no") == 1
            and camp1.get("version_no") == 1
            and faith1 >= 0.85
            and guard1 == "PASS"
            and rep1 is None
            and created_voucher_code in qr_payload1
            and created_campaign_code in qr_payload1,
            f"HTTP {r_draft.status_code}, elapsed={s1_ms}ms, code={created_campaign_code}, voucher={created_voucher_code}, "
            f"v={d1.get('version_no')}, ragas={faith1}, guardrail={guard1}, rep={rep1}",
        )

        # Public GET Poster PNG (NO JWT)
        v1_poster_url = f"{GATEWAY_URL}{v1_poster_path}" if v1_poster_path.startswith("/") else f"{GATEWAY_URL}/{v1_poster_path}"
        r_png1 = requests.get(v1_poster_url, timeout=15)
        png1_bytes = r_png1.content
        log_step(
            "Step 1.2 PUBLIC GET /api/ai/marketing/posters/{filename} (NO JWT) -> Valid \\x89PNG > 10KB",
            r_png1.status_code == 200
            and "image/png" in str(r_png1.headers.get("content-type", "")).lower()
            and png1_bytes.startswith(PNG_MAGIC)
            and len(png1_bytes) > 10000,
            f"path={v1_poster_path}, HTTP {r_png1.status_code}, size={len(png1_bytes):,}B",
        )

        # =====================================================================
        # STEP 2: ADMIN REGENERATE -> v2 (CONTENT_ONLY) & v3 (POSTER_ONLY < 500ms)
        # =====================================================================
        log_section("STEP 2: Admin Regenerate -> v2 Stateful Draft Merge + POSTER_ONLY -> v3")

        rev_note = "Nhấn mạnh thêm bãi giữ xe ô tô miễn phí và không khí sôi động ngày hội"
        t_r2 = time.perf_counter()
        r_regen2 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_code}/regenerate",
            headers=admin_auth["headers"],
            json={"regenerate_scope": "CONTENT_ONLY", "revision_note": rev_note},
            timeout=60,
        )
        r2_ms = round((time.perf_counter() - t_r2) * 1000.0, 2)
        d2 = r_regen2.json() if r_regen2.status_code == 200 else {}
        camp2 = d2.get("campaign") or {}
        if d2.get("trace_id"):
            recorded_trace_ids.append(d2["trace_id"])

        social2 = str(camp2.get("social_post_content") or "")
        combined2 = (
            f"{camp2.get('campaign_title', '')}\n{social2}\n"
            f"{camp2.get('homepage_banner_headline', '')}\n{camp2.get('homepage_banner_subtext', '')}"
        )
        low2 = combined2.lower()
        rep2 = detect_vietnamese_repetition(social2)
        faith2 = float(d2.get("ragas_faithfulness") or camp2.get("ragas_faithfulness") or 0.0)
        tr2 = d2.get("mcp_stages_trace") or {}
        has_parking_or_vibe = any(k in low2 for k in ("giữ xe", "ô tô", "bãi xe", "sôi động", "ngày hội"))

        log_step(
            "Step 2.1 CONTENT_ONLY -> v2 (Zero Vietnamese Repetition, Ragas >= 0.85, Retains Core Facts + Revision)",
            r_regen2.status_code == 200
            and d2.get("version_no") == 2
            and camp2.get("version_no") == 2
            and rep2 is None
            and faith2 >= 0.85
            and "25%" in combined2
            and "nước uống" in low2
            and created_voucher_code.lower() in low2
            and has_parking_or_vibe
            and float(tr2.get("stage4_ms", -1)) == 0.0,
            f"HTTP {r_regen2.status_code}, elapsed={r2_ms}ms, v={d2.get('version_no')}, rep={rep2}, "
            f"ragas={faith2}, revision_cues={has_parking_or_vibe}, stage4_ms={tr2.get('stage4_ms')}",
        )

        # POSTER_ONLY -> v3 (emerald_stadium, stage4_ms < 500ms, 0 LLM calls)
        t_r3 = time.perf_counter()
        r_regen3 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_code}/regenerate",
            headers=admin_auth["headers"],
            json={"regenerate_scope": "POSTER_ONLY", "poster_theme": "emerald_stadium"},
            timeout=20,
        )
        r3_ms = round((time.perf_counter() - t_r3) * 1000.0, 2)
        d3 = r_regen3.json() if r_regen3.status_code == 200 else {}
        camp3 = d3.get("campaign") or {}
        if d3.get("trace_id"):
            recorded_trace_ids.append(d3["trace_id"])
        tr3 = d3.get("mcp_stages_trace") or {}
        stage3_ms_v3 = float(tr3.get("stage3_ms", -1))
        stage4_ms_v3 = float(tr3.get("stage4_ms", 9999))
        v3_poster_path = str(d3.get("poster_image_path") or camp3.get("poster_image_path") or "")
        if v3_poster_path:
            created_poster_files.add(v3_poster_path.rsplit("/", 1)[-1])

        v3_poster_url = f"{GATEWAY_URL}{v3_poster_path}" if v3_poster_path.startswith("/") else f"{GATEWAY_URL}/{v3_poster_path}"
        r_png3 = requests.get(v3_poster_url, timeout=15)
        png3_bytes = r_png3.content

        log_step(
            "Step 2.2 POSTER_ONLY (emerald_stadium) -> v3 (stage4_ms < 500ms, 0 LLM Calls, New Valid PNG)",
            r_regen3.status_code == 200
            and d3.get("version_no") == 3
            and camp3.get("version_no") == 3
            and camp3.get("poster_theme") == "emerald_stadium"
            and stage3_ms_v3 == 0.0
            and 0.0 < stage4_ms_v3 < 500.0
            and r_png3.status_code == 200
            and png3_bytes.startswith(PNG_MAGIC)
            and len(png3_bytes) > 10000
            and png3_bytes != png1_bytes,
            f"HTTP {r_regen3.status_code}, wall={r3_ms}ms, v={d3.get('version_no')}, theme={camp3.get('poster_theme')}, "
            f"stage3_ms={stage3_ms_v3}, stage4_ms={stage4_ms_v3}, png3_size={len(png3_bytes):,}B, bytes_differ={png3_bytes != png1_bytes}",
        )

        # =====================================================================
        # STEP 3: ADMIN APPROVE & PUBLISH -> BOOKING SYNC + HOMEPAGE BANNER LIVE
        # =====================================================================
        log_section("STEP 3: Admin Approve & Publish -> Booking Sync + Public Homepage Banner Live")

        r_app = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_code}/approve",
            headers=admin_auth["headers"],
            json={
                "usage_limit": 50,
                "play_date_from": now_local.strftime("%Y-%m-%d"),
                "play_date_to": (now_local + timedelta(days=2)).strftime("%Y-%m-%d"),
            },
            timeout=20,
        )
        app_json = r_app.json() if r_app.status_code == 200 else {}
        if app_json.get("trace_id"):
            recorded_trace_ids.append(app_json["trace_id"])
        bsync = app_json.get("booking_sync") or {}
        if bsync.get("promotionId") or app_json.get("booking_promotion_id"):
            created_promotion_id = int(bsync.get("promotionId") or app_json.get("booking_promotion_id"))

        log_step(
            "Step 3.1 Approve & Publish -> sync_status == 'SYNCED_BOOKING_SERVICE'",
            r_app.status_code == 200
            and app_json.get("success") is True
            and app_json.get("sync_status") == "SYNCED_BOOKING_SERVICE",
            f"HTTP {r_app.status_code}, status={app_json.get('status')}, sync_status={app_json.get('sync_status')}, "
            f"promotionId={created_promotion_id}",
        )

        # PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER (NO JWT)
        r_ban = requests.get(
            f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_BANNER",
            timeout=10,
        )
        ban_json = r_ban.json() if r_ban.status_code == 200 else {}
        banners = ban_json.get("banners") or ban_json.get("data") or []
        matched_banner = next(
            (b for b in banners if b.get("campaignCode") == created_campaign_code or b.get("voucherCode") == created_voucher_code),
            None,
        )
        banner_poster_url = str((matched_banner or {}).get("posterImageUrl") or "")
        banner_voucher = str((matched_banner or {}).get("voucherCode") or "")
        banner_perks = (matched_banner or {}).get("bonusPerks") or []

        # Also verify banner's posterImageUrl fetches cleanly without JWT
        full_banner_poster = (
            banner_poster_url
            if banner_poster_url.startswith("http")
            else f"{GATEWAY_URL}{banner_poster_url if banner_poster_url.startswith('/') else '/' + banner_poster_url}"
        )
        r_bpng = requests.get(full_banner_poster, timeout=15) if banner_poster_url else None

        log_step(
            "Step 3.2 PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER (NO JWT) Live",
            r_ban.status_code == 200
            and matched_banner is not None
            and bool(banner_poster_url)
            and banner_voucher == created_voucher_code
            and banner_perks == [PERK_FREE_DRINK]
            and r_bpng is not None
            and r_bpng.status_code == 200
            and r_bpng.content.startswith(PNG_MAGIC),
            f"HTTP {r_ban.status_code}, banner_found={matched_banner is not None}, voucherCode={banner_voucher}, "
            f"bonusPerks={banner_perks}, posterImageUrl={banner_poster_url}",
        )

        # =====================================================================
        # STEP 4: CUSTOMER MULTI-SLOT HOLD (60% FLOOR CLAMP) + CONFIRM + VIETQR + PAYMENTCONFIRMED
        # =====================================================================
        log_section("STEP 4: Customer Multi-Slot Hold (09:00 + 18:00) + 60% Floor Clamp + Confirm + VietQR + PaymentConfirmed")

        # Sync dynamic slot prices for Field 1 (base=200k): 09:00 = 150k (-25%), 18:00 = 220k (+10%)
        dyn_payload = {
            "proposalCode": dyn_proposal_code,
            "versionTag": "v1",
            "approvedBy": "qa_phase3_verifier",
            "bookingDate": test_play_date,
            "branchId": 1,
            "minGuardrailPct": 60,
            "maxGuardrailPct": 110,
            "items": [
                {
                    "fieldId": FIELD_ID,
                    "branchId": 1,
                    "bookingDate": test_play_date,
                    "startTime": "09:00",
                    "endTime": "10:00",
                    "basePrice": EXPECTED_BASE_PRICE,
                    "effectivePrice": 150000,
                    "changePercent": -25.0,
                    "ruleCode": "RULE_4_LOW_OCCUPANCY",
                    "ruleName": "Off-peak morning -25%",
                },
                {
                    "fieldId": FIELD_ID,
                    "branchId": 1,
                    "bookingDate": test_play_date,
                    "startTime": "18:00",
                    "endTime": "19:00",
                    "basePrice": EXPECTED_BASE_PRICE,
                    "effectivePrice": 220000,
                    "changePercent": 10.0,
                    "ruleCode": "RULE_2_PEAK_HOUR",
                    "ruleName": "Evening peak +10%",
                },
            ],
        }
        r_sync_dyn = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/slot-prices/sync",
            headers={"x-internal-secret": INTERNAL_SECRET},
            json=dyn_payload,
            timeout=10,
        )
        synced_dynamic_date = test_play_date
        log_step(
            "Step 4.1 Sync Dynamic Prices for Field 1 (09:00=150,000d -25%, 18:00=220,000d +10%)",
            r_sync_dyn.status_code == 200 and (r_sync_dyn.json() or {}).get("success") is True,
            f"HTTP {r_sync_dyn.status_code}, play_date={test_play_date}",
        )

        # Customer multi-slot hold combining 09:00-10:00 + 18:00-19:00 with campaign voucher
        r_hold = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "voucherCode": created_voucher_code,
                "slots": [
                    {"startTime": "09:00", "endTime": "10:00"},
                    {"startTime": "18:00", "endTime": "19:00"},
                ],
            },
            timeout=10,
        )
        hold_json = r_hold.json() if r_hold.status_code in (200, 201) else {}
        created_hold_token = hold_json.get("holdToken")
        lock_token = hold_json.get("lockToken")
        sb = hold_json.get("slotBreakdown") or []
        slot_09 = next((s for s in sb if str(s.get("startTime", "")).startswith("09:00")), None)
        slot_18 = next((s for s in sb if str(s.get("startTime", "")).startswith("18:00")), None)

        hold_ok = (
            r_hold.status_code in (200, 201)
            and bool(created_hold_token)
            and slot_09 is not None
            and float(slot_09.get("finalSlotPrice") or 0) == 120000.0
            and slot_09.get("floorClamped") is True
            and slot_09.get("voucherApplied") is True
            and slot_18 is not None
            and float(slot_18.get("finalSlotPrice") or 0) == 220000.0
            and slot_18.get("voucherApplied") is False
            and slot_18.get("floorClamped") is False
            and float(hold_json.get("lockedPrice") or 0) == 340000.0
            and hold_json.get("floorClamped") is True
            and hold_json.get("bonusPerks") == [PERK_FREE_DRINK]
        )
        log_step(
            "Step 4.2 Customer Multi-Slot Hold -> 09:00 Clamped 120,000d, 18:00 Stays 220,000d, Total == 340,000d + Perks",
            hold_ok,
            f"HTTP {r_hold.status_code}, lockedPrice={hold_json.get('lockedPrice')}, floorClamped={hold_json.get('floorClamped')}, "
            f"bonusPerks={hold_json.get('bonusPerks')}, slot09_final={slot_09.get('finalSlotPrice') if slot_09 else None}, "
            f"slot18_final={slot_18.get('finalSlotPrice') if slot_18 else None}",
        )

        # Confirm booking using holdToken
        r_conf = requests.post(
            f"{GATEWAY_URL}/api/booking/confirm",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "holdToken": created_hold_token,
                "lockToken": lock_token,
                "slots": [
                    {"startTime": "09:00", "endTime": "10:00"},
                    {"startTime": "18:00", "endTime": "19:00"},
                ],
                "customerName": "QA Phase 3 Full E2E Customer",
                "customerPhone": "0909888777",
                "notes": "Phase 3 Full E2E Marketing Workflow Verification",
            },
            timeout=10,
        )
        conf_json = r_conf.json() if r_conf.status_code in (200, 201) else {}
        created_booking_id = conf_json.get("bookingId")
        booking_code = conf_json.get("bookingCode")
        if r_conf.status_code in (200, 201):
            created_hold_token = None  # Hold consumed on confirm

        log_step(
            "Step 4.3 Confirm Booking (POST /api/booking/confirm) -> total_price == 340,000d",
            r_conf.status_code in (200, 201)
            and conf_json.get("success") is True
            and bool(created_booking_id)
            and float(conf_json.get("finalPrice") or conf_json.get("lockedPrice") or 0) == 340000.0
            and conf_json.get("bonusPerks") == [PERK_FREE_DRINK],
            f"HTTP {r_conf.status_code}, bookingId={created_booking_id}, bookingCode={booking_code}, "
            f"finalPrice={conf_json.get('finalPrice')}, bonusPerks={conf_json.get('bonusPerks')}",
        )

        # Verify GET /api/bookings/:id/payment-status reports exact 340,000d + bonusPerks + floor_clamped
        r_pstat = requests.get(
            f"{GATEWAY_URL}/api/bookings/{created_booking_id}/payment-status",
            headers=user_auth["headers"],
            timeout=10,
        )
        ps = r_pstat.json() if r_pstat.status_code == 200 else {}
        log_step(
            "Step 4.4 GET /api/bookings/:id/payment-status Reports Exact 340,000d + bonusPerks + floor_clamped",
            r_pstat.status_code == 200
            and float(ps.get("total_price") or 0) == 340000.0
            and ps.get("bonusPerks") == [PERK_FREE_DRINK]
            and ps.get("floor_clamped") is True
            and ps.get("is_price_locked") is True,
            f"HTTP {r_pstat.status_code}, total_price={ps.get('total_price')}, floor_clamped={ps.get('floor_clamped')}, "
            f"bonusPerks={ps.get('bonusPerks')}, applied_campaign_code={ps.get('applied_campaign_code')}",
        )

        # Verify VietQR payment request via Gateway Port 5000 (3-payment-service) matches exact 340,000d!
        r_vqr = requests.post(
            f"{GATEWAY_URL}/api/payment/request",
            headers=user_auth["headers"],
            json={"bookingId": created_booking_id},
            timeout=10,
        )
        vqr = r_vqr.json() if r_vqr.status_code == 200 else {}
        created_payment_id = vqr.get("paymentId")
        qr_url_str = str(vqr.get("qrUrl") or "")
        log_step(
            "Step 4.5 POST /api/payment/request (VietQR) Amount Matches Locked 340,000d 100%",
            r_vqr.status_code == 200
            and vqr.get("success") is True
            and float(vqr.get("amount") or 0) == 340000.0
            and "amount=340000" in qr_url_str,
            f"HTTP {r_vqr.status_code}, paymentId={created_payment_id}, amount={vqr.get('amount')}, qrUrl_has_340000={'amount=340000' in qr_url_str}",
        )

        # Trigger PaymentConfirmed -> verify booking becomes paid / confirmed
        r_pay = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/payment-confirmed",
            headers={"x-internal-secret": INTERNAL_SECRET},
            json={
                "bookingId": created_booking_id,
                "bookingCode": booking_code,
                "transactionId": f"TX_P3_{run_suffix}",
                "paymentMethod": "QR_BANKING",
                "amount": 340000,
            },
            timeout=10,
        )
        pay_json = r_pay.json() if r_pay.status_code == 200 else {}

        r_pstat2 = requests.get(
            f"{GATEWAY_URL}/api/bookings/{created_booking_id}/payment-status",
            headers=user_auth["headers"],
            timeout=10,
        )
        ps2 = r_pstat2.json() if r_pstat2.status_code == 200 else {}
        log_step(
            "Step 4.6 PaymentConfirmed -> Booking Status == 'paid' / 'confirmed' & Metrics Updated",
            r_pay.status_code == 200
            and pay_json.get("idempotent") is False
            and pay_json.get("metricsUpdated") is True
            and r_pstat2.status_code == 200
            and ps2.get("payment_status") == "paid"
            and ps2.get("status") == "confirmed",
            f"pay_http={r_pay.status_code}, metricsUpdated={pay_json.get('metricsUpdated')}, "
            f"payment_status={ps2.get('payment_status')}, status={ps2.get('status')}",
        )

        # =====================================================================
        # STEP 5: STAFF 1-TIME QR CHECK-IN PERKS DELIVERY + ANTI-FRAUD + LIVE ADMIN METRICS
        # =====================================================================
        log_section("STEP 5: Staff 1-Time QR Check-in Perks Delivery + Anti-Fraud 2nd Scan + Live Admin Metrics")

        r_qr = requests.get(
            f"{GATEWAY_URL}/api/check-ins/booking/{created_booking_id}",
            headers=user_auth["headers"],
            timeout=10,
        )
        qr_json = r_qr.json() if r_qr.status_code == 200 else {}
        qr_token = qr_json.get("token") or (qr_json.get("data") or {}).get("qr_checkin_token")
        log_step(
            "Step 5.1 Fetch QR Check-in Token (GET /api/check-ins/booking/:bookingId)",
            r_qr.status_code == 200 and bool(qr_token),
            f"HTTP {r_qr.status_code}, bookingId={created_booking_id}, token={qr_token}",
        )

        # Staff (Role 2) Scan #1 -> HTTP 200 + campaignReward bonusPerks delivered
        r_scan1 = requests.post(
            f"{GATEWAY_URL}/api/check-ins/scan",
            headers=staff_auth["headers"],
            json={"token": qr_token},
            timeout=10,
        )
        s1 = r_scan1.json() if r_scan1.status_code == 200 else {}
        reward = s1.get("campaignReward") or {}
        log_step(
            "Step 5.2 Staff Scan #1 -> HTTP 200, is_used==1, campaignReward Bonus Perks Delivered",
            r_scan1.status_code == 200
            and s1.get("success") is True
            and s1.get("is_used") == 1
            and reward.get("hasBonusPerks") is True
            and reward.get("bonusPerks") == [PERK_FREE_DRINK]
            and reward.get("perksDelivered") is True,
            f"HTTP {r_scan1.status_code}, is_used={s1.get('is_used')}, campaignReward={json.dumps(reward, ensure_ascii=False)}",
        )

        # Staff Scan #2 -> HTTP 400 Anti-Fraud Rejection
        r_scan2 = requests.post(
            f"{GATEWAY_URL}/api/check-ins/scan",
            headers=staff_auth["headers"],
            json={"token": qr_token},
            timeout=10,
        )
        log_step(
            "Step 5.3 Staff Scan #2 (Same QR Token) -> HTTP 400 Anti-Fraud Rejection",
            r_scan2.status_code == 400,
            f"HTTP {r_scan2.status_code}, body={r_scan2.text[:160]}",
        )

        # Admin calls GET /api/ai/marketing/campaigns -> used_count >= 1 & revenue_generated >= 340000
        r_ai_list = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns?limit=50",
            headers=admin_auth["headers"],
            timeout=15,
        )
        ai_camps = (r_ai_list.json() or {}).get("campaigns") or []
        ai_camp = next((c for c in ai_camps if c.get("campaign_code") == created_campaign_code), None)
        used_cnt = int((ai_camp or {}).get("used_count") or 0)
        rev_gen = float((ai_camp or {}).get("revenue_generated") or 0.0)
        log_step(
            "Step 5.4 Admin GET /api/ai/marketing/campaigns Live Metrics (used_count >= 1, revenue_generated >= 340,000d)",
            r_ai_list.status_code == 200 and ai_camp is not None and used_cnt >= 1 and rev_gen >= 340000.0,
            f"HTTP {r_ai_list.status_code}, campaign_code={created_campaign_code}, used_count={used_cnt}, revenue_generated={rev_gen:,.0f}d",
        )

        # =====================================================================
        # STEP 6: REVOKE -> AUTO-REMOVE FROM PUBLIC HOMEPAGE BANNERS + CLEAN TEARDOWN
        # =====================================================================
        log_section("STEP 6: Admin Revoke -> Auto-Remove from Homepage Banners + Clean Teardown")

        r_rev = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_code}/revoke",
            headers=admin_auth["headers"],
            json={"reason": "Phase 3 Full E2E Acceptance Revoke Test"},
            timeout=15,
        )
        rev_json = r_rev.json() if r_rev.status_code == 200 else {}
        log_step(
            "Step 6.1 Admin POST /api/ai/marketing/campaigns/{code}/revoke -> HTTP 200, status == 'REVOKED'",
            r_rev.status_code == 200 and rev_json.get("status") == "REVOKED",
            f"HTTP {r_rev.status_code}, status={rev_json.get('status')}, sync_status={rev_json.get('sync_status')}",
        )

        r_ban_after = requests.get(
            f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_BANNER",
            timeout=10,
        )
        banners_after = (r_ban_after.json() or {}).get("banners") or []
        still_present = any(
            b.get("campaignCode") == created_campaign_code or b.get("voucherCode") == created_voucher_code
            for b in banners_after
        )
        log_step(
            "Step 6.2 PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER -> Revoked Campaign GONE Immediately",
            r_ban_after.status_code == 200 and not still_present,
            f"HTTP {r_ban_after.status_code}, total_active_banners={len(banners_after)}, still_present={still_present}",
        )

    finally:
        log_section("CLEANUP: Tearing Down Temporary Phase 3 DB Rows (Booking/Payment/AI/SQLite) & PNG Posters")

        # 1. Revoke dynamic slot prices synced for test_play_date
        if synced_dynamic_date:
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/bookings/internal/slot-prices/revoke",
                    headers={"x-internal-secret": INTERNAL_SECRET},
                    json={"bookingDate": synced_dynamic_date, "fieldId": FIELD_ID, "branchId": 1},
                    timeout=10,
                )
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] Dynamic price revoke cleanup error: {exc}{C.RESET}")

        # 2. Release hold if still active
        if created_hold_token:
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/booking-holds/release",
                    headers=user_auth["headers"],
                    json={"holdToken": created_hold_token},
                    timeout=10,
                )
            except Exception:
                pass

        # 3. Clean sporty_booking_db temporary rows
        try:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor() as cur:
                    if created_booking_id:
                        cur.execute("DELETE FROM dbo.check_ins WHERE booking_id = %s", (created_booking_id,))
                        cur.execute("DELETE FROM dbo.booking_items WHERE booking_id = %s", (created_booking_id,))
                        cur.execute("DELETE FROM dbo.bookings WHERE id = %s", (created_booking_id,))
                    if created_campaign_code:
                        cur.execute("DELETE FROM dbo.booking_holds WHERE applied_campaign_code = %s", (created_campaign_code,))
                        cur.execute("DELETE FROM dbo.pricing_locks WHERE applied_campaign_code = %s", (created_campaign_code,))
                        cur.execute("DELETE FROM dbo.promotions WHERE campaign_code = %s", (created_campaign_code,))
                    if created_voucher_code:
                        cur.execute("DELETE FROM dbo.booking_holds WHERE applied_voucher_code = %s", (created_voucher_code,))
                        cur.execute("DELETE FROM dbo.pricing_locks WHERE applied_voucher_code = %s", (created_voucher_code,))
                        cur.execute(
                            "DELETE FROM dbo.promotions WHERE code = %s OR voucher_code = %s",
                            (created_voucher_code, created_voucher_code),
                        )
                    if created_promotion_id:
                        cur.execute("DELETE FROM dbo.promotions WHERE id = %s", (created_promotion_id,))
                    if synced_dynamic_date:
                        cur.execute(
                            "DELETE FROM dbo.ActiveSlotPrices WHERE booking_date = %s AND proposal_code = %s",
                            (synced_dynamic_date, dyn_proposal_code),
                        )
                conn_bk.commit()
                log_step(
                    "Cleanup 6.3 Cleaned Temporary QA Rows in sporty_booking_db",
                    True,
                    f"bookingId={created_booking_id}, promotionId={created_promotion_id}, campaign={created_campaign_code}",
                )
            finally:
                conn_bk.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_booking_db cleanup warning: {exc}{C.RESET}")

        # 4. Clean sporty_payment_db temporary payment row
        if created_booking_id or created_payment_id:
            try:
                conn_pm = mssql_connect(os.getenv("PAYMENT_DB_NAME", "sporty_payment_db"))
                try:
                    with conn_pm.cursor() as cur:
                        if created_payment_id:
                            cur.execute("DELETE FROM dbo.payments WHERE id = %s", (created_payment_id,))
                        if created_booking_id:
                            cur.execute("DELETE FROM dbo.payments WHERE booking_id = %s", (created_booking_id,))
                    conn_pm.commit()
                    log_step(
                        "Cleanup 6.4 Cleaned Temporary QA Payment Row in sporty_payment_db",
                        True,
                        f"paymentId={created_payment_id}, bookingId={created_booking_id}",
                    )
                finally:
                    conn_pm.close()
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] sporty_payment_db cleanup warning: {exc}{C.RESET}")

        # 5. Clean sporty_ai_db temporary campaign
        if created_campaign_code:
            cleaned_ai = False
            try:
                r_del = requests.delete(
                    f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_code}",
                    headers=admin_auth["headers"],
                    timeout=10,
                )
                cleaned_ai = r_del.status_code in (200, 404)
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] AI campaign delete warning: {exc}{C.RESET}")
            log_step(
                "Cleanup 6.5 Cleaned Temporary QA Campaign in sporty_ai_db",
                cleaned_ai,
                f"campaign_code={created_campaign_code}",
            )

        # 6. Clean SQLite observability traces & active learning rows
        try:
            sconn = sqlite3.connect(str(OBSERVABILITY_DB), timeout=5.0)
            try:
                if created_campaign_code:
                    sconn.execute("DELETE FROM ai_marketing_active_learning WHERE campaign_code = ?", (created_campaign_code,))
                for tid in recorded_trace_ids:
                    sconn.execute("DELETE FROM ai_execution_traces WHERE trace_id = ?", (tid,))
                sconn.commit()
            finally:
                sconn.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] SQLite observability cleanup warning: {exc}{C.RESET}")

        # 7. Remove temporary poster PNG files
        removed_pngs = 0
        for fname in created_poster_files:
            p = POSTERS_DIR / fname
            if p.is_file():
                try:
                    p.unlink()
                    removed_pngs += 1
                except Exception:
                    pass
        if created_poster_files:
            log_step(
                "Cleanup 6.6 Removed Temporary QA Poster .PNG Files",
                True,
                f"removed={removed_pngs}/{len(created_poster_files)}",
            )

    elapsed_total = round(time.perf_counter() - t_suite_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 86}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL 6 PHASE 3 FULL E2E WORKFLOW STEPS PASSED 100%! (Total Time: {elapsed_total}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 86}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_phase3_full_e2e()
    except Exception as e:
        print(f"\n{C.BOLD}{C.RED}PHASE 3 FULL E2E VERIFICATION FAILED: {e}{C.RESET}")
        sys.exit(1)
