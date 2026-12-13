"""
=============================================================================
SPORTY SYSTEM - PHASE 2 ACCEPTANCE & INTEGRATION TEST SUITE:
BOOKING PROMO SYNC, 60% ANTI-DOUBLE-DISCOUNT FLOOR, IN-FLIGHT HOLD PROTECTION,
IDEMPOTENT PAYMENT METRICS, ONE-TIME QR BONUS PERKS & STRICT RBAC MATRIX
File: datasets-and-tests/test_phase2_booking_promo_perks_sync.py

STRICTLY VERIFIES ALL 6 PHASE 2 FLOWS VIA API GATEWAY (PORT 5000):
- Flow 1: Stage 5 Sync -> SYNCED_BOOKING_SERVICE + PUBLIC GET /api/promotions/active-banners
          (< 50ms warmed, NO Auth) + Valid .PNG posterImageUrl via Gateway
- Flow 2: Anti-Double-Discount 60% Floor Guardrail & Multi-Slot Per-Slot Voucher
          (Field 1 base=200k; 09:00 dynamic=150k (-25%) + -25% voucher -> clamped 120,000d;
           18:00 dynamic=220k (+10%) outside 08:00-11:00 -> stays 220,000d;
           lockedPrice == 340,000d, bonusPerks == ["Mien phi nuoc uong"]) + clean release
- Flow 3: In-Flight Hold Protection Across end_at (6s short-lived campaign)
          + Active Banners auto-expiry + Expired new-hold HTTP 400 rejection
          + Confirm booking preserves exact frozen lockedPrice
          + Double PaymentConfirmed idempotency (used_count +1 not +2, revenue == paidAmount)
          + Live metrics reflected in GET /api/ai/marketing/campaigns
- Flow 4: One-Time QR Check-in & Bonus Perks Delivery (Staff Role 2)
          (Scan #1 -> HTTP 200, is_used == 1, campaignReward.hasBonusPerks == True,
           perksDelivered == True, staffAlertMessage mentions "Mien phi nuoc uong";
           Scan #2 -> HTTP 400 anti-fraud rejection)
- Flow 5: Strict RBAC Matrix (User 403 on check-ins/scan, External 403 on internal/sync-campaign,
          Unauth 401 on promotions/validate & booking-holds/hold, User 403 on campaign-metrics
          & campaigns/{code}/revoke) + Admin Revoke E2E check
- Flow 6: Database-per-Service 0 Cross-DB FKs + Frontend Baseline SHA-256 Zero-Diff Proof
          + Full Clean Teardown of all QA artifacts
=============================================================================
"""

import hashlib
import json
import os
import random
import sqlite3
import subprocess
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
OBSERVABILITY_DB = AI_SERVICE_DIR / "data" / "ai_observability.db"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"

load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
CATALOG_URL = "http://127.0.0.1:5001"
BOOKING_URL = "http://127.0.0.1:5002"
AI_URL = "http://127.0.0.1:5004"

INTERNAL_SECRET = os.getenv("INTERNAL_SERVICE_SECRET", "sporty_internal_secret_2026")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

FIELD_ID = 1  # San bong co nhan tao A (Branch 1, Bong Da, base_price = 200,000d)
EXPECTED_BASE_PRICE = 200000
PERK_FREE_DRINK = "Miễn phí nước uống"

# Exact baseline SHA-256 fingerprint captured BEFORE any Phase 2 author completed
FRONTEND_BASELINE = {
    "file_count": 83,
    "manifest_sha256": "72b4a69c3b4e2c1ff3e92f6ceb908011c8a189235260fbc7eba29800658f9f62",
    "git_status_sha256": "eff89a91f5146df5ce4188a269b5dac091c3f0ae8d7188bb1aa53deb5ad53e67",
    "git_diff_sha256": "1c54a080ed42fa1b1b6f41cbe481c926697ce19c0caccda1b29e26b68fe7f36f",
    "untracked_count": 19,
    "untracked_sha256": "0faeb81cfdc73a1dc3521e7cea3263ccf5415a75eb065817b16644ccc70cba14",
}


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 84}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 84}{C.RESET}")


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


def compute_frontend_fingerprint() -> Dict[str, Any]:
    fe = REPO_ROOT / "frontend"
    status = subprocess.check_output(["git", "status", "--porcelain", "frontend"], cwd=str(REPO_ROOT))
    diff = subprocess.check_output(["git", "diff", "--", "frontend"], cwd=str(REPO_ROOT))
    untracked = (
        subprocess.check_output(["git", "ls-files", "--others", "--exclude-standard", "frontend"], cwd=str(REPO_ROOT))
        .decode("utf-8")
        .splitlines()
    )
    skip = {"node_modules", ".next", "dist", "build", ".vite"}
    entries: List[str] = []
    for dp, dn, fn in os.walk(fe):
        dn[:] = sorted(d for d in dn if d not in skip)
        for f in sorted(fn):
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, str(REPO_ROOT)).replace(os.sep, "/")
            with open(p, "rb") as fh:
                h = hashlib.sha256(fh.read()).hexdigest()
            entries.append(f"{h}  {rel}")

    untracked_entries: List[str] = []
    for rel in sorted(untracked):
        p = REPO_ROOT / rel
        if p.is_file():
            h = hashlib.sha256(p.read_bytes()).hexdigest()
            untracked_entries.append(f"{h}  {rel}")

    return {
        "file_count": len(entries),
        "manifest_sha256": hashlib.sha256("\n".join(entries).encode("utf-8")).hexdigest(),
        "git_status_sha256": hashlib.sha256(status).hexdigest(),
        "git_diff_sha256": hashlib.sha256(diff).hexdigest(),
        "untracked_count": len(untracked_entries),
        "untracked_sha256": hashlib.sha256("\n".join(untracked_entries).encode("utf-8")).hexdigest(),
    }


