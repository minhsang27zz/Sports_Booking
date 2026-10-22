import crypto from 'crypto';

const GATEWAY_URL = 'http://localhost:5000';
const AI_DIRECT_URL = 'http://localhost:5004';
const JWT_SECRET = 'sporty_jwt_super_secret_key_2026';

console.log('====================================================================');
console.log('🤖 BẮT ĐẦU KIỂM THỬ TOÀN DIỆN GIAI ĐOẠN 5: AI AGENT LOCAL LLM SERVICE');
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

// Tạo mock JWT token hợp lệ cho user role 'user' dùng pure Node crypto
function generateMockToken(role = 'user', userId = 101, fullName = 'Nguyễn Văn Test') {
  const header = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payload = JSON.stringify({
    userId,
    role,
    fullName,
    email: 'testuser@example.com',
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
    // TEST 1: Kiểm tra kết nối AI Service & Ollama Health qua API Gateway
    // -------------------------------------------------------------------------
    console.log('1️⃣ KIỂM TRA SỨC KHỎE DỊCH VỤ 4-AI-SERVICE & OLLAMA STATUS');
    try {
      const healthRes = await request(`${GATEWAY_URL}/api/ai/health-ollama`);
      assert(healthRes.status === 200, 'Gateway điều hướng /api/ai/health-ollama thành công (HTTP 200)');
      assert(healthRes.data.service === '4-ai-service', 'Xác thực định danh dịch vụ là 4-ai-service');
      assert(healthRes.data.target_hardware?.includes('RTX 3050 Laptop 4GB VRAM'), 'Cấu hình phần cứng tối ưu chuẩn RTX 3050 Laptop 4GB VRAM');
      console.log(`     ℹ️ Trạng thái Ollama: ${healthRes.data.ollama_status} | Mode: ${healthRes.data.execution_mode}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra sức khỏe AI Service: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 2: Kiểm tra Danh mục Công cụ (Agent Tools)
    // -------------------------------------------------------------------------
    console.log('\n2️⃣ KIỂM TRA DANH MỤC CÔNG CỤ (AGENT TOOLS DISCOVERY)');
    try {
      const toolsRes = await request(`${GATEWAY_URL}/api/ai/agent/tools`);
      assert(toolsRes.status === 200 && Array.isArray(toolsRes.data.tools), 'Lấy danh sách công cụ điều phối thành công');
      const toolNames = toolsRes.data.tools.map((t) => t.name);
      assert(toolNames.includes('find_available_fields'), 'Công cụ tìm kiếm sân: find_available_fields có mặt');
      assert(toolNames.includes('check_slot_and_pricing'), 'Công cụ kiểm tra giờ & giá: check_slot_and_pricing có mặt');
      assert(toolNames.includes('create_booking_hold'), 'Công cụ giữ chỗ: create_booking_hold có mặt');
    } catch (err) {
      assert(false, `Lỗi kiểm tra danh mục công cụ: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 3: Trích xuất thực thể & Tìm sân (Ý định search_fields)
    // -------------------------------------------------------------------------
    console.log('\n3️⃣ KIỂM TRA NLU TRÍCH XUẤT THỰC THỂ & TÌM KIẾM SÂN BÓNG ĐÁ');
    const sessionId = `test-session-${Date.now()}`;
    try {
      const chatRes = await request(`${GATEWAY_URL}/api/ai/chat`, {
        method: 'POST',
        body: JSON.stringify({
          message: 'Tìm giúp tôi sân bóng đá ở Quận 1 với ngân sách 300k',
          session_id: sessionId,
        }),
      });

      assert(chatRes.status === 200, 'Gửi tin nhắn hội thoại thành công (HTTP 200)');
      assert(chatRes.data.intent === 'search_fields', 'Nhận diện đúng ý định search_fields');
      assert(chatRes.data.entities?.sport_type === 'football', 'Trích xuất đúng môn thể thao: football');
      assert(chatRes.data.entities?.branch === 'Quận 1', 'Trích xuất đúng chi nhánh: Quận 1');
      assert(chatRes.data.entities?.budget === 300000, 'Trích xuất đúng ngân sách: 300,000 VNĐ');
      assert(chatRes.data.need_clarification === false, 'Đầy đủ thông tin, không cần hỏi lại (need_clarification = false)');
      assert(chatRes.data.executed_tool === 'find_available_fields', 'Tự động kích hoạt công cụ: find_available_fields');
      assert(typeof chatRes.data.reply === 'string' && chatRes.data.reply.length > 0, 'AI trả lời phản hồi tiếng Việt tự nhiên');
    } catch (err) {
      assert(false, `Lỗi kiểm tra search_fields: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 4: Cơ chế Tự động Hỏi lại khi Thiếu Thông Tin (Clarification Mechanism)
    // -------------------------------------------------------------------------
    console.log('\n4️⃣ KIỂM TRA CƠ CHẾ TỰ ĐỘNG HỎI LẠI KHI THIẾU THÔNG TIN (CLARIFICATION)');
    try {
      const clarifyRes = await request(`${GATEWAY_URL}/api/ai/chat`, {
        method: 'POST',
        body: JSON.stringify({
          message: 'Tôi muốn đặt một sân',
          session_id: `clarify-session-${Date.now()}`,
        }),
      });

      assert(clarifyRes.status === 200, 'Nhận phản hồi xử lý hỏi lại (HTTP 200)');
      assert(clarifyRes.data.need_clarification === true, 'Phát hiện thiếu thông tin cốt lõi (need_clarification = true)');
      assert(clarifyRes.data.clarification_question !== null, 'Tạo câu hỏi làm rõ thân thiện');
      assert(clarifyRes.data.requires_user_confirmation === false, 'Chưa yêu cầu xác nhận khi chưa đủ thông tin');
      assert(clarifyRes.data.executed_tool === null, 'Không tự tiện gọi công cụ khi thiếu dữ liệu');
      console.log(`     💬 AI tự hỏi lại: "${clarifyRes.data.reply}"`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra cơ chế hỏi lại: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 5: Cơ chế Bắt buộc Xác nhận & Chặn Tự ý Ghi Dữ liệu (Confirmation Rule)
    // -------------------------------------------------------------------------
    console.log('\n5️⃣ KIỂM TRA QUY TẮC BẮT BUỘC NGƯỜI DÙNG XÁC NHẬN TRƯỚC KHI GIỮ SÂN');
    const holdSessionId = `hold-session-${Date.now()}`;
    let proposedData = null;
    try {
      const holdReqRes = await request(`${GATEWAY_URL}/api/ai/chat`, {
        method: 'POST',
        body: JSON.stringify({
          message: 'Tôi muốn đặt sân bóng đá ngày mai lúc 18:00',
          session_id: holdSessionId,
        }),
      });

      assert(holdReqRes.status === 200, 'Gửi yêu cầu đặt sân thành công');
      assert(holdReqRes.data.intent === 'hold_slot', 'Nhận diện đúng ý định hold_slot');
      assert(holdReqRes.data.requires_user_confirmation === true, 'Kích hoạt cờ bắt buộc xác nhận: requires_user_confirmation = true');
      assert(holdReqRes.data.executed_tool === null, 'Đảm bảo KHÔNG tự tiện gọi create_booking_hold trước khi người dùng xác nhận');
      assert(holdReqRes.data.proposed_booking !== null, 'Trả về thông tin đề xuất giữ chỗ (proposed_booking)');
      assert(holdReqRes.data.proposed_booking?.sport_type === 'football', 'Thông tin đề xuất đúng môn thể thao: football');
      assert(holdReqRes.data.proposed_booking?.start_time === '18:00', 'Thông tin đề xuất đúng giờ bắt đầu: 18:00');
      proposedData = holdReqRes.data.proposed_booking;
      console.log(`     📋 Thông tin AI đề xuất: Sân ${proposedData?.field_id || 1}, Ngày ${proposedData?.date}, Giờ ${proposedData?.start_time}-${proposedData?.end_time}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra quy tắc xác nhận: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 6: Kiểm tra Phân quyền RBAC (Bảo vệ Giữ sân bằng JWT)
    // -------------------------------------------------------------------------
    console.log('\n6️⃣ KIỂM TRA KIỂM SOÁT PHÂN QUYỀN (JWT / RBAC) KHI XÁC NHẬN GIỮ SÂN');
    try {
      // 6.1 Gửi xác nhận nhưng KHÔNG có Authorization header
      const unauthRes = await request(`${GATEWAY_URL}/api/ai/agent/confirm-hold`, {
        method: 'POST',
        body: JSON.stringify({
          session_id: holdSessionId,
          booking_data: proposedData || { field_id: 1, date: '2026-10-23', start_time: '18:00', end_time: '19:00' },
        }),
      });
      assert(unauthRes.status === 401 || (unauthRes.data && !unauthRes.data.success), 'RBAC từ chối giữ chỗ khi chưa đăng nhập (Chặn Unauthorized)');

      // 6.2 Gửi xác nhận VỚI JWT Token hợp lệ (role = user)
      const userToken = generateMockToken('user', 99, 'Vũ Hoàng Nam');
      const authRes = await request(`${GATEWAY_URL}/api/ai/agent/confirm-hold`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${userToken}`,
        },
        body: JSON.stringify({
          session_id: holdSessionId,
          booking_data: proposedData || { field_id: 1, date: '2026-10-23', start_time: '18:00', end_time: '19:00' },
        }),
      });

      assert(authRes.status === 200 && authRes.data.success === true, 'Xác nhận giữ sân thành công sau khi xác thực JWT RBAC');
      assert(authRes.data.hold_result !== undefined, 'Nhận kết quả giữ chỗ 5-10 phút từ Booking Service');
      console.log(`     🎯 Giữ chỗ thành công! Hold ID: ${authRes.data.hold_result?.holdId || 'HOLD-AI-OK'}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra RBAC khi giữ sân: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TEST 7: Kiểm tra Lưu Lịch sử Hội thoại vào CSDL Độc lập (sporty_ai_db)
    // -------------------------------------------------------------------------
    console.log('\n7️⃣ KIỂM TRA LƯU TRỮ LỊCH SỬ HỘI THOẠI VÀO CSDL RIÊNG (sporty_ai_db)');
    try {
      const convRes = await request(`${GATEWAY_URL}/api/ai/conversations/${holdSessionId}`);
      assert(convRes.status === 200, 'Truy vấn lịch sử hội thoại thành công từ CSDL');
      assert(Array.isArray(convRes.data.messages), 'Định dạng danh sách tin nhắn hợp lệ');
      assert(convRes.data.messages.length >= 1, `Đã ghi lại ${convRes.data.messages.length} lượt tin nhắn vào bảng ai_agent_conversations`);
      console.log(`     💾 Số tin nhắn đã lưu trong CSDL sporty_ai_db cho phiên này: ${convRes.data.messages.length}`);
    } catch (err) {
      assert(false, `Lỗi kiểm tra lưu CSDL: ${err.message}`);
    }

    // -------------------------------------------------------------------------
    // TỔNG KẾT KẾT QUẢ
    // -------------------------------------------------------------------------
    console.log('\n====================================================================');
    console.log(`🏁 TỔNG KẾT KIỂM THỬ GIAI ĐOẠN 5: ${passedTests}/${totalTests} TESTS ĐẠT`);
    if (passedTests === totalTests) {
      console.log('🎉 TẤT CẢ CÁC BÀI TEST GIAI ĐOẠN 5 ĐỀU VƯỢT QUA XUẤT SẮC!');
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
