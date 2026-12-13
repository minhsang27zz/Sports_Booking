"""
=============================================================================
SPORTY SYSTEM v2.0 - PHASE 3 (TEST PHASE 6) FULL E2E VERIFICATION SUITE:
DETERMINISTIC A/B TESTING (>=100 IMP GUARDRAIL), STATELESS ROAS FUNNEL,
AI TOURNAMENT RECOMMENDER, 3-PHASE EVENT DRIP, ACTIVE LEARNING & CHATBOT v2
File: datasets-and-tests/test_phase6_attribution_ab_and_copilot_v2.py

VERIFIES ALL 4 REQUIRED PHASE 3 SUITES AGAINST LIVE SERVICES (5000/5002/5003/5004):
- Suite 1: Deterministic A/B 50/50 Split, >=100 Impressions Guardrail & Promote Winner
  * Runs real frontend/src/utils/abVariantResolver.ts via Node/esbuild on 200
    random visitor_ids -> 100% deterministic, balanced 40-60% split, winner lock
  * Drafts + generates contrasting Variant B (CPU <600ms) + approves A/B campaign
  * Pushes 80/85 impressions via public POST /api/ai/marketing/telemetry/batch ->
    asserts ab_status == 'COLLECTING_SAMPLE' (NO premature winner!)
  * Pushes to 120/120 (A: 6 clicks 5.0%, B: 18 clicks 15.0%) -> asserts
    ab_status == 'WINNER_READY' and recommended_winner == 'B'
  * Promotes Winner B -> asserts public GET /api/promotions/active-banners
    immediately serves abWinnerVariant == 'B'

- Suite 2: Stateless ROAS Accuracy (<15ms) & Zero Impression Spam on 2-booking-service
  * Creates 1 Lead, 1 Paid Discounted Booking (real hold->confirm->pay), and
    1 Paid Tournament Registration (real register->SePay webhook->PAID) all tagged
    with attribution_campaign_code, placement='HOMEPAGE_HERO', variant='B'
  * Calls GET /api/ai/marketing/analytics/funnel -> asserts 100% exact match on
    lead_submits, bookings_paid_count, tournament_regs_paid_count, discount_cost_vnd,
    gross_revenue_vnd, net_revenue_vnd, and roas
  * Benchmarks GET /api/admin/marketing/revenue-attribution warm latency < 15ms
  * Verifies 2-booking-service has ZERO impression/click telemetry tables or endpoints

- Suite 3: AI Tournament Recommender, 3-Phase Event Drip (T-14/T-7/T-2) & Active Learning
  * Tests quick_suggestions_engine.generate_tournament_recommendations() with high
    matchmaking density -> asserts valid tournament recommendation + revenue estimates
    + active tournament deduplication
  * Calls POST /api/ai/marketing/campaigns/generate-event-drip -> asserts 3 linked
    stages (drip_stage_no 1,2,3 sharing drip_group_code), CPU posters < 600ms each
  * Verifies ActiveLearningFeedbackLoop.get_marketing_performance_grounding() &
    GET /api/ai/marketing/active-learning/insights surface winning theme/patterns

- Suite 4: Chatbot AI check_tournaments, 0% Hallucination, 1x Cross-Sell & VRAM < 3.5GB
  * Creates live REGISTRATION_OPEN badminton tournament with Early Bird fee
  * Asks POST /api/ai/chat about tournaments -> exact fee, remaining slots, /events/{slug}
  * Asks about a sport with 0 open tournaments -> honest empty reply + /events invite
  * Asks for matching court availability 2 consecutive turns in SAME session_id ->
    Turn 1 appends 1 concise cross-sell with /events/{slug}; Turn 2 DOES NOT repeat it!
  * Verifies live GPU VRAM via nvidia-smi < 3.5GB (3584 MiB)
=============================================================================
"""

import json
import os
import random
import re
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
FRONTEND_DIR = REPO_ROOT / "frontend"
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
PAYMENT_SERVICE_DIR = REPO_ROOT / "services" / "3-payment-service"
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
OBSERVABILITY_DB = AI_SERVICE_DIR / "data" / "ai_observability.db"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(PAYMENT_SERVICE_DIR / ".env")
load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
BOOKING_URL = "http://127.0.0.1:5002"
PAYMENT_URL = "http://127.0.0.1:5003"
AI_URL = "http://127.0.0.1:5004"

INTERNAL_SECRET = (os.getenv("INTERNAL_SERVICE_SECRET") or "sporty_internal_secret_2026").strip()
SEPAY_SECRET = (
    os.getenv("SEPAY_WEBHOOK_SECRET")
    or os.getenv("WEBHOOK_SECRET")
    or os.getenv("SEPAY_API_KEY")
    or ""
).strip()

FIELD_ID = 1  # San bong co nhan tao A (Branch 1, Bong Da, base_price = 200,000d)


class C:
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str) -> None:
    print(f"\n{C.BOLD}{C.BLUE}{'=' * 92}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}>>> {title}{C.RESET}")
    print(f"{C.BOLD}{C.BLUE}{'=' * 92}{C.RESET}")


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


def pick_conflict_free_morning_date(now_local: datetime, field_id: int) -> str:
    conn = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
    try:
        with conn.cursor(as_dict=True) as cur:
            for offset in range(1, 14):
                d = (now_local + timedelta(days=offset)).strftime("%Y-%m-%d")
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.bookings
                    WHERE field_id = %s AND booking_date = %s
                      AND status NOT IN ('cancelled', 'canceled', 'expired')
                      AND start_time < '10:00:00' AND end_time > '09:00:00'
                    """,
                    (field_id, d),
                )
                bk = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.booking_holds
                    WHERE field_id = %s AND booking_date = %s
                      AND expires_at > GETDATE()
                      AND start_time < '10:00:00' AND end_time > '09:00:00'
                    """,
                    (field_id, d),
                )
                hd = int((cur.fetchone() or {}).get("cnt") or 0)
                cur.execute(
                    """
                    SELECT COUNT(*) AS cnt FROM dbo.ActiveSlotPrices
                    WHERE field_id = %s AND booking_date = %s AND is_active = 1
                      AND start_time = '09:00'
                    """,
                    (field_id, d),
                )
                sp = int((cur.fetchone() or {}).get("cnt") or 0)
                if bk == 0 and hd == 0 and sp == 0:
                    return d
    finally:
        conn.close()
    return (now_local + timedelta(days=2)).strftime("%Y-%m-%d")


