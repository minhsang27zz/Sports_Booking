"""
=============================================================================
SPORTY SYSTEM - END-TO-END ACCEPTANCE TEST SUITE: AI PRICING TO BOOKING
File: datasets-and-tests/test_e2e_ai_pricing_to_booking.py
Author: Antigravity QA Automation & End-to-End Verification Engineer

ALL 7 MANDATORY E2E FLOWS (STRICT ANCHOR PRICE & HARD GUARDRAILS 60%–110%):
- Flow 1: MCP Auto-Analyze -> Approve Proposal -> PricingLogs (APPROVED + SYNCED,
          synced_slots_count > 0) + RBAC 403 on non-admin + 2-booking-service
          Hard Guardrails rejection (HTTP 400 for >110% and <60%)
- Flow 2: Public GET /api/bookings/slot-prices (NO Auth Header) -> Field 7 (180k base):
          08:00 = 135,000đ (-25%), 18:00 = 198,000đ (+10%), Anchor price_per_hour
          in 1-identity-catalog-service Fields table remains UNCHANGED (180,000đ)
- Flow 3: Multi-Slot Hold (08:00 + 18:00 = 333,000đ) -> Pricing-Lock & In-Flight Hold
          Protection (remains 333,000đ even after ActiveSlotPrices revoke) + cleanup
- Flow 4: Co-Pilot Negotiation Hard Guardrail Clamping:
          "tăng giá gốc giờ vàng từ 10% lên 20%" -> clamped at +10%,
          guardrail_clamped == True, changed_slots_count == 0, revenue_delta == 0,
          version_created == False (NO duplicate v2), Vietnamese explanation
          ("Sàn 60% — Trần 110%" / "+10%" / "198.000đ")
- Flow 5: Customer Live Price Inquiry via /api/ai/chat -> Layer 7 Router routes to
          BOOKING_ACTION, SemanticCache is BYPASS, quotes exact live price
          135,000đ / 135.000đ (-25%) for 2026-11-26
- Flow 6: Revoke Dynamic Pricing (POST /api/ai/pricing/revoke) -> Public slot-prices
          falls back to catalog base price (isDynamicPrice: False, 180,000đ)
- Flow 7: Socket.io /socket.io connection & real-time 'pricing:updated' event
          reception via API Gateway Port 5000
=============================================================================
"""

import sys
import os
import json
import time
import queue
import threading
import subprocess
import requests

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

GATEWAY_URL = "http://127.0.0.1:5000"
CATALOG_URL = "http://127.0.0.1:5001"
BOOKING_URL = "http://127.0.0.1:5002"
AI_URL = "http://127.0.0.1:5004"

TEST_DATE = "2026-11-26"
FIELD_ID = 7  # Sân bóng đá Mini C (Anchor base price: 180,000đ)
ANCHOR_BASE_PRICE = 180000


class TestColors:
    HEADER = "\033[95m"
    BLUE = "\033[94m"
    GREEN = "\033[92m"
    YELLOW = "\033[93m"
    RED = "\033[91m"
    BOLD = "\033[1m"
    RESET = "\033[0m"


def log_section(title: str):
    print(f"\n{TestColors.BOLD}{TestColors.BLUE}{'=' * 78}{TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.BLUE}>>> {title}{TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.BLUE}{'=' * 78}{TestColors.RESET}")


def log_step(name: str, passed: bool, detail: str = ""):
    icon = f"{TestColors.GREEN}[PASS]{TestColors.RESET}" if passed else f"{TestColors.RED}[FAIL]{TestColors.RESET}"
    print(f" {icon} {TestColors.BOLD}{name}{TestColors.RESET} {detail}")
    if not passed:
        raise AssertionError(f"Step failed: {name} - {detail}")


def login(username: str = "admin", password: str = "123456") -> str:
    res = requests.post(
        f"{GATEWAY_URL}/api/auth/login",
        json={"username": username, "password": password},
        timeout=10,
    )
    if res.status_code != 200:
        raise RuntimeError(f"Login failed for {username}: {res.status_code} {res.text}")
    return res.json()["token"]


