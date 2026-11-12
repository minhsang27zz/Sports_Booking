/**
 * SPORTY MICROSERVICES - AUTOMATED TEST SUITE (PHASE 8)
 * Test Suite: Concurrency 50 Holds Spec (Double-Booking Prevention)
 * File: datasets-and-tests/automated-tests/concurrency_50_holds.spec.ts
 *
 * Mục tiêu:
 * - Bắn đồng thời 50 requests giữ sân (POST /api/booking-holds/hold) vào cùng 1 sân và 1 khung giờ.
 * - Xác minh cơ chế SERIALIZABLE Transaction & UPDLOCK, HOLDLOCK của MSSQL.
 * - Đảm bảo chỉ đúng 01 request thành công (200 OK / 201 Created), 49 requests còn lại bị từ chối (409 Conflict).
 * - Kiểm tra không có trạng thái Double Booking.
 */

import axios from 'axios';

interface HoldRequestPayload {
  fieldId: number;
  userId: number;
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

interface HoldResponseData {
  success?: boolean;
  holdToken?: string;
  message?: string;
  expiresAt?: string;
}

export async function runConcurrency50HoldsTest(): Promise<{
  success: boolean;
  totalRequests: number;
  successfulHolds: number;
  rejectedHolds: number;
  errorMessages: string[];
}> {
  const GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:5000';
  const targetUrl = `${GATEWAY_URL}/api/booking-holds/hold`;

  // Thiết lập khung giờ ngẫu nhiên trong tương lai để tránh trùng dữ liệu cũ
  const randDay = 10 + Math.floor(Math.random() * 18);
  const testDate = `2027-02-${String(randDay).padStart(2, '0')}`;
  const randomHour = Math.floor(Math.random() * 8) + 14; // 14:00 - 22:00
  const startTime = `${String(randomHour).padStart(2, '0')}:00`;
  const endTime = `${String(randomHour + 1).padStart(2, '0')}:00`;
  const targetFieldId = 1;

  console.log(`\n======================================================================`);
  console.log(`  BẮT ĐẦU KIỂM THỬ ĐỒNG THỜI 50 YÊU CẦU GIỮ SÂN (CHỐNG DOUBLE-BOOKING)`);
  console.log(`  Mục tiêu: Sân #${targetFieldId} | Ngày: ${testDate} | Khung giờ: ${startTime} - ${endTime}`);
  console.log(`  Endpoint: ${targetUrl}`);
  console.log(`======================================================================\n`);

  const CONCURRENT_REQUESTS = 50;
  const requests: Promise<{ index: number; status: number; data: any; durationMs: number }>[] = [];

  const startTimeStamp = Date.now();

  for (let i = 1; i <= CONCURRENT_REQUESTS; i++) {
    const payload: HoldRequestPayload = {
      fieldId: targetFieldId,
      userId: 100 + i, // 50 users khác nhau đồng thời gửi request
      date: testDate,
      startTime: startTime,
      endTime: endTime,
      durationMinutes: 10,
    };

    const reqPromise = (async () => {
      const reqStart = Date.now();
      try {
        const response = await axios.post<HoldResponseData>(targetUrl, payload, {
          timeout: 15000,
          headers: { 'Content-Type': 'application/json' },
        });
        return {
          index: i,
          status: response.status,
          data: response.data,
          durationMs: Date.now() - reqStart,
        };
      } catch (err: any) {
        return {
          index: i,
          status: err.response?.status || 500,
          data: err.response?.data || { message: err.message },
          durationMs: Date.now() - reqStart,
        };
      }
    })();

    requests.push(reqPromise);
  }

  // Bắn đồng thời toàn bộ 50 requests
  const results = await Promise.all(requests);
  const totalDuration = Date.now() - startTimeStamp;

  let successfulHolds = 0;
  let rejectedHolds = 0;
  let serverErrors = 0;
  let winningToken = '';
  let winningUserId = 0;
  const errorMessages: string[] = [];

  for (const res of results) {
    if (res.status === 200 || res.status === 201) {
      successfulHolds++;
      winningToken = res.data?.holdToken || 'UNKNOWN_TOKEN';
      winningUserId = 100 + res.index;
    } else if (res.status === 409 || res.status === 400) {
      rejectedHolds++;
    } else {
      serverErrors++;
      errorMessages.push(`Request #${res.index} returned unexpected status ${res.status}: ${JSON.stringify(res.data)}`);
    }
  }

  console.log(`--- KẾT QUẢ XỬ LÝ 50 YÊU CẦU ĐỒNG THỜI ---`);
  console.log(`- Tổng thời gian hoàn tất: ${totalDuration}ms (Trung bình: ${(totalDuration / CONCURRENT_REQUESTS).toFixed(1)}ms/req)`);
  console.log(`- Số yêu cầu thành công (HTTP 200/201): ${successfulHolds}`);
  console.log(`- Số yêu cầu bị từ chối do xung đột (HTTP 409/400): ${rejectedHolds}`);
  console.log(`- Số lỗi hệ thống (HTTP 500+): ${serverErrors}`);

  if (successfulHolds === 1) {
    console.log(`- Người chiến thắng giữ sân: User #${winningUserId}`);
    console.log(`- Mã giữ chỗ phát hành (Hold Token): ${winningToken}`);
  }

  // Kiểm tra điều kiện nghiệm thu: Chỉ DUY NHẤT 1 request thành công
  const isPassed = successfulHolds === 1 && rejectedHolds === 49 && serverErrors === 0;

  if (isPassed) {
    console.log(`\n>>> ĐẠT TIÊU CHUẨN NGHIỆM THU: Cơ chế khóa DB Lock (UPDLOCK, HOLDLOCK) ngăn chặn 100% Double Booking! <<<\n`);
  } else {
    console.error(`\n>>> THẤT BẠI: Số lượng giữ sân thành công là ${successfulHolds} (Yêu cầu đúng 1)! <<<\n`);
  }

  return {
    success: isPassed,
    totalRequests: CONCURRENT_REQUESTS,
    successfulHolds,
    rejectedHolds,
    errorMessages,
  };
}

// Cho phép chạy trực tiếp qua ts-node hoặc node
if (typeof require !== 'undefined' && require.main === module) {
  runConcurrency50HoldsTest()
    .then((result) => {
      process.exit(result.success ? 0 : 1);
    })
    .catch((err) => {
      console.error('Lỗi nghiêm trọng khi chạy Concurrency Test:', err);
      process.exit(1);
    });
}
