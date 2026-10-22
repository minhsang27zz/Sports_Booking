import { execSync } from 'child_process';

const GATEWAY_URL = 'http://localhost:5000';
const DIRECT_BOOKING_URL = 'http://localhost:5002';

console.log('========================================================================');
console.log('🧪 BẮT ĐẦU CHUỖI KIỂM THỬ TỰ ĐỘNG GIAI ĐOẠN 3: BOOKING SERVICE');
console.log('========================================================================\n');

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✅ PASS: ${message}`);
    passCount++;
  } else {
    console.error(`  ❌ FAIL: ${message}`);
    failCount++;
  }
}

async function request(url, options = {}) {
  const method = options.method || 'GET';
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const body = options.body ? JSON.stringify(options.body) : undefined;

  const res = await fetch(url, { method, headers, body });
  let data;
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await res.json();
  } else {
    data = await res.text();
  }
  return { status: res.status, ok: res.ok, data, headers: res.headers, rawRes: res };
}

async function runTests() {
  try {
    // -------------------------------------------------------------------------
    // TEST SUITE 1: CONCURRENCY LOCK TEST - 50 REQUESTS ĐỒNG THỜI
    // -------------------------------------------------------------------------
    console.log('📌 [TEST SUITE 1] Kiểm tra Khóa đồng thời (Concurrency DB Lock) - 50 requests đồng thời');
    const randDay = Math.floor(10 + Math.random() * 15);
    const testFieldId = 2;
    const testDate = `2026-11-${randDay}`;
    const testStartTime = '14:00';
    const testEndTime = '15:00';

    console.log(`   -> Gửi đồng thời 50 requests giữ chỗ vào Field ${testFieldId}, Slot ${testStartTime}-${testEndTime} ngày ${testDate}...`);

    const holdPromises = [];
    for (let i = 1; i <= 50; i++) {
      holdPromises.push(
        request(`${GATEWAY_URL}/api/booking-holds/hold`, {
          method: 'POST',
          body: {
            fieldId: testFieldId,
            userId: 100 + i,
            date: testDate,
            startTime: testStartTime,
            endTime: testEndTime,
            durationMinutes: 10,
          },
        })
      );
    }

    const results = await Promise.all(holdPromises);
    const successList = results.filter(r => r.status === 200);
    const conflictList = results.filter(r => r.status === 409 || r.status === 400);

    console.log(`   -> Kết quả: ${successList.length} request THÀNH CÔNG, ${conflictList.length} request BỊ TỪ CHỐI.`);

    assert(successList.length === 1, `Chỉ có DUY NHẤT 1 request giữ chỗ thành công (Kết quả: ${successList.length})`);
    assert(conflictList.length === 49, `Đúng 49 requests còn lại bị chặn do xung đột Double Booking (Kết quả: ${conflictList.length})`);

    const winnerHoldToken = successList[0]?.data?.holdToken;
    assert(Boolean(winnerHoldToken), `Request thắng nhận được holdToken duy nhất: ${winnerHoldToken}`);

    // Giải phóng hold sau khi test xong
    if (winnerHoldToken) {
      const relRes = await request(`${GATEWAY_URL}/api/booking-holds/release`, {
        method: 'POST',
        body: { holdToken: winnerHoldToken },
      });
      assert(relRes.data.success === true, 'Giải phóng slot giữ chỗ thành công');
    }

    // -------------------------------------------------------------------------
    // TEST SUITE 2: KHÓA GIÁ & KHUYẾN MÃI VOUCHER
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 2] Kiểm tra Mô-đun Khóa giá & Voucher Khuyến mãi');
    // 2.1 Tạo khóa giá
    const lockRes = await request(`${GATEWAY_URL}/api/pricing-lock/create`, {
      method: 'POST',
      body: {
        fieldId: 1,
        userId: 9,
        slotDate: `2026-11-${randDay + 1}`,
        startTime: '10:00',
        endTime: '11:00',
        lockedPrice: 180000,
      },
    });
    assert(lockRes.data.success === true, 'Tạo khóa giá động thành công');
    const lockToken = lockRes.data.lockToken;

    // 2.2 Xác minh khóa giá
    const verifyLockRes = await request(`${GATEWAY_URL}/api/pricing-lock/verify/${lockToken}`);
    assert(verifyLockRes.data.valid === true, 'Xác minh token khóa giá còn hiệu lực');

    // 2.3 Lấy danh sách voucher
    const promoListRes = await request(`${GATEWAY_URL}/api/promotions`);
    assert(promoListRes.data.success === true && promoListRes.data.data.length > 0, `Lấy danh sách ${promoListRes.data.data?.length} voucher đang active`);

    // 2.4 Áp dụng voucher WELCOME2026
    const applyPromoRes = await request(`${GATEWAY_URL}/api/promotions/apply`, {
      method: 'POST',
      body: {
        code: 'WELCOME2026',
        originalPrice: 200000,
      },
    });
    assert(applyPromoRes.data.valid === true && applyPromoRes.data.finalPrice === 160000, `Áp dụng voucher WELCOME2026 giảm từ 200.000đ xuống ${applyPromoRes.data.finalPrice}đ (giảm ${applyPromoRes.data.discountAmount}đ)`);

    // -------------------------------------------------------------------------
    // TEST SUITE 3: ĐẶT SÂN & TƯƠNG THÍCH FRONTEND
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 3] Kiểm tra Đặt sân & Tương thích API Frontend (BookingModal, Profile, Dashboard)');
    
    const uniqueBookingDate = `2026-12-${Math.floor(10 + Math.random() * 15)}`;
    const uniqueBookingHour = `${Math.floor(8 + Math.random() * 12).toString().padStart(2, '0')}:00`;

    // 3.1 Tra cứu booked-slots của sân
    const bookedSlotsRes = await request(`${GATEWAY_URL}/api/fields/1/booked-slots?date=${uniqueBookingDate}`);
    assert(bookedSlotsRes.data.success === true && Array.isArray(bookedSlotsRes.data.bookedSlots), 'Tra cứu booked-slots trả về mảng bookedSlots cho BookingModal.jsx');

    // 3.2 Đặt sân thành công (Booking confirm)
    const bookingConfirmRes = await request(`${GATEWAY_URL}/api/booking/confirm`, {
      method: 'POST',
      body: {
        fieldId: 1,
        userId: 9,
        date: uniqueBookingDate,
        time: uniqueBookingHour,
        price: 160000,
        customerName: 'Nguyễn Văn Test',
        customerPhone: '0988776655',
        promoCode: 'WELCOME2026',
      },
    });
    assert(bookingConfirmRes.data.success === true, 'Tạo đơn đặt sân thành công');
    assert(Boolean(bookingConfirmRes.data.bookingId), `Sinh mã đơn bookingId: ${bookingConfirmRes.data.bookingId}`);
    assert(Boolean(bookingConfirmRes.data.bookingCode), `Sinh mã bookingCode: ${bookingConfirmRes.data.bookingCode}`);
    const createdBookingId = bookingConfirmRes.data.bookingId;

    // 3.3 Polling kiểm tra trạng thái thanh toán (Payment.jsx)
    const paymentStatusRes = await request(`${GATEWAY_URL}/api/bookings/${createdBookingId}/payment-status`);
    assert(paymentStatusRes.data.success === true && paymentStatusRes.data.payment_status === 'pending_payment', 'Polling trạng thái thanh toán đúng format Payment.jsx');

    // 3.4 Lịch sử đặt sân của user (Profile.jsx)
    const userBookingsRes = await request(`${GATEWAY_URL}/api/auth/bookings?username=testuser&name=Test`);
    assert(userBookingsRes.data.success === true && Array.isArray(userBookingsRes.data.data), 'Lịch sử đặt sân trả về { success: true, data: [...] } cho Profile.jsx');

    // 3.5 Quản trị viên xem toàn bộ đơn đặt (Dashboard.jsx)
    const adminBookingsRes = await request(`${GATEWAY_URL}/api/admin/bookings`);
    assert(Array.isArray(adminBookingsRes.data), 'Admin bookings trả về trực tiếp mảng [...] tương thích 100% Dashboard.jsx');

    // 3.6 Duyệt đơn đặt sân
    const approveRes = await request(`${GATEWAY_URL}/api/admin/bookings/${createdBookingId}/approve`, {
      method: 'POST',
    });
    assert(approveRes.data.success === true, 'Admin duyệt đơn đặt sân thành công');

    // -------------------------------------------------------------------------
    // TEST SUITE 4: QR CHECK-IN MỘT LẦN (CHỐNG QUÉT LẶP)
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 4] Kiểm tra Điểm danh QR Check-in một lần & Chống dùng lại mã');
    
    // 4.1 Sinh mã QR
    const qrGenRes = await request(`${GATEWAY_URL}/api/check-ins/generate/${createdBookingId}`, {
      method: 'POST',
    });
    assert(qrGenRes.data.success === true && Boolean(qrGenRes.data.token), `Tự động sinh mã QR Check-in: ${qrGenRes.data.token}`);
    const qrToken = qrGenRes.data.token;

    // 4.2 Quét lần 1 (Nhân viên điểm danh hợp lệ)
    const scan1Res = await request(`${GATEWAY_URL}/api/check-ins/scan`, {
      method: 'POST',
      body: {
        token: qrToken,
        staffId: 2,
        notes: 'Khách đến đúng giờ',
      },
    });
    assert(scan1Res.data.success === true, 'Quét điểm danh lần 1 thành công');

    // 4.3 Quét lần 2 với cùng mã QR (Phải bị chặn để chống gian lận)
    const scan2Res = await request(`${GATEWAY_URL}/api/check-ins/scan`, {
      method: 'POST',
      body: {
        token: qrToken,
        staffId: 2,
      },
    });
    const scan2FailedAsExpected = scan2Res.status === 400 && String(scan2Res.data.message || '').includes('đã được quét');
    assert(scan2FailedAsExpected, 'Quét lần 2 bị từ chối thành công: Phát hiện và chặn sử dụng lại mã QR đã quét!');

    // -------------------------------------------------------------------------
    // TEST SUITE 5: BÁO CÁO THỐNG KÊ (9 SUBTABS TABREPORTS.JSX & XUẤT CSV)
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 5] Kiểm tra 9 Subtabs Báo cáo (TabReports.jsx) & Xuất File');
    
    const subtabs = ['overview', 'revenue', 'bookings', 'payments', 'fields', 'branches', 'customers', 'staff', 'detail'];
    for (const tab of subtabs) {
      const tabRes = await request(`${GATEWAY_URL}/api/admin/reports/${tab}`);
      assert(tabRes.data.success === true, `Subtab /reports/${tab} trả về dữ liệu hợp lệ`);
    }

    // 5.2 Xuất báo cáo ra CSV kiểm tra UTF-8 BOM
    const exportRawRes = await fetch(`${GATEWAY_URL}/api/admin/reports/export/revenue`);
    const exportBuf = Buffer.from(await exportRawRes.arrayBuffer());
    const hasBom = exportBuf[0] === 0xEF && exportBuf[1] === 0xBB && exportBuf[2] === 0xBF;
    assert(hasBom, 'Xuất file CSV báo cáo doanh thu có header UTF-8 BOM chuẩn (EF BB BF) cho Microsoft Excel');

    // -------------------------------------------------------------------------
    // TEST SUITE 6: INTERNAL ENDPOINTS DÀNH CHO TRỢ LÝ AI (4-ai-service)
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 6] Kiểm tra Endpoints Nội bộ cho Trợ lý AI (4-ai-service)');
    
    const aiAvailability = await request(`${GATEWAY_URL}/api/internal/bookings/availability?fieldId=1&date=2026-11-22`);
    assert(aiAvailability.data.success === true && Array.isArray(aiAvailability.data.availableHours), 'AI Tool: Tra cứu danh sách khung giờ trống của sân thành công');

    const aiHold = await request(`${GATEWAY_URL}/api/internal/bookings/hold`, {
      method: 'POST',
      body: {
        fieldId: 1,
        userId: 9,
        date: `2026-12-${Math.floor(20 + Math.random() * 5)}`,
        startTime: '20:00',
      },
    });
    assert(aiHold.data.success === true && Boolean(aiHold.data.holdToken), 'AI Tool: Trợ lý AI tạo giữ chỗ cho người dùng thành công');

    // -------------------------------------------------------------------------
    // TEST SUITE 7: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN FRONTEND
    // -------------------------------------------------------------------------
    console.log('\n📌 [TEST SUITE 7] Kiểm tra Quy tắc Bất biến: Bảo toàn 100% Giao diện frontend/');
    try {
      const gitDiff = execSync('git diff --name-only frontend', { encoding: 'utf-8' });
      assert(gitDiff.trim() === '', 'Thư mục frontend/ được bảo toàn 100% nguyên vẹn, không có bất kỳ file giao diện nào bị chỉnh sửa!');
    } catch (err) {
      console.warn('Không thể kiểm tra git diff: ' + err.message);
    }

    // -------------------------------------------------------------------------
    // TỔNG KẾT
    // -------------------------------------------------------------------------
    console.log('\n========================================================================');
    console.log(`🏁 KẾT QUẢ KIỂM THỬ: ${passCount} PASSED / ${failCount} FAILED`);
    console.log('========================================================================');

    if (failCount === 0) {
      console.log('🎉 TOÀN BỘ 7 TEST SUITES ĐỀU ĐẠT CHUẨN XUẤT SẮC (DEFINITION OF DONE THỎA MÃN 100%)!\n');
    } else {
      process.exit(1);
    }

  } catch (err) {
    console.error('❌ Lỗi kiểm thử đột xuất:', err.message);
    process.exit(1);
  }
}

runTests();