def _reader_thread(pipe, out_queue: queue.Queue):
    try:
        for line in iter(pipe.readline, ""):
            if not line:
                break
            out_queue.put(line.rstrip("\r\n"))
    finally:
        try:
            pipe.close()
        except Exception:
            pass


def run_e2e_suite():
    log_section("SPORTY E2E ACCEPTANCE TEST SUITE: AI PRICING TO BOOKING (7 FLOWS)")
    start_total = time.perf_counter()

    # -------------------------------------------------------------------------
    # SETUP: Authenticate Admin & Customer, Reset Clean Test State
    # -------------------------------------------------------------------------
    print(f"{TestColors.YELLOW}[Setup] Authenticating test personas (Admin & Customer)...{TestColors.RESET}")
    admin_token = login("admin", "123456")
    user_token = login("user", "123456")
    admin_headers = {"Authorization": f"Bearer {admin_token}"}
    user_headers = {"Authorization": f"Bearer {user_token}"}
    log_step("Setup 0.1 Auth Login (Admin & User)", True, "Admin JWT & User JWT issued via Gateway Port 5000")

    # Ensure strict [60%, 110%] policy config & revoke any stale test slot prices
    try:
        requests.post(
            f"{GATEWAY_URL}/api/ai/pricing/policy-config",
            headers=admin_headers,
            json={
                "min_guardrail_pct": 0.60,
                "max_guardrail_pct": 1.10,
                "rules_config": {},
                "slot_overrides": {},
            },
            timeout=10,
        )
    except Exception:
        pass
    requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/revoke",
        headers=admin_headers,
        json={"booking_date": TEST_DATE},
        timeout=10,
    )

    # Confirm Anchor Base Price in 1-identity-catalog-service starts at 180,000đ
    r_cat_init = requests.get(f"{CATALOG_URL}/api/fields/{FIELD_ID}", timeout=10)
    init_anchor = r_cat_init.json().get("data", {}).get("price_per_hour")
    log_step(
        "Setup 0.2 Verify Initial Anchor Base Price (Field 7)",
        r_cat_init.status_code == 200 and init_anchor == ANCHOR_BASE_PRICE,
        f"1-identity-catalog-service Field {FIELD_ID} price_per_hour = {init_anchor}đ",
    )

    # -------------------------------------------------------------------------
    # FLOW 1: MCP AUTO-ANALYZE -> APPROVE -> PRICINGLOGS + RBAC 403 + GUARDRAIL 400
    # -------------------------------------------------------------------------
    log_section("FLOW 1: MCP Auto-Analyze -> Approve -> PricingLogs + RBAC 403 + Guardrails 400")

    # 1.1 RBAC Enforcement: Non-admin & unauthenticated requests get HTTP 403
    r_approve_noauth = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/approve",
        json={"proposal_id": "P_TEST_RBAC"},
        timeout=10,
    )
    r_approve_user = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/approve",
        headers=user_headers,
        json={"proposal_id": "P_TEST_RBAC"},
        timeout=10,
    )
    r_revoke_user = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/revoke",
        headers=user_headers,
        json={"booking_date": TEST_DATE},
        timeout=10,
    )
    r_neg_user = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing-proposals/P_TEST_RBAC/negotiate",
        headers=user_headers,
        json={"message": "test rbac"},
        timeout=10,
    )
    rbac_ok = (
        r_approve_noauth.status_code == 403
        and r_approve_user.status_code == 403
        and r_revoke_user.status_code == 403
        and r_neg_user.status_code == 403
    )
    log_step(
        "Flow 1.1 RBAC 403 Enforcement (Non-Admin & Unauthenticated)",
        rbac_ok,
        f"NoAuthApprove={r_approve_noauth.status_code}, UserApprove={r_approve_user.status_code}, "
        f"UserRevoke={r_revoke_user.status_code}, UserNegotiate={r_neg_user.status_code}",
    )

    # 1.2 Hard Guardrails Rejection on 2-booking-service (>110% and <60% MUST return HTTP 400)
    oob_high_payload = {
        "proposalCode": "PROP_OOB_HIGH_TEST",
        "versionTag": "v1",
        "approvedBy": "qa_guardrail_test",
        "bookingDate": TEST_DATE,
        "branchId": 2,
        "minGuardrailPct": 60,
        "maxGuardrailPct": 120,  # Attempt bypass -> MUST STILL BE REJECTED!
        "items": [
            {
                "fieldId": FIELD_ID,
                "branchId": 2,
                "bookingDate": TEST_DATE,
                "startTime": "18:00",
                "endTime": "19:00",
                "basePrice": ANCHOR_BASE_PRICE,
                "effectivePrice": 216000,  # +20% (120% > 110% hard ceiling)
                "changePercent": 20.0,
                "ruleCode": "RULE_2_PEAK_HOUR",
                "ruleName": "Out-of-bounds +20% test",
            }
        ],
    }
    r_oob_high = requests.post(
        f"{BOOKING_URL}/api/bookings/internal/slot-prices/sync",
        json=oob_high_payload,
        timeout=10,
    )
    log_step(
        "Flow 1.2a 2-Booking-Service Hard Guardrail Rejects >110% (HTTP 400)",
        r_oob_high.status_code == 400,
        f"effectivePrice=216,000đ (120% of 180k) -> HTTP {r_oob_high.status_code}",
    )

    oob_low_payload = {
        "proposalCode": "PROP_OOB_LOW_TEST",
        "versionTag": "v1",
        "approvedBy": "qa_guardrail_test",
        "bookingDate": TEST_DATE,
        "branchId": 2,
        "minGuardrailPct": 50,  # Attempt bypass -> MUST STILL BE REJECTED!
        "maxGuardrailPct": 110,
        "items": [
            {
                "fieldId": FIELD_ID,
                "branchId": 2,
                "bookingDate": TEST_DATE,
                "startTime": "08:00",
                "endTime": "09:00",
                "basePrice": ANCHOR_BASE_PRICE,
                "effectivePrice": 90000,  # -50% (50% < 60% hard floor)
                "changePercent": -50.0,
                "ruleCode": "RULE_4_LOW_OCCUPANCY",
                "ruleName": "Out-of-bounds -50% test",
            }
        ],
    }
    r_oob_low = requests.post(
        f"{BOOKING_URL}/api/bookings/internal/slot-prices/sync",
        json=oob_low_payload,
        timeout=10,
    )
    log_step(
        "Flow 1.2b 2-Booking-Service Hard Guardrail Rejects <60% (HTTP 400)",
        r_oob_low.status_code == 400,
        f"effectivePrice=90,000đ (50% of 180k) -> HTTP {r_oob_low.status_code}",
    )

    # 1.3 MCP auto-analyze via API Gateway Port 5000 (Admin JWT)
    r_auto = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing-proposals/auto-analyze",
        headers=admin_headers,
        json={"target_date": TEST_DATE, "force_new": True},
        timeout=30,
    )
    log_step("Flow 1.3 MCP auto-analyze via Gateway", r_auto.status_code == 200, f"HTTP {r_auto.status_code}")
    auto_data = r_auto.json()
    proposal_id = auto_data.get("proposal_id")
    mcp_steps = auto_data.get("mcp_execution_steps", [])
    log_step(
        "Flow 1.4 Verify 4 MCP Read Tools Executed",
        bool(proposal_id) and len(mcp_steps) == 4,
        f"proposal_id={proposal_id}, tools={[s.get('tool_name') for s in mcp_steps]}",
    )

    # 1.5 Approve proposal via API Gateway Port 5000 (Admin JWT)
    r_app = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/approve",
        headers=admin_headers,
        json={"proposal_id": proposal_id},
        timeout=20,
    )
    log_step("Flow 1.5 Approve Proposal via Gateway", r_app.status_code == 200, f"HTTP {r_app.status_code}")
    app_data = r_app.json()
    synced_count = int(app_data.get("synced_slots_count") or 0)
    approve_ok = (
        app_data.get("status") == "APPROVED"
        and app_data.get("sync_status") in ("SYNCED", "SYNCED_ALL_SERVICES")
        and synced_count > 0
    )
    log_step(
        "Flow 1.6 Verify Approval Response (APPROVED + SYNCED + synced_slots_count > 0)",
        approve_ok,
        f"status={app_data.get('status')}, sync_status={app_data.get('sync_status')}, synced_slots_count={synced_count}",
    )

    # 1.7 Verify PricingLogs in sporty_ai_db via Gateway
    r_logs = requests.get(f"{GATEWAY_URL}/api/ai/pricing/logs?limit=50", headers=admin_headers, timeout=10)
    log_step("Flow 1.7a Fetch PricingLogs via Gateway", r_logs.status_code == 200, f"HTTP {r_logs.status_code}")
    logs_data = r_logs.json().get("logs", [])
    matched_log = next(
        (
            l
            for l in logs_data
            if (l.get("proposal_code") == proposal_id or l.get("proposal_id") == proposal_id)
            and l.get("status") == "APPROVED"
            and l.get("sync_status") in ("SYNCED", "SYNCED_ALL_SERVICES")
            and int(l.get("synced_slots_count") or 0) > 0
        ),
        None,
    )
    log_step(
        "Flow 1.7b Verify PricingLogs Persisted (APPROVED + SYNCED + synced_slots_count > 0)",
        matched_log is not None,
        (
            f"proposal_code={matched_log.get('proposal_code')}, status={matched_log.get('status')}, "
            f"sync_status={matched_log.get('sync_status')}, synced_slots_count={matched_log.get('synced_slots_count')}"
            if matched_log
            else f"No matching log found for {proposal_id} in {len(logs_data)} rows"
        ),
    )

    # -------------------------------------------------------------------------
    # FLOW 2: PUBLIC GET /api/bookings/slot-prices (NO AUTH) & ANCHOR PROTECTION
    # -------------------------------------------------------------------------
    log_section("FLOW 2: Public GET /api/bookings/slot-prices & Anchor Base Price Protection")

    # 2.1 Call PUBLIC endpoint via Gateway Port 5000 WITHOUT Authorization header
    r_slots = requests.get(
        f"{GATEWAY_URL}/api/bookings/slot-prices?date={TEST_DATE}&fieldId={FIELD_ID}",
        timeout=10,
    )
    log_step(
        "Flow 2.1 Public GET /api/bookings/slot-prices (No Authorization Header)",
        r_slots.status_code == 200,
        f"HTTP {r_slots.status_code}",
    )
    slots = r_slots.json().get("slots", [])

    slot_8 = next((s for s in slots if s.get("startTime") in ("08:00", "8:00", "08:00:00")), None)
    slot_18 = next((s for s in slots if s.get("startTime") in ("18:00", "18:00:00")), None)

    offpeak_ok = (
        slot_8 is not None
        and float(slot_8.get("basePrice", 0)) == ANCHOR_BASE_PRICE
        and float(slot_8.get("effectivePrice", 0)) == 135000
        and float(slot_8.get("changePercent", 0)) == -25
        and slot_8.get("isDynamicPrice") is True
    )
    log_step(
        "Flow 2.2 Verify Off-Peak 08:00 = 135,000đ (-25%)",
        offpeak_ok,
        f"base={slot_8.get('basePrice') if slot_8 else None}, effective={slot_8.get('effectivePrice') if slot_8 else None}, "
        f"change={slot_8.get('changePercent') if slot_8 else None}%, isDynamic={slot_8.get('isDynamicPrice') if slot_8 else None}",
    )

    peak_ok = (
        slot_18 is not None
        and float(slot_18.get("basePrice", 0)) == ANCHOR_BASE_PRICE
        and float(slot_18.get("effectivePrice", 0)) == 198000
        and float(slot_18.get("changePercent", 0)) == 10
        and slot_18.get("isDynamicPrice") is True
    )
    log_step(
        "Flow 2.3 Verify Peak 18:00 = 198,000đ (+10%)",
        peak_ok,
        f"base={slot_18.get('basePrice') if slot_18 else None}, effective={slot_18.get('effectivePrice') if slot_18 else None}, "
        f"change={slot_18.get('changePercent') if slot_18 else None}%, isDynamic={slot_18.get('isDynamicPrice') if slot_18 else None}",
    )

    # 2.4 Verify Anchor Base Price in 1-identity-catalog-service (Port 5001) remains UNCHANGED
    r_cat = requests.get(f"{CATALOG_URL}/api/fields/{FIELD_ID}", timeout=10)
    anchor_after = r_cat.json().get("data", {}).get("price_per_hour")
    log_step(
        "Flow 2.4 Anchor price_per_hour in 1-identity-catalog-service UNCHANGED (180,000đ)",
        r_cat.status_code == 200 and anchor_after == ANCHOR_BASE_PRICE,
        f"Fields.price_per_hour = {anchor_after}đ",
    )

    # -------------------------------------------------------------------------
    # FLOW 3: MULTI-SLOT HOLD, PRICING-LOCK (333,000đ) & IN-FLIGHT PROTECTION
    # -------------------------------------------------------------------------
    log_section("FLOW 3: Multi-Slot Hold (333,000đ) & In-Flight Hold Protection")

    hold_token = None
    try:
        hold_payload = {
            "fieldId": FIELD_ID,
            "date": TEST_DATE,
            "slots": [
                {"startTime": "08:00", "endTime": "09:00"},
                {"startTime": "18:00", "endTime": "19:00"},
            ],
        }
        r_hold = requests.post(
            f"{GATEWAY_URL}/api/booking-holds/hold",
            headers=user_headers,
            json=hold_payload,
            timeout=10,
        )
        log_step("Flow 3.1 Create Multi-Slot Hold (08:00 + 18:00)", r_hold.status_code in (200, 201), f"HTTP {r_hold.status_code}")
        hold_data = r_hold.json()
        hold_token = hold_data.get("holdToken")
        locked_price = float(hold_data.get("lockedPrice") or 0)
        expected_sum = 135000 + 198000  # 333,000đ

        log_step(
            "Flow 3.2 Pricing-Lock Locks Exact Sum 333,000đ",
            bool(hold_token) and locked_price == expected_sum,
            f"holdToken={hold_token}, lockToken={hold_data.get('lockToken')}, lockedPrice={locked_price:,.0f}đ (expected 333,000đ)",
        )

        # In-flight Hold Protection: Revoke ActiveSlotPrices while hold is active!
        print(f" {TestColors.YELLOW}[Action] Revoking ActiveSlotPrices while hold {hold_token} is active...{TestColors.RESET}")
        r_rev_inflight = requests.post(
            f"{GATEWAY_URL}/api/ai/pricing/revoke",
            headers=admin_headers,
            json={"booking_date": TEST_DATE},
            timeout=10,
        )
        log_step("Flow 3.3 Revoke ActiveSlotPrices Mid-Hold", r_rev_inflight.status_code == 200, f"HTTP {r_rev_inflight.status_code}")

        # Verify public prices reverted to base 180,000đ
        r_pub_mid = requests.get(
            f"{GATEWAY_URL}/api/bookings/slot-prices?date={TEST_DATE}&fieldId={FIELD_ID}",
            timeout=10,
        ).json()
        s8_mid = next((s for s in r_pub_mid.get("slots", []) if s.get("startTime") in ("08:00", "8:00")), {})
        log_step(
            "Flow 3.4 Public Slot Prices Reverted to Base 180,000đ After Revoke",
            s8_mid.get("isDynamicPrice") is False and float(s8_mid.get("effectivePrice", 0)) == ANCHOR_BASE_PRICE,
            f"08:00 effectivePrice={s8_mid.get('effectivePrice')}đ, isDynamicPrice={s8_mid.get('isDynamicPrice')}",
        )

        # Verify in-flight hold STILL preserves 333,000đ
        r_verify = requests.get(
            f"{GATEWAY_URL}/api/booking-holds/verify?holdToken={hold_token}",
            timeout=10,
        )
        verify_data = r_verify.json()
        held_locked = float(verify_data.get("lockedPrice") or 0)
        log_step(
            "Flow 3.5 In-Flight Hold Protection: GET /api/booking-holds/verify STILL Returns 333,000đ",
            r_verify.status_code == 200 and verify_data.get("valid") is not False and held_locked == expected_sum,
            f"valid={verify_data.get('valid')}, lockedPrice={held_locked:,.0f}đ (SNAPSHOT PRESERVED!)",
        )
    finally:
        if hold_token:
            r_release = requests.post(
                f"{GATEWAY_URL}/api/booking-holds/release",
                json={"holdToken": hold_token},
                timeout=10,
            )
            log_step("Flow 3.6 Cleanup Test Hold", r_release.status_code == 200, f"Released holdToken={hold_token}")

    # -------------------------------------------------------------------------
    # FLOW 4: CO-PILOT NEGOTIATE HARD GUARDRAILS CLAMPING (NO DUPLICATE v2)
    # -------------------------------------------------------------------------
    log_section("FLOW 4: Co-Pilot Negotiate Hard Guardrails Clamp (+20% -> Clamped +10%, No v2)")

    r_auto2 = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing-proposals/auto-analyze",
        headers=admin_headers,
        json={"target_date": TEST_DATE, "force_new": True},
        timeout=30,
    )
    log_step("Flow 4.1 Create Clean Proposal v1 via auto-analyze", r_auto2.status_code == 200, f"HTTP {r_auto2.status_code}")
    p2_data = r_auto2.json()
    p2_id = p2_data["proposal_id"]

    exact_cmd = "tăng giá gốc giờ vàng từ 10% lên 20%"
    r_neg = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing-proposals/{p2_id}/negotiate",
        headers=admin_headers,
        json={"message": exact_cmd},
        timeout=20,
    )
    log_step("Flow 4.2 Send Exact Co-Pilot Command", r_neg.status_code == 200, f'Command="{exact_cmd}" -> HTTP {r_neg.status_code}')
    neg_data = r_neg.json()

    clamped_ok = neg_data.get("guardrail_clamped") is True
    zero_slots = neg_data.get("changed_slots_count") == 0
    zero_delta = float(neg_data.get("revenue_delta") or 0) == 0
    no_v2 = (
        neg_data.get("version_created") is False
        and (neg_data.get("version") == 1 or neg_data.get("current_version") == 1)
    )
    no_exec_override = neg_data.get("executive_override") is not True
    reply_text = str(neg_data.get("reply") or "")
    has_bounds_msg = ("Sàn 60%" in reply_text and "Trần 110%" in reply_text) or ("60%" in reply_text and "110%" in reply_text)
    has_cap_pct = "+10%" in reply_text or "10%" in reply_text
    has_cap_price = "198.000" in reply_text or "198,000" in reply_text

    log_step("Flow 4.3 guardrail_clamped == True & executive_override == False", clamped_ok and no_exec_override, f"guardrail_clamped={neg_data.get('guardrail_clamped')}, executive_override={neg_data.get('executive_override')}")
    log_step("Flow 4.4 changed_slots_count == 0 & revenue_delta == 0", zero_slots and zero_delta, f"changed_slots_count={neg_data.get('changed_slots_count')}, revenue_delta={neg_data.get('revenue_delta')}")
    log_step("Flow 4.5 version_created == False (NO Duplicate v2 Created)", no_v2, f"version_created={neg_data.get('version_created')}, version={neg_data.get('version')}, current_version={neg_data.get('current_version')}")
    log_step(
        "Flow 4.6 Vietnamese Reply Explains Sàn 60% — Trần 110% / +10% / 198.000đ",
        has_bounds_msg and has_cap_pct and has_cap_price,
        f"bounds={has_bounds_msg}, cap_pct={has_cap_pct}, cap_price={has_cap_price} | Preview: {reply_text[:150]}...",
    )

    # -------------------------------------------------------------------------
    # FLOW 5: CUSTOMER PRICE INQUIRY VIA /api/ai/chat (LAYER 7 ROUTER + CACHE BYPASS)
    # -------------------------------------------------------------------------
    log_section("FLOW 5: Customer Price Inquiry via /api/ai/chat (BOOKING_ACTION + BYPASS)")

    # Re-approve proposal p2 so live dynamic prices are active on 2026-11-26
    r_reapp = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/approve",
        headers=admin_headers,
        json={"proposal_id": p2_id},
        timeout=20,
    )
    log_step("Flow 5.1 Re-Approve Proposal for Live Chat Quote", r_reapp.status_code == 200, f"HTTP {r_reapp.status_code}")

    customer_question = f"Giá sân bóng đá Mini C lúc 8h sáng ngày {TEST_DATE} là bao nhiêu tiền?"
    chat_payload = {
        "message": customer_question,
        "session_id": f"qa_e2e_price_inquiry_{int(time.time())}",
    }
    r_chat = requests.post(
        f"{GATEWAY_URL}/api/ai/chat",
        headers=user_headers,
        json=chat_payload,
        timeout=25,
    )
    log_step("Flow 5.2 Call POST /api/ai/chat (User JWT)", r_chat.status_code == 200, f"HTTP {r_chat.status_code}")
    chat_data = r_chat.json()

    route_val = str(chat_data.get("route") or r_chat.headers.get("X-AI-Route") or "").upper()
    cache_status = str(chat_data.get("cache_status") or r_chat.headers.get("X-AI-Cache-Status") or "").upper()
    cache_hit = chat_data.get("cache_hit")
    chat_reply = str(chat_data.get("response") or chat_data.get("reply") or "")

    log_step(
        "Flow 5.3 Layer 7 Router == BOOKING_ACTION & SemanticCache == BYPASS",
        route_val == "BOOKING_ACTION" and cache_status == "BYPASS" and cache_hit is not True,
        f"route={route_val}, cache_status={cache_status}, cache_hit={cache_hit}",
    )

    has_live_price = "135,000" in chat_reply or "135.000" in chat_reply
    has_discount = "-25%" in chat_reply or "25%" in chat_reply
    has_date = TEST_DATE in chat_reply or "26/11/2026" in chat_reply
    log_step(
        "Flow 5.4 Quotes Exact Live Price 135,000đ / 135.000đ (-25%) for 2026-11-26",
        has_live_price and has_discount and has_date,
        f"price={has_live_price}, discount={has_discount}, date={has_date} | Reply: {chat_reply[:170]}...",
    )

    # -------------------------------------------------------------------------
    # FLOW 6: REVOKE DYNAMIC PRICING -> FALLBACK TO BASE PRICE
    # -------------------------------------------------------------------------
    log_section("FLOW 6: Revoke Dynamic Pricing -> Fallback to Base Price")

    r_rev6 = requests.post(
        f"{GATEWAY_URL}/api/ai/pricing/revoke",
        headers=admin_headers,
        json={"booking_date": TEST_DATE},
        timeout=10,
    )
    log_step("Flow 6.1 Call POST /api/ai/pricing/revoke", r_rev6.status_code == 200, f"HTTP {r_rev6.status_code}")

    r_slots_rev = requests.get(
        f"{GATEWAY_URL}/api/bookings/slot-prices?date={TEST_DATE}&fieldId={FIELD_ID}",
        timeout=10,
    )
    rev_slots = r_slots_rev.json().get("slots", [])
    all_reverted = (
        len(rev_slots) > 0
        and all(
            s.get("isDynamicPrice") is False and float(s.get("effectivePrice", 0)) == ANCHOR_BASE_PRICE
            for s in rev_slots
        )
    )
    log_step(
        "Flow 6.2 Public GET /api/bookings/slot-prices Reverted to Base Price (isDynamicPrice: False)",
        all_reverted,
        f"Checked {len(rev_slots)} slots for Field {FIELD_ID}: all isDynamicPrice=False & effectivePrice={ANCHOR_BASE_PRICE:,}đ",
    )

    # -------------------------------------------------------------------------
    # FLOW 7: SOCKET.IO /socket.io CONNECTION & REAL-TIME 'pricing:updated' EVENT
    # -------------------------------------------------------------------------
    log_section("FLOW 7: Socket.io /socket.io Real-Time 'pricing:updated' via Gateway Port 5000")

    node_socket_script = """
    const { io } = require('./frontend/node_modules/socket.io-client');
    const socket = io('http://127.0.0.1:5000', {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      reconnection: false,
      timeout: 5000
    });
    socket.on('connect', () => {
      console.log('SOCKET_CONNECTED:' + socket.id);
    });
    socket.on('pricing:updated', (payload) => {
      console.log('PRICING_UPDATED:' + JSON.stringify(payload || {}));
      socket.disconnect();
      process.exit(0);
    });
    socket.on('connect_error', (err) => {
      console.error('SOCKET_ERROR:' + err.message);
      process.exit(1);
    });
    setTimeout(() => {
      console.error('SOCKET_TIMEOUT');
      socket.disconnect();
      process.exit(2);
    }, 15000);
    """

    proc = subprocess.Popen(
        ["node", "-e", node_socket_script],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        cwd=os.getcwd(),
    )
    out_q: queue.Queue = queue.Queue()
    err_q: queue.Queue = queue.Queue()
    t_out = threading.Thread(target=_reader_thread, args=(proc.stdout, out_q), daemon=True)
    t_err = threading.Thread(target=_reader_thread, args=(proc.stderr, err_q), daemon=True)
    t_out.start()
    t_err.start()

    connected_id = None
    pricing_event_payload = None
    try:
        # Step 7.1 Wait for Socket.io connection via Gateway Port 5000
        deadline = time.time() + 8.0
        while time.time() < deadline:
            try:
                line = out_q.get(timeout=0.2)
                if line.startswith("SOCKET_CONNECTED:"):
                    connected_id = line.split(":", 1)[1].strip()
                    break
            except queue.Empty:
                if proc.poll() is not None:
                    break

        log_step(
            "Flow 7.1 Socket.io /socket.io Connected via Gateway Port 5000",
            bool(connected_id),
            f"socket.id={connected_id}" if connected_id else f"exit={proc.poll()}",
        )

        # Step 7.2 Trigger live sync (approve p2_id) to emit 'pricing:updated'
        r_trigger = requests.post(
            f"{GATEWAY_URL}/api/ai/pricing/approve",
            headers=admin_headers,
            json={"proposal_id": p2_id},
            timeout=20,
        )
        log_step("Flow 7.2 Trigger Live Sync for Socket Broadcast", r_trigger.status_code == 200, f"HTTP {r_trigger.status_code}")

        # Step 7.3 Wait for real-time 'pricing:updated' event
        deadline_evt = time.time() + 10.0
        while time.time() < deadline_evt:
            try:
                line = out_q.get(timeout=0.2)
                if line.startswith("PRICING_UPDATED:"):
                    raw_json = line.split(":", 1)[1]
                    pricing_event_payload = json.loads(raw_json)
                    break
            except queue.Empty:
                if proc.poll() is not None:
                    break

        event_ok = (
            isinstance(pricing_event_payload, dict)
            and pricing_event_payload.get("action") == "sync"
            and int(pricing_event_payload.get("updatedCount") or 0) > 0
        )
        log_step(
            "Flow 7.3 Real-Time 'pricing:updated' Event Received via Gateway",
            event_ok,
            f"payload={json.dumps(pricing_event_payload, ensure_ascii=False)}",
        )
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except Exception:
                proc.kill()
        # Final cleanup: revoke test dynamic prices so DB stays clean
        try:
            requests.post(
                f"{GATEWAY_URL}/api/ai/pricing/revoke",
                headers=admin_headers,
                json={"booking_date": TEST_DATE},
                timeout=10,
            )
        except Exception:
            pass

    # Final Anchor Base Price sanity verification
    r_cat_end = requests.get(f"{CATALOG_URL}/api/fields/{FIELD_ID}", timeout=10)
    final_anchor = r_cat_end.json().get("data", {}).get("price_per_hour")
    log_step(
        "Final Check: Anchor Base Price Intact Across Entire E2E Run",
        final_anchor == ANCHOR_BASE_PRICE,
        f"Field {FIELD_ID} price_per_hour = {final_anchor}đ (100% UNCHANGED)",
    )

    duration = round(time.perf_counter() - start_total, 2)
    print(f"\n{TestColors.BOLD}{TestColors.GREEN}{'=' * 78}{TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.GREEN}ALL 7 MANDATORY E2E FLOWS PASSED 100%! (Total Time: {duration}s){TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.GREEN}{'=' * 78}{TestColors.RESET}\n")


if __name__ == "__main__":
    try:
        run_e2e_suite()
    except Exception as e:
        print(f"\n{TestColors.BOLD}{TestColors.RED}E2E TEST FAILED: {e}{TestColors.RESET}")
        sys.exit(1)
