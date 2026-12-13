"""
=============================================================================
SPORTY SYSTEM v2.0 - PHASE 2 (TEST PHASE 5) FULL E2E VERIFICATION SUITE:
TOURNAMENTS, SQL LAZY TTL CONCURRENCY, SEPAY/RABBITMQ 105% COURT_CREDIT,
DYNAMIC 0ms COURT BLOCKING, PII PROTECTION & DECOUPLED LEADS CRM
File: datasets-and-tests/test_phase5_tournaments_lazy_ttl_e2e.py

VERIFIES ALL 5 REQUIRED SUITES AGAINST LIVE RUNNING SERVICES (5000/5002/5003/5004):
- Suite 1: 20-Request Concurrency Race Condition (max_participants=2, entry_fee=200k)
  * Fires 20 concurrent POST /api/tournaments/:id/register with 20 distinct phones
  * Asserts EXACTLY 2 succeed with PENDING_PAYMENT (hold_expires_at ~ +10m, VietQR)
    and EXACTLY 18 return HTTP 409 (zero overbooking, zero 500 deadlocks)
- Suite 2: SQL Lazy TTL Instant Release (Zero Cronjobs)
  * Backdates hold_expires_at of 1 PENDING_PAYMENT row by -5s in MSSQL
  * Immediately queries GET /api/tournaments/:slug -> remaining_slots == 1 (0ms)
  * 3rd team immediately registers & claims that freed slot cleanly
- Suite 3: SePay Webhook Confirmation + Late-Payment OVERBOOKED_CREDITED 105%
           COURT_CREDIT + Peak-Hour Checkout Floor Exemption + Double-Spend Lock
  * Simulates SePay Webhook (/api/webhooks/sepay -> 3-payment-service -> RabbitMQ/REST
    -> 2-booking-service) paying both valid held teams + duplicate webhook idempotency
    -> both become CONFIRMED / PAID, tournament status == FULL
  * Simulates late SePay Webhook paying expired hold -> OVERBOOKED_CREDITED / CREDITED_105,
    mints CR105_* in dbo.promotions with discount_mode=='COURT_CREDIT' &
    fixed_discount_amount==210000 (105% of 200,000), hidden from public /available
  * Validates 210,000d COURT_CREDIT on peak-hour booking -> full 210,000d deducted past
    60% floor (floorClamped==False), 200k slot -> 0d; deep-discount PERCENTAGE voucher
    still clamps strictly at 60% floor (floorClamped==True, 150k -> 120k)
  * Tests request-bank-refund double-spend lock: revokes CR105_* immediately, transitions
    to BANK_REFUND_PENDING, blocks voucher reuse (400), Admin settles -> BANK_REFUNDED
- Suite 4: Dynamic State Court Blocking (0ms Unlock), Cancel Bulk 105% COURT_CREDIT
           & Strict Public PII Protection
  * Verifies tournament_court_blocks rejects retail hold with HTTP 409 while open/full
  * Verifies public GET /api/tournaments/:slug returns ONLY team_name/elo_avg/created_at
    with ZERO phone numbers or email addresses anywhere in response
  * Admin calls POST /api/admin/tournaments/:id/cancel -> retail hold unlocks in 0ms,
    AND BOTH PAID teams automatically receive 105% COURT_CREDIT (210,000d each)
  * Verifies Admin registrations UTF-8 BOM CSV export
- Suite 5: Decoupled Leads Smart Upsert (sporty_ai_db.dbo.marketing_leads) & Attribution
  * Validates invalid phone rejected (400), +84 normalization, 2 consecutive POSTs with
    same phone + tournament_slug + attribution_placement='HOMEPAGE_HERO' -> HTTP 200 both,
    EXACTLY 1 upserted row in MSSQL (0 duplicates), unsubscribe, Admin RBAC/GET/PATCH/CSV
- Cleanup: 100% clean teardown across sporty_booking_db, sporty_payment_db & sporty_ai_db
=============================================================================
"""

import concurrent.futures
import json
import os
import random
import re
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Tuple

import pymssql
import requests
from dotenv import load_dotenv

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

REPO_ROOT = Path(__file__).resolve().parents[1]
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
PAYMENT_SERVICE_DIR = REPO_ROOT / "services" / "3-payment-service"
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"

load_dotenv(PAYMENT_SERVICE_DIR / ".env")
load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
BOOKING_URL = "http://127.0.0.1:5002"
PAYMENT_URL = "http://127.0.0.1:5003"
AI_URL = "http://127.0.0.1:5004"

SEPAY_SECRET = (
    os.getenv("SEPAY_WEBHOOK_SECRET")
    or os.getenv("WEBHOOK_SECRET")
    or os.getenv("SEPAY_API_KEY")
    or ""
).strip()

FIELD_ID = 1  # San bong co nhan tao A (Branch 1, base_price=200,000d)


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 90}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 90}{C.RESET}")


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