def fmt_local_iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def run_phase2_suite() -> None:
    log_section("SPORTY PHASE 2 VERIFICATION: BOOKING PROMO SYNC, 60% FLOOR, IN-FLIGHT HOLD, QR PERKS & RBAC")
    t_suite_start = time.perf_counter()

    # Clean future play date inside campaign window (avoid colliding with 2026-11-26 in pricing E2E)
    now_local = datetime.now()
    test_play_date = (now_local + timedelta(days=4)).strftime("%Y-%m-%d")
    run_suffix = f"{int(time.time()) % 100000}_{random.randint(100, 999)}"

    flow1_campaign_code = f"CAMP_20261124_LHVH_{run_suffix}"
    flow1_voucher_code = f"LHVH25_{run_suffix}"[:24].upper()
    flow3_campaign_code = f"CAMP_SHORT6S_{run_suffix}"
    flow3_voucher_code = f"FLASH6S_{run_suffix}"[:24].upper()

    # Track QA artifacts for 100% clean teardown
    created_campaign_codes: List[str] = []
    created_promotion_ids: Set[int] = set()
    created_voucher_codes: Set[str] = set()
    created_booking_ids: List[int] = []
    created_hold_tokens: List[str] = []
    created_poster_files: Set[str] = set()
    recorded_trace_ids: List[str] = []
    synced_dynamic_dates: Set[str] = set()

    admin_auth = login("admin", "123456")
    staff_auth = login("staff", "123456")
    user_auth = login("user", "123456")
    log_step(
        "Setup 0.1 Auth Login (Admin Role 1, Staff Role 2, User Role 3)",
        admin_auth["user"].get("role_id") == 1
        and staff_auth["user"].get("role_id") == 2
        and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, staff_id={staff_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}",
    )

    # Verify Field 1 base_price = 200,000d from Catalog Service (Port 5001)
    r_field1 = requests.get(f"{CATALOG_URL}/api/fields/{FIELD_ID}", timeout=10)
    f1_data = (r_field1.json() or {}).get("data") or {}
    f1_price = float(f1_data.get("price_per_hour") or 0)
    f1_branch = int(f1_data.get("branch_id") or 0)
    log_step(
        "Setup 0.2 Verify Field 1 Catalog Anchor Base Price == 200,000d (Port 5001)",
        r_field1.status_code == 200 and f1_price == EXPECTED_BASE_PRICE and f1_branch == 1,
        f"name='{f1_data.get('name')}', branch_id={f1_branch}, type='{f1_data.get('type')}', base_price={f1_price:,.0f}d, play_date={test_play_date}",
    )

    try:
        # =====================================================================
        # FLOW 1: STAGE 5 SYNC + PUBLIC ACTIVE BANNERS (< 50ms) + PNG URL
        # =====================================================================
        log_section("FLOW 1: Stage 5 Sync -> SYNCED_BOOKING_SERVICE + Public Active Banners (< 50ms) + PNG")

        start_dt_1 = now_local - timedelta(minutes=10)
        end_dt_1 = now_local + timedelta(days=5)

        draft1_payload = {
            "campaign_code": flow1_campaign_code,
            "source_mode": "ADMIN_IDEA_COPILOT",
            "admin_idea_prompt": (
                "Sắp đến lễ hội văn hóa tại Quận 1, tổ chức chiến dịch bóng đá và cầu lông "
                "ca sáng 08:00-11:00 giảm 25% và tặng kèm Miễn phí nước uống cho mọi đội đặt sân"
            ),
            "branch_id": 1,
            "branch_name": "SPORTY Quận 1",
            "sport_types": "Bóng đá, Cầu lông",
            "applicable_time_window": "08:00-11:00",
            "start_at": fmt_local_iso(start_dt_1),
            "end_at": fmt_local_iso(end_dt_1),
            "discount_percent": 25,
            "voucher_code": flow1_voucher_code,
            "bonus_perks": [PERK_FREE_DRINK],
            "price_floor_pct": 60.0,
            "allow_floor_override": False,
            "target_placements": ["HOMEPAGE_BANNER", "COURT_GRID"],
            "poster_theme": "festival_gold",
        }

        r_draft1 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json=draft1_payload,
            timeout=60,
        )
        d1 = r_draft1.json() if "application/json" in r_draft1.headers.get("content-type", "") else {}
        camp1 = d1.get("campaign") or {}
        actual_code_1 = d1.get("campaign_code") or camp1.get("campaign_code") or flow1_campaign_code
        actual_voucher_1 = str(camp1.get("voucher_code") or flow1_voucher_code).strip().upper()
        created_campaign_codes.append(actual_code_1)
        created_voucher_codes.add(actual_voucher_1)
        if d1.get("trace_id"):
            recorded_trace_ids.append(d1["trace_id"])
        p1_path = str(d1.get("poster_image_path") or camp1.get("poster_image_path") or "")
        if p1_path:
            created_poster_files.add(p1_path.rsplit("/", 1)[-1])

        log_step(
            "Flow 1.1 Create Cultural Festival Draft via Gateway (Admin JWT)",
            r_draft1.status_code == 200 and d1.get("success") is True and bool(actual_code_1),
            f"HTTP {r_draft1.status_code}, campaign_code={actual_code_1}, voucher={actual_voucher_1}, poster={p1_path}",
        )

        # Approve (MCP Stage 5 -> Sync to 2-booking-service)
        r_app1 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{actual_code_1}/approve",
            headers=admin_auth["headers"],
            json={
                "usage_limit": 50,
                "play_date_from": now_local.strftime("%Y-%m-%d"),
                "play_date_to": (now_local + timedelta(days=5)).strftime("%Y-%m-%d"),
            },
            timeout=20,
        )
        app1 = r_app1.json() if "application/json" in r_app1.headers.get("content-type", "") else {}
        if app1.get("trace_id"):
            recorded_trace_ids.append(app1["trace_id"])
        bsync1 = app1.get("booking_sync") or {}
        promo_id_1 = bsync1.get("promotionId") or app1.get("booking_promotion_id")
        if promo_id_1:
            created_promotion_ids.add(int(promo_id_1))

        log_step(
            "Flow 1.2 Approve Campaign -> sync_status == 'SYNCED_BOOKING_SERVICE'",
            r_app1.status_code == 200
            and app1.get("success") is True
            and app1.get("sync_status") == "SYNCED_BOOKING_SERVICE",
            f"HTTP {r_app1.status_code}, status={app1.get('status')}, sync_status={app1.get('sync_status')}, "
            f"lifecycle={app1.get('lifecycle_status') or bsync1.get('lifecycleStatus')}, promoId={promo_id_1}",
        )

        # Call PUBLIC GET /api/promotions/active-banners (NO Auth Header!) — measure cold + warmed latency
        t0 = time.perf_counter()
        r_ban_cold = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10)
        cold_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        warmed_times: List[float] = []
        r_ban = r_ban_cold
        for _ in range(3):
            tw = time.perf_counter()
            r_ban = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10)
            warmed_times.append(round((time.perf_counter() - tw) * 1000.0, 2))
        warmed_min_ms = min(warmed_times)
        warmed_avg_ms = round(sum(warmed_times) / len(warmed_times), 2)

        ban_json = r_ban.json() if r_ban.status_code == 200 else {}
        banners = ban_json.get("banners") or ban_json.get("data") or []
        matched_banner = next(
            (b for b in banners if b.get("campaignCode") == actual_code_1 or b.get("voucherCode") == actual_voucher_1),
            None,
        )

        log_step(
            "Flow 1.3 PUBLIC GET /api/promotions/active-banners (NO Auth) -> HTTP 200 & Latency < 50ms",
            r_ban.status_code == 200 and warmed_min_ms < 50.0 and matched_banner is not None,
            f"HTTP {r_ban.status_code}, cold={cold_ms}ms, warmed_runs={warmed_times}ms (min={warmed_min_ms}ms, avg={warmed_avg_ms}ms), "
            f"total_banners={len(banners)}, found={matched_banner is not None}",
        )

        banner_poster_url = str((matched_banner or {}).get("posterImageUrl") or "")
        banner_perks = (matched_banner or {}).get("bonusPerks") or []
        full_poster_url = (
            banner_poster_url
            if banner_poster_url.startswith("http")
            else f"{GATEWAY_URL}{banner_poster_url if banner_poster_url.startswith('/') else '/' + banner_poster_url}"
        )
        r_png = requests.get(full_poster_url, timeout=15)
        png_bytes = r_png.content
        log_step(
            "Flow 1.4 Synced Banner posterImageUrl Returns Valid \\x89PNG via Public Gateway + Bonus Perks Intact",
            r_png.status_code == 200
            and "image/png" in str(r_png.headers.get("content-type", "")).lower()
            and png_bytes.startswith(PNG_MAGIC)
            and len(png_bytes) > 10000
            and PERK_FREE_DRINK in banner_perks,
            f"posterImageUrl={banner_poster_url}, HTTP {r_png.status_code}, size={len(png_bytes):,}B, bonusPerks={banner_perks}",
        )

        # =====================================================================
        # FLOW 2: ANTI-DOUBLE-DISCOUNT 60% FLOOR GUARDRAIL & MULTI-SLOT PER-SLOT VOUCHER
        # =====================================================================
        log_section("FLOW 2: Anti-Double-Discount 60% Floor Guardrail & Multi-Slot Per-Slot Voucher")

        # Sync dynamic slot prices for Field 1 on test_play_date:
        #   09:00-10:00 = 150,000d (-25% of 200k)
        #   18:00-19:00 = 220,000d (+10% of 200k)
        dyn_payload = {
            "proposalCode": f"PROP_P2_FLOOR_{run_suffix}",
            "versionTag": "v1",
            "approvedBy": "qa_phase2_verifier",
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
        synced_dynamic_dates.add(test_play_date)
        log_step(
            "Flow 2.1 Sync Dynamic Slot Prices on Field 1 (09:00=150,000d -25%, 18:00=220,000d +10%)",
            r_sync_dyn.status_code == 200 and (r_sync_dyn.json() or {}).get("success") is True,
            f"HTTP {r_sync_dyn.status_code}, date={test_play_date}, field={FIELD_ID}",
        )

        # Validate preview via POST /api/promotions/validate (User JWT)
        r_val = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": actual_voucher_1,
                "fieldId": FIELD_ID,
                "branchId": 1,
                "sportType": "Bóng Đá",
                "date": test_play_date,
                "slots": [
                    {"startTime": "09:00", "endTime": "10:00", "basePrice": 200000, "dynamicEffectivePrice": 150000},
                    {"startTime": "18:00", "endTime": "19:00", "basePrice": 200000, "dynamicEffectivePrice": 220000},
                ],
            },
            timeout=10,
        )
        val_data = r_val.json() if r_val.status_code == 200 else {}
        log_step(
            "Flow 2.2 POST /api/promotions/validate Preview Matches 340,000d (Floor Clamped)",
            r_val.status_code == 200
            and float(val_data.get("finalTotalPrice") or 0) == 340000.0
            and val_data.get("floorClamped") is True,
            f"HTTP {r_val.status_code}, finalTotalPrice={val_data.get('finalTotalPrice')}, floorClamped={val_data.get('floorClamped')}",
        )

        # Call POST /api/booking-holds/hold combining 09:00-10:00 AND 18:00-19:00 with -25% morning voucher
        r_hold2 = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "voucherCode": actual_voucher_1,
                "slots": [
                    {"startTime": "18:00", "endTime": "19:00"},  # Intentionally unsorted to verify ascending sort
                    {"startTime": "09:00", "endTime": "10:00"},
                ],
            },
            timeout=10,
        )
        h2 = r_hold2.json() if r_hold2.status_code in (200, 201) else {}
        hold2_token = h2.get("holdToken")
        if hold2_token:
            created_hold_tokens.append(hold2_token)

        log_step(
            "Flow 2.3 POST /api/booking-holds/hold Multi-Slot with Morning Voucher",
            r_hold2.status_code in (200, 201) and bool(hold2_token),
            f"HTTP {r_hold2.status_code}, holdToken={hold2_token}, lockedPrice={h2.get('lockedPrice')}",
        )

        sb2 = h2.get("slotBreakdown") or []
        slot_09 = next((s for s in sb2 if str(s.get("startTime", "")).startswith("09:00")), None)
        slot_18 = next((s for s in sb2 if str(s.get("startTime", "")).startswith("18:00")), None)

        slot09_ok = (
            slot_09 is not None
            and float(slot_09.get("basePrice") or 0) == 200000.0
            and float(slot_09.get("dynamicEffectivePrice") or 0) == 150000.0
            and float(slot_09.get("rawDiscountedPrice") or 0) == 112500.0
            and float(slot_09.get("floorPrice") or 0) == 120000.0
            and float(slot_09.get("finalSlotPrice") or 0) == 120000.0
            and slot_09.get("floorClamped") is True
            and slot_09.get("voucherApplied") is True
            and float(slot_09.get("voucherDiscountAmount") or 0) == 30000.0
        )
        log_step(
            "Flow 2.4 Slot 09:00-10:00 Clamped at 60% Floor == 120,000d (floorClamped=True, NOT 112,500d)",
            slot09_ok,
            f"slot09={json.dumps(slot_09, ensure_ascii=False)}",
        )

        slot18_ok = (
            slot_18 is not None
            and float(slot_18.get("basePrice") or 0) == 200000.0
            and float(slot_18.get("dynamicEffectivePrice") or 0) == 220000.0
            and float(slot_18.get("finalSlotPrice") or 0) == 220000.0
            and slot_18.get("voucherApplied") is False
            and slot_18.get("floorClamped") is False
            and float(slot_18.get("voucherDiscountAmount") or 0) == 0.0
        )
        log_step(
            "Flow 2.5 Slot 18:00-19:00 Outside 08:00-11:00 Stays 220,000d (voucherApplied=False)",
            slot18_ok,
            f"slot18={json.dumps(slot_18, ensure_ascii=False)}",
        )

        total_ok = (
            float(h2.get("lockedPrice") or 0) == 340000.0
            and float(h2.get("finalLockedAmount") or 0) == 340000.0
            and float(h2.get("voucherDiscountAmount") or 0) == 30000.0
            and h2.get("floorClamped") is True
            and h2.get("bonusPerks") == [PERK_FREE_DRINK]
        )
        log_step(
            "Flow 2.6 Exact Multi-Slot Total lockedPrice == 340,000d & bonusPerks == ['Miễn phí nước uống']",
            total_ok,
            f"lockedPrice={h2.get('lockedPrice')}, discount={h2.get('voucherDiscountAmount')}, bonusPerks={h2.get('bonusPerks')}",
        )

        # Cleanly release Flow 2 hold
        r_rel2 = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/release",
            headers=user_auth["headers"],
            json={"holdToken": hold2_token},
            timeout=10,
        )
        if r_rel2.status_code == 200 and hold2_token in created_hold_tokens:
            created_hold_tokens.remove(hold2_token)
        log_step(
            "Flow 2.7 Release Multi-Slot Hold Cleanly",
            r_rel2.status_code == 200,
            f"HTTP {r_rel2.status_code}, released holdToken={hold2_token}",
        )

        # =====================================================================
        # FLOW 3: IN-FLIGHT HOLD PROTECTION ACROSS end_at + PAYMENTCONFIRMED + IDEMPOTENT METRICS
        # =====================================================================
        log_section("FLOW 3: In-Flight Hold Protection Across end_at (6s) + PaymentConfirmed + Idempotent Metrics")

        # Step 3.1: Create campaign in 4-ai-service first (so live metrics appear in GET /api/ai/marketing/campaigns)
        init_start_3 = datetime.now() - timedelta(minutes=2)
        init_end_3 = datetime.now() + timedelta(minutes=15)
        r_draft3 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": flow3_campaign_code,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "admin_idea_prompt": (
                    "Flash deal bóng đá sáng 08:00-11:00 tại Quận 1 giảm 25% kèm Miễn phí nước uống "
                    "áp dụng thử nghiệm bảo vệ giữ chỗ xuyên end_at"
                ),
                "branch_id": 1,
                "branch_name": "SPORTY Quận 1",
                "sport_types": "Bóng đá",
                "applicable_time_window": "08:00-11:00",
                "start_at": fmt_local_iso(init_start_3),
                "end_at": fmt_local_iso(init_end_3),
                "discount_percent": 25,
                "voucher_code": flow3_voucher_code,
                "bonus_perks": [PERK_FREE_DRINK],
                "target_placements": ["HOMEPAGE_BANNER", "COURT_GRID"],
                "poster_theme": "emerald_stadium",
            },
            timeout=60,
        )
        d3 = r_draft3.json() if r_draft3.status_code == 200 else {}
        camp3 = d3.get("campaign") or {}
        actual_code_3 = d3.get("campaign_code") or camp3.get("campaign_code") or flow3_campaign_code
        actual_voucher_3 = str(camp3.get("voucher_code") or flow3_voucher_code).strip().upper()
        created_campaign_codes.append(actual_code_3)
        created_voucher_codes.add(actual_voucher_3)
        if d3.get("trace_id"):
            recorded_trace_ids.append(d3["trace_id"])
        p3_path = str(d3.get("poster_image_path") or camp3.get("poster_image_path") or "")
        if p3_path:
            created_poster_files.add(p3_path.rsplit("/", 1)[-1])

        log_step(
            "Flow 3.1 Create Short-Lived Campaign Draft in 4-ai-service",
            r_draft3.status_code == 200 and d3.get("success") is True,
            f"HTTP {r_draft3.status_code}, code={actual_code_3}, voucher={actual_voucher_3}",
        )

        # Now tightly set end_at = NOW + 6 seconds via PUT + Approve (Stage 5 Sync)!
        short_now = datetime.now()
        short_start = short_now - timedelta(seconds=60)
        short_end = short_now + timedelta(seconds=6)
        r_put3 = requests.put(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{actual_code_3}",
            headers=admin_auth["headers"],
            json={
                "start_at": fmt_local_iso(short_start),
                "end_at": fmt_local_iso(short_end),
                "applicable_time_window": "08:00-11:00",
                "bonus_perks": [PERK_FREE_DRINK],
                "rerender_poster": False,
                "latest_revision_note": "Set exact 6-second expiry window for Phase 2 In-flight Hold test",
            },
            timeout=15,
        )
        if r_put3.status_code == 200 and (r_put3.json() or {}).get("trace_id"):
            recorded_trace_ids.append(r_put3.json()["trace_id"])

        r_app3 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{actual_code_3}/approve",
            headers=admin_auth["headers"],
            json={
                "usage_limit": 20,
                "play_date_from": test_play_date,
                "play_date_to": test_play_date,
            },
            timeout=15,
        )
        app3 = r_app3.json() if r_app3.status_code == 200 else {}
        if app3.get("trace_id"):
            recorded_trace_ids.append(app3["trace_id"])
        bsync3 = app3.get("booking_sync") or {}
        if bsync3.get("promotionId"):
            created_promotion_ids.add(int(bsync3["promotionId"]))

        log_step(
            "Flow 3.2 Sync 6-Second Short-Lived Campaign (end_at = NOW + 6s) -> SYNCED_BOOKING_SERVICE",
            r_put3.status_code == 200
            and r_app3.status_code == 200
            and app3.get("sync_status") == "SYNCED_BOOKING_SERVICE",
            f"start_at={fmt_local_iso(short_start)}, end_at={fmt_local_iso(short_end)}, lifecycle={bsync3.get('lifecycleStatus')}",
        )

        # Wait ~1.5s (at ~2s before expiry) and create a valid hold for slot 10:00-11:00 (base=200k, -25% -> 150,000d)
        time.sleep(1.5)
        r_hold3 = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "voucherCode": actual_voucher_3,
                "slots": [{"startTime": "10:00", "endTime": "11:00"}],
            },
            timeout=10,
        )
        h3 = r_hold3.json() if r_hold3.status_code in (200, 201) else {}
        hold3_token = h3.get("holdToken")
        lock3_token = h3.get("lockToken")
        if hold3_token:
            created_hold_tokens.append(hold3_token)
        expected_hold3_price = 150000.0  # 200,000d * 0.75 = 150,000d (above 120k floor)

        log_step(
            "Flow 3.3 Before Expiry (~2s): Hold Succeeds with Frozen lockedPrice=150,000d & bonusPerks",
            r_hold3.status_code in (200, 201)
            and bool(hold3_token)
            and float(h3.get("lockedPrice") or 0) == expected_hold3_price
            and h3.get("bonusPerks") == [PERK_FREE_DRINK],
            f"HTTP {r_hold3.status_code}, holdToken={hold3_token}, lockedPrice={h3.get('lockedPrice')}, bonusPerks={h3.get('bonusPerks')}",
        )

        # Wait past end_at (~7.5s total from short_now)
        remaining_wait = max(0.0, (short_end + timedelta(seconds=1.8) - datetime.now()).total_seconds())
        print(f" {C.YELLOW}[Wait] Sleeping {remaining_wait:.1f}s until past short-lived campaign end_at ({fmt_local_iso(short_end)})...{C.RESET}")
        time.sleep(remaining_wait)

        # Verify PUBLIC GET /api/promotions/active-banners NO LONGER lists expired campaign
        r_ban_exp = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10)
        exp_banners = (r_ban_exp.json() or {}).get("banners") or []
        still_listed = any(
            b.get("campaignCode") == actual_code_3 or b.get("voucherCode") == actual_voucher_3
            for b in exp_banners
        )
        log_step(
            "Flow 3.4 Past end_at: PUBLIC /api/promotions/active-banners NO LONGER Lists Expired Campaign",
            r_ban_exp.status_code == 200 and not still_listed,
            f"HTTP {r_ban_exp.status_code}, expired_campaign_listed={still_listed}",
        )

        # Verify a NEW hold attempt with the expired voucher fails HTTP 400!
        r_hold_exp = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "voucherCode": actual_voucher_3,
                "slots": [{"startTime": "08:00", "endTime": "09:00"}],
            },
            timeout=10,
        )
        log_step(
            "Flow 3.5 Past end_at: NEW Hold Attempt with Expired Voucher Fails HTTP 400",
            r_hold_exp.status_code == 400,
            f"HTTP {r_hold_exp.status_code}, body={r_hold_exp.text[:160]}",
        )

        # Confirm booking using in-flight holdToken -> MUST SUCCEED at exact frozen lockedPrice == 150,000d!
        r_conf3 = requests.post(
            f"{GATEWAY_URL}/api/booking/confirm",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": test_play_date,
                "holdToken": hold3_token,
                "lockToken": lock3_token,
                "slots": [{"startTime": "10:00", "endTime": "11:00"}],
                "customerName": "QA Phase 2 In-Flight Customer",
                "customerPhone": "0909123456",
                "notes": "Phase 2 In-Flight Hold Protection Test",
            },
            timeout=10,
        )
        c3 = r_conf3.json() if r_conf3.status_code in (200, 201) else {}
        booking3_id = c3.get("bookingId")
        booking3_code = c3.get("bookingCode")
        if booking3_id:
            created_booking_ids.append(int(booking3_id))

        log_step(
            "Flow 3.6 In-Flight Hold Confirm Succeeds Past end_at at Exact Frozen lockedPrice == 150,000d",
            r_conf3.status_code in (200, 201)
            and c3.get("success") is True
            and bool(booking3_id)
            and float(c3.get("finalPrice") or 0) == expected_hold3_price
            and float(c3.get("lockedPrice") or 0) == expected_hold3_price
            and c3.get("appliedCampaignCode") == actual_code_3
            and c3.get("bonusPerks") == [PERK_FREE_DRINK],
            f"HTTP {r_conf3.status_code}, bookingId={booking3_id}, bookingCode={booking3_code}, "
            f"lockedPrice={c3.get('lockedPrice')}, finalPrice={c3.get('finalPrice')}, bonusPerks={c3.get('bonusPerks')}",
        )

        # Trigger PaymentConfirmed TWICE via internal hook (delegating to PaymentEventConsumer.handlePaymentConfirmed)
        pay_event = {
            "bookingId": booking3_id,
            "bookingCode": booking3_code,
            "transactionId": f"TX_P2_{run_suffix}",
            "paymentMethod": "QR_BANKING",
            "amount": expected_hold3_price,
        }
        r_pay1 = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/payment-confirmed",
            headers={"x-internal-secret": INTERNAL_SECRET},
            json=pay_event,
            timeout=10,
        )
        pay1 = r_pay1.json() if r_pay1.status_code == 200 else {}

        r_pay2 = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/payment-confirmed",
            headers={"x-internal-secret": INTERNAL_SECRET},
            json=pay_event,
            timeout=10,
        )
        pay2 = r_pay2.json() if r_pay2.status_code == 200 else {}

        log_step(
            "Flow 3.7 Double PaymentConfirmed Delivery -> 1st Processes, 2nd Idempotently Skipped",
            r_pay1.status_code == 200
            and pay1.get("idempotent") is False
            and pay1.get("metricsUpdated") is True
            and r_pay2.status_code == 200
            and pay2.get("idempotent") is True
            and pay2.get("metricsUpdated") is False,
            f"call1=(idempotent={pay1.get('idempotent')}, metricsUpdated={pay1.get('metricsUpdated')}), "
            f"call2=(idempotent={pay2.get('idempotent')}, metricsUpdated={pay2.get('metricsUpdated')})",
        )

        # Verify MSSQL booking status & promotion metrics + Admin campaign-metrics + 4-ai-service live merge
        conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
        try:
            with conn_bk.cursor(as_dict=True) as cur:
                cur.execute(
                    "SELECT id, payment_status, status, booking_status, total_price, promo_metrics_counted, "
                    "applied_campaign_code, applied_voucher_code, bonus_perks_json FROM dbo.bookings WHERE id = %s",
                    (booking3_id,),
                )
                bk_row = cur.fetchone()
                cur.execute(
                    "SELECT id, campaign_code, voucher_code, used_count, revenue_generated, lifecycle_status "
                    "FROM dbo.promotions WHERE campaign_code = %s",
                    (actual_code_3,),
                )
                pr_row = cur.fetchone()
        finally:
            conn_bk.close()

        db_metrics_ok = (
            bk_row is not None
            and bk_row.get("payment_status") == "paid"
            and bk_row.get("status") == "confirmed"
            and bool(bk_row.get("promo_metrics_counted")) is True
            and pr_row is not None
            and int(pr_row.get("used_count") or 0) == 1
            and float(pr_row.get("revenue_generated") or 0) == expected_hold3_price
        )
        log_step(
            "Flow 3.8 Booking == paid/confirmed, used_count == +1 (NOT +2!), revenue_generated == 150,000d",
            db_metrics_ok,
            f"booking=(payment_status={bk_row.get('payment_status') if bk_row else None}, status={bk_row.get('status') if bk_row else None}, counted={bk_row.get('promo_metrics_counted') if bk_row else None}), "
            f"promo=(used_count={pr_row.get('used_count') if pr_row else None}, revenue_generated={pr_row.get('revenue_generated') if pr_row else None}, lifecycle={pr_row.get('lifecycle_status') if pr_row else None})",
        )

        # Verify GET /api/ai/marketing/campaigns reflects live metrics from Port 5002
        r_ai_list = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns?limit=50",
            headers=admin_auth["headers"],
            timeout=15,
        )
        ai_camps = (r_ai_list.json() or {}).get("campaigns") or []
        ai_camp3 = next((c for c in ai_camps if c.get("campaign_code") == actual_code_3), None)

        r_metrics_api = requests.get(
            f"{GATEWAY_URL}/api/promotions/campaign-metrics?campaignCodes={actual_code_3}",
            headers=admin_auth["headers"],
            timeout=10,
        )
        m_item = ((r_metrics_api.json() or {}).get("metrics") or {}).get(actual_code_3) or {}

        log_step(
            "Flow 3.9 GET /api/ai/marketing/campaigns Reflects Live Metrics from Port 5002 (used_count=1, revenue=150,000d)",
            r_ai_list.status_code == 200
            and ai_camp3 is not None
            and int(ai_camp3.get("used_count") or 0) == 1
            and float(ai_camp3.get("revenue_generated") or 0) == expected_hold3_price
            and r_metrics_api.status_code == 200
            and int(m_item.get("usedCount") or 0) == 1,
            f"ai_list=(used_count={ai_camp3.get('used_count') if ai_camp3 else None}, revenue={ai_camp3.get('revenue_generated') if ai_camp3 else None}, lifecycle={ai_camp3.get('lifecycle_status') if ai_camp3 else None}), "
            f"booking_metrics=(usedCount={m_item.get('usedCount')}, revenueGenerated={m_item.get('revenueGenerated')})",
        )

        # =====================================================================
        # FLOW 4: ONE-TIME QR CHECK-IN & BONUS PERKS DELIVERY
        # =====================================================================
        log_section("FLOW 4: One-Time QR Check-in & Bonus Perks Delivery (Staff Role 2)")

        r_qr = requests.get(
            f"{GATEWAY_URL}/api/check-ins/booking/{booking3_id}",
            headers=user_auth["headers"],
            timeout=10,
        )
        qr_json = r_qr.json() if r_qr.status_code == 200 else {}
        qr_token = qr_json.get("token") or (qr_json.get("data") or {}).get("qr_checkin_token")
        log_step(
            "Flow 4.1 Fetch QR Check-in Token for Paid Booking (GET /api/check-ins/booking/:bookingId)",
            r_qr.status_code == 200 and bool(qr_token),
            f"HTTP {r_qr.status_code}, bookingId={booking3_id}, token={qr_token}",
        )

        # Staff (Role 2) Scan #1 -> HTTP 200 + campaignReward bonus perks delivered
        r_scan1 = requests.post(
            f"{GATEWAY_URL}/api/check-ins/scan",
            headers=staff_auth["headers"],
            json={"token": qr_token},
            timeout=10,
        )
        s1 = r_scan1.json() if r_scan1.status_code == 200 else {}
        reward = s1.get("campaignReward") or {}
        alert_msg = str(reward.get("staffAlertMessage") or "")

        scan1_ok = (
            r_scan1.status_code == 200
            and s1.get("success") is True
            and s1.get("is_used") == 1
            and reward.get("hasBonusPerks") is True
            and reward.get("bonusPerks") == [PERK_FREE_DRINK]
            and reward.get("perksDelivered") is True
            and PERK_FREE_DRINK in alert_msg
        )
        log_step(
            "Flow 4.2 Staff Scan #1 -> HTTP 200, is_used==1, campaignReward Bonus Perks Delivered & Staff Alert",
            scan1_ok,
            f"HTTP {r_scan1.status_code}, is_used={s1.get('is_used')}, campaignReward={json.dumps(reward, ensure_ascii=False)}",
        )

        # Staff Scan #2 (exact same QR token) -> HTTP 400 anti-fraud rejection!
        r_scan2 = requests.post(
            f"{GATEWAY_URL}/api/check-ins/scan",
            headers=staff_auth["headers"],
            json={"token": qr_token},
            timeout=10,
        )
        log_step(
            "Flow 4.3 Staff Scan #2 (Same QR Token) -> HTTP 400 Anti-Fraud Rejection",
            r_scan2.status_code == 400,
            f"HTTP {r_scan2.status_code}, body={r_scan2.text[:160]}",
        )

        # =====================================================================
        # FLOW 5: STRICT RBAC MATRIX + ADMIN REVOKE E2E
        # =====================================================================
        log_section("FLOW 5: Strict RBAC Matrix (401/403) & Admin Campaign Revoke")

        # 5.1 User (Role 3) calling POST /api/check-ins/scan -> HTTP 403
        r_rbac_scan_user = requests.post(
            f"{GATEWAY_URL}/api/check-ins/scan",
            headers=user_auth["headers"],
            json={"token": qr_token},
            timeout=10,
        )
        log_step(
            "Flow 5.1 User (Role 3) POST /api/check-ins/scan -> HTTP 403",
            r_rbac_scan_user.status_code == 403,
            f"HTTP {r_rbac_scan_user.status_code}",
        )

        # 5.2 External caller calling POST /api/promotions/internal/sync-campaign without internal secret -> HTTP 403
        r_rbac_int_no = requests.post(
            f"{GATEWAY_URL}/api/promotions/internal/sync-campaign",
            json={"campaignCode": "HACK_TEST", "voucherCode": "HACK99", "discountPercent": 20},
            timeout=10,
        )
        r_rbac_int_bad = requests.post(
            f"{GATEWAY_URL}/api/promotions/internal/sync-campaign",
            headers={"x-internal-secret": "wrong_secret_xyz"},
            json={"campaignCode": "HACK_TEST", "voucherCode": "HACK99", "discountPercent": 20},
            timeout=10,
        )
        r_rbac_pay_no = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/payment-confirmed",
            json={"bookingId": booking3_id},
            timeout=10,
        )
        log_step(
            "Flow 5.2 External Caller on /internal/* Without Valid x-internal-secret -> HTTP 403",
            r_rbac_int_no.status_code == 403
            and r_rbac_int_bad.status_code == 403
            and r_rbac_pay_no.status_code == 403,
            f"sync_no_secret={r_rbac_int_no.status_code}, sync_bad_secret={r_rbac_int_bad.status_code}, pay_no_secret={r_rbac_pay_no.status_code}",
        )

        # 5.3 Unauthenticated calling POST /api/promotions/validate or POST /api/booking-holds/hold -> HTTP 401
        r_rbac_val_unauth = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            json={"voucherCode": actual_voucher_1, "fieldId": FIELD_ID, "date": test_play_date},
            timeout=10,
        )
        r_rbac_hold_unauth = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            json={"fieldId": FIELD_ID, "date": test_play_date, "slots": [{"startTime": "08:00", "endTime": "09:00"}]},
            timeout=10,
        )
        log_step(
            "Flow 5.3 Unauthenticated POST /api/promotions/validate & /api/booking-holds/hold -> HTTP 401",
            r_rbac_val_unauth.status_code == 401 and r_rbac_hold_unauth.status_code == 401,
            f"validate_unauth={r_rbac_val_unauth.status_code}, hold_unauth={r_rbac_hold_unauth.status_code}",
        )

        # 5.4 User (Role 3) calling GET /api/promotions/campaign-metrics or POST /api/ai/marketing/campaigns/{code}/revoke -> HTTP 403
        r_rbac_met_user = requests.get(
            f"{GATEWAY_URL}/api/promotions/campaign-metrics?campaignCodes={actual_code_1}",
            headers=user_auth["headers"],
            timeout=10,
        )
        r_rbac_rev_user = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{actual_code_1}/revoke",
            headers=user_auth["headers"],
            json={"reason": "Unauthorized revoke test"},
            timeout=10,
        )
        log_step(
            "Flow 5.4 User (Role 3) GET /api/promotions/campaign-metrics & POST .../revoke -> HTTP 403",
            r_rbac_met_user.status_code == 403 and r_rbac_rev_user.status_code == 403,
            f"metrics_user={r_rbac_met_user.status_code}, revoke_user={r_rbac_rev_user.status_code}",
        )

        # 5.5 Admin Revoke Flow 1 Campaign -> status=REVOKED & removed from active-banners
        r_rev_admin = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{actual_code_1}/revoke",
            headers=admin_auth["headers"],
            json={"reason": "Phase 2 E2E Admin Revoke Verification"},
            timeout=15,
        )
        rev_json = r_rev_admin.json() if r_rev_admin.status_code == 200 else {}
        r_ban_after_rev = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10)
        still_active_1 = any(
            b.get("campaignCode") == actual_code_1 for b in ((r_ban_after_rev.json() or {}).get("banners") or [])
        )
        log_step(
            "Flow 5.5 Admin Revoke Campaign -> status=='REVOKED' & Removed from Public Active Banners",
            r_rev_admin.status_code == 200
            and rev_json.get("status") == "REVOKED"
            and rev_json.get("sync_status") == "REVOKED"
            and not still_active_1,
            f"HTTP {r_rev_admin.status_code}, status={rev_json.get('status')}, still_in_active_banners={still_active_1}",
        )

        # =====================================================================
        # FLOW 6: DATABASE-PER-SERVICE (0 CROSS-DB FK) + FRONTEND ISOLATION
        # =====================================================================
        log_section("FLOW 6: Database-per-Service (0 Cross-DB FKs) + Frontend Zero-Diff Isolation")

        cross_db_refs: List[str] = []
        for db_name, other_dbs in [
            (os.getenv("BOOKING_DB_NAME", "sporty_booking_db"), ["sporty_identity_db", "sporty_payment_db", "sporty_ai_db"]),
            (os.getenv("AI_DB_NAME", "sporty_ai_db"), ["sporty_identity_db", "sporty_booking_db", "sporty_payment_db"]),
        ]:
            conn = mssql_connect(db_name)
            try:
                with conn.cursor(as_dict=True) as cur:
                    # MSSQL enforces no cross-DB FKs natively, also verify sys.foreign_keys & views/procs/triggers
                    cur.execute(
                        """
                        SELECT fk.name AS fk_name,
                               OBJECT_NAME(fk.parent_object_id) AS parent_table,
                               OBJECT_NAME(fk.referenced_object_id) AS ref_table
                        FROM sys.foreign_keys fk
                        """
                    )
                    fks = cur.fetchall()
                    for fk in fks:
                        if not fk.get("ref_table"):
                            cross_db_refs.append(f"{db_name}.FK:{fk.get('fk_name')}")
                    cur.execute(
                        """
                        SELECT OBJECT_NAME(object_id) AS obj_name, definition
                        FROM sys.sql_modules
                        WHERE definition IS NOT NULL
                        """
                    )
                    for mod in cur.fetchall():
                        low_def = str(mod.get("definition") or "").lower()
                        for odb in other_dbs:
                            if odb in low_def:
                                cross_db_refs.append(f"{db_name}.module:{mod.get('obj_name')}->{odb}")
            finally:
                conn.close()

        log_step(
            "Flow 6.1 Database-per-Service Integrity: 0 Cross-DB Foreign Keys or SQL Module Joins",
            len(cross_db_refs) == 0,
            f"checked_dbs=['sporty_booking_db', 'sporty_ai_db'], cross_db_violations={cross_db_refs}",
        )

        # Verify frontend/ SHA-256 fingerprint matches captured baseline 100%
        fe_now = compute_frontend_fingerprint()
        isolation_match = fe_now == FRONTEND_BASELINE
        log_step(
            "Flow 6.2 Frontend Isolation Proof: ISOLATION_ZERO_DIFF_MATCH == True (0 Bytes Changed)",
            isolation_match,
            f"ISOLATION_ZERO_DIFF_MATCH={isolation_match}, files={fe_now['file_count']}/{FRONTEND_BASELINE['file_count']}, "
            f"manifest_sha256={fe_now['manifest_sha256'][:16]}...",
        )

    finally:
        # =====================================================================
        # CLEAN TEARDOWN OF ALL TEMPORARY PHASE 2 QA ARTIFACTS
        # =====================================================================
        log_section("CLEANUP: Removing Temporary Phase 2 Bookings, Check-ins, Holds, Promos, Campaigns & Dynamic Prices")

        # 1. Revoke dynamic slot prices synced for test_play_date
        for dt_str in synced_dynamic_dates:
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/bookings/internal/slot-prices/revoke",
                    headers={"x-internal-secret": INTERNAL_SECRET},
                    json={"bookingDate": dt_str, "fieldId": FIELD_ID, "branchId": 1},
                    timeout=10,
                )
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] Dynamic price revoke cleanup error ({dt_str}): {exc}{C.RESET}")

        # 2. Release any remaining holds
        for ht in list(created_hold_tokens):
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/booking-holds/release",
                    headers=user_auth["headers"],
                    json={"holdToken": ht},
                    timeout=10,
                )
            except Exception:
                pass

        # 3. Clean sporty_booking_db temporary rows (check_ins, booking_items, bookings, booking_holds, pricing_locks, promotions, ActiveSlotPrices)
        try:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor() as cur:
                    for bid in created_booking_ids:
                        cur.execute("DELETE FROM dbo.check_ins WHERE booking_id = %s", (bid,))
                        cur.execute("DELETE FROM dbo.booking_items WHERE booking_id = %s", (bid,))
                        cur.execute("DELETE FROM dbo.bookings WHERE id = %s", (bid,))
                    for cc in created_campaign_codes:
                        cur.execute("DELETE FROM dbo.booking_holds WHERE applied_campaign_code = %s", (cc,))
                        cur.execute("DELETE FROM dbo.pricing_locks WHERE applied_campaign_code = %s", (cc,))
                        cur.execute("DELETE FROM dbo.promotions WHERE campaign_code = %s", (cc,))
                    for vc in created_voucher_codes:
                        cur.execute("DELETE FROM dbo.booking_holds WHERE applied_voucher_code = %s", (vc,))
                        cur.execute("DELETE FROM dbo.pricing_locks WHERE applied_voucher_code = %s", (vc,))
                        cur.execute("DELETE FROM dbo.promotions WHERE code = %s OR voucher_code = %s", (vc, vc))
                    for pid in created_promotion_ids:
                        cur.execute("DELETE FROM dbo.promotions WHERE id = %s", (pid,))
                    for dt_str in synced_dynamic_dates:
                        cur.execute(
                            "DELETE FROM dbo.ActiveSlotPrices WHERE booking_date = %s AND proposal_code LIKE %s",
                            (dt_str, f"PROP_P2_FLOOR_{run_suffix}%"),
                        )
                conn_bk.commit()
                log_step(
                    "Cleanup 6.3 Cleaned Temporary QA Rows in sporty_booking_db",
                    True,
                    f"bookings={created_booking_ids}, promos={len(created_promotion_ids)}, campaigns={created_campaign_codes}",
                )
            finally:
                conn_bk.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_booking_db cleanup warning: {exc}{C.RESET}")

        # 4. Clean sporty_ai_db temporary campaigns via API + verify deleted
        cleaned_ai = 0
        for cc in created_campaign_codes:
            try:
                r_del = requests.delete(
                    f"{GATEWAY_URL}/api/ai/marketing/campaigns/{cc}",
                    headers=admin_auth["headers"],
                    timeout=10,
                )
                if r_del.status_code in (200, 404):
                    cleaned_ai += 1
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] AI campaign delete warning ({cc}): {exc}{C.RESET}")
        log_step(
            "Cleanup 6.4 Cleaned Temporary QA Campaigns in sporty_ai_db",
            cleaned_ai == len(created_campaign_codes),
            f"deleted={cleaned_ai}/{len(created_campaign_codes)}",
        )

        # 5. Clean temporary SQLite observability traces & active learning rows
        try:
            sconn = sqlite3.connect(str(OBSERVABILITY_DB), timeout=5.0)
            try:
                for cc in created_campaign_codes:
                    sconn.execute("DELETE FROM ai_marketing_active_learning WHERE campaign_code = ?", (cc,))
                for tid in recorded_trace_ids:
                    sconn.execute("DELETE FROM ai_execution_traces WHERE trace_id = ?", (tid,))
                sconn.commit()
            finally:
                sconn.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] SQLite observability cleanup warning: {exc}{C.RESET}")

        # 6. Clean temporary poster PNG files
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
                "Cleanup 6.5 Removed Temporary QA Poster .PNG Files",
                True,
                f"removed={removed_pngs}/{len(created_poster_files)}",
            )

    elapsed_total = round(time.perf_counter() - t_suite_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 84}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL 6 PHASE 2 VERIFICATION FLOWS PASSED 100%! (Total Time: {elapsed_total}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 84}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_phase2_suite()
    except Exception as e:
        print(f"\n{C.BOLD}{C.RED}PHASE 2 VERIFICATION FAILED: {e}{C.RESET}")
        sys.exit(1)
