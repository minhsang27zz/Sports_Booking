/**
 * UNIT & INTEGRATION TEST: 2-BOOKING-SERVICE
 * File: datasets-and-tests/unit-integration-tests/booking_service.test.mjs
 */

import http from 'http';

const GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:5000';

function request(path, options = {}) {
  const url = new URL(path, GATEWAY_URL);
  const postData = options.body ? JSON.stringify(options.body) : null;
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: options.method || 'GET',
        headers: {
          'Content-Type': 'application/json',
          ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {}),
          ...(options.headers || {}),
        },
        timeout: 10000,
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          let data = {};
          try {
            data = JSON.parse(body);
          } catch (_) {
            data = { raw: body };
          }
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on('error', (err) => resolve({ status: 500, data: { message: err.message } }));
    if (postData) req.write(postData);
    req.end();
  });
}

export async function runBookingServiceTests() {
  console.log(`\n======================================================`);
  console.log(`  TEST SUITE: 2-BOOKING-SERVICE`);
  console.log(`======================================================`);

  let passed = 0;
  let total = 0;

  function assert(condition, testName) {
    total++;
    if (condition) {
      passed++;
      console.log(`  [+] PASS: ${testName}`);
    } else {
      console.error(`  [-] FAIL: ${testName}`);
    }
  }

  const randDay = Math.floor(1 + Math.random() * 25);
  const randMonth = Math.floor(1 + Math.random() * 11);
  const testDate = `2027-${String(randMonth).padStart(2, '0')}-${String(randDay).padStart(2, '0')}`;
  const startHour = Math.floor(Math.random() * 8) + 14;
  const startTime = `${String(startHour).padStart(2, '0')}:00`;
  const endTime = `${String(startHour + 1).padStart(2, '0')}:00`;

  // 1. Giữ chỗ sân (Hold slot)
  const holdRes = await request('/api/booking-holds/hold', {
    method: 'POST',
    body: {
      fieldId: 1,
      userId: 1,
      date: testDate,
      startTime,
      endTime,
      durationMinutes: 10,
    },
  });
  const holdToken = holdRes.data?.holdToken;
  assert(holdRes.status === 200 && holdToken, `Giữ chỗ sân thành công và cấp mã holdToken (${holdToken})`);

  // 2. Tạo đơn đặt sân chính thức kèm holdToken vừa giữ
  const createBookingRes = await request('/api/booking/confirm', {
    method: 'POST',
    body: {
      fieldId: 1,
      userId: 1,
      date: testDate,
      time: startTime,
      price: 160000,
      customerName: 'Nguyễn Văn Test Ph8',
      customerPhone: '0988776655',
      promoCode: 'WELCOME2026',
      holdToken: holdToken,
    },
  });
  const bookingId = createBookingRes.data?.bookingId;
  assert(createBookingRes.data?.success === true && Boolean(bookingId), `Tạo đơn đặt sân thành công (Booking #${bookingId})`);

  // 3. Sinh mã QR Check-in dùng một lần cho đơn đặt mới
  const targetBookingId = bookingId || 1;
  const qrGenRes = await request(`/api/check-ins/generate/${targetBookingId}`, {
    method: 'POST',
  });
  const qrToken = qrGenRes.data?.token;
  assert(qrGenRes.data?.success === true && Boolean(qrToken), `Sinh mã QR Check-in bảo mật một lần thành công (${qrToken})`);

  // 4. Nhân viên quét mã QR check-in lần 1: Thành công
  const checkin1Res = await request('/api/check-ins/scan', {
    method: 'POST',
    body: {
      token: qrToken,
      staffId: 2,
      notes: 'Khách đến đúng giờ',
    },
  });
  assert(checkin1Res.data?.success === true, 'Quét mã QR Check-in lần 1 thành công (Trạng thái chuyển sang checked_in)');

  // 5. Chống tái sử dụng mã QR: Quét lại mã QR lần 2: Bị từ chối
  const checkin2Res = await request('/api/check-ins/scan', {
    method: 'POST',
    body: {
      token: qrToken,
      staffId: 2,
    },
  });
  const isDuplicateBlocked = checkin2Res.status === 400 && String(checkin2Res.data?.message || '').includes('đã được quét');
  assert(isDuplicateBlocked, 'Chống tái sử dụng mã QR: Từ chối quét check-in lần 2 (Mã QR chỉ dùng một lần duy nhất)');

  // 6. Kiểm tra áp dụng mã giảm giá voucher
  const voucherRes = await request('/api/promotions/apply', {
    method: 'POST',
    body: { code: 'WELCOME2026', originalPrice: 200000 },
  });
  assert(voucherRes.data?.valid === true && voucherRes.data?.finalPrice === 160000, 'Kiểm tra mô-đun khuyến mãi Voucher (WELCOME2026 giảm 20%)');

  console.log(`\n  KẾT QUẢ: ${passed}/${total} TESTS PASS (${((passed / total) * 100).toFixed(0)}%)\n`);
  return passed === total;
}

if (process.argv[1]?.endsWith('booking_service.test.mjs')) {
  runBookingServiceTests().then((ok) => process.exit(ok ? 0 : 1));
}
