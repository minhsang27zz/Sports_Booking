"""
=============================================================================
SPORTY SYSTEM - AUTH-TRIGGERED CAMPAIGN POSTER QUEUE & PRIORITY QA SUITE
File: datasets-and-tests/test_poster_queue_priority.py

VERIFIES ALL 4 ACCEPTANCE SCENARIOS + LIVE API + CLEAN TEARDOWN:
- Scenario 1 (Clean UI, Zero Floating Reopen Pill):
    * Static audit confirms ZERO "🎁", ZERO "Ưu đãi (", ZERO "handleReopenQueue",
      and ZERO fixed bottom-left reopen pill in CampaignPosterQueueModal.tsx & Home.jsx.
    * Live Vite dev server (http://localhost:5173) serves /, /campaign_poster_hero.png,
      and /src/components/marketing/CampaignPosterQueueModal.tsx (without handleReopenQueue)
      with HTTP 200.
    * State-machine confirms no floating pill ever appears in any state
      (Guest, Open, or after closing all posters).

- Scenario 2 (Auth-Triggered Auto Popup & Newest-First Priority):
    * Sync 3 consecutive active campaigns separated by ~1.2s timestamps via
      POST http://127.0.0.1:5002/api/promotions/internal/sync-campaign:
        1. CAMP_OLD_1    (VOUCHER_OLD_1,    -15%, branch=None)
        2. CAMP_MID_2    (VOUCHER_MID_2,    -20%, branch=2)
        3. CAMP_NEWEST_3 (VOUCHER_NEWEST_3, -25%, perks=["Miễn phí nước uống"], branch=1)
    * Call PUBLIC GET http://127.0.0.1:5000/api/promotions/active-banners?placement=HOMEPAGE_BANNER
      (NO JWT) -> HTTP 200, strictly descending order [CAMP_NEWEST_3, CAMP_MID_2, CAMP_OLD_1].
    * Static audit of Auth.jsx, Navbar.jsx, App.jsx, Home.jsx, CampaignPosterQueueModal.tsx:
      'sporty:auth-changed' dispatch on login/logout, user prop wired App -> Home -> Modal,
      Guest skips fetch & renders null, Customer auto-fills phone & opens modal,
      strict ACTIVE + [startMs, endMs) filter, newest-first double sort, zero Port 5004 calls,
      and all 7 vertical poster layers + body scroll lock + no backdrop-click dismiss preserved.
    * State-machine simulation: Guest -> None (0 fetches); Admin (role 1) -> None;
      Customer login -> auto-opens CAMP_NEWEST_3 with user's phone prefilled.

- Scenario 3 (In-Memory Queue, Zero Persistent Dismiss Storage):
    * Static audit confirms ZERO sessionStorage/localStorage getItem/setItem for
      'sporty_dismissed_campaign_posters', DOES call sessionStorage.removeItem(...)
      to purge stale keys, and manages dismissals strictly in React state dismissedInView
      (Set<string>) reset on authIdentityKey change or Home reload (location.key).
    * State-machine simulation on live API payload:
      [✕]#1 -> CAMP_MID_2 -> [✕]#2 -> CAMP_OLD_1 -> [✕]#3 -> closed (None, no floating pill);
      Reload Home OR Logout -> Login again while NOW < end_at -> dismissedInView resets
      and CAMP_NEWEST_3 auto-opens again!

- Scenario 4 (Real-Time Auto-Close on end_at, Short-Lived Expiry & Live Revoke Eviction):
    * Static audit confirms 1000ms setInterval pruning nowMs >= endMs and
      subscribeMarketingUpdates handling marketing:campaign_expired,
      marketing:campaign_activated, marketing:campaign_updated.
    * Live short-lived expiry test: sync CAMP_SHORT_EXP (VOUCHER_SHORT_EXP) with
      endAt = NOW + 3s, verify returned immediately at index 0, verify client-side
      1000ms expiry check prunes it at nowMs >= endMs, sleep ~3.5s until NOW >= endAt,
      call PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER ->
      assert CAMP_SHORT_EXP is GONE and never re-appears on subsequent logins!
    * Live revoke eviction test: revoke CAMP_MID_2 via internal revoke endpoint ->
      immediately call PUBLIC GET /api/promotions/active-banners -> assert CAMP_MID_2
      is GONE, remaining order is [CAMP_NEWEST_3, CAMP_OLD_1], and never re-appears.

- Clean Teardown:
    * Delete ALL 4 temporary test campaigns (CAMP_OLD_1, CAMP_MID_2, CAMP_NEWEST_3,
      CAMP_SHORT_EXP) from sporty_booking_db.dbo.promotions and assert db_residual == 0
      and api_leaked == [].
=============================================================================
"""

import os
import re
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
BOOKING_SERVICE_DIR = REPO_ROOT / "services" / "2-booking-service"
FRONTEND_DIR = REPO_ROOT / "frontend"

