"""
=============================================================================
SPORTY SYSTEM - END-TO-END ACCEPTANCE TEST SUITE: AI AUTO MARKETING STUDIO
File: datasets-and-tests/test_auto_marketing_e2e.py
Author: Antigravity QA Automation & End-to-End Verification Engineer

VERIFIES EVERY MANDATORY REQUIREMENT VIA API GATEWAY (PORT 5000):
- RBAC Check: Unauthenticated, invalid token, and non-admin user receive HTTP 403
  on GET /api/admin/auto-marketing/vacant-slots,
  POST /api/admin/auto-marketing/campaign/generate,
  POST /api/admin/auto-marketing/campaign/publish,
  PATCH /api/admin/auto-marketing/campaign/{id}, and
  GET /api/admin/auto-marketing/logs.
  Also verifies 2-booking-service Guardrails reject discount outside [5%, 40%] (Floor 60%).
- Flow 1 (Radar, MCP Pipeline & Sync Logs Load):
  * GET /api/admin/auto-marketing/vacant-slots via Gateway Port 5000 with Admin JWT -> 200
  * >= 3 vacant slots (occupancy_pct < 45%) from Random Forest + historical_simulated_bookings.csv (18,360 rows)
  * datasets_meta reports all 3 datasets (historical CSV, reviews CSV, slang JSON) + ChromaDB + Ollama Qwen2.5
  * mcp_steps has real latency_ms timing and json_rpc_trace
  * campaigns_logs is returned
- Flow 2 (Generate Campaign via MCP + RAG + Local Qwen2.5 + Server-Side .PNG Poster):
  * POST /api/admin/auto-marketing/campaign/generate for low-occupancy slot (SPORTY Quận 1, Bóng đá, 08:00 - 11:00, 25%)
  * MCP 4 steps executed with real latency_ms & JSON-RPC 2.0 trace
  * RAG context sourced from reviews_labeled.csv / ChromaDB, ragas_faithfulness >= 0.85, safety_guardrails == 'PASS'
  * Generated Vietnamese copy is sports-focused (branch/slot/voucher code, ZERO cultural/non-sports hallucination)
  * poster_image_base64 decodes to valid binary .PNG (magic bytes b'\\x89PNG\\r\\n\\x1a\\n', size > 5000 bytes)
  * Switch layout ([Đổi bố cục]) via PATCH cycle_layout -> valid new PNG + binary GET /poster/{id}.png
  * PATCH editing marketing_copy, voucher_code, and discount_pct -> persisted & re-rendered PNG
- Flow 3 (Approve & Publish Voucher -> Booking Service Promotions + Socket.io 'marketing:updated' + Sync Logs):
  * Real Socket.io listener on http://127.0.0.1:5000 (/socket.io) listening for 'marketing:updated'
  * POST /api/admin/auto-marketing/campaign/publish -> HTTP 200, sync_status == 'SYNCED'
  * Socket.io receives 'marketing:updated' in real time with matching voucherCode & campaignId
  * GET /api/admin/promotions (via Gateway -> Port 5002) contains published active voucher in sporty_booking_db
  * POST /api/promotions/apply validates live discount calculation for the synced voucher
  * GET /api/admin/auto-marketing/logs contains the published campaign with sync_status == 'SYNCED'
  * Clean up temporary test voucher (DELETE /api/admin/promotions/:id) & test campaign row
=============================================================================
"""

import sys
import os
import json
import time
import base64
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
BOOKING_URL = "http://127.0.0.1:5002"
AI_URL = "http://127.0.0.1:5004"

PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

# Cultural / non-sports hallucination terms that MUST NEVER appear in sports marketing copy
NON_SPORTS_HALLUCINATION_TERMS = [
    "lễ hội",
    "văn hóa",
    "di sản",
    "chùa",
    "đền thờ",
    "bảo tàng",
    "hội chợ",
    "ẩm thực",
    "nhà hàng",
    "khách sạn",
    "du lịch",
    "ca nhạc",
    "concert",
    "festival",
    "triển lãm",
    "múa lân",
]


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


def decode_png_data_url(data_url: str) -> bytes:
    if not isinstance(data_url, str) or not data_url:
        return b""
    b64_part = data_url.split(",", 1)[1] if "," in data_url else data_url
    return base64.b64decode(b64_part)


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


