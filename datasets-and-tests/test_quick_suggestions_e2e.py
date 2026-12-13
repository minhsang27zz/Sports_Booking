"""
=============================================================================
SPORTY SYSTEM - QUICK SUGGESTIONS ("GỢI Ý NHANH") E2E VERIFICATION SUITE
File: datasets-and-tests/test_quick_suggestions_e2e.py

STRICTLY VERIFIES ALL QUICK SUGGESTIONS UPGRADE REQUIREMENTS:
1. RBAC Guard on GET /api/ai/marketing/quick-suggestions:
   - HTTP 401/403 for unauthenticated, invalid JWT, User (Role 3), Staff (Role 2),
     and header-spoofing attempts on BOTH API Gateway (:5000) & AI Service (:5004).
   - HTTP 200 OK with Admin JWT (Role 1) on BOTH :5004 and :5000.
2. Complete 4 Static Groups (23 Templates) & Supported-Sports Filtering:
   - supported_sports matches live Catalog Service (Port 5001 /api/fields).
   - "🏓 Ngày hội Pickleball" is excluded when Pickleball is not in supported_sports.
   - Unit/helper verification: when Pickleball IS in supported_sports, "🏓 Ngày hội Pickleball"
     appears; when Tennis is excluded, "🎾 Giao lưu tennis" is omitted; ML model trainer
     caches models in memory across load_or_train() calls.
3. Data-Driven "AI đề xuất" (is_ai_suggested: true) Zero-Hallucination Audit:
   - Cross-checks every branch, sport, occupancy %, booking count, customer segment count,
     monthly/7d revenue, and holiday countdown against direct MSSQL queries on
     sporty_identity_catalog_db, sporty_booking_db, and sporty_ai_db.
   - Verifies refresh_seed produces valid, varied top-6 recommendations while preserving full list.
4. Full E2E Co-Pilot Workflow (1 AI-Suggested + 1 Static Template):
   - Simulates Admin editing admin_idea_prompt -> POST /api/ai/marketing/campaigns/draft
   - Verifies HTTP 200, 4 MCP stages executed, status == 'DRAFT', sync_status == 'PENDING'
     (strictly NOT auto-published to sporty_booking_db.dbo.promotions), and PUBLIC GET
     /api/ai/marketing/posters/<file>.png returns HTTP 200 valid PNG (> 10KB).
5. Clean Teardown:
   - Deletes temporary QA draft campaigns, revisions, observability traces, and PNG files.
=============================================================================
"""

import asyncio
import datetime
import os
import re
import sqlite3
import sys
import time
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
AI_SERVICE_DIR = REPO_ROOT / "services" / "4-ai-service"
OBSERVABILITY_DB = AI_SERVICE_DIR / "data" / "ai_observability.db"
POSTERS_DIR = AI_SERVICE_DIR / "data" / "posters"

if str(AI_SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(AI_SERVICE_DIR))

load_dotenv(AI_SERVICE_DIR / ".env")
load_dotenv(REPO_ROOT / ".env")

GATEWAY_URL = "http://127.0.0.1:5000"
IDENTITY_URL = "http://127.0.0.1:5001"
AI_URL = "http://127.0.0.1:5004"

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

DRAFT_4_STAGE_TOOLS = [
    "mcp_get_admin_or_low_occupancy_context",
    "mcp_enrich_marketing_context",
    "mcp_generate_campaign_content",
    "mcp_render_campaign_poster_png",
]