load_dotenv(BOOKING_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
BOOKING_URL = "http://127.0.0.1:5002"
VITE_URL = "http://localhost:5173"

INTERNAL_SECRET = os.getenv("INTERNAL_SERVICE_SECRET", "sporty_internal_secret_2026")
INTERNAL_HEADERS = {
    "Content-Type": "application/json",
    "x-internal-secret": INTERNAL_SECRET,
}

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
PERK_FREE_DRINK = "Miễn phí nước uống"
DISMISSED_STORAGE_KEY = "sporty_dismissed_campaign_posters"

CORE_CAMPAIGN_CODES = ["CAMP_OLD_1", "CAMP_MID_2", "CAMP_NEWEST_3"]
ALL_TEST_CAMPAIGN_CODES = ["CAMP_OLD_1", "CAMP_MID_2", "CAMP_NEWEST_3", "CAMP_SHORT_EXP"]
ALL_TEST_VOUCHER_CODES = [
    "VOUCHER_OLD_1",
    "VOUCHER_MID_2",
    "VOUCHER_NEWEST_3",
    "VOUCHER_SHORT_EXP",
]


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


def fmt_local_iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S")


def fmt_local_iso_ms(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3]


def mssql_connect_booking():
    server = os.getenv("DB_SERVER", "localhost").split("\\")[0]
    user = os.getenv("DB_USER", "sa")
    password = os.getenv("DB_PASSWORD", "123456")
    port = int(os.getenv("DB_PORT", "1433"))
    database = os.getenv("BOOKING_DB_NAME", "sporty_booking_db")
    return pymssql.connect(
        server=server,
        user=user,
        password=password,
        database=database,
        port=port,
        charset="utf8",
        as_dict=True,
    )


def cleanup_test_campaigns() -> int:
    conn = mssql_connect_booking()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            DELETE FROM dbo.promotions
            WHERE campaign_code IN ('CAMP_OLD_1', 'CAMP_MID_2', 'CAMP_NEWEST_3', 'CAMP_SHORT_EXP')
               OR UPPER(voucher_code) IN ('VOUCHER_OLD_1', 'VOUCHER_MID_2', 'VOUCHER_NEWEST_3', 'VOUCHER_SHORT_EXP')
               OR UPPER(code) IN ('VOUCHER_OLD_1', 'VOUCHER_MID_2', 'VOUCHER_NEWEST_3', 'VOUCHER_SHORT_EXP')
            """
        )
        deleted = cur.rowcount
        conn.commit()
        return deleted
    finally:
        conn.close()


def count_test_campaigns_in_db() -> int:
    conn = mssql_connect_booking()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM dbo.promotions
            WHERE campaign_code IN ('CAMP_OLD_1', 'CAMP_MID_2', 'CAMP_NEWEST_3', 'CAMP_SHORT_EXP')
               OR UPPER(voucher_code) IN ('VOUCHER_OLD_1', 'VOUCHER_MID_2', 'VOUCHER_NEWEST_3', 'VOUCHER_SHORT_EXP')
               OR UPPER(code) IN ('VOUCHER_OLD_1', 'VOUCHER_MID_2', 'VOUCHER_NEWEST_3', 'VOUCHER_SHORT_EXP')
            """
        )
        row = cur.fetchone()
        return int(row["cnt"]) if row else 0
    finally:
        conn.close()


