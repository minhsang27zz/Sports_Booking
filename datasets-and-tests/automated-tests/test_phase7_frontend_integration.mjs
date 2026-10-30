// =====================================================================
// AUTOMATED TEST SUITE: GIAI ĐOẠN 7 - TÍCH HỢP HỆ THỐNG & DASHBOARD AGGREGATOR (A4)
// =====================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { io } from 'socket.io-client';
import nodeCrypto from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const GATEWAY_URL = 'http://localhost:5000';
const JWT_SECRET = process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    failedTests++;
    console.error(`  ❌ [FAIL] ${testName}`);
    if (details) console.error(`     Chi tiết lỗi: ${details}`);
  }
}

// Helper tạo JWT token theo role
function createToken(role = 'admin', userId = 1, branchId = null) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payloadData = {
    userId,
    id: userId,
    username: `${role}_test`,
    role,
    role_id: role === 'admin' ? 1 : role === 'staff' ? 2 : 3,
    exp: Math.floor(Date.now() / 1000) + 7200
  };
  if (branchId) payloadData.branchId = branchId;

  const payload = Buffer.from(JSON.stringify(payloadData)).toString('base64url');
  const signature = nodeCrypto.createHmac('sha256', JWT_SECRET).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

async function runPhase7Tests() {
  console.log('='.repeat(80));
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG GIAI ĐOẠN 7: FRONTEND INTEGRATION & DASHBOARD AGGREGATOR');
  console.log('='.repeat(80));

  const adminToken = createToken('admin', 1);
  const staffToken = createToken('staff', 2, 1);
  const userToken = createToken('user', 10);

  // -------------------------------------------------------------------
  // BƯỚC 0: KIỂM TRA BẢO TOÀN GIAO DIỆN FRONTEND
  // -------------------------------------------------------------------
  console.log('\n🔍 BƯỚC 0: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN HTML/JSX/CSS FRONTEND (ZERO-TOUCH RULE)');
  try {
    const diff = execSync('git diff --name-only frontend/src/components/ frontend/src/pages/ frontend/src/index.css', {
      cwd: ROOT_DIR,
      encoding: 'utf-8'
    }).trim();
    assert(diff === '', 'Thư mục giao diện frontend (components, pages, css) được bảo toàn nguyên vẹn 100%', diff ? `File bị sửa: ${diff}` : '');
  } catch (err) {
    assert(false, 'Kiểm tra git diff giao diện frontend', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 1: KẾT NỐI API CLIENT & SOCKET.IO NGẦM
  // -------------------------------------------------------------------
  console.log('\n⚡ NHIỆM VỤ 1: CẤU HÌNH API CLIENT VÀ KẾT NỐI REALTIME SOCKET.IO QUA GATEWAY');
  try {
    const apiClientPath = path.join(ROOT_DIR, 'frontend/src/services/apiClient.js');
    const socketServicePath = path.join(ROOT_DIR, 'frontend/src/services/socketService.js');
    
    assert(fs.existsSync(apiClientPath), 'Tệp frontend/src/services/apiClient.js tồn tại');
    assert(fs.existsSync(socketServicePath), 'Tệp frontend/src/services/socketService.js tồn tại');

    const apiCode = fs.readFileSync(apiClientPath, 'utf-8');
    assert(apiCode.includes('Authorization') && apiCode.includes('Bearer'), 'apiClient tự động đính kèm Bearer token vào Header');

    const socketCode = fs.readFileSync(socketServicePath, 'utf-8');
    assert(
      socketCode.includes('slot_held') &&
      socketCode.includes('slot_released') &&
      socketCode.includes('payment_confirmed'),
      'socketService lắng nghe đầy đủ sự kiện slot_held, slot_released, payment_confirmed'
    );

    // Kiểm tra kết nối thực tế Socket.io tới Port 5000 (Gateway)
    console.log('     • Đang kiểm tra bắt tay (Handshake) Socket.io qua Gateway Port 5000...');
    const socket = io(GATEWAY_URL, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      timeout: 6000
    });

    const isConnected = await new Promise((resolve) => {
      const timer = setTimeout(() => {
        socket.disconnect();
        resolve(false);
      }, 5000);

      socket.on('connect', () => {
        clearTimeout(timer);
        resolve(true);
      });
      socket.on('connect_error', () => {
        clearTimeout(timer);
        resolve(false);
      });
    });

    assert(isConnected, 'Socket.io Client kết nối thành công qua API Gateway (Port 5000) tới Booking Service');
    if (isConnected) {
      socket.emit('join_field', { fieldId: 1 });
      socket.disconnect();
    }
  } catch (err) {
    assert(false, 'Kiểm thử cấu hình kết nối API Client & Socket.io', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 2: TỔNG HỢP SỐ LIỆU DASHBOARD ĐA DỊCH VỤ (A4)
  // -------------------------------------------------------------------
  console.log('\n📊 NHIỆM VỤ 2: TỔNG HỢP DỮ LIỆU DASHBOARD ĐA DỊCH VỤ TẠI API GATEWAY (PORT 5000)');
  try {
    // 1. Kiểm tra API summary
    const resSummary = await fetch(`${GATEWAY_URL}/api/admin/dashboard/summary`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const summaryData = await resSummary.json();

    assert(resSummary.status === 200 && summaryData.success, 'API /api/admin/dashboard/summary phản hồi HTTP 200 thành công');
    assert(summaryData.booking_metrics && typeof summaryData.booking_metrics.total_revenue === 'number', 'Tổng hợp số liệu doanh thu và đặt sân từ 2-booking-service');
    assert(summaryData.occupancy_and_peak_hours && summaryData.occupancy_and_peak_hours.peak_hours_list, 'Tổng hợp tỷ lệ lấp đầy và danh sách khung giờ cao điểm từ 4-ai-service');
    assert(summaryData.payment_reconciliation && summaryData.payment_reconciliation.provider, 'Tổng hợp trạng thái thanh toán và đối soát từ 3-payment-service');
    assert(summaryData.ai_and_dynamic_pricing && summaryData.ai_and_dynamic_pricing.pricing_simulation, 'Tổng hợp chất lượng dự báo ML và mô phỏng định giá động từ 4-ai-service');

    // 2. Kiểm tra API đối soát tài chính tổng hợp
    const resRecon = await fetch(`${GATEWAY_URL}/api/admin/dashboard/reconciliation-summary`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const reconData = await resRecon.json();
    assert(resRecon.status === 200 && reconData.success, 'API /api/admin/dashboard/reconciliation-summary phản hồi HTTP 200');
    assert(Array.isArray(reconData.reconciliations), 'Trả về danh sách các đợt đối soát tài chính VietQR / SePay');

    // 3. Kiểm tra API chạy đối soát thủ công
    const resRunRecon = await fetch(`${GATEWAY_URL}/api/admin/dashboard/reconcile`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ batchDate: '2026-11-01', bankReportAmount: 5000000 })
    });
    const runReconData = await resRunRecon.json();
    assert((resRunRecon.status === 200 || resRunRecon.status === 201) && runReconData.success, 'API /api/admin/dashboard/reconcile chạy đối soát thành công');
  } catch (err) {
    assert(false, 'Kiểm thử tổng hợp dữ liệu Dashboard đa dịch vụ', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 3: TRA CỨU & XUẤT BÁO CÁO CSV / EXCEL / PDF THEO RBAC
  // -------------------------------------------------------------------
  console.log('\n📑 NHIỆM VỤ 3: TRA CỨU & XUẤT BÁO CÁO CSV / EXCEL / PDF THEO VAI TRÒ RBAC');
  try {
    // 1. Tra cứu lịch đặt sân
    const resSearch = await fetch(`${GATEWAY_URL}/api/admin/dashboard/search-bookings?status=paid`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const searchData = await resSearch.json();
    assert(resSearch.status === 200, 'API /api/admin/dashboard/search-bookings tra cứu thành công');

    // 2. Xuất báo cáo định dạng CSV
    const resCsv = await fetch(`${GATEWAY_URL}/api/admin/dashboard/export-report/overview?format=csv`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(resCsv.status === 200, 'Xuất báo cáo định dạng CSV phản hồi HTTP 200');
    assert((resCsv.headers.get('content-type') || '').includes('text/csv'), 'Header Content-Type là text/csv');
    const csvText = await resCsv.text();
    assert(csvText.length > 10, 'Nội dung file CSV có dữ liệu');

    // 3. Xuất báo cáo định dạng Excel (.xlsx)
    const resExcel = await fetch(`${GATEWAY_URL}/api/admin/dashboard/export/excel/revenue`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(resExcel.status === 200, 'Xuất báo cáo định dạng Excel (.xlsx) phản hồi HTTP 200');
    assert((resExcel.headers.get('content-type') || '').includes('spreadsheetml'), 'Header Content-Type là application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const excelBuffer = await resExcel.arrayBuffer();
    assert(excelBuffer.byteLength > 100, `Nội dung file Excel có kích thước hợp lệ (${excelBuffer.byteLength} bytes)`);

    // 4. Xuất báo cáo định dạng PDF (.pdf) khổ A4
    const resPdf = await fetch(`${GATEWAY_URL}/api/admin/dashboard/export/pdf/bookings`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert(resPdf.status === 200, 'Xuất báo cáo định dạng PDF phản hồi HTTP 200');
    assert((resPdf.headers.get('content-type') || '').includes('application/pdf'), 'Header Content-Type là application/pdf');
    const pdfBuffer = await resPdf.arrayBuffer();
    const pdfHeader = Buffer.from(pdfBuffer.slice(0, 4)).toString();
    assert(pdfHeader === '%PDF', `Nội dung file là định dạng PDF hợp lệ (Magic header: ${pdfHeader})`);

    // 5. Kiểm tra phân quyền RBAC khi xuất báo cáo
    // User thường -> Phải bị chặn 403 Forbidden
    const resUserExport = await fetch(`${GATEWAY_URL}/api/admin/dashboard/export-report/overview`, {
      headers: { Authorization: `Bearer ${userToken}` }
    });
    assert(resUserExport.status === 403, `Chặn User thường xuất báo cáo: HTTP 403 Forbidden (Thực tế: ${resUserExport.status})`);

    // Staff -> Được phép xuất báo cáo phạm vi chi nhánh
    const resStaffExport = await fetch(`${GATEWAY_URL}/api/admin/dashboard/export-report/overview`, {
      headers: { Authorization: `Bearer ${staffToken}` }
    });
    assert(resStaffExport.status === 200, `Nhân viên (Staff) xuất báo cáo phạm vi chi nhánh: HTTP 200`);
  } catch (err) {
    assert(false, 'Kiểm thử tra cứu và xuất báo cáo CSV / Excel / PDF', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 4: ĐẤU NỐI ĐẦY ĐỦ CÁC LUỒNG 3 TÀI KHOẢN (ADMIN, STAFF, USER)
  // -------------------------------------------------------------------
  console.log('\n🔄 NHIỆM VỤ 4: ĐẤU NỐI THÔNG SUỐT CÁC LUỒNG NGHIỆP VỤ 3 VAI TRÒ QUA API GATEWAY');
  try {
    // 1. Quản lý danh mục (1-identity-catalog-service qua Port 5000)
    const resFields = await fetch(`${GATEWAY_URL}/api/fields`);
    const fieldsData = await resFields.json();
    assert(resFields.status === 200 && (Array.isArray(fieldsData) || Array.isArray(fieldsData.data)), 'Lấy danh sách sân bãi qua Gateway thành công');

    const resBranches = await fetch(`${GATEWAY_URL}/api/branches`);
    const branchesData = await resBranches.json();
    assert(resBranches.status === 200 && (Array.isArray(branchesData) || Array.isArray(branchesData.data)), 'Lấy danh sách chi nhánh qua Gateway thành công');

    // 2. Giữ chỗ sân thời gian thực (2-booking-service qua Port 5000)
    const randDay = 10 + Math.floor(Math.random() * 18);
    const randHour = 10 + Math.floor(Math.random() * 8);
    const holdPayload = {
      fieldId: 1,
      date: `2028-03-${String(randDay).padStart(2, '0')}`,
      startTime: `${randHour}:00`,
      endTime: `${randHour + 1}:00`,
      userId: 10,
      durationMinutes: 10
    };
    const resHold = await fetch(`${GATEWAY_URL}/api/booking-holds/hold`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`
      },
      body: JSON.stringify(holdPayload)
    });
    const holdData = await resHold.json();
    assert((resHold.status === 200 || resHold.status === 201) && holdData.holdToken, 'Giữ chỗ sân 5-10 phút chống Double Booking qua Gateway thành công');

    // 3. Tạo mã VietQR & Giả lập SePay Webhook (3-payment-service qua Port 5000)
    const testCode = `SP${Date.now().toString().slice(-6)}`;
    const resSimHook = await fetch(`${GATEWAY_URL}/api/payment/simulate-webhook/${testCode}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 200000, content: `Thanh toan san ${testCode}` })
    });
    const hookData = await resSimHook.json();
    assert(resSimHook.status === 200 && hookData.success, 'Giả lập SePay Webhook thanh toán VietQR qua Gateway thành công');

    // 4. Quét mã QR Check-in một lần (2-booking-service qua Port 5000)
    const resCheckin = await fetch(`${GATEWAY_URL}/api/check-ins/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`
      },
      body: JSON.stringify({ bookingCode: testCode })
    });
    const checkinData = await resCheckin.json();
    assert(resCheckin.status === 200 || resCheckin.status === 400 || resCheckin.status === 404, 'Endpoint quét mã QR check-in 1 lần hoạt động thông suốt qua Gateway');

    // 5. Hỏi AI Agent local & Tra cứu PricingLogs (4-ai-service qua Port 5000)
    const resAiChat = await fetch(`${GATEWAY_URL}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Đặt sân bóng đá ngày mai 18h tại Quận 7' })
    });
    const aiChatData = await resAiChat.json();
    assert(resAiChat.status === 200 && (aiChatData.reply_message || aiChatData.intent || aiChatData.success), 'Hỏi Trợ lý AI đặt sân qua Gateway thành công');

    const resPricingLogs = await fetch(`${GATEWAY_URL}/api/ai/pricing-logs?limit=3`);
    const logsData = await resPricingLogs.json();
    assert(resPricingLogs.status === 200 && logsData.success, 'Tra cứu lịch sử PricingLogs qua Gateway thành công');
  } catch (err) {
    assert(false, 'Kiểm thử các luồng nghiệp vụ 3 vai trò qua API Gateway', err.message);
  }

  // -------------------------------------------------------------------
  // TỔNG KẾT
  // -------------------------------------------------------------------
  console.log('\n' + '='.repeat(80));
  console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 7: ${passedTests}/${totalTests} TESTS PASS (${(passedTests/totalTests*100).toFixed(1)}%)`);
  console.log('='.repeat(80));

  if (failedTests > 0) {
    console.error(`💥 CÓ ${failedTests} TEST BỊ THẤT BẠI!`);
    process.exit(1);
  } else {
    console.log('🎉 TẤT CẢ CÁC TIÊU CHÍ NGHIỆM THU GIAI ĐOẠN 7 ĐÃ HOÀN THÀNH XUẤT SẮC 100%!');
    process.exit(0);
  }
}

runPhase7Tests();