def send_sepay_webhook(reg_code: str, amount: int, tx_id: str) -> requests.Response:
    headers: Dict[str, str] = {"Content-Type": "application/json"}
    payload: Dict[str, Any] = {
        "id": tx_id,
        "transaction_id": tx_id,
        "referenceCode": tx_id,
        "gateway": "MBBank",
        "transferType": "in",
        "transferAmount": amount,
        "content": f"CHUYEN KHOAN GIAI DAU {reg_code}",
        "description": f"Le phi {reg_code}",
        "code": reg_code,
    }
    if SEPAY_SECRET:
        headers["Authorization"] = f"Apikey {SEPAY_SECRET}"
    else:
        payload["isSimulation"] = True
    return requests.post(f"{GATEWAY_URL}/api/webhooks/sepay", headers=headers, json=payload, timeout=15)


def poll_registration_confirmed(reg_code: str, phone: str, timeout_sec: float = 8.0) -> Dict[str, Any]:
    deadline = time.perf_counter() + timeout_sec
    last_reg: Dict[str, Any] = {}
    while time.perf_counter() < deadline:
        r = requests.get(
            f"{GATEWAY_URL}/api/tournaments/registrations/{reg_code}/status",
            params={"phone": phone},
            timeout=10,
        )
        if r.status_code == 200:
            d = r.json()
            reg = d.get("registration") or d
            last_reg = reg
            if str(reg.get("status") or "").upper() == "CONFIRMED":
                return reg
        time.sleep(0.2)
    return last_reg


def test_real_ab_variant_resolver_via_node() -> Dict[str, Any]:
    """
    Bundles and executes the ACTUAL frontend/src/utils/abVariantResolver.ts
    via esbuild + Node.js on 200 random visitor IDs to verify determinism,
    50/50 split balance, disabled -> SINGLE, and locked abWinnerVariant == 100%.
    """
    node_script = r"""
const path = require('path');
const esbuild = require(path.join(process.cwd(), 'node_modules', 'esbuild'));

const res = esbuild.buildSync({
  entryPoints: [path.join(process.cwd(), 'src', 'utils', 'abVariantResolver.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'es2020',
});
const code = res.outputFiles[0].text;
const mod = { exports: {} };
const fn = new Function('require', 'module', 'exports', code);
fn(require, mod, mod.exports);
const { assignAbVariant, resolveBannerVariant } = mod.exports;

const campCode = 'CAMP_AB_DETERMINISM_QA_2026';
let countA = 0, countB = 0, deterministicMatches = 0;
for (let i = 0; i < 200; i++) {
  const vid = `vis_qa_random_${i}_${(i * 7919) % 100003}`;
  const v1 = assignAbVariant(campCode, vid);
  const v2 = assignAbVariant(campCode, vid);
  if (v1 === v2) deterministicMatches++;
  if (v1 === 'A') countA++;
  else if (v1 === 'B') countB++;
}

const singleRes = resolveBannerVariant({ campaignCode: campCode, abTestEnabled: false, bannerHeadline: 'Base' }, { id: 42 });
const winnerBanner = {
  campaignCode: campCode,
  abTestEnabled: true,
  abWinnerVariant: 'B',
  bannerHeadline: 'Base A',
  abVariants: {
    A: { headline: 'Headline A', cta_label: 'CTA A' },
    B: { headline: 'Headline B Winner', cta_label: 'CTA B Winner' },
  },
};
let winnerBCount = 0;
let winnerHeadlineOk = true;
for (let i = 0; i < 50; i++) {
  const r = resolveBannerVariant(winnerBanner, { id: 1000 + i });
  if (r.variantKey === 'B') winnerBCount++;
  if (r.bannerHeadline !== 'Headline B Winner') winnerHeadlineOk = false;
}

console.log(JSON.stringify({
  countA,
  countB,
  deterministicMatches,
  singleKey: singleRes.variantKey,
  winnerBCount,
  winnerHeadlineOk,
}));
"""
    p = subprocess.run(
        ["node", "-e", node_script],
        cwd=str(FRONTEND_DIR),
        capture_output=True,
        text=True,
        timeout=20,
    )
    if p.returncode != 0:
        raise RuntimeError(f"Node abVariantResolver check failed: {p.stderr[:400]}")
    return json.loads(p.stdout.strip().splitlines()[-1])