EXPECTED_STATIC_LABELS_NO_PICKLEBALL = {
    # Kích cầu (5)
    "Giờ vàng giảm 30%",
    "Kích cầu sân ít người đặt",
    "Ưu đãi sân buổi tối",
    "Thể thao sáng sớm",
    "Flash Sale khung giờ trống",
    # Khách hàng (6)
    "Ưu đãi học sinh, sinh viên",
    "Đặt sân theo nhóm",
    "Chào mừng khách hàng mới",
    "Tri ân khách hàng thân thiết",
    "Thu hút khách hàng lâu ngày chưa quay lại",
    "Giải thể thao doanh nghiệp",
    # Sự kiện & Giải đấu (7)
    "Giáng sinh năng động",
    "Chào năm mới",
    "Tết thể thao",
    "Chào mừng ngày lễ",
    "Sinh nhật SPORTY",
    "Giải đấu thể thao phong trào",
    "Combo cuối tuần",
    # Môn thể thao cho 4 môn hiện có (4)
    "Ngày hội bóng đá",
    "Thử thách cầu lông",
    "Giải bóng rổ 3x3",
    "Giao lưu tennis",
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
        raise RuntimeError(f"Login failed for '{username}': HTTP {res.status_code} {res.text[:200]}")
    data = res.json()
    return {
        "token": data["token"],
        "user": data.get("user") or {},
        "headers": {"Authorization": f"Bearer {data['token']}"},
    }


def mssql_connect(db_name: str):
    server = os.getenv("DB_SERVER", "localhost").split("\\")[0]
    user = os.getenv("DB_USER", "sa")
    password = os.getenv("DB_PASSWORD", "123456")
    port = int(os.getenv("DB_PORT", "1433"))
    return pymssql.connect(
        server=server,
        user=user,
        password=password,
        database=db_name,
        port=port,
        charset="utf8",
        as_dict=True,
    )


def query_db(db_name: str, sql: str, params: Tuple[Any, ...] = ()) -> List[Dict[str, Any]]:
    conn = mssql_connect(db_name)
    try:
        with conn.cursor(as_dict=True) as cur:
            cur.execute(sql, params)
            return list(cur.fetchall() or [])
    finally:
        conn.close()


def _parse_hour(val: Any, default_hour: int = 8) -> int:
    if isinstance(val, (datetime.time, datetime.datetime)):
        return int(val.hour)
    m = re.match(r"^(\d{1,2})", str(val or "").strip())
    return max(0, min(23, int(m.group(1)))) if m else default_hour


def compute_ground_truth_db_facts(normalize_sport_fn) -> Dict[str, Any]:
    """Queries the 3 live MSSQL databases directly to establish ground-truth metrics."""
    identity_db = os.getenv("IDENTITY_DB_NAME", "sporty_identity_catalog_db")
    booking_db = os.getenv("BOOKING_DB_NAME", "sporty_booking_db")
    ai_db = os.getenv("AI_DB_NAME", "sporty_ai_db")

    branches = query_db(
        identity_db,
        "SELECT id, name, status FROM dbo.branches WHERE ISNULL(status, 'active') = %s ORDER BY id ASC",
        ("active",),
    )
    fields = query_db(
        identity_db,
        "SELECT id, branch_id, name, type, status FROM dbo.fields WHERE ISNULL(status, 'active') = %s ORDER BY id ASC",
        ("active",),
    )
    users = query_db(
        identity_db,
        "SELECT id FROM dbo.users WHERE role_id = %s AND ISNULL(is_locked, 0) = %s",
        (3, 0),
    )
    bookings = query_db(
        booking_db,
        """
        SELECT id, user_id, field_id, booking_date, start_time, end_time,
               ISNULL(total_hours, 1) AS total_hours,
               ISNULL(total_price, 0) AS total_price,
               status, booking_status
        FROM dbo.bookings
        WHERE ISNULL(LOWER(status), '') NOT IN ('cancelled', 'canceled')
          AND ISNULL(booking_status, N'') <> N'Đã huỷ'
        """,
    )
    campaigns = query_db(ai_db, "SELECT id, campaign_code, status, sync_status FROM dbo.MarketingCampaigns")

    branch_map = {int(b["id"]): str(b["name"]).strip() for b in branches}
    field_map: Dict[int, Dict[str, Any]] = {}
    catalog_sports: Set[str] = set()
    for f in fields:
        fid = int(f["id"])
        sp = normalize_sport_fn(f.get("type") or f.get("name"))
        if sp:
            catalog_sports.add(sp)
        field_map[fid] = {
            "id": fid,
            "branch_id": int(f["branch_id"]),
            "branch_name": branch_map.get(int(f["branch_id"]), ""),
            "sport_name": sp,
        }

    today = datetime.date.today()
    d_30_ago = today - datetime.timedelta(days=29)
    d_7_ago = today - datetime.timedelta(days=6)

    parsed_bks: List[Dict[str, Any]] = []
    for r in bookings:
        bdate = r["booking_date"]
        if isinstance(bdate, datetime.datetime):
            bdate = bdate.date()
        elif isinstance(bdate, str):
            bdate = datetime.date.fromisoformat(bdate[:10])
        sh = _parse_hour(r.get("start_time"), 18)
        eh = _parse_hour(r.get("end_time"), min(23, sh + max(1, int(r.get("total_hours") or 1))))
        if eh <= sh:
            eh = min(23, sh + max(1, int(r.get("total_hours") or 1)))
        fmeta = field_map.get(int(r["field_id"]))
        parsed_bks.append(
            {
                "id": int(r["id"]),
                "user_id": int(r.get("user_id") or 0),
                "field_id": int(r["field_id"]),
                "branch_id": fmeta["branch_id"] if fmeta else None,
                "sport_name": fmeta["sport_name"] if fmeta else None,
                "booking_date": bdate,
                "start_hour": sh,
                "end_hour": eh,
                "total_hours": max(1, int(r.get("total_hours") or (eh - sh) or 1)),
                "total_price": float(r.get("total_price") or 0.0),
            }
        )

    # Window occupancy lookup: (branch_id, sport_name, window) -> (booked_30d, cap_30d, pct_30d)
    occ_lookup: Dict[Tuple[int, str, str], Tuple[int, int, float]] = {}
    windows = [("08:00-11:00", 8, 11), ("11:00-14:00", 11, 14), ("14:00-17:00", 14, 17), ("18:00-22:00", 18, 22)]
    for bid in branch_map:
        for sp in catalog_sports:
            flist = [f for f in field_map.values() if f["branch_id"] == bid and f["sport_name"] == sp]
            if not flist:
                continue
            fids = {f["id"] for f in flist}
            for w_str, ws, we in windows:
                cap = len(flist) * (we - ws) * 30
                bk_hrs = 0
                for b in parsed_bks:
                    if b["field_id"] in fids and d_30_ago <= b["booking_date"] <= today:
                        bk_hrs += max(0, min(b["end_hour"], we) - max(b["start_hour"], ws))
                pct = round((bk_hrs / max(1, cap)) * 100.0, 1)
                occ_lookup[(bid, sp, w_str)] = (bk_hrs, cap, pct)

    # Sport booking counts
    sport_counts = {
        sp: sum(1 for b in parsed_bks if b["sport_name"] == sp)
        for sp in catalog_sports
    }

    # Customer segments
    reg_ids = {int(u["id"]) for u in users}
    by_user: Dict[int, List[Dict[str, Any]]] = {}
    for b in parsed_bks:
        if b["user_id"] > 0:
            by_user.setdefault(b["user_id"], []).append(b)
    unbooked_cnt = len(reg_ids - set(by_user.keys()))
    returning_cnt = sum(1 for bl in by_user.values() if len(bl) >= 2)
    dormant_cnt = sum(
        1 for bl in by_user.values() if (today - max(x["booking_date"] for x in bl)).days >= 14
    )

    last7_bks = [b for b in parsed_bks if d_7_ago <= b["booking_date"] <= today]
    month_bks = [b for b in parsed_bks if b["booking_date"].year == today.year and b["booking_date"].month == today.month]

    return {
        "today": today,
        "branch_map": branch_map,
        "catalog_sports": catalog_sports,
        "occ_lookup": occ_lookup,
        "sport_counts": sport_counts,
        "registered_customers_count": len(reg_ids),
        "unbooked_cnt": unbooked_cnt,
        "returning_cnt": returning_cnt,
        "dormant_cnt": dormant_cnt,
        "last7_bookings": len(last7_bks),
        "last7_revenue": round(sum(b["total_price"] for b in last7_bks), 2),
        "month_bookings": len(month_bks),
        "month_revenue": round(sum(b["total_price"] for b in month_bks), 2),
        "ai_campaigns_total": len(campaigns),
    }


def verify_draft_submission(
    admin_headers: Dict[str, str],
    suggestion: Dict[str, Any],
    label_tag: str,
    created_campaigns: List[str],
    created_posters: Set[str],
    created_traces: List[str],
) -> None:
    """Simulates Admin editing admin_idea_prompt and submitting POST /api/ai/marketing/campaigns/draft."""
    base_prompt = str(suggestion.get("prompt") or "").strip()
    assert len(base_prompt) >= 60, f"{label_tag}: suggestion prompt too short: {base_prompt}"

    for required_heading in (
        "Mục tiêu:",
        "Đối tượng khách hàng:",
        "Môn thể thao:",
        "Chi nhánh áp dụng:",
        "Thời gian áp dụng:",
        "Hình thức ưu đãi:",
    ):
        assert required_heading in base_prompt, f"{label_tag}: missing '{required_heading}' in prompt:\n{base_prompt}"

    edited_prompt = (
        f"{base_prompt}\n"
        "Chỉnh sửa của Admin: Ưu tiên truyền thông rõ quyền lợi check-in QR nhận nước uống tại quầy."
    )

    now_dt = datetime.datetime.now().replace(minute=0, second=0, microsecond=0)
    dur_days = max(2, int(suggestion.get("duration_days") or 3))
    end_dt = now_dt + datetime.timedelta(days=dur_days)

    payload = {
        "source_mode": "ADMIN_IDEA_COPILOT",
        "admin_idea_prompt": edited_prompt,
        "branch_id": int(suggestion.get("branch_id") or 1),
        "branch_name": str(suggestion.get("branch_name") or "SPORTY Quận 1"),
        "sport_types": ", ".join(suggestion.get("sport_types") or ["Bóng đá"]),
        "applicable_time_window": str(suggestion.get("applicable_time_window") or "08:00-11:00"),
        "start_at": now_dt.strftime("%Y-%m-%dT%H:%M:%S"),
        "end_at": end_dt.strftime("%Y-%m-%dT%H:%M:%S"),
        "discount_percent": int(suggestion.get("discount_percent") or 20),
        "bonus_perks": list(suggestion.get("bonus_perks") or ["Miễn phí nước uống"]),
        "target_placements": ["HOMEPAGE_BANNER", "COURT_GRID"],
        "poster_theme": str(suggestion.get("poster_theme") or "emerald_stadium"),
        "price_floor_pct": 60,
        "allow_floor_override": False,
    }

    t0 = time.perf_counter()
    r = requests.post(
        f"{GATEWAY_URL}/api/ai/marketing/campaigns/draft",
        headers=admin_headers,
        json=payload,
        timeout=75,
    )
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    log_step(
        f"E2E Draft [{label_tag}] POST /api/ai/marketing/campaigns/draft -> HTTP 200",
        r.status_code == 200,
        f"HTTP {r.status_code}, elapsed={elapsed_ms}ms, suggestion_id={suggestion.get('id')}",
    )

    body = r.json()
    camp = body.get("campaign") or {}
    camp_code = str(body.get("campaign_code") or camp.get("campaign_code") or "")
    voucher_code = str(camp.get("voucher_code") or "")
    poster_path = str(body.get("poster_image_path") or camp.get("poster_image_path") or "")
    trace_id = str(body.get("trace_id") or "")

    if camp_code:
        created_campaigns.append(camp_code)
    if poster_path:
        created_posters.add(poster_path.rsplit("/", 1)[-1])
    if trace_id:
        created_traces.append(trace_id)

    # Verify 4 MCP stages executed
    mcp_trace = body.get("mcp_stages_trace") or {}
    stages = mcp_trace.get("stages") or []
    stages_ok = (
        float(mcp_trace.get("stage1_ms") or 0) > 0
        and float(mcp_trace.get("stage2_ms") or 0) > 0
        and float(mcp_trace.get("stage3_ms") or 0) > 0
        and float(mcp_trace.get("stage4_ms") or 0) > 0
        and len(stages) == 4
        and [s.get("tool") for s in stages] == DRAFT_4_STAGE_TOOLS
        and all(s.get("jsonrpc") == "2.0" for s in stages)
    )
    log_step(
        f"E2E Draft [{label_tag}] Executed All 4 JSON-RPC 2.0 MCP Stages (1..4)",
        stages_ok,
        f"s1={mcp_trace.get('stage1_ms')}ms, s2={mcp_trace.get('stage2_ms')}ms, "
        f"s3={mcp_trace.get('stage3_ms')}ms, s4={mcp_trace.get('stage4_ms')}ms",
    )

    # Verify DRAFT & PENDING (strictly NOT auto-published!)
    status_val = str(body.get("status") or camp.get("status") or "").upper()
    sync_val = str(body.get("sync_status") or camp.get("sync_status") or "").upper()
    guard_val = str(body.get("guardrail_status") or camp.get("guardrail_status") or "").upper()
    ragas_val = float(body.get("ragas_faithfulness") or camp.get("ragas_faithfulness") or 0.0)

    booking_db = os.getenv("BOOKING_DB_NAME", "sporty_booking_db")
    promo_rows = query_db(
        booking_db,
        "SELECT id FROM dbo.promotions WHERE code = %s OR voucher_code = %s OR campaign_code = %s",
        (voucher_code, voucher_code, camp_code),
    )

    not_published_ok = (
        status_val == "DRAFT"
        and sync_val == "PENDING"
        and guard_val == "PASS"
        and ragas_val >= 0.85
        and len(promo_rows) == 0
    )
    log_step(
        f"E2E Draft [{label_tag}] Stays DRAFT / PENDING (NOT Auto-Published to Booking DB)",
        not_published_ok,
        f"code={camp_code}, voucher={voucher_code}, status={status_val}, sync={sync_val}, "
        f"guardrail={guard_val}, ragas={ragas_val}, booking_promotions_rows={len(promo_rows)}",
    )

    # Verify PUBLIC GET /api/ai/marketing/posters/<file>.png via Gateway without auth
    poster_url = f"{GATEWAY_URL}{poster_path}" if poster_path.startswith("/") else f"{GATEWAY_URL}/{poster_path}"
    r_png = requests.get(poster_url, timeout=15)
    png_bytes = r_png.content
    png_ok = (
        r_png.status_code == 200
        and "image/png" in str(r_png.headers.get("content-type", "")).lower()
        and png_bytes.startswith(PNG_MAGIC)
        and len(png_bytes) > 10000
    )
    log_step(
        f"E2E Draft [{label_tag}] PUBLIC GET {poster_path} -> Valid PNG (> 10KB)",
        png_ok,
        f"HTTP {r_png.status_code}, content-type={r_png.headers.get('content-type')}, bytes={len(png_bytes):,}",
    )


def run_quick_suggestions_e2e_suite() -> None:
    log_section("SPORTY QUICK SUGGESTIONS ('GỢI Ý NHANH') — END-TO-END QA & DATA AUDIT SUITE")
    t_suite_start = time.perf_counter()

    from app.demand_forecasting.models_trainer import models_trainer
    from app.extensions.quick_suggestions_engine import (
        apply_refresh_rotation,
        build_static_templates,
        normalize_sport_name,
        quick_suggestions_engine,
    )

    admin_auth = login("admin", "123456")
    staff_auth = login("staff", "123456")
    user_auth = login("user", "123456")
    invalid_headers = {"Authorization": "Bearer invalid.jwt.quick.suggestions"}

    log_step(
        "Setup 0.1 Auth Login (Admin=1, Staff=2, User=3)",
        admin_auth["user"].get("role_id") == 1
        and staff_auth["user"].get("role_id") == 2
        and user_auth["user"].get("role_id") == 3,
        f"admin_id={admin_auth['user'].get('id')}, staff_id={staff_auth['user'].get('id')}, user_id={user_auth['user'].get('id')}",
    )

    created_campaigns: List[str] = []
    created_posters: Set[str] = set()
    created_traces: List[str] = []

    try:
        # =====================================================================
        # SECTION 1: RBAC GUARD ON GATEWAY (:5000) AND AI SERVICE (:5004)
        # =====================================================================
        log_section("SECTION 1: RBAC Guard on GET /api/ai/marketing/quick-suggestions (:5000 & :5004)")

        common_unauthorized_cases = [
            ("unauth", {}),
            ("invalid_jwt", invalid_headers),
            ("user_role3", user_auth["headers"]),
            ("user_role3_spoofed_admin", {**user_auth["headers"], "x-user-role": "admin"}),
            ("staff_role2", staff_auth["headers"]),
            ("staff_role2_spoofed_admin", {**staff_auth["headers"], "x-user-role": "admin"}),
        ]

        rbac_failures: List[str] = []
        for base_label, base_url in (("gateway_5000", GATEWAY_URL), ("ai_service_5004", AI_URL)):
            for case_name, hdrs in common_unauthorized_cases:
                r = requests.get(f"{base_url}/api/ai/marketing/quick-suggestions", headers=hdrs, timeout=10)
                if r.status_code not in (401, 403):
                    rbac_failures.append(f"{base_label}:{case_name} -> HTTP {r.status_code}")

        # External perimeter Gateway (:5000) must also block x-user-role spoofing when no JWT is sent
        r_gw_spoof = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions",
            headers={"x-user-role": "admin", "x-user-id": "1"},
            timeout=10,
        )
        if r_gw_spoof.status_code not in (401, 403):
            rbac_failures.append(f"gateway_5000:spoofed_header_no_jwt -> HTTP {r_gw_spoof.status_code}")

        log_step(
            "1.1 Reject Unauth / Invalid / User / Staff / Gateway Header-Spoofing on :5000 & :5004",
            len(rbac_failures) == 0,
            f"checked={len(common_unauthorized_cases) * 2 + 1} negative requests, failures={rbac_failures}",
        )

        t_gw = time.perf_counter()
        r_gw = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions",
            headers=admin_auth["headers"],
            timeout=15,
        )
        gw_ms = round((time.perf_counter() - t_gw) * 1000.0, 1)

        t_ai = time.perf_counter()
        r_ai = requests.get(
            f"{AI_URL}/api/ai/marketing/quick-suggestions",
            headers=admin_auth["headers"],
            timeout=15,
        )
        ai_ms = round((time.perf_counter() - t_ai) * 1000.0, 1)

        log_step(
            "1.2 Admin JWT Returns HTTP 200 OK on Both Gateway (:5000) & AI Service (:5004)",
            r_gw.status_code == 200 and r_ai.status_code == 200,
            f"gateway={r_gw.status_code} ({gw_ms}ms), ai_direct={r_ai.status_code} ({ai_ms}ms)",
        )

        # Verify ML model caching in models_trainer.load_or_train()
        lin1, rf1 = models_trainer.load_or_train()
        t_cache0 = time.perf_counter()
        lin2, rf2 = models_trainer.load_or_train()
        cache_us = round((time.perf_counter() - t_cache0) * 1_000_000, 1)
        lin3, rf3 = models_trainer.load_or_train(force_reload=True)
        log_step(
            "1.3 DemandModelsTrainer.load_or_train() Caches Models in Memory & Supports force_reload",
            (lin1 is lin2) and (rf1 is rf2) and (rf3 is not None) and (rf3 is not rf1),
            f"cached_same_id={lin1 is lin2 and rf1 is rf2} ({cache_us}µs), force_reload_reloaded={rf3 is not rf1}",
        )

        # =====================================================================
        # SECTION 2: STATIC GROUPS (23 TEMPLATES) & SUPPORTED-SPORTS FILTERING
        # =====================================================================
        log_section("SECTION 2: All 4 Static Groups & Dynamic Supported-Sports Filtering")

        data_gw = r_gw.json()
        api_sports = data_gw.get("supported_sports") or []
        api_branches = data_gw.get("supported_branches") or []
        suggestions = data_gw.get("suggestions") or []

        # Cross-check against live Catalog Service (Port 5001 /api/fields & /api/branches)
        r_cat_fields = requests.get(f"{IDENTITY_URL}/api/fields", timeout=10)
        raw_cat_fields = r_cat_fields.json()
        if isinstance(raw_cat_fields, dict):
            raw_cat_fields = raw_cat_fields.get("data") or raw_cat_fields.get("fields") or []

        real_catalog_sports: Set[str] = set()
        for f in raw_cat_fields:
            if str(f.get("status") or "active").lower() == "active":
                norm_sp = normalize_sport_name(f.get("type") or f.get("sport_type") or f.get("name"))
                if norm_sp:
                    real_catalog_sports.add(norm_sp)

        log_step(
            "2.1 API supported_sports Matches Live Catalog Service (5001 /api/fields)",
            set(api_sports) == real_catalog_sports and "Pickleball" not in real_catalog_sports,
            f"api_sports={api_sports}, catalog_sports={sorted(real_catalog_sports)}",
        )

        static_items = [s for s in suggestions if not s.get("is_ai_suggested")]
        static_labels = {s.get("label") for s in static_items}
        has_pickleball_live = any(
            "pickleball" in str(s.get("label", "")).lower()
            or "Pickleball" in (s.get("sport_types") or [])
            for s in suggestions
        )

        log_step(
            "2.2 Static Library Includes All 22 Supported Templates & Excludes 'Ngày hội Pickleball'",
            static_labels == EXPECTED_STATIC_LABELS_NO_PICKLEBALL and not has_pickleball_live,
            f"static_count={len(static_items)}, pickleball_present={has_pickleball_live}",
        )

        # Verify all filter categories have >=1 item
        for tag in ("AI_SUGGESTED", "DEMAND_BOOST", "CUSTOMER", "EVENT", "TOURNAMENT"):
            tag_cnt = sum(1 for s in suggestions if tag in (s.get("filter_tags") or []))
            assert tag_cnt >= 1, f"Filter tag {tag} has 0 items"
        log_step(
            "2.3 All 5 Filter Tags (AI_SUGGESTED, DEMAND_BOOST, CUSTOMER, EVENT, TOURNAMENT) Populated",
            True,
            ", ".join(
                f"{t}={sum(1 for s in suggestions if t in (s.get('filter_tags') or []))}"
                for t in ("AI_SUGGESTED", "DEMAND_BOOST", "CUSTOMER", "EVENT", "TOURNAMENT")
            ),
        )

        # Unit/helper test: If Pickleball IS in supported_sports -> "Ngày hội Pickleball" appears (all 23 templates!)
        tpl_with_pickleball = build_static_templates(
            supported_sports=["Bóng đá", "Cầu lông", "Tennis", "Bóng rổ", "Pickleball"]
        )
        pb_labels = {t["label"] for t in tpl_with_pickleball}
        engine_with_pickleball = asyncio.run(
            quick_suggestions_engine.get_quick_suggestions(
                override_supported_sports=["Bóng đá", "Pickleball"]
            )
        )
        eng_pb_labels = {s["label"] for s in engine_with_pickleball["suggestions"]}

        log_step(
            "2.4 Unit/Engine Check: Adding 'Pickleball' Includes '🏓 Ngày hội Pickleball' & Filtering 'Tennis' Hides Tennis",
            len(tpl_with_pickleball) == 23
            and "Ngày hội Pickleball" in pb_labels
            and "Ngày hội Pickleball" in eng_pb_labels
            and "Giao lưu tennis" not in eng_pb_labels,
            f"with_5_sports={len(tpl_with_pickleball)} templates, subset_bongda_pickleball_has_pb={'Ngày hội Pickleball' in eng_pb_labels}, "
            f"subset_hides_tennis={'Giao lưu tennis' not in eng_pb_labels}",
        )

        # =====================================================================
        # SECTION 3: ZERO-HALLUCINATION DATA AUDIT & REFRESH_SEED ROTATION
        # =====================================================================
        log_section("SECTION 3: Zero-Hallucination Audit on 'AI đề xuất' & refresh_seed Rotation")

        truth = compute_ground_truth_db_facts(normalize_sport_name)
        ai_items = [s for s in suggestions if s.get("is_ai_suggested")]

        log_step(
            "3.1 Response data_connected == True, default_visible_count == 6, AI Suggestions >= 1",
            data_gw.get("data_connected") is True
            and data_gw.get("default_visible_count") == 6
            and len(ai_items) >= 1,
            f"data_connected={data_gw.get('data_connected')}, ai_items={len(ai_items)}, total={len(suggestions)}",
        )

        # Verify static items NEVER carry AI badges, metric_pills, or data_evidence
        fake_static_badges = [
            s["id"]
            for s in static_items
            if s.get("source") != "STATIC_TEMPLATE"
            or s.get("badge_text") is not None
            or s.get("metric_pill") is not None
            or s.get("data_evidence") is not None
            or "AI_SUGGESTED" in (s.get("filter_tags") or [])
        ]
        log_step(
            "3.2 Static Templates Carry Zero Fake 'AI đề xuất' Badges or Fabricated Metric Pills",
            len(fake_static_badges) == 0,
            f"checked_static={len(static_items)}, violations={fake_static_badges}",
        )

        # Audit every AI_SUGGESTED card against ground-truth MSSQL queries
        audit_errors: List[str] = []
        for card in ai_items:
            cid = str(card.get("id") or "")
            bid = card.get("branch_id")
            bname = str(card.get("branch_name") or "")
            sports = card.get("sport_types") or []
            disc = int(card.get("discount_percent") or 0)
            pill = str(card.get("metric_pill") or "")
            evid = str(card.get("data_evidence") or "")

            if card.get("source") != "DATA_DRIVEN" or card.get("badge_text") != "AI đề xuất":
                audit_errors.append(f"{cid}: invalid source/badge ({card.get('source')}, {card.get('badge_text')})")
            if "AI_SUGGESTED" not in (card.get("filter_tags") or []):
                audit_errors.append(f"{cid}: missing AI_SUGGESTED filter_tag")
            if not pill or not evid:
                audit_errors.append(f"{cid}: empty metric_pill or data_evidence")
            if bid not in truth["branch_map"] or truth["branch_map"][bid] != bname:
                audit_errors.append(f"{cid}: fabricated branch ({bid}, '{bname}') not in {truth['branch_map']}")
            if not sports or any(sp not in truth["catalog_sports"] for sp in sports):
                audit_errors.append(f"{cid}: unsupported sport in {sports}")
            if not (10 <= disc <= 40):
                audit_errors.append(f"{cid}: unsafe discount_percent={disc}")

            # Verify exact numbers per signal family
            if cid.startswith("ai_low_occ_"):
                win = card["applicable_time_window"]
                sp0 = sports[0]
                key = (int(bid), sp0, win)
                if key not in truth["occ_lookup"]:
                    audit_errors.append(f"{cid}: occupancy key {key} not found in DB")
                else:
                    bk_hrs, cap_hrs, pct = truth["occ_lookup"][key]
                    expected_ratio = f"{bk_hrs}/{cap_hrs}"
                    expected_pct = f"{pct:g}%"
                    if expected_ratio not in evid or expected_pct not in pill:
                        audit_errors.append(
                            f"{cid}: occupancy mismatch (expected {expected_ratio} & {expected_pct}, got pill='{pill}', evid='{evid}')"
                        )
            elif cid.startswith("ai_low_sport_"):
                sp0 = sports[0]
                real_cnt = truth["sport_counts"].get(sp0)
                min_cnt = min(truth["sport_counts"].values())
                if real_cnt != min_cnt or f"{real_cnt} đơn" not in pill:
                    audit_errors.append(
                        f"{cid}: low-sport count mismatch (real={real_cnt}, min={min_cnt}, pill='{pill}')"
                    )
            elif cid == "ai_cust_dormant_14d":
                if truth["dormant_cnt"] <= 0 or f"{truth['dormant_cnt']} khách" not in pill:
                    audit_errors.append(f"{cid}: dormant count mismatch (db={truth['dormant_cnt']}, pill='{pill}')")
            elif cid == "ai_cust_new_unbooked":
                expected_frac = f"{truth['unbooked_cnt']}/{truth['registered_customers_count']}"
                if truth["unbooked_cnt"] <= 0 or expected_frac not in pill:
                    audit_errors.append(f"{cid}: unbooked count mismatch (expected {expected_frac}, pill='{pill}')")
            elif cid == "ai_cust_returning_vip":
                if truth["returning_cnt"] <= 0 or f"{truth['returning_cnt']} khách" not in pill:
                    audit_errors.append(f"{cid}: returning count mismatch (db={truth['returning_cnt']}, pill='{pill}')")
            elif cid in ("ai_revenue_weekly_boost", "ai_revenue_momentum"):
                if f"7 ngày: {truth['last7_bookings']} đơn" not in pill:
                    audit_errors.append(f"{cid}: 7d bookings mismatch (db={truth['last7_bookings']}, pill='{pill}')")
                if cid == "ai_revenue_weekly_boost" and f"Tháng: {truth['month_bookings']} đơn" not in pill:
                    audit_errors.append(f"{cid}: month bookings mismatch (db={truth['month_bookings']}, pill='{pill}')")
            elif cid.startswith("ai_event_"):
                m_date = re.search(r"(\d{4}-\d{2}-\d{2})", evid)
                if not m_date:
                    audit_errors.append(f"{cid}: missing ISO event date in evidence='{evid}'")
                else:
                    ev_date = datetime.date.fromisoformat(m_date.group(1))
                    diff_days = (ev_date - truth["today"]).days
                    if not (0 <= diff_days <= 45):
                        audit_errors.append(f"{cid}: event date {ev_date} outside 0..45d from {truth['today']}")
                    if diff_days >= 2 and f"Còn {diff_days} ngày" not in pill:
                        audit_errors.append(f"{cid}: countdown mismatch (expected {diff_days}d, pill='{pill}')")

        log_step(
            "3.3 Cross-DB Ground-Truth Audit: Zero Fabricated Branches, Sports, Occupancy %, Customer Counts, or Revenue",
            len(audit_errors) == 0,
            f"audited_ai_cards={len(ai_items)}, audit_errors={audit_errors}",
        )

        # Verify refresh_seed & branch_id query parameters
        r_seed_a = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions",
            headers=admin_auth["headers"],
            params={"refresh_seed": "qa_seed_alpha_101"},
            timeout=15,
        )
        r_seed_b = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions",
            headers=admin_auth["headers"],
            params={"refresh_seed": "qa_seed_bravo_202"},
            timeout=15,
        )
        r_branch_2 = requests.get(
            f"{GATEWAY_URL}/api/ai/marketing/quick-suggestions",
            headers=admin_auth["headers"],
            params={"branch_id": 2},
            timeout=15,
        )

        sugg_a = r_seed_a.json().get("suggestions") or []
        sugg_b = r_seed_b.json().get("suggestions") or []
        sugg_b2 = r_branch_2.json().get("suggestions") or []

        top6_default = [x["id"] for x in suggestions[:6]]
        top6_a = [x["id"] for x in sugg_a[:6]]
        top6_b = [x["id"] for x in sugg_b[:6]]
        all_b2_match = all(int(x.get("branch_id") or 0) == 2 for x in sugg_b2)

        # Also check deterministic pure helper rotation across 4 seeds
        distinct_top6 = {
            tuple(x["id"] for x in apply_refresh_rotation(suggestions, f"seed_{i}")[:6])
            for i in range(1, 6)
        }

        log_step(
            "3.4 refresh_seed Rotates Top-6 Suggestions Cleanly & branch_id Scopes Target Branch",
            r_seed_a.status_code == 200
            and r_seed_b.status_code == 200
            and r_branch_2.status_code == 200
            and len(sugg_a) == len(suggestions)
            and len(sugg_b) == len(suggestions)
            and (top6_a != top6_default or top6_b != top6_default)
            and top6_a != top6_b
            and len(distinct_top6) >= 3
            and all_b2_match,
            f"top6_a!=top6_b={top6_a != top6_b}, distinct_top6_across_5_seeds={len(distinct_top6)}, branch2_all_scoped={all_b2_match}",
        )

        # =====================================================================
        # SECTION 4: FULL E2E CO-PILOT DRAFT WORKFLOW (AI SUGGESTION + STATIC)
        # =====================================================================
        log_section("SECTION 4: Full E2E Co-Pilot Workflow (Edit Prompt -> Draft -> 4 MCP Stages -> PNG -> Stay DRAFT)")

        chosen_ai = ai_items[0]
        chosen_static = next(
            (s for s in static_items if s.get("category") in ("CUSTOMER", "EVENT", "TOURNAMENT")),
            static_items[0],
        )

        verify_draft_submission(
            admin_headers=admin_auth["headers"],
            suggestion=chosen_ai,
            label_tag=f"AI_SUGGESTED:{chosen_ai['id']}",
            created_campaigns=created_campaigns,
            created_posters=created_posters,
            created_traces=created_traces,
        )

        verify_draft_submission(
            admin_headers=admin_auth["headers"],
            suggestion=chosen_static,
            label_tag=f"STATIC_TEMPLATE:{chosen_static['id']}",
            created_campaigns=created_campaigns,
            created_posters=created_posters,
            created_traces=created_traces,
        )

    finally:
        # =====================================================================
        # SECTION 5: CLEANUP TEMPORARY QA CAMPAIGNS, TRACES & POSTER PNGs
        # =====================================================================
        log_section("SECTION 5 (CLEANUP): Removing Temporary QA Draft Campaigns, Traces & Posters")

        ai_db = os.getenv("AI_DB_NAME", "sporty_ai_db")
        for ccode in created_campaigns:
            try:
                r_del = requests.delete(
                    f"{GATEWAY_URL}/api/ai/marketing/campaigns/{ccode}",
                    headers=admin_auth["headers"],
                    timeout=10,
                )
                left_rows = query_db(
                    ai_db,
                    "SELECT COUNT(*) AS cnt FROM dbo.MarketingCampaigns WHERE campaign_code = %s",
                    (ccode,),
                )
                left_cnt = int(left_rows[0]["cnt"]) if left_rows else 0
                log_step(
                    f"Cleanup 5.1 Deleted QA Draft Campaign {ccode} from MSSQL sporty_ai_db",
                    r_del.status_code == 200 and left_cnt == 0,
                    f"HTTP {r_del.status_code}, remaining_rows={left_cnt}",
                )
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] Cleanup warning for {ccode}: {exc}{C.RESET}")

        if created_campaigns or created_traces:
            try:
                sconn = sqlite3.connect(str(OBSERVABILITY_DB), timeout=5.0)
                try:
                    for ccode in created_campaigns:
                        sconn.execute("DELETE FROM ai_marketing_active_learning WHERE campaign_code = ?", (ccode,))
                    for tid in created_traces:
                        sconn.execute("DELETE FROM ai_execution_traces WHERE trace_id = ?", (tid,))
                    sconn.commit()
                finally:
                    sconn.close()
                log_step(
                    "Cleanup 5.2 Removed Temporary QA Trace Rows from ai_observability.db",
                    True,
                    f"traces={len(created_traces)}",
                )
            except Exception as exc:
                print(f" {C.YELLOW}[WARN] SQLite cleanup warning: {exc}{C.RESET}")

        removed_png = 0
        for fname in created_posters:
            fpath = POSTERS_DIR / fname
            if fpath.is_file():
                try:
                    fpath.unlink()
                    removed_png += 1
                except Exception:
                    pass
        if created_posters:
            log_step(
                "Cleanup 5.3 Removed Temporary QA Poster .PNG Files",
                True,
                f"removed={removed_png}/{len(created_posters)}",
            )

    total_sec = round(time.perf_counter() - t_suite_start, 2)
    print(f"\n{C.BOLD}{C.GREEN}{'=' * 84}{C.RESET}")
    print(f"{C.BOLD}{C.GREEN}ALL QUICK SUGGESTIONS E2E & DATA-INTEGRITY CHECKS PASSED 100%! (Total: {total_sec}s){C.RESET}")
    print(f"{C.BOLD}{C.GREEN}{'=' * 84}{C.RESET}\n")


if __name__ == "__main__":
    try:
        run_quick_suggestions_e2e_suite()
    except Exception as exc:
        print(f"\n{C.BOLD}{C.RED}QUICK SUGGESTIONS E2E SUITE FAILED: {exc}{C.RESET}")
        sys.exit(1)
