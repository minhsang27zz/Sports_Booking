/**
 * SPORTY MICROSERVICES - ALL UNIT & INTEGRATION TESTS RUNNER
 * File: datasets-and-tests/unit-integration-tests/run_all_tests.mjs
 *
 * Điều phối thực thi tự động toàn bộ Unit/Integration Test Suites của 4 Microservices:
 * 1. 1-identity-catalog-service (Auth, RBAC, Parameterized Queries)
 * 2. 2-booking-service (Hold, Single-use QR, Anti-Double Booking)
 * 3. 3-payment-service (VietQR, SePay Webhook, Idempotency)
 * 4. 4-ai-service (AI Chat, Dynamic Pricing Bounds, Demand Forecasting, Tool Permissions)
 */

import { runIdentityCatalogTests } from './identity_catalog.test.mjs';
import { runBookingServiceTests } from './booking_service.test.mjs';
import { runPaymentServiceTests } from './payment_service.test.mjs';
import { runAiServiceTests } from './ai_service.test.mjs';

async function runAll() {
  console.log(`\n======================================================================`);
  console.log(`  BẮT ĐẦU CHẠY TOÀN BỘ UNIT & INTEGRATION TESTS CỦA 04 MICROSERVICES`);
  console.log(`======================================================================`);

  const t0 = Date.now();

  const res1 = await runIdentityCatalogTests();
  const res2 = await runBookingServiceTests();
  const res3 = await runPaymentServiceTests();
  const res4 = await runAiServiceTests();

  const totalTime = ((Date.now() - t0) / 1000).toFixed(2);
  const allSuccess = res1 && res2 && res3 && res4;

  console.log(`\n======================================================================`);
  console.log(`  TỔNG KẾT BÁO CÁO TOÀN DIỆN UNIT & INTEGRATION TEST (PHASE 8):`);
  console.log(`  - 1-Identity-Catalog-Service: ${res1 ? 'PASS (100%)' : 'FAIL'}`);
  console.log(`  - 2-Booking-Service:          ${res2 ? 'PASS (100%)' : 'FAIL'}`);
  console.log(`  - 3-Payment-Service:          ${res3 ? 'PASS (100%)' : 'FAIL'}`);
  console.log(`  - 4-AI-Service:               ${res4 ? 'PASS (100%)' : 'FAIL'}`);
  console.log(`  - Tổng thời gian thực thi:    ${totalTime}s`);
  console.log(`  - Kết quả chung cuộc:         ${allSuccess ? 'TẤT CẢ TEST ĐỀU ĐẠT CHUẨN (100% PASS)' : 'CÓ TEST THẤT BẠI'}`);
  console.log(`======================================================================\n`);

  process.exit(allSuccess ? 0 : 1);
}

runAll();
