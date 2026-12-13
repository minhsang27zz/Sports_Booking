"""
=============================================================================
SPORTY SYSTEM v2.0 - PHASE 4 (TEST PHASE 7) FULL E2E VERIFICATION SUITE:
OMNICHANNEL PERSONALIZATION, IN-APP BELL, RABBITMQ EMAIL/MAILBOX, 1-CLICK
UNSUBSCRIBE, WIN-BACK 30D COOLDOWN, SOCIAL WEBHOOK HMAC, REFERRAL ANTI-FRAUD,
LOYALTY TIERS, VIP 24H EARLY ACCESS, VIP EQUIPMENT PERK, 5/5 CHECK-IN & LEADERBOARD
File: datasets-and-tests/test_phase7_omnichannel_personalization_and_retention.py

VERIFIES ALL 5 REQUIRED PHASE 4 SUITES AGAINST LIVE SERVICES (5000/5001/5002/5003/5004):
- Suite 1: Personalization (< 25ms) & Bell dedupe_key
  * Registers User A -> sets PUT /api/users/me/preferences (favorite_sports=['Cầu lông'], preferred_branch_id=1)
  * Syncs 2 equal-priority active HOMEPAGE_HERO banners (Football vs Badminton)
  * Calls GET /api/promotions/active-banners with User A JWT -> asserts Badminton ranks #1,
    isPersonalizedMatch=True, personalizationScore > 0, warm latency < 25ms
  * Triggers LOW_SLOTS_FOMO notification twice with identical dedupe_key -> asserts strictly 1 row
    in sporty_booking_db.dbo.user_notifications, unread_count >= 1, PATCH /:id/read -> unread_count == 0

- Suite 2: RabbitMQ Consumer, 1-Click Unsubscribe, Win-Back 30d Cooldown & Social Webhook HMAC
  * Verifies tampered HMAC token -> HTTP 400; valid HMAC token -> HTTP 200 on POST /api/marketing/unsubscribe
  * Verifies sporty_ai_db.dbo.marketing_leads (consent_marketing=0, unsubscribed_at NOT NULL)
    AND sporty_identity_catalog_db.dbo.users (email_notifications_enabled=0)
  * Seeds 2 dormant users (>14d old paid booking): User B (unsubscribed) & User C (consented)
  * Calls POST /api/admin/marketing/run-winback-cycle (1st run) -> User C gets 1 personal WB_* voucher
    + bell + email dispatch log; User B skipped (skipped_unsubscribed >= 1, 0 vouchers/emails);
    personal WB_* voucher NEVER leaks to public active-banners
  * Calls run-winback-cycle (2nd run immediately) -> vouchers_issued == 0, skipped_cooldown_30d >= 1
  * Dispatches Social Webhook POST /api/ai/marketing/campaigns/{code}/dispatch-social-webhook ->
    verifies bit-for-bit HMAC-SHA256 signature + dbo.MarketingWebhookLogs persistence & GET logs

- Suite 3: Referral Anti-Fraud & Dual First-Paid-Booking Reward
  * Self-referral, matching phone, matching email, and invalid referral code -> blocked (HTTP 400)
  * Fresh User D registers with Referrer User A's REF_* code -> status='REGISTERED', 0 vouchers yet
  * User D completes 1st PAID booking (> 0đ) -> status='QUALIFIED_REWARDED', BOTH A & D receive
    personal vouchers (REF_R_* & REF_N_*), +100 loyalty points (REFERRAL_REWARD), & bell notifications
  * User D completes 2nd PAID booking -> ZERO duplicate referral vouchers or +100 loyalty points

- Suite 4: Loyalty Tier, VIP 24h Early Access, VIP Equipment Perk, 5/5 Check-in & Leaderboard
  * Creates tournament in 24h VIP early-access window (registration_open_at = now + 12h, vip_early_access_hours = 24)
  * Fresh BRONZE User E registers -> HTTP 403
  * Awards +1100 pts via POST /api/internal/loyalty/award (idempotent check too) -> tier == GOLD
  * GOLD User E registers -> HTTP 200/201 PENDING_PAYMENT + VietQR hold
  * GOLD User E books court -> bonus_perks auto-includes VIP equipment perk
  * GOLD User E completes 5 paid bookings & Staff (Role 2) scans all 5 QR codes via POST /api/check-ins/scan ->
    5th scan unlocks CHAL_{YYYYMM}_{uid} (challenge_completed=True), visible in /api/challenges/monthly & /api/wallet/me
  * Public GET /api/leaderboard (NO Auth) -> top_active_month, top_elo, top_fair_play with ZERO PII

- Suite 5: Hardware VRAM (< 3.5GB) & 100% Clean Teardown across all DBs + Disk
=============================================================================
"""

import base64
import hashlib
import hmac
import json
import os
import random
import re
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
IDENTITY_SERVICE_DIR = REPO_ROOT / "services" / "1-identity-catalog-service"
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
PAYMENT_SERVICE_DIR = REPO_ROOT / "services" / "3-payment-service"
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"
MAILBOX_DIR = BOOKING_SERVICE_DIR / "logs" / "mailbox"

load_dotenv(IDENTITY_SERVICE_DIR / ".env")
load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(PAYMENT_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
IDENTITY_URL = "http://127.0.0.1:5001"
BOOKING_URL = "http://127.0.0.1:5002"
PAYMENT_URL = "http://127.0.0.1:5003"
AI_URL = "http://127.0.0.1:5004"

INTERNAL_SECRET = (os.getenv("INTERNAL_SERVICE_SECRET") or "sporty_internal_secret_2026").strip()
JWT_SECRET = (os.getenv("JWT_SECRET") or "sporty_jwt_super_secret_key_2026").strip()
UNSUBSCRIBE_SECRET = (os.getenv("UNSUBSCRIBE_HMAC_SECRET") or JWT_SECRET).strip()
SOCIAL_WEBHOOK_SECRET = (os.getenv("SOCIAL_WEBHOOK_SECRET") or JWT_SECRET).strip()

FIELD_ID = 1  # San bong co nhan tao A (Branch 1, base_price = 200,000d)
VIP_PERK_EXPECTED = "👑 Đặc quyền Hạng Vàng/Pro: Miễn phí mượn bóng/vợt tiêu chuẩn tại quầy"


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 96}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 96}{C.RESET}")


def log_step(name: str, passed: bool, detail: str = "", raise_on_fail: bool = True) -> None:
    icon = f"{C.GREEN}[PASS]{C.RESET}" if passed else f"{C.RED}[FAIL]{C.RESET}"
    print(f" {icon} {C.BOLD}{name}{C.RESET} {detail}")
    if not passed and raise_on_fail:
        raise AssertionError(f"Step failed: {name} - {detail}")


def db_connect(db_name: str):
    return pymssql.connect(
        server=os.getenv("DB_HOST", "localhost"),
        port=int(os.getenv("DB_PORT", "1433")),
        user=os.getenv("DB_USER", "sa"),
        password=os.getenv("DB_PASSWORD", "123456"),
        database=db_name,
        timeout=15,
        login_timeout=15,
    )


def db_query(db_name: str, sql_text: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = db_connect(db_name)
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql_text, params)
            return cur.fetchall() or []
    finally:
        conn.close()


def db_exec(db_name: str, sql_text: str, params: tuple = ()) -> int:
    conn = db_connect(db_name)
    try:
        with conn.cursor() as cur:
            cur.execute(sql_text, params)
            rc = int(cur.rowcount or 0)
        conn.commit()
        return rc
    finally:
        conn.close()


def db_insert_returning(db_name: str, sql_text: str, params: tuple = ()) -> List[Dict[str, Any]]:
    conn = db_connect(db_name)
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql_text, params)
            rows = cur.fetchall() or []
        conn.commit()
        return rows
    finally:
        conn.close()


def get_mssql_now() -> datetime:
    rows = db_query("sporty_booking_db", "SELECT SYSDATETIME() AS now_dt")
    dt = rows[0]["now_dt"]
    if isinstance(dt, datetime):
        return dt.replace(microsecond=0)
    return datetime.now().replace(microsecond=0)


def fmt_iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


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


def register_user(
    username: str,
    full_name: str,
    email: str,
    phone: str,
    password: str = "TestPass123!",
    referral_code: Optional[str] = None,
) -> requests.Response:
    payload: Dict[str, Any] = {
        "username": username,
        "password": password,
        "full_name": full_name,
        "email": email,
        "phone": phone,
    }
    if referral_code is not None:
        payload["referral_code"] = referral_code
    return requests.post(f"{GATEWAY_URL}/api/auth/register", json=payload, timeout=12)


