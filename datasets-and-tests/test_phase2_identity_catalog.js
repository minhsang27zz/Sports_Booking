const GATEWAY_URL = 'http://localhost:5000';

async function runTests() {
  console.log('======================================================================');
  console.log('🧪 BẮT ĐẦU KIỂM THỬ GIAI ĐOẠN 2 - IDENTITY & CATALOG SERVICE QUA GATEWAY');
  console.log('======================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
      failed++;
    }
  }

  // --- 1. Test Gateway Health ---
  console.log('1. Kiểm tra kết nối Gateway:');
  try {
    const res = await fetch(`${GATEWAY_URL}/api/test`);
    const data = await res.json();
    assert(res.ok && data.message.includes('thành công'), 'GET /api/test hoạt động tương thích frontend');
  } catch (e) {
    assert(false, `GET /api/test lỗi: ${e.message}`);
  }

  // --- 2. Test Auth & RBAC ---
  console.log('\n2. Kiểm tra Xác thực & Phân quyền RBAC:');
  let adminToken = '';
  let staffToken = '';
  let userToken = '';

  // 2.1 Admin login
  try {
    const res = await fetch(`${GATEWAY_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'admin', password: '123456' }),
    });
    const data = await res.json();
    adminToken = data.token;
    assert(res.ok && data.success && data.user.role_id === 1 && data.user.role === 'admin', 'Đăng nhập Admin thành công, cấp token JWT và role_id = 1');
  } catch (e) {
    assert(false, `Admin login lỗi: ${e.message}`);
  }

  // 2.2 Staff login
  try {
    const res = await fetch(`${GATEWAY_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'staff', password: '123456' }),
    });
    const data = await res.json();
    staffToken = data.token;
    assert(res.ok && data.success && data.user.role_id === 2 && data.user.role === 'staff', 'Đăng nhập Staff thành công, role_id = 2');
  } catch (e) {
    assert(false, `Staff login lỗi: ${e.message}`);
  }

  // 2.3 User registration & login
  const testPhone = '098' + Math.floor(1000000 + Math.random() * 9000000);
  const testUsername = 'testuser_' + Date.now().toString().slice(-4);
  try {
    const regRes = await fetch(`${GATEWAY_URL}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: testUsername,
        password: 'Password@123',
        phone: testPhone,
        fullname: 'Khách Hàng Kiểm Thử',
      }),
    });
    const regData = await regRes.json();
    assert(regRes.ok && regData.success, `Đăng ký tài khoản mới ${testUsername} thành công`);

    const loginRes = await fetch(`${GATEWAY_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: testUsername, password: 'Password@123' }),
    });
    const loginData = await loginRes.json();
    userToken = loginData.token;
    assert(loginRes.ok && loginData.success && loginData.user.role_id === 3, 'Đăng nhập User vừa tạo thành công, role_id = 3');
  } catch (e) {
    assert(false, `Register/Login lỗi: ${e.message}`);
  }

  // 2.4 Profile & Me
  try {
    const meRes = await fetch(`${GATEWAY_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    const meData = await meRes.json();
    assert(meRes.ok && meData.success && meData.user.username === testUsername, 'GET /api/auth/me xác thực token Bearer thành công');

    // Update profile với hồ sơ thể thao
    const updateRes = await fetch(`${GATEWAY_URL}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        fullname: 'Khách Hàng Năng Động',
        favorite_sports: 'Bóng Đá, Cầu Lông',
        age: 24,
        position: 'Tiền đạo',
        skill_level: 'advanced',
      }),
    });
    const updateData = await updateRes.json();
    assert(updateRes.ok && updateData.success, 'PUT /api/auth/profile cập nhật thông tin và hồ sơ thể thao thành công');

    const profileRes = await fetch(`${GATEWAY_URL}/api/auth/profile`, {
      headers: { Authorization: `Bearer ${userToken}` },
    });
    const profileData = await profileRes.json();
    assert(profileData.user.favorite_sports === 'Bóng Đá, Cầu Lông' && profileData.user.age === 24, 'Hồ sơ thể thao (môn chơi, độ tuổi, vị trí) được lưu trữ chính xác');
  } catch (e) {
    assert(false, `Profile API lỗi: ${e.message}`);
  }

  // --- 3. Test Users & Staff Management ---
  console.log('\n3. Kiểm tra Quản lý Người dùng & Nhân sự (Admin):');
  let testStaffId = null;
  try {
    // 3.1 Get users
    const usersRes = await fetch(`${GATEWAY_URL}/api/admin/users`);
    const usersData = await usersRes.json();
    assert(Array.isArray(usersData) && usersData.length > 0, `GET /api/admin/users trả về mảng ${usersData.length} người dùng (Dashboard format)`);

    // 3.2 Get staff
    const staffRes = await fetch(`${GATEWAY_URL}/api/admin/staff`);
    const staffData = await staffRes.json();
    assert(Array.isArray(staffData) && staffData.length > 0, `GET /api/admin/staff trả về mảng ${staffData.length} nhân viên (TabStaff format)`);

    // 3.3 Create staff (TabStaff payload)
    const staffPhone = '097' + Math.floor(1000000 + Math.random() * 9000000);
    const createStaffRes = await fetch(`${GATEWAY_URL}/api/admin/staff`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullname: 'Nhân viên Thử Nghiệm',
        email: 'staff.test@sporty.vn',
        phone: staffPhone,
        password: 'Password@123',
        branch_id: 1,
      }),
    });
    const createStaffData = await createStaffRes.json();
    testStaffId = createStaffData.data?.id;
    assert(createStaffRes.ok && createStaffData.success && testStaffId, `POST /api/admin/staff tạo nhân sự ID: ${testStaffId} thành công`);

    // 3.4 Update staff
    const updateStaffRes = await fetch(`${GATEWAY_URL}/api/admin/staff/${testStaffId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullname: 'Nhân viên Thử Nghiệm (Đã Sửa)',
        email: 'staff.updated@sporty.vn',
        phone: staffPhone,
        branch_id: 2,
      }),
    });
    const updateStaffData = await updateStaffRes.json();
    assert(updateStaffRes.ok && updateStaffData.success && updateStaffData.data.fullname.includes('(Đã Sửa)'), 'PUT /api/admin/staff/:id sửa nhân sự thành công');

    // 3.5 Toggle lock staff
    const lockStaffRes = await fetch(`${GATEWAY_URL}/api/admin/staff/${testStaffId}/toggle-lock`, { method: 'POST' });
    const lockStaffData = await lockStaffRes.json();
    assert(lockStaffRes.ok && lockStaffData.success && lockStaffData.is_locked === true, 'POST /api/admin/staff/:id/toggle-lock khóa nhân sự thành công');

    // 3.6 Delete staff
    const delStaffRes = await fetch(`${GATEWAY_URL}/api/admin/staff/${testStaffId}`, { method: 'DELETE' });
    const delStaffData = await delStaffRes.json();
    assert(delStaffRes.ok && delStaffData.success, 'DELETE /api/admin/staff/:id xóa nhân sự thử nghiệm thành công');
  } catch (e) {
    assert(false, `Users/Staff API lỗi: ${e.message}`);
  }

  // --- 4. Test Branches Management ---
  console.log('\n4. Kiểm tra Quản lý Chi nhánh (Branches):');
  let testBranchId = null;
  try {
    // 4.1 Public branches (Contact.jsx format: { success: true, data: [...] })
    const pubRes = await fetch(`${GATEWAY_URL}/api/branches`);
    const pubData = await pubRes.json();
    assert(pubRes.ok && pubData.success && Array.isArray(pubData.data), `GET /api/branches trả về { success: true, data: [...] } (${pubData.data.length} chi nhánh)`);

    // 4.2 Admin branches (Dashboard format: array)
    const admRes = await fetch(`${GATEWAY_URL}/api/admin/branches`);
    const admData = await admRes.json();
    assert(Array.isArray(admData) && admData.length > 0, `GET /api/admin/branches trả về mảng trực tiếp cho Admin`);

    // 4.3 Create branch (TabBranches payload)
    const createBRes = await fetch(`${GATEWAY_URL}/api/admin/branches`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SPORTY Bình Thạnh Demo',
        address: '456 Điện Biên Phủ, P.25, Q. Bình Thạnh',
        phone: '028 1234 5678',
        lat: 10.8012,
        lng: 106.7112,
        mapEmbed: 'https://maps.google.com/...',
      }),
    });
    const createBData = await createBRes.json();
    testBranchId = createBData.data?.id;
    assert(createBRes.ok && createBData.success && testBranchId, `POST /api/admin/branches tạo chi nhánh ID: ${testBranchId} thành công`);

    // 4.4 Update branch
    const updateBRes = await fetch(`${GATEWAY_URL}/api/admin/branches/${testBranchId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'SPORTY Bình Thạnh (Cập nhật)',
        address: '456 Điện Biên Phủ, P.25, Q. Bình Thạnh',
        phone: '028 9999 8888',
      }),
    });
    const updateBData = await updateBRes.json();
    assert(updateBRes.ok && updateBData.success && updateBData.data.name.includes('(Cập nhật)'), 'PUT /api/admin/branches/:id cập nhật chi nhánh thành công');

    // 4.5 Delete branch
    const delBRes = await fetch(`${GATEWAY_URL}/api/admin/branches/${testBranchId}`, { method: 'DELETE' });
    const delBData = await delBRes.json();
    assert(delBRes.ok && delBData.success, 'DELETE /api/admin/branches/:id xóa chi nhánh thử nghiệm thành công');
  } catch (e) {
    assert(false, `Branches API lỗi: ${e.message}`);
  }

  // --- 5. Test Fields Management & Inter-service APIs ---
  console.log('\n5. Kiểm tra Quản lý Sân thể thao (Fields) & API Nội bộ:');
  let testFieldId = null;
  try {
    // 5.1 Admin fields (FieldList/Dashboard format: array)
    const admFieldsRes = await fetch(`${GATEWAY_URL}/api/admin/fields`);
    const admFieldsData = await admFieldsRes.json();
    assert(Array.isArray(admFieldsData) && admFieldsData.length > 0 && admFieldsData[0].price !== undefined, `GET /api/admin/fields trả về mảng ${admFieldsData.length} sân có kèm thuộc tính price`);

    // 5.2 Public fields
    const pubFieldsRes = await fetch(`${GATEWAY_URL}/api/fields`);
    const pubFieldsData = await pubFieldsRes.json();
    assert(pubFieldsRes.ok && pubFieldsData.success && Array.isArray(pubFieldsData.data), 'GET /api/fields trả về { success: true, data: [...] }');

    // 5.3 Search fields
    const searchRes = await fetch(`${GATEWAY_URL}/api/fields/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ keyword: 'Bóng Đá' }),
    });
    const searchData = await searchRes.json();
    assert(searchRes.ok && searchData.success && Array.isArray(searchData.data), `POST /api/fields/search tìm kiếm thành công ${searchData.data.length} sân bóng đá`);

    // 5.4 Create field (TabFields payload: branchId, price)
    const createFieldRes = await fetch(`${GATEWAY_URL}/api/admin/fields`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        branchId: 1,
        name: 'Sân Futsal Demo Trong Nhà',
        type: 'Bóng Đá',
        price: 250000,
      }),
    });
    const createFieldData = await createFieldRes.json();
    testFieldId = createFieldData.data?.id;
    assert(createFieldRes.ok && createFieldData.success && testFieldId, `POST /api/admin/fields tạo sân mới ID: ${testFieldId} thành công`);

    // 5.5 Internal APIs for Booking & AI services
    const internalPricingRes = await fetch(`${GATEWAY_URL}/api/internal/fields/${testFieldId}/pricing`);
    const internalPricingData = await internalPricingRes.json();
    assert(internalPricingRes.ok && internalPricingData.success && internalPricingData.data.standard_price_per_hour === 250000, 'GET /api/internal/fields/:id/pricing tra cứu giá niêm yết cho Booking/AI services thành công');

    const internalListRes = await fetch(`${GATEWAY_URL}/api/internal/fields`);
    const internalListData = await internalListRes.json();
    assert(internalListRes.ok && internalListData.success && internalListData.count > 0, 'GET /api/internal/fields danh mục sân nội bộ hoạt động chính xác');

    // 5.6 Delete field
    const delFieldRes = await fetch(`${GATEWAY_URL}/api/admin/fields/${testFieldId}`, { method: 'DELETE' });
    const delFieldData = await delFieldRes.json();
    assert(delFieldRes.ok && delFieldData.success, 'DELETE /api/admin/fields/:id xóa sân thử nghiệm thành công');
  } catch (e) {
    assert(false, `Fields API lỗi: ${e.message}`);
  }

  // --- 6. Test Reviews Management ---
  console.log('\n6. Kiểm tra Quản lý Đánh giá (Reviews):');
  let testReviewId = null;
  try {
    const listRes = await fetch(`${GATEWAY_URL}/api/reviews`);
    const listData = await listRes.json();
    assert(listRes.ok && listData.success && Array.isArray(listData.data), `GET /api/reviews lấy ${listData.data.length} đánh giá toàn hệ thống`);

    const fieldReviewRes = await fetch(`${GATEWAY_URL}/api/reviews/field/1`);
    const fieldReviewData = await fieldReviewRes.json();
    assert(fieldReviewRes.ok && fieldReviewData.success, 'GET /api/reviews/field/:fieldId lấy đánh giá theo sân thành công');

    // Create review
    const createRevRes = await fetch(`${GATEWAY_URL}/api/reviews`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: 1,
        fieldId: 1,
        rating: 5,
        comment: 'Sân chất lượng tuyệt hảo, nhân viên hỗ trợ nhiệt tình!',
      }),
    });
    const createRevData = await createRevRes.json();
    testReviewId = createRevData.data?.id;
    assert(createRevRes.ok && createRevData.success && testReviewId, `POST /api/reviews gửi đánh giá mới ID: ${testReviewId} thành công`);

    // Delete review
    const delRevRes = await fetch(`${GATEWAY_URL}/api/reviews/${testReviewId}`, { method: 'DELETE' });
    const delRevData = await delRevRes.json();
    assert(delRevRes.ok && delRevData.success, 'DELETE /api/reviews/:id xóa đánh giá thử nghiệm thành công');
  } catch (e) {
    assert(false, `Reviews API lỗi: ${e.message}`);
  }

  // --- 7. Test Swagger Docs ---
  console.log('\n7. Kiểm tra Tài liệu Swagger/OpenAPI:');
  try {
    const swaggerRes = await fetch(`${GATEWAY_URL}/api/docs`);
    assert(swaggerRes.ok, 'Tài liệu Swagger / OpenAPI tại http://localhost:5000/api/docs khả dụng');
  } catch (e) {
    assert(false, `Swagger lỗi: ${e.message}`);
  }

  // --- SUMMARY ---
  console.log('\n======================================================================');
  console.log(`📊 TỔNG KẾT KẾT QUẢ KIỂM THỬ: ${passed} PASS, ${failed} FAIL`);
  if (failed === 0) {
    console.log('🎉 TẤT CẢ CÁC TIÊU CHÍ NGHIỆM THU GIAI ĐOẠN 2 ĐÃ ĐẠT 100%!');
  } else {
    console.log('⚠️ Cần kiểm tra lại các mục thất bại.');
  }
  console.log('======================================================================');
  process.exit(failed === 0 ? 0 : 1);
}

runTests();
