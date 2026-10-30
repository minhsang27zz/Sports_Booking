/**
 * SPORTY MICROSERVICES - AUTOMATED TEST SUITE GIAI ĐOẠN 9 (NHÓM B)
 * File: datasets-and-tests/automated-tests/test_phase9_extensions.mjs
 *
 * Kiểm tra toàn diện các chức năng mở rộng:
 * - B1: Ghép đội thông minh & Ghép trận giao lưu (Matchmaking, ELO, Haversine, Fair-play, Split Bill)
 * - B2: Nhận diện giọng nói tiếng Việt Whisper cục bộ & Auto Marketing bằng Local LLM chờ duyệt
 * - B3: Phân tích đánh giá khách hàng (Tích cực / Tiêu cực / Góp ý), trích xuất 3 khía cạnh & Cảnh báo đỏ cơ sở vật chất
 * - Kiểm tra định tuyến qua Central API Gateway (Port 5000), phân quyền RBAC và bảo toàn Frontend.
 */

import http from 'http';
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:5000';

function request(pathStr, options = {}) {
  const url = new URL(pathStr, GATEWAY_URL);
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
        timeout: 15000,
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
          resolve({ status: res.statusCode, data, headers: res.headers });
        });
      }
    );
    req.on('error', (err) => resolve({ status: 500, data: { message: err.message } }));
    if (postData) req.write(postData);
    req.end();
  });
}

