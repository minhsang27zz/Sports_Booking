/**
 * UNIT & INTEGRATION TEST: 4-AI-SERVICE
 * File: datasets-and-tests/unit-integration-tests/ai_service.test.mjs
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

export async function runAiServiceTests() {
  console.log(`\n======================================================`);
  console.log(`  TEST SUITE: 4-AI-SERVICE`);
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

  // 1. Chatbot AI nhận diện ngôn ngữ tiếng Việt
  const chatRes = await request('/api/ai/chat', {
    method: 'POST',
    body: {
      message: 'Xin chào, tôi muốn tìm sân bóng đá hôm nay',
      userId: 1,
    },
  });
  const botReply = chatRes.data?.response || chatRes.data?.reply || chatRes.data?.message;
  assert(chatRes.status === 200 && botReply, 'Trợ lý AI trả lời câu lệnh ngôn ngữ tự nhiên tiếng Việt thành công');

  // 2. Dự báo nhu cầu đặt sân (Demand Forecasting)
  const forecastRes = await request('/api/ai/forecast?field_id=1&target_date=2026-10-23&target_hour=18&weather=sunny');
  assert(forecastRes.status === 200 && typeof forecastRes.data?.occupancy_rate === 'number', 'Mô hình học máy dự báo nhu cầu lấp đầy thành công qua Gateway (/api/ai/forecast)');

  // 3. Kiểm tra ràng buộc Định giá động: Giờ cao điểm và Khóa giá trần 110%
  const peakPriceRes = await request('/api/ai/dynamic-pricing', {
    method: 'POST',
    body: {
      field_id: 1,
      base_price: 200000,
      slot_date: '2026-10-23',
      slot_hour: 18,
      weather: 'sunny',
    },
  });
  assert(
    peakPriceRes.status === 200 && peakPriceRes.data?.final_price <= 220000,
    `Định giá động tuân thủ Giá trần 110%: final_price (${peakPriceRes.data?.final_price}đ) <= 220,000đ`
  );

  // 4. Kiểm tra ràng buộc Định giá động: Giờ thấp điểm và Khóa giá sàn 60%
  const offPeakRes = await request('/api/ai/dynamic-pricing', {
    method: 'POST',
    body: {
      field_id: 1,
      base_price: 200000,
      slot_date: '2026-10-23',
      slot_hour: 11,
      weather: 'sunny',
    },
  });
  assert(
    offPeakRes.status === 200 && offPeakRes.data?.final_price >= 120000,
    `Định giá động tuân thủ Giá sàn 60%: final_price (${offPeakRes.data?.final_price}đ) >= 120,000đ`
  );

  // 5. Kiểm tra phân quyền gọi Tool của AI Agent: Chặn User thường không có quyền admin phê duyệt cấu hình giá
  const toolAuthRes = await request('/api/ai/admin/pricing-config/approve', {
    method: 'POST',
    body: {
      field_id: 1,
      applied_date: '2026-10-23',
      approved: true,
      note: 'Duyệt bảng giá',
    },
  });
  const isUnauthorized = toolAuthRes.status === 403;
  assert(isUnauthorized, 'Phân quyền AI Agent: Chặn người dùng thường tự ý kích hoạt Tool phê duyệt giá quản trị (/api/ai/admin/pricing-config/approve: 403 Forbidden)');

  console.log(`\n  KẾT QUẢ: ${passed}/${total} TESTS PASS (${((passed / total) * 100).toFixed(0)}%)\n`);
  return passed === total;
}

if (process.argv[1]?.endsWith('ai_service.test.mjs')) {
  runAiServiceTests().then((ok) => process.exit(ok ? 0 : 1));
}
