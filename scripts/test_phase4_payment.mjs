const GATEWAY_URL = 'http://localhost:5000';
const PAYMENT_DIRECT_URL = 'http://localhost:5003';
const BOOKING_DIRECT_URL = 'http://localhost:5002';
const WEBHOOK_SECRET = 'sporty-sepay-secret-2025';

console.log('====================================================================');
console.log('🧪 BẮT ĐẦU KIỂM THỬ TOÀN DIỆN GIAI ĐOẠN 4: PAYMENT MICROSERVICE');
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
  const data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data };
}

async function runTests() {
  try {
    // -------------------------------------------------------------------------
    // TEST 1: Kiểm tra kết nối và Sức khỏe Payment Service
    // -------------------------------------------------------------------------
    console.log('1️⃣ KIỂM TRA SỨC KHỎE VÀ KẾT NỐI PAYMENT SERVICE');
    try {
      const statsRes = await request(`${GATEWAY_URL}/api/admin/payments/stats`);
      assert(statsRes.status === 200 && statsRes.data.success, 'Gateway điều hướng /api/admin/payments/stats thành công');
      assert(typeof statsRes.data.stats?.totalTransactions === 'number', 'Trả về đúng cấu trúc thống kê tổng quan doanh thu');
    } catch (err) {
      assert(false, `Lỗi gọi API thống kê: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 2: Kiểm tra Mô-đun Tạo mã VietQR (Payment.jsx tương thích)
    // -------------------------------------------------------------------------
    console.log('\n2️⃣ KIỂM TRA TẠO MÃ THANH TOÁN VIETQR (VIETQR MODULE)');
    try {
      const qrRes = await request(`${GATEWAY_URL}/api/payment/request`, {
        method: 'POST',
        body: JSON.stringify({ bookingId: 1 }),
      });

      assert(qrRes.status === 200 && qrRes.data.success, 'Tạo yêu cầu thanh toán VietQR thành công');
      assert(qrRes.data.qrUrl && qrRes.data.qrUrl.includes('img.vietqr.io'), 'URL mã QR QuickLink hợp lệ từ img.vietqr.io');
      assert(qrRes.data.bank === 'MB', 'Mã ngân hàng MB chính xác theo cấu hình');
      assert(qrRes.data.accountNo === '270320057979', 'Số tài khoản ngân hàng chính xác');
      assert(Boolean(qrRes.data.bookingCode), `Mã đơn đặt sân sinh ra: ${qrRes.data.bookingCode}`);
    } catch (err) {
      assert(false, `Lỗi tạo mã VietQR: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 3: Kiểm tra Xác thực bảo mật SePay Webhook (Security Authentication)
    // -------------------------------------------------------------------------
    console.log('\n3️⃣ KIỂM TRA XÁC THỰC BẢO MẬT WEBHOOK (SECURITY AUTH)');
    try {
      // 3.1. Gửi webhook với token sai -> Phải bị từ chối 401
      const badAuthRes = await request(`${GATEWAY_URL}/api/payment/webhook`, {
        method: 'POST',
        headers: { 'Authorization': 'Apikey INVALID_KEY_12345' },
        body: JSON.stringify({ id: 'TEST_AUTH_BAD', content: 'SP_TEST' }),
      });
      assert(badAuthRes.status === 401, 'Chặn thành công Webhook giả mạo có khóa bảo mật không hợp lệ (HTTP 401)');

      // 3.2. Gửi webhook không có token -> Phải bị từ chối 401
      const noAuthRes = await request(`${GATEWAY_URL}/api/payment/webhook`, {
        method: 'POST',
        body: JSON.stringify({ id: 'TEST_AUTH_NONE', content: 'SP_TEST' }),
      });
      assert(noAuthRes.status === 401, 'Chặn thành công Webhook thiếu Authorization Header (HTTP 401)');
    } catch (err) {
      assert(false, `Lỗi kiểm tra bảo mật Webhook: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 4: Kiểm tra luồng Tạo đơn mới -> Giữ chỗ -> Tạo VietQR -> SePay Webhook -> RabbitMQ Sync
    // -------------------------------------------------------------------------
    console.log('\n4️⃣ KIỂM TRA ĐỒNG BỘ ĐƠN ĐẶT SÂN & SỰ KIỆN THANH TOÁN (RABBITMQ SYNC)');
    let testBookingId = 0;
    let testBookingCode = '';

    try {
      // Tạo một booking mới trên booking-service với ngày và giờ ngẫu nhiên để tránh trùng slot
      const randomDay = 10 + Math.floor(Math.random() * 18);
      const randomHour = 14 + Math.floor(Math.random() * 6);
      const testDate = `2026-11-${String(randomDay).padStart(2, '0')}`;
      const testTime = `${String(randomHour).padStart(2, '0')}:00`;
      const testEndTime = `${String(randomHour + 1).padStart(2, '0')}:00`;

      const newBkRes = await request(`${BOOKING_DIRECT_URL}/api/booking/confirm`, {
        method: 'POST',
        body: JSON.stringify({
          field_id: 1,
          user_id: 9,
          booking_date: testDate,
          start_time: testTime,
          end_time: testEndTime,
          total_price: 150000,
          payment_method: 'QR_BANKING',
        }),
      });

      if (newBkRes.data.success) {
        testBookingId = newBkRes.data.bookingId;
        testBookingCode = newBkRes.data.bookingCode;
        assert(true, `Tạo thành công đơn đặt sân mới #${testBookingId} (${testBookingCode})`);

        // Khởi tạo VietQR cho đơn này
        const qrForNewBk = await request(`${GATEWAY_URL}/api/payment/request`, {
          method: 'POST',
          body: JSON.stringify({ bookingId: testBookingId }),
        });
        assert(qrForNewBk.data.success, `Đã khởi tạo bản ghi payment 'pending' cho đơn #${testBookingId}`);

        // Gửi SePay Webhook thanh toán hợp lệ (có header Authorization)
        const sepayTxId = 'TX_SEP_' + Date.now();
        const webhookRes = await request(`${GATEWAY_URL}/api/payment/webhook`, {
          method: 'POST',
          headers: { 'Authorization': `Apikey ${WEBHOOK_SECRET}` },
          body: JSON.stringify({
            id: sepayTxId,
            gateway: 'MBBank',
            transactionDate: new Date().toISOString(),
            accountNumber: '270320057979',
            transferType: 'in',
            transferAmount: 150000,
            content: `${testBookingCode} thanh toan san bong 1`,
            description: `${testBookingCode} thanh toan san bong 1`,
          }),
        });

        assert(webhookRes.data.success, `SePay Webhook đã tiếp nhận và xác thực thanh toán thành công cho đơn ${testBookingCode}`);

        // Đợi 1.5 giây để sự kiện RabbitMQ / Fallback đồng bộ sang Booking Service
        await new Promise((r) => setTimeout(r, 1500));

        // Kiểm tra trạng thái đơn trên Booking Service
        const checkBkRes = await request(`${BOOKING_DIRECT_URL}/api/bookings/${testBookingId}/payment-status`);
        assert(checkBkRes.data.payment_status === 'paid', `Trạng thái thanh toán của đơn trên Booking Service đã chuyển thành 'paid'`);

        // Kiểm tra mã QR check-in đã được tự động sinh
        const checkInRes = await request(`${BOOKING_DIRECT_URL}/api/check-ins/booking/${testBookingId}`);
        assert(checkInRes.data.success && Boolean(checkInRes.data.data?.check_in_code), `Đã tự động sinh mã QR Check-in dùng một lần (${checkInRes.data.data?.check_in_code})`);
      }
    } catch (err) {
      assert(false, `Lỗi luồng tạo đơn & thanh toán: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 5: Kiểm tra Cơ chế Idempotency chống ghi nhận 2 lần (Race Condition Test)
    // -------------------------------------------------------------------------
    console.log('\n5️⃣ KIỂM TRA CƠ CHẾ IDEMPOTENT CHỐNG GHI NHẬN LẶP (20 CONCURRENT WEBHOOKS)');
    try {
      const fixedTxId = 'CONCURRENT_TX_' + Date.now();
      const duplicateBookingCode = testBookingCode || 'SP202604010001';

      // Bắn đồng thời 20 requests cùng 1 ID giao dịch có Header xác thực hợp lệ
      const requests = Array.from({ length: 20 }, (_, idx) => {
        return request(`${GATEWAY_URL}/api/payment/webhook`, {
          method: 'POST',
          headers: { 'Authorization': `Apikey ${WEBHOOK_SECRET}` },
          body: JSON.stringify({
            id: fixedTxId,
            gateway: 'MBBank',
            transactionDate: new Date().toISOString(),
            accountNumber: '270320057979',
            transferType: 'in',
            transferAmount: 160000,
            content: `${duplicateBookingCode} chuyen khoan dot ${idx}`,
            description: `${duplicateBookingCode} chuyen khoan dot ${idx}`,
          }),
        }).then(res => res.data).catch(err => ({ error: true, message: err.message }));
      });

      const responses = await Promise.all(requests);

      const successfulExecutions = responses.filter(r => r.success && !r.duplicate);
      const duplicateDetections = responses.filter(r => r.success && r.duplicate);

      console.log(`    -> Số request xử lý lần đầu: ${successfulExecutions.length}`);
      console.log(`    -> Số request bị chặn lặp (Idempotent): ${duplicateDetections.length}`);

      assert(successfulExecutions.length === 1, 'Chỉ có DUY NHẤT 1 request được ghi nhận thanh toán thực tế');
      assert(duplicateDetections.length === 19, 'Tất cả 19 requests trùng lặp còn lại đều được phát hiện và bỏ qua an toàn');
    } catch (err) {
      assert(false, `Lỗi kiểm tra Idempotency: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 6: Kiểm tra Nút Mô phỏng Webhook (Simulate Webhook cho UI Payment.jsx)
    // -------------------------------------------------------------------------
    console.log('\n6️⃣ KIỂM TRA NÚT MÔ PHỎNG THANH TOÁN (UI SIMULATION)');
    try {
      const simRes = await request(`${GATEWAY_URL}/api/payment/simulate-webhook/SP202604010002`, {
        method: 'POST',
      });
      assert(simRes.status === 200 && simRes.data.success, 'Mô phỏng thanh toán SePay cho giao diện UI thành công');
      assert(simRes.data.bookingCode === 'SP202604010002', 'Đúng mã đơn đặt sân được mô phỏng');
    } catch (err) {
      assert(false, `Lỗi mô phỏng Webhook: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 7: Kiểm tra Mô-đun Đối soát tài chính (Reconciliation Module)
    // -------------------------------------------------------------------------
    console.log('\n7️⃣ KIỂM TRA ĐỐI SOÁT TÀI CHÍNH (RECONCILIATION)');
    try {
      const today = new Date().toISOString().split('T')[0];
      const recRunRes = await request(`${GATEWAY_URL}/api/admin/payments/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ batchDate: today }),
      });

      assert(recRunRes.status === 200 && recRunRes.data.success, `Chạy đối soát tài chính ngày ${today} thành công`);
      assert(typeof recRunRes.data.totalSystemAmount === 'number', `Tổng tiền hệ thống: ${Number(recRunRes.data.totalSystemAmount).toLocaleString()}đ`);
      assert(recRunRes.data.status === 'matched' || recRunRes.data.status === 'discrepancy', `Trạng thái đối soát: ${recRunRes.data.status}`);

      // Lấy lịch sử đối soát
      const recListRes = await request(`${GATEWAY_URL}/api/admin/payments/reconciliations`);
      assert(recListRes.data.success && Array.isArray(recListRes.data.data), 'Lấy danh sách các đợt đối soát tài chính thành công');
    } catch (err) {
      assert(false, `Lỗi đối soát tài chính: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 8: Kiểm tra Danh sách thanh toán và Chi tiết Giao dịch (Admin Dashboard)
    // -------------------------------------------------------------------------
    console.log('\n8️⃣ KIỂM TRA QUẢN LÝ GIAO DỊCH ADMIN');
    try {
      const listRes = await request(`${GATEWAY_URL}/api/admin/payments?search=SP`);
      assert(listRes.status === 200 && listRes.data.success, 'Tra cứu danh sách thanh toán theo từ khóa thành công');
      assert(listRes.data.data?.length > 0, `Tìm thấy ${listRes.data.data?.length} giao dịch thanh toán`);

      const firstId = listRes.data.data[0].id;
      const detailRes = await request(`${GATEWAY_URL}/api/admin/payments/${firstId}`);
      assert(detailRes.data.success && detailRes.data.data?.id === firstId, `Lấy chi tiết giao dịch #${firstId} kèm raw log webhook thành công`);
    } catch (err) {
      assert(false, `Lỗi quản lý giao dịch admin: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TỔNG KẾT KẾT QUẢ KIỂM THỬ
    // -------------------------------------------------------------------------
    console.log('\n====================================================================');
    console.log(`📊 KẾT QUẢ KIỂM THỬ: ${passedTests}/${totalTests} TESTS ĐẠT YÊU CẦU (${((passedTests / totalTests) * 100).toFixed(1)}%)`);
    console.log('====================================================================\n');

    if (passedTests === totalTests) {
      console.log('🎉 TẤT CẢ TIÊU CHÍ NGHIỆM THU CỦA GIAI ĐOẠN 4 ĐÃ ĐẠT 100%!');
      process.exit(0);
    } else {
      console.error('⚠️ Có một số bài kiểm thử chưa đạt. Vui lòng kiểm tra lại log chi tiết.');
      process.exit(1);
    }
  } catch (error) {
    console.error('Lỗi ngoại lệ trong quá trình chạy test suite:', error);
    process.exit(1);
  }
}

runTests();
