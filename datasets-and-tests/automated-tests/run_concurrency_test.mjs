/**
 * Concurrency 50 Holds Runner (Node.js ESM)
 * Executable runner for concurrency_50_holds.spec.ts logic
 */
import http from 'http';

const GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:5000';

async function postJSON(urlStr, data) {
  const url = new URL(urlStr);
  const postData = JSON.stringify(data);
  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        timeout: 15000,
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => {
          let parsed = {};
          try {
            parsed = JSON.parse(body);
          } catch (_) {
            parsed = { raw: body };
          }
          resolve({ status: res.statusCode, data: parsed });
        });
      }
    );
    req.on('error', (err) => {
      resolve({ status: 500, data: { message: err.message } });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 504, data: { message: 'Timeout' } });
    });
    req.write(postData);
    req.end();
  });
}

export async function runConcurrencyTest() {
  const randDay = 10 + Math.floor(Math.random() * 18);
  const testDate = `2027-02-${String(randDay).padStart(2, '0')}`;
  const randomHour = Math.floor(Math.random() * 8) + 14;
  const startTime = `${String(randomHour).padStart(2, '0')}:00`;
  const endTime = `${String(randomHour + 1).padStart(2, '0')}:00`;
  const targetFieldId = 1;

  console.log(`\n======================================================================`);
  console.log(`  BẮT ĐẦU KIỂM THỬ ĐỒNG THỜI 50 YÊU CẦU GIỮ SÂN (CHỐNG DOUBLE-BOOKING)`);
  console.log(`  Mục tiêu: Sân #${targetFieldId} | Ngày: ${testDate} | Khung giờ: ${startTime} - ${endTime}`);
  console.log(`  Cổng API Gateway: ${GATEWAY_URL}`);
  console.log(`======================================================================\n`);

  const CONCURRENT_REQUESTS = 50;
  const requests = [];

  const startStamp = Date.now();
  for (let i = 1; i <= CONCURRENT_REQUESTS; i++) {
    const payload = {
      fieldId: targetFieldId,
      userId: 100 + i,
      date: testDate,
      startTime: startTime,
      endTime: endTime,
      durationMinutes: 10,
    };
    requests.push(postJSON(`${GATEWAY_URL}/api/booking-holds/hold`, payload));
  }

  const results = await Promise.all(requests);
  const totalDuration = Date.now() - startStamp;

  let successfulHolds = 0;
  let rejectedHolds = 0;
  let serverErrors = 0;
  let winningToken = '';

  results.forEach((res, idx) => {
    if (res.status === 200 || res.status === 201) {
      successfulHolds++;
      winningToken = res.data?.holdToken || 'TOKEN_ACQUIRED';
    } else if (res.status === 409 || res.status === 400) {
      rejectedHolds++;
    } else {
      serverErrors++;
      console.warn(`Request #${idx + 1} unexpected status ${res.status}:`, res.data);
    }
  });

  console.log(`--- KẾT QUẢ XỬ LÝ 50 YÊU CẦU ĐỒNG THỜI ---`);
  console.log(`- Tổng thời gian hoàn tất: ${totalDuration}ms (Trung bình: ${(totalDuration / CONCURRENT_REQUESTS).toFixed(1)}ms/req)`);
  console.log(`- Số yêu cầu thành công (HTTP 200/201): ${successfulHolds}`);
  console.log(`- Số yêu cầu bị từ chối do xung đột (HTTP 409/400): ${rejectedHolds}`);
  console.log(`- Số lỗi máy chủ (HTTP 500+): ${serverErrors}`);

  if (successfulHolds === 1) {
    console.log(`- Mã giữ chỗ phát hành (Hold Token): ${winningToken}`);
  }

  const isPassed = successfulHolds === 1 && rejectedHolds === 49 && serverErrors === 0;
  if (isPassed) {
    console.log(`\n>>> [PASS] ĐẠT TIÊU CHUẨN NGHIỆM THU: Ngăn chặn 100% Double Booking! <<<\n`);
  } else {
    console.error(`\n>>> [FAIL] THẤT BẠI: Số lượng giữ sân thành công là ${successfulHolds} (Cần đúng 1)! <<<\n`);
  }

  return isPassed;
}

if (process.argv[1]?.endsWith('run_concurrency_test.mjs')) {
  runConcurrencyTest().then((pass) => process.exit(pass ? 0 : 1));
}
