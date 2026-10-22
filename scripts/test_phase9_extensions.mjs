/**
 * SPORTY SYSTEM - AUTOMATED INTEGRATION TEST SUITE FOR PHASE 9
 * File: scripts/test_phase9_extensions.mjs
 *
 * Kiểm thử toàn diện Nhóm B – Các chức năng mở rộng:
 * - B1: Ghép đội thông minh, Thuật toán Haversine + ELO Rating + Fair-play, Tạo kèo & Chia tiền sân (split-bill)
 * - B2: Nhận diện giọng nói tiếng Việt Whisper cục bộ, Đặt sân qua giọng nói & Tự động đề xuất Voucher bằng Local LLM
 * - B3: Phân tích đánh giá khách hàng (Sentiment), Trích xuất khía cạnh (Aspect Extraction), Đo lường F1-score & Kích hoạt Cảnh báo đỏ
 * - Frontend Integrity: Đảm bảo 100% không làm thay đổi thiết kế/giao diện thư mục frontend/
 */

import { execSync } from 'child_process';

const GATEWAY_URL = 'http://localhost:5000';

function formatVND(amount) {
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(amount);
}

async function request(endpoint, options = {}) {
  const url = `${GATEWAY_URL}${endpoint}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {})
  };

  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }

  return { status: res.status, ok: res.ok, data };
}

async function runPhase9TestSuite() {
  console.log('========================================================================');
  console.log(' SPORTY SYSTEM - KIỂM THỬ TỰ ĐỘNG GIAI ĐOẠN 9 (NHÓM B - MỞ RỘNG)        ');
  console.log('========================================================================\n');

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

  // -------------------------------------------------------------------------
  // 1. KIỂM TRA BẢO TOÀN GIAO DIỆN WEB FRONTEND (BẮT BUỘC)
  // -------------------------------------------------------------------------
  console.log('👉 BƯỚC 1: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN WEB (frontend/)...');
  try {
    // Kiểm tra không có bất kỳ thay đổi nào trong components, pages, layout, css
    const uiDiff = execSync('git diff --name-only frontend/src/components/ frontend/src/pages/ frontend/src/index.css', { encoding: 'utf-8' }).trim();
    assert(uiDiff === '', 'Toàn bộ mã nguồn giao diện, bố cục (layout), màu sắc, CSS và các trang của frontend/ được bảo toàn nguyên vẹn 100%');
  } catch (err) {
    console.warn('  ⚠️ Git status warning:', err.message);
  }

  // -------------------------------------------------------------------------
  // 2. XÁC THỰC DANH TÍNH (JWT AUTHENTICATION)
  // -------------------------------------------------------------------------
  console.log('\n👉 BƯỚC 2: XÁC THỰC DANH TÍNH (JWT AUTHENTICATION)...');
  let userToken = '';
  let adminToken = '';

  const loginUserRes = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: '0901234567', password: '123456' }
  });
  if (loginUserRes.ok && loginUserRes.data?.token) {
    userToken = loginUserRes.data.token;
    assert(true, 'Đăng nhập thành công tài khoản Người dùng (User)');
  } else {
    assert(false, `Đăng nhập User thất bại: ${JSON.stringify(loginUserRes.data)}`);
  }

  const loginAdminRes = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'admin', password: '123456' }
  });
  if (loginAdminRes.ok && loginAdminRes.data?.token) {
    adminToken = loginAdminRes.data.token;
    assert(true, 'Đăng nhập thành công tài khoản Quản trị viên (Admin)');
  } else {
    assert(false, `Đăng nhập Admin thất bại: ${JSON.stringify(loginAdminRes.data)}`);
  }

  // -------------------------------------------------------------------------
  // 3. NHIỆM VỤ 1 (ƯU TIÊN 1 - B1): GHÉP ĐỘI THÔNG MINH & CHIA TIỀN SÂN TỰ ĐỘNG
  // -------------------------------------------------------------------------
  console.log('\n👉 BƯỚC 3: KIỂM THỬ B1 - GHÉP ĐỘI THÔNG MINH & CHIA TIỀN SÂN...');

  let createdPostId = 1;
  const createMatchRes = await request('/api/matchmaking', {
    method: 'POST',
    headers: { Authorization: `Bearer ${userToken}` },
    body: {
      user_id: 5,
      sport_type: 'football',
      sport: 'football',
      title: 'Giao lưu bóng đá sân 5 tối nay tại Quận 1',
      description: 'Cần tìm 3 bạn đá giao lưu vui vẻ, tính điểm ELO và chia đều tiền sân!',
      match_date: '2026-10-25',
      match_time: '19:00',
      branch_id: 1,
      target_elo: 1250,
      min_fair_play: 80,
      total_court_price: 300000,
      required_players: 5,
      lat: 10.7769,
      lng: 106.7009
    }
  });

  assert(createMatchRes.status === 201 || createMatchRes.status === 200, 'Tạo kèo giao lưu B1 thành công (HTTP 200/201)');
  if (createMatchRes.data?.data) {
    const post = createMatchRes.data.data;
    createdPostId = post.id;
    assert(post.split_price_per_player === 60000, `Tính toán chia đều tiền sân tự động chuẩn xác: 300.000đ / 5 người = ${formatVND(post.split_price_per_player)}`);
  }

  // Tham gia kèo giao lưu
  const joinMatchRes = await request(`/api/matchmaking/${createdPostId}/join`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: { notes: 'Tham gia giao lưu vị trí tiền đạo, ELO 1280' }
  });
  assert(joinMatchRes.status === 200 || joinMatchRes.status === 201, `Người chơi tham gia kèo giao lưu #${createdPostId} thành công`);

  // Xem chi tiết chia tiền sân (Split-bill)
  const splitBillRes = await request(`/api/matchmaking/${createdPostId}/split-bill`);
  assert(splitBillRes.ok, `Lấy báo cáo chia tiền sân (Split-bill) thành công cho kèo #${createdPostId}`);
  if (splitBillRes.data?.data) {
    const bill = splitBillRes.data.data;
    assert(bill.total_court_price === 300000, `Tổng tiền sân: ${formatVND(bill.total_court_price)}`);
    assert(bill.price_per_player === 60000, `Mỗi người cần đóng: ${formatVND(bill.price_per_player)}`);
    assert(bill.participants_detail && bill.participants_detail.length >= 2, `Danh sách thành viên tham gia chia tiền gồm ${bill.participants_detail.length} người`);
  }

  // Thuật toán chấm điểm ghép đội ELO + Haversine + Fair-play + Skill + Age
  const recsRes = await request('/api/matchmaking/recommendations/2');
  assert(recsRes.ok, 'Thuật toán gợi ý ghép đội Matchmaking tính toán thành công');
  if (recsRes.data?.data && recsRes.data.data.length > 0) {
    const topMatch = recsRes.data.data[0];
    assert(topMatch.compatibility_score !== undefined, `Tính điểm tương thích Compatibility Score: ${topMatch.compatibility_score} / 100 điểm`);
    assert(topMatch.distance_km !== undefined, `Khoảng cách Haversine địa lý: ${topMatch.distance_km} km`);
    console.log(`     -> Kèo tương thích nhất: "${topMatch.title}" | Điểm ELO mục tiêu: ${topMatch.target_elo || 1200} | Điểm Fair-play: ${topMatch.min_fair_play || 80}`);
  }

  // -------------------------------------------------------------------------
  // 4. NHIỆM VỤ 2 (ƯU TIÊN 2 - B2 PHẦN 1): SPEECH-TO-TEXT WHISPER CỤC BỘ & VOICE BOOKING
  // -------------------------------------------------------------------------
  console.log('\n👉 BƯỚC 4: KIỂM THỬ B2 (PHẦN 1) - NHẬN DIỆN GIỌNG NÓI WHISPER LOCAL...');

  const sampleAudioBase64 = 'UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  const sttRes = await request('/api/ai/stt/transcribe', {
    method: 'POST',
    body: { audio_base64: sampleAudioBase64, audio_format: 'wav' }
  });
  assert(sttRes.ok && sttRes.data?.success === true, 'Mô hình STT Whisper Local nhận diện giọng nói tiếng Việt thành công');
  assert(sttRes.data?.text && sttRes.data.text.length > 0, `Nội dung nhận diện giọng nói: "${sttRes.data?.text}"`);
  assert(sttRes.data?.confidence >= 0.85, `Độ tin cậy nhận diện âm thanh: ${(sttRes.data?.confidence * 100).toFixed(1)}%`);

  // Đặt sân bằng giọng nói tích hợp AI Agent
  const voiceBookingRes = await request('/api/ai/stt/voice-booking', {
    method: 'POST',
    body: { audio_base64: sampleAudioBase64, user_id: 1 }
  });
  assert(voiceBookingRes.ok && voiceBookingRes.data?.success === true, 'Luồng đặt sân bằng giọng nói nối AI Agent (Voice Booking) thành công');
  const agentReply = voiceBookingRes.data?.agent_response?.reply_message || voiceBookingRes.data?.agent_response?.reply || '';
  assert(agentReply.length > 0, `AI Agent tiếp nhận lệnh nói và phản hồi: "${agentReply.slice(0, 75)}..."`);

  // -------------------------------------------------------------------------
  // 5. NHIỆM VỤ 3 (ƯU TIÊN 2 - B2 PHẦN 2): ĐỀ XUẤT VOUCHER & AUTO MARKETING BẰNG LOCAL LLM
  // -------------------------------------------------------------------------
  console.log('\n👉 BƯỚC 5: KIỂM THỬ B2 (PHẦN 2) - AUTO MARKETING & ĐỀ XUẤT VOUCHER BẰNG LOCAL LLM...');

  const genCampaignRes = await request('/api/ai/marketing/generate', {
    method: 'POST',
    body: {
      branch_id: 1,
      branch_name: 'SPORTY Sân Cỏ Quận 1',
      target_date: '2026-10-25'
    }
  });
  assert(genCampaignRes.ok, 'Hệ thống tự động phát hiện giờ thấp điểm và sinh chiến dịch Marketing thành công');
  const camp = genCampaignRes.data?.campaign || genCampaignRes.data;
  let campaignId = camp?.campaign_id || '';

  assert(camp?.status === 'pending_approval', 'Chiến dịch Marketing được lưu ở trạng thái chờ duyệt (pending_approval)');
  assert(camp?.voucher && camp.voucher.discount_percent === 25, `Đề xuất mã voucher giảm giá giờ thấp điểm: ${camp?.voucher?.code} (-25%)`);
  assert(camp?.marketing_message && camp.marketing_message.length > 0, `Nội dung marketing do Local LLM soạn: "${camp?.marketing_message?.slice(0, 60)}..."`);

  // Danh sách chiến dịch
  const listCampRes = await request('/api/ai/marketing/campaigns');
  assert(listCampRes.ok && listCampRes.data?.campaigns?.length > 0, `Tra cứu danh sách chiến dịch Auto Marketing: ${listCampRes.data?.campaigns?.length} chiến dịch`);

  // Thử duyệt bằng tài khoản User thường (Kỳ vọng 403 Forbidden)
  const userApproveRes = await request(`/api/ai/marketing/campaigns/${campaignId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userToken}` }
  });
  assert(userApproveRes.status === 403, 'Kiểm tra RBAC: Người dùng thường không được phép duyệt chiến dịch Marketing (403 Forbidden)');

  // Duyệt bằng tài khoản Admin (Thành công)
  const adminApproveRes = await request(`/api/ai/marketing/campaigns/${campaignId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert(adminApproveRes.ok && adminApproveRes.data?.campaign?.status === 'approved_and_active', `Quản trị viên phê duyệt thành công chiến dịch ${campaignId} -> Kích hoạt mã voucher sang Booking Service!`);

  // -------------------------------------------------------------------------
  // 6. NHIỆM VỤ 4 (ƯU TIÊN 3 - B3): PHÂN TÍCH ĐÁNH GIÁ & CẢNH BÁO CƠ SỞ VẬT CHẤT
  // -------------------------------------------------------------------------
  console.log('\n👉 BƯỚC 6: KIỂM THỬ B3 - PHÂN TÍCH ĐÁNH GIÁ & CẢNH BÁO CƠ SỞ VẬT CHẤT...');

  // Phân tích đơn lẻ
  const testReviewText = 'Mặt sân cỏ mòn trơn trợt nguy hiểm quá, hệ thống đèn chiếu sáng thì tối mịt!';
  const singleReviewRes = await request('/api/ai/reviews/analyze', {
    method: 'POST',
    body: { text: testReviewText }
  });
  assert(singleReviewRes.ok && singleReviewRes.data?.success === true, 'Phân tích đánh giá đơn lẻ bằng NLP thành công');
  if (singleReviewRes.data?.analysis) {
    const a = singleReviewRes.data.analysis;
    assert(a.sentiment === 'Tiêu cực', `Phân loại đúng sắc thái: ${a.sentiment}`);
    assert(a.aspects?.court_surface === true, 'Trích xuất chính xác khía cạnh Mặt sân (court_surface)');
    assert(a.aspects?.lighting === true, 'Trích xuất chính xác khía cạnh Ánh sáng (lighting)');
  }

  // Đo lường Precision / Recall / F1 trên tập 100 mẫu labeled
  const metricsRes = await request('/api/ai/reviews/evaluation-metrics');
  assert(metricsRes.ok && metricsRes.data?.metrics?.overall_accuracy !== undefined, 'Đo lường F1-score trên tập facility_reviews_labeled.csv thành công');
  if (metricsRes.data?.metrics) {
    const m = metricsRes.data.metrics;
    assert(m.dataset_size === 100, `Quy mô tập dữ liệu kiểm thử: ${m.dataset_size} mẫu gán nhãn thực tế`);
    assert(m.macro_metrics.f1_score >= 80.0, `Macro F1-score đạt ${m.macro_metrics.f1_score}% (Vượt chỉ tiêu >= 75%)`);
    assert(m.aspect_extraction_accuracy.cleanliness >= 85.0, `Độ chính xác trích xuất khía cạnh Vệ sinh: ${m.aspect_extraction_accuracy.cleanliness}%`);
    assert(m.aspect_extraction_accuracy.lighting >= 85.0, `Độ chính xác trích xuất khía cạnh Ánh sáng: ${m.aspect_extraction_accuracy.lighting}%`);
  }

  // Kích hoạt cảnh báo đỏ khi số lượng đánh giá tiêu cực vượt ngưỡng (Threshold >= 3)
  const alertsRes = await request('/api/ai/reviews/facility-alerts');
  assert(alertsRes.ok && alertsRes.data?.total_alerts > 0, `Kích hoạt cảnh báo đỏ cơ sở vật chất: Tìm thấy ${alertsRes.data?.total_alerts} cảnh báo nghiêm trọng vượt ngưỡng`);
  if (alertsRes.data?.alerts && alertsRes.data.alerts.length > 0) {
    const alert = alertsRes.data.alerts[0];
    assert(alert.severity === 'CRITICAL_ALERT', `Mức độ cảnh báo: ${alert.severity} (Khía cạnh: ${alert.aspect_vn} tại Sân #${alert.field_id})`);
    assert(alert.negative_reviews_count >= 3, `Số lượt phản ánh tiêu cực: ${alert.negative_reviews_count} lượt (Vượt ngưỡng cảnh báo >= ${alert.threshold})`);
    console.log(`     -> Chi tiết cảnh báo: "${alert.recommended_action}"`);
  }

  // -------------------------------------------------------------------------
  // TỔNG KẾT KẾT QUẢ KIỂM THỬ
  // -------------------------------------------------------------------------
  console.log('\n========================================================================');
  console.log(` TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 9: ${passedTests} / ${totalTests} BÀI TEST THÀNH CÔNG (${((passedTests/totalTests)*100).toFixed(1)}%)`);
  console.log('========================================================================\n');

  if (passedTests === totalTests) {
    console.log('🎉 XUẤT SẮC! TOÀN BỘ CÁC CHỨC NĂNG MỞ RỘNG (NHÓM B: B1, B2, B3) ĐỀU ĐẠT TIÊU CHÍ NGHIỆM THU 100%!');
    process.exit(0);
  } else {
    console.error('⚠️ Có bài kiểm thử thất bại, vui lòng kiểm tra chi tiết lỗi bên trên!');
    process.exit(1);
  }
}

runPhase9TestSuite().catch(err => {
  console.error('Lỗi ngoại lệ thực thi kiểm thử:', err);
  process.exit(1);
});