def generate_unsubscribe_token(
    email: Optional[str] = None,
    phone: Optional[str] = None,
    user_id: Optional[int] = None,
    secret: Optional[str] = None,
) -> str:
    payload: Dict[str, Any] = {}
    if email:
        payload["email"] = email.strip().lower()
    if phone:
        payload["phone"] = phone.strip()
    if user_id is not None:
        payload["user_id"] = int(user_id)
    compact = json.dumps(payload, separators=(",", ":"), sort_keys=True, ensure_ascii=False)
    b64 = base64.urlsafe_b64encode(compact.encode("utf-8")).decode("ascii").rstrip("=")
    sig = hmac.new((secret or UNSUBSCRIBE_SECRET).encode("utf-8"), b64.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"{b64}.{sig}"


def create_and_pay_booking(
    user_auth: Dict[str, Any],
    booking_date: str,
    slot_str: str,
    customer_name: str,
    customer_phone: str,
    cleanup_booking_ids: List[int],
    field_id: int = FIELD_ID,
) -> Dict[str, Any]:
    """Creates a real booking (hold -> confirm -> internal sync-payment PAID) and returns booking + check-in token."""
    parts = [p.strip() for p in slot_str.split("-")]
    slot_obj = {"startTime": parts[0], "endTime": parts[1]}
    hold_res = requests.post(
        f"{GATEWAY_URL}/api/booking-holds/hold",
        headers=user_auth["headers"],
        json={
            "fieldId": field_id,
            "date": booking_date,
            "slots": [slot_obj],
        },
        timeout=12,
    )
    if hold_res.status_code not in (200, 201):
        raise RuntimeError(f"Hold failed ({booking_date} {slot_str}): HTTP {hold_res.status_code} {hold_res.text[:240]}")
    hold_data = hold_res.json()
    hold_token = hold_data.get("holdToken") or hold_data.get("hold_token")
    lock_token = hold_data.get("lockToken") or hold_data.get("lock_token")

    conf_res = requests.post(
        f"{GATEWAY_URL}/api/booking/confirm",
        headers=user_auth["headers"],
        json={
            "fieldId": field_id,
            "date": booking_date,
            "slots": [slot_obj],
            "holdToken": hold_token,
            "lockToken": lock_token,
            "customerName": customer_name,
            "customerPhone": customer_phone,
        },
        timeout=12,
    )
    if conf_res.status_code not in (200, 201):
        raise RuntimeError(f"Confirm failed ({booking_date} {slot_str}): HTTP {conf_res.status_code} {conf_res.text[:240]}")
    conf_data = conf_res.json()
    booking_id = int(conf_data.get("bookingId") or (conf_data.get("booking") or {}).get("id"))
    booking_code = conf_data.get("bookingCode") or (conf_data.get("booking") or {}).get("booking_code")
    final_price = float(conf_data.get("finalPrice") or (conf_data.get("booking") or {}).get("total_price") or 200000)
    cleanup_booking_ids.append(booking_id)

    pay_res = requests.post(
        f"{BOOKING_URL}/api/internal/bookings/sync-payment",
        headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
        json={
            "type": "confirmed",
            "bookingId": booking_id,
            "bookingCode": booking_code,
            "amount": final_price,
            "paidAmount": final_price,
            "paymentMethod": "QR_BANKING",
            "transactionId": f"QA_TX_{booking_code}",
        },
        timeout=12,
    )
    if pay_res.status_code != 200:
        raise RuntimeError(f"sync-payment failed for booking #{booking_id}: HTTP {pay_res.status_code} {pay_res.text[:240]}")

    # Fetch generated check-in token via real HTTP endpoint GET /api/check-ins/booking/:bookingId
    qr_token: Optional[str] = None
    qr_res = requests.get(
        f"{BOOKING_URL}/api/check-ins/booking/{booking_id}",
        headers=user_auth["headers"],
        timeout=10,
    )
    if qr_res.status_code == 200 and qr_res.content:
        qdata = qr_res.json()
        inner = qdata.get("data") or qdata
        qr_token = inner.get("token") or inner.get("qrToken") or inner.get("qr_checkin_token") or qdata.get("token") or qdata.get("qrToken")

    return {
        "booking_id": booking_id,
        "booking_code": booking_code,
        "final_price": final_price,
        "confirm_response": conf_data,
        "qr_token": qr_token,
    }


def main() -> int:
    run_tag = f"{int(time.time()) % 100000}{random.randint(10, 99)}"
    run_prefix = f"qap7_{run_tag}"

    cleanup_user_ids: List[int] = []
    cleanup_emails: Set[str] = set()
    cleanup_phones: Set[str] = set()
    cleanup_promo_ids: List[int] = []
    cleanup_promo_codes: Set[str] = set()
    cleanup_booking_ids: List[int] = []
    cleanup_tournament_ids: List[int] = []
    cleanup_reg_codes: Set[str] = set()
    cleanup_campaign_codes: Set[str] = set()
    pre_existing_posters: Set[str] = set()
    pre_existing_mailbox: Set[str] = set()

    if POSTERS_DIR.is_dir():
        pre_existing_posters = {p.name for p in POSTERS_DIR.iterdir() if p.is_file()}
    if MAILBOX_DIR.is_dir():
        pre_existing_mailbox = {p.name for p in MAILBOX_DIR.iterdir() if p.is_file()}

    metrics: Dict[str, Any] = {}
    passed_count = 0
    failed_steps: List[str] = []

    def check(name: str, cond: bool, detail: str = "", fatal: bool = False) -> None:
        nonlocal passed_count
        log_step(name, cond, detail, raise_on_fail=fatal)
        if cond:
            passed_count += 1
        else:
            failed_steps.append(f"{name}: {detail}")

    try:
        log_section("PHASE 4 (TEST PHASE 7) INITIALIZATION & AUTHENTICATION")
        admin_auth = login("admin", "123456")
        staff_auth = login("staff", "123456")
        mssql_now = get_mssql_now()
        current_ym = mssql_now.strftime("%Y-%m")
        current_ym_compact = mssql_now.strftime("%Y%m")
        check(
            "Admin/Staff Auth & MSSQL Clock Sync",
            bool(admin_auth["token"] and staff_auth["token"]),
            f"mssql_now={fmt_iso(mssql_now)}, year_month={current_ym}, run_tag={run_tag}",
        )

        # =====================================================================
        # SUITE 1: PERSONALIZATION (< 25ms) & BELL dedupe_key
        # =====================================================================
        log_section("SUITE 1: PERSONALIZATION (< 25ms) & BELL NOTIFICATION DEDUPLICATION")

        user_a_uname = f"{run_prefix}_usera"
        user_a_email = f"{run_prefix}_a@sporty.qa.local"
        user_a_phone = f"091{run_tag[:7]}"
        cleanup_emails.add(user_a_email)
        cleanup_phones.add(user_a_phone)

        reg_a = register_user(user_a_uname, "QA Phase7 User A", user_a_email, user_a_phone)
        check(
            "Register Synthetic User A",
            reg_a.status_code in (200, 201),
            f"HTTP {reg_a.status_code} body={reg_a.text[:160]}",
        )
        auth_a = login(user_a_uname, "TestPass123!")
        uid_a = int(auth_a["user"].get("id") or auth_a["user"].get("userId"))
        cleanup_user_ids.append(uid_a)

        # Set User A preferences: Cầu lông + Branch 1
        pref_res = requests.put(
            f"{GATEWAY_URL}/api/users/me/preferences",
            headers=auth_a["headers"],
            json={
                "favorite_sports": ["Cầu lông"],
                "preferred_branch_id": 1,
                "email_notifications_enabled": True,
            },
            timeout=10,
        )
        pref_body = pref_res.json() if pref_res.content else {}
        check(
            "PUT /api/users/me/preferences (favorite_sports=['Cầu lông'], branch=1)",
            pref_res.status_code == 200 and pref_body.get("success") is True,
            f"HTTP {pref_res.status_code}, prefs={pref_body.get('data') or pref_body}",
        )

        # Sync 2 equal-priority active banners: Football (branch 2) vs Badminton (branch 1)
        camp_fb = f"QAP7_FB_{run_tag}"
        camp_bm = f"QAP7_BM_{run_tag}"
        cleanup_promo_codes.update([camp_fb, camp_bm])
        start_iso = fmt_iso(mssql_now - timedelta(hours=1))
        end_iso = fmt_iso(mssql_now + timedelta(hours=48))

        for code, sport, branch_id, headline in [
            (camp_fb, "Bóng đá", 2, f"QA P7 Football Banner {run_tag}"),
            (camp_bm, "Cầu lông", 1, f"QA P7 Badminton Banner {run_tag}"),
        ]:
            s_res = requests.post(
                f"{BOOKING_URL}/api/promotions/internal/sync-campaign",
                headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
                json={
                    "campaign_code": code,
                    "voucher_code": code,
                    "campaign_type": "PROMOTION",
                    "display_mode": "LIVE",
                    "campaign_title": headline,
                    "banner_headline": headline,
                    "banner_subtext": "Ưu đãi kiểm thử cá nhân hóa Phase 4",
                    "branch_id": branch_id,
                    "sport_types": [sport],
                    "target_placements": ["HOMEPAGE_HERO"],
                    "priority": 98,
                    "discount_percent": 15,
                    "usage_limit": 50,
                    "start_at": start_iso,
                    "end_at": end_iso,
                    "lifecycle_status": "ACTIVE",
                },
                timeout=10,
            )
            if s_res.status_code not in (200, 201):
                raise RuntimeError(f"sync-campaign failed for {code}: HTTP {s_res.status_code} {s_res.text[:240]}")
            pid = s_res.json().get("promotionId")
            if pid:
                cleanup_promo_ids.append(int(pid))

        # Warmup + measured calls over persistent HTTP Keep-Alive sessions (not interleaved)
        gw_sess = requests.Session()
        be_sess = requests.Session()
        try:
            for _ in range(3):
                be_sess.get(
                    f"{BOOKING_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO",
                    headers=auth_a["headers"],
                    timeout=10,
                )
            be_latencies: List[float] = []
            for _ in range(9):
                t1 = time.perf_counter()
                be_sess.get(
                    f"{BOOKING_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO",
                    headers=auth_a["headers"],
                    timeout=10,
                )
                be_latencies.append((time.perf_counter() - t1) * 1000.0)

            for _ in range(3):
                gw_sess.get(
                    f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO",
                    headers=auth_a["headers"],
                    timeout=10,
                )
            gw_latencies: List[float] = []
            last_banners: List[Dict[str, Any]] = []
            for _ in range(9):
                t0 = time.perf_counter()
                r_gw = gw_sess.get(
                    f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO",
                    headers=auth_a["headers"],
                    timeout=10,
                )
                gw_latencies.append((time.perf_counter() - t0) * 1000.0)
                if r_gw.status_code == 200:
                    last_banners = r_gw.json().get("banners") or r_gw.json().get("data") or []
        finally:
            gw_sess.close()
            be_sess.close()

        gw_median_ms = sorted(gw_latencies)[len(gw_latencies) // 2]
        be_median_ms = sorted(be_latencies)[len(be_latencies) // 2]
        metrics["active_banners_gw_median_ms"] = round(gw_median_ms, 2)
        metrics["active_banners_be_median_ms"] = round(be_median_ms, 2)

        idx_bm = next((i for i, b in enumerate(last_banners) if (b.get("campaignCode") or b.get("campaign_code")) == camp_bm), -1)
        idx_fb = next((i for i, b in enumerate(last_banners) if (b.get("campaignCode") or b.get("campaign_code")) == camp_fb), -1)
        bm_item = last_banners[idx_bm] if idx_bm >= 0 else {}
        fb_item = last_banners[idx_fb] if idx_fb >= 0 else {}
        bm_score = int(bm_item.get("personalizationScore") or bm_item.get("personalization_score") or 0)
        fb_score = int(fb_item.get("personalizationScore") or fb_item.get("personalization_score") or 0)

        check(
            "Personalized Banner Ranking (Badminton > Football, score +60 vs 0)",
            idx_bm >= 0
            and idx_fb >= 0
            and idx_bm < idx_fb
            and bm_item.get("isPersonalizedMatch") is True
            and bm_score > fb_score
            and bool(bm_item.get("personalizationReason")),
            f"idx_bm={idx_bm} (score={bm_score}, reason={bm_item.get('personalizationReason')!r}) vs idx_fb={idx_fb} (score={fb_score})",
        )
        check(
            "Personalized active-banners Warm Latency < 25ms",
            gw_median_ms < 25.0 and be_median_ms < 25.0,
            f"Gateway median={gw_median_ms:.2f}ms (all={[round(x, 1) for x in gw_latencies]}), Booking direct median={be_median_ms:.2f}ms",
        )

        # Guest call (no Auth) keeps neutral non-personalized state
        guest_res = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)
        guest_banners = guest_res.json().get("banners") or [] if guest_res.status_code == 200 else []
        guest_bm = next((b for b in guest_banners if (b.get("campaignCode") or b.get("campaign_code")) == camp_bm), {})
        check(
            "Guest active-banners Preserves Non-Personalized Order",
            guest_res.status_code == 200 and guest_bm.get("isPersonalizedMatch") is False,
            f"HTTP {guest_res.status_code}, guest_bm.isPersonalizedMatch={guest_bm.get('isPersonalizedMatch')}",
        )

        # Bell notification dedupe_key test (LOW_SLOTS_FOMO pushed TWICE with same dedupe_key)
        fomo_dedupe = f"LOW_SLOTS_FOMO_QAP7_{run_tag}"
        push_payload = {
            "user_id": uid_a,
            "notification_type": "LOW_SLOTS_FOMO",
            "title": f"🔥 Giải Cầu lông sắp hết chỗ ({run_tag})",
            "message": "Chỉ còn 2 suất cuối cùng — đăng ký ngay trước khi đóng cổng!",
            "action_url": "/events",
            "metadata": {"remaining_slots": 2, "qa_run": run_tag},
            "dedupe_key": fomo_dedupe,
        }
        p1 = requests.post(
            f"{BOOKING_URL}/api/internal/notifications/push",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json=push_payload,
            timeout=10,
        )
        p2 = requests.post(
            f"{BOOKING_URL}/api/internal/notifications/push",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json=push_payload,
            timeout=10,
        )
        p1_data = p1.json() if p1.content else {}
        p2_data = p2.json() if p2.content else {}
        dedupe_db_rows = db_query(
            "sporty_booking_db",
            "SELECT id, notification_type, is_read FROM dbo.user_notifications WHERE user_id = %s AND dedupe_key = %s",
            (uid_a, fomo_dedupe),
        )
        check(
            "Bell LOW_SLOTS_FOMO Idempotent dedupe_key (2 pushes -> strictly 1 DB row)",
            p1.status_code == 200
            and p2.status_code == 200
            and p1_data.get("created") is True
            and p2_data.get("created") is False
            and p2_data.get("deduplicated") is True
            and len(dedupe_db_rows) == 1,
            f"push1.created={p1_data.get('created')}, push2.deduplicated={p2_data.get('deduplicated')}, db_rows={len(dedupe_db_rows)}",
        )

        # GET /api/notifications -> unread_count == 1 -> PATCH /:id/read -> unread_count == 0
        notif_id = int(dedupe_db_rows[0]["id"])
        list_before = requests.get(f"{GATEWAY_URL}/api/notifications?filter=unread", headers=auth_a["headers"], timeout=10)
        lb_json = list_before.json() if list_before.content else {}
        mark_res = requests.patch(f"{GATEWAY_URL}/api/notifications/{notif_id}/read", headers=auth_a["headers"], timeout=10)
        list_after = requests.get(f"{GATEWAY_URL}/api/notifications?filter=unread", headers=auth_a["headers"], timeout=10)
        la_json = list_after.json() if list_after.content else {}
        check(
            "GET /api/notifications & PATCH /:id/read Lifecycle",
            list_before.status_code == 200
            and int(lb_json.get("unread_count", -1)) == 1
            and mark_res.status_code == 200
            and list_after.status_code == 200
            and int(la_json.get("unread_count", -1)) == 0,
            f"unread_before={lb_json.get('unread_count')}, mark_http={mark_res.status_code}, unread_after={la_json.get('unread_count')}",
        )

        # =====================================================================
        # SUITE 2: UNSUBSCRIBE, WIN-BACK 30D COOLDOWN, RABBITMQ CONSUMER & SOCIAL WEBHOOK HMAC
        # =====================================================================
        log_section("SUITE 2: 1-CLICK UNSUBSCRIBE, WIN-BACK COOLDOWN, RABBITMQ & SOCIAL WEBHOOK HMAC")

        # Register User B (will unsubscribe) and User C (consented)
        user_b_uname = f"{run_prefix}_userb"
        user_b_email = f"{run_prefix}_b@sporty.qa.local"
        user_b_phone = f"092{run_tag[:7]}"
        user_c_uname = f"{run_prefix}_userc"
        user_c_email = f"{run_prefix}_c@sporty.qa.local"
        user_c_phone = f"093{run_tag[:7]}"
        cleanup_emails.update([user_b_email, user_c_email])
        cleanup_phones.update([user_b_phone, user_c_phone])

        rb = register_user(user_b_uname, "QA Dormant Unsub B", user_b_email, user_b_phone)
        rc = register_user(user_c_uname, "QA Dormant Consent C", user_c_email, user_c_phone)
        if rb.status_code not in (200, 201) or rc.status_code not in (200, 201):
            raise RuntimeError(f"Register B/C failed: B={rb.status_code} {rb.text[:160]}, C={rc.status_code} {rc.text[:160]}")
        auth_b = login(user_b_uname, "TestPass123!")
        auth_c = login(user_c_uname, "TestPass123!")
        uid_b = int(auth_b["user"].get("id") or auth_b["user"].get("userId"))
        uid_c = int(auth_c["user"].get("id") or auth_c["user"].get("userId"))
        cleanup_user_ids.extend([uid_b, uid_c])

        # 2.1 Tampered HMAC token rejected (HTTP 400) on BOTH GET & POST /api/marketing/unsubscribe
        valid_tok_b = generate_unsubscribe_token(email=user_b_email, phone=user_b_phone, user_id=uid_b)
        tampered_tok = valid_tok_b[:-4] + ("0000" if not valid_tok_b.endswith("0000") else "ffff")

        unsub_bad_post = requests.post(
            f"{GATEWAY_URL}/api/marketing/unsubscribe",
            json={"token": tampered_tok},
            timeout=10,
        )
        unsub_bad_get = requests.get(
            f"{GATEWAY_URL}/api/marketing/unsubscribe",
            params={"token": tampered_tok},
            timeout=10,
        )
        check(
            "1-Click Unsubscribe Rejects Tampered HMAC Token (HTTP 400)",
            unsub_bad_post.status_code == 400 and unsub_bad_get.status_code == 400,
            f"POST HTTP {unsub_bad_post.status_code}, GET HTTP {unsub_bad_get.status_code}",
        )

        # 2.2 Valid HMAC token succeeds (HTTP 200) + updates marketing_leads & users.email_notifications_enabled = 0
        unsub_ok = requests.post(
            f"{GATEWAY_URL}/api/marketing/unsubscribe",
            json={"token": valid_tok_b},
            timeout=10,
        )
        unsub_ok_json = unsub_ok.json() if unsub_ok.content else {}
        lead_rows_b = db_query(
            "sporty_ai_db",
            "SELECT id, consent_marketing, unsubscribed_at, source_type FROM dbo.marketing_leads WHERE LOWER(email) = %s",
            (user_b_email.lower(),),
        )
        user_rows_b = db_query(
            "sporty_identity_catalog_db",
            "SELECT id, email_notifications_enabled FROM dbo.users WHERE id = %s",
            (uid_b,),
        )
        consent_chk = requests.post(
            f"{AI_URL}/api/ai/internal/marketing/check-consent",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json={"emails": [user_b_email, user_c_email], "phones": [user_b_phone, user_c_phone]},
            timeout=10,
        )
        consent_json = consent_chk.json() if consent_chk.content else {}
        check(
            "1-Click Unsubscribe Valid HMAC -> marketing_leads=0 & users.email_notifications_enabled=0",
            unsub_ok.status_code == 200
            and unsub_ok_json.get("unsubscribed") is True
            and len(lead_rows_b) >= 1
            and int(lead_rows_b[0]["consent_marketing"]) == 0
            and lead_rows_b[0]["unsubscribed_at"] is not None
            and len(user_rows_b) == 1
            and int(user_rows_b[0]["email_notifications_enabled"]) == 0
            and user_b_email.lower() in (consent_json.get("unsubscribed_emails") or [])
            and user_c_email.lower() not in (consent_json.get("unsubscribed_emails") or []),
            f"HTTP {unsub_ok.status_code}, lead_consent={lead_rows_b[0]['consent_marketing'] if lead_rows_b else None}, "
            f"user_email_enabled={user_rows_b[0]['email_notifications_enabled'] if user_rows_b else None}",
        )

        # 2.3 Seed dormant paid bookings (20 days ago) for User B (unsubscribed) and User C (consented)
        dormant_date = (mssql_now - timedelta(days=20)).strftime("%Y-%m-%d")
        for idx, (uid_dorm, cname, cphone) in enumerate([
            (uid_b, "QA Dormant Unsub B", user_b_phone),
            (uid_c, "QA Dormant Consent C", user_c_phone),
        ]):
            bcode = f"SPQAWB{run_tag}{idx}"
            rows_ins = db_insert_returning(
                "sporty_booking_db",
                """
                INSERT INTO dbo.bookings (
                    user_id, field_id, booking_code, booking_date, start_time, end_time,
                    time_slots, total_hours, original_price, discount_amount, total_price,
                    booking_status, status, payment_status, payment_method, paid_at,
                    customer_name, customer_phone, field_name, branch_name, created_at, updated_at
                )
                OUTPUT INSERTED.id
                VALUES (
                    %s, %s, %s, %s, CAST('08:00:00' AS TIME), CAST('09:00:00' AS TIME),
                    '08:00 - 09:00', 1, 200000, 0, 200000,
                    N'Đã duyệt', 'confirmed', 'paid', 'QR_BANKING', DATEADD(DAY, -20, SYSDATETIME()),
                    %s, %s, N'Sân Bóng Cỏ Nhân Tạo A', N'SPORTY Quận 1', DATEADD(DAY, -20, SYSDATETIME()), DATEADD(DAY, -20, SYSDATETIME())
                )
                """,
                (uid_dorm, FIELD_ID, bcode, dormant_date, cname, cphone),
            )
            cleanup_booking_ids.append(int(rows_ins[0]["id"]))

        # Run Win-Back Cycle (1st run)
        wb1 = requests.post(
            f"{GATEWAY_URL}/api/admin/marketing/run-winback-cycle",
            headers=admin_auth["headers"],
            json={"dormantDays": 14, "dryRun": False, "targetUserIds": [uid_b, uid_c]},
            timeout=15,
        )
        wb1_json = wb1.json() if wb1.content else {}
        wb_promos_c = db_query(
            "sporty_booking_db",
            "SELECT id, code, voucher_code, bound_user_id, usage_limit, discount_percent FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'WB_%'",
            (uid_c,),
        )
        wb_promos_b = db_query(
            "sporty_booking_db",
            "SELECT id, code FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'WB_%'",
            (uid_b,),
        )
        for p in wb_promos_c + wb_promos_b:
            cleanup_promo_ids.append(int(p["id"]))
            cleanup_promo_codes.add(str(p["code"]))

        wb_code_c = wb_promos_c[0]["code"] if wb_promos_c else ""
        check(
            "Win-Back Cycle Run #1: Issues 1 WB_* to Consented User C & Skips Unsubscribed User B",
            wb1.status_code == 200
            and int(wb1_json.get("vouchers_issued", -1)) == 1
            and int(wb1_json.get("skipped_unsubscribed", 0)) >= 1
            and len(wb_promos_c) == 1
            and int(wb_promos_c[0]["usage_limit"]) == 1
            and len(wb_promos_b) == 0,
            f"vouchers_issued={wb1_json.get('vouchers_issued')}, skipped_unsub={wb1_json.get('skipped_unsubscribed')}, "
            f"wb_code_c={wb_code_c}, wb_promos_b={len(wb_promos_b)}",
        )

        # Verify personal WB_* voucher NEVER leaks into public active-banners
        pub_banners = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners", timeout=10).json().get("banners") or []
        leaked_wb = [b for b in pub_banners if (b.get("voucherCode") or b.get("code")) == wb_code_c]
        check(
            "Personal WB_* Voucher Does NOT Leak into Public active-banners",
            len(leaked_wb) == 0,
            f"checked {len(pub_banners)} public banners, leaked={len(leaked_wb)}",
        )

        # Wait up to 5s for RabbitMQ consumer / direct fallback to finish email & bell dispatch for User C
        dispatch_logs_c: List[Dict[str, Any]] = []
        notif_c_rows: List[Dict[str, Any]] = []
        for _ in range(15):
            dispatch_logs_c = db_query(
                "sporty_booking_db",
                "SELECT id, channel, notification_type, delivery_status, recipient_email, dedupe_key FROM dbo.notification_dispatch_logs WHERE user_id = %s",
                (uid_c,),
            )
            notif_c_rows = db_query(
                "sporty_booking_db",
                "SELECT id, notification_type, title FROM dbo.user_notifications WHERE user_id = %s",
                (uid_c,),
            )
            if dispatch_logs_c and notif_c_rows:
                break
            time.sleep(0.35)

        dispatch_logs_b = db_query(
            "sporty_booking_db",
            "SELECT id, delivery_status FROM dbo.notification_dispatch_logs WHERE user_id = %s AND delivery_status IN ('SENT', 'SIMULATED_SENT')",
            (uid_b,),
        )
        admin_logs_res = requests.get(
            f"{GATEWAY_URL}/api/admin/notifications/dispatch-logs?limit=20",
            headers=admin_auth["headers"],
            timeout=10,
        )
        check(
            "RabbitMQ/Dispatch Consumer: User C Got Bell + Email Log, User B Got ZERO Marketing Emails",
            len(notif_c_rows) >= 1
            and len(dispatch_logs_c) >= 1
            and str(dispatch_logs_c[0]["delivery_status"]).upper() in ("SIMULATED_SENT", "SENT")
            and len(dispatch_logs_b) == 0
            and admin_logs_res.status_code == 200,
            f"C_bell={len(notif_c_rows)}, C_email_status={dispatch_logs_c[0]['delivery_status'] if dispatch_logs_c else None}, "
            f"B_sent_emails={len(dispatch_logs_b)}, admin_logs_http={admin_logs_res.status_code}",
        )

        # Run Win-Back Cycle (2nd run immediately) -> 30-day cooldown blocks duplicate voucher!
        wb2 = requests.post(
            f"{GATEWAY_URL}/api/admin/marketing/run-winback-cycle",
            headers=admin_auth["headers"],
            json={"dormantDays": 14, "dryRun": False, "targetUserIds": [uid_b, uid_c]},
            timeout=15,
        )
        wb2_json = wb2.json() if wb2.content else {}
        check(
            "Win-Back Cycle Run #2 (Immediate Re-run): 30-Day Cooldown Blocks Duplicate Voucher",
            wb2.status_code == 200
            and int(wb2_json.get("vouchers_issued", -1)) == 0
            and int(wb2_json.get("skipped_cooldown_30d", 0)) >= 1,
            f"vouchers_issued={wb2_json.get('vouchers_issued')}, skipped_cooldown_30d={wb2_json.get('skipped_cooldown_30d')}",
        )

        # 2.4 Social Webhook HMAC-SHA256 Dispatch & Log
        wh_camp_code = f"QAP7_WH_{run_tag}"
        cleanup_campaign_codes.add(wh_camp_code)
        draft_res = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": wh_camp_code,
                "campaign_type": "PROMOTION",
                "admin_idea_prompt": "Ưu đãi Cầu lông sáng Thứ 3 giảm 15% cho hội viên SPORTY Quận 1",
                "branch_id": 1,
                "sport_types": "Cầu lông",
                "applicable_time_window": "08:00-11:00",
                "discount_percent": 15,
                "voucher_code": f"QAW{run_tag[:5]}",
                "start_at": start_iso,
                "end_at": end_iso,
            },
            timeout=30,
        )
        check(
            "Create Draft Campaign for Social Webhook Test",
            draft_res.status_code == 200 and draft_res.json().get("campaign_code") == wh_camp_code,
            f"HTTP {draft_res.status_code}, code={wh_camp_code}",
        )

        wh_dispatch = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{wh_camp_code}/dispatch-social-webhook",
            headers=admin_auth["headers"],
            json={"target_channel": "SOCIAL_WEBHOOK"},
            timeout=15,
        )
        wh_json = wh_dispatch.json() if wh_dispatch.content else {}
        canonical_payload = wh_json.get("payload_json") or ""
        expected_hmac = hmac.new(
            SOCIAL_WEBHOOK_SECRET.encode("utf-8"),
            canonical_payload.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()

        wh_logs_res = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{wh_camp_code}/webhook-logs",
            headers=admin_auth["headers"],
            timeout=10,
        )
        wh_logs_json = wh_logs_res.json() if wh_logs_res.content else {}
        wh_db_rows = db_query(
            "sporty_ai_db",
            "SELECT id, campaign_code, signature_hmac, delivery_status FROM dbo.MarketingWebhookLogs WHERE campaign_code = %s",
            (wh_camp_code,),
        )
        wh_payload_obj = wh_json.get("payload") or {}
        check(
            "Social Webhook Dispatch: Exact HMAC-SHA256 Signature & dbo.MarketingWebhookLogs Persistence",
            wh_dispatch.status_code == 200
            and wh_json.get("signature_hmac") == expected_hmac
            and wh_json.get("signature_header") == f"sha256={expected_hmac}"
            and wh_json.get("delivery_status") in ("DRY_RUN_LOGGED", "DELIVERED")
            and wh_payload_obj.get("event") == "SPORTY_CAMPAIGN_SOCIAL_PUBLISH"
            and "utm_source=social_webhook" in str(wh_payload_obj.get("cta_url") or "")
            and len(wh_db_rows) >= 1
            and wh_db_rows[0]["signature_hmac"] == expected_hmac
            and wh_logs_res.status_code == 200
            and int(wh_logs_json.get("count", 0)) >= 1,
            f"status={wh_json.get('delivery_status')}, hmac_match=True ({expected_hmac[:16]}...), db_rows={len(wh_db_rows)}",
        )

        # =====================================================================
        # SUITE 3: REFERRAL ANTI-FRAUD & DUAL FIRST-PAID-BOOKING REWARD
        # =====================================================================
        log_section("SUITE 3: REFERRAL ANTI-FRAUD & FIRST PAID BOOKING DUAL REWARD")

        loy_a0 = requests.get(f"{GATEWAY_URL}/api/users/me/loyalty", headers=auth_a["headers"], timeout=10)
        loy_a0_data = (loy_a0.json() or {}).get("data") or {}
        ref_code_a = str(loy_a0_data.get("referral_code") or "")
        pts_a_before = int(loy_a0_data.get("loyalty_points") or 0)
        check(
            "User A Auto-Generated Unique REF_* Code",
            loy_a0.status_code == 200 and ref_code_a.startswith("REF_"),
            f"referral_code={ref_code_a}, initial_points={pts_a_before}",
        )

        # 3.1 Anti-Fraud rejections (invalid code, same phone, same email, self-referral)
        bad_invalid = register_user(
            f"{run_prefix}_fraud1",
            "Fraud Invalid Code",
            f"{run_prefix}_f1@sporty.qa.local",
            f"094{run_tag[:7]}",
            referral_code="REF_NONEXISTENT_999999",
        )
        bad_same_phone = register_user(
            f"{run_prefix}_fraud2",
            "Fraud Same Phone",
            f"{run_prefix}_f2@sporty.qa.local",
            user_a_phone,
            referral_code=ref_code_a,
        )
        bad_same_email = register_user(
            f"{run_prefix}_fraud3",
            "Fraud Same Email",
            user_a_email,
            f"095{run_tag[:7]}",
            referral_code=ref_code_a,
        )
        self_ref_internal = requests.post(
            f"{BOOKING_URL}/api/internal/referrals/register",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json={
                "referrer_user_id": uid_a,
                "referred_user_id": uid_a,
                "referral_code": ref_code_a,
                "referred_phone": user_a_phone,
                "referred_email": user_a_email,
            },
            timeout=10,
        )
        self_ref_json = self_ref_internal.json() if self_ref_internal.content else {}
        check(
            "Referral Anti-Fraud Blocks Invalid Code, Same Phone, Same Email & Self-Referral (HTTP 400)",
            bad_invalid.status_code == 400
            and bad_same_phone.status_code == 400
            and bad_same_email.status_code == 400
            and self_ref_internal.status_code == 400,
            f"invalid={bad_invalid.status_code}, same_phone={bad_same_phone.status_code}, "
            f"same_email={bad_same_email.status_code}, self_ref={self_ref_internal.status_code}",
        )

        # 3.2 Legitimate New User D registers with User A's REF code -> REGISTERED, 0 vouchers yet
        user_d_uname = f"{run_prefix}_userd"
        user_d_email = f"{run_prefix}_d@sporty.qa.local"
        user_d_phone = f"096{run_tag[:7]}"
        cleanup_emails.add(user_d_email)
        cleanup_phones.add(user_d_phone)

        reg_d = register_user(
            user_d_uname,
            "QA Referred User D",
            user_d_email,
            user_d_phone,
            referral_code=ref_code_a,
        )
        check(
            "Legitimate User D Registers with User A's Referral Code",
            reg_d.status_code in (200, 201),
            f"HTTP {reg_d.status_code}",
        )
        auth_d = login(user_d_uname, "TestPass123!")
        uid_d = int(auth_d["user"].get("id") or auth_d["user"].get("userId"))
        cleanup_user_ids.append(uid_d)

        # Wait briefly in case async hook finishes (usually synchronous)
        ref_conv_before = []
        for _ in range(10):
            ref_conv_before = db_query(
                "sporty_booking_db",
                "SELECT * FROM dbo.referral_conversions WHERE referred_user_id = %s",
                (uid_d,),
            )
            if ref_conv_before:
                break
            time.sleep(0.2)

        ref_promos_before = db_query(
            "sporty_booking_db",
            "SELECT id, code FROM dbo.promotions WHERE bound_user_id IN (%s, %s) AND (code LIKE 'REF_R_%%' OR code LIKE 'REF_N_%%')",
            (uid_a, uid_d),
        )
        check(
            "Before 1st Paid Booking: status == 'REGISTERED' & ZERO Referral Vouchers Issued",
            len(ref_conv_before) == 1
            and int(ref_conv_before[0]["referrer_user_id"]) == uid_a
            and str(ref_conv_before[0]["status"]).upper() == "REGISTERED"
            and len(ref_promos_before) == 0,
            f"status={ref_conv_before[0]['status'] if ref_conv_before else None}, ref_vouchers={len(ref_promos_before)}",
        )

        # 3.3 User D completes 1st PAID booking (> 0đ) -> QUALIFIED_REWARDED + dual vouchers + dual +100 pts + bell
        future_d1 = (mssql_now + timedelta(days=25)).strftime("%Y-%m-%d")
        bk_d1 = create_and_pay_booking(
            user_auth=auth_d,
            booking_date=future_d1,
            slot_str="07:00 - 08:00",
            customer_name="QA Referred User D",
            customer_phone=user_d_phone,
            cleanup_booking_ids=cleanup_booking_ids,
        )

        ref_conv_after1 = db_query(
            "sporty_booking_db",
            "SELECT * FROM dbo.referral_conversions WHERE referred_user_id = %s",
            (uid_d,),
        )
        ref_vouch_a = db_query(
            "sporty_booking_db",
            "SELECT id, code, discount_percent, usage_limit FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'REF_R_%%'",
            (uid_a,),
        )
        ref_vouch_d = db_query(
            "sporty_booking_db",
            "SELECT id, code, discount_percent, usage_limit FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'REF_N_%%'",
            (uid_d,),
        )
        for p in ref_vouch_a + ref_vouch_d:
            cleanup_promo_ids.append(int(p["id"]))
            cleanup_promo_codes.add(str(p["code"]))

        loy_tx_a = db_query(
            "sporty_identity_catalog_db",
            "SELECT id, points_delta, reason_type FROM dbo.loyalty_transactions WHERE user_id = %s AND reason_type = 'REFERRAL_REWARD'",
            (uid_a,),
        )
        loy_tx_d = db_query(
            "sporty_identity_catalog_db",
            "SELECT id, points_delta, reason_type FROM dbo.loyalty_transactions WHERE user_id = %s AND reason_type = 'REFERRAL_REWARD'",
            (uid_d,),
        )
        bell_ref_a = db_query(
            "sporty_booking_db",
            "SELECT id FROM dbo.user_notifications WHERE user_id = %s AND notification_type = 'REFERRAL_REWARD'",
            (uid_a,),
        )
        bell_ref_d = db_query(
            "sporty_booking_db",
            "SELECT id FROM dbo.user_notifications WHERE user_id = %s AND notification_type = 'REFERRAL_REWARD'",
            (uid_d,),
        )
        ref_me_a = requests.get(f"{GATEWAY_URL}/api/referrals/me", headers=auth_a["headers"], timeout=10).json()

        check(
            "1st PAID Booking (>0đ): QUALIFIED_REWARDED + Dual REF_R/REF_N Vouchers + Dual +100 Loyalty Pts + Dual Bell",
            len(ref_conv_after1) == 1
            and str(ref_conv_after1[0]["status"]).upper() == "QUALIFIED_REWARDED"
            and str(ref_conv_after1[0]["qualifying_type"]).upper() == "BOOKING"
            and int(ref_conv_after1[0]["qualifying_order_id"]) == bk_d1["booking_id"]
            and len(ref_vouch_a) == 1
            and len(ref_vouch_d) == 1
            and len(loy_tx_a) == 1
            and int(loy_tx_a[0]["points_delta"]) == 100
            and len(loy_tx_d) == 1
            and int(loy_tx_d[0]["points_delta"]) == 100
            and len(bell_ref_a) >= 1
            and len(bell_ref_d) >= 1
            and int((ref_me_a.get("summary") or ref_me_a).get("qualified_count") or ref_me_a.get("qualified_referrals") or 0) >= 1,
            f"status={ref_conv_after1[0]['status']}, qtype={ref_conv_after1[0]['qualifying_type']}, "
            f"qorder={ref_conv_after1[0]['qualifying_order_id']}, A_voucher={ref_vouch_a[0]['code'] if ref_vouch_a else None}, "
            f"D_voucher={ref_vouch_d[0]['code'] if ref_vouch_d else None}, A_pts=+100, D_pts=+100",
        )

        # 3.4 User D completes 2nd PAID booking -> ZERO duplicate referral vouchers or +100 referral points
        future_d2 = (mssql_now + timedelta(days=26)).strftime("%Y-%m-%d")
        create_and_pay_booking(
            user_auth=auth_d,
            booking_date=future_d2,
            slot_str="08:00 - 09:00",
            customer_name="QA Referred User D",
            customer_phone=user_d_phone,
            cleanup_booking_ids=cleanup_booking_ids,
        )
        ref_vouch_a2 = db_query(
            "sporty_booking_db",
            "SELECT id FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'REF_R_%%'",
            (uid_a,),
        )
        ref_vouch_d2 = db_query(
            "sporty_booking_db",
            "SELECT id FROM dbo.promotions WHERE bound_user_id = %s AND code LIKE 'REF_N_%%'",
            (uid_d,),
        )
        loy_tx_a2 = db_query(
            "sporty_identity_catalog_db",
            "SELECT id FROM dbo.loyalty_transactions WHERE user_id = %s AND reason_type = 'REFERRAL_REWARD'",
            (uid_a,),
        )
        loy_tx_d2 = db_query(
            "sporty_identity_catalog_db",
            "SELECT id FROM dbo.loyalty_transactions WHERE user_id = %s AND reason_type = 'REFERRAL_REWARD'",
            (uid_d,),
        )
        check(
            "2nd PAID Booking: Strictly ZERO Duplicate Referral Vouchers or +100 Referral Points",
            len(ref_vouch_a2) == 1
            and len(ref_vouch_d2) == 1
            and len(loy_tx_a2) == 1
            and len(loy_tx_d2) == 1,
            f"vouchers(A={len(ref_vouch_a2)}, D={len(ref_vouch_d2)}), ref_loyalty_tx(A={len(loy_tx_a2)}, D={len(loy_tx_d2)})",
        )

        # =====================================================================
        # SUITE 4: LOYALTY TIER, VIP 24H EARLY ACCESS, VIP PERK, 5/5 CHECK-IN & LEADERBOARD
        # =====================================================================
        log_section("SUITE 4: LOYALTY TIER, VIP 24H EARLY ACCESS, VIP PERK, 5/5 CHECK-IN & LEADERBOARD")

        user_e_uname = f"{run_prefix}_usere"
        user_e_email = f"{run_prefix}_e@sporty.qa.local"
        user_e_phone = f"097{run_tag[:7]}"
        cleanup_emails.add(user_e_email)
        cleanup_phones.add(user_e_phone)

        reg_e = register_user(user_e_uname, "QA VIP Challenge User E", user_e_email, user_e_phone)
        if reg_e.status_code not in (200, 201):
            raise RuntimeError(f"Register E failed: HTTP {reg_e.status_code} {reg_e.text[:160]}")
        auth_e = login(user_e_uname, "TestPass123!")
        uid_e = int(auth_e["user"].get("id") or auth_e["user"].get("userId"))
        cleanup_user_ids.append(uid_e)

        # 4.1 Create tournament currently INSIDE 24h VIP early access window (registration_open_at = now + 12h)
        t_slug = f"qa-p7-vip-cup-{run_tag}"
        t_create = requests.post(
            f"{GATEWAY_URL}/api/admin/tournaments",
            headers=admin_auth["headers"],
            json={
                "slug": t_slug,
                "title": f"QA Phase 7 VIP Early Access Cup {run_tag}",
                "sport_type": "Cầu lông",
                "branch_id": 1,
                "event_type": "TOURNAMENT",
                "format": "KNOCKOUT",
                "max_participants": 8,
                "entry_fee": 300000,
                "prize_pool_text": "10.000.000đ",
                "registration_open_at": fmt_iso(mssql_now + timedelta(hours=12)),
                "registration_deadline": fmt_iso(mssql_now + timedelta(hours=48)),
                "event_start_at": fmt_iso(mssql_now + timedelta(hours=72)),
                "event_end_at": fmt_iso(mssql_now + timedelta(hours=76)),
                "vip_early_access_hours": 24,
                "status": "UPCOMING",
            },
            timeout=12,
        )
        t_json = t_create.json() if t_create.content else {}
        tid = int((t_json.get("data") or t_json.get("tournament") or t_json).get("id"))
        cleanup_tournament_ids.append(tid)
        check(
            "Create Tournament Inside 24h VIP Early-Access Window (reg_open=+12h, vip_hours=24)",
            t_create.status_code in (200, 201) and tid > 0,
            f"HTTP {t_create.status_code}, tournament_id={tid}, slug={t_slug}",
        )

        # 4.2 BRONZE User E blocked with HTTP 403
        reg_bronze = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{tid}/register",
            headers=auth_e["headers"],
            json={
                "team_name": f"Bronze Squad {run_tag}",
                "captain_name": "QA VIP Challenge User E",
                "contact_phone": user_e_phone,
                "contact_email": user_e_email,
            },
            timeout=12,
        )
        check(
            "BRONZE User Blocked During 24h VIP Early Access Window (HTTP 403)",
            reg_bronze.status_code == 403,
            f"HTTP {reg_bronze.status_code}, msg={reg_bronze.text[:160]}",
        )

        # 4.3 Award +1100 pts via internal loyalty API -> upgrades to GOLD (+ idempotency check)
        award_ref = f"qa_p7_gold_promo_{run_tag}"
        aw1 = requests.post(
            f"{IDENTITY_URL}/api/internal/loyalty/award",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json={
                "user_id": uid_e,
                "points_delta": 1100,
                "reason_type": "ADMIN_ADJUST",
                "reference_id": award_ref,
                "description": "QA Phase 7 VIP GOLD promotion",
            },
            timeout=10,
        )
        aw2 = requests.post(
            f"{IDENTITY_URL}/api/internal/loyalty/award",
            headers={"x-internal-secret": INTERNAL_SECRET, "Content-Type": "application/json"},
            json={
                "user_id": uid_e,
                "points_delta": 1100,
                "reason_type": "ADMIN_ADJUST",
                "reference_id": award_ref,
                "description": "QA Phase 7 VIP GOLD promotion duplicate check",
            },
            timeout=10,
        )
        aw1_json = aw1.json() if aw1.content else {}
        aw2_json = aw2.json() if aw2.content else {}
        aw1_data = aw1_json.get("data") or aw1_json
        aw2_data = aw2_json.get("data") or aw2_json
        check(
            "Award +1100 Loyalty Points -> Tier Promoted to GOLD (with Idempotent Dedupe)",
            aw1.status_code in (200, 201)
            and str(aw1_data.get("loyalty_tier")).upper() == "GOLD"
            and int(aw1_data.get("loyalty_points", 0)) == 1100
            and aw2.status_code in (200, 201)
            and aw2_json.get("already_processed") is True
            and int(aw2_data.get("loyalty_points", 0)) == 1100,
            f"tier={aw1_data.get('loyalty_tier')}, pts={aw1_data.get('loyalty_points')}, dup_already_processed={aw2_json.get('already_processed')}",
        )

        # 4.4 Same User E (now GOLD) registers -> HTTP 200/201 + PENDING_PAYMENT + VietQR hold
        reg_gold = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{tid}/register",
            headers=auth_e["headers"],
            json={
                "team_name": f"Gold VIP Squad {run_tag}",
                "captain_name": "QA VIP Challenge User E",
                "contact_phone": user_e_phone,
                "contact_email": user_e_email,
            },
            timeout=12,
        )
        reg_gold_json = reg_gold.json() if reg_gold.content else {}
        reg_gold_code = str(reg_gold_json.get("registration_code") or reg_gold_json.get("registrationCode") or "")
        if reg_gold_code:
            cleanup_reg_codes.add(reg_gold_code)
        qr_pay = reg_gold_json.get("qr_payment") or reg_gold_json.get("qrPayment") or {}
        check(
            "GOLD User Allowed in 24h VIP Early Access Window (HTTP 200/201 + VietQR Hold)",
            reg_gold.status_code in (200, 201)
            and reg_gold_json.get("status") == "PENDING_PAYMENT"
            and reg_gold_code.startswith("REG")
            and bool(qr_pay.get("qrUrl") or qr_pay.get("qrImageUrl")),
            f"HTTP {reg_gold.status_code}, reg_code={reg_gold_code}, status={reg_gold_json.get('status')}",
        )

        # 4.5 GOLD User E books court -> auto VIP equipment perk appended + 5 paid bookings scanned via Staff QR
        # Choose a clean booking date inside the CURRENT month (or tomorrow if month has room, else today)
        if mssql_now.day <= 20:
            chal_date = (mssql_now + timedelta(days=5)).strftime("%Y-%m-%d")
        else:
            chal_date = mssql_now.strftime("%Y-%m-%d")

        chal_slots = [
            "06:00 - 07:00",
            "07:00 - 08:00",
            "08:00 - 09:00",
            "09:00 - 10:00",
            "10:00 - 11:00",
        ]
        # Avoid any existing booked slot on FIELD_ID for chal_date by scanning free slots across fields 1..5
        avail_pairs: List[tuple] = []
        for fid_try in (1, 2, 3, 4, 5):
            av_res = requests.get(
                f"{BOOKING_URL}/api/internal/bookings/availability",
                params={"fieldId": fid_try, "date": chal_date},
                timeout=10,
            )
            if av_res.status_code != 200:
                continue
            booked_set = set(av_res.json().get("bookedSlots") or [])
            for sl in chal_slots:
                st = sl.split("-")[0].strip()
                if st not in booked_set:
                    avail_pairs.append((fid_try, sl))
                    if len(avail_pairs) >= 5:
                        break
            if len(avail_pairs) >= 5:
                break

        if len(avail_pairs) < 5:
            raise RuntimeError(f"Could not find 5 free slots on {chal_date} across fields 1..5")

        e_bookings: List[Dict[str, Any]] = []
        for idx_b, (fid_use, slot_use) in enumerate(avail_pairs[:5]):
            bk = create_and_pay_booking(
                user_auth=auth_e,
                booking_date=chal_date,
                slot_str=slot_use,
                customer_name="QA VIP Challenge User E",
                customer_phone=user_e_phone,
                cleanup_booking_ids=cleanup_booking_ids,
                field_id=fid_use,
            )
            e_bookings.append(bk)

        first_perks = e_bookings[0]["confirm_response"].get("bonusPerks") or []
        db_perk_row = db_query(
            "sporty_booking_db",
            "SELECT bonus_perks_json FROM dbo.bookings WHERE id = %s",
            (e_bookings[0]["booking_id"],),
        )
        check(
            "GOLD User Booking Auto-Appends VIP Equipment Perk",
            VIP_PERK_EXPECTED in first_perks
            and VIP_PERK_EXPECTED in str(db_perk_row[0]["bonus_perks_json"] if db_perk_row else ""),
            f"bonusPerks={first_perks}",
        )

        # Staff (Role 2) scans all 5 QR tokens via POST /api/check-ins/scan
        scan_results: List[Dict[str, Any]] = []
        for idx_s, bk in enumerate(e_bookings):
            tok = bk["qr_token"]
            if not tok:
                raise RuntimeError(f"Missing QR check-in token for booking #{bk['booking_id']}")
            sc_res = requests.post(
                f"{GATEWAY_URL}/api/check-ins/scan",
                headers=staff_auth["headers"],
                json={"token": tok, "notes": f"QA P7 scan #{idx_s + 1}"},
                timeout=12,
            )
            if sc_res.status_code != 200:
                raise RuntimeError(f"Check-in scan #{idx_s + 1} failed: HTTP {sc_res.status_code} {sc_res.text[:240]}")
            scan_results.append(sc_res.json())

        scan_4 = scan_results[3]
        scan_5 = scan_results[4]
        expected_chal_code = f"CHAL_{current_ym_compact}_{uid_e}"
        cleanup_promo_codes.add(expected_chal_code)

        chal_me = requests.get(f"{GATEWAY_URL}/api/challenges/monthly", headers=auth_e["headers"], timeout=10)
        chal_me_json = chal_me.json() if chal_me.content else {}
        chal_data = chal_me_json.get("data") or chal_me_json

        wallet_me = requests.get(f"{GATEWAY_URL}/api/wallet/me", headers=auth_e["headers"], timeout=10)
        wallet_json = wallet_me.json() if wallet_me.content else {}
        wallet_data = wallet_json.get("data") or wallet_json
        wallet_vouchers = wallet_data.get("personal_vouchers") or []
        wallet_chal = wallet_data.get("monthly_challenge") or {}
        wallet_has_chal = any((v.get("code") or v.get("voucher_code")) == expected_chal_code for v in wallet_vouchers)
        wallet_has_tour = any(
            (t.get("registration_code") or t.get("registrationCode")) == reg_gold_code
            for t in (wallet_data.get("tournaments") or [])
        )

        check(
            "Monthly 5/5 Check-in Challenge: Scans 1-4 Pending, Scan 5 Unlocks CHAL_{YYYYMM}_{uid} in Challenge & Wallet",
            scan_4.get("challenge_completed") is False
            and scan_5.get("challenge_completed") is True
            and int(scan_5.get("monthly_checkins", 0)) >= 5
            and (scan_5.get("challenge_reward") or {}).get("reward_voucher_code") == expected_chal_code
            and chal_me.status_code == 200
            and chal_data.get("reward_voucher_code") == expected_chal_code
            and wallet_me.status_code == 200
            and wallet_has_chal is True
            and wallet_chal.get("reward_voucher_code") == expected_chal_code
            and wallet_has_tour is True,
            f"scan4_done={scan_4.get('challenge_completed')}, scan5_done={scan_5.get('challenge_completed')}, "
            f"code={expected_chal_code}, in_wallet={wallet_has_chal}, wallet_has_vip_tour={wallet_has_tour}",
        )

        # 4.6 Public GET /api/leaderboard (NO Auth) -> top_active_month, top_elo, top_fair_play, ZERO PII
        lb_res = requests.get(f"{GATEWAY_URL}/api/leaderboard", timeout=10)
        lb_raw = lb_res.text
        lb_data = lb_res.json() if lb_res.content else {}
        lb_inner = lb_data.get("data") or lb_data
        pii_email_match = re.findall(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", lb_raw)
        pii_phone_match = re.findall(r"\b0[35789]\d{8}\b", lb_raw)
        pii_keys_found = [k for k in ('"email"', '"phone"', '"password"', '"password_hash"') if k in lb_raw.lower()]
        check(
            "Public GET /api/leaderboard (No Auth): Returns All 3 Boards & ZERO PII",
            lb_res.status_code == 200
            and isinstance(lb_inner.get("top_active_month"), list)
            and isinstance(lb_inner.get("top_elo"), list)
            and isinstance(lb_inner.get("top_fair_play"), list)
            and len(pii_email_match) == 0
            and len(pii_phone_match) == 0
            and len(pii_keys_found) == 0,
            f"HTTP {lb_res.status_code}, counts=(active={len(lb_inner.get('top_active_month') or [])}, "
            f"elo={len(lb_inner.get('top_elo') or [])}, fair={len(lb_inner.get('top_fair_play') or [])}), "
            f"pii_leaks=(emails={len(pii_email_match)}, phones={len(pii_phone_match)}, keys={pii_keys_found})",
        )

        # =====================================================================
        # SUITE 5: HARDWARE VRAM CHECK (< 3.5GB)
        # =====================================================================
        log_section("SUITE 5: HARDWARE VRAM CHECK (< 3.5GB) & CLEAN TEARDOWN")
        vram_mib: Optional[int] = None
        try:
            smi = subprocess.run(
                ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
                capture_output=True,
                text=True,
                timeout=8,
            )
            if smi.returncode == 0 and smi.stdout.strip():
                vram_mib = int(smi.stdout.strip().splitlines()[0].strip())
        except Exception:
            vram_mib = None

        metrics["gpu_vram_mib"] = vram_mib
        check(
            "Live GPU VRAM Usage < 3584 MiB (3.5GB RTX 3050 Budget)",
            vram_mib is not None and vram_mib < 3584,
            f"vram_used={vram_mib} MiB / 3584 MiB limit",
        )

        if failed_steps:
            print(f"\n{C.RED}{C.BOLD}>>> {len(failed_steps)} CHECK(S) FAILED ({passed_count} passed):{C.RESET}")
            for fs in failed_steps:
                print(f"  - {fs}")
            return 1

        print(f"\n{C.GREEN}{C.BOLD}>>> ALL {passed_count} PHASE 4 E2E CHECKS PASSED! Metrics: {json.dumps(metrics)}{C.RESET}")
        return 0

    finally:
        # =====================================================================
        # 100% CLEAN TEARDOWN ACROSS ALL 4 DATABASES + DISK
        # =====================================================================
        print(f"\n{C.YELLOW}>>> Running 100% Clean Teardown (run_tag={run_tag})...{C.RESET}")
        try:
            # 1. sporty_booking_db
            if cleanup_booking_ids:
                ph = ",".join(["%s"] * len(cleanup_booking_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.check_ins WHERE booking_id IN ({ph})", tuple(cleanup_booking_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.booking_items WHERE booking_id IN ({ph})", tuple(cleanup_booking_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.bookings WHERE id IN ({ph})", tuple(cleanup_booking_ids))

            if cleanup_user_ids:
                uph = ",".join(["%s"] * len(cleanup_user_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.booking_holds WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.pricing_locks WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.user_notifications WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.notification_dispatch_logs WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.monthly_challenge_claims WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec(
                    "sporty_booking_db",
                    f"DELETE FROM dbo.referral_conversions WHERE referrer_user_id IN ({uph}) OR referred_user_id IN ({uph})",
                    tuple(cleanup_user_ids) + tuple(cleanup_user_ids),
                )
                db_exec("sporty_booking_db", f"DELETE FROM dbo.promotions WHERE bound_user_id IN ({uph})", tuple(cleanup_user_ids))

            if cleanup_tournament_ids:
                tph = ",".join(["%s"] * len(cleanup_tournament_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.tournament_registrations WHERE tournament_id IN ({tph})", tuple(cleanup_tournament_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.tournament_court_blocks WHERE tournament_id IN ({tph})", tuple(cleanup_tournament_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.tournaments WHERE id IN ({tph})", tuple(cleanup_tournament_ids))

            if cleanup_promo_ids:
                pph = ",".join(["%s"] * len(cleanup_promo_ids))
                db_exec("sporty_booking_db", f"DELETE FROM dbo.promotions WHERE id IN ({pph})", tuple(cleanup_promo_ids))
            if cleanup_promo_codes:
                cph = ",".join(["%s"] * len(cleanup_promo_codes))
                db_exec(
                    "sporty_booking_db",
                    f"DELETE FROM dbo.promotions WHERE code IN ({cph}) OR voucher_code IN ({cph}) OR campaign_code IN ({cph})",
                    tuple(cleanup_promo_codes) * 3,
                )

            # 2. sporty_payment_db
            if cleanup_reg_codes:
                rph = ",".join(["%s"] * len(cleanup_reg_codes))
                for tbl in ("payments", "payment_transactions"):
                    try:
                        db_exec("sporty_payment_db", f"DELETE FROM dbo.{tbl} WHERE booking_code IN ({rph}) OR description IN ({rph})", tuple(cleanup_reg_codes) * 2)
                    except Exception:
                        pass

            # 3. sporty_identity_catalog_db
            if cleanup_user_ids:
                uph = ",".join(["%s"] * len(cleanup_user_ids))
                db_exec("sporty_identity_catalog_db", f"DELETE FROM dbo.loyalty_transactions WHERE user_id IN ({uph})", tuple(cleanup_user_ids))
                db_exec("sporty_identity_catalog_db", f"DELETE FROM dbo.users WHERE id IN ({uph})", tuple(cleanup_user_ids))

            # 4. sporty_ai_db
            if cleanup_campaign_codes:
                ccph = ",".join(["%s"] * len(cleanup_campaign_codes))
                db_exec("sporty_ai_db", f"DELETE FROM dbo.MarketingWebhookLogs WHERE campaign_code IN ({ccph})", tuple(cleanup_campaign_codes))
                db_exec("sporty_ai_db", f"DELETE FROM dbo.MarketingCampaignRevisions WHERE campaign_code IN ({ccph})", tuple(cleanup_campaign_codes))
                db_exec("sporty_ai_db", f"DELETE FROM dbo.MarketingCampaigns WHERE campaign_code IN ({ccph})", tuple(cleanup_campaign_codes))
            if cleanup_emails:
                eph = ",".join(["%s"] * len(cleanup_emails))
                db_exec("sporty_ai_db", f"DELETE FROM dbo.marketing_leads WHERE LOWER(email) IN ({eph})", tuple(e.lower() for e in cleanup_emails))
            if cleanup_phones:
                phph = ",".join(["%s"] * len(cleanup_phones))
                db_exec("sporty_ai_db", f"DELETE FROM dbo.marketing_leads WHERE phone IN ({phph})", tuple(cleanup_phones))

            # 5. Disk artifacts (new posters / mailbox html created during this test)
            removed_files = 0
            if POSTERS_DIR.is_dir():
                for p in POSTERS_DIR.iterdir():
                    if p.is_file() and p.name not in pre_existing_posters:
                        try:
                            p.unlink()
                            removed_files += 1
                        except Exception:
                            pass
            if MAILBOX_DIR.is_dir():
                for p in MAILBOX_DIR.iterdir():
                    if p.is_file() and p.name not in pre_existing_mailbox:
                        try:
                            p.unlink()
                            removed_files += 1
                        except Exception:
                            pass

            print(
                f"{C.GREEN}>>> Teardown complete: users={len(cleanup_user_ids)}, bookings={len(cleanup_booking_ids)}, "
                f"promos={len(cleanup_promo_ids)}, tournaments={len(cleanup_tournament_ids)}, "
                f"campaigns={len(cleanup_campaign_codes)}, disk_files_removed={removed_files}.{C.RESET}"
            )
        except Exception as te_err:
            print(f"{C.RED}>>> Teardown warning: {te_err}{C.RESET}")


if __name__ == "__main__":
    sys.exit(main())
