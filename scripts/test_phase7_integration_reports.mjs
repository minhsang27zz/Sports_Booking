import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const GATEWAY_URL = 'http://localhost:5000';
const JWT_SECRET = 'sporty_jwt_super_secret_key_2026';

console.log('====================================================================');
console.log('📊 BẮT ĐẦU KIỂM THỬ TOÀN DIỆN GIAI ĐOẠN 7: INTEGRATION & REPORTING');
console.log('====================================================================\n');

let passedTests = 0;
let totalTests = 0;

function assert(condition, message) {
  totalTests++;
  if (condition) {
    console.log(`  ✅ [PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${message}`);
  }
}

async function request(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });

  const contentType = res.headers.get('content-type') || '';
  let data;
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => ({}));
  } else if (contentType.includes('text/')) {
    data = await res.text().catch(() => '');
  } else {
    data = Buffer.from(await res.arrayBuffer());
  }

  return { status: res.status, ok: res.ok, data, headers: res.headers };
}

function base64UrlEncode(str) {
  return Buffer.from(str).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function generateMockToken(role = 'admin', userId = 1, fullName = 'Quản trị viên Hệ thống') {
  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    userId,
    role,
    fullName,
    email: 'admin@sporty.vn',
    exp: Math.floor(Date.now() / 1000) + 7200,
  });

  const encodedHeader = base64UrlEncode(header);
  const encodedPayload = base64UrlEncode(payload);

  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