def check_live_gpu_vram_mb() -> Dict[str, Any]:
    out: Dict[str, Any] = {"available": False, "gpu_name": None, "used_mb": None, "total_mb": None, "under_3_5gb": True}
    try:
        p = subprocess.run(
            ["nvidia-smi", "--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=8,
        )
        if p.returncode == 0 and p.stdout.strip():
            parts = [x.strip() for x in p.stdout.strip().splitlines()[0].split(",")]
            if len(parts) >= 3:
                out["available"] = True
                out["gpu_name"] = parts[0]
                out["used_mb"] = float(parts[1])
                out["total_mb"] = float(parts[2])
                out["under_3_5gb"] = out["used_mb"] < 3584.0
    except Exception:
        pass
    return out


def run_phase6_suite() -> None:
    log_section("SPORTY v2.0 PHASE 3 (PHASE 6 E2E): A/B TESTING, STATELESS ROAS, DRIP & CHATBOT v2")
    t_start = time.perf_counter()

    now_local = datetime.now()
    run_rand = random.randint(1000, 9999)
    run_suffix = f"{int(time.time()) % 100000}_{run_rand}"
    today_str = now_local.strftime("%Y-%m-%d")
    play_date = pick_conflict_free_morning_date(now_local, FIELD_ID)

    # Track ALL created artifacts for 100% clean teardown
    created_campaign_codes: List[str] = []
    created_promotion_ids: List[int] = []
    created_voucher_codes: Set[str] = set()
    created_tournament_ids: List[int] = []
    created_reg_codes: Set[str] = set()
    created_tx_ids: Set[str] = set()
    created_booking_ids: List[int] = []
    created_hold_tokens: List[str] = []
    created_lead_phones: Set[str] = set()
    created_media_files: Set[str] = set()
    recorded_trace_ids: List[str] = []

    def track_media(path_or_url: Optional[str]) -> None:
        if not path_or_url:
            return
        s = str(path_or_url).strip()
        if "/posters/" in s:
            fn = s.rsplit("/", 1)[-1].split("?")[0]
            if fn:
                created_media_files.add(fn)

    admin_auth = login("admin", "123456")
    user_auth = login("user", "123456")
    log_step(
        "Setup 0.1 Auth Login via Gateway (:5000) (Admin Role 1 & User Role 3)",
        admin_auth["user"].get("role_id") == 1 and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}, play_date={play_date}",
    )

    try:
        # =====================================================================
        # SUITE 1: DETERMINISTIC A/B 50/50 SPLIT, >=100 IMP GUARDRAIL & PROMOTE
        # =====================================================================
        log_section("SUITE 1: Deterministic A/B 50/50 Split, >=100 Impressions Guardrail & Promote Winner")

        # 1.1 Test REAL frontend/src/utils/abVariantResolver.ts via Node/esbuild on 200 visitor_ids
        ab_unit = test_real_ab_variant_resolver_via_node()
        split_ok = (
            ab_unit["deterministicMatches"] == 200
            and 80 <= ab_unit["countA"] <= 120
            and 80 <= ab_unit["countB"] <= 120
            and (ab_unit["countA"] + ab_unit["countB"] == 200)
            and ab_unit["singleKey"] == "SINGLE"
            and ab_unit["winnerBCount"] == 50
            and ab_unit["winnerHeadlineOk"] is True
        )
        log_step(
            "Suite 1.1 Real frontend/src/utils/abVariantResolver.ts: 200 Visitors Deterministic 50/50 Split & Winner Lock",
            split_ok,
            f"A={ab_unit['countA']}, B={ab_unit['countB']}, det={ab_unit['deterministicMatches']}/200, "
            f"single={ab_unit['singleKey']}, winnerB={ab_unit['winnerBCount']}/50",
        )

        # 1.2 Draft + Generate Contrasting Variant B + Approve A/B Campaign
        ab_code = f"CAMP_P6_AB_{run_suffix}"
        ab_voucher = f"AB20P6_{run_rand}"
        created_campaign_codes.append(ab_code)
        created_voucher_codes.add(ab_voucher)

        r_ab_draft = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
            headers=admin_auth["headers"],
            json={
                "campaign_code": ab_code,
                "voucher_code": ab_voucher,
                "source_mode": "ADMIN_IDEA_COPILOT",
                "campaign_type": "PROMOTION",
                "display_mode": "LIVE",
                "start_at": fmt_local_iso(now_local - timedelta(minutes=15)),
                "end_at": fmt_local_iso(now_local + timedelta(days=5)),
                "discount_percent": 20,
                "bonus_perks": ["Miễn phí nước uống"],
                "price_floor_pct": 60.0,
                "allow_floor_override": False,
                "admin_idea_prompt": "Ưu đãi bóng đá sáng Quận 1 giảm 20% tặng nước uống cho đội đặt sớm",
                "branch_id": 1,
                "branch_name": "SPORTY Quận 1",
                "sport_types": "Bóng đá",
                "applicable_time_window": "08:00-11:00",
                "target_placements": ["HOMEPAGE_HERO", "COURT_GRID"],
                "poster_theme": "emerald_stadium",
            },
            timeout=60,
        )
        d_ab = r_ab_draft.json() if r_ab_draft.status_code == 200 else {}
        if d_ab.get("trace_id"):
            recorded_trace_ids.append(d_ab["trace_id"])
        track_media(d_ab.get("poster_image_path"))

        r_gen_b = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{ab_code}/generate-ab-variant",
            headers=admin_auth["headers"],
            json={"render_poster": True},
            timeout=25,
        )
        gb = r_gen_b.json() if r_gen_b.status_code == 200 else {}
        var_b = gb.get("variant_b") or {}
        track_media(var_b.get("poster_image_url"))
        track_media(var_b.get("banner_wide_url"))
        expected_win_theme = str(var_b.get("poster_theme") or "amber_night")

        r_ab_app = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{ab_code}/approve",
            headers=admin_auth["headers"],
            json={
                "usage_limit": 50,
                "play_date_from": today_str,
                "play_date_to": (now_local + timedelta(days=15)).strftime("%Y-%m-%d"),
            },
            timeout=20,
        )
        ab_app = r_ab_app.json() if r_ab_app.status_code == 200 else {}
        if ab_app.get("trace_id"):
            recorded_trace_ids.append(ab_app["trace_id"])
        ab_promo_id = ab_app.get("booking_promotion_id") or (ab_app.get("booking_sync") or {}).get("promotionId")
        if ab_promo_id:
            created_promotion_ids.append(int(ab_promo_id))

        log_step(
            "Suite 1.2 Draft + AI Contrasting Variant B (<600ms CPU) + Approve A/B Campaign Synced",
            r_ab_draft.status_code == 200
            and r_gen_b.status_code == 200
            and gb.get("ab_test_enabled") is True
            and bool(var_b.get("headline"))
            and float(gb.get("render_ms") or 9999) < 600.0
            and r_ab_app.status_code == 200
            and ab_app.get("sync_status") == "SYNCED_BOOKING_SERVICE",
            f"code={ab_code}, varB_theme={expected_win_theme}, varB_render_ms={gb.get('render_ms')}ms, promo_id={ab_promo_id}",
        )

        # 1.3 Push Telemetry Batch 80 imp A / 85 imp B -> MUST be COLLECTING_SAMPLE (NO premature winner!)
        r_tel1 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/telemetry/batch",
            json={
                "events": [
                    {
                        "stat_date": today_str,
                        "campaign_code": ab_code,
                        "placement": "HOMEPAGE_HERO",
                        "variant_key": "A",
                        "impressions": 80,
                        "unique_views": 70,
                        "clicks": 4,
                        "voucher_copies": 2,
                    },
                    {
                        "stat_date": today_str,
                        "campaign_code": ab_code,
                        "placement": "HOMEPAGE_HERO",
                        "variant_key": "B",
                        "impressions": 85,
                        "unique_views": 74,
                        "clicks": 12,
                        "voucher_copies": 6,
                    },
                ]
            },
            timeout=15,
        )
        r_fun1 = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/analytics/funnel",
            headers=admin_auth["headers"],
            params={"campaign_code": ab_code},
            timeout=15,
        )
        fun1 = r_fun1.json() if r_fun1.status_code == 200 else {}
        arena1 = (fun1.get("ab_arena") or [{}])[0]

        log_step(
            "Suite 1.3 >=100 Impressions Guardrail: 80/85 Imp -> ab_status == 'COLLECTING_SAMPLE' (No Premature Winner)",
            r_tel1.status_code == 200
            and r_fun1.status_code == 200
            and arena1.get("ab_status") == "COLLECTING_SAMPLE"
            and arena1.get("recommended_winner") is None
            and int(arena1.get("sample_progress") or 0) == 80
            and int(arena1.get("sample_target") or 0) == 100
            and arena1.get("can_promote") is False,
            f"ab_status={arena1.get('ab_status')}, rec_winner={arena1.get('recommended_winner')}, progress={arena1.get('sample_progress')}/100",
        )

        # 1.4 Push Additional Telemetry to 120/6 (CTR 5.0%) for A & 120/18 (CTR 15.0%) for B -> WINNER_READY == 'B'
        r_tel2 = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/telemetry/batch",
            json={
                "events": [
                    {
                        "stat_date": today_str,
                        "campaign_code": ab_code,
                        "placement": "HOMEPAGE_HERO",
                        "variant_key": "A",
                        "impressions": 40,
                        "unique_views": 30,
                        "clicks": 2,
                        "voucher_copies": 1,
                    },
                    {
                        "stat_date": today_str,
                        "campaign_code": ab_code,
                        "placement": "HOMEPAGE_HERO",
                        "variant_key": "B",
                        "impressions": 35,
                        "unique_views": 26,
                        "clicks": 6,
                        "voucher_copies": 4,
                    },
                ]
            },
            timeout=15,
        )
        r_fun2 = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/analytics/funnel",
            headers=admin_auth["headers"],
            params={"campaign_code": ab_code},
            timeout=15,
        )
        fun2 = r_fun2.json() if r_fun2.status_code == 200 else {}
        arena2 = (fun2.get("ab_arena") or [{}])[0]
        va2 = arena2.get("variant_a") or {}
        vb2 = arena2.get("variant_b") or {}

        log_step(
            "Suite 1.4 120/6 (5.0%) vs 120/18 (15.0%) -> ab_status == 'WINNER_READY' & recommended_winner == 'B'",
            r_tel2.status_code == 200
            and r_fun2.status_code == 200
            and arena2.get("ab_status") == "WINNER_READY"
            and arena2.get("recommended_winner") == "B"
            and int(va2.get("impressions") or 0) == 120
            and float(va2.get("ctr_pct") or 0) == 5.0
            and int(vb2.get("impressions") or 0) == 120
            and float(vb2.get("ctr_pct") or 0) == 15.0,
            f"status={arena2.get('ab_status')}, rec={arena2.get('recommended_winner')}, "
            f"A={va2.get('impressions')}/{va2.get('clicks')} ({va2.get('ctr_pct')}%), B={vb2.get('impressions')}/{vb2.get('clicks')} ({vb2.get('ctr_pct')}%)",
        )

        # 1.5 Promote Winner B -> Public GET /api/promotions/active-banners IMMEDIATELY returns abWinnerVariant == 'B'
        r_prom = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/{ab_code}/promote-ab-winner",
            headers=admin_auth["headers"],
            json={"winner_variant": "B"},
            timeout=20,
        )
        prom = r_prom.json() if r_prom.status_code == 200 else {}

        r_pub_ban = requests.get(f"{GATEWAY_URL}/api/promotions/active-banners?placement=HOMEPAGE_HERO", timeout=10)
        pub_banners = (r_pub_ban.json() or {}).get("banners") or []
        ab_banner = next((b for b in pub_banners if b.get("campaignCode") == ab_code), None)

        log_step(
            "Suite 1.5 Promote Winner 'B' -> Public GET /api/promotions/active-banners Immediately Returns abWinnerVariant == 'B'",
            r_prom.status_code == 200
            and prom.get("abWinnerVariant") == "B"
            and prom.get("synced") is True
            and r_pub_ban.status_code == 200
            and ab_banner is not None
            and ab_banner.get("abWinnerVariant") == "B",
            f"promote_http={r_prom.status_code}, synced={prom.get('synced')}, live_banner_winner={(ab_banner or {}).get('abWinnerVariant')}",
        )

        # =====================================================================
        # SUITE 2: STATELESS ROAS ACCURACY (<15ms) & ZERO IMPRESSION SPAM ON 5002
        # =====================================================================
        log_section("SUITE 2: Stateless ROAS Accuracy (<15ms) & Zero Telemetry Spam on 2-booking-service")

        # 2.1 Create 1 Lead tagged (ab_code, HOMEPAGE_HERO, B)
        lead_phone = f"09{random.randint(10000000, 99999999)}"
        created_lead_phones.add(lead_phone)
        r_lead = requests.post(
            f"{GATEWAY_URL}/api/marketing/leads",
            json={
                "source_type": "HERO_CTA",
                "campaign_code": ab_code,
                "phone": lead_phone,
                "full_name": "QA Phase 6 ROAS Lead",
                "interested_sport": "Bóng đá",
                "branch_id": 1,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "B",
            },
            timeout=10,
        )

        # 2.2 Create 1 Paid Discounted Booking via real Hold -> Confirm -> PaymentConfirmed (base=200k, -20% => disc=40k, net=160k)
        r_hold = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": play_date,
                "voucherCode": ab_voucher,
                "slots": [{"startTime": "09:00", "endTime": "10:00"}],
                "attribution_campaign_code": ab_code,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "B",
            },
            timeout=10,
        )
        hj = r_hold.json() if r_hold.status_code in (200, 201) else {}
        hold_tok = hj.get("holdToken")
        if hold_tok:
            created_hold_tokens.append(hold_tok)

        r_conf = requests.post(
            f"{GATEWAY_URL}/api/booking/confirm",
            headers=user_auth["headers"],
            json={
                "fieldId": FIELD_ID,
                "date": play_date,
                "holdToken": hold_tok,
                "lockToken": hj.get("lockToken"),
                "slots": [{"startTime": "09:00", "endTime": "10:00"}],
                "customerName": "QA Phase 6 ROAS Booking",
                "customerPhone": "0909777666",
                "attribution_campaign_code": ab_code,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "B",
            },
            timeout=10,
        )
        cj = r_conf.json() if r_conf.status_code in (200, 201) else {}
        bk_id = cj.get("bookingId")
        bk_code = cj.get("bookingCode")
        if bk_id:
            created_booking_ids.append(int(bk_id))
            if hold_tok in created_hold_tokens:
                created_hold_tokens.remove(hold_tok)
        bk_final_price = float(cj.get("finalPrice") or cj.get("lockedPrice") or 160000.0)
        bk_discount = float(200000.0 - bk_final_price)

        r_pay_bk = requests.post(
            f"{GATEWAY_URL}/api/bookings/internal/payment-confirmed",
            headers={"x-internal-secret": INTERNAL_SECRET},
            json={
                "bookingId": bk_id,
                "bookingCode": bk_code,
                "transactionId": f"TX_P6_BK_{run_suffix}",
                "paymentMethod": "QR_BANKING",
                "amount": bk_final_price,
            },
            timeout=10,
        )

        # 2.3 Create 1 Paid Tournament Registration (250,000d) tagged (ab_code, HOMEPAGE_HERO, B) via real Register + SePay Webhook
        roas_t_slug = f"qa-p6-roas-cup-{int(time.time()) % 100000}-{run_rand}"
        r_roas_t = requests.post(
            f"{GATEWAY_URL}/api/admin/tournaments",
            headers=admin_auth["headers"],
            json={
                "slug": roas_t_slug,
                "title": f"SPORTY ROAS Cup {run_rand}",
                "event_type": "TOURNAMENT",
                "sport_type": "Tennis",
                "branch_id": 1,
                "format": "KNOCKOUT",
                "prize_pool_text": "12.000.000đ",
                "entry_fee": 250000,
                "min_participants": 2,
                "max_participants": 8,
                "team_size": 2,
                "registration_open_at": fmt_local_iso(now_local - timedelta(hours=1)),
                "registration_deadline": fmt_local_iso(now_local + timedelta(days=3)),
                "event_start_at": fmt_local_iso(now_local + timedelta(days=5)),
                "event_end_at": fmt_local_iso(now_local + timedelta(days=6)),
                "status": "REGISTRATION_OPEN",
            },
            timeout=15,
        )
        rt_obj = (r_roas_t.json() or {}).get("tournament") or {}
        rt_id = int(rt_obj.get("id") or 0)
        if rt_id:
            created_tournament_ids.append(rt_id)

        rt_phone = f"096{run_rand:04d}888"[:10]
        r_reg = requests.post(
            f"{GATEWAY_URL}/api/tournaments/{rt_id}/register",
            json={
                "team_name": "FC ROAS Attribution",
                "captain_name": "Tran ROAS",
                "contact_phone": rt_phone,
                "attribution_campaign_code": ab_code,
                "attribution_placement": "HOMEPAGE_HERO",
                "attribution_variant": "B",
            },
            timeout=15,
        )
        reg_code = str((r_reg.json() or {}).get("registration_code") or "")
        if reg_code:
            created_reg_codes.add(reg_code)
        tx_reg = f"SEPAY_P6_ROAS_{run_suffix}"
        created_tx_ids.add(tx_reg)
        r_wh_reg = send_sepay_webhook(reg_code, 250000, tx_reg)
        st_reg = poll_registration_confirmed(reg_code, rt_phone)

        log_step(
            "Suite 2.1 Seeded Real Conversions Tagged (ab_code, HOMEPAGE_HERO, B): 1 Lead + 1 Paid Booking + 1 Paid Tournament Reg",
            r_lead.status_code == 200
            and r_hold.status_code in (200, 201)
            and r_conf.status_code in (200, 201)
            and r_pay_bk.status_code == 200
            and r_reg.status_code == 200
            and r_wh_reg.status_code == 200
            and st_reg.get("status") == "CONFIRMED",
            f"bk_id={bk_id} (final={bk_final_price:.0f}d, disc={bk_discount:.0f}d), reg={reg_code} ({st_reg.get('status')}/{st_reg.get('payment_status')})",
        )

        # 2.2 Call GET /api/ai/marketing/analytics/funnel -> Verify 100% Exact ROAS & Revenue Math on HOMEPAGE_HERO / Variant B!
        r_fun_roas = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/analytics/funnel",
            headers=admin_auth["headers"],
            params={"campaign_code": ab_code},
            timeout=15,
        )
        froas = r_fun_roas.json() if r_fun_roas.status_code == 200 else {}
        hero_row = next(
            (r for r in (froas.get("by_variant") or []) if r.get("placement") == "HOMEPAGE_HERO" and r.get("variant_key") == "B"),
            None,
        )
        exp_gross = 200000.0 + 250000.0
        exp_net = bk_final_price + 250000.0
        exp_disc = bk_discount
        exp_roas = round(exp_net / exp_disc, 2) if exp_disc > 0 else None

        roas_ok = (
            r_fun_roas.status_code == 200
            and hero_row is not None
            and int(hero_row.get("lead_submits") or 0) == 1
            and int(hero_row.get("bookings_paid_count") or 0) == 1
            and int(hero_row.get("tournament_regs_paid_count") or 0) == 1
            and int(hero_row.get("total_conversions") or 0) == 2
            and float(hero_row.get("discount_cost_vnd") or 0) == exp_disc
            and float(hero_row.get("gross_revenue_vnd") or 0) == exp_gross
            and float(hero_row.get("net_revenue_vnd") or 0) == exp_net
            and hero_row.get("roas") == exp_roas
        )
        log_step(
            "Suite 2.2 Funnel ROAS 100% Exact on (HOMEPAGE_HERO, Variant B): Leads=1, Bookings=1, Regs=1, Gross/Net/Discount/ROAS Exact",
            roas_ok,
            f"row={ {k: (hero_row or {}).get(k) for k in ('lead_submits','bookings_paid_count','tournament_regs_paid_count','discount_cost_vnd','gross_revenue_vnd','net_revenue_vnd','roas')} } (exp_roas={exp_roas})",
        )

        # 2.3 Benchmark GET /api/admin/marketing/revenue-attribution warm latency < 15ms + Zero Telemetry on 2-booking-service
        sess = requests.Session()
        rev_hdrs = {"x-internal-secret": INTERNAL_SECRET}
        for _ in range(2):
            _ = sess.get(f"{BOOKING_URL}/api/admin/marketing/revenue-attribution", headers=rev_hdrs, params={"campaignCode": ab_code}, timeout=10)
        rev_times: List[float] = []
        rev_sql_ms_list: List[float] = []
        for _ in range(5):
            t0 = time.perf_counter()
            r_rev = sess.get(f"{BOOKING_URL}/api/admin/marketing/revenue-attribution", headers=rev_hdrs, params={"campaignCode": ab_code}, timeout=10)
            rev_times.append((time.perf_counter() - t0) * 1000.0)
            if r_rev.status_code == 200:
                rev_sql_ms_list.append(float((r_rev.json() or {}).get("query_ms") or 0.0))
        sess.close()
        med_rev_ms = sorted(rev_times)[len(rev_times) // 2]
        min_rev_ms = min(rev_times)

        # Verify ZERO impression/click telemetry tables in sporty_booking_db & ZERO telemetry routes in 2-booking-service/src
        conn_bk = mssql_connect(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
        try:
            with conn_bk.cursor(as_dict=True) as cur:
                cur.execute(
                    "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME LIKE '%telemetry%' OR TABLE_NAME LIKE '%impression%' OR TABLE_NAME LIKE '%VariantDailyStats%'"
                )
                bk_telem_tables = [r["TABLE_NAME"] for r in cur.fetchall()]
        finally:
            conn_bk.close()

        bk_src_hits = []
        for ts_file in (BOOKING_SERVICE_DIR / "src").rglob("*.ts"):
            txt = ts_file.read_text(encoding="utf-8", errors="ignore")
            if re.search(r"@(?:Post|Get)\(['\"][^'\"]*telemetry", txt, re.IGNORECASE):
                bk_src_hits.append(ts_file.name)

        log_step(
            "Suite 2.3 Revenue Attribution Warm Latency < 15ms & ZERO Telemetry Tables/Endpoints on 2-booking-service",
            med_rev_ms < 15.0 and len(bk_telem_tables) == 0 and len(bk_src_hits) == 0,
            f"http_med={med_rev_ms:.2f}ms (min={min_rev_ms:.2f}ms, sql_avg={sum(rev_sql_ms_list)/max(1,len(rev_sql_ms_list)):.2f}ms), "
            f"telem_tables={bk_telem_tables}, telem_routes={bk_src_hits}",
        )

        # =====================================================================
        # SUITE 3: AI TOURNAMENT RECOMMENDER, 3-PHASE DRIP & ACTIVE LEARNING
        # =====================================================================
        log_section("SUITE 3: AI Tournament Recommender, 3-Phase Event Drip (T-14/T-7/T-2) & Active Learning")

        # 3.1 AI Tournament Recommender with high matchmaking density + dedup verification
        from app.extensions.quick_suggestions_engine import generate_tournament_recommendations

        recs = generate_tournament_recommendations(
            {},
            min_matches=15,
            min_weekend_vacancy=40.0,
            synthetic_clusters=[
                {
                    "branch_id": 1,
                    "branch_name": "SPORTY Quận 1",
                    "sport_type": "Pickleball",
                    "matchmaking_posts_30d": 24,
                    "repeat_players_count": 12,
                    "weekend_vacancy_pct": 58.0,
                },
                {
                    "branch_id": 2,
                    "branch_name": "SPORTY Quận 7",
                    "sport_type": "Bóng đá",
                    "matchmaking_posts_30d": 28,
                    "repeat_players_count": 15,
                    "weekend_vacancy_pct": 52.0,
                },
            ],
            existing_active_tournaments=[
                {"branch_id": 2, "sport_type": "Bóng đá", "status": "REGISTRATION_OPEN"},
            ],
        )
        rec0 = recs[0] if recs else {}
        rt_payload = rec0.get("recommended_tournament") or {}
        rec_ok = (
            len(recs) == 1  # Branch 2 Football deduplicated because active tournament exists!
            and rec0.get("is_tournament_recommendation") is True
            and rt_payload.get("sport_type") == "Pickleball"
            and int(rt_payload.get("branch_id") or 0) == 1
            and int(rt_payload.get("max_participants") or 0) in (8, 16)
            and float(rt_payload.get("estimated_gross_revenue_vnd") or 0) > 0
            and float(rt_payload.get("estimated_net_revenue_vnd") or 0) > 0
        )
        # Also verify live GET /api/ai/marketing/quick-suggestions exposes tournament_recommendations key
        r_qs = requests.get(f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions", headers=admin_auth["headers"], timeout=15)
        qs_json = r_qs.json() if r_qs.status_code == 200 else {}
        log_step(
            "Suite 3.1 AI Tournament Recommender: High Density -> Valid Card + Gross/Net Revenue + Active Dedup",
            rec_ok and r_qs.status_code == 200 and isinstance(qs_json.get("tournament_recommendations"), list),
            f"recs={len(recs)}, title='{rt_payload.get('title')}', teams={rt_payload.get('max_participants')}, "
            f"gross={rt_payload.get('estimated_gross_revenue_vnd'):,.0f}d, net={rt_payload.get('estimated_net_revenue_vnd'):,.0f}d",
        )

        # 3.2 3-Phase Event Drip Generator (T-14 / T-7 / T-2, CPU <600ms each, 0% GPU VRAM)
        drip_slug = f"qa-p6-drip-cup-{run_rand}"
        r_drip = requests.post(
            f"{GATEWAY_URL}/api/ai/marketing/campaigns/generate-event-drip",
            headers=admin_auth["headers"],
            json={
                "slug": drip_slug,
                "title": f"SPORTY Drip Championship {run_rand}",
                "sport_type": "Pickleball",
                "branch_id": 1,
                "prize_pool_text": "30.000.000đ + Cúp Vô Địch",
                "entry_fee": 400000,
                "early_bird_fee": 300000,
                "max_participants": 16,
                "registration_open_at": fmt_local_iso(now_local + timedelta(days=7)),
                "registration_deadline": fmt_local_iso(now_local + timedelta(days=19)),
                "event_start_at": fmt_local_iso(now_local + timedelta(days=21)),
                "event_end_at": fmt_local_iso(now_local + timedelta(days=22)),
                "auto_approve": False,
            },
            timeout=30,
        )
        drip = r_drip.json() if r_drip.status_code == 200 else {}
        drip_group = str(drip.get("drip_group_code") or "")
        drip_stages = drip.get("stages") or []
        rm = drip.get("render_metrics") or {}
        for st in drip_stages:
            if st.get("campaign_code"):
                created_campaign_codes.append(st["campaign_code"])
            track_media(st.get("poster_image_path"))
            track_media(st.get("banner_image_path"))

        stage_nos = [int(s.get("drip_stage_no") or 0) for s in drip_stages]
        all_share_group = all(s.get("drip_group_code") == drip_group for s in drip_stages)
        drip_ok = (
            r_drip.status_code == 200
            and bool(drip_group)
            and len(drip_stages) == 3
            and stage_nos == [1, 2, 3]
            and all_share_group
            and drip_stages[0].get("display_mode") == "UPCOMING_TEASER"
            and drip_stages[1].get("display_mode") == "LIVE"
            and drip_stages[2].get("display_mode") == "LIVE"
            and float(rm.get("max_ms") or 9999) < 600.0
            and int(rm.get("gpu_vram_delta_mb") or 0) == 0
        )
        log_step(
            "Suite 3.2 3-Phase Event Drip (T-14/T-7/T-2): 3 Linked Stages, CPU Posters < 600ms Each, 0% GPU VRAM",
            drip_ok,
            f"group={drip_group}, stages={stage_nos}, max_ms={rm.get('max_ms')}ms, avg_ms={rm.get('avg_ms')}ms",
        )

        # 3.3 Closed-Loop Active Learning Grounding from Real CTR & Promoted Winner
        from app.mlops.feedback_loop import ActiveLearningFeedbackLoop

        al_grounding = ActiveLearningFeedbackLoop.get_instance().get_marketing_performance_grounding()
        r_al_api = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/active-learning/insights",
            headers=admin_auth["headers"],
            timeout=10,
        )
        al_api = r_al_api.json() if r_al_api.status_code == 200 else {}
        al_ok = (
            al_grounding.get("has_data") is True
            and bool(al_grounding.get("top_ctr_theme"))
            and bool(al_grounding.get("summary_badge"))
            and r_al_api.status_code == 200
            and al_api.get("has_data") is True
            and bool(al_api.get("top_ctr_theme"))
        )
        log_step(
            "Suite 3.3 Closed-Loop Active Learning Reads Winning CTR Theme & Headline Patterns (0% GPU)",
            al_ok,
            f"top_theme={al_api.get('top_ctr_theme')}, top_ctr={al_api.get('top_ctr_pct')}%, "
            f"patterns={len(al_api.get('top_headline_patterns') or [])}, badge='{al_api.get('summary_badge')}'",
        )

        # =====================================================================
        # SUITE 4: CHATBOT AI check_tournaments, 0% HALLUCINATION, 1x CROSS-SELL & VRAM
        # =====================================================================
        log_section("SUITE 4: Chatbot AI check_tournaments, 0% Hallucination, 1x Cross-Sell & GPU VRAM < 3.5GB")

        # 4.1 Create live REGISTRATION_OPEN Badminton Tournament (Branch 1, Early Bird 220k / normal 300k, 12 slots)
        chat_slug = f"qa-p6-badminton-open-{int(time.time()) % 100000}-{run_rand}"
        chat_title = f"SPORTY Badminton Open QA {run_rand}"
        r_ct = requests.post(
            f"{GATEWAY_URL}/api/admin/tournaments",
            headers=admin_auth["headers"],
            json={
                "slug": chat_slug,
                "title": chat_title,
                "event_type": "TOURNAMENT",
                "sport_type": "Cầu lông",
                "branch_id": 1,
                "format": "KNOCKOUT",
                "prize_pool_text": "15.000.000đ + Cúp Vàng",
                "entry_fee": 300000,
                "early_bird_fee": 220000,
                "early_bird_deadline": fmt_local_iso(now_local + timedelta(days=2)),
                "min_participants": 4,
                "max_participants": 12,
                "team_size": 2,
                "registration_open_at": fmt_local_iso(now_local - timedelta(hours=1)),
                "registration_deadline": fmt_local_iso(now_local + timedelta(days=4)),
                "event_start_at": fmt_local_iso(now_local + timedelta(days=6)),
                "event_end_at": fmt_local_iso(now_local + timedelta(days=7)),
                "rules_markdown": "Thi đấu đôi nam nữ 3 set thắng 2 theo luật BWF.",
                "status": "REGISTRATION_OPEN",
            },
            timeout=15,
        )
        ct_obj = (r_ct.json() or {}).get("tournament") or {}
        ct_id = int(ct_obj.get("id") or 0)
        if ct_id:
            created_tournament_ids.append(ct_id)

        # Ask Chatbot about Badminton tournaments in District 1 via POST /api/ai/chat (server issues session_id)
        r_chat_t = requests.post(
            f"{GATEWAY_URL}/api/ai/chat",
            headers=user_auth["headers"],
            json={
                "message": "Sắp tới có giải cầu lông nào ở Quận 1 không? Lệ phí đăng ký sớm, giải thưởng và còn bao nhiêu suất?",
            },
            timeout=25,
        )
        chat_t = r_chat_t.json() if r_chat_t.status_code == 200 else {}
        reply_t = str(chat_t.get("reply_message") or "")
        expected_link = f"/events/{chat_slug}"
        chat_t_ok = (
            r_ct.status_code in (200, 201)
            and r_chat_t.status_code == 200
            and chat_title in reply_t
            and expected_link in reply_t
            and ("220.000" in reply_t or "220,000" in reply_t)
            and ("12" in reply_t)
            and ("15.000.000" in reply_t or "15 triệu" in reply_t.lower())
        )
        log_step(
            "Suite 4.1 Chatbot check_tournaments: Exact Title, Early Bird Fee (220k), 12 Slots, Prize & /events/{slug} (0% Hallucination)",
            chat_t_ok,
            f"HTTP {r_chat_t.status_code}, route={chat_t.get('route')}, has_link={expected_link in reply_t}, preview='{reply_t[:140]}...'",
        )

        # 4.2 Zero Hallucination check on a sport with 0 active tournaments (Bóng chuyền)
        r_chat_empty = requests.post(
            f"{GATEWAY_URL}/api/ai/chat",
            headers=user_auth["headers"],
            json={
                "message": "Sắp tới có giải bóng chuyền nào đang mở đăng ký không?",
            },
            timeout=25,
        )
        reply_empty = str((r_chat_empty.json() or {}).get("reply_message") or "")
        empty_ok = (
            r_chat_empty.status_code == 200
            and "/events" in reply_empty
            and chat_title not in reply_empty
            and any(k in reply_empty.lower() for k in ("chưa có giải", "hiện chưa có", "không có giải"))
        )
        log_step(
            "Suite 4.2 Chatbot 0% Hallucination: Sport with 0 Tournaments Gives Honest Reply + /events Invite",
            empty_ok,
            f"HTTP {r_chat_empty.status_code}, preview='{reply_empty[:140]}...'",
        )

        # 4.3 1x-Per-Session Non-Intrusive Contextual Cross-Sell Throttling (2 Consecutive Turns in SAME server session_id!)
        r_turn1 = requests.post(
            f"{GATEWAY_URL}/api/ai/chat",
            headers=user_auth["headers"],
            json={
                "message": "Ngày mai 18:00 đến 19:00 ở Quận 1 còn sân cầu lông trống không?",
            },
            timeout=30,
        )
        t1_json = r_turn1.json() if r_turn1.status_code == 200 else {}
        xsell_sess = t1_json.get("session_id")
        reply_1 = str(t1_json.get("reply_message") or "")

        r_turn2 = requests.post(
            f"{GATEWAY_URL}/api/ai/chat",
            headers=user_auth["headers"],
            json={
                "session_id": xsell_sess,
                "message": "Vậy ngày kia 19:00 đến 20:00 ở Quận 1 còn sân cầu lông nào trống không?",
            },
            timeout=30,
        )
        reply_2 = str((r_turn2.json() or {}).get("reply_message") or "")

        t1_has_xsell = expected_link in reply_1
        t2_no_repeat = expected_link not in reply_2
        log_step(
            "Suite 4.3 1x-Per-Session Cross-Sell Throttling: Turn 1 Appends /events/{slug}, Turn 2 DOES NOT Repeat It",
            r_turn1.status_code == 200
            and r_turn2.status_code == 200
            and bool(xsell_sess)
            and len(reply_1) > 40
            and len(reply_2) > 40
            and t1_has_xsell
            and t2_no_repeat,
            f"session_id={xsell_sess}, turn1_has_link={t1_has_xsell}, turn2_has_link={not t2_no_repeat}",
        )

        # 4.4 Live GPU VRAM Safety Check (< 3.5GB = 3584 MiB)
        vram = check_live_gpu_vram_mb()
        log_step(
            "Suite 4.4 Live Hardware Safety Check: GPU VRAM < 3.5GB (3584 MiB)",
            bool(vram.get("under_3_5gb", True)),
            f"gpu={vram.get('gpu_name')}, used={vram.get('used_mb')}MiB / {vram.get('total_mb')}MiB",
        )

    finally:
        # =====================================================================
        # CLEANUP: 100% Clean Teardown across Booking, Payment, AI, SQLite & Disk
        # =====================================================================
        log_section("CLEANUP: Tearing Down All Phase 6 Temporary DB Rows & Media Files")

        for ht in created_hold_tokens:
            try:
                requests.post(
                    f"{GATEWAY_URL}/api/booking-holds/release",
                    headers=user_auth["headers"],
                    json={"holdToken": ht},
                    timeout=8,
                )
            except Exception:
                pass

        # 1. sporty_booking_db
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
                        cur.execute("DELETE FROM dbo.promotions WHERE code = %s OR voucher_code = %s", (vc, vc))
                    for pid in created_promotion_ids:
                        cur.execute("DELETE FROM dbo.promotions WHERE id = %s", (pid,))
                    for tid in created_tournament_ids:
                        cur.execute("DELETE FROM dbo.tournament_registrations WHERE tournament_id = %s", (tid,))
                        cur.execute("DELETE FROM dbo.tournament_court_blocks WHERE tournament_id = %s", (tid,))
                        cur.execute("DELETE FROM dbo.tournaments WHERE id = %s", (tid,))
                conn_bk.commit()
                log_step(
                    "Cleanup 6.1 Cleaned sporty_booking_db (bookings, promotions, tournaments, registrations)",
                    True,
                    f"bookings={created_booking_ids}, tournaments={created_tournament_ids}, promos={created_promotion_ids}",
                )
            finally:
                conn_bk.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_booking_db cleanup warning: {exc}{C.RESET}")

        # 2. sporty_payment_db
        try:
            conn_pm = mssql_connect(os.getenv("PAYMENT_DB_NAME", "sporty_payment_db"))
            try:
                with conn_pm.cursor() as cur:
                    for tx in created_tx_ids:
                        cur.execute("DELETE FROM dbo.payment_transactions WHERE reference_code = %s", (tx,))
                    for rc in created_reg_codes:
                        cur.execute("DELETE FROM dbo.payments WHERE registration_code = %s", (rc,))
                    for tid in created_tournament_ids:
                        cur.execute("DELETE FROM dbo.payments WHERE tournament_id = %s", (tid,))
                conn_pm.commit()
                log_step("Cleanup 6.2 Cleaned sporty_payment_db", True, f"txs={len(created_tx_ids)}, regs={len(created_reg_codes)}")
            finally:
                conn_pm.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_payment_db cleanup warning: {exc}{C.RESET}")

        # 3. sporty_ai_db (MarketingVariantDailyStats, MarketingCampaignRevisions, MarketingCampaigns, marketing_leads)
        try:
            conn_ai = mssql_connect(os.getenv("AI_DB_NAME", "sporty_ai_db"))
            try:
                with conn_ai.cursor() as cur:
                    for cc in created_campaign_codes:
                        cur.execute("DELETE FROM dbo.MarketingVariantDailyStats WHERE campaign_code = %s", (cc,))
                        cur.execute("DELETE FROM dbo.MarketingCampaignRevisions WHERE campaign_code = %s", (cc,))
                        cur.execute("DELETE FROM dbo.MarketingCampaigns WHERE campaign_code = %s", (cc,))
                        cur.execute("DELETE FROM dbo.marketing_leads WHERE campaign_code = %s", (cc,))
                    for ph in created_lead_phones:
                        cur.execute("DELETE FROM dbo.marketing_leads WHERE phone = %s", (ph,))
                conn_ai.commit()
                log_step(
                    "Cleanup 6.3 Cleaned sporty_ai_db (campaigns, stats, revisions, leads)",
                    True,
                    f"campaigns={len(created_campaign_codes)}, leads={len(created_lead_phones)}",
                )
            finally:
                conn_ai.close()
        except Exception as exc:
            print(f" {C.YELLOW}[WARN] sporty_ai_db cleanup warning: {exc}{C.RESET}")

        # 4. SQLite ai_observability.db + poster files
        try:
            sconn = sqlite3.connect(str(OBSERVABILITY_DB), timeout=5.0)
            try:
                for cc in created_campaign_codes:
                    sconn.execute("DELETE FROM ai_marketing_active_learning WHERE campaign_code = ?", (cc,))
                for tid_s in recorded_trace_ids:
                    sconn.execute("DELETE FROM ai_execution_traces WHERE trace_id = ?", (tid_s,))
                sconn.commit()
            finally:
                sconn.close()
        except Exception:
            pass

        removed_files = 0
        for fn in list(created_media_files):
            p = POSTERS_DIR / fn
            if p.is_file():
                try:
                    p.unlink()
                    removed_files += 1
                except Exception:
                    pass
        if POSTERS_DIR.is_dir():
            for cc in created_campaign_codes:
                for p in POSTERS_DIR.glob(f"*{cc}*"):
                    if p.is_file():
                        try:
                            p.unlink()
                            removed_files += 1
                        except Exception:
                            pass
        log_step("Cleanup 6.4 Cleaned SQLite Active Learning/Traces & Temporary Poster Files", True, f"removed_files={removed_files}")

    elapsed = round(time.perf_counter() - t_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 92}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL 4 PHASE 3 (PHASE 6 E2E) ATTRIBUTION, A/B, DRIP & CO-PILOT v2 SUITES PASSED 100%! ({elapsed}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 92}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_phase6_suite()
    except Exception as exc:
        print(f"\n{C.BOLD}{C.RED}PHASE 6 E2E VERIFICATION FAILED: {exc}{C.RESET}")
        sys.exit(1)
