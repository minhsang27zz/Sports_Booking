import crypto from 'crypto';

const GATEWAY_URL = 'http://localhost:5000';
const JWT_SECRET = 'sporty_jwt_super_secret_key_2026';

console.log('====================================================================');
console.log('📈 BẮT ĐẦU KIỂM THỬ TOÀN DIỆN GIAI ĐOẠN 6: DEMAND FORECASTING & DYNAMIC PRICING');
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

function base64UrlEncode(str) {
  return Buffer.from(str).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function generateMockToken(role = 'admin', userId = 1, fullName = 'Quản trị viên SPORTY') {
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
    // TEST 1: Kiểm tra Dự báo Nhu cầu theo Khung giờ (Single Slot Forecast)
    // -------------------------------------------------------------------------
    console.log('1️⃣ KIỂM TRA DỰ BÁO NHU CẦU THEO KHUNG GIỜ (ML DEMAND PREDICTOR)');
    try {
      const forecastRes = await request(`${GATEWAY_URL}/api/ai/forecast?field_id=1&target_date=2026-10-23&target_hour=18&weather=sunny`);
      assert(forecastRes.status === 200, 'Gateway điều hướng /api/ai/forecast thành công (HTTP 200)');
      assert(forecastRes.data.field_id === 1, 'Dự báo đúng ID sân thể thao (field_id = 1)');
      assert(typeof forecastRes.data.occupancy_rate === 'number', 'Trả về tỷ lệ lấp đầy dạng số thực hợp lệ (0.0 - 1.0)');
      assert(forecastRes.data.demand_level === 'peak' || forecastRes.data.demand_level === 'high', 'Nhận diện chính xác khung giờ vàng 18h là peak/high');
      assert(typeof forecastRes.data.confidence_score === 'number' && forecastRes.data.confidence_score >= 0.85, 'Độ tin cậy dự báo cao (Confidence score >= 0.85)');
      console.log(`     📊 Khung giờ 18h: Tỷ lệ lấp đầy = ${forecastRes.data.occupancy_percent} | Mức độ: ${forecastRes.data.demand_category_vn}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra dự báo khung giờ: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 2: Kiểm tra Dự báo Toàn bộ 24h/17h trong ngày (Full Day Heatmap Timeline)
    // -------------------------------------------------------------------------
    console.log('\n2️⃣ KIỂM TRA DỰ BÁO TOÀN DIỆN TIMELINE TRONG NGÀY (FULL DAY HEATMAP)');
    try {
      const timelineRes = await request(`${GATEWAY_URL}/api/ai/forecast?field_id=1&target_date=2026-10-23&full_day=true`);
      assert(timelineRes.status === 200, 'Lấy timeline dự báo cả ngày thành công (HTTP 200)');
      assert(Array.isArray(timelineRes.data.hourly_timeline), 'Trả về danh sách hourly_timeline chuẩn mảng');
      assert(timelineRes.data.hourly_timeline.length === 17, 'Bao quát đầy đủ 17 khung giờ hoạt động (từ 6h đến 22h)');
      assert(Array.isArray(timelineRes.data.peak_hours_list), 'Phân loại danh sách các giờ cao điểm (peak_hours_list)');
      assert(Array.isArray(timelineRes.data.low_hours_list), 'Phân loại danh sách các giờ thấp điểm (low_hours_list)');
      console.log(`     ⏰ Giờ cao điểm phát hiện: [${timelineRes.data.peak_hours_list.join(', ')}h] | Giờ thấp điểm: [${timelineRes.data.low_hours_list.join(', ')}h]`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra timeline cả ngày: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 3: Kiểm tra Định giá động - Giờ cao điểm và Khóa giá trần 110% (Ceiling Clamp)
    // -------------------------------------------------------------------------
    console.log('\n3️⃣ KIỂM TRA ĐỊNH GIÁ ĐỘNG GIỜ CAO ĐIỂM & RÀNG BUỘC GIÁ TRẦN 110%');
    try {
      const peakPriceRes = await request(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
        method: 'POST',
        body: JSON.stringify({
          field_id: 1,
          base_price: 200000,
          slot_date: '2026-10-23',
          slot_hour: 18,
          weather: 'sunny'
        }),
      });

      assert(peakPriceRes.status === 200, 'Gửi yêu cầu định giá động thành công (HTTP 200)');
      assert(peakPriceRes.data.applied_rule?.id === 'RULE_2_PEAK_HOUR', 'Kích hoạt chính xác Rule 2: Phụ thu khung giờ cao điểm vàng (17h-21h)');
      assert(peakPriceRes.data.final_price <= 220000, 'TUÂN THỦ BẮT BUỘC GIÁ TRẦN 110%: final_price <= 220,000đ');
      assert(peakPriceRes.data.is_clamped_ceiling === true, 'Kích hoạt cờ chặn trần (is_clamped_ceiling = true)');
      assert(typeof peakPriceRes.data.reason === 'string', 'Có lý do đề xuất giá chi tiết cho chủ sân');
      console.log(`     💰 Giá niêm yết: ${peakPriceRes.data.base_price.toLocaleString()}đ -> Giá đề xuất: ${peakPriceRes.data.suggested_price.toLocaleString()}đ -> Giá khóa thực tế: ${peakPriceRes.data.final_price.toLocaleString()}đ (+${peakPriceRes.data.adjustment_percent}%)`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra định giá giờ cao điểm: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 4: Kiểm tra Định giá động - Giờ thấp điểm và Ràng buộc giá sàn 60% (Floor Clamp)
    // -------------------------------------------------------------------------
    console.log('\n4️⃣ KIỂM TRA ĐỊNH GIÁ ĐỘNG GIỜ THẤP ĐIỂM & RÀNG BUỘC GIÁ SÀN 60%');
    try {
      const offPeakRes = await request(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
        method: 'POST',
        body: JSON.stringify({
          field_id: 1,
          base_price: 200000,
          slot_date: '2026-10-23',
          slot_hour: 11,
          weather: 'sunny'
        }),
      });

      assert(offPeakRes.status === 200, 'Tính giá giờ thấp điểm thành công (HTTP 200)');
      assert(offPeakRes.data.applied_rule?.id === 'RULE_4_LOW_OCCUPANCY', 'Kích hoạt chính xác Rule 4: Giảm giá giờ thấp điểm tăng tỷ lệ lấp đầy');
      assert(offPeakRes.data.final_price >= 120000, 'TUÂN THỦ BẮT BUỘC GIÁ SÀN 60%: final_price >= 120,000đ');
      assert(offPeakRes.data.adjustment_percent < 0, `Đã áp dụng chiết khấu kích cầu (${offPeakRes.data.adjustment_percent}%)`);
      console.log(`     🏷️ Giá niêm yết: ${offPeakRes.data.base_price.toLocaleString()}đ -> Giờ trưa giảm còn: ${offPeakRes.data.final_price.toLocaleString()}đ (${offPeakRes.data.adjustment_percent}%)`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra định giá giờ thấp điểm: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 5: Kiểm tra Định giá động - Ảnh hưởng Thời tiết mưa (Weather Rule)
    // -------------------------------------------------------------------------
    console.log('\n5️⃣ KIỂM TRA ĐỊNH GIÁ ĐỘNG THEO THỜI TIẾT MƯA (BAD WEATHER RULE)');
    try {
      const rainyRes = await request(`${GATEWAY_URL}/api/ai/dynamic-pricing`, {
        method: 'POST',
        body: JSON.stringify({
          field_id: 1,
          base_price: 200000,
          slot_date: '2026-10-23',
          slot_hour: 18,
          weather: 'rainy'
        }),
      });

      assert(rainyRes.status === 200, 'Tính giá khi trời mưa thành công');
      assert(rainyRes.data.applied_rule?.id === 'RULE_1_BAD_WEATHER', 'Kích hoạt ưu tiên Rule 1: Giảm giá kích cầu ngày mưa (Sân ngoài trời)');
      assert(rainyRes.data.factors?.weather < 1.0, 'Hệ số thời tiết mưa < 1.0 (giảm giá bù đắp thời tiết)');
      console.log(`     🌧️ Trời mưa sân ngoài trời: Giá điều chỉnh ${rainyRes.data.final_price.toLocaleString()}đ (${rainyRes.data.adjustment_percent}%)`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra định giá thời tiết: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 6: Kiểm tra Bảng lịch sử Đề xuất giá (PricingLogs trên MSSQL)
    // -------------------------------------------------------------------------
    console.log('\n6️⃣ KIỂM TRA LƯU VẾT LỊCH SỬ ĐỀ XUẤT GIÁ TRÊN CSDL MSSQL (PRICING LOGS)');
    try {
      const logsRes = await request(`${GATEWAY_URL}/api/ai/pricing-logs?limit=10`);
      assert(logsRes.status === 200 && logsRes.data.success, 'Truy vấn danh sách PricingLogs thành công');
      assert(Array.isArray(logsRes.data.logs) && logsRes.data.logs.length > 0, 'Đã lưu vết các lần định giá vào CSDL sporty_ai_db');
      const latestLog = logsRes.data.logs[0];
      assert(latestLog.reason !== null && latestLog.reason.length > 0, 'Có lưu vết chi tiết lý do đề xuất giá (reason)');
      assert(typeof latestLog.final_price === 'number', 'Lưu vết giá cuối cùng hợp lệ');
      console.log(`     💾 Bản ghi gần nhất ID ${latestLog.id}: Sân ${latestLog.field_id} -> ${latestLog.final_price.toLocaleString()}đ | Lý do: "${latestLog.reason.slice(0, 70)}..."`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra PricingLogs: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 7: Kiểm tra Đánh giá So sánh Mô hình Học máy (MAE & WAPE)
    // -------------------------------------------------------------------------
    console.log('\n7️⃣ KIỂM TRA BÁO CÁO SO SÁNH MÔ HÌNH HỌC MÁY (MAE / WAPE METRICS)');
    try {
      const evalRes = await request(`${GATEWAY_URL}/api/ai/model-comparison`);
      assert(evalRes.status === 200, 'Lấy báo cáo so sánh mô hình ML thành công (HTTP 200)');
      assert(evalRes.data.baseline_linear_regression?.mae !== undefined, 'Mô hình cơ sở Linear Regression có chỉ số MAE');
      assert(evalRes.data.random_forest?.mae !== undefined, 'Mô hình Random Forest có chỉ số MAE');
      assert(evalRes.data.random_forest?.wape_percent !== undefined, 'Mô hình Random Forest có chỉ số WAPE');
      assert(evalRes.data.random_forest?.mae < evalRes.data.baseline_linear_regression?.mae, 'Mô hình Random Forest có MAE thấp hơn rõ rệt so với Baseline');
      assert(evalRes.data.random_forest?.wape_percent < evalRes.data.baseline_linear_regression?.wape_percent, 'Mô hình Random Forest có WAPE thấp hơn so với Baseline');
      console.log(`     🔬 Baseline Linear WAPE: ${evalRes.data.baseline_linear_regression.wape_percent}% | Random Forest WAPE: ${evalRes.data.random_forest.wape_percent}% (Giảm ${evalRes.data.comparison_summary?.wape_reduction_percent}%)`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra so sánh mô hình ML: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 8: Kiểm tra Kịch bản Mô phỏng Tác động Định giá động (Pricing Simulation)
    // -------------------------------------------------------------------------
    console.log('\n8️⃣ KIỂM TRA KỊCH BẢN MÔ PHỎNG TÁC ĐỘNG ĐỊNH GIÁ ĐỘNG (SIMULATION)');
    try {
      const simRes = await request(`${GATEWAY_URL}/api/ai/pricing-simulation?days=30`);
      assert(simRes.status === 200, 'Chạy mô phỏng kinh tế 30 ngày thành công');
      assert(simRes.data.impact_comparison?.revenue_growth_percent > 0, 'Định giá động đem lại tăng trưởng doanh thu dương (+%)');
      assert(simRes.data.impact_comparison?.occupancy_gain_percent > 0, 'Định giá động gia tăng tỷ lệ lấp đầy sân (+%)');
      assert(Array.isArray(simRes.data.rule_activation_statistics), 'Thống kê đầy đủ số lần kích hoạt từng quy tắc');
      console.log(`     📈 Tác động mô phỏng: Tăng trưởng doanh thu = +${simRes.data.impact_comparison.revenue_growth_percent}% | Tăng tỷ lệ lấp đầy = +${simRes.data.impact_comparison.occupancy_gain_percent}%`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra mô phỏng định giá: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 9: Kiểm tra Phân quyền RBAC khi Chủ sân Phê duyệt Cấu hình giá
    // -------------------------------------------------------------------------
    console.log('\n9️⃣ KIỂM TRA PHÂN QUYỀN RBAC PHÊ DUYỆT CẤU HÌNH GIÁ (ADMIN/STAFF APPROVAL)');
    try {
      // 9.1 Gửi yêu cầu với quyền user thông thường -> Bị từ chối HTTP 403
      const userToken = generateMockToken('user', 101, 'Khách hàng bình thường');
      const rejectRes = await request(`${GATEWAY_URL}/api/ai/admin/pricing-config/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${userToken}` },
        body: JSON.stringify({ field_id: 1, applied_date: '2026-10-23', approved: true }),
      });
      assert(rejectRes.status === 403, 'RBAC từ chối quyền người dùng thông thường duyệt giá (HTTP 403 Forbidden)');

      // 9.2 Gửi yêu cầu với quyền admin -> Phê duyệt thành công HTTP 200
      const adminToken = generateMockToken('admin', 1, 'Chủ sân Thể thao');
      const approveRes = await request(`${GATEWAY_URL}/api/ai/admin/pricing-config/approve`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ field_id: 1, applied_date: '2026-10-23', approved: true }),
      });
      assert(approveRes.status === 200 && approveRes.data.success, 'Chủ sân (Admin) phê duyệt cấu hình định giá động thành công');
      console.log(`     👑 ${approveRes.data.message}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra RBAC duyệt giá: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 10: Kiểm tra Tích hợp OpenWeatherMap API
    // -------------------------------------------------------------------------
    console.log('\n🔟 KIỂM TRA TÍCH HỢP THỜI TIẾT OPENWEATHERMAP THEO CHI NHÁNH');
    try {
      const weatherRes = await request(`${GATEWAY_URL}/api/ai/weather?branch_id=1`);
      assert(weatherRes.status === 200, 'Tra cứu thời tiết theo chi nhánh thành công (HTTP 200)');
      assert(weatherRes.data.branch_name !== undefined, 'Xác định đúng chi nhánh sân thể thao');
      assert(typeof weatherRes.data.temperature_c === 'number', 'Nhiệt độ trả về dạng số thực hợp lệ');
      assert(typeof weatherRes.data.weather_condition === 'string', 'Phân loại điều kiện thời tiết rõ ràng');
      console.log(`     🌤️ Thời tiết tại ${weatherRes.data.branch_name}: ${weatherRes.data.weather_description} (${weatherRes.data.temperature_c}°C)`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra thời tiết: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TỔNG KẾT KẾT QUẢ GIAI ĐOẠN 6
    // -------------------------------------------------------------------------
    console.log('\n====================================================================');
    console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 6: ${passedTests}/${totalTests} TESTS ĐẠT`);
    if (passedTests === totalTests) {
      console.log('🎉 TẤT CẢ CÁC BÀI TEST GIAI ĐOẠN 6 ĐỀU VƯỢT QUA XUẤT SẮC!');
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