async function runTests() {
  try {
    // -------------------------------------------------------------------------
    // TEST 1: Kiểm tra cấu hình kết nối ngầm Frontend (API Client & Socket.io)
    // -------------------------------------------------------------------------
    console.log('1️⃣ KIỂM TRA TẦNG DỊCH VỤ MẠNG NGẦM CHO FRONTEND (API & SOCKET.IO)');
    const apiClientPath = path.resolve('frontend/src/services/apiClient.js');
    const socketServicePath = path.resolve('frontend/src/services/socketService.js');
    const frontendEnvPath = path.resolve('frontend/.env');

    assert(fs.existsSync(apiClientPath), 'File cấu hình kết nối ngầm apiClient.js tồn tại');
    assert(fs.existsSync(socketServicePath), 'File cấu hình realtime socketService.js tồn tại');
    assert(fs.existsSync(frontendEnvPath), 'File cấu hình biến môi trường frontend/.env tồn tại');

    const envContent = fs.readFileSync(frontendEnvPath, 'utf-8');
    assert(envContent.includes('VITE_API_BASE_URL=http://localhost:5000'), 'Frontend cấu hình kết nối tập trung qua API Gateway (Port 5000)');

    // -------------------------------------------------------------------------
    // TEST 2: Kiểm tra Multi-Service Dashboard Aggregator (A4 - Doanh thu & Đặt sân)
    // -------------------------------------------------------------------------
    console.log('\n2️⃣ KIỂM TRA BỘ TỔNG HỢP DASHBOARD ĐA DỊCH VỤ (AGGREGATOR - A4)');
    const adminToken = generateMockToken('admin', 1, 'Chủ sân SPORTY');
    const userToken = generateMockToken('user', 105, 'Khách hàng');

    // 2.1 Kiểm tra phân quyền RBAC
    const unauthRes = await request(`${GATEWAY_URL}/api/admin/dashboard/summary`);
    assert(unauthRes.status === 401, 'RBAC từ chối truy cập Dashboard khi không có Token (HTTP 401)');

    const forbiddenRes = await request(`${GATEWAY_URL}/api/admin/dashboard/summary`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    assert(forbiddenRes.status === 403, 'RBAC từ chối quyền người dùng thông thường xem Dashboard (HTTP 403)');

    // 2.2 Gọi với quyền Admin hợp lệ
    const summaryRes = await request(`${GATEWAY_URL}/api/admin/dashboard/summary?date=2026-10-23`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(summaryRes.status === 200 && summaryRes.data.success, 'Admin truy cập Dashboard Summary thành công (HTTP 200)');
    assert(summaryRes.data.booking_metrics !== undefined, 'Tổng hợp số liệu doanh thu và lượt đặt sân từ 2-booking-service');
    assert(typeof summaryRes.data.booking_metrics?.total_revenue === 'number', 'Doanh thu tổng trả về dạng số thực');

    // -------------------------------------------------------------------------
    // TEST 3: Kiểm tra Tổng hợp Tỷ lệ lấp đầy & Khung giờ cao/thấp điểm
    // -------------------------------------------------------------------------
    console.log('\n3️⃣ KIỂM TRA TỔNG HỢP TỶ LỆ LẤP ĐẦY & KHUNG GIỜ CAO/THẤP ĐIỂM (PHỐI HỢP AI)');
    assert(summaryRes.data.occupancy_and_peak_hours !== undefined, 'Có mục thống kê tỷ lệ lấp đầy và khung giờ cao/thấp điểm');
    assert(Array.isArray(summaryRes.data.occupancy_and_peak_hours?.peak_hours_list), 'Xác định danh sách khung giờ cao điểm vàng');
    assert(Array.isArray(summaryRes.data.occupancy_and_peak_hours?.low_hours_list), 'Xác định danh sách khung giờ thấp điểm');
    console.log(`     ⏰ Giờ cao điểm: [${summaryRes.data.occupancy_and_peak_hours?.peak_hours_list.join(', ')}h] | Lấp đầy TB: ${summaryRes.data.occupancy_and_peak_hours?.average_occupancy_percent}`);

    // -------------------------------------------------------------------------
    // TEST 4: Kiểm tra Trạng thái Thanh toán & Đối soát VietQR / SePay
    // -------------------------------------------------------------------------
    console.log('\n4️⃣ KIỂM TRA TRẠNG THÁI THANH TOÁN & ĐỐI SOÁT VIETQR/SEPAY (3-PAYMENT-SERVICE)');
    assert(summaryRes.data.payment_reconciliation !== undefined, 'Có mục tổng hợp đối soát thanh toán từ 3-payment-service');
    assert(typeof summaryRes.data.payment_reconciliation?.total_transactions === 'number', 'Số lượng giao dịch thanh toán hợp lệ');
    assert(summaryRes.data.payment_reconciliation?.provider?.includes('VietQR'), 'Nhận diện đúng cổng thanh toán tự động VietQR & SePay');
    console.log(`     💳 Tổng giao dịch: ${summaryRes.data.payment_reconciliation?.total_transactions} | Tỷ lệ đối soát: ${summaryRes.data.payment_reconciliation?.reconciled_percentage}`);

    // -------------------------------------------------------------------------
    // TEST 5: Kiểm tra Chất lượng Dự báo ML (MAE/WAPE) & Mô phỏng Định giá động
    // -------------------------------------------------------------------------
    console.log('\n5️⃣ KIỂM TRA CHẤT LƯỢNG DỰ BÁO NHU CẦU & MÔ PHỎNG ĐỊNH GIÁ ĐỘNG (4-AI-SERVICE)');
    assert(summaryRes.data.ai_and_dynamic_pricing !== undefined, 'Có mục tổng hợp chất lượng dự báo và định giá từ 4-ai-service');
    assert(typeof summaryRes.data.ai_and_dynamic_pricing?.wape_percent === 'number', 'Đo lường sai số dự báo chuẩn WAPE');
    assert(summaryRes.data.ai_and_dynamic_pricing?.pricing_simulation?.revenue_growth_percent !== undefined, 'Có số liệu tăng trưởng doanh thu ước tính từ kịch bản mô phỏng');
    console.log(`     🤖 Mô hình ML: ${summaryRes.data.ai_and_dynamic_pricing?.model_name} (WAPE = ${summaryRes.data.ai_and_dynamic_pricing?.wape_percent}%) | Tăng trưởng mô phỏng: ${summaryRes.data.ai_and_dynamic_pricing?.pricing_simulation?.revenue_growth_percent}`);

    // -------------------------------------------------------------------------
    // TEST 6: Kiểm tra Tra cứu Lịch đặt sân chi tiết (Multi-field / Multi-branch)
    // -------------------------------------------------------------------------
    console.log('\n6️⃣ KIỂM TRA TRA CỨU LỊCH ĐẶT SÂN CHI TIẾT THEO BỘ LỌC (SEARCH BOOKINGS)');
    const searchRes = await request(`${GATEWAY_URL}/api/admin/dashboard/search-bookings?status=paid`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(searchRes.status === 200 && searchRes.data.success, 'Tra cứu lịch đặt sân chi tiết thành công (HTTP 200)');
    assert(Array.isArray(searchRes.data.data), 'Trả về danh sách lịch đặt sân chuẩn định dạng');
    console.log(`     📋 Tìm thấy ${searchRes.data.data.length} đơn đặt sân thoả mãn bộ lọc.`);

    // -------------------------------------------------------------------------
    // TEST 7: Kiểm tra Xuất Báo cáo định dạng CSV (Có UTF-8 BOM)
    // -------------------------------------------------------------------------
    console.log('\n7️⃣ KIỂM TRA XUẤT BÁO CÁO ĐỊNH DẠNG CSV (CÓ UTF-8 BOM)');
    const csvRes = await request(`${GATEWAY_URL}/api/admin/reports/export/overview?format=csv`);
    assert(csvRes.status === 200, 'Tải xuống báo cáo CSV thành công (HTTP 200)');
    assert(csvRes.headers.get('content-type')?.includes('text/csv'), 'Header Content-Type đúng chuẩn text/csv');
    assert(typeof csvRes.data === 'string' && csvRes.data.length > 0, 'Nội dung file CSV hợp lệ');
    console.log(`     📄 Kích thước file CSV: ${csvRes.data.length} ký tự.`);

    // -------------------------------------------------------------------------
    // TEST 8: Kiểm tra Xuất Báo cáo định dạng Excel (.xlsx)
    // -------------------------------------------------------------------------
    console.log('\n8️⃣ KIỂM TRA XUẤT BÁO CÁO ĐỊNH DẠNG EXCEL (.XLSX)');
    const excelRes = await request(`${GATEWAY_URL}/api/admin/reports/export/overview?format=excel`);
    assert(excelRes.status === 200, 'Tải xuống báo cáo Excel thành công (HTTP 200)');
    assert(
      excelRes.headers.get('content-type')?.includes('spreadsheetml') ||
      excelRes.headers.get('content-disposition')?.includes('.xlsx'),
      'Header Content-Type hoặc Content-Disposition đúng chuẩn Excel (.xlsx)'
    );
    assert(Buffer.isBuffer(excelRes.data) && excelRes.data.length > 100, 'Nội dung file Excel là binary buffer hợp lệ');
    // Kiểm tra Magic bytes của file zip/xlsx (PK\x03\x04)
    const isZipXlsx = excelRes.data[0] === 0x50 && excelRes.data[1] === 0x4b;
    assert(isZipXlsx, 'File Excel có định dạng chuẩn nén Office OpenXML (.xlsx)');
    console.log(`     📊 Kích thước file Excel: ${excelRes.data.length} bytes.`);

    // -------------------------------------------------------------------------
    // TEST 9: Kiểm tra Xuất Báo cáo định dạng PDF (.pdf)
    // -------------------------------------------------------------------------
    console.log('\n9️⃣ KIỂM TRA XUẤT BÁO CÁO ĐỊNH DẠNG PDF (.PDF)');
    const pdfRes = await request(`${GATEWAY_URL}/api/admin/reports/export/overview?format=pdf`);
    assert(pdfRes.status === 200, 'Tải xuống báo cáo PDF thành công (HTTP 200)');
    assert(pdfRes.headers.get('content-type')?.includes('application/pdf'), 'Header Content-Type đúng chuẩn application/pdf');
    assert(Buffer.isBuffer(pdfRes.data) && pdfRes.data.length > 100, 'Nội dung file PDF là binary buffer hợp lệ');
    // Kiểm tra Magic bytes của file PDF (%PDF)
    const isPdfHeader = pdfRes.data.slice(0, 4).toString() === '%PDF';
    assert(isPdfHeader, 'File PDF có header chuẩn (%PDF)');
    console.log(`     📑 Kích thước file PDF: ${pdfRes.data.length} bytes.`);

    // -------------------------------------------------------------------------
    // TEST 10: Kiểm tra Tính Thông suốt Toàn bộ Các Luồng Quản trị qua API Gateway
    // -------------------------------------------------------------------------
    console.log('\n🔟 KIỂM TRA TÍNH THÔNG SUỐT CÁC LUỒNG QUẢN TRỊ QUA API GATEWAY');
    const [fieldsRes, branchesRes, bookingsAdminRes, paymentsAdminRes] = await Promise.all([
      request(`${GATEWAY_URL}/api/admin/fields`),
      request(`${GATEWAY_URL}/api/admin/branches`),
      request(`${GATEWAY_URL}/api/admin/bookings`),
      request(`${GATEWAY_URL}/api/admin/payments/stats`),
    ]);

    assert(fieldsRes.status === 200, 'Quản lý sân (/api/admin/fields) hoạt động thông suốt qua Gateway');
    assert(branchesRes.status === 200, 'Quản lý chi nhánh (/api/admin/branches) hoạt động thông suốt qua Gateway');
    assert(bookingsAdminRes.status === 200, 'Quản lý đặt sân (/api/admin/bookings) hoạt động thông suốt qua Gateway');
    assert(paymentsAdminRes.status === 200, 'Quản lý thanh toán (/api/admin/payments/stats) hoạt động thông suốt qua Gateway');

    // -------------------------------------------------------------------------
    // TỔNG KẾT KẾT QUẢ GIAI ĐOẠN 7
    // -------------------------------------------------------------------------
    console.log('\n====================================================================');
    console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 7: ${passedTests}/${totalTests} TESTS ĐẠT`);
    if (passedTests === totalTests) {
      console.log('🎉 TẤT CẢ CÁC BÀI TEST GIAI ĐOẠN 7 ĐỀU VƯỢT QUA XUẤT SẮC!');
      console.log('====================================================================\n');
    } else {
      console.error(`⚠️ CÒN ${totalTests - passedTests} TEST CHƯA ĐẠT.`);
      console.log('====================================================================\n');
      process.exit(1);
    }
  } catch (err) {
    console.error('❌ Lỗi ngoại lệ trong quá trình chạy kiểm thử:', err);
    process.exit(1);
  }
}

runTests();