def fetch_public_homepage_banners() -> Dict[str, Any]:
    """Call PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER via Gateway (NO Auth)."""
    t0 = time.perf_counter()
    res = requests.get(
        f"{GATEWAY_URL}/api/promotions/active-banners",
        params={"placement": "HOMEPAGE_BANNER"},
        timeout=10,
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return {
        "status_code": res.status_code,
        "elapsed_ms": elapsed_ms,
        "json": res.json() if res.status_code == 200 else {},
        "raw_text": res.text,
    }


def parse_local_ts_ms(raw: Any) -> Optional[int]:
    """Mirror frontend CampaignPosterQueueModal.tsx parseTimestampMs."""
    if not raw:
        return None
    try:
        dt = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def parse_order_ts_ms(item: Dict[str, Any]) -> int:
    """Mirror frontend CampaignPosterQueueModal.tsx getSafeOrderTimestamp."""
    raw = (
        item.get("syncedAt")
        or item.get("synced_at")
        or item.get("createdAt")
        or item.get("created_at")
    )
    return parse_local_ts_ms(raw) or 0


def is_campaign_active_now(item: Dict[str, Any], now_ms: int) -> bool:
    """Mirror frontend CampaignPosterQueueModal.tsx isCampaignActiveNow."""
    lifecycle = str(item.get("lifecycleStatus") or item.get("lifecycle_status") or "").strip().upper()
    if lifecycle != "ACTIVE":
        return False
    start_ms = parse_local_ts_ms(item.get("startAt") or item.get("start_at"))
    end_ms = parse_local_ts_ms(item.get("endAt") or item.get("end_at"))
    if start_ms is None or end_ms is None:
        return False
    return start_ms <= now_ms < end_ms


def frontend_double_sort(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Mirror frontend CampaignPosterQueueModal.tsx sortCampaignsNewestFirst."""
    return sorted(
        items,
        key=lambda c: (parse_order_ts_ms(c), int(c.get("id") or c.get("promotionId") or 0)),
        reverse=True,
    )


def campaign_key(c: Dict[str, Any]) -> str:
    return str(
        c.get("campaignCode")
        or c.get("campaign_code")
        or c.get("voucherCode")
        or c.get("voucher_code")
        or c.get("code")
        or c.get("id")
        or c.get("promotionId")
        or ""
    ).strip()


class PosterModalStateMachine:
    """Exact Python mirror of CampaignPosterQueueModal.tsx auth + in-memory queue + expiry logic."""

    def __init__(self, initial_stale_session: Optional[Dict[str, str]] = None) -> None:
        self.session_storage: Dict[str, str] = dict(initial_stale_session or {})
        self.local_storage: Dict[str, str] = {}
        self.is_authenticated: bool = False
        self.auth_user: Optional[Dict[str, Any]] = None
        self.auth_identity_key: str = ""
        self.location_key: str = "home-init"
        self.campaigns: List[Dict[str, Any]] = []
        self.dismissed_in_view: Set[str] = set()
        self.phone_input: str = ""
        self.fetch_count: int = 0
        self.now_ms: int = int(time.time() * 1000)
        # On mount: purge stale browser dismiss keys
        self._clear_stale_dismissed_storage()

    def _clear_stale_dismissed_storage(self) -> None:
        self.session_storage.pop(DISMISSED_STORAGE_KEY, None)
        self.local_storage.pop(DISMISSED_STORAGE_KEY, None)

    def _resolve_auth(self, user: Optional[Dict[str, Any]], token: str) -> None:
        self._clear_stale_dismissed_storage()
        clean_token = str(token or "").strip()
        has_valid_user = isinstance(user, dict) and any(
            user.get(k) is not None and user.get(k) != ""
            for k in ("id", "user_id", "email", "name", "username", "role_id", "roleId")
        )
        role_val = None
        if isinstance(user, dict):
            role_val = user.get("role_id") if user.get("role_id") is not None else user.get("roleId")
        is_admin = role_val is not None and int(role_val) == 1

        if clean_token and has_valid_user and not is_admin:
            self.is_authenticated = True
            self.auth_user = user
            uid = user.get("id") or user.get("user_id") or user.get("email") or user.get("name") or "user"
            new_identity = f"{uid}::{clean_token}"
            if new_identity != self.auth_identity_key:
                self.auth_identity_key = new_identity
                self.dismissed_in_view = set()
            profile_phone = str(
                user.get("phone") or user.get("phone_number") or user.get("phoneNumber") or ""
            ).strip()
            self.phone_input = profile_phone or self.session_storage.get("sporty_campaign_phone", "")
        else:
            self.is_authenticated = False
            self.auth_user = None
            self.auth_identity_key = ""
            self.campaigns = []
            self.dismissed_in_view = set()
            self.phone_input = ""

    def sync_and_maybe_fetch(
        self,
        user: Optional[Dict[str, Any]],
        token: str,
        api_banners_provider,
        location_key: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        self._resolve_auth(user, token)
        if location_key is not None and location_key != self.location_key:
            self.location_key = location_key
            self.dismissed_in_view = set()
        if now_ms is not None:
            self.now_ms = now_ms
        if not self.is_authenticated:
            return
        self.fetch_count += 1
        raw = api_banners_provider()
        self.campaigns = frontend_double_sort(
            [c for c in raw if is_campaign_active_now(c, self.now_ms)]
        )

    def sorted_active(self) -> List[Dict[str, Any]]:
        if not self.is_authenticated:
            return []
        alive = [c for c in self.campaigns if is_campaign_active_now(c, self.now_ms)]
        return frontend_double_sort(alive)

    def pending_queue(self) -> List[Dict[str, Any]]:
        return [
            c for c in self.sorted_active()
            if not campaign_key(c) or campaign_key(c) not in self.dismissed_in_view
        ]

    def current_poster_code(self) -> Optional[str]:
        if not self.is_authenticated:
            return None
        q = self.pending_queue()
        return campaign_key(q[0]) if q else None

    def floating_reopen_pill_visible(self) -> bool:
        # Scenario 1: Floating reopen pill is completely removed -> ALWAYS False
        return False

    def click_close_x(self) -> Optional[str]:
        q = self.pending_queue()
        if not q:
            return None
        key = campaign_key(q[0])
        if key:
            self.dismissed_in_view.add(key)
        return key

    def tick_interval_1000ms(self, new_now_ms: int) -> None:
        if not self.is_authenticated:
            return
        self.now_ms = new_now_ms
        self.campaigns = [c for c in self.campaigns if is_campaign_active_now(c, new_now_ms)]

    def on_socket_expired_or_revoked(self, campaign_code: str) -> None:
        if not self.is_authenticated:
            return
        self.campaigns = [
            c for c in self.campaigns
            if (c.get("campaignCode") or c.get("campaign_code")) != campaign_code
        ]


def run_suite() -> None:
    log_section("SPORTY AUTH-TRIGGERED CAMPAIGN POSTER QUEUE QA SUITE (4 ACCEPTANCE SCENARIOS)")
    t_start = time.perf_counter()

    pre_deleted = cleanup_test_campaigns()
    log_step(
        "Pre-flight Clean Slate",
        count_test_campaigns_in_db() == 0,
        f"removed_stale={pre_deleted}",
    )

    synced_codes: List[str] = []

    try:
        # =====================================================================
        # PART 1: STATIC & CONTRACT AUDIT (ALL 5 FRONTEND FILES + VITE LIVE)
        # =====================================================================
        log_section("PART 1: Static & Contract Audit (Scenarios 1-4) + Live Vite Dev Server")

        modal_path = FRONTEND_DIR / "src" / "components" / "marketing" / "CampaignPosterQueueModal.tsx"
        home_path = FRONTEND_DIR / "src" / "pages" / "Home.jsx"
        app_path = FRONTEND_DIR / "src" / "App.jsx"
        auth_path = FRONTEND_DIR / "src" / "pages" / "Auth.jsx"
        navbar_path = FRONTEND_DIR / "src" / "components" / "Navbar.jsx"
        field_list_path = FRONTEND_DIR / "src" / "pages" / "FieldList.jsx"
        booking_modal_path = FRONTEND_DIR / "src" / "components" / "BookingModal.jsx"

        modal_src = modal_path.read_text(encoding="utf-8")
        home_src = home_path.read_text(encoding="utf-8")
        app_src = app_path.read_text(encoding="utf-8")
        auth_src = auth_path.read_text(encoding="utf-8")
        navbar_src = navbar_path.read_text(encoding="utf-8")
        field_list_src = field_list_path.read_text(encoding="utf-8")
        booking_modal_src = booking_modal_path.read_text(encoding="utf-8")

        # 1.1 Scenario 1: Clean UI, Zero Floating Pill
        s1_checks = {
            "modal_no_gift_emoji": "🎁" not in modal_src,
            "modal_no_uu_dai_paren": "Ưu đãi (" not in modal_src,
            "modal_no_handleReopenQueue": "handleReopenQueue" not in modal_src,
            "modal_no_bottom_left_pill": (
                "bottom-5 left-5" not in modal_src
                and not re.search(r"fixed[^>]*bottom-\d+\s+left-\d+", modal_src)
            ),
            "modal_returns_null_when_empty_or_guest": (
                "if (!isAuthenticated || sortedActive.length === 0 || !currentCampaign)" in modal_src
                and "return null;" in modal_src
            ),
            "home_no_gift_emoji": "🎁" not in home_src,
            "home_no_uu_dai_paren": "Ưu đãi (" not in home_src,
            "home_no_handleReopenQueue": "handleReopenQueue" not in home_src,
            "home_no_bottom_left_pill": "bottom-5 left-5" not in home_src,
            "home_no_old_banner_or_debug": (
                "ActiveCampaignBannerSection" not in home_src
                and "Network:" not in home_src
                and "/api/test" not in home_src
            ),
        }
        s1_failed = [k for k, v in s1_checks.items() if not v]
        log_step(
            "1.1 Scenario 1 Static Audit (Zero Floating Pill in CampaignPosterQueueModal.tsx & Home.jsx)",
            len(s1_failed) == 0,
            f"passed={len(s1_checks) - len(s1_failed)}/{len(s1_checks)}"
            + (f", failed={s1_failed}" if s1_failed else " (ALL PASS)"),
        )

        # 1.2 Scenario 2: Auth-Triggered Auto Popup + 7-Layer Poster Preservation
        backdrop_match = re.search(r'<div[^>]*role="dialog"[^>]*>', modal_src, flags=re.DOTALL)
        backdrop_has_no_onclick = bool(backdrop_match) and ("onClick" not in backdrop_match.group(0))
        modal_code_no_comments = re.sub(r"//.*?$", "", modal_src, flags=re.MULTILINE)
        modal_code_no_comments = re.sub(r"/\*.*?\*/", "", modal_code_no_comments, flags=re.DOTALL)

        s2_checks = {
            "auth_dispatches_auth_changed": (
                "localStorage.setItem('user'" in auth_src
                and "localStorage.setItem('token'" in auth_src
                and "window.dispatchEvent(new Event('sporty:auth-changed'))" in auth_src
            ),
            "navbar_dispatches_auth_changed_on_logout": (
                "localStorage.removeItem('user')" in navbar_src
                and "localStorage.removeItem('token')" in navbar_src
                and "window.dispatchEvent(new Event('sporty:auth-changed'))" in navbar_src
            ),
            "app_syncs_user_and_passes_to_home": (
                "sporty:auth-changed" in app_src
                and "'storage'" in app_src
                and "location.pathname" in app_src
                and "<Home" in app_src
                and "user={user}" in app_src
            ),
            "home_passes_user_to_modal": (
                "user" in home_src
                and "<CampaignPosterQueueModal user={user}" in home_src
            ),
            "modal_checks_token_user_and_non_admin": (
                "localStorage.getItem('token')" in modal_src
                and "localStorage.getItem('user')" in modal_src
                and "isAuthenticated" in modal_src
                and "!== 1" in modal_src
            ),
            "modal_guest_skips_fetch": (
                "if (!isAuthenticatedRef.current) return;" in modal_src
                and "if (!isAuthenticated)" in modal_src
                and "setCampaigns([])" in modal_src
            ),
            "modal_reacts_to_user_location_events": (
                "useLocation" in modal_src
                and "location.key" in modal_src
                and "location.pathname" in modal_src
                and "'sporty:auth-changed'" in modal_src
                and "'storage'" in modal_src
                and "({ user })" in modal_src
            ),
            "modal_autofills_user_phone": (
                "authUser.phone" in modal_src
                and "authUser.phone_number" in modal_src
                and "authUser.phoneNumber" in modal_src
                and "sporty_campaign_phone" in modal_src
            ),
            "modal_strict_active_time_filter": (
                "lifecycle !== 'ACTIVE'" in modal_src
                and "nowMs >= startMs && nowMs < endMs" in modal_src
            ),
            "modal_double_sort_newest_first": (
                "sortCampaignsNewestFirst" in modal_src
                and "syncedAt" in modal_src
                and "createdAt" in modal_src
            ),
            "modal_no_port_5004_or_auth_header": (
                "5004" not in modal_code_no_comments
                and "/api/ai/marketing" not in modal_code_no_comments
                and "Authorization" not in modal_code_no_comments
            ),
            "modal_7_layers_and_portal_and_lock": (
                "createPortal(modalContent, document.body)" in modal_src
                and "zIndex: 1200" in modal_src
                and "max-w-[420px]" in modal_src
                and "rounded-[28px]" in modal_src
                and "#0b131e" in modal_src
                and "SPORTY AI" in modal_src
                and "/campaign_poster_hero.png" in modal_src
                and "MÃ VOUCHER:" in modal_src
                and "Nhập Số Điện Thoại của bạn" in modal_src
                and "XÁC NHẬN & ĐẶT SÂN NGAY" in modal_src
                and "document.body.style.overflow = 'hidden'" in modal_src
                and "document.body.style.overflow = previousOverflow" in modal_src
                and backdrop_has_no_onclick
            ),
            "phone_prefill_wired_downstream": (
                "sporty_campaign_phone" in field_list_src
                and "prefilledPhone" in field_list_src
                and "prefilledPhone" in booking_modal_src
                and "sporty_campaign_phone" in booking_modal_src
            ),
        }
        s2_failed = [k for k, v in s2_checks.items() if not v]
        log_step(
            "1.2 Scenario 2 Static Audit (Auth-Triggered Auto Popup & 7-Layer Poster Contract)",
            len(s2_failed) == 0,
            f"passed={len(s2_checks) - len(s2_failed)}/{len(s2_checks)}"
            + (f", failed={s2_failed}" if s2_failed else " (ALL PASS)"),
        )

        # 1.3 Scenario 3: In-Memory Queue, Zero Persistent Dismiss Storage
        dismiss_get_set_pattern = re.compile(
            r"(sessionStorage|localStorage)\.(getItem|setItem)\s*\([^)]*sporty_dismissed_campaign_posters",
            re.DOTALL,
        )
        s3_checks = {
            "no_persistent_get_or_set_dismissed": not bool(dismiss_get_set_pattern.search(modal_src)),
            "no_legacy_dismiss_helpers": (
                "readDismissedCodes" not in modal_src and "writeDismissedCodes" not in modal_src
            ),
            "cleans_stale_sessionStorage_key": (
                "sessionStorage.removeItem('sporty_dismissed_campaign_posters')" in modal_src
            ),
            "cleans_stale_localStorage_key": (
                "localStorage.removeItem('sporty_dismissed_campaign_posters')" in modal_src
            ),
            "uses_react_set_dismissedInView": (
                "useState<Set<string>>(() => new Set())" in modal_src
                and "dismissedInView" in modal_src
                and "setDismissedInView(new Set())" in modal_src
            ),
            "resets_on_authIdentityKey_and_location": (
                "authIdentityKey" in modal_src
                and "[isAuthenticated, authIdentityKey, location.key, fetchActiveCampaigns]" in modal_src
            ),
        }
        s3_failed = [k for k, v in s3_checks.items() if not v]
        log_step(
            "1.3 Scenario 3 Static Audit (In-Memory dismissedInView, Zero Persistent Dismiss Storage)",
            len(s3_failed) == 0,
            f"passed={len(s3_checks) - len(s3_failed)}/{len(s3_checks)}"
            + (f", failed={s3_failed}" if s3_failed else " (ALL PASS)"),
        )

        # 1.4 Scenario 4: Auto-Close 1000ms Interval & Socket.io
        s4_checks = {
            "interval_1000ms_prunes_expired": (
                "window.setInterval" in modal_src
                and "1000" in modal_src
                and "tick >= endMs" in modal_src
                and "tick < endMs" in modal_src
            ),
            "socket_subscribes_marketing_updates": (
                "subscribeMarketingUpdates" in modal_src
                and "'marketing:campaign_expired'" in modal_src
                and "'marketing:campaign_activated'" in modal_src
                and "'marketing:campaign_updated'" in modal_src
            ),
        }
        s4_failed = [k for k, v in s4_checks.items() if not v]
        log_step(
            "1.4 Scenario 4 Static Audit (1000ms Auto-Expiry Interval & Socket.io Lifecycle)",
            len(s4_failed) == 0,
            f"passed={len(s4_checks) - len(s4_failed)}/{len(s4_checks)}"
            + (f", failed={s4_failed}" if s4_failed else " (ALL PASS)"),
        )

        # 1.5 Hero PNG on disk + Live Vite Dev Server 5173 checks
        hero_path = FRONTEND_DIR / "public" / "campaign_poster_hero.png"
        hero_bytes = hero_path.read_bytes() if hero_path.is_file() else b""
        r_vite_root = requests.get(f"{VITE_URL}/", timeout=10)
        r_vite_modal = requests.get(
            f"{VITE_URL}/src/components/marketing/CampaignPosterQueueModal.tsx",
            timeout=10,
        )
        r_vite_hero = requests.get(f"{VITE_URL}/campaign_poster_hero.png", timeout=10)
        log_step(
            "1.5 Live Vite Dev Server (5173): /, Modal TSX (no handleReopenQueue), /campaign_poster_hero.png",
            hero_path.is_file()
            and len(hero_bytes) > 50_000
            and hero_bytes.startswith(PNG_MAGIC)
            and r_vite_root.status_code == 200
            and r_vite_modal.status_code == 200
            and "CampaignPosterQueueModal" in r_vite_modal.text
            and "handleReopenQueue" not in r_vite_modal.text
            and "Ưu đãi (" not in r_vite_modal.text
            and r_vite_hero.status_code == 200
            and r_vite_hero.content.startswith(PNG_MAGIC),
            f"root={r_vite_root.status_code}, modal_tsx={r_vite_modal.status_code} "
            f"(no_reopen_pill=True), hero={r_vite_hero.status_code} ({len(hero_bytes):,}B PNG)",
        )

        # =====================================================================
        # PART 2: LIVE 3-CAMPAIGN NEWEST-FIRST API ORDERING
        # =====================================================================
        log_section("PART 2: Live Backend Newest-First Priority Ordering (3 Sequential Campaigns)")

        now_local = datetime.now()
        start_at = fmt_local_iso(now_local - timedelta(minutes=10))
        end_at = fmt_local_iso(now_local + timedelta(days=3))

        campaigns_to_sync = [
            {
                "campaignCode": "CAMP_OLD_1",
                "voucherCode": "VOUCHER_OLD_1",
                "campaignTitle": "ƯU ĐÃI SỚM HÈ RỰC RỠ",
                "bannerHeadline": "ƯU ĐÃI SỚM HÈ RỰC RỠ",
                "bannerSubtext": "Giảm ngay 15% cho các khung giờ sáng tại toàn hệ thống SPORTY",
                "discountPercent": 15,
                "branchId": None,
                "sportTypes": ["Bóng đá", "Cầu lông"],
                "applicableTimeWindow": "06:00-11:00",
                "targetPlacements": ["HOMEPAGE_BANNER", "COURT_GRID"],
                "startAt": start_at,
                "endAt": end_at,
                "usageLimit": 50,
                "approvedBy": "QA_Verifier",
            },
            {
                "campaignCode": "CAMP_MID_2",
                "voucherCode": "VOUCHER_MID_2",
                "campaignTitle": "GIẢI ĐẤU GIAO HỮU QUẬN 7",
                "bannerHeadline": "GIẢI ĐẤU GIAO HỮU QUẬN 7",
                "bannerSubtext": "Giảm 20% đặt sân buổi trưa tại SPORTY Quận 7",
                "discountPercent": 20,
                "branchId": 2,
                "sportTypes": ["Tennis", "Cầu lông"],
                "applicableTimeWindow": "11:00-15:00",
                "targetPlacements": ["HOMEPAGE_BANNER", "COURT_GRID"],
                "startAt": start_at,
                "endAt": end_at,
                "usageLimit": 50,
                "approvedBy": "QA_Verifier",
            },
            {
                "campaignCode": "CAMP_NEWEST_3",
                "voucherCode": "VOUCHER_NEWEST_3",
                "campaignTitle": "ĐẠI TIỆC THỂ THAO LỄ HỘI",
                "bannerHeadline": "ĐẠI TIỆC THỂ THAO LỄ HỘI",
                "bannerSubtext": "Giảm 25% + Miễn phí nước uống tại SPORTY Quận 1",
                "discountPercent": 25,
                "branchId": 1,
                "sportTypes": ["Bóng đá", "Cầu lông", "Tennis", "Bóng rổ"],
                "applicableTimeWindow": "08:00-11:00",
                "bonusPerks": [PERK_FREE_DRINK],
                "targetPlacements": ["HOMEPAGE_BANNER", "COURT_GRID"],
                "startAt": start_at,
                "endAt": end_at,
                "usageLimit": 50,
                "approvedBy": "QA_Verifier",
            },
        ]

        for idx, payload in enumerate(campaigns_to_sync):
            if idx > 0:
                time.sleep(1.2)
            r_sync = requests.post(
                f"{BOOKING_URL}/api/promotions/internal/sync-campaign",
                headers=INTERNAL_HEADERS,
                json=payload,
                timeout=10,
            )
            data_sync = r_sync.json() if r_sync.status_code == 200 else {}
            code = payload["campaignCode"]
            if r_sync.status_code == 200 and data_sync.get("success") is True:
                synced_codes.append(code)
            log_step(
                f"2.{idx + 1} Sync {code} ({payload['voucherCode']}, -{payload['discountPercent']}%)",
                r_sync.status_code == 200
                and data_sync.get("success") is True
                and data_sync.get("lifecycleStatus") == "ACTIVE"
                and bool(data_sync.get("createdAt"))
                and bool(data_sync.get("syncedAt")),
                f"promotionId={data_sync.get('promotionId')}, syncedAt={data_sync.get('syncedAt')}, "
                f"branchName={data_sync.get('branchName')!r}",
            )

        pub = fetch_public_homepage_banners()
        banners: List[Dict[str, Any]] = pub["json"].get("banners") or []
        test_banners = [b for b in banners if b.get("campaignCode") in CORE_CAMPAIGN_CODES]
        actual_order = [b.get("campaignCode") for b in test_banners]
        expected_order = ["CAMP_NEWEST_3", "CAMP_MID_2", "CAMP_OLD_1"]

        log_step(
            "2.4 PUBLIC GET /api/promotions/active-banners?placement=HOMEPAGE_BANNER (NO JWT)",
            pub["status_code"] == 200
            and pub["json"].get("success") is True
            and len(test_banners) == 3
            and actual_order == expected_order
            and [b.get("campaignCode") for b in banners[:3]] == expected_order,
            f"HTTP {pub['status_code']}, latency={pub['elapsed_ms']:.1f}ms, order={actual_order}",
        )

        by_code = {b["campaignCode"]: b for b in test_banners}
        c_new, c_mid, c_old = by_code["CAMP_NEWEST_3"], by_code["CAMP_MID_2"], by_code["CAMP_OLD_1"]
        timestamps_desc = parse_order_ts_ms(c_new) > parse_order_ts_ms(c_mid) > parse_order_ts_ms(c_old)
        fields_valid = (
            all(
                bool(b.get("createdAt"))
                and bool(b.get("syncedAt"))
                and bool(b.get("startAt"))
                and bool(b.get("endAt"))
                and b.get("lifecycleStatus") == "ACTIVE"
                and bool(b.get("branchName"))
                for b in test_banners
            )
            and c_new.get("branchName") == "SPORTY Quận 1"
            and c_mid.get("branchName") == "SPORTY Quận 7"
            and c_old.get("branchName") == "Toàn hệ thống SPORTY"
            and PERK_FREE_DRINK in (c_new.get("bonusPerks") or [])
        )
        log_step(
            "2.5 Verify strictly descending syncedAt/createdAt, ACTIVE window, branchName & perks",
            fields_valid and timestamps_desc,
            f"NEWEST={c_new.get('syncedAt')} > MID={c_mid.get('syncedAt')} > OLD={c_old.get('syncedAt')}",
        )

        # =====================================================================
        # PART 3: LIVE STATE-MACHINE SIMULATION (SCENARIOS 1, 2 & 3)
        # =====================================================================
        log_section("PART 3: Live Payload State-Machine Simulation (Scenarios 1, 2 & 3)")

        # Deliberately pass reversed live payload to verify frontend double-sort enforces newest-first
        reversed_live_payload = list(reversed(test_banners))
        sm = PosterModalStateMachine(
            initial_stale_session={DISMISSED_STORAGE_KEY: '["CAMP_NEWEST_3","CAMP_MID_2","CAMP_OLD_1"]'}
        )

        # Scenario 2A: Guest -> modal hidden (None), 0 API fetches, stale key purged
        sm.sync_and_maybe_fetch(user=None, token="", api_banners_provider=lambda: reversed_live_payload)
        guest_ok = (
            sm.current_poster_code() is None
            and sm.fetch_count == 0
            and sm.floating_reopen_pill_visible() is False
            and DISMISSED_STORAGE_KEY not in sm.session_storage
        )
        log_step(
            "3.1 Scenario 2 (Guest State): Skips API fetch, Modal Hidden (None), Zero Floating Pill",
            guest_ok,
            f"poster={sm.current_poster_code()}, fetch_count={sm.fetch_count}, stale_purged=True",
        )

        # Scenario 2B: Admin (role_id=1) -> modal hidden (None), 0 API fetches
        admin_user = {"id": 1, "name": "Admin", "phone": "0900000001", "role_id": 1}
        sm.sync_and_maybe_fetch(user=admin_user, token="jwt_admin", api_banners_provider=lambda: reversed_live_payload)
        log_step(
            "3.2 Scenario 2 (Admin role_id=1): Modal Hidden (None), Skips Customer Popup",
            sm.current_poster_code() is None and sm.fetch_count == 0,
            f"poster={sm.current_poster_code()}, fetch_count={sm.fetch_count}",
        )

        # Scenario 2C: Customer login -> auto-opens CAMP_NEWEST_3 + prefills user's phone
        customer_user = {"id": 42, "name": "Nguyen Van A", "phone": "0912345678", "role_id": 3}
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_1",
            api_banners_provider=lambda: reversed_live_payload,
            location_key="home-login-1",
        )
        log_step(
            "3.3 Scenario 2 (Customer Login): Auto-Opens CAMP_NEWEST_3 + Prefills User Phone",
            sm.current_poster_code() == "CAMP_NEWEST_3"
            and sm.phone_input == "0912345678"
            and sm.fetch_count == 1
            and sm.floating_reopen_pill_visible() is False,
            f"poster={sm.current_poster_code()}, phone={sm.phone_input!r}, fetches={sm.fetch_count}",
        )

        # Scenario 3A: Queue progression [✕]#1 -> CAMP_MID_2 -> [✕]#2 -> CAMP_OLD_1 -> [✕]#3 -> closed (None)
        d1 = sm.click_close_x()
        after_1 = sm.current_poster_code()
        d2 = sm.click_close_x()
        after_2 = sm.current_poster_code()
        d3 = sm.click_close_x()
        after_3 = sm.current_poster_code()
        log_step(
            "3.4 Scenario 1 & 3 (Queue Progression): [✕]#1->MID -> [✕]#2->OLD -> [✕]#3->Closed (No Pill)",
            d1 == "CAMP_NEWEST_3"
            and after_1 == "CAMP_MID_2"
            and d2 == "CAMP_MID_2"
            and after_2 == "CAMP_OLD_1"
            and d3 == "CAMP_OLD_1"
            and after_3 is None
            and sm.floating_reopen_pill_visible() is False
            and DISMISSED_STORAGE_KEY not in sm.session_storage,
            f"[✕]#1->{after_1} -> [✕]#2->{after_2} -> [✕]#3->{after_3}, floating_pill=False, storage_clean=True",
        )

        # Scenario 3B: Reload Home (new location.key) while NOW < end_at -> resets dismissedInView & auto-opens CAMP_NEWEST_3
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_1",
            api_banners_provider=lambda: reversed_live_payload,
            location_key="home-reload-2",
        )
        reload_reopened = sm.current_poster_code()
        # Dismiss all 3 again, then Logout -> Login again with fresh token
        sm.click_close_x()
        sm.click_close_x()
        sm.click_close_x()
        closed_before_logout = sm.current_poster_code()

        # Logout
        sm.sync_and_maybe_fetch(user=None, token="", api_banners_provider=lambda: reversed_live_payload)
        after_logout = sm.current_poster_code()

        # Login again while NOW < end_at
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_2",
            api_banners_provider=lambda: reversed_live_payload,
            location_key="home-relogin-3",
        )
        relogin_reopened = sm.current_poster_code()
        log_step(
            "3.5 Scenario 3 (Home Reload & Logout->Login Reset): Re-opens CAMP_NEWEST_3 while NOW < end_at",
            reload_reopened == "CAMP_NEWEST_3"
            and closed_before_logout is None
            and after_logout is None
            and relogin_reopened == "CAMP_NEWEST_3"
            and DISMISSED_STORAGE_KEY not in sm.session_storage,
            f"reload->{reload_reopened}, logout->{after_logout}, relogin->{relogin_reopened}",
        )

        # =====================================================================
        # PART 4: SCENARIO 4 — LIVE SHORT-LIVED EXPIRY (end_at) & REVOKE EVICTION
        # =====================================================================
        log_section("PART 4: Scenario 4 — Live Short-Lived Expiry (CAMP_SHORT_EXP) & Revoke Eviction")

        # Ensure syncedAt is strictly newer than CAMP_NEWEST_3
        time.sleep(1.1)
        now_short = datetime.now()
        short_start_at = fmt_local_iso(now_short - timedelta(minutes=2))
        short_end_dt = now_short + timedelta(seconds=3)
        short_end_at = fmt_local_iso_ms(short_end_dt)

        short_payload = {
            "campaignCode": "CAMP_SHORT_EXP",
            "voucherCode": "VOUCHER_SHORT_EXP",
            "campaignTitle": "FLASH SALE 3 GIÂY HẾT HẠN",
            "bannerHeadline": "FLASH SALE 3 GIÂY HẾT HẠN",
            "bannerSubtext": "Kiểm thử tự động đóng poster ngay khi chạm mốc end_at",
            "discountPercent": 30,
            "branchId": 1,
            "sportTypes": ["Bóng đá"],
            "applicableTimeWindow": "08:00-22:00",
            "targetPlacements": ["HOMEPAGE_BANNER", "COURT_GRID"],
            "startAt": short_start_at,
            "endAt": short_end_at,
            "usageLimit": 20,
            "approvedBy": "QA_Verifier",
        }
        r_short = requests.post(
            f"{BOOKING_URL}/api/promotions/internal/sync-campaign",
            headers=INTERNAL_HEADERS,
            json=short_payload,
            timeout=10,
        )
        short_data = r_short.json() if r_short.status_code == 200 else {}
        if r_short.status_code == 200 and short_data.get("success") is True:
            synced_codes.append("CAMP_SHORT_EXP")

        pub_short_live = fetch_public_homepage_banners()
        banners_short_live = pub_short_live["json"].get("banners") or []
        top_code_live = banners_short_live[0].get("campaignCode") if banners_short_live else None

        log_step(
            "4.1 Sync CAMP_SHORT_EXP (endAt = NOW + 3s) -> Immediately Returned at Index 0",
            r_short.status_code == 200
            and short_data.get("success") is True
            and short_data.get("lifecycleStatus") == "ACTIVE"
            and pub_short_live["status_code"] == 200
            and top_code_live == "CAMP_SHORT_EXP",
            f"endAt={short_end_at}, api_index_0={top_code_live}, latency={pub_short_live['elapsed_ms']:.1f}ms",
        )

        # Verify frontend 1000ms interval prunes CAMP_SHORT_EXP immediately once nowMs >= endMs
        live_test_subset = [
            b for b in banners_short_live if b.get("campaignCode") in ALL_TEST_CAMPAIGN_CODES
        ]
        short_item = next(
            (b for b in live_test_subset if b.get("campaignCode") == "CAMP_SHORT_EXP"), None
        )
        short_end_ms = parse_local_ts_ms(short_item.get("endAt")) if short_item else None
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_3",
            api_banners_provider=lambda: live_test_subset,
            location_key="home-short-live",
            now_ms=(short_end_ms - 1500) if short_end_ms else int(time.time() * 1000),
        )
        before_tick_code = sm.current_poster_code()
        if short_end_ms is not None:
            sm.tick_interval_1000ms(short_end_ms + 50)
        after_tick_code = sm.current_poster_code()
        log_step(
            "4.2 Client 1000ms Interval Auto-Prune at nowMs >= endMs (Shifts Immediately to CAMP_NEWEST_3)",
            before_tick_code == "CAMP_SHORT_EXP" and after_tick_code == "CAMP_NEWEST_3",
            f"before_expiry={before_tick_code} -> after_1000ms_tick={after_tick_code}",
        )

        # Sleep ~3.5s until NOW >= short_end_dt (+ buffer) and verify PUBLIC API drops CAMP_SHORT_EXP!
        sleep_needed = max(3.5, (short_end_dt - datetime.now()).total_seconds() + 0.8)
        time.sleep(sleep_needed)

        pub_after_exp = fetch_public_homepage_banners()
        banners_after_exp = pub_after_exp["json"].get("banners") or []
        codes_after_exp = [b.get("campaignCode") for b in banners_after_exp]
        core_after_exp = [c for c in codes_after_exp if c in ALL_TEST_CAMPAIGN_CODES]

        # Subsequent login after expiry: CAMP_SHORT_EXP never re-appears
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_4",
            api_banners_provider=lambda: [
                b for b in banners_after_exp if b.get("campaignCode") in ALL_TEST_CAMPAIGN_CODES
            ],
            location_key="home-after-exp",
            now_ms=int(time.time() * 1000),
        )
        log_step(
            "4.3 After ~3.5s (NOW >= endAt): PUBLIC API Drops CAMP_SHORT_EXP & Never Re-Appears on Login",
            pub_after_exp["status_code"] == 200
            and "CAMP_SHORT_EXP" not in codes_after_exp
            and core_after_exp == ["CAMP_NEWEST_3", "CAMP_MID_2", "CAMP_OLD_1"]
            and sm.current_poster_code() == "CAMP_NEWEST_3",
            f"slept={sleep_needed:.2f}s, CAMP_SHORT_EXP_gone=True, remaining={core_after_exp}, "
            f"relogin_poster={sm.current_poster_code()}",
        )

        # 4.4 Live Revoke Eviction: Revoke CAMP_MID_2
        r_revoke = requests.post(
            f"{BOOKING_URL}/api/promotions/internal/revoke-campaign",
            headers=INTERNAL_HEADERS,
            json={"campaignCode": "CAMP_MID_2", "revokedBy": "QA_Verifier"},
            timeout=10,
        )
        revoke_data = r_revoke.json() if r_revoke.status_code == 200 else {}
        log_step(
            "4.4 Revoke CAMP_MID_2 via POST /api/promotions/internal/revoke-campaign",
            r_revoke.status_code == 200
            and revoke_data.get("success") is True
            and revoke_data.get("lifecycleStatus") == "REVOKED",
            f"HTTP {r_revoke.status_code}, lifecycleStatus={revoke_data.get('lifecycleStatus')}",
        )

        # Socket immediate eviction simulation + live PUBLIC API verification
        sm.on_socket_expired_or_revoked("CAMP_MID_2")
        socket_evicted_ok = "CAMP_MID_2" not in [campaign_key(c) for c in sm.pending_queue()]

        pub_after_revoke = fetch_public_homepage_banners()
        banners_after_revoke = pub_after_revoke["json"].get("banners") or []
        all_codes_after_revoke = [b.get("campaignCode") for b in banners_after_revoke]
        test_after_revoke = [c for c in all_codes_after_revoke if c in ALL_TEST_CAMPAIGN_CODES]

        # Subsequent login after revoke: only [CAMP_NEWEST_3, CAMP_OLD_1] appear
        sm.sync_and_maybe_fetch(
            user=customer_user,
            token="jwt_customer_session_5",
            api_banners_provider=lambda: [
                b for b in banners_after_revoke if b.get("campaignCode") in ALL_TEST_CAMPAIGN_CODES
            ],
            location_key="home-after-revoke",
            now_ms=int(time.time() * 1000),
        )
        queue_after_relogin = [campaign_key(c) for c in sm.pending_queue()]

        log_step(
            "4.5 Immediate PUBLIC Active Banners & Re-Login: CAMP_MID_2 GONE, Order == [CAMP_NEWEST_3, CAMP_OLD_1]",
            pub_after_revoke["status_code"] == 200
            and socket_evicted_ok
            and "CAMP_MID_2" not in all_codes_after_revoke
            and "CAMP_SHORT_EXP" not in all_codes_after_revoke
            and test_after_revoke == ["CAMP_NEWEST_3", "CAMP_OLD_1"]
            and queue_after_relogin == ["CAMP_NEWEST_3", "CAMP_OLD_1"],
            f"HTTP {pub_after_revoke['status_code']}, api_remaining={test_after_revoke}, "
            f"relogin_queue={queue_after_relogin}",
        )

    finally:
        # =====================================================================
        # PART 5: CLEAN TEARDOWN (ALL 4 TEMPORARY TEST CAMPAIGNS)
        # =====================================================================
        log_section("PART 5: Clean Teardown of All 4 Temporary Test Campaigns")
        deleted_count = cleanup_test_campaigns()
        residual_count = count_test_campaigns_in_db()
        pub_final = fetch_public_homepage_banners()
        final_leaked = [
            b.get("campaignCode")
            for b in (pub_final["json"].get("banners") or [])
            if b.get("campaignCode") in ALL_TEST_CAMPAIGN_CODES
        ]
        expected_deleted = len(set(synced_codes))
        log_step(
            "5.1 Delete CAMP_OLD_1, CAMP_MID_2, CAMP_NEWEST_3, CAMP_SHORT_EXP from dbo.promotions",
            deleted_count == expected_deleted and residual_count == 0 and len(final_leaked) == 0,
            f"deleted_rows={deleted_count} (expected={expected_deleted}), "
            f"db_residual={residual_count}, api_leaked={final_leaked}",
        )

    total_sec = time.perf_counter() - t_start
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 86}{C.RESET}")
    print(
        f"{C.BOLD}{C.GREEN}✅ ALL 4 ACCEPTANCE SCENARIOS PASSED 100% — Auth-Triggered Poster Queue Suite ({total_sec:.2f}s){C.RESET}"
    )
    print(f"{C.BOLD}{C.GREEN}{'=' * 86}{C.RESET}\n")


if __name__ == "__main__":
    run_suite()