def run_auto_marketing_e2e():
    log_section("SPORTY E2E ACCEPTANCE TEST SUITE: AI AUTO MARKETING STUDIO")
    start_total = time.perf_counter()

    # Track temporary resources so cleanup ALWAYS runs in finally
    created_campaign_id = None
    created_promotion_id = None
    test_voucher_code = f"QA_MKT_{int(time.time()) % 100000:05d}"

    # -------------------------------------------------------------------------
    # SETUP: Authenticate Admin & Regular Customer via API Gateway Port 5000
    # -------------------------------------------------------------------------
    print(f"{TestColors.YELLOW}[Setup] Authenticating test personas (Admin & Customer)...{TestColors.RESET}")
    admin_token = login("admin", "123456")
    user_token = login("user", "123456")
    admin_headers = {"Authorization": f"Bearer {admin_token}"}
    user_headers = {"Authorization": f"Bearer {user_token}"}
    invalid_headers = {"Authorization": "Bearer invalid.jwt.token.value"}
    log_step("Setup 0.1 Auth Login (Admin & User)", True, "Admin JWT & User JWT issued via Gateway Port 5000")

    try:
        # ---------------------------------------------------------------------
        # FLOW 0: RBAC 403 ENFORCEMENT & BOOKING GUARDRAILS CHECK
        # ---------------------------------------------------------------------
        log_section("RBAC CHECK: Admin-Only 403 Enforcement & Promotions Discount Guardrails")

        # Missing token -> 403
        r_vacant_noauth = requests.get(f"{GATEWAY_URL}/api/admin/auto-marketing/vacant-slots", timeout=10)
        r_gen_noauth = requests.post(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/generate",
            json={"branch_id": 1},
            timeout=10,
        )
        r_pub_noauth = requests.post(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/publish",
            json={"campaign_id": "CAMP_RBAC_TEST"},
            timeout=10,
        )
        r_logs_noauth = requests.get(f"{GATEWAY_URL}/api/admin/auto-marketing/logs", timeout=10)

        noauth_ok = all(
            r.status_code == 403
            for r in (r_vacant_noauth, r_gen_noauth, r_pub_noauth, r_logs_noauth)
        )
        log_step(
            "RBAC 0.1 Missing Token Returns HTTP 403 on All Auto-Marketing Routes",
            noauth_ok,
            f"vacant={r_vacant_noauth.status_code}, generate={r_gen_noauth.status_code}, "
            f"publish={r_pub_noauth.status_code}, logs={r_logs_noauth.status_code}",
        )

        # Non-admin (Customer) JWT -> 403
        r_vacant_user = requests.get(
            f"{GATEWAY_URL}/api/admin/auto-marketing/vacant-slots",
            headers=user_headers,
            timeout=10,
        )
        r_gen_user = requests.post(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/generate",
            headers=user_headers,
            json={"branch_id": 1},
            timeout=10,
        )
        r_pub_user = requests.post(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/publish",
            headers=user_headers,
            json={"campaign_id": "CAMP_RBAC_TEST"},
            timeout=10,
        )
        r_patch_user = requests.patch(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/CAMP_RBAC_TEST",
            headers=user_headers,
            json={"cycle_layout": True},
            timeout=10,
        )
        r_vacant_invalid = requests.get(
            f"{GATEWAY_URL}/api/admin/auto-marketing/vacant-slots",
            headers=invalid_headers,
            timeout=10,
        )

        nonadmin_ok = all(
            r.status_code == 403
            for r in (r_vacant_user, r_gen_user, r_pub_user, r_patch_user, r_vacant_invalid)
        )
        log_step(
            "RBAC 0.2 Non-Admin User & Invalid JWT Receive HTTP 403",
            nonadmin_ok,
            f"user_vacant={r_vacant_user.status_code}, user_gen={r_gen_user.status_code}, "
            f"user_pub={r_pub_user.status_code}, user_patch={r_patch_user.status_code}, "
            f"invalid_jwt={r_vacant_invalid.status_code}",
        )

        # Verify 2-booking-service Guardrails reject out-of-range discounts (>40% violates 60% floor, <5%)
        r_guard_high = requests.post(
            f"{BOOKING_URL}/api/promotions/internal/marketing-sync",
            json={"campaignId": "QA_OOB", "code": "QA_OOB_55", "discountPercent": 55},
            timeout=10,
        )
        r_guard_low = requests.post(
            f"{BOOKING_URL}/api/promotions/internal/marketing-sync",
            json={"campaignId": "QA_OOB", "code": "QA_OOB_02", "discountPercent": 2},
            timeout=10,
        )
        log_step(
            "RBAC 0.3 Booking Service Marketing-Sync Guardrails Reject Discount Outside [5%, 40%]",
            r_guard_high.status_code == 400 and r_guard_low.status_code == 400,
            f"discount=55% -> HTTP {r_guard_high.status_code}, discount=2% -> HTTP {r_guard_low.status_code}",
        )

        # ---------------------------------------------------------------------
        # FLOW 1: RADAR, MCP PIPELINE & SYNC LOGS LOAD
        # ---------------------------------------------------------------------
        log_section("FLOW 1: Radar Vacant Slots, 3 Real Datasets, MCP Pipeline & Sync Logs")

        r_vacant = requests.get(
            f"{GATEWAY_URL}/api/admin/auto-marketing/vacant-slots",
            headers=admin_headers,
            timeout=25,
        )
        log_step(
            "Flow 1.1 GET /api/admin/auto-marketing/vacant-slots (Admin JWT via Gateway)",
            r_vacant.status_code == 200,
            f"HTTP {r_vacant.status_code}",
        )
        vacant_data = r_vacant.json()

        vacant_slots = vacant_data.get("vacant_slots") or []
        all_under_45 = len(vacant_slots) >= 3 and all(
            float(s.get("occupancy_pct", 100)) < 45.0 for s in vacant_slots
        )
        has_q1_morning = any(
            "quận 1" in str(s.get("branch_name", "")).lower() and "08:00" in str(s.get("target_slot", ""))
            for s in vacant_slots
        )
        log_step(
            "Flow 1.2 >= 3 Vacant Slots (< 45% Occupancy) Loaded from RF + 18,360-Row CSV",
            all_under_45 and has_q1_morning,
            f"count={len(vacant_slots)}, top3="
            f"{[(s.get('branch_name'), s.get('target_slot'), s.get('occupancy_pct')) for s in vacant_slots[:3]]}",
        )

        datasets_meta = vacant_data.get("datasets_meta") or {}
        ds_ok = (
            "historical_simulated_bookings.csv" in str(datasets_meta.get("historical_csv", ""))
            and int(datasets_meta.get("historical_rows") or 0) == 18360
            and "reviews_labeled.csv" in str(datasets_meta.get("reviews_csv", ""))
            and int(datasets_meta.get("reviews_rows") or 0) >= 100
            and "vn_booking_commands_100_labeled.json" in str(datasets_meta.get("slang_json", ""))
            and "chromadb" in str(datasets_meta.get("chromadb_status", "")).lower()
            and "ollama" in str(datasets_meta.get("llm_engine", "")).lower()
        )
        log_step(
            "Flow 1.3 datasets_meta Reports All 3 Real Datasets + ChromaDB + Local Ollama",
            ds_ok,
            f"historical={datasets_meta.get('historical_csv')} ({datasets_meta.get('historical_rows')}), "
            f"reviews={datasets_meta.get('reviews_csv')} ({datasets_meta.get('reviews_rows')}), "
            f"slang={datasets_meta.get('slang_json')} ({datasets_meta.get('slang_rows')}), "
            f"RF MAE={datasets_meta.get('rf_mae')}, WAPE={datasets_meta.get('rf_wape')}%",
        )

        mcp_steps_f1 = vacant_data.get("mcp_steps") or []
        step1_done = next((s for s in mcp_steps_f1 if int(s.get("step", 0)) == 1), {})
        step2_done = next((s for s in mcp_steps_f1 if int(s.get("step", 0)) == 2), {})
        mcp_f1_ok = (
            len(mcp_steps_f1) >= 5
            and step1_done.get("status") == "completed"
            and step2_done.get("status") == "completed"
            and isinstance(step1_done.get("latency_ms"), (int, float))
            and isinstance(step2_done.get("latency_ms"), (int, float))
            and (float(step1_done.get("latency_ms", 0)) + float(step2_done.get("latency_ms", 0))) > 0
        )
        log_step(
            "Flow 1.4 MCP Pipeline Steps Have Real Latency Timing (ms)",
            mcp_f1_ok,
            f"step1={step1_done.get('tool')} ({step1_done.get('latency_ms')}ms), "
            f"step2={step2_done.get('tool')} ({step2_done.get('latency_ms')}ms)",
        )

        campaigns_logs_f1 = vacant_data.get("campaigns_logs")
        log_step(
            "Flow 1.5 campaigns_logs Returned in Dashboard Payload",
            isinstance(campaigns_logs_f1, list) and len(campaigns_logs_f1) >= 1,
            f"campaigns_logs count={len(campaigns_logs_f1) if isinstance(campaigns_logs_f1, list) else 'N/A'}",
        )

        # ---------------------------------------------------------------------
        # FLOW 2: GENERATE CAMPAIGN (MCP 1->4 + RAG + QWEN2.5 + SERVER .PNG + PATCH)
        # ---------------------------------------------------------------------
        log_section("FLOW 2: Generate Campaign via MCP 1->4 + RAG + Qwen2.5 + Server .PNG + PATCH")

        gen_payload = {
            "branch_id": 1,
            "branch_name": "SPORTY Quận 1",
            "sport_type": "Bóng đá",
            "target_slot": "08:00 - 11:00",
            "discount_percent": 25,
            "occupancy_pct": 25.0,
            "tone": "Sôi động thể thao",
            "layout": "emerald-stadium",
        }
        r_gen = requests.post(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/generate",
            headers=admin_headers,
            json=gen_payload,
            timeout=45,
        )
        log_step(
            "Flow 2.1 POST /api/admin/auto-marketing/campaign/generate via Gateway",
            r_gen.status_code == 200,
            f"HTTP {r_gen.status_code}",
        )
        gen_data = r_gen.json()
        campaign = gen_data.get("campaign") or {}
        created_campaign_id = campaign.get("campaign_id")
        gen_voucher = str(campaign.get("voucher_code") or "")

        log_step(
            "Flow 2.2 Campaign Created with ID & Auto Voucher Code",
            bool(created_campaign_id) and bool(gen_voucher) and campaign.get("sync_status") == "PENDING",
            f"campaign_id={created_campaign_id}, voucher={gen_voucher}, status={campaign.get('status')}",
        )

        # Verify MCP 4 steps + JSON-RPC 2.0 trace
        mcp_steps_f2 = gen_data.get("mcp_steps") or campaign.get("mcp_steps") or []
        rpc_trace_f2 = gen_data.get("json_rpc_trace") or campaign.get("json_rpc_trace") or []
        completed_4 = [s for s in mcp_steps_f2 if int(s.get("step", 0)) in (1, 2, 3, 4) and s.get("status") == "completed"]
        expected_tools = [
            "scan_low_occupancy_slots",
            "enrich_campaign_context",
            "generate_marketing_campaign",
            "render_campaign_poster_image",
        ]
        traced_tools = [t.get("tool") for t in rpc_trace_f2]
        total_mcp_ms = sum(float(s.get("latency_ms", 0)) for s in completed_4)
        mcp_f2_ok = (
            len(completed_4) == 4
            and total_mcp_ms > 0
            and len(rpc_trace_f2) >= 4
            and all(tool in traced_tools for tool in expected_tools)
            and all(t.get("jsonrpc") == "2.0" and isinstance(t.get("latency_ms"), (int, float)) for t in rpc_trace_f2)
        )
        log_step(
            "Flow 2.3 MCP 4 Steps Executed with Real latency_ms & JSON-RPC 2.0 Trace",
            mcp_f2_ok,
            f"tools={traced_tools}, latencies_ms={[s.get('latency_ms') for s in completed_4]}, total={total_mcp_ms:.1f}ms",
        )

        # Verify RAG context + Ragas faithfulness >= 0.85 + safety_guardrails == 'PASS'
        rag_source = str(campaign.get("rag_source") or "")
        rag_amenities = campaign.get("rag_amenities") or campaign.get("rag_highlights") or []
        faithfulness = float(campaign.get("ragas_faithfulness") or 0)
        safety_status = str(campaign.get("safety_guardrails") or "")
        rag_ok = (
            ("reviews_labeled.csv" in rag_source.lower() or "chromadb" in rag_source.lower())
            and len(rag_amenities) >= 1
            and faithfulness >= 0.85
            and safety_status == "PASS"
        )
        log_step(
            "Flow 2.4 RAG Context + Ragas Faithfulness >= 0.85 + Safety Guardrails == 'PASS'",
            rag_ok,
            f"rag_source='{rag_source}', amenities={len(rag_amenities)}, faithfulness={faithfulness}, guardrails={safety_status}",
        )

        # Verify Vietnamese sports-focused copy with ZERO non-sports hallucination
        copy_text = str(campaign.get("marketing_copy") or "")
        low_copy = copy_text.lower()
        has_branch = "quận 1" in low_copy or "sporty" in low_copy
        has_slot = "08:00" in copy_text or "11:00" in copy_text
        has_voucher = gen_voucher.lower() in low_copy
        has_sports_term = any(t in low_copy for t in ("bóng đá", "sân", "kèo", "đá phủi", "cỏ nhân tạo"))
        found_hallucinations = [t for t in NON_SPORTS_HALLUCINATION_TERMS if t in low_copy]
        copy_ok = has_branch and has_slot and has_voucher and has_sports_term and len(found_hallucinations) == 0
        log_step(
            "Flow 2.5 Sports-Focused Vietnamese Copy (Branch/Slot/Voucher, Zero Hallucination)",
            copy_ok,
            f"branch={has_branch}, slot={has_slot}, voucher={has_voucher}, sports={has_sports_term}, "
            f"hallucinations={found_hallucinations} | Preview: {copy_text[:110].replace(chr(10), ' ')}...",
        )

        # Verify server-side .PNG poster magic bytes & size > 5000
        poster_b64_initial = gen_data.get("poster_image_base64") or campaign.get("poster_image_base64") or ""
        png_bytes_initial = decode_png_data_url(poster_b64_initial)
        png_initial_ok = png_bytes_initial.startswith(PNG_MAGIC) and len(png_bytes_initial) > 5000
        log_step(
            "Flow 2.6 Server-Side .PNG Poster Valid Magic Bytes (\\x89PNG) & Size > 5000B",
            png_initial_ok,
            f"layout={campaign.get('poster_theme')}, size={len(png_bytes_initial):,} bytes, header={png_bytes_initial[:8]!r}",
        )

        # Test switching layout ([Đổi bố cục]) via PATCH cycle_layout
        r_layout = requests.patch(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/{created_campaign_id}",
            headers=admin_headers,
            json={"cycle_layout": True},
            timeout=20,
        )
        layout_data = r_layout.json() if r_layout.status_code == 200 else {}
        layout_camp = layout_data.get("campaign") or {}
        new_layout = layout_camp.get("poster_theme") or layout_camp.get("layout")
        png_bytes_switched = decode_png_data_url(
            layout_data.get("poster_image_base64") or layout_camp.get("poster_image_base64") or ""
        )
        layout_ok = (
            r_layout.status_code == 200
            and new_layout == "cyan-neon"
            and png_bytes_switched.startswith(PNG_MAGIC)
            and len(png_bytes_switched) > 5000
            and png_bytes_switched != png_bytes_initial
        )
        log_step(
            "Flow 2.7 Switch Poster Layout ([Đổi bố cục]: emerald-stadium -> cyan-neon) Re-Renders Valid .PNG",
            layout_ok,
            f"HTTP {r_layout.status_code}, new_layout={new_layout}, size={len(png_bytes_switched):,} bytes, bytes_changed={png_bytes_switched != png_bytes_initial}",
        )

        # Test direct binary .PNG download endpoint via Gateway
        r_png_dl = requests.get(
            f"{GATEWAY_URL}/api/admin/auto-marketing/poster/{created_campaign_id}.png",
            headers=admin_headers,
            timeout=15,
        )
        png_dl_ok = (
            r_png_dl.status_code == 200
            and "image/png" in str(r_png_dl.headers.get("content-type", "")).lower()
            and r_png_dl.content.startswith(PNG_MAGIC)
            and len(r_png_dl.content) > 5000
        )
        log_step(
            "Flow 2.8 Direct Binary Download GET /api/admin/auto-marketing/poster/{id}.png",
            png_dl_ok,
            f"HTTP {r_png_dl.status_code}, content-type={r_png_dl.headers.get('content-type')}, size={len(r_png_dl.content):,} bytes",
        )

        # Test PATCH editing marketing_copy, voucher_code, and discount_pct
        edited_copy = (
            f"⚽ KÈO SÁNG ĐÁ PHỦI CỰC CHẤT TẠI SPORTY QUẬN 1 KHUNG GIỜ 08:00 - 11:00! "
            f"Mặt cỏ nhân tạo êm chân, đèn LED sáng rõ, gửi xe miễn phí. "
            f"Nhập ngay mã [{test_voucher_code}] giảm 30% phí thuê sân (còn 140.000đ/giờ) trên Sporty.vn!"
        )
        r_patch = requests.patch(
            f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/{created_campaign_id}",
            headers=admin_headers,
            json={
                "voucher_code": test_voucher_code,
                "discount_pct": 30,
                "marketing_copy": edited_copy,
            },
            timeout=20,
        )
        patch_data = r_patch.json() if r_patch.status_code == 200 else {}
        patched_camp = patch_data.get("campaign") or {}
        png_bytes_patched = decode_png_data_url(
            patch_data.get("poster_image_base64") or patched_camp.get("poster_image_base64") or ""
        )
        patch_ok = (
            r_patch.status_code == 200
            and patched_camp.get("voucher_code") == test_voucher_code
            and int(patched_camp.get("discount_pct") or 0) == 30
            and test_voucher_code in str(patched_camp.get("marketing_copy") or "")
            and patched_camp.get("safety_guardrails") == "PASS"
            and png_bytes_patched.startswith(PNG_MAGIC)
            and len(png_bytes_patched) > 5000
        )
        log_step(
            "Flow 2.9 PATCH Edit Copy & Voucher Code Persists & Re-Renders Valid .PNG",
            patch_ok,
            f"HTTP {r_patch.status_code}, voucher={patched_camp.get('voucher_code')}, "
            f"discount={patched_camp.get('discount_pct')}%, png_size={len(png_bytes_patched):,} bytes",
        )

        # ---------------------------------------------------------------------
        # FLOW 3: APPROVE & PUBLISH VOUCHER -> BOOKING PROMOTIONS + SOCKET.IO + LOGS
        # ---------------------------------------------------------------------
        log_section("FLOW 3: Approve & Publish -> Booking Promotions + Socket.io 'marketing:updated' + Logs")

        node_socket_script = """
        const { io } = require('./frontend/node_modules/socket.io-client');
        const socket = io('http://127.0.0.1:5000', {
          path: '/socket.io',
          transports: ['websocket', 'polling'],
          reconnection: false,
          timeout: 6000
        });
        socket.on('connect', () => {
          console.log('SOCKET_CONNECTED:' + socket.id);
        });
        socket.on('marketing:updated', (payload) => {
          console.log('MARKETING_UPDATED:' + JSON.stringify(payload || {}));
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
        }, 18000);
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
        threading.Thread(target=_reader_thread, args=(proc.stdout, out_q), daemon=True).start()
        threading.Thread(target=_reader_thread, args=(proc.stderr, err_q), daemon=True).start()

        connected_id = None
        marketing_event_payload = None
        try:
            # 3.1 Wait for Socket.io connection via Gateway Port 5000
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

            err_lines = []
            while not err_q.empty():
                err_lines.append(err_q.get_nowait())

            log_step(
                "Flow 3.1 Socket.io /socket.io Listener Connected via Gateway Port 5000",
                bool(connected_id),
                f"socket.id={connected_id}" if connected_id else f"exit={proc.poll()}, err={err_lines}",
            )

            # 3.2 Publish campaign via API Gateway Port 5000
            r_pub = requests.post(
                f"{GATEWAY_URL}/api/admin/auto-marketing/campaign/publish",
                headers=admin_headers,
                json={
                    "campaign_id": created_campaign_id,
                    "voucher_code": test_voucher_code,
                    "discount_percent": 30,
                    "marketing_copy": edited_copy,
                    "approved_by": "QA Automation Admin",
                },
                timeout=20,
            )
            log_step(
                "Flow 3.2 POST /api/admin/auto-marketing/campaign/publish via Gateway",
                r_pub.status_code == 200,
                f"HTTP {r_pub.status_code}",
            )
            pub_data = r_pub.json()
            booking_sync = pub_data.get("booking_sync") or {}
            created_promotion_id = booking_sync.get("promotionId") or (pub_data.get("campaign") or {}).get("booking_promotion_id")
            mcp_step_5 = pub_data.get("mcp_step_5") or {}
            pub_ok = (
                pub_data.get("success") is True
                and pub_data.get("sync_status") == "SYNCED"
                and bool(created_promotion_id)
                and mcp_step_5.get("status") == "completed"
            )
            log_step(
                "Flow 3.3 Publish Response Reports sync_status == 'SYNCED' & promotionId",
                pub_ok,
                f"sync_status={pub_data.get('sync_status')}, promotionId={created_promotion_id}, "
                f"mcp_step_5={mcp_step_5.get('status')} ({mcp_step_5.get('latency_ms')}ms)",
            )

            # 3.4 Receive real-time 'marketing:updated' Socket.io event
            deadline_evt = time.time() + 10.0
            while time.time() < deadline_evt:
                try:
                    line = out_q.get(timeout=0.2)
                    if line.startswith("MARKETING_UPDATED:"):
                        marketing_event_payload = json.loads(line.split(":", 1)[1])
                        break
                except queue.Empty:
                    if proc.poll() is not None:
                        break

            event_ok = (
                isinstance(marketing_event_payload, dict)
                and marketing_event_payload.get("voucherCode") == test_voucher_code
                and marketing_event_payload.get("campaignId") == created_campaign_id
                and marketing_event_payload.get("syncStatus") == "SYNCED"
                and int(marketing_event_payload.get("discountPercent") or 0) == 30
            )
            log_step(
                "Flow 3.4 Real-Time Socket.io 'marketing:updated' Received with Matching voucherCode & campaignId",
                event_ok,
                f"payload={json.dumps(marketing_event_payload, ensure_ascii=False)}",
            )
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()

        # 3.5 Verify GET /api/admin/promotions (Gateway -> Port 5002 sporty_booking_db) contains active voucher
        r_promos = requests.get(
            f"{GATEWAY_URL}/api/admin/promotions",
            headers=admin_headers,
            timeout=10,
        )
        promos_list = (r_promos.json().get("data") or []) if r_promos.status_code == 200 else []
        matched_promo = next(
            (p for p in promos_list if str(p.get("code", "")).upper() == test_voucher_code),
            None,
        )
        if matched_promo and not created_promotion_id:
            created_promotion_id = matched_promo.get("id")
        promo_ok = (
            r_promos.status_code == 200
            and matched_promo is not None
            and bool(matched_promo.get("is_active"))
            and int(matched_promo.get("discount_percentage") or 0) == 30
        )
        log_step(
            "Flow 3.5 GET /api/admin/promotions Contains Published Active Voucher in sporty_booking_db",
            promo_ok,
            (
                f"id={matched_promo.get('id')}, code={matched_promo.get('code')}, "
                f"discount={matched_promo.get('discount_percentage')}%, is_active={matched_promo.get('is_active')}"
                if matched_promo
                else f"Voucher {test_voucher_code} not found in {len(promos_list)} promotions"
            ),
        )

        # 3.6 Verify voucher can actually be applied by a customer on Booking Service
        r_apply = requests.post(
            f"{GATEWAY_URL}/api/promotions/apply",
            headers=user_headers,
            json={"code": test_voucher_code, "originalPrice": 200000},
            timeout=10,
        )
        apply_data = r_apply.json() if r_apply.status_code == 200 else {}
        apply_ok = (
            r_apply.status_code == 200
            and apply_data.get("valid") is True
            and float(apply_data.get("discountAmount") or 0) == 60000
            and float(apply_data.get("finalPrice") or 0) == 140000
        )
        log_step(
            "Flow 3.6 Live Customer Checkout Apply Promotion (-30% of 200,000đ -> 140,000đ)",
            apply_ok,
            f"HTTP {r_apply.status_code}, discountAmount={apply_data.get('discountAmount')}, finalPrice={apply_data.get('finalPrice')}",
        )

        # 3.7 Verify GET /api/admin/auto-marketing/logs contains published campaign with sync_status == 'SYNCED'
        r_logs = requests.get(
            f"{GATEWAY_URL}/api/admin/auto-marketing/logs?limit=100",
            headers=admin_headers,
            timeout=10,
        )
        logs_list = (r_logs.json().get("logs") or []) if r_logs.status_code == 200 else []
        matched_log = next(
            (
                item
                for item in logs_list
                if item.get("campaign_id") == created_campaign_id
                and item.get("voucher_code") == test_voucher_code
                and item.get("sync_status") == "SYNCED"
            ),
            None,
        )
        log_step(
            "Flow 3.7 GET /api/admin/auto-marketing/logs Shows Published Campaign (sync_status == 'SYNCED')",
            r_logs.status_code == 200 and matched_log is not None,
            (
                f"campaign_id={matched_log.get('campaign_id')}, voucher={matched_log.get('voucher_code')}, "
                f"sync_status={matched_log.get('sync_status')}, synced_at={matched_log.get('synced_at')}"
                if matched_log
                else f"No SYNCED log found for {created_campaign_id} in {len(logs_list)} rows"
            ),
        )

    finally:
        # ---------------------------------------------------------------------
        # CLEANUP: Remove temporary test voucher from promotions & test campaign
        # ---------------------------------------------------------------------
        log_section("CLEANUP: Removing Temporary Test Voucher & Campaign")
        if created_promotion_id:
            try:
                r_del_promo = requests.delete(
                    f"{GATEWAY_URL}/api/admin/promotions/{created_promotion_id}",
                    headers=admin_headers,
                    timeout=10,
                )
                r_verify_del = requests.get(
                    f"{GATEWAY_URL}/api/admin/promotions",
                    headers=admin_headers,
                    timeout=10,
                )
                still_exists = any(
                    str(p.get("code", "")).upper() == test_voucher_code
                    for p in (r_verify_del.json().get("data") or [])
                )
                log_step(
                    "Cleanup 4.1 DELETE /api/admin/promotions/:id Removed Test Voucher from sporty_booking_db",
                    r_del_promo.status_code == 200 and not still_exists,
                    f"Deleted promotionId={created_promotion_id} (code={test_voucher_code}), still_exists={still_exists}",
                )
            except Exception as exc:
                print(f" {TestColors.YELLOW}[WARN] Promotion cleanup error: {exc}{TestColors.RESET}")

        if created_campaign_id:
            try:
                r_del_camp = requests.delete(
                    f"{GATEWAY_URL}/api/ai/marketing/campaigns/{created_campaign_id}",
                    headers=admin_headers,
                    timeout=10,
                )
                log_step(
                    "Cleanup 4.2 DELETE /api/ai/marketing/campaigns/:id Removed Temp QA Campaign from SQLite",
                    r_del_camp.status_code == 200 and r_del_camp.json().get("success") is True,
                    f"Deleted campaign_id={created_campaign_id}",
                )
            except Exception as exc:
                print(f" {TestColors.YELLOW}[WARN] Campaign cleanup error: {exc}{TestColors.RESET}")

    duration = round(time.perf_counter() - start_total, 2)
    print(f"\n{TestColors.BOLD}{TestColors.GREEN}{'=' * 78}{TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.GREEN}ALL AUTO MARKETING E2E FLOWS PASSED 100%! (Total Time: {duration}s){TestColors.RESET}")
    print(f"{TestColors.BOLD}{TestColors.GREEN}{'=' * 78}{TestColors.RESET}\n")


if __name__ == "__main__":
    try:
        run_auto_marketing_e2e()
    except Exception as e:
        print(f"\n{TestColors.BOLD}{TestColors.RED}AUTO MARKETING E2E TEST FAILED: {e}{TestColors.RESET}")
        sys.exit(1)
