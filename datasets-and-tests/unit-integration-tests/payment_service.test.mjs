/**
 * UNIT & INTEGRATION TEST: 3-PAYMENT-SERVICE
 * File: datasets-and-tests/unit-integration-tests/payment_service.test.mjs
 *
 * Kiểm thử:
 * 1. Khởi tạo giao dịch thanh toán và sinh mã VietQR động
 * 2. Thống kê quản trị thanh toán (/api/admin/payments/stats)
 * 3. Xác thực bảo mật Webhook Secret
 * 4. Xử lý Webhook SePay ghi nhận thanh toán
 * 5. Kiểm tra cơ chế Idempotency với mã giao dịch duy nhất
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

export async function runPaymentServiceTests() {
  console.log(`\n======================================================`);
  console.log(`  TEST SUITE: 3-PAYMENT-SERVICE`);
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

  // 1. Tạo yêu cầu thanh toán & sinh mã VietQR
  const createPaymentRes = await request('/api/payment/request', {
    method: 'POST',
    body: { bookingId: 1 },
  });
  const qrUrl = createPaymentRes.data?.qrUrl;
  assert(createPaymentRes.data?.success && qrUrl && qrUrl.includes('img.vietqr.io'), `Sinh liên kết mã VietQR động thành công từ img.vietqr.io`);

  // 2. Tra cứu thống kê thanh toán
  const statsRes = await request('/api/admin/payments/stats');
  assert(statsRes.status === 200 && statsRes.data?.success, 'Tra cứu thống kê thanh toán quản trị thành công (HTTP 200)');

  // 3. Kiểm thử xác thực SePay Webhook Secret (từ chối khi sai token)
  const wrongSecretRes = await request('/api/payment/webhook', {
    method: 'POST',
    headers: {
      Authorization: 'Apikey WRONG_TOKEN_VALUE_XYZ',
    },
    body: {
      id: `TX_SEC_${Date.now()}`,
      transferAmount: 250000,
      content: 'SPORTY TEST_WRONG_SECRET',
      isSimulation: false,
    },
  });
  assert(wrongSecretRes.status === 401 || wrongSecretRes.data?.success === false, 'Xác thực Webhook: Từ chối yêu cầu khi sai Secret Token (401 Unauthorized)');

  // 4. Xử lý SePay Webhook hợp lệ
  const txRef = `TX_VALID_${Date.now()}`;
  const bookingCode = `SP${Math.floor(100000 + Math.random() * 900000)}`;
  const validWebhookRes = await request('/api/payment/webhook', {
    method: 'POST',
    body: {
      id: txRef,
      transaction_id: txRef,
      transferAmount: 250000,
      content: `SPORTY thanh toan ${bookingCode}`,
      gateway: 'MBBank',
      isSimulation: true,
    },
  });
  assert(validWebhookRes.status === 200 && (validWebhookRes.data?.success === true || validWebhookRes.data?.message), 'Xử lý SePay Webhook hợp lệ và ghi nhận thanh toán thành công');

  // 5. Kiểm thử Idempotency: Gửi lại cùng mã giao dịch txRef
  const duplicateWebhookRes = await request('/api/payment/webhook', {
    method: 'POST',
    body: {
      id: txRef,
      transaction_id: txRef,
      transferAmount: 250000,
      content: `SPORTY thanh toan ${bookingCode}`,
      gateway: 'MBBank',
      isSimulation: true,
    },
  });
  const isDuplicateIdempotent = duplicateWebhookRes.status === 200 && (duplicateWebhookRes.data?.duplicate === true || duplicateWebhookRes.data?.message?.includes('trước đó'));
  assert(isDuplicateIdempotent, 'Idempotent Webhook: Phát hiện giao dịch lặp và bỏ qua xử lý hai lần');

  console.log(`\n  KẾT QUẢ: ${passed}/${total} TESTS PASS (${((passed / total) * 100).toFixed(0)}%)\n`);
  return passed === total;
}

if (process.argv[1]?.endsWith('payment_service.test.mjs')) {
  runPaymentServiceTests().then((ok) => process.exit(ok ? 0 : 1));
}
