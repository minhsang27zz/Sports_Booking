import { getDbPool, sql, backfillUserReferralCodes } from './ormconfig';
import * as bcrypt from 'bcryptjs';

export async function runSeedData(): Promise<void> {
  console.log('[Seed] Đang kiểm tra và khởi tạo dữ liệu mẫu...');
  const pool = await getDbPool();

  try {
    // 1. Roles
    const rolesCount = await pool.request().query('SELECT COUNT(*) as cnt FROM roles');
    if (rolesCount.recordset[0].cnt === 0) {
      console.log('[Seed] Đang nạp dữ liệu Roles...');
      await pool.request().query(`
        INSERT INTO roles (id, name, description) VALUES 
        (1, N'Admin', N'Quản trị viên toàn quyền hệ thống'),
        (2, N'Staff', N'Nhân viên quản lý sân và vận hành cơ sở'),
        (3, N'User', N'Khách hàng đặt sân');
      `);
    }

    // 2. Branches
    const branchesCount = await pool.request().query('SELECT COUNT(*) as cnt FROM branches');
    if (branchesCount.recordset[0].cnt === 0) {
      console.log('[Seed] Đang nạp dữ liệu Branches...');
      await pool.request().query(`
        INSERT INTO branches (name, address, phone, lat, lng, map_embed, status) VALUES 
        (N'SPORTY Quận 1', N'123 Lê Lợi, P. Bến Thành, Q.1, TP. HCM', N'(028) 3822 0000', 10.7716, 106.7012, N'https://www.google.com/maps/embed?...', 'active'),
        (N'SPORTY Quận 7', N'56 Nguyễn Lương Bằng, P. Tân Phú, Q.7, TP. HCM', N'(028) 5410 6789', 10.7292, 106.7198, N'https://www.google.com/maps/embed?...', 'active'),
        (N'SPORTY Thủ Đức', N'280 Võ Văn Ngân, P. Bình Thọ, TP. Thủ Đức', N'(028) 3720 1234', 10.8498, 106.7585, N'https://www.google.com/maps/embed?...', 'active');
      `);
    }

    // Lấy id chi nhánh
    const bRes = await pool.request().query('SELECT id, name FROM branches');
    const branchMap: Record<string, number> = {};
    for (const b of bRes.recordset) {
      if (b.name.includes('Quận 1')) branchMap['q1'] = b.id;
      if (b.name.includes('Quận 7')) branchMap['q7'] = b.id;
      if (b.name.includes('Thủ Đức')) branchMap['td'] = b.id;
    }

    // 3. Users (Hỗ trợ 3 vai trò Admin, Staff, User và hồ sơ thể thao)
    const adminCheck = await pool.request().query("SELECT id FROM users WHERE username = 'admin'");
    const hashedPass = await bcrypt.hash('123456', 10);

    if (adminCheck.recordset.length === 0) {
      console.log('[Seed] Đang nạp dữ liệu Users (Admin, Staff, Customer)...');
      const usersToSeed = [
        {
          username: 'admin',
          full_name: 'Quản trị viên',
          email: 'admin@sporty.com',
          phone: '0123456789',
          role_id: 1,
          branch_id: null,
          favorite_sports: 'Bóng Đá, Tennis',
          sport_types: 'Bóng Đá, Tennis',
          age: 30,
          position: 'Hậu vệ',
          favorite_position: 'Hậu vệ',
          skill_level: 'advanced',
          fair_play: 100,
          fair_play_score: 100.0,
        },
        {
          username: 'staff',
          full_name: 'Nhân viên CSKH',
          email: 'staff@sporty.com',
          phone: '0999888777',
          role_id: 2,
          branch_id: branchMap['q1'] || null,
          favorite_sports: 'Cầu Lông',
          sport_types: 'Cầu Lông',
          age: 26,
          position: 'Đánh đôi',
          favorite_position: 'Đánh đôi',
          skill_level: 'intermediate',
          fair_play: 100,
          fair_play_score: 100.0,
        },
        {
          username: 'staff_q7',
          full_name: 'Nguyễn Văn Hùng (Staff Q7)',
          email: 'hung.staff@sporty.com',
          phone: '0988777666',
          role_id: 2,
          branch_id: branchMap['q7'] || null,
          favorite_sports: 'Bóng Đá',
          sport_types: 'Bóng Đá',
          age: 28,
          position: 'Thủ môn',
          favorite_position: 'Thủ môn',
          skill_level: 'intermediate',
          fair_play: 100,
          fair_play_score: 100.0,
        },
        {
          username: 'user',
          full_name: 'Người dùng',
          email: 'user@gmail.com',
          phone: '0987654321',
          role_id: 3,
          branch_id: null,
          favorite_sports: 'Bóng Đá',
          sport_types: 'Bóng Đá',
          age: 23,
          position: 'Tiền vệ',
          favorite_position: 'Tiền vệ',
          skill_level: 'intermediate',
          fair_play: 98,
          fair_play_score: 98.0,
        },
        {
          username: 'hoanghai99',
          full_name: 'Nguyễn Hoàng Hải',
          email: 'hoanghai@gmail.com',
          phone: '0901234567',
          role_id: 3,
          branch_id: null,
          favorite_sports: 'Bóng Đá, Cầu Lông',
          sport_types: 'Bóng Đá, Cầu Lông',
          age: 25,
          position: 'Tiền đạo',
          favorite_position: 'Tiền đạo',
          skill_level: 'advanced',
          fair_play: 99,
          fair_play_score: 99.0,
        },
        {
          username: 'linhdan_le',
          full_name: 'Lê Linh Đan',
          email: 'linhdan@gmail.com',
          phone: '0912345678',
          role_id: 3,
          branch_id: null,
          favorite_sports: 'Cầu Lông',
          sport_types: 'Cầu Lông',
          age: 22,
          position: 'Đơn nữ',
          favorite_position: 'Đơn nữ',
          skill_level: 'intermediate',
          fair_play: 96,
          fair_play_score: 96.0,
        },
        {
          username: 'minhtuanbk',
          full_name: 'Trần Minh Tuấn',
          email: 'tuan.tran@yahoo.com',
          phone: '0923456789',
          role_id: 3,
          branch_id: null,
          favorite_sports: 'Bóng Rổ',
          sport_types: 'Bóng Rổ',
          age: 27,
          position: 'Hậu vệ ghi điểm',
          favorite_position: 'Hậu vệ ghi điểm',
          skill_level: 'advanced',
          fair_play: 100,
          fair_play_score: 100.0,
        },
        {
          username: 'soccerboy',
          full_name: 'Đoàn Văn Hậu',
          email: 'hau.doan@vn.net',
          phone: '0967890123',
          role_id: 3,
          branch_id: null,
          favorite_sports: 'Bóng Đá',
          sport_types: 'Bóng Đá',
          age: 25,
          position: 'Hậu vệ cánh',
          favorite_position: 'Hậu vệ cánh',
          skill_level: 'advanced',
          fair_play: 100,
          fair_play_score: 100.0,
        },
      ];

      for (const u of usersToSeed) {
        await pool.request()
          .input('username', sql.NVarChar, u.username)
          .input('password', sql.NVarChar, hashedPass)
          .input('fullname', sql.NVarChar, u.full_name)
          .input('email', sql.NVarChar, u.email)
          .input('phone', sql.NVarChar, u.phone)
          .input('role_id', sql.Int, u.role_id)
          .input('branch_id', sql.Int, u.branch_id)
          .input('favorite_sports', sql.NVarChar, u.favorite_sports)
          .input('sport_types', sql.NVarChar, u.sport_types)
          .input('age', sql.Int, u.age)
          .input('position', sql.NVarChar, u.position)
          .input('favorite_position', sql.NVarChar, u.favorite_position)
          .input('skill_level', sql.NVarChar, u.skill_level)
          .input('fair_play', sql.Int, u.fair_play)
          .input('fair_play_score', sql.Decimal(5, 2), u.fair_play_score)
          .query(`
            IF NOT EXISTS (SELECT 1 FROM users WHERE username = @username)
            BEGIN
              INSERT INTO users (
                username, password, full_name, fullname, email, phone, role_id, branch_id, is_locked,
                favorite_sports, sport_types, age, position, favorite_position, skill_level, fair_play, fair_play_score
              ) VALUES (
                @username, @password, @fullname, @fullname, @email, @phone, @role_id, @branch_id, 0,
                @favorite_sports, @sport_types, @age, @position, @favorite_position, @skill_level, @fair_play, @fair_play_score
              );
            END
          `);
      }
    }

    // 4. Fields (Danh mục sân đa môn thể thao)
    const fieldsCount = await pool.request().query('SELECT COUNT(*) as cnt FROM fields');
    if (fieldsCount.recordset[0].cnt === 0) {
      console.log('[Seed] Đang nạp dữ liệu Fields...');
      const fieldsToSeed = [
        {
          branch_id: branchMap['q1'] || 1,
          name: 'Sân bóng cỏ nhân tạo A',
          type: 'Bóng Đá',
          price: 200000,
          image_url: '/soccer_bg.png',
          status: 'active',
          description: 'Sân bóng 7 người cỏ nhân tạo tiêu chuẩn FIFA, dàn đèn Led siêu sáng.',
        },
        {
          branch_id: branchMap['q1'] || 1,
          name: 'Sân bóng cỏ nhân tạo B',
          type: 'Bóng Đá',
          price: 220000,
          image_url: '/soccer_bg.png',
          status: 'active',
          description: 'Sân 7 người mặt cỏ êm, khu vực khán đài có mái che thoáng mát.',
        },
        {
          branch_id: branchMap['td'] || 3,
          name: 'Sân cầu lông Sky (Sân 1)',
          type: 'Cầu Lông',
          price: 50000,
          image_url: '/badminton_bg.png',
          status: 'active',
          description: 'Sân thảm chuyên dụng chống trơn trượt, trần cao chuẩn quốc tế.',
        },
        {
          branch_id: branchMap['td'] || 3,
          name: 'Sân cầu lông Sky (Sân 2)',
          type: 'Cầu Lông',
          price: 50000,
          image_url: '/badminton_bg.png',
          status: 'active',
          description: 'Sân thảm đạt chuẩn thi đấu cầu lông đôi và đơn.',
        },
        {
          branch_id: branchMap['q1'] || 1,
          name: 'Sân Tennis Riverside',
          type: 'Tennis',
          price: 150000,
          image_url: '/tennis_bg.png',
          status: 'active',
          description: 'Sân cứng cao cấp view bờ sông mát mẻ, dịch vụ nhặt bóng chuyên nghiệp.',
        },
        {
          branch_id: branchMap['q7'] || 2,
          name: 'Sân bóng rổ Đa Năng',
          type: 'Bóng Rổ',
          price: 80000,
          image_url: '/basketball_bg.png',
          status: 'active',
          description: 'Sân sàn gỗ trong nhà, trụ rổ tiêu chuẩn thi đấu FIBA.',
        },
        {
          branch_id: branchMap['q7'] || 2,
          name: 'Sân bóng đá Mini C',
          type: 'Bóng Đá',
          price: 180000,
          image_url: '/soccer_bg.png',
          status: 'active',
          description: 'Sân 5 người phù hợp luyện tập kỹ thuật và đá giao hữu câu lạc bộ.',
        },
      ];

      for (const f of fieldsToSeed) {
        await pool.request()
          .input('branch_id', sql.Int, f.branch_id)
          .input('name', sql.NVarChar, f.name)
          .input('type', sql.NVarChar, f.type)
          .input('price', sql.Decimal(10, 2), f.price)
          .input('image_url', sql.NVarChar, f.image_url)
          .input('status', sql.NVarChar, f.status)
          .input('description', sql.NVarChar, f.description)
          .query(`
            INSERT INTO fields (branch_id, name, type, price_per_hour, image_url, status, description)
            VALUES (@branch_id, @name, @type, @price, @image_url, @status, @description);
          `);
      }
    }

    // 5. Reviews
    const reviewsCount = await pool.request().query('SELECT COUNT(*) as cnt FROM reviews');
    if (reviewsCount.recordset[0].cnt === 0) {
      console.log('[Seed] Đang nạp dữ liệu Reviews mẫu...');
      await pool.request().query(`
        DECLARE @User1 INT = (SELECT TOP 1 id FROM users WHERE username = 'hoanghai99');
        DECLARE @User2 INT = (SELECT TOP 1 id FROM users WHERE username = 'linhdan_le');
        DECLARE @User3 INT = (SELECT TOP 1 id FROM users WHERE username = 'soccerboy');
        
        DECLARE @Field1 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%nhân tạo A%');
        DECLARE @Field2 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%cầu lông Sky (Sân 1)%');
        DECLARE @Field3 INT = (SELECT TOP 1 id FROM fields WHERE name LIKE N'%Tennis%');

        IF (@User1 IS NOT NULL AND @Field1 IS NOT NULL)
        BEGIN
            INSERT INTO reviews (user_id, field_id, rating, comment) VALUES 
            (@User1, @Field1, 5, N'Sân rất đẹp, mặt cỏ êm, ánh sáng đèn pha cực tốt cho buổi tối.'),
            (@User2, @Field2, 4, N'Sân cầu lông thảm chuẩn, tuy nhiên khu vực vệ sinh phòng thay đồ hơi nóng.'),
            (@User3, @Field1, 5, N'Tuyệt vời! Giá hợp lý so với các sân lân cận.'),
            (@User1, @Field3, 4, N'Mặt sân tennis chuẩn, nhặt bóng nhiệt tình.'),
            (@User2, @Field1, 3, N'Khá ổn nhưng cuối tuần đông quá đặt toàn hết sân.');
        END
      `);
    }

    await backfillUserReferralCodes(pool);

    console.log('[Seed] ✅ Quá trình nạp dữ liệu mẫu hoàn tất thành công!');
  } catch (err: any) {
    console.error('[Seed] Lỗi nạp dữ liệu mẫu:', err.message);
  }
}

// Chạy trực tiếp nếu file được gọi bằng node
if (require.main === module) {
  runSeedData().then(() => process.exit(0)).catch(() => process.exit(1));
}