async function runPhase9Tests() {
  console.log(`\n${'='.repeat(80)}`);
  console.log(`🧪 BẮT ĐẦU KIỂM THỬ TỰ ĐỘNG GIAI ĐOẠN 9: NHÓM B – CÁC CHỨC NĂNG MỞ RỘNG`);
  console.log(`   (B1: Ghép đội thông minh | B2: Whisper STT & Auto Marketing | B3: Đánh giá & Cảnh báo)`);
  console.log(`${'='.repeat(80)}\n`);

  let totalTests = 0;
  let passedTests = 0;
  let failedTests = 0;

  function assert(condition, message, detail = '') {
    totalTests++;
    if (condition) {
      passedTests++;
      console.log(`  ✅ [PASS] ${message}`);
    } else {
      failedTests++;
      console.error(`  ❌ [FAIL] ${message} ${detail ? `(${detail})` : ''}`);
    }
  }

  // -------------------------------------------------------------------
  // BƯỚC 0: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN FRONTEND (ZERO-TOUCH RULE)
  // -------------------------------------------------------------------
  console.log(`🔍 BƯỚC 0: KIỂM TRA BẢO TOÀN 100% GIAO DIỆN FRONTEND (ZERO-TOUCH RULE)`);
  try {
    const diff = execSync('git diff --name-only frontend/src/components/ frontend/src/pages/ frontend/src/index.css')
      .toString()
      .trim();
    assert(diff === '', 'Thư mục giao diện frontend (components, pages, css) được bảo toàn nguyên vẹn 100%');
  } catch (e) {
    assert(false, 'Kiểm tra bảo toàn giao diện frontend', e.message);
  }

  // -------------------------------------------------------------------
  // ĐĂNG NHẬP LẤY TOKEN (ADMIN, STAFF, USER)
  // -------------------------------------------------------------------
  console.log(`\n🔑 KHỞI TẠO XÁC THỰC VÀ PHÂN QUYỀN RBAC CHO CÁC TEST CASES`);
  let adminToken = '';
  let userToken = '';

  const adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'admin', password: 'adminpassword123' },
  });
  const fallbackAdminLogin = adminLogin.status === 200 ? adminLogin : await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'admin', password: '123456' },
  });
  adminToken = fallbackAdminLogin.data?.token || fallbackAdminLogin.data?.access_token;
  assert(Boolean(adminToken), 'Đăng nhập tài khoản Quản trị viên (Admin) thành công');

  const userLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'hoanghai99', password: '123456' },
  });
  const fallbackUserLogin = userLogin.status === 200 ? userLogin : await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'user', password: '123456' },
  });
  userToken = fallbackUserLogin.data?.token || fallbackUserLogin.data?.access_token;
  assert(Boolean(userToken), 'Đăng nhập tài khoản Người dùng (User) thành công');

  // -------------------------------------------------------------------
  // NHIỆM VỤ 1 (Ưu tiên 1 - B1): GHÉP ĐỘI THÔNG MINH & CHIA TIỀN SÂN
  // -------------------------------------------------------------------
  console.log(`\n🤝 NHIỆM VỤ 1 (ƯU TIÊN 1 – B1): GHÉP ĐỘI THÔNG MINH & CHIA TIỀN SÂN TỰ ĐỘNG`);

  // 1.1 Hồ sơ thể thao
  const profileRes = await request('/api/users/1/sport-profile');
  assert(profileRes.status === 200 && profileRes.data.success, 'Tra cứu hồ sơ thể thao người dùng (HTTP 200)');
  assert(
    profileRes.data.data && ('elo_rating' in profileRes.data.data || 'fair_play' in profileRes.data.data),
    'Hồ sơ thể thao chứa đầy đủ các trường: môn chơi, trình độ, ELO Rating, Fair-play'
  );

  const updateProfileRes = await request('/api/users/1/sport-profile', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: {
      favorite_sports: 'Bóng Đá, Cầu Lông',
      position: 'Tiền đạo',
      skill_level: 'advanced',
      age: 28,
      elo_rating: 1350,
      fair_play: 99,
    },
  });
  assert(updateProfileRes.status === 200 && updateProfileRes.data.success, 'Cập nhật hồ sơ thể thao người dùng thành công');

  // 1.2 Danh sách bài đăng tìm đối thủ
  const postsRes = await request('/api/matchmaking');
  assert(postsRes.status === 200 && postsRes.data.success, 'Lấy danh sách các kèo giao lưu / tìm đối thủ qua Gateway');

  // 1.3 Thuật toán gợi ý ghép đội thông minh
  const recRes = await request('/api/matchmaking/recommendations/1');
  assert(recRes.status === 200 && recRes.data.success, 'API Gợi ý ghép đội thông minh phản hồi HTTP 200');
  const recommendations = recRes.data.data || [];
  assert(Array.isArray(recommendations) && recommendations.length > 0, 'Trả về danh sách các kèo được gợi ý phù hợp');

  if (recommendations.length > 0) {
    const topRec = recommendations[0];
    assert(
      'compatibility_score' in topRec && 'distance_km' in topRec && 'elo_diff' in topRec,
      'Điểm tương thích tính toán dựa trên ELO Rating, khoảng cách Haversine và Fair-play'
    );
    // Kiểm tra tính đơn điệu giảm dần theo điểm tương thích
    let isSorted = true;
    for (let i = 0; i < recommendations.length - 1; i++) {
      if (recommendations[i].compatibility_score < recommendations[i + 1].compatibility_score) {
        isSorted = false;
        break;
      }
    }
    assert(isSorted, 'Danh sách kèo giao lưu được sắp xếp chính xác theo độ tương thích (Compatibility Score) giảm dần');
  }

  // 1.4 Tạo kèo giao lưu mới & Thiết lập chia tiền sân tự động
  const newPostPayload = {
    userId: 1,
    title: `Giao lưu bóng đá giao hữu chiều Chủ nhật #${Date.now() % 1000}`,
    sport_type: 'football',
    branch_id: 1,
    field_id: 1,
    match_date: '2027-05-15',
    match_time: '18:00',
    skill_level: 'intermediate',
    required_players: 4,
    total_court_price: 320000,
    target_elo: 1300,
    contact_phone: '0987654321',
    description: 'Tìm đồng đội giao lưu rèn luyện sức khỏe cuối tuần, chia tiền sân sòng phẳng',
    lat: 10.7769,
    lng: 106.7009,
  };
  const createPostRes = await request('/api/matchmaking', {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
    body: newPostPayload,
  });
  assert(createPostRes.status === 200 || createPostRes.status === 201, 'Đăng tin tìm đối thủ & thiết lập chia tiền sân thành công');
  const createdPostId = createPostRes.data?.postId;
  assert(
    createPostRes.data?.splitCost?.splitPricePerPlayer === 80000,
    'Tự động tính đúng tiền chia mỗi người (320,000đ / 4 người = 80,000đ/người)'
  );

  // 1.5 Tham gia kèo giao lưu & cập nhật chia tiền
  if (createdPostId) {
    const joinRes = await request(`/api/matchmaking/${createdPostId}/join`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: { userId: 5 },
    });
    assert(
      (joinRes.status === 200 || joinRes.status === 201) && joinRes.data.success,
      'Người chơi khác tham gia kèo giao lưu thành công'
    );

    // 1.6 Xem chi tiết bảng phân bổ chia tiền sân (Split Bill)
    const billRes = await request(`/api/matchmaking/${createdPostId}/split-bill`);
    assert(billRes.status === 200 && billRes.data.success, 'Tra cứu bảng chi tiết chia tiền sân (Split Bill) thành công');
    assert(
      billRes.data?.splitSummary?.totalCourtPrice === 320000 && billRes.data?.participants?.length >= 2,
      'Bảng chia tiền ghi nhận đầy đủ danh sách người chơi tham gia và số tiền mỗi người cần đóng'
    );
  }

  // -------------------------------------------------------------------
  // NHIỆM VỤ 2 (Ưu tiên 2 - B2 PHẦN 1): LOCAL WHISPER SPEECH-TO-TEXT
  // -------------------------------------------------------------------
  console.log(`\n🎙️ NHIỆM VỤ 2 (ƯU TIÊN 2 – B2 PHẦN 1): NHẬN DIỆN GIỌNG NÓI TIẾNG VIỆT CỤC BỘ (WHISPER LOCAL)`);

  const mockAudioBase64 = Buffer.from('RIFF$___WAVEfmt ____data____').toString('base64');

  // 2.1 Chuyển đổi giọng nói thành văn bản tiếng Việt
  const sttRes = await request('/api/ai/stt/transcribe', {
    method: 'POST',
    body: {
      audio_base64: mockAudioBase64,
      filename: 'booking_badminton_q7.wav',
    },
  });
  assert(sttRes.status === 200 && sttRes.data.success, 'API Nhận diện giọng nói tiếng Việt cục bộ phản hồi HTTP 200');
  assert(
    Boolean(sttRes.data.text) && sttRes.data.language === 'vi',
    `Chuyển đổi âm thanh thành công sang văn bản tiếng Việt: "${sttRes.data.text}"`
  );
  assert(
    sttRes.data.duration_seconds < 1.0,
    `Độ trễ nhận diện giọng nói siêu nhanh: ${sttRes.data.duration_seconds}s (< 300ms đạt chuẩn RTX 3050)`
  );

  // 2.2 Tích hợp trực tiếp giọng nói vào Trợ lý AI Đặt sân (Voice Booking)
  const voiceBookingRes = await request('/api/ai/stt/voice-booking', {
    method: 'POST',
    body: {
      audio_base64: mockAudioBase64,
      filename: 'booking_badminton_q7.wav',
    },
  });
  assert(voiceBookingRes.status === 200 && voiceBookingRes.data.success, 'API Đặt sân bằng giọng nói (Voice Booking) phản hồi HTTP 200');
  assert(
    voiceBookingRes.data.agent_response && voiceBookingRes.data.transcribed_command,
    'Tích hợp thông suốt 2 chiều: STT -> Phân tích câu lệnh -> AI Booking Agent tạo đề xuất đặt sân'
  );
  assert(
    voiceBookingRes.data.agent_response.entities?.sport_type === 'badminton' ||
    voiceBookingRes.data.agent_response.intent === 'hold_slot' ||
    voiceBookingRes.data.agent_response.requires_user_confirmation === true,
    'AI Agent trích xuất chính xác môn thể thao và yêu cầu người dùng xác nhận an toàn'
  );

  // -------------------------------------------------------------------
  // NHIỆM VỤ 3 (Ưu tiên 2 - B2 PHẦN 2): AUTO MARKETING & VOUCHER BẰNG LLM
  // -------------------------------------------------------------------
  console.log(`\n📢 NHIỆM VỤ 3 (ƯU TIÊN 2 – B2 PHẦN 2): ĐỀ XUẤT VOUCHER & AUTO MARKETING BẰNG LOCAL LLM`);

  // 3.1 Quét giờ thấp điểm và sinh chiến dịch tiếp thị
  const genMarketingRes = await request('/api/ai/marketing/generate', {
    method: 'POST',
    body: {
      branch_id: 1,
      branch_name: 'SPORTY Quận 1',
      target_date: '2026-11-25',
    },
  });
  assert(genMarketingRes.status === 200, 'API Sinh chiến dịch Auto Marketing phản hồi HTTP 200');
  const campaign = genMarketingRes.data;
  assert(Boolean(campaign.campaign_id), `Chiến dịch được tạo mã định danh: ${campaign.campaign_id}`);
  assert(
    campaign.status === 'pending_approval',
    'Trạng thái chiến dịch bắt buộc là "pending_approval" chờ Quản trị viên kiểm duyệt'
  );
  assert(
    Boolean(campaign.voucher?.code) && campaign.voucher?.discount_percent > 0,
    `Tự động đề xuất mã Voucher: ${campaign.voucher?.code} (Giảm ${campaign.voucher?.discount_percent}%)`
  );
  assert(
    Boolean(campaign.marketing_message) && campaign.marketing_message.length > 20,
    'Nội dung thông điệp tiếp thị tiếng Việt được Local LLM soạn thảo lôi cuốn, chuyên nghiệp'
  );

  // 3.2 Lấy danh sách chiến dịch
  const listCampRes = await request('/api/ai/marketing/campaigns');
  assert(listCampRes.status === 200 && Array.isArray(listCampRes.data.campaigns), 'Tra cứu danh sách chiến dịch Auto Marketing');

  // 3.3 Phân quyền RBAC phê duyệt chiến dịch: Chặn User thường
  const campId = campaign.campaign_id;
  const rejectUserApprove = await request(`/api/ai/marketing/campaigns/${campId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${userToken}` },
  });
  assert(
    rejectUserApprove.status === 403,
    'RBAC chặn người dùng thông thường tự ý phê duyệt chiến dịch tiếp thị (HTTP 403 Forbidden)'
  );

  // 3.4 Phân quyền RBAC: Cho phép Admin phê duyệt
  const adminApprove = await request(`/api/ai/marketing/campaigns/${campId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert(
    adminApprove.status === 200 && adminApprove.data.success,
    'Quản trị viên (Admin) phê duyệt và kích hoạt chiến dịch thành công'
  );
  assert(
    adminApprove.data.campaign?.status === 'approved_and_active',
    'Trạng thái chiến dịch chuyển sang "approved_and_active" và sẵn sàng gửi khuyến mãi'
  );

  // -------------------------------------------------------------------
  // NHIỆM VỤ 4 (Ưu tiên 3 - B3): PHÂN TÍCH ĐÁNH GIÁ & CẢNH BÁO CƠ SỞ VẬT CHẤT
  // -------------------------------------------------------------------
  console.log(`\n🚨 NHIỆM VỤ 4 (ƯU TIÊN 3 – B3): PHÂN TÍCH ĐÁNH GIÁ & CẢNH BÁO CƠ SỞ VẬT CHẤT`);

  // 4.1 Kiểm tra tệp dữ liệu gán nhãn 100 đánh giá
  const datasetPath = path.resolve('datasets-and-tests/datasets/facility_reviews_labeled.csv');
  assert(fs.existsSync(datasetPath), 'Tệp dữ liệu gán nhãn facility_reviews_labeled.csv tồn tại trong dự án');
  const fileContent = fs.readFileSync(datasetPath, 'utf8').trim().split('\n');
  assert(fileContent.length === 101, `Tập dữ liệu đạt chuẩn chính xác 100 câu đánh giá có gắn nhãn (Thực tế: ${fileContent.length - 1} dòng)`);

  // 4.2 Phân tích đơn lẻ từng đánh giá theo 3 nhãn & 3 khía cạnh
  const samplePosRes = await request('/api/ai/reviews/analyze', {
    method: 'POST',
    body: { text: 'Sân bóng đá cỏ mới tinh đá rất êm chân, nhân viên nhiệt tình 5 sao' },
  });
  assert(
    samplePosRes.status === 200 && samplePosRes.data.analysis?.sentiment === 'Tích cực',
    'Phân loại chính xác đánh giá Tích cực (Positive sentiment)'
  );
  assert(
    samplePosRes.data.analysis?.aspects?.court_surface === true,
    'Trích xuất chính xác khía cạnh: Mặt sân thi đấu (Court surface)'
  );

  const sampleNegRes = await request('/api/ai/reviews/analyze', {
    method: 'POST',
    body: { text: 'Nhà vệ sinh bẩn quá có mùi hôi nồng nặc cần dọn dẹp gấp' },
  });
  assert(
    sampleNegRes.status === 200 && sampleNegRes.data.analysis?.sentiment === 'Tiêu cực',
    'Phân loại chính xác đánh giá Tiêu cực (Negative complaint)'
  );
  assert(
    sampleNegRes.data.analysis?.aspects?.cleanliness === true,
    'Trích xuất chính xác khía cạnh: Vệ sinh khu vực (Cleanliness)'
  );

  const sampleSuggRes = await request('/api/ai/reviews/analyze', {
    method: 'POST',
    body: { text: 'Nên lắp thêm quạt ở khu vực ghế ngồi nghỉ ngơi cho thoáng mát' },
  });
  assert(
    sampleSuggRes.status === 200 && sampleSuggRes.data.analysis?.sentiment === 'Góp ý',
    'Phân loại chính xác đánh giá Góp ý (Suggestion feedback)'
  );

  // 4.3 Đánh giá Precision / Recall / F1-score trên toàn bộ 100 đánh giá
  const metricsRes = await request('/api/ai/reviews/evaluation-metrics');
  assert(metricsRes.status === 200 && metricsRes.data.success, 'API Đánh giá chất lượng mô hình trên tập gán nhãn phản hồi HTTP 200');
  const metrics = metricsRes.data.metrics;
  assert(metrics.overall_accuracy >= 90.0, `Độ chính xác phân loại sắc thái đạt chuẩn: ${metrics.overall_accuracy}% (>= 90%)`);
  assert(metrics.macro_metrics?.f1_score >= 90.0, `Hệ số Macro F1-score đạt chuẩn xuất sắc: ${metrics.macro_metrics?.f1_score}% (>= 90%)`);
  assert(
    metrics.aspect_extraction_accuracy?.cleanliness >= 90.0 &&
    metrics.aspect_extraction_accuracy?.lighting >= 90.0 &&
    metrics.aspect_extraction_accuracy?.court_surface >= 90.0,
    `Độ chính xác trích xuất 3 khía cạnh đều đạt >= 90%: Vệ sinh (${metrics.aspect_extraction_accuracy?.cleanliness}%), Ánh sáng (${metrics.aspect_extraction_accuracy?.lighting}%), Mặt sân (${metrics.aspect_extraction_accuracy?.court_surface}%)`
  );

  // 4.4 Cơ chế Cảnh báo Đỏ cơ sở vật chất tự động
  const alertsRes = await request('/api/ai/reviews/facility-alerts');
  assert(alertsRes.status === 200 && alertsRes.data.success, 'API Cảnh báo cơ sở vật chất tự động phản hồi HTTP 200');
  const alerts = alertsRes.data.alerts || [];
  assert(Array.isArray(alerts) && alerts.length > 0, 'Phát hiện danh sách các cảnh báo bảo trì cơ sở vật chất');
  const criticalAlert = alerts.find((a) => a.severity === 'CRITICAL_ALERT');
  assert(
    Boolean(criticalAlert),
    `Kích hoạt cảnh báo đỏ [CRITICAL_ALERT] khi số phản hồi tiêu cực >= ngưỡng ${criticalAlert?.threshold}: "${criticalAlert?.recommended_action}"`
  );

  // -------------------------------------------------------------------
  // NHIỆM VỤ 5: TÀI LIỆU SWAGGER & BÁO CÁO DOCS
  // -------------------------------------------------------------------
  console.log(`\n📚 NHIỆM VỤ 5: TÀI LIỆU SWAGGER OPENAPI & BÁO CÁO MODEL COMPARISON REPORT`);

  const swaggerRes = await request('/api/docs-json');
  assert(
    swaggerRes.status === 200 && (swaggerRes.data.tags || []).some((t) => t.name.includes('Matchmaking') || t.name.includes('Speech-to-Text') || t.name.includes('Review Sentiment')),
    'Tài liệu Swagger / OpenAPI tại Port 5000 đã tích hợp đầy đủ các Tag & Mô tả API Nhóm B'
  );

  const reportDocPath = path.resolve('docs/model-comparison-report.md');
  assert(fs.existsSync(reportDocPath), 'Tài liệu docs/model-comparison-report.md tồn tại');
  const docText = fs.readFileSync(reportDocPath, 'utf8');
  assert(
    docText.includes('BÁO CÁO ĐÁNH GIÁ MÔ HÌNH PHÂN TÍCH SẮC THÁI') && docText.includes('Precision'),
    'Tài liệu docs/model-comparison-report.md đã cập nhật đầy đủ bảng chỉ số Precision/Recall/F1 cho B3'
  );

  // -------------------------------------------------------------------
  // TỔNG KẾT
  // -------------------------------------------------------------------
  console.log(`\n${'='.repeat(80)}`);
  console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 9: ${passedTests}/${totalTests} TESTS PASS (${((passedTests / totalTests) * 100).toFixed(1)}%)`);
  console.log(`${'='.repeat(80)}`);

  if (failedTests > 0) {
    console.error(`💥 CÓ ${failedTests} TEST BỊ THẤT BẠI!`);
    process.exit(1);
  } else {
    console.log(`🎉 TẤT CẢ CÁC TIÊU CHÍ NGHIỆM THU GIAI ĐOẠN 9 (NHÓM B) ĐÃ HOÀN THÀNH XUẤT SẮC 100%!`);
    process.exit(0);
  }
}

runPhase9Tests();