def pick_conflict_free_block_date(now_local: datetime, field_id: int) -> str:
    """Pick a future date (now+4..now+12 days) where field_id has no bookings/holds/blocks on 14:00-16:00."""
    conn = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
    try:
        with conn.cursor(as_dict=True) as cur:
            for offset in range(4, 15):
                d = (now_local + timedelta(days=offset)).strftime("%Y-%m-%d")
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.bookings
                    WHERE field_id = %s AND booking_date = %s
                      AND status NOT IN ('cancelled', 'canceled', 'expired')
                      AND start_time < '16:00:00' AND end_time > '14:00:00'
                    """,
                    (field_id, d),
                )
                bk = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.booking_holds
                    WHERE field_id = %s AND booking_date = %s
                      AND expires_at > GETDATE()
                      AND start_time < '16:00:00' AND end_time > '14:00:00'
                    """,
                    (field_id, d),
                )
                hd = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.tournament_court_blocks b
                    INNER JOIN dbo.tournaments t ON b.tournament_id = t.id
                    WHERE b.court_id = %s AND b.block_date = %s
                      AND t.status NOT IN ('CANCELLED', 'DRAFT')
                      AND b.start_time < '16:00:00' AND b.end_time > '14:00:00'
                    """,
                    (field_id, d),
                )
                cb = int((cur.fetchone() or {}).get("cnt") or 0)
                if bk == 0 and hd == 0 and cb == 0:
                    return d
    finally:
        conn.close()
    return (now_local + timedelta(days=6)).strftime("%Y-%m-%d")


def send_sepay_webhook(
    reg_code: str,
    amount: int,
    tx_id: str,
) -> requests.Response:
    """Sends a realistic SePay incoming webhook through API Gateway -> 3-payment-service."""
    headers: Dict[str, str] = {"Content-Type": "application/json"}
    payload: Dict[str, Any] = {
        "id": tx_id,
        "transaction_id": tx_id,
        "referenceCode": tx_id,
        "gateway": "MBBank",
        "transferType": "in",
        "transferAmount": amount,
        "content": f"CHUYEN KHOAN LE PHI GIAI DAU {reg_code}",
        "description": f"Thanh toan {reg_code}",
        "code": reg_code,
    }
    if SEPAY_SECRET:
        headers["Authorization"] = f"Apikey {SEPAY_SECRET}"
    else:
        payload["isSimulation"] = True

    return requests.post(
        f"{GATEWAY_URL}/api/webhooks/sepay",
        headers=headers,
        json=payload,
        timeout=15,
    )


def poll_registration_status(
    reg_code: str,
    phone: str,
    target_statuses: Set[str],
    timeout_sec: float = 8.0,
) -> Dict[str, Any]:
    """Polls public registration status endpoint until RabbitMQ/REST payment sync lands."""
    deadline = time.perf_counter() + timeout_sec
    last_data: Dict[str, Any] = {}
    while time.perf_counter() < deadline:
        r = requests.get(
            f"{GATEWAY_URL}/api/tournaments/registrations/{reg_code}/status",
            params={"phone": phone},
            timeout=10,
        )
        if r.status_code == 200:
            data = r.json()
            reg = data.get("registration") or data
            last_data = reg
            if str(reg.get("status") or "").upper() in target_statuses:
                return reg
        time.sleep(0.2)
    return last_data


def run_phase5_e2e() -> None:
    log_section("SPORTY v2.0 PHASE 2 (PHASE 5 E2E): TOURNAMENTS, SQL LAZY TTL, 105% CREDIT & LEADS CRM")
    t_suite_start = time.perf_counter()

    now_local = datetime.now()
    run_rand = random.randint(1000, 9999)
    run_suffix = f"{int(time.time()) % 100000}_{run_rand}"
    slug = f"qa-p5-cup-{int(time.time()) % 100000}-{run_rand}"
    block_date = pick_conflict_free_block_date(now_local, FIELD_ID)

    # Track all QA artifacts for 100% clean teardown
    created_tournament_ids: List[int] = []
    created_reg_codes: Set[str] = set()
    created_tx_ids: Set[str] = set()
    created_promo_codes: Set[str] = set()
    created_promo_ids: List[int] = []
    active_hold_token: Optional[str] = None
    lead_phone_norm = f"09{random.randint(10000000, 99999999)}"
    lead_phone_plus84 = "+84" + lead_phone_norm[1:]
    lead_slug = f"qa-p5-lead-event-{run_suffix}"

    # Pre-flight Auth
    admin_auth = login("admin", "123456")
    user_auth = login("user", "123456")
    log_step(
        "Setup 0.1 Auth Login via Gateway (:5000) (Admin Role 1 & User Role 3)",
        admin_auth["user"].get("role_id") == 1 and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}, block_date={block_date}",
    )

    try:
        # =====================================================================
        # SUITE 1: 20-REQUEST CONCURRENCY RACE CONDITION (max_participants=2)
        # =====================================================================
        log_section("SUITE 1: 20-Request Concurrency Race Condition (max_participants=2, entry_fee=200,000d)")

        # Verify Gateway blocks non-admin on /api/admin/tournaments (403)
        r_admin_rbac = requests.get(
            f"{GATEWAY_URL}/api/admin/tournaments",
            headers=user_auth["headers"],
            timeout=10,
        )
        log_step(
            "Suite 1.0 Gateway RBAC Blocks Non-Admin on /api/admin/tournaments (HTTP 403)",
            r_admin_rbac.status_code == 403,
            f"user_http={r_admin_rbac.status_code}",
        )

        # Create Tournament with max_participants=2, entry_fee=200,000, AND dynamic court_blocks on Field 1 14:00-16:00
        create_payload = {
            "slug": slug,
            "title": f"SPORTY Phase 5 QA Cup {run_suffix}",
            "subtitle": "Giải đấu kiểm thử Concurrency & SQL Lazy TTL",
            "event_type": "TOURNAMENT",
            "sport_type": "Bóng đá",
            "branch_id": 1,
            "format": "KNOCKOUT",
            "prize_pool_text": "10.000.000đ",
            "entry_fee": 200000,
            "min_participants": 2,
            "max_participants": 2,
            "team_size": 7,
            "registration_open_at": fmt_local_iso(now_local - timedelta(hours=1)),
            "registration_deadline": fmt_local_iso(now_local + timedelta(days=2)),
            "event_start_at": f"{block_date}T14:00:00",
            "event_end_at": f"{block_date}T16:00:00",
            "rules_markdown": "## Thể lệ\n- Thi đấu 7 người\n- Đúng giờ 15 phút",
            "schedule_summary": f"Ngày {block_date} từ 14:00 đến 16:00 tại SPORTY Quận 1",
            "sponsors": ["SPORTY Pro", "Revive QA"],
            "status": "REGISTRATION_OPEN",
            "court_blocks": [
                {
                    "court_id": FIELD_ID,
                    "block_date": block_date,
                    "start_time": "14:00",
                    "end_time": "16:00",
                    "notes": "Vòng chung kết QA Phase 5",
                }
            ],
        }
        r_create = requests.post(
            f"{GATEWAY_URL}/api/admin/tournaments",
            headers=admin_auth["headers"],
            json=create_payload,
            timeout=15,
        )
        c_json = r_create.json() if r_create.status_code in (200, 201) else {}
        t_obj = c_json.get("tournament") or c_json.get("data") or {}
        tid = int(t_obj.get("id") or 0)
        if tid:
            created_tournament_ids.append(tid)

        log_step(
            "Suite 1.1 Admin Created Tournament (max_participants=2, entry_fee=200k, court_blocks on Field 1 14:00-16:00)",
            r_create.status_code in (200, 201)
            and tid > 0
            and t_obj.get("slug") == slug
            and int(t_obj.get("max_participants") or 0) == 2
            and len(t_obj.get("court_blocks") or []) == 1,
            f"HTTP {r_create.status_code}, id={tid}, slug={slug}, blocks={len(t_obj.get('court_blocks') or [])}",
        )

        # Immediately verify Suite 4A: while REGISTRATION_OPEN, Field 1 block_date 14:00-15:00 rejects retail hold (HTTP 409)
        r_hold_blocked = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": block_date,
                "slots": [{"startTime": "14:00", "endTime": "15:00"}],
            },
            timeout=10,
        )
        log_step(
            "Suite 1.2 Dynamic Court Block Active While REGISTRATION_OPEN: Retail Hold on Blocked Slot Rejected (HTTP 409)",
            r_hold_blocked.status_code == 409,
            f"hold_blocked_http={r_hold_blocked.status_code}, body={r_hold_blocked.text[:160]}",
        )

        # Verify booking voucher rejection on tournament registration
        r_voucher_rej = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{tid}/register",
            json={
                "team_name": "FC Voucher Reject",
                "captain_name": "Nguyen Reject",
                "contact_phone": f"091{run_rand:04d}999",
                "voucherCode": "SUMMER25",
            },
            timeout=10,
        )
        log_step(
            "Suite 1.3 Tournament Registration Rejects Retail Booking Voucher Code (HTTP 400)",
            r_voucher_rej.status_code == 400,
            f"voucher_reject_http={r_voucher_rej.status_code}",
        )

        # Fire 20 CONCURRENT POST /api/tournaments/{tid}/register requests with 20 distinct phones!
        race_teams: List[Dict[str, Any]] = []
        for idx in range(20):
            phone = f"098{run_rand:04d}{idx + 10:03d}"[:10]
            race_teams.append(
                {
                    "idx": idx,
                    "team_name": f"FC Race Team {idx + 1:02d}",
                    "captain_name": f"Đội Trưởng {idx + 1:02d}",
                    "contact_phone": phone,
                    "contact_email": f"team{idx + 1:02d}.{run_rand}@qa-sporty.vn",
                    "elo_avg": 1300 + idx * 10,
                    "members": [f"Player A{idx}", f"Player B{idx}"],
                    "attribution_campaign_code": "CAMP_RACE_P5",
                    "attribution_placement": "HOMEPAGE_HERO",
                    "attribution_variant": "HERO_WIDE",
                }
            )

        def _fire_register(item: Dict[str, Any]) -> Tuple[int, int, Dict[str, Any], Dict[str, Any]]:
            resp = requests.post(
                f"{GATEWAY_URL}/api/tournaments/{tid}/register",
                json={
                    "team_name": item["team_name"],
                    "captain_name": item["captain_name"],
                    "contact_phone": item["contact_phone"],
                    "contact_email": item["contact_email"],
                    "elo_avg": item["elo_avg"],
                    "members": item["members"],
                    "attribution_campaign_code": item["attribution_campaign_code"],
                    "attribution_placement": item["attribution_placement"],
                    "attribution_variant": item["attribution_variant"],
                },
                timeout=30,
            )
            body = resp.json() if "application/json" in resp.headers.get("content-type", "") else {"raw": resp.text[:200]}
            return (item["idx"], resp.status_code, body, item)

        t_race0 = time.perf_counter()
        with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
            race_results = list(ex.map(_fire_register, race_teams))
        race_ms = round((time.perf_counter() - t_race0) * 1000.0, 2)

        ok_200 = [r for r in race_results if r[1] == 200]
        conflict_409 = [r for r in race_results if r[1] == 409]
        other_codes = [(r[0], r[1], r[2]) for r in race_results if r[1] not in (200, 409)]

        winners: List[Dict[str, Any]] = []
        for _, _, body, item in ok_200:
            rc = str(body.get("registration_code") or body.get("registrationCode") or "")
            if rc:
                created_reg_codes.add(rc)
            qr_p = body.get("qr_payment") or body.get("qrPayment") or {}
            winners.append(
                {
                    "registration_id": body.get("registration_id"),
                    "registration_code": rc,
                    "phone": item["contact_phone"],
                    "email": item["contact_email"],
                    "team_name": item["team_name"],
                    "status": body.get("status"),
                    "payment_status": body.get("payment_status"),
                    "hold_expires_at": body.get("hold_expires_at"),
                    "remaining_hold_seconds": int(body.get("remaining_hold_seconds") or 0),
                    "qr_url": qr_p.get("qrUrl") or qr_p.get("qrImageUrl") or "",
                    "transfer_content": qr_p.get("transferContent") or "",
                }
            )

        winners_valid = len(winners) == 2 and all(
            w["status"] == "PENDING_PAYMENT"
            and w["payment_status"] == "UNPAID"
            and w["registration_code"].startswith("REG")
            and not w["registration_code"].startswith("REGREG")
            and 500 <= w["remaining_hold_seconds"] <= 610
            and bool(w["qr_url"])
            for w in winners
        )
        log_step(
            "Suite 1.4 20-Request Concurrency Race: EXACTLY 2 HTTP 200 (PENDING_PAYMENT +10m VietQR) & 18 HTTP 409",
            len(ok_200) == 2 and len(conflict_409) == 18 and len(other_codes) == 0 and winners_valid,
            f"200={len(ok_200)}, 409={len(conflict_409)}, other={other_codes}, race_wall={race_ms}ms, "
            f"winners={[w['registration_code'] for w in winners]}",
        )

        # Verify duplicate-phone hold reuse does NOT consume a new slot
        w0 = winners[0]
        r_dup_reuse = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{tid}/register",
            json={
                "team_name": w0["team_name"],
                "captain_name": "Retry Hold",
                "contact_phone": w0["phone"],
            },
            timeout=15,
        )
        dup_body = r_dup_reuse.json() if r_dup_reuse.status_code == 200 else {}
        log_step(
            "Suite 1.5 Same-Phone Retry While Holding Returns Existing Hold (No Double Slot Hold)",
            r_dup_reuse.status_code == 200
            and dup_body.get("reused_hold") is True
            and dup_body.get("registration_code") == w0["registration_code"],
            f"HTTP {r_dup_reuse.status_code}, reused_hold={dup_body.get('reused_hold')}, code={dup_body.get('registration_code')}",
        )

        # =====================================================================
        # SUITE 2: SQL LAZY TTL INSTANT RELEASE (ZERO CRONJOB)
        # =====================================================================
        log_section("SUITE 2: SQL Lazy TTL Instant Release (Zero Cronjobs)")

        expired_winner = winners[0]
        valid_winner_1 = winners[1]

        # Backdate hold_expires_at of expired_winner to 5 seconds in the past directly in MSSQL
        conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
        try:
            with conn_bk.cursor() as cur:
                cur.execute(
                    """
                    UPDATE dbo.tournament_registrations
                    SET hold_expires_at = DATEADD(SECOND, -5, SYSDATETIME())
                    WHERE registration_code = %s
                    """,
                    (expired_winner["registration_code"],),
                )
            conn_bk.commit()
        finally:
            conn_bk.close()

        # IMMEDIATELY call public GET /api/tournaments/{slug} (0ms delay!) -> assert remaining_slots == 1
        r_slug_lazy = requests.get(f"{GATEWAY_URL}/api/tournaments/{slug}", timeout=10)
        t_lazy = (r_slug_lazy.json() or {}).get("tournament") or {}
        log_step(
            "Suite 2.1 SQL Lazy TTL (-5s Hold Backdate) -> Public GET /api/tournaments/:slug Shows remaining_slots == 1 Instantly",
            r_slug_lazy.status_code == 200
            and int(t_lazy.get("confirmed_count") or 0) == 0
            and int(t_lazy.get("holding_count") or 0) == 1
            and int(t_lazy.get("remaining_slots") or 0) == 1,
            f"confirmed={t_lazy.get('confirmed_count')}, holding={t_lazy.get('holding_count')}, remaining={t_lazy.get('remaining_slots')}",
        )

        # 3rd team immediately registers & claims the released slot!
        team3_phone = f"097{run_rand:04d}303"[:10]
        team3_email = f"team3.lazy.{run_rand}@qa-sporty.vn"
        r_team3 = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{tid}/register",
            json={
                "team_name": "FC Lazy TTL Claimer 03",
                "captain_name": "Đội Trưởng Số 3",
                "contact_phone": team3_phone,
                "contact_email": team3_email,
                "elo_avg": 1520,
                "attribution_campaign_code": "CAMP_LAZY_P5",
                "attribution_placement": "MATCHMAKING_BANNER",
                "attribution_variant": "CARD",
            },
            timeout=15,
        )
        t3_body = r_team3.json() if r_team3.status_code == 200 else {}
        team3_code = str(t3_body.get("registration_code") or "")
        if team3_code:
            created_reg_codes.add(team3_code)
        valid_winner_2 = {
            "registration_id": t3_body.get("registration_id"),
            "registration_code": team3_code,
            "phone": team3_phone,
            "email": team3_email,
            "team_name": "FC Lazy TTL Claimer 03",
        }

        r_slug_after3 = requests.get(f"{GATEWAY_URL}/api/tournaments/{slug}", timeout=10)
        t_after3 = (r_slug_after3.json() or {}).get("tournament") or {}

        log_step(
            "Suite 2.2 Team #3 Claims Released Slot Immediately -> PENDING_PAYMENT & remaining_slots == 0",
            r_team3.status_code == 200
            and t3_body.get("status") == "PENDING_PAYMENT"
            and bool(team3_code)
            and int(t_after3.get("holding_count") or 0) == 2
            and t_after3.get("remaining_slots") is not None
            and int(t_after3.get("remaining_slots")) == 0,
            f"HTTP {r_team3.status_code}, team3_code={team3_code}, holding={t_after3.get('holding_count')}, remaining={t_after3.get('remaining_slots')}",
        )

        # =====================================================================
        # SUITE 3: SEPAY WEBHOOK CONFIRMATION + LATE OVERBOOKED_CREDITED 105%
        #          + COURT_CREDIT PEAK FLOOR EXEMPTION + DOUBLE-SPEND LOCK
        # =====================================================================
        log_section("SUITE 3: SePay Webhook -> CONFIRMED/FULL -> Late OVERBOOKED_CREDITED 105% -> COURT_CREDIT Floor Exemption")

        # 3.1 Pay both valid held teams via SePay Webhook (/api/webhooks/sepay -> 3-payment-service -> RabbitMQ/REST -> 2-booking-service)
        tx_1 = f"SEPAY_P5_T1_{run_suffix}"
        tx_2 = f"SEPAY_P5_T2_{run_suffix}"
        created_tx_ids.update({tx_1, tx_2})

        r_wh1 = send_sepay_webhook(valid_winner_1["registration_code"], 200000, tx_1)
        # Duplicate webhook idempotency test for tx_1
        r_wh1_dup = send_sepay_webhook(valid_winner_1["registration_code"], 200000, tx_1)
        r_wh2 = send_sepay_webhook(valid_winner_2["registration_code"], 200000, tx_2)

        st1 = poll_registration_status(valid_winner_1["registration_code"], valid_winner_1["phone"], {"CONFIRMED"})
        st2 = poll_registration_status(valid_winner_2["registration_code"], valid_winner_2["phone"], {"CONFIRMED"})

        r_slug_full = requests.get(f"{GATEWAY_URL}/api/tournaments/{slug}", timeout=10)
        t_full = (r_slug_full.json() or {}).get("tournament") or {}

        log_step(
            "Suite 3.1 SePay Webhooks Confirm Both Held Teams (+ Duplicate Idempotency) -> CONFIRMED/PAID & Tournament FULL",
            r_wh1.status_code == 200
            and r_wh1_dup.status_code == 200
            and r_wh2.status_code == 200
            and st1.get("status") == "CONFIRMED"
            and st1.get("payment_status") == "PAID"
            and st2.get("status") == "CONFIRMED"
            and st2.get("payment_status") == "PAID"
            and int(t_full.get("confirmed_count") or 0) == 2
            and t_full.get("status") == "FULL",
            f"wh1={r_wh1.status_code}, wh1_dup={r_wh1_dup.status_code}, wh2={r_wh2.status_code}, "
            f"t1={st1.get('status')}/{st1.get('payment_status')}, t2={st2.get('status')}/{st2.get('payment_status')}, "
            f"tournament_status={t_full.get('status')}, confirmed={t_full.get('confirmed_count')}",
        )

        # 3.2 Late SePay Webhook for the expired hold from Suite 2 -> OVERBOOKED_CREDITED + 105% COURT_CREDIT (210,000d)
        tx_late = f"SEPAY_P5_LATE_{run_suffix}"
        created_tx_ids.add(tx_late)
        r_wh_late = send_sepay_webhook(expired_winner["registration_code"], 200000, tx_late)
        st_late = poll_registration_status(
            expired_winner["registration_code"],
            expired_winner["phone"],
            {"OVERBOOKED_CREDITED"},
        )
        credit_code_late = str(st_late.get("issued_credit_code") or "")
        if credit_code_late:
            created_promo_codes.add(credit_code_late)

        # Inspect dbo.promotions directly in MSSQL
        promo_row_late: Optional[Dict[str, Any]] = None
        if credit_code_late:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor(as_dict=True) as cur:
                    cur.execute("SELECT * FROM dbo.promotions WHERE code = %s", (credit_code_late,))
                    promo_row_late = cur.fetchone()
            finally:
                conn_bk.close()

        log_step(
            "Suite 3.2 Late SePay Webhook -> OVERBOOKED_CREDITED / CREDITED_105 + CR105_* COURT_CREDIT (210,000d = 105%)",
            r_wh_late.status_code == 200
            and st_late.get("status") == "OVERBOOKED_CREDITED"
            and st_late.get("payment_status") == "CREDITED_105"
            and credit_code_late.startswith("CR105_")
            and promo_row_late is not None
            and promo_row_late.get("discount_mode") == "COURT_CREDIT"
            and float(promo_row_late.get("fixed_discount_amount") or 0) == 210000.0
            and int(promo_row_late.get("usage_limit") or 0) == 1
            and promo_row_late.get("bound_phone") == expired_winner["phone"],
            f"status={st_late.get('status')}/{st_late.get('payment_status')}, code={credit_code_late}, "
            f"mode={(promo_row_late or {}).get('discount_mode')}, fixed={(promo_row_late or {}).get('fixed_discount_amount')}",
        )

        # 3.3 Private COURT_CREDIT MUST NOT leak into public /api/promotions/available or /active-banners
        r_avail_pub = requests.get(f"{GATEWAY_URL}/api/promotions/available", timeout=10)
        r_ban_pub = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10)
        avail_codes = {str(p.get("code") or p.get("voucher_code") or "").upper() for p in ((r_avail_pub.json() or {}).get("data") or [])}
        ban_codes = {str(b.get("voucherCode") or b.get("voucher_code") or "").upper() for b in ((r_ban_pub.json() or {}).get("banners") or [])}
        log_step(
            "Suite 3.3 Private Single-Use COURT_CREDIT Hidden from Public /available & /active-banners",
            credit_code_late.upper() not in avail_codes and credit_code_late.upper() not in ban_codes,
            f"in_available={credit_code_late.upper() in avail_codes}, in_banners={credit_code_late.upper() in ban_codes}",
        )

        # 3.4 Validate 210,000d COURT_CREDIT on PEAK-HOUR (18:00-19:00) booking -> bypasses 60% floor (floorClamped==False)!
        play_date = (now_local + timedelta(days=2)).strftime("%Y-%m-%d")
        r_val_peak = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": credit_code_late,
                "fieldId": FIELD_ID,
                "branchId": 1,
                "sportType": "Bóng đá",
                "date": play_date,
                "slots": [
                    {
                        "startTime": "18:00",
                        "endTime": "19:00",
                        "basePrice": 200000,
                        "effectivePrice": 220000,
                    }
                ],
            },
            timeout=10,
        )
        vp_peak = r_val_peak.json() if r_val_peak.status_code == 200 else {}

        # Also check 200,000d slot -> full deduction to 0d (floorClamped==False)
        r_val_zero = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": credit_code_late,
                "fieldId": FIELD_ID,
                "branchId": 1,
                "sportType": "Bóng đá",
                "date": play_date,
                "slots": [
                    {
                        "startTime": "19:00",
                        "endTime": "20:00",
                        "basePrice": 200000,
                        "effectivePrice": 200000,
                    }
                ],
            },
            timeout=10,
        )
        vp_zero = r_val_zero.json() if r_val_zero.status_code == 200 else {}

        log_step(
            "Suite 3.4 COURT_CREDIT Checkout Exemption: Peak 220k -> 10k (-210k) & 200k -> 0d (floorClamped == False)",
            r_val_peak.status_code == 200
            and vp_peak.get("valid") is True
            and vp_peak.get("discountMode") == "COURT_CREDIT"
            and vp_peak.get("floorClamped") is False
            and float(vp_peak.get("discountAmount") or 0) == 210000.0
            and vp_peak.get("finalPrice") is not None
            and float(vp_peak.get("finalPrice")) == 10000.0
            and r_val_zero.status_code == 200
            and vp_zero.get("valid") is True
            and vp_zero.get("floorClamped") is False
            and vp_zero.get("finalPrice") is not None
            and float(vp_zero.get("finalPrice")) == 0.0,
            f"peak_final={vp_peak.get('finalPrice')}, peak_disc={vp_peak.get('discountAmount')}, peak_clamp={vp_peak.get('floorClamped')}, "
            f"zero_final={vp_zero.get('finalPrice')}, zero_clamp={vp_zero.get('floorClamped')}",
        )

        # 3.5 Verify deep-discount PERCENTAGE voucher STILL clamps strictly at 60% floor (150k - 25% -> 120k)!
        pct_code = f"PCT25P5_{run_rand}"
        created_promo_codes.add(pct_code)
        r_mk_pct = requests.post(
            f"{GATEWAY_URL}/api/admin/promotions",
            headers=admin_auth["headers"],
            json={
                "code": pct_code,
                "description": "QA Phase 5 60% Floor Check",
                "discountPercentage": 25,
                "discountPercent": 25,
                "campaignType": "PROMOTION",
                "discountMode": "PERCENTAGE",
                "priceFloorPct": 60,
                "allowFloorOverride": False,
                "usageLimit": 10,
                "applicableTimeWindow": "08:00-11:00",
                "branchId": 1,
                "startAt": fmt_local_iso(now_local - timedelta(hours=1)),
                "endAt": fmt_local_iso(now_local + timedelta(days=5)),
                "isActive": True,
            },
            timeout=10,
        )
        mk_pct_json = r_mk_pct.json() if r_mk_pct.status_code in (200, 201) else {}
        pct_id = mk_pct_json.get("id") or (mk_pct_json.get("data") or {}).get("id")
        if pct_id:
            created_promo_ids.append(int(pct_id))

        r_val_pct = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": pct_code,
                "fieldId": FIELD_ID,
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
        vp_pct = r_val_pct.json() if r_val_pct.status_code == 200 else {}
        log_step(
            "Suite 3.5 PERCENTAGE Voucher Keeps 60% Floor Guardrail (150k - 25% -> Clamped 120,000d, floorClamped == True)",
            r_mk_pct.status_code in (200, 201)
            and r_val_pct.status_code == 200
            and vp_pct.get("valid") is True
            and vp_pct.get("floorClamped") is True
            and float(vp_pct.get("finalPrice") or 0) == 120000.0,
            f"pct_http={r_val_pct.status_code}, floorClamped={vp_pct.get('floorClamped')}, finalPrice={vp_pct.get('finalPrice')}",
        )

        # 3.6 Bank Refund Double-Spend Lock: revokes CR105_* immediately & transitions to BANK_REFUND_PENDING -> BANK_REFUNDED
        r_ref_req = requests.post(
            f"{GATEWAY_URL}/api/tournaments/registrations/{expired_winner['registration_code']}/request-bank-refund",
            json={
                "phone": expired_winner["phone"],
                "bank_name": "Vietcombank",
                "account_number": "0123456789",
                "account_name": "QA TEST REFUND",
            },
            timeout=15,
        )
        ref_body = r_ref_req.json() if r_ref_req.status_code == 200 else {}

        # Verify revoked CR105_* can NO LONGER be used at checkout (HTTP 400)!
        r_val_revoked = requests.post(
            f"{GATEWAY_URL}/api/promotions/validate",
            headers=user_auth["headers"],
            json={
                "voucherCode": credit_code_late,
                "fieldId": FIELD_ID,
                "branchId": 1,
                "sportType": "Bóng đá",
                "date": play_date,
                "slots": [{"startTime": "18:00", "endTime": "19:00", "basePrice": 200000, "effectivePrice": 220000}],
            },
            timeout=10,
        )

        # Verify in MSSQL that credit code is revoked & Admin settles BANK_REFUND_PENDING -> BANK_REFUNDED
        conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
        try:
            with conn_bk.cursor(as_dict=True) as cur:
                cur.execute("SELECT is_active, lifecycle_status FROM dbo.promotions WHERE code = %s", (credit_code_late,))
                revoked_promo = cur.fetchone() or {}
        finally:
            conn_bk.close()

        reg_id_late = st_late.get("id") or expired_winner["registration_id"]
        r_settle = requests.patch(
            f"{GATEWAY_URL}/api/admin/tournaments/registrations/{reg_id_late}/refund-settled",
            headers=admin_auth["headers"],
            timeout=10,
        )
        settle_body = r_settle.json() if r_settle.status_code == 200 else {}

        log_step(
            "Suite 3.6 Bank Refund Double-Spend Lock: CR105_* Revoked Immediately (400 on Reuse) -> BANK_REFUND_PENDING -> BANK_REFUNDED",
            r_ref_req.status_code == 200
            and ref_body.get("payment_status") == "BANK_REFUND_PENDING"
            and revoked_promo.get("is_active") in (0, False)
            and str(revoked_promo.get("lifecycle_status") or "").upper() == "REVOKED"
            and r_val_revoked.status_code == 400
            and r_settle.status_code == 200
            and settle_body.get("payment_status") == "BANK_REFUNDED",
            f"req_status={ref_body.get('payment_status')}, promo_active={revoked_promo.get('is_active')}/{revoked_promo.get('lifecycle_status')}, "
            f"reuse_http={r_val_revoked.status_code}, settle_status={settle_body.get('payment_status')}",
        )

        # =====================================================================
        # SUITE 4: PUBLIC PII STRIPPING + 0ms CANCEL UNLOCK + BULK 105% CREDIT
        # =====================================================================
        log_section("SUITE 4: Strict Public PII Protection, 0ms Cancel Court Unlock & Bulk 105% COURT_CREDIT")

        # 4.1 Strict PII Stripping on PUBLIC GET /api/tournaments/{slug}
        r_pub_detail = requests.get(f"{GATEWAY_URL}/api/tournaments/{slug}", timeout=10)
        pub_raw_text = r_pub_detail.text
        pub_tour = (r_pub_detail.json() or {}).get("tournament") or {}
        confirmed_teams = pub_tour.get("confirmed_teams") or []
        team_keys_clean = all(
            set(t.keys()).issubset({"team_name", "elo_avg", "created_at"})
            for t in confirmed_teams
        )
        pii_leaked = (
            valid_winner_1["phone"] in pub_raw_text
            or valid_winner_2["phone"] in pub_raw_text
            or expired_winner["phone"] in pub_raw_text
            or valid_winner_1["email"] in pub_raw_text
            or valid_winner_2["email"] in pub_raw_text
            or "@" in json.dumps(confirmed_teams)
            or "contact_phone" in pub_raw_text
            or "contact_email" in pub_raw_text
        )
        log_step(
            "Suite 4.1 PUBLIC GET /api/tournaments/:slug Contains Confirmed Team Names with ZERO PII (No Phone/Email)",
            r_pub_detail.status_code == 200
            and len(confirmed_teams) == 2
            and team_keys_clean
            and not pii_leaked,
            f"confirmed_teams={[t.get('team_name') for t in confirmed_teams]}, keys_clean={team_keys_clean}, pii_leaked={pii_leaked}",
        )

        # 4.2 Admin Cancel Tournament -> 0ms Instant Court Unlock + Bulk 105% COURT_CREDIT for BOTH PAID Teams!
        t_cancel0 = time.perf_counter()
        r_cancel = requests.post(
            f"{GATEWAY_URL}/api/admin/tournaments/{tid}/cancel",
            headers=admin_auth["headers"],
            json={"cancel_reason": "Bão lớn — QA Phase 5 kiểm thử mở khóa sân 0ms & hoàn tín dụng 105%"},
            timeout=20,
        )
        cancel_json = r_cancel.json() if r_cancel.status_code == 200 else {}

        # IMMEDIATELY (0ms sleep!) attempt retail booking hold on the previously blocked Field 1 14:00-15:00 slot!
        r_hold_unlocked = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": block_date,
                "slots": [{"startTime": "14:00", "endTime": "15:00"}],
                "attribution_campaign_code": "CAMP_UNLOCK_P5",
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "HERO_WIDE",
            },
            timeout=10,
        )
        unlock_ms = round((time.perf_counter() - t_cancel0) * 1000.0, 2)
        unlock_json = r_hold_unlocked.json() if r_hold_unlocked.status_code in (200, 201) else {}
        active_hold_token = unlock_json.get("holdToken")

        # Verify BOTH PAID teams received automatic 105% COURT_CREDIT (210,000d each)!
        r_admin_regs = requests.get(
            f"{GATEWAY_URL}/api/admin/tournaments/{tid}/registrations",
            headers=admin_auth["headers"],
            timeout=10,
        )
        admin_regs = (r_admin_regs.json() or {}).get("registrations") or (r_admin_regs.json() or {}).get("data") or []
        paid_pair = [
            reg for reg in admin_regs
            if reg.get("registration_code") in (valid_winner_1["registration_code"], valid_winner_2["registration_code"])
        ]
        bulk_credits: List[str] = []
        for reg in paid_pair:
            cc = str(reg.get("issued_credit_code") or "")
            if cc:
                bulk_credits.append(cc)
                created_promo_codes.add(cc)

        bulk_credits_ok = (
            len(paid_pair) == 2
            and len(set(bulk_credits)) == 2
            and all(
                reg.get("payment_status") == "CREDITED_105"
                and str(reg.get("issued_credit_code") or "").startswith("CR105_")
                for reg in paid_pair
            )
        )
        # Verify both CR105 codes exist in dbo.promotions with fixed_discount_amount == 210000
        promo_bulk_rows = []
        if bulk_credits:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor(as_dict=True) as cur:
                    for cc in bulk_credits:
                        cur.execute("SELECT code, discount_mode, fixed_discount_amount, is_active FROM dbo.promotions WHERE code = %s", (cc,))
                        row = cur.fetchone()
                        if row:
                            promo_bulk_rows.append(row)
            finally:
                conn_bk.close()

        promo_bulk_ok = len(promo_bulk_rows) == 2 and all(
            r.get("discount_mode") == "COURT_CREDIT"
            and float(r.get("fixed_discount_amount") or 0) == 210000.0
            and r.get("is_active") in (1, True)
            for r in promo_bulk_rows
        )

        log_step(
            "Suite 4.2 Cancel Tournament -> 0ms Instant Court Unlock (Hold 200/201) + Both PAID Teams Auto-Issued 105% COURT_CREDIT (210k)",
            r_cancel.status_code == 200
            and r_hold_unlocked.status_code in (200, 201)
            and bool(active_hold_token)
            and bulk_credits_ok
            and promo_bulk_ok,
            f"cancel_http={r_cancel.status_code}, unlock_hold_http={r_hold_unlocked.status_code}, cancel+unlock={unlock_ms}ms, "
            f"issued_credits={bulk_credits}",
        )

        # 4.3 Admin Registrations UTF-8 BOM CSV Export
        r_reg_csv = requests.get(
            f"{GATEWAY_URL}/api/admin/tournaments/{tid}/registrations/export-csv",
            headers=admin_auth["headers"],
            timeout=10,
        )
        csv_bytes = r_reg_csv.content
        csv_text = csv_bytes.decode("utf-8-sig", errors="replace")
        has_reg_bom = csv_bytes.startswith(b"\xef\xbb\xbf")
        log_step(
            "Suite 4.3 Admin Tournament Registrations Export CSV (UTF-8 BOM + Full Admin Contact Info)",
            r_reg_csv.status_code == 200
            and "text/csv" in str(r_reg_csv.headers.get("content-type", "")).lower()
            and has_reg_bom
            and valid_winner_1["phone"] in csv_text
            and valid_winner_2["registration_code"] in csv_text,
            f"HTTP {r_reg_csv.status_code}, size={len(csv_bytes)}B, has_bom={has_reg_bom}",
        )

        # =====================================================================
        # SUITE 5: DECOUPLED LEADS SMART UPSERT (sporty_ai_db) & ATTRIBUTION
        # =====================================================================
        log_section("SUITE 5: Decoupled Marketing Leads Smart Upsert (sporty_ai_db) & Attribution CRM")

        # 5.1 Invalid phone rejected with HTTP 400
        r_bad_lead = requests.post(
            f"{GATEWAY_URL}/api/marketing/leads",
            json={
                "source_type": "TOURNAMENT_NOTIFY",
                "phone": "12345",
                "tournament_slug": lead_slug,
            },
            timeout=10,
        )
        log_step(
            "Suite 5.1 Invalid Vietnamese Phone Rejected on POST /api/marketing/leads (HTTP 400)",
            r_bad_lead.status_code == 400,
            f"bad_phone_http={r_bad_lead.status_code}",
        )

        # 5.2 Send 2 consecutive requests with SAME phone (+84 vs 0 format) + same tournament_slug + attribution -> ONLY 1 upserted row!
        r_lead1 = requests.post(
            f"{GATEWAY_URL}/api/marketing/leads",
            json={
                "source_type": "TOURNAMENT_NOTIFY",
                "phone": lead_phone_plus84,
                "full_name": "Nguyễn Văn A (Lần 1)",
                "email": f"lead1.{run_rand}@qa-sporty.vn",
                "tournament_slug": lead_slug,
                "interested_sport": "Bóng đá",
                "branch_id": 1,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "HERO_WIDE",
                "consent_marketing": True,
            },
            timeout=10,
        )
        l1 = r_lead1.json() if r_lead1.status_code == 200 else {}
        lead_id = (l1.get("lead") or {}).get("id")

        r_lead2 = requests.post(
            f"{GATEWAY_URL}/api/marketing/leads",
            json={
                "source_type": "TOURNAMENT_NOTIFY",
                "phone": lead_phone_norm,
                "full_name": "Nguyễn Văn A (Đã Cập Nhật Lần 2)",
                "email": f"lead2.{run_rand}@qa-sporty.vn",
                "tournament_slug": lead_slug,
                "interested_sport": "Cầu lông",
                "branch_id": 1,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "HERO_WIDE",
                "notes": "Cần tư vấn đăng ký giải công ty",
                "consent_marketing": True,
            },
            timeout=10,
        )
        l2 = r_lead2.json() if r_lead2.status_code == 200 else {}

        # Verify directly in MSSQL sporty_ai_db.dbo.marketing_leads -> EXACTLY 1 ROW (0 duplicates)!
        conn_ai = mssql_connect(os.getenv("AI_DB_NAME", "sporty_ai_db"))
        try:
            with conn_ai.cursor(as_dict=True) as cur:
                cur.execute(
                    "SELECT * FROM dbo.marketing_leads WHERE phone = %s AND tournament_slug = %s",
                    (lead_phone_norm, lead_slug),
                )
                db_leads = cur.fetchall()
        finally:
            conn_ai.close()

        db_lead = db_leads[0] if len(db_leads) == 1 else {}
        log_step(
            "Suite 5.2 2 Consecutive Leads (+84 & 0 Format) -> Both HTTP 200, EXACTLY 1 Upserted Row in sporty_ai_db + Attribution Saved",
            r_lead1.status_code == 200
            and l1.get("created") is True
            and l1.get("upserted") is False
            and r_lead2.status_code == 200
            and l2.get("created") is False
            and l2.get("upserted") is True
            and (l2.get("lead") or {}).get("id") == lead_id
            and len(db_leads) == 1
            and db_lead.get("phone") == lead_phone_norm
            and db_lead.get("full_name") == "Nguyễn Văn A (Đã Cập Nhật Lần 2)"
            and db_lead.get("attribution_placement") == "HOMEPAGE_HERO"
            and db_lead.get("attribution_variant") == "HERO_WIDE"
            and db_lead.get("consent_marketing") in (1, True),
            f"lead_id={lead_id}, db_count={len(db_leads)}, phone={db_lead.get('phone')}, "
            f"placement={db_lead.get('attribution_placement')}, name='{db_lead.get('full_name')}'",
        )

        # 5.3 Public Unsubscribe -> consent_marketing=0 & unsubscribed_at IS NOT NULL
        r_unsub = requests.post(
            f"{GATEWAY_URL}/api/marketing/leads/unsubscribe",
            json={"phone": lead_phone_plus84, "tournament_slug": lead_slug},
            timeout=10,
        )
        unsub_json = r_unsub.json() if r_unsub.status_code == 200 else {}
        conn_ai = mssql_connect(os.getenv("AI_DB_NAME", "sporty_ai_db"))
        try:
            with conn_ai.cursor(as_dict=True) as cur:
                cur.execute(
                    "SELECT consent_marketing, unsubscribed_at FROM dbo.marketing_leads WHERE id = %s",
                    (lead_id,),
                )
                unsub_row = cur.fetchone() or {}
        finally:
            conn_ai.close()

        log_step(
            "Suite 5.3 Public POST /api/marketing/leads/unsubscribe Sets consent_marketing=0 & unsubscribed_at",
            r_unsub.status_code == 200
            and int(unsub_json.get("updated_count") or 0) >= 1
            and unsub_row.get("consent_marketing") in (0, False)
            and unsub_row.get("unsubscribed_at") is not None,
            f"HTTP {r_unsub.status_code}, updated={unsub_json.get('updated_count')}, consent={unsub_row.get('consent_marketing')}",
        )

        # 5.4 Admin RBAC (403 for User), Admin GET, PATCH status & UTF-8 BOM CSV Export
        r_lead_rbac = requests.get(
            f"{GATEWAY_URL}/api/admin/marketing/leads",
            headers=user_auth["headers"],
            timeout=10,
        )
        r_lead_get = requests.get(
            f"{GATEWAY_URL}/api/admin/marketing/leads",
            headers=admin_auth["headers"],
            params={"search": lead_phone_norm},
            timeout=10,
        )
        lg = r_lead_get.json() if r_lead_get.status_code == 200 else {}
        r_lead_patch = requests.patch(
            f"{GATEWAY_URL}/api/admin/marketing/leads/{lead_id}",
            headers=admin_auth["headers"],
            json={"status": "CONTACTED", "notes": "Admin đã gọi xác nhận"},
            timeout=10,
        )
        lp = r_lead_patch.json() if r_lead_patch.status_code == 200 else {}
        r_lead_csv = requests.get(
            f"{GATEWAY_URL}/api/admin/marketing/leads/export-csv",
            headers=admin_auth["headers"],
            params={"search": lead_phone_norm},
            timeout=10,
        )
        lcsv_bytes = r_lead_csv.content
        lcsv_text = lcsv_bytes.decode("utf-8-sig", errors="replace")

        log_step(
            "Suite 5.4 Admin Leads RBAC (403), GET Search, PATCH -> CONTACTED & UTF-8 BOM CSV Export",
            r_lead_rbac.status_code == 403
            and r_lead_get.status_code == 200
            and any((x.get("id") == lead_id) for x in (lg.get("leads") or []))
            and r_lead_patch.status_code == 200
            and (lp.get("lead") or {}).get("status") == "CONTACTED"
            and r_lead_csv.status_code == 200
            and lcsv_bytes.startswith(b"\xef\xbb\xbf")
            and lead_phone_norm in lcsv_text
            and "CONTACTED" in lcsv_text,
            f"user_rbac={r_lead_rbac.status_code}, get_cnt={lg.get('count')}, patched={(lp.get('lead') or {}).get('status')}, "
            f"csv_size={len(lcsv_bytes)}B",
        )

    finally:
        # =====================================================================
        # CLEANUP: 100% Clean Teardown across Booking, Payment & AI Databases
        # =====================================================================
        log_section("CLEANUP: Tearing Down All Phase 5 Temporary DB Rows (Booking / Payment / AI)")

        # 1. Release active booking hold from Suite 4
        if active_hold_token:
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/booking-holds/release",
                    headers=user_auth["headers"],
                    json={"holdToken": active_hold_token},
                    timeout=10,
                )
            except Exception:
                pass

        # 2. Clean sporty_booking_db
        try:
            conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
            try:
                with conn_bk.cursor() as cur:
                    for pid in created_promo_ids:
                        cur.execute("DELETE FROM dbo.promotions WHERE id = %s", (pid,))
                    for pc in created_promo_codes:
                        cur.execute("DELETE FROM dbo.promotions WHERE code = %s OR voucher_code = %s", (pc, pc))
                    for rc in created_reg_codes:
                        cur.execute("DELETE FROM dbo.promotions WHERE source_registration_code = %s", (rc,))
                    for t_id in created_tournament_ids:
                        cur.execute("DELETE FROM dbo.tournament_registrations WHERE tournament_id = %s", (t_id,))
                        cur.execute("DELETE FROM dbo.tournament_court_blocks WHERE tournament_id = %s", (t_id,))
                        cur.execute("DELETE FROM dbo.tournaments WHERE id = %s", (t_id,))
                conn_bk.commit()
                log_step(
                    "Cleanup 5.1 Cleaned sporty_booking_db (tournaments, registrations, court_blocks, promotions)",
                    True,
                    f"tournaments={created_tournament_ids}, promos={len(created_promo_codes)}",
                )
            finally:
                conn_bk.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_booking_db cleanup warning: {exc}{C.RESET}")

        # 3. Clean sporty_payment_db
        try:
            conn_pm = mssql_connect(os.getenv("PAYMENT_DB_NAME", "sporty_payment_db"))
            try:
                with conn_pm.cursor() as cur:
                    for tx in created_tx_ids:
                        cur.execute("DELETE FROM dbo.payment_transactions WHERE reference_code = %s", (tx,))
                    for rc in created_reg_codes:
                        cur.execute("DELETE FROM dbo.payments WHERE registration_code = %s", (rc,))
                    for t_id in created_tournament_ids:
                        cur.execute("DELETE FROM dbo.payments WHERE tournament_id = %s", (t_id,))
                conn_pm.commit()
                log_step(
                    "Cleanup 5.2 Cleaned sporty_payment_db (payments & payment_transactions)",
                    True,
                    f"reg_codes={len(created_reg_codes)}, tx_ids={len(created_tx_ids)}",
                )
            finally:
                conn_pm.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_payment_db cleanup warning: {exc}{C.RESET}")

        # 4. Clean sporty_ai_db marketing_leads
        try:
            conn_ai = mssql_connect(os.getenv("AI_DB_NAME", "sporty_ai_db"))
            try:
                with conn_ai.cursor() as cur:
                    cur.execute(
                        "DELETE FROM dbo.marketing_leads WHERE phone = %s OR tournament_slug = %s",
                        (lead_phone_norm, lead_slug),
                    )
                conn_ai.commit()
                log_step(
                    "Cleanup 5.3 Cleaned sporty_ai_db (dbo.marketing_leads)",
                    True,
                    f"phone={lead_phone_norm}, slug={lead_slug}",
                )
            finally:
                conn_ai.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_ai_db cleanup warning: {exc}{C.RESET}")

    elapsed_total = round(time.perf_counter() - t_suite_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 90}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL 5 PHASE 2 (PHASE 5 E2E) TOURNAMENT, LAZY TTL, 105% CREDIT & LEADS SUITES PASSED 100%! ({elapsed_total}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 90}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_phase5_e2e()
    except Exception as exc:
        print(f"\n{C.BOLD}{C.RED}PHASE 5 E2E VERIFICATION FAILED: {exc}{C.RESET}")
        sys.exit(1)
