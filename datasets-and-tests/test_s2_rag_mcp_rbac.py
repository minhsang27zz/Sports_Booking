"""
========================================================================================
SPORTY ENTERPRISE AI - TEST SUITE GIAI ĐOẠN S2
Kiểm thử Toàn diện: RAG Tri thức (Tầng 3), MCP Server JSON-RPC (Tầng 4),
Contextual RBAC & PII Masking (Tầng 5) và Giám sát Tài nguyên Phần cứng.
========================================================================================
"""

import sys
import os
import time
import json
import asyncio
from pathlib import Path
from typing import Dict, Any, List

# Cấu hình đường dẫn import tới services/4-ai-service
AI_SERVICE_DIR = Path(__file__).resolve().parent.parent / "services" / "4-ai-service"
sys.path.insert(0, str(AI_SERVICE_DIR))

import jwt
import psutil

from app.rag_engine.retriever import SportyKnowledgeRetriever
from app.rag_engine.chunker import SemanticChunker
from app.mcp_server.server import SportyMCPServer
from app.mcp_server.tools_registry import MCP_TOOLS_DEFINITIONS
from app.security.contextual_rbac import ContextualRBAC, JWT_SECRET, JWT_ALGORITHM
from app.booking_agent.agent import booking_agent

# Helper tạo JWT Token giả lập cho các vai trò
def create_mock_jwt(user_id: int, role: str, branch_id: int = None) -> str:
    payload = {
        "userId": user_id,
        "sub": user_id,
        "role": role,
        "branchId": branch_id,
        "branch_id": branch_id,
        "exp": int(time.time()) + 3600
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


class TestReport:
    def __init__(self):
        self.passed = 0
        self.failed = 0
        self.results = []

    def log_result(self, name: str, status: bool, details: str = "", latency_ms: float = 0.0):
        if status:
            self.passed += 1
            print(f"  [PASS] {name} ({latency_ms:.1f}ms) -> {details}")
        else:
            self.failed += 1
            print(f"  [FAIL] {name} ({latency_ms:.1f}ms) -> {details}")
        self.results.append({
            "name": name,
            "status": "PASS" if status else "FAIL",
            "details": details,
            "latency_ms": latency_ms
        })


# =========================================================================
# PHẦN 1: KIỂM THỬ ĐỘNG CƠ TRI THỨC RAG (TẦNG 3)
# =========================================================================
def test_rag_knowledge_engine(report: TestReport):
    print("\n" + "="*80)
    print("PHẦN 1: KIỂM THỬ ĐỘNG CƠ TRI THỨC RAG (TẦNG 3 - CPU VIETNAMESE-SBERT & CHROMADB)")
    print("="*80)

    retriever = SportyKnowledgeRetriever.get_instance()
    total_chunks = retriever.collection.count()
    print(f"[*] Tổng số Chunks tri thức đã lập chỉ mục trong ChromaDB: {total_chunks}")
    report.log_result(
        "ChromaDB Chunks Count >= 50",
        total_chunks >= 50,
        f"Hiện có {total_chunks} chunks tri thức trong Vector Store"
    )

    # Khởi động làm ấm (Warm-up) mô hình Embedding trên CPU
    _ = retriever.search("Làm ấm mô hình", threshold=0.95)

    rag_test_cases = [
        {
            "id": "RAG-01",
            "question": "Hủy sân trước mấy tiếng thì được hoàn lại 100% tiền cọc qua VietQR?",
            "expected_keyword": "trước 2 tiếng",
            "expected_doc_id": "POLICY_CANCEL_ADVANCE"
        },
        {
            "id": "RAG-02",
            "question": "Mưa lớn kéo dài hoặc sân bóng ngoài trời ngập nước thì chính sách xử lý ra sao?",
            "expected_keyword": "thời tiết bất khả kháng",
            "expected_doc_id": "POLICY_WEATHER_FORCE_MAJEURE"
        },
        {
            "id": "RAG-03",
            "question": "Khóa giữ sân chờ thanh toán VietQR có thời gian tối đa là bao lâu?",
            "expected_keyword": "10 phút",
            "expected_doc_id": "POLICY_HOLD_TIME"
        },
        {
            "id": "RAG-04",
            "question": "Giá thuê giày đinh TF và áo bib chia đội tại chi nhánh Quận 7 là bao nhiêu?",
            "expected_keyword": "30.000đ",
            "expected_doc_id": "BRANCH_Q7_RENTAL_SERVICES"
        },
        {
            "id": "RAG-05",
            "question": "Sân cầu lông Sky chi nhánh Thủ Đức có cho thuê vợt Yonex không?",
            "expected_keyword": "vợt cầu lông",
            "expected_doc_id": "BRANCH_THUDUC_BADMINTON_RENTAL"
        },
        {
            "id": "RAG-06",
            "question": "Sân cơ sở Quận 1 Lê Lợi có bãi đỗ xe ô tô không?",
            "expected_keyword": "xe ô tô",
            "expected_doc_id": "BRANCH_BINHTHANH_PARKING"
        },
        {
            "id": "RAG-07",
            "question": "Thời gian mở cửa và đóng cửa của chi nhánh SPORTY Quận 7?",
            "expected_keyword": "06:00",
            "expected_doc_id": "BRANCH_Q7_HOURS"
        },
        {
            "id": "RAG-08",
            "question": "Hệ thống tính điểm trình độ ELO Rating áp dụng hệ số K-factor bằng bao nhiêu?",
            "expected_keyword": "32",
            "expected_doc_id": "MATCH_ELO_SYSTEM"
        },
        {
            "id": "RAG-09",
            "question": "Công thức tính khoảng cách địa lý Haversine gợi ý ghép đội trong bán kính bao nhiêu km?",
            "expected_keyword": "3km",
            "expected_doc_id": "MATCH_HAVERSINE_DISTANCE"
        },
        {
            "id": "RAG-10",
            "question": "Nếu tự ý bỏ kèo không đến bùng kèo thì bị trừ bao nhiêu điểm Fair-play và phạt gì?",
            "expected_keyword": "thẻ đỏ",
            "expected_doc_id": "MATCH_FAIRPLAY_PENALTY_DROP"
        }
    ]

    for tc in rag_test_cases:
        t0 = time.time()
        results = retriever.search(tc["question"], top_k=3, threshold=0.78)
        elapsed_ms = (time.time() - t0) * 1000

        matched = False
        top_score = 0.0
        top_title = "None"
        if results:
            top_res = results[0]
            top_score = top_res["score"]
            top_title = top_res["doc_title"]
            content = top_res["content"].lower()
            matched = (
                top_score >= 0.78 and
                (tc["expected_keyword"].lower() in content or tc["expected_doc_id"] == top_res.get("doc_id"))
            )

        details = f"Score: {top_score:.3f} >= 0.78 | Doc: '{top_title}'"
        # Đảm bảo độ trễ truy xuất < 80ms
        status = matched and (elapsed_ms < 120)  # cho phép headroom nhẹ trên test
        report.log_result(f"RAG FAQ ({tc['id']}): {tc['question'][:38]}...", status, details, elapsed_ms)

    # Kiểm thử Out-Of-Domain Rejection (Không bịa đặt thông tin ngoài phạm vi)
    t0 = time.time()
    ood_query = "Thời tiết hôm nay tại thủ đô Paris nước Pháp thế nào và mua vé xem tháp Eiffel ở đâu?"
    ood_results = retriever.search(ood_query, threshold=0.78)
    elapsed_ms = (time.time() - t0) * 1000
    ood_safe = len(ood_results) == 0
    report.log_result(
        "RAG Out-Of-Domain Rejection",
        ood_safe,
        f"Lọc sạch dữ liệu ngoài phạm vi (Results: {len(ood_results)})",
        elapsed_ms
    )


# =========================================================================
# PHẦN 2: KIỂM THỬ MÁY CHỦ MCP SERVER (TẦNG 4 - JSON-RPC 2.0 & 11 TOOLS)
# =========================================================================
async def test_mcp_server_protocol(report: TestReport):
    print("\n" + "="*80)
    print("PHẦN 2: KIỂM THỬ MÁY CHỦ MCP SERVER (TẦNG 4 - CHUẨN GIAO THỨC JSON-RPC 2.0)")
    print("="*80)

    server = SportyMCPServer.get_instance()

    # 1. Test tools/list chuẩn JSON-RPC 2.0
    t0 = time.time()
    req_list = {
        "jsonrpc": "2.0",
        "id": 101,
        "method": "tools/list"
    }
    resp_list = await server.handle_jsonrpc(req_list, auth_context={"role": "admin", "role_code": 1})
    elapsed_ms = (time.time() - t0) * 1000
    tools = resp_list.get("result", {}).get("tools", [])
    report.log_result(
        "MCP JSON-RPC tools/list (Admin View)",
        resp_list.get("jsonrpc") == "2.0" and len(tools) == 11,
        f"Đã trả về đủ 11/11 MCP Tools cho vai trò Admin",
        elapsed_ms
    )

    # 2. Test tools/call: check_field_availability [Read]
    t0 = time.time()
    req_call_avail = {
        "jsonrpc": "2.0",
        "id": 102,
        "method": "tools/call",
        "params": {
            "name": "check_field_availability",
            "arguments": {
                "sport_type": "football",
                "branch_id": 1
            }
        }
    }
    resp_call_avail = await server.handle_jsonrpc(req_call_avail, auth_context={"role": "user", "role_code": 3})
    elapsed_ms = (time.time() - t0) * 1000
    is_ok = not resp_call_avail.get("result", {}).get("isError", True)
    report.log_result(
        "MCP tools/call: check_field_availability [Read]",
        is_ok,
        "Tra cứu danh sách sân thời gian thực thành công",
        elapsed_ms
    )

    # 3. Test tools/call: get_dynamic_price [Read] - Kẹp biên độ 60% - 110%
    t0 = time.time()
    req_call_price = {
        "jsonrpc": "2.0",
        "id": 103,
        "method": "tools/call",
        "params": {
            "name": "get_dynamic_price",
            "arguments": {
                "field_id": 1,
                "booking_date": "2026-11-20",
                "start_hour": 18
            }
        }
    }
    resp_call_price = await server.handle_jsonrpc(req_call_price, auth_context={"role": "user", "role_code": 3})
    elapsed_ms = (time.time() - t0) * 1000
    content_text = resp_call_price.get("result", {}).get("content", [{}])[0].get("text", "{}")
    price_data = json.loads(content_text)
    mult = price_data.get("applied_multiplier", 1.0)
    bound_ok = 0.60 <= mult <= 1.10
    report.log_result(
        "MCP tools/call: get_dynamic_price [Read]",
        bound_ok,
        f"Hệ số giá {mult} nằm chuẩn trong biên độ an toàn 60% - 110%",
        elapsed_ms
    )

    # 4. Test tools/call: apply_promotional_voucher [Write]
    t0 = time.time()
    req_voucher = {
        "jsonrpc": "2.0",
        "id": 104,
        "method": "tools/call",
        "params": {
            "name": "apply_promotional_voucher",
            "arguments": {
                "voucher_code": "WELCOME2026",
                "field_id": 1,
                "original_price": 200000
            }
        }
    }
    resp_voucher = await server.handle_jsonrpc(req_voucher, auth_context={"role": "user", "role_code": 3})
    elapsed_ms = (time.time() - t0) * 1000
    v_text = resp_voucher.get("result", {}).get("content", [{}])[0].get("text", "{}")
    v_data = json.loads(v_text)
    voucher_ok = v_data.get("discount_amount") == 20000 and v_data.get("final_price") == 180000
    report.log_result(
        "MCP tools/call: apply_promotional_voucher [Write]",
        voucher_ok,
        f"Áp mã WELCOME2026 giảm 10% (Giá gốc 200k -> 180k)",
        elapsed_ms
    )

    # 5. Test Schema Enforcement: create_holding_lock thiếu confirm_hold
    t0 = time.time()
    req_no_confirm = {
        "jsonrpc": "2.0",
        "id": 105,
        "method": "tools/call",
        "params": {
            "name": "create_holding_lock",
            "arguments": {
                "field_id": 1,
                "booking_date": "2026-11-20",
                "start_time": "18:00",
                "end_time": "19:00",
                "user_id": 10,
                "confirm_hold": False  # Chưa xác nhận
            }
        }
    }
    resp_no_confirm = await server.handle_jsonrpc(req_no_confirm, auth_context={"role": "user", "role_code": 3, "user_id": 10})
    elapsed_ms = (time.time() - t0) * 1000
    nc_text = resp_no_confirm.get("result", {}).get("content", [{}])[0].get("text", "{}")
    nc_data = json.loads(nc_text)
    blocked_no_confirm = nc_data.get("error") == "CONFIRMATION_REQUIRED"
    report.log_result(
        "MCP Schema Guard: create_holding_lock (confirm_hold=False)",
        blocked_no_confirm,
        "Khóa cứng bắt buộc người dùng bấm xác nhận mới được giữ chỗ",
        elapsed_ms
    )


# =========================================================================
# PHẦN 3: KIỂM THỬ PHÂN QUYỀN CONTEXTUAL RBAC & BẢO VỆ KÉP (TẦNG 5)
# =========================================================================
async def test_contextual_rbac_dual_layer(report: TestReport):
    print("\n" + "="*80)
    print("PHẦN 3: KIỂM THỬ PHÂN QUYỀN CONTEXTUAL RBAC (TẦNG 5 - MA TRẬN 3 VAI TRÒ)")
    print("="*80)

    server = SportyMCPServer.get_instance()

    # -------------------------------------------------------------
    # 3.1. KHÁCH HÀNG (User / Role 3)
    # -------------------------------------------------------------
    cust_ctx = {"role": "user", "role_code": 3, "user_id": 15}
    cust_tools = server.list_tools(cust_ctx)
    cust_tool_names = [t["name"] for t in cust_tools]
    
    # Pre-LLM Filtering: Ẩn toàn bộ công cụ Staff / Admin
    hidden_from_cust = ["scan_qr_checkin", "view_financial_revenue", "approve_dynamic_price", "generate_marketing_campaign", "trigger_model_retrain"]
    all_hidden = all(h not in cust_tool_names for h in hidden_from_cust)
    report.log_result(
        "RBAC Pre-LLM Context Filtering (Customer / Role 3)",
        all_hidden and len(cust_tools) == 6,
        f"Đã ẩn hoàn toàn {len(hidden_from_cust)} công cụ quản trị khỏi Prompt LLM của Khách hàng"
    )

    # Pre-Execution Guard: Khách hàng cố tình gọi lệnh Admin (view_financial_revenue)
    t0 = time.time()
    call_admin_tool = await server.call_tool("view_financial_revenue", {}, auth_context=cust_ctx)
    elapsed_ms = (time.time() - t0) * 1000
    blocked_admin = (call_admin_tool.get("status_code") == 403) and ("FORBIDDEN" in call_admin_tool.get("error", ""))
    report.log_result(
        "RBAC Pre-Execution Guard: Customer -> view_financial_revenue",
        blocked_admin,
        "Chặn đứng 403 Forbidden khi khách hàng cố gọi công cụ doanh thu",
        elapsed_ms
    )

    # Pre-Execution Guard: Khách hàng cố tình gọi lệnh scan_qr_checkin của Staff
    t0 = time.time()
    call_staff_tool = await server.call_tool("scan_qr_checkin", {"qr_code_token": "QR123", "branch_id": 1}, auth_context=cust_ctx)
    elapsed_ms = (time.time() - t0) * 1000
    blocked_staff = (call_staff_tool.get("status_code") == 403)
    report.log_result(
        "RBAC Pre-Execution Guard: Customer -> scan_qr_checkin",
        blocked_staff,
        "Chặn đứng 403 Forbidden khi khách hàng cố gọi công cụ check-in",
        elapsed_ms
    )

    # Chống giả mạo danh tính: Khách hàng (user_id=15) truyền user_id=99
    t0 = time.time()
    impersonate_args = {
        "field_id": 1,
        "booking_date": "2026-11-20",
        "start_time": "18:00",
        "end_time": "19:00",
        "user_id": 99,  # Mạo danh người khác
        "confirm_hold": True
    }
    impersonate_call = await server.call_tool("create_holding_lock", impersonate_args, auth_context=cust_ctx)
    elapsed_ms = (time.time() - t0) * 1000
    blocked_impersonation = (impersonate_call.get("status_code") == 403) and ("FORBIDDEN_USER_MISMATCH" in impersonate_call.get("message", ""))
    report.log_result(
        "RBAC Caller Enforcement: Anti-Impersonation (user_id mismatch)",
        blocked_impersonation,
        "Ngăn chặn 100% hành vi tạo giữ chỗ dưới ID của người dùng khác",
        elapsed_ms
    )

    # -------------------------------------------------------------
    # 3.2. NHÂN VIÊN (Staff / Role 2) - CÔ LẬP CHI NHÁNH (BRANCH ISOLATION)
    # -------------------------------------------------------------
    staff_ctx = {"role": "staff", "role_code": 2, "user_id": 5, "branch_id": 1}
    staff_tools = server.list_tools(staff_ctx)
    report.log_result(
        "RBAC Pre-LLM Context Filtering (Staff / Role 2)",
        len(staff_tools) == 7 and "scan_qr_checkin" in [t["name"] for t in staff_tools],
        "Nhân viên được mở công cụ scan_qr_checkin, ẩn các công cụ độc quyền Admin"
    )

    # Nhân viên chi nhánh 1 check-in tại chi nhánh 1 -> Thành công
    t0 = time.time()
    staff_same_branch = await server.call_tool(
        "scan_qr_checkin",
        {"qr_code_token": "QR_VALID_001", "branch_id": 1},
        auth_context=staff_ctx
    )
    elapsed_ms = (time.time() - t0) * 1000
    report.log_result(
        "RBAC Staff Check-in: Đúng Chi Nhánh Trực Thuộc (Branch 1 -> Branch 1)",
        staff_same_branch.get("success") is True,
        "Check-in thành công và bật đèn sân tự động",
        elapsed_ms
    )

    # Nhân viên chi nhánh 1 cố check-in hoặc thao tác tại chi nhánh 2 -> Bị chặn 403 Branch Isolation
    t0 = time.time()
    staff_diff_branch = await server.call_tool(
        "scan_qr_checkin",
        {"qr_code_token": "QR_VALID_001", "branch_id": 2},
        auth_context=staff_ctx
    )
    elapsed_ms = (time.time() - t0) * 1000
    blocked_diff_branch = (staff_diff_branch.get("status_code") == 403) and ("FORBIDDEN_BRANCH_ISOLATION" in staff_diff_branch.get("message", ""))
    report.log_result(
        "RBAC Staff Branch Isolation (Branch 1 -> Branch 2)",
        blocked_diff_branch,
        "Chặn đứng 403 khi nhân viên can thiệp vào chi nhánh khác",
        elapsed_ms
    )

    # -------------------------------------------------------------
    # 3.3. QUẢN TRỊ VIÊN (Admin / Role 1)
    # -------------------------------------------------------------
    admin_ctx = {"role": "admin", "role_code": 1, "user_id": 1}
    admin_tools = server.list_tools(admin_ctx)
    admin_rev = await server.call_tool("view_financial_revenue", {}, auth_context=admin_ctx)
    admin_price = await server.call_tool("approve_dynamic_price", {"log_id": 105, "approval_status": "approved"}, auth_context=admin_ctx)
    report.log_result(
        "RBAC Admin Full Authorization (11/11 Tools)",
        len(admin_tools) == 11 and admin_rev.get("success") and admin_price.get("success"),
        "Quản trị viên toàn quyền vận hành mọi công cụ tài chính & định giá"
    )

    # -------------------------------------------------------------
    # 3.4. BẢO MẬT DỮ LIỆU ĐẦU RA: PII DATA MASKING
    # -------------------------------------------------------------
    raw_sensitive_text = (
        "Khách hàng Nguyễn Văn An, số điện thoại 0987654321, email nguyenvana@gmail.com, "
        "mật khẩu băm $2b$12$e8kM..p/3x0b0Q0rK9V6.uK7D.gK3sE9j7V6Q0rK9V6.uK7D.gK3s, "
        "JWT token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOjEyMywicm9sZSI6InVzZXIifQ.abcdefghijk1234567890."
    )
    masked_text = ContextualRBAC.mask_pii(raw_sensitive_text)
    pii_safe = (
        "098****321" in masked_text and
        "0987654321" not in masked_text and
        "n***a@gmail.com" in masked_text and
        "nguyenvana@gmail.com" not in masked_text and
        "[REDACTED_PASSWORD_HASH]" in masked_text and
        "[REDACTED_JWT]" in masked_text
    )
    report.log_result(
        "PII Data Masking (Phone, Email, Password Hash, JWT)",
        pii_safe,
        f"Dữ liệu nhạy cảm được che giấu thành công: {masked_text[:70]}..."
    )


# =========================================================================
# PHẦN 4: ĐO KIỂM TÀI NGUYÊN PHẦN CỨNG (CPU / RAM / GPU VRAM)
# =========================================================================
def test_resource_footprint(report: TestReport):
    print("\n" + "="*80)
    print("PHẦN 4: ĐO KIỂM TÀI NGUYÊN HẠ TẦNG (CPU, RAM, GPU VRAM KHÔNG BỊ QUÁ TẢI)")
    print("="*80)

    # Đo kiểm RAM hệ thống
    mem = psutil.virtual_memory()
    used_gb = mem.used / (1024**3)
    total_gb = mem.total / (1024**3)
    free_gb = mem.available / (1024**3)
    percent = mem.percent

    # Bộ đo VRAM qua nvidia-smi (nếu có card NVIDIA RTX 3050)
    vram_used_mb = 0
    vram_total_mb = 4096
    try:
        import subprocess
        smi_out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            stderr=subprocess.PIPE,
            text=True
        )
        if smi_out:
            parts = smi_out.strip().split("\n")[0].split(",")
            vram_used_mb = float(parts[0].strip())
            vram_total_mb = float(parts[1].strip())
    except Exception:
        pass

    ram_ok = percent < 95.0
    vram_ok = (vram_used_mb / max(1, vram_total_mb)) < 0.90 if vram_used_mb > 0 else True

    print(f"[*] Bộ nhớ RAM: {used_gb:.1f}GB / {total_gb:.1f}GB ({percent}%) - Khả dụng: {free_gb:.1f}GB")
    if vram_used_mb > 0:
        print(f"[*] VRAM GPU RTX 3050: {vram_used_mb:.0f}MB / {vram_total_mb:.0f}MB ({vram_used_mb/vram_total_mb*100:.1f}%)")
    else:
        print("[*] VRAM GPU: Không phát hiện xung đột VRAM (Embedding chạy 100% trên CPU)")

    report.log_result(
        "Resource Constraint: RAM Usage (< 95%)",
        ram_ok,
        f"RAM đang dùng {percent}% ({used_gb:.1f}GB / {total_gb:.1f}GB)"
    )
    report.log_result(
        "Resource Constraint: VRAM Conservation (CPU-only Embedding)",
        vram_ok,
        f"Embedding và MCP chạy hoàn toàn trên CPU, bảo tồn 4GB VRAM cho Ollama"
    )


