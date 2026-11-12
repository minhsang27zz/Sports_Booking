// =====================================================================
// AUTOMATED TEST SUITE: GIAI ĐOẠN 6 - DEMAND FORECASTING & DYNAMIC PRICING (A3)
// =====================================================================

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

const GATEWAY_URL = 'http://localhost:5000';
const AI_DIRECT_URL = 'http://localhost:5004';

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

// Helper tạo JWT token test
function createTestToken(role = 'admin') {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    id: 999,
    username: `test_${role}`,
    role: role,
    exp: Math.floor(Date.now() / 1000) + 3600
  })).toString('base64url');
  
  // Note: Dùng key bí mật khớp JWT_SECRET trong .env
  const secret = process.env.JWT_SECRET || 'sporty_jwt_super_secret_key_2026';
  const crypto = awaitImportCrypto();
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}

let _crypto = null;
function awaitImportCrypto() {
  if (!_crypto) {
    // Dynamic import synchro trick or require
    const { createHmac } = awaitImportNodeCrypto();
    _crypto = { createHmac };
  }
  return _crypto;
}

import nodeCrypto from 'crypto';
function awaitImportNodeCrypto() {
  return nodeCrypto;
}

async function runPhase6Tests() {
  console.log('='.repeat(80));
  console.log('🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG GIAI ĐOẠN 6: DEMAND FORECASTING & DYNAMIC PRICING');
  console.log('='.repeat(80));

  // -------------------------------------------------------------------
  // BƯỚC 0: KIỂM TRA BẢO TOÀN FRONTEND
  // -------------------------------------------------------------------
  console.log('\n🔍 BƯỚC 0: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN FRONTEND (ZERO-TOUCH RULE)');
  try {
    const diff = execSync('git diff --name-only frontend/', { cwd: ROOT_DIR, encoding: 'utf-8' }).trim();
    assert(diff === '', 'Thư mục frontend/ được bảo toàn nguyên vẹn 100%, không bị sửa đổi', diff ? `Tệp bị sửa: ${diff}` : '');
  } catch (err) {
    assert(false, 'Kiểm tra git diff frontend/', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 1: BỘ DỮ LIỆU & TIỀN XỬ LÝ THEO THỜI GIAN
  // -------------------------------------------------------------------
  console.log('\n📊 NHIỆM VỤ 1: KIỂM TRA BỘ DỮ LIỆU VÀ TIỀN XỬ LÝ THEO THỜI GIAN (DATASET & PREPROCESSOR)');
  const datasetPath1 = path.join(ROOT_DIR, 'services/4-ai-service/datasets-and-tests/datasets/historical_simulated_bookings.csv');
  const datasetPath2 = path.join(ROOT_DIR, 'datasets-and-tests/datasets/historical_simulated_bookings.csv');
  
  assert(fs.existsSync(datasetPath1) || fs.existsSync(datasetPath2), 'Tệp historical_simulated_bookings.csv tồn tại');
  
  const activeDatasetPath = fs.existsSync(datasetPath1) ? datasetPath1 : datasetPath2;
  const content = fs.readFileSync(activeDatasetPath, 'utf-8');
  const lines = content.trim().split('\n');
  const rowCount = lines.length - 1; // trừ header
  assert(rowCount === 18360, `Bộ dữ liệu đạt chuẩn chính xác 18.360 dòng (Thực tế: ${rowCount})`);

  const header = lines[0];
  const requiredCols = ['field_id', 'branch_id', 'booking_date', 'booking_hour', 'occupancy_rate', 'bookings_count', 'is_weekend', 'weather_condition'];
  const hasAllCols = requiredCols.every(col => header.includes(col));
  assert(hasAllCols, `Tập dữ liệu chứa đầy đủ các đặc trưng bắt buộc: ${requiredCols.join(', ')}`);

  // -------------------------------------------------------------------
  // NHIỆM VỤ 2: ĐÁNH GIÁ MAE / WAPE GIỮA LINEAR REGRESSION VÀ RANDOM FOREST
  // -------------------------------------------------------------------
  console.log('\n📈 NHIỆM VỤ 2: SO SÁNH HIỆU NĂNG MÔ HÌNH HỌC MÁY (EVALUATOR MAE / WAPE)');
  try {
    const res = await fetch(`${AI_DIRECT_URL}/api/ai/model-comparison`);
    const data = await res.json();
    
    assert(res.status === 200, 'API /api/ai/model-comparison phản hồi HTTP 200');
    assert(data.baseline_linear_regression && data.random_forest, 'Trả về kết quả của cả Linear Regression và Random Forest');
    
    const linearMae = data.baseline_linear_regression.mae;
    const rfMae = data.random_forest.mae;
    const linearWape = data.baseline_linear_regression.wape_percent;
    const rfWape = data.random_forest.wape_percent;
    const r2Score = data.random_forest.r2_score;

    console.log(`     • Linear Regression: MAE = ${linearMae}, WAPE = ${linearWape}%`);
    console.log(`     • Random Forest    : MAE = ${rfMae}, WAPE = ${rfWape}%, R2 = ${r2Score}`);

    assert(rfMae < linearMae, `Random Forest có MAE thấp hơn Baseline (${rfMae} < ${linearMae})`);
    assert(rfWape < linearWape, `Random Forest có WAPE thấp hơn Baseline (${rfWape}% < ${linearWape}%)`);
    assert(r2Score >= 0.90, `Random Forest đạt hệ số R2 >= 0.90 (Thực tế: ${r2Score})`);
    assert(data.comparison_summary && data.comparison_summary.mae_reduction_percent > 40, `Random Forest giảm MAE > 40% so với Baseline (Thực tế: ${data.comparison_summary?.mae_reduction_percent}%)`);
  } catch (err) {
    assert(false, 'Gọi API /api/ai/model-comparison', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 3: DỰ BÁO CAO/THẤP ĐIỂM & LƯU BẢNG FORECASTS
  // -------------------------------------------------------------------
  console.log('\n🔮 NHIỆM VỤ 3: DỰ BÁO KHUNG GIỜ CAO/THẤP ĐIỂM & LƯU TRỮ CSDL FORECASTS');
  try {
    // Test qua Gateway
    const resPeak = await fetch(`${GATEWAY_URL}/api/ai/forecast?field_id=1&date=2026-11-15&hour=19&weather=sunny`);
    const dataPeak = await resPeak.json();
    assert(resPeak.status === 200, 'API /api/ai/forecast qua Gateway phản hồi HTTP 200');
    assert(dataPeak.field_id === 1 && dataPeak.target_hour === 19, 'Dự báo đúng sân và khung giờ');
    assert(['peak', 'high'].includes(dataPeak.demand_level), `Nhận diện chính xác khung giờ vàng 19h là peak/high (Thực tế: ${dataPeak.demand_level})`);

    // Test giờ thấp điểm 11h trưa
    const resLow = await fetch(`${GATEWAY_URL}/api/ai/forecast?field_id=1&date=2026-11-16&hour=11&weather=sunny`);
    const dataLow = await resLow.json();
    assert(['low', 'very_low', 'medium'].includes(dataLow.demand_level), `Nhận diện giờ trưa là low/very_low/medium (Thực tế: ${dataLow.demand_level})`);

    // Test dự báo 24h cả ngày (full_day)
    const resFull = await fetch(`${GATEWAY_URL}/api/ai/forecast?field_id=1&date=2026-11-15&full_day=true`);
    const dataFull = await resFull.json();
    assert(dataFull.hourly_timeline && dataFull.hourly_timeline.length === 17, `Dự báo full-day trả về đầy đủ 17 khung giờ từ 6h đến 22h (Thực tế: ${dataFull.hourly_timeline?.length})`);
    assert(dataFull.peak_hours_list && dataFull.peak_hours_list.length > 0, 'Xác định được danh sách các khung giờ cao điểm trong ngày');
  } catch (err) {
    assert(false, 'Kiểm thử dự báo nhu cầu đặt sân', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 4: TÍCH HỢP THỜI TIẾT OPENWEATHERMAP API & FALLBACK
  // -------------------------------------------------------------------
  console.log('\n🌦️ NHIỆM VỤ 4: TÍCH HỢP DỮ LIỆU THỜI TIẾT OPENWEATHERMAP API & CACHE/FALLBACK');
  try {
    const resWeather = await fetch(`${GATEWAY_URL}/api/ai/weather?branch_id=1`);
    const weatherData = await resWeather.json();
    assert(resWeather.status === 200, 'API /api/ai/weather qua Gateway phản hồi HTTP 200');
    assert(weatherData.branch_id === 1, 'Lấy đúng thời tiết của chi nhánh Quận 1');
    assert(weatherData.weather_condition && ['sunny', 'rainy', 'cloudy'].includes(weatherData.weather_condition), `Điều kiện thời tiết chuẩn hóa (Thực tế: ${weatherData.weather_condition})`);
    assert(typeof weatherData.temperature_c === 'number', `Nhiệt độ hợp lệ: ${weatherData.temperature_c}°C`);
    assert(weatherData.source === 'openweathermap_api' || weatherData.source === 'fallback_offline', `Nguồn dữ liệu có kiểm soát an toàn: ${weatherData.source}`);
  } catch (err) {
    assert(false, 'Kiểm thử API thời tiết OpenWeatherMap', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 5: RULE ENGINE ĐỊNH GIÁ ĐỘNG (6 QUY TẮC & SÀN 60% / TRẦN 110%)
  // -------------------------------------------------------------------
  console.log('\n⚖️ NHIỆM VỤ 5: BỘ LUẬT ĐỊNH GIÁ ĐỘNG (RULE ENGINE) & KIỂM SOÁT GIÁ SÀN/TRẦN');
  try {
    const basePrice = 200000;

    // Tình huống 1: Trời mưa đối với sân ngoài trời (Field 1 - Sân bóng đá ngoài trời) -> RULE_1_BAD_WEATHER
    const resR1 = await fetch(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field_id: 1, base_price: basePrice, slot_date: '2026-11-18', slot_hour: 15, weather: 'rainy' })
    });
    const dataR1 = await resR1.json();
    assert(dataR1.applied_rule?.id === 'RULE_1_BAD_WEATHER', `Quy tắc kích hoạt: RULE_1_BAD_WEATHER (Thực tế: ${dataR1.applied_rule?.id})`);
    assert(dataR1.final_price < basePrice, `Giá giảm kích cầu khi trời mưa (${dataR1.final_price.toLocaleString()}đ < ${basePrice.toLocaleString()}đ)`);
    assert(dataR1.final_price >= basePrice * 0.60, `Tuân thủ giá sàn >= 60% (${dataR1.final_price} >= ${basePrice * 0.60})`);

    // Tình huống 2: Khung giờ cao điểm 18h -> RULE_2_PEAK_HOUR
    const resR2 = await fetch(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field_id: 1, base_price: basePrice, slot_date: '2026-11-18', slot_hour: 18, weather: 'sunny' })
    });
    const dataR2 = await resR2.json();
    assert(dataR2.applied_rule?.id === 'RULE_2_PEAK_HOUR', `Quy tắc kích hoạt: RULE_2_PEAK_HOUR (Thực tế: ${dataR2.applied_rule?.id})`);
    assert(dataR2.final_price > basePrice, `Phụ thu giờ cao điểm (${dataR2.final_price.toLocaleString()}đ > ${basePrice.toLocaleString()}đ)`);
    assert(dataR2.final_price <= basePrice * 1.10, `Tuân thủ giá trần <= 110% (${dataR2.final_price} <= ${basePrice * 1.10})`);

    // Tình huống 3: Giờ thấp điểm giữa tuần 11h -> RULE_4_LOW_OCCUPANCY
    const resR4 = await fetch(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field_id: 1, base_price: basePrice, slot_date: '2026-11-18', slot_hour: 11, weather: 'sunny' })
    });
    const dataR4 = await resR4.json();
    assert(dataR4.applied_rule?.id === 'RULE_4_LOW_OCCUPANCY', `Quy tắc kích hoạt: RULE_4_LOW_OCCUPANCY (Thực tế: ${dataR4.applied_rule?.id})`);
    assert(dataR4.final_price < basePrice, `Giảm giá giờ thấp điểm (${dataR4.final_price.toLocaleString()}đ < ${basePrice.toLocaleString()}đ)`);
    assert(dataR4.final_price >= basePrice * 0.60, `Tuân thủ giá sàn 60% (${dataR4.final_price} >= ${basePrice * 0.60})`);

    // Tình huống 4: Sân trong nhà khi trời mưa (Field 2 - Cầu lông trong nhà) -> RULE_5_INDOOR_RAINY
    const resR5 = await fetch(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ field_id: 2, base_price: 80000, slot_date: '2026-11-18', slot_hour: 18, weather: 'rainy' })
    });
    const dataR5 = await resR5.json();
    assert(dataR5.applied_rule?.id === 'RULE_5_INDOOR_RAINY' || dataR5.applied_rule?.id === 'RULE_2_PEAK_HOUR', `Quy tắc kích hoạt hợp lý cho sân trong nhà: ${dataR5.applied_rule?.id}`);
    assert(dataR5.final_price <= 80000 * 1.10, `Tuân thủ giá trần 110% cho sân trong nhà`);

    // Tình huống 5: Kiểm tra tra cứu PricingLogs
    const resLogs = await fetch(`${GATEWAY_URL}/api/ai/pricing-logs?limit=5`);
    const dataLogs = await resLogs.json();
    assert(resLogs.status === 200 && dataLogs.success, 'API /api/ai/pricing-logs phản hồi HTTP 200');
    assert(dataLogs.logs && dataLogs.logs.length > 0, `Đã ghi nhận ${dataLogs.logs?.length} bản ghi vào bảng pricing_logs trên MSSQL`);
    const latestLog = dataLogs.logs[0];
    assert(latestLog.reason && latestLog.final_price, 'PricingLogs lưu chi tiết lý do đề xuất và giá cuối cùng');
  } catch (err) {
    assert(false, 'Kiểm thử Rule Engine Định giá động', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 6: MÔ PHỎNG 3.060 KHUNG GIỜ VÀ BÁO CÁO KHOA HỌC DỮ LIỆU
  // -------------------------------------------------------------------
  console.log('\n📑 NHIỆM VỤ 6: MÔ PHỎNG 3.060 KHUNG GIỜ & XUẤT BÁO CÁO MODEL-COMPARISON-REPORT.MD');
  try {
    const resSim = await fetch(`${GATEWAY_URL}/api/ai/pricing-simulation?days=30`);
    const dataSim = await resSim.json();
    assert(resSim.status === 200, 'API /api/ai/pricing-simulation qua Gateway phản hồi HTTP 200');
    assert(dataSim.total_slots_simulated === 3060, `Tổng số khung giờ mô phỏng chính xác 3.060 slots (Thực tế: ${dataSim.total_slots_simulated})`);
    assert(dataSim.rule_activation_statistics?.length === 6, 'Thống kê đầy đủ 6 quy tắc nghiệp vụ');
    
    const occGain = dataSim.impact_comparison?.occupancy_gain_percent;
    const revGrowth = dataSim.impact_comparison?.revenue_growth_percent;
    console.log(`     • Tỷ lệ lấp đầy: Tăng thêm +${occGain}%`);
    console.log(`     • Doanh thu ước tính: Tăng trưởng +${revGrowth}%`);
    
    assert(occGain > 0, `Định giá động giúp tăng tỷ lệ lấp đầy (+${occGain}%)`);
    assert(revGrowth > 0, `Định giá động giúp thúc đẩy doanh thu tăng trưởng (+${revGrowth}%)`);

    // Kiểm tra tệp tài liệu docs/model-comparison-report.md
    const reportPath = path.join(ROOT_DIR, 'docs/model-comparison-report.md');
    assert(fs.existsSync(reportPath), 'Tệp docs/model-comparison-report.md tồn tại');
    const mdText = fs.readFileSync(reportPath, 'utf-8');
    assert(mdText.includes('Linear Regression') && mdText.includes('Random Forest'), 'Báo cáo có bảng so sánh Linear Regression và Random Forest');
    assert(mdText.includes('RULE_1_BAD_WEATHER') && mdText.includes('RULE_6_DEFAULT_BASE'), 'Báo cáo có bảng thống kê kích hoạt 6 quy tắc');
    assert(mdText.includes('Giá sàn bảo vệ (Floor Limit 60%)') && mdText.includes('Giá trần bảo vệ (Ceiling Limit 110%)'), 'Báo cáo khẳng định tuân thủ giá sàn 60% và giá trần 110%');
  } catch (err) {
    assert(false, 'Kiểm thử kịch bản mô phỏng 3.060 slots', err.message);
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 7: PHÂN QUYỀN RBAC PHÊ DUYỆT CẤU HÌNH GIÁ
  // -------------------------------------------------------------------
  console.log('\n🔐 NHIỆM VỤ 7: PHÂN QUYỀN RBAC PHÊ DUYỆT BẢNG GIÁ ĐỘNG CHO CHỦ SÂN');
  try {
    const adminToken = createTestToken('admin');
    const userToken = createTestToken('user');

    // 1. User thường phê duyệt -> Phải bị 403 Forbidden
    const resUser = await fetch(`${GATEWAY_URL}/api/ai/admin/pricing-config/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${userToken}`
      },
      body: JSON.stringify({ field_id: 1, applied_date: '2026-11-20', approved: true })
    });
    assert(resUser.status === 403, `Chặn User thường phê duyệt giá: HTTP 403 Forbidden (Thực tế: ${resUser.status})`);

    // 2. Chủ sân (Admin) phê duyệt -> Phải thành công HTTP 200
    const resAdmin = await fetch(`${GATEWAY_URL}/api/ai/admin/pricing-config/approve`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${adminToken}`
      },
      body: JSON.stringify({ field_id: 1, applied_date: '2026-11-20', approved: true, note: 'Admin duyệt bảng giá cuối tuần' })
    });
    const dataAdmin = await resAdmin.json();
    assert(resAdmin.status === 200 && dataAdmin.success, `Chủ sân (Admin) phê duyệt giá thành công: HTTP 200`);
    assert(dataAdmin.approved_by_role === 'admin', 'Ghi nhận đúng vai trò người phê duyệt');
  } catch (err) {
    assert(false, 'Kiểm thử phân quyền RBAC phê duyệt giá', err.message);
  }

  // -------------------------------------------------------------------
  // TỔNG KẾT
  // -------------------------------------------------------------------
  console.log('\n' + '='.repeat(80));
  console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 6: ${passedTests}/${totalTests} TESTS PASS (${(passedTests/totalTests*100).toFixed(1)}%)`);
  console.log('='.repeat(80));

  if (failedTests > 0) {
    console.error(`💥 CÓ ${failedTests} TEST BỊ THẤT BẠI!`);
    process.exit(1);
  } else {
    console.log('🎉 TẤT CẢ CÁC TIÊU CHÍ NGHIỆM THU GIAI ĐOẠN 6 ĐÃ HOÀN THÀNH XUẤT SẮC 100%!');
    process.exit(0);
  }
}

runPhase6Tests();