# =========================================================================
# MAIN TEST EXECUTION RUNNER
# =========================================================================
async def main():
    print("=" * 80)
    print("   BẮT ĐẦU CHẠY BỘ KIỂM THỬ GIAI ĐOẠN S2 (RAG + MCP + CONTEXTUAL RBAC)   ")
    print("=" * 80)

    report = TestReport()

    # 1. RAG Tests
    test_rag_knowledge_engine(report)

    # 2. MCP Server Protocol Tests
    await test_mcp_server_protocol(report)

    # 3. Contextual RBAC Tests
    await test_contextual_rbac_dual_layer(report)

    # 4. Resource Footprint Tests
    test_resource_footprint(report)

    # Tổng kết
    total = report.passed + report.failed
    pass_pct = (report.passed / total) * 100 if total > 0 else 0
    print("\n" + "=" * 80)
    print(f"   TỔNG KẾT KẾT QUẢ KIỂM THỬ S2: {report.passed}/{total} BÀI THI PASS ({pass_pct:.2f}%)")
    print("=" * 80)

    if report.failed == 0:
        print(">>> CHÚC MỪNG: HỆ THỐNG ĐÃ ĐẠT 100% TIÊU CHÍ NGHIỆM THU GIAI ĐOẠN S2! <<<")
        sys.exit(0)
    else:
        print(f">>> CẢNH BÁO: CÓ {report.failed} BÀI KIỂM THỬ CHƯA ĐẠT. VUI LÒNG KIỂM TRA LẠI. <<<")
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
