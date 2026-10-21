import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import poolPromise from './config/db.js';
import sql from 'mssql';
import bcrypt from 'bcryptjs';
import reportRoutes from './routes/reportRoutes.js';
dotenv.config();

const app = express();

app.use(cors());
app.use(express.json());

// Helper function to get DB pool
const getPool = () => poolPromise;

app.get('/', (req, res) => {
  res.send('Sport Booking API (SQL Server) is running...');
});

app.get('/api/test', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query('SELECT GETDATE() as serverTime');
    res.json({ 
      message: 'Kết nối SQL Server thành công!', 
      serverTime: result.recordset[0].serverTime 
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Lỗi kết nối database', error: err.message });
  }
});

// --- AUTHENTICATION ---
app.post('/api/auth/register', async (req, res) => {
  const { username, password, phone } = req.body;
  if (!username || !password || !phone) {
    return res.status(400).json({ success: false, message: 'Vui lòng điền đầy đủ thông tin bắt buộc!' });
  }

  try {
    const pool = await getPool();
    
    // Kiểm tra xem username đã tồn tại chưa
    const checkUser = await pool.request()
      .input('username', sql.NVarChar, username)
      .query('SELECT id FROM users WHERE username = @username');
      
    if (checkUser.recordset.length > 0) {
      return res.status(400).json({ success: false, message: 'Tên tài khoản này đã có người sử dụng.' });
    }

    // Mã hoá mật khẩu
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    // Đăng ký mới (role_id mặc định là 3 cho user bình thường)
    await pool.request()
      .input('username', sql.NVarChar, username)
      .input('password', sql.NVarChar, hashedPassword)
      .input('phone', sql.NVarChar, phone)
      .query('INSERT INTO users (username, password, phone, role_id) VALUES (@username, @password, @phone, 3)');

    console.log(`[AUTH] New user registered: ${username}`);
    res.json({ success: true, message: 'Đăng ký thành công! Vui lòng đăng nhập.' });
  } catch (err) {
    console.error('[AUTH] Lỗi khi đăng ký:', err);
    res.status(500).json({ success: false, message: 'Lỗi hệ thống máy chủ.', error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { identifier, password } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('username', sql.NVarChar, identifier)
      .query('SELECT * FROM users WHERE username = @username');

    const user = result.recordset[0];
    
    if (user) {
      // Kiểm tra mật khẩu mã hoá (Hỗ trợ cả fallback mật khẩu cũ)
      let isMatch = false;
      try {
        isMatch = await bcrypt.compare(password, user.password);
      } catch (err) {
        isMatch = false;
      }
      
      if (isMatch || password === user.password) {
        console.log(`[AUTH] User '${user.username}' (Role: ${user.role_id}) logged in.`);
        res.json({
          success: true,
          user: {
            id: user.id,
            username: user.username,
            name: user.username, // Using username as name for now as we don't have name col
            role_id: user.role_id,
            phone: user.phone || ''
          },
          token: 'jwt-token-' + user.id
        });
      } else {
        res.status(401).json({ success: false, message: 'Sai thông tin đăng nhập hoặc mật khẩu.' });
      }
    } else {
      res.status(401).json({ success: false, message: 'Sai thông tin đăng nhập hoặc mật khẩu.' });
    }
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/auth/bookings', async (req, res) => {
  const { username } = req.query;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('username', sql.NVarChar, username)
      .query(`
        SELECT b.*, 
          CASE 
            WHEN b.booking_status = N'Đã huỷ' THEN N'Đã huỷ'
            WHEN b.booking_status = N'Đã duyệt' THEN N'Đã duyệt'
            WHEN b.payment_status = N'Chưa thanh toán' THEN N'Chờ thanh toán'
            ELSE b.booking_status 
          END as status,
          f.name as fieldName 
        FROM bookings b
        JOIN fields f ON b.field_id = f.id
        JOIN users u ON b.user_id = u.id
        WHERE u.username = @username
        ORDER BY b.created_at DESC
      `);
    res.json({ success: true, data: result.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- BRANCHES & FIELDS ---
app.get('/api/branches', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query('SELECT * FROM branches');
    res.json({ success: true, data: result.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/fields/availability', async (req, res) => {
  const { date } = req.query;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('date', sql.Date, date)
      .input('excludeStatus', sql.NVarChar, 'Đã huỷ')
      .query(`
        SELECT f.id as fieldId, 
                CASE 
                  WHEN COUNT(b.id) >= 16 THEN N'Hết sân'
                  WHEN COUNT(b.id) > 0 THEN N'Đã có lịch'
                  ELSE N'Còn sân'
                END as status
         FROM fields f
         LEFT JOIN bookings b ON f.id = b.field_id AND b.booking_date = @date AND b.booking_status != @excludeStatus
         GROUP BY f.id
      `);
    res.json({ success: true, data: result.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/fields/:id/booked-slots', async (req, res) => {
  const { id } = req.params;
  const { date } = req.query;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('fieldId', sql.Int, id)
      .input('date', sql.Date, date)
      .input('excludeStatus', sql.NVarChar, 'Đã huỷ')
      .query("SELECT start_time FROM bookings WHERE field_id = @fieldId AND booking_date = @date AND booking_status != @excludeStatus");
    
    // Format TIME to HH:mm
    const bookedSlots = result.recordset.map(r => {
      const time = r.start_time;
      return `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;
    });
    
    res.json({ success: true, bookedSlots });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- BOOKING ---
// Helper sinh booking_code duy nhất: SP + YYYYMMDD + 4 chữ số
const genBookingCode = async (pool) => {
  const d = new Date();
  const prefix = `SP${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}`;
  const r = await pool.request()
    .input('prefix', sql.NVarChar, prefix + '%')
    .query(`SELECT COUNT(*) as cnt FROM bookings WHERE booking_code LIKE @prefix`);
  const seq = String(r.recordset[0].cnt + 1).padStart(4, '0');
  return prefix + seq;
};

app.post('/api/booking/confirm', async (req, res) => {
  const { fieldId, userId, date, time, price } = req.body;
  console.log('[BOOKING] Incoming request:', { fieldId, userId, date, time, price });

  if (!fieldId || !date || !time) {
    return res.status(400).json({ success: false, message: 'Thiếu thông tin bắt buộc: fieldId, date, time.' });
  }

  try {
    const pool = await getPool();
    const finalUserId = userId ? Number(userId) : null;
    if (!finalUserId)
      return res.status(400).json({ success: false, message: 'Bạn cần đăng nhập để đặt sân.' });

    const userCheck = await pool.request().input('uid', sql.Int, finalUserId)
      .query('SELECT id FROM users WHERE id = @uid');
    if (userCheck.recordset.length === 0)
      return res.status(400).json({ success: false, message: `Không tìm thấy người dùng id=${finalUserId}.` });

    const fieldCheck = await pool.request().input('fid', sql.Int, fieldId)
      .query('SELECT id, price_per_hour FROM fields WHERE id = @fid');
    if (fieldCheck.recordset.length === 0)
      return res.status(400).json({ success: false, message: `Không tìm thấy sân id=${fieldId}.` });

    const finalPrice = price > 0 ? price : fieldCheck.recordset[0].price_per_hour;
    const bookingCode = await genBookingCode(pool);
    // payment_expired_at = 5 phút sau
    const expiredAt = new Date(Date.now() + 5 * 60 * 1000);

    const result = await pool.request()
      .input('userId', sql.Int, finalUserId)
      .input('fieldId', sql.Int, fieldId)
      .input('date', sql.Date, date)
      .input('time', sql.VarChar, time)
      .input('price', sql.Decimal(10, 2), finalPrice)
      .input('bookingCode', sql.NVarChar, bookingCode)
      .input('expiredAt', sql.DateTime2, expiredAt)
      .query(`
        INSERT INTO bookings
          (user_id, field_id, booking_date, start_time, end_time, total_price,
           booking_status, payment_status, booking_code, payment_expired_at)
        VALUES
          (@userId, @fieldId, @date, @time, DATEADD(hour,1,CAST(@time AS TIME)), @price,
           N'Chờ thanh toán', N'pending_payment', @bookingCode, @expiredAt);
        SELECT SCOPE_IDENTITY() as bookingId;
      `);

    const bookingId = result.recordset[0].bookingId;
    console.log(`[BOOKING] Created bookingId=${bookingId}, code=${bookingCode}`);
    res.json({ success: true, message: 'Đã tạo đơn đặt sân!', bookingId, bookingCode });
  } catch (err) {
    console.error('[BOOKING] ERROR:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// Kiểm tra trạng thái thanh toán theo bookingId (frontend poll mỗi 3s)
app.get('/api/bookings/:id/payment-status', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    const r = await pool.request().input('id', sql.Int, id)
      .query(`SELECT booking_code, booking_status, payment_status, paid_at, payment_expired_at, total_price FROM bookings WHERE id = @id`);
    if (r.recordset.length === 0)
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn.' });

    const bk = r.recordset[0];

    // Tự động expire nếu quá hạn và chưa thanh toán
    if (bk.payment_status === 'pending_payment' && bk.payment_expired_at && new Date() > new Date(bk.payment_expired_at)) {
      await pool.request().input('id', sql.Int, id)
        .query(`
          UPDATE bookings SET payment_status='expired', booking_status=N'Hết hạn' WHERE id=@id AND payment_status='pending_payment';
          UPDATE payments SET status=N'Thất bại' WHERE booking_id=@id AND status=N'Đang xử lý';
        `);
      bk.payment_status = 'expired';
      bk.booking_status = 'Hết hạn';
    }
    res.json({ success: true, ...bk });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- SEARCH ---
app.post('/api/fields/search', async (req, res) => {
  const { keyword } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('keyword', sql.NVarChar, `%${keyword}%`)
      .query('SELECT * FROM fields WHERE name LIKE @keyword OR type LIKE @keyword');
    res.json({ success: true, data: result.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- ADMIN ---
app.use('/api/admin/reports', reportRoutes);

app.get('/api/admin/users', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT id, username, phone, role_id, created_at, email,
             ISNULL(full_name, username) as fullname,
             ISNULL(is_locked, 0) as is_locked
      FROM users
      ORDER BY created_at DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


// --- STAFF MANAGEMENT (role_id = 2) ---
// Lấy danh sách nhân sự (role_id = 2)
app.get('/api/admin/staff', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT u.id, u.username, u.phone, u.role_id, u.created_at,
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as fullname,
             ISNULL(u.email, '') as email,
             u.branch_id,
             ISNULL(u.is_locked, 0) as is_locked
      FROM users u
      WHERE u.role_id = 2
      ORDER BY u.created_at DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Thêm nhân sự mới (role_id = 2)
app.post('/api/admin/staff', async (req, res) => {
  const { fullname, email, phone, password, branch_id } = req.body;
  if (!fullname || !phone || !password) {
    return res.status(400).json({ success: false, message: 'Thiếu thông tin bắt buộc (họ tên, SĐT, mật khẩu)!' });
  }
  try {
    const pool = await getPool();
    // Kiểm tra SĐT đã tồn tại chưa
    const checkPhone = await pool.request()
      .input('phone', sql.NVarChar, phone)
      .query('SELECT id FROM users WHERE phone = @phone');
    if (checkPhone.recordset.length > 0) {
      return res.status(400).json({ success: false, message: 'Số điện thoại này đã được sử dụng!' });
    }
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const username = phone;
    const result = await pool.request()
      .input('username', sql.NVarChar, username)
      .input('password', sql.NVarChar, hashedPassword)
      .input('phone', sql.NVarChar, phone)
      .input('fullname', sql.NVarChar, fullname)
      .input('email', sql.NVarChar, email || null)
      .input('branchId', sql.Int, branch_id || null)
      .query(`
        INSERT INTO users (username, password, phone, full_name, email, branch_id, role_id, is_locked)
        OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone,
               ISNULL(INSERTED.full_name, INSERTED.username) as fullname,
               INSERTED.email, INSERTED.branch_id, INSERTED.role_id,
               ISNULL(INSERTED.is_locked, 0) as is_locked, INSERTED.created_at
        VALUES (@username, @password, @phone, @fullname, @email, @branchId, 2, 0)
      `);
    res.json({ success: true, data: result.recordset[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Sửa thông tin nhân sự
app.put('/api/admin/staff/:id', async (req, res) => {
  const { id } = req.params;
  const { fullname, email, phone, branch_id } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, id)
      .input('fullname', sql.NVarChar, fullname)
      .input('email', sql.NVarChar, email || null)
      .input('phone', sql.NVarChar, phone)
      .input('branchId', sql.Int, branch_id || null)
      .query(`
        UPDATE users
        SET full_name = @fullname, email = @email, phone = @phone, branch_id = @branchId
        OUTPUT INSERTED.id, INSERTED.username, INSERTED.phone,
               ISNULL(INSERTED.full_name, INSERTED.username) as fullname,
               INSERTED.email, INSERTED.branch_id, INSERTED.role_id,
               ISNULL(INSERTED.is_locked, 0) as is_locked, INSERTED.created_at
        WHERE id = @id AND role_id = 2
      `);
    if (result.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy nhân sự!' });
    }
    res.json({ success: true, data: result.recordset[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Khoá / Mở khoá tài khoản nhân sự
app.post('/api/admin/staff/:id/toggle-lock', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    const current = await pool.request()
      .input('id', sql.Int, id)
      .query('SELECT is_locked FROM users WHERE id = @id AND role_id = 2');
    if (current.recordset.length === 0) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy nhân sự!' });
    }
    const newState = current.recordset[0].is_locked ? 0 : 1;
    await pool.request()
      .input('id', sql.Int, id)
      .input('isLocked', sql.Bit, newState)
      .query('UPDATE users SET is_locked = @isLocked WHERE id = @id AND role_id = 2');
    res.json({ success: true, is_locked: newState === 1 });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Xoá nhân sự
app.delete('/api/admin/staff/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query('DELETE FROM users WHERE id = @id AND role_id = 2');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});



app.get('/api/admin/bookings', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT b.*, 
        CASE 
          WHEN b.booking_status = N'Đã huỷ' THEN N'Đã huỷ'
          WHEN b.booking_status = N'Đã duyệt' THEN N'Đã duyệt'
          WHEN b.payment_status = N'Chưa thanh toán' THEN N'Chờ thanh toán'
          ELSE b.booking_status 
        END as status,
        u.username, f.name as fieldName 
      FROM bookings b
      JOIN users u ON b.user_id = u.id
      JOIN fields f ON b.field_id = f.id
      ORDER BY b.created_at DESC
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Get all branches for admin
app.get('/api/admin/branches', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query('SELECT * FROM branches');
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.get('/api/admin/fields', async (req, res) => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT f.*, b.address, f.price_per_hour as price
      FROM fields f
      LEFT JOIN branches b ON f.branch_id = b.id
    `);
    res.json(result.recordset);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Create/Update/Delete Branches
app.post('/api/admin/branches', async (req, res) => {
  const { name, address, phone, mapEmbed, lat, lng } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('name', sql.NVarChar, name)
      .input('address', sql.NVarChar, address)
      .input('phone', sql.NVarChar, phone)
      .input('mapEmbed', sql.NVarChar, mapEmbed)
      .input('lat', sql.Float, lat)
      .input('lng', sql.Float, lng)
      .query(`
        INSERT INTO branches (name, address, phone, map_embed, lat, lng)
        OUTPUT INSERTED.*
        VALUES (@name, @address, @phone, @mapEmbed, @lat, @lng)
      `);
    res.json({ success: true, data: result.recordset[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/admin/branches/:id', async (req, res) => {
  const { id } = req.params;
  const { name, address, phone, mapEmbed, lat, lng } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, id)
      .input('name', sql.NVarChar, name)
      .input('address', sql.NVarChar, address)
      .input('phone', sql.NVarChar, phone)
      .input('mapEmbed', sql.NVarChar, mapEmbed)
      .input('lat', sql.Float, lat)
      .input('lng', sql.Float, lng)
      .query(`
        UPDATE branches 
        SET name = @name, address = @address, phone = @phone, map_embed = @mapEmbed, lat = @lat, lng = @lng
        OUTPUT INSERTED.*
        WHERE id = @id
      `);
    res.json({ success: true, data: result.recordset[0] });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/admin/branches/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request().input('id', sql.Int, id).query('DELETE FROM branches WHERE id = @id');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Fields CRUD
app.post('/api/admin/fields', async (req, res) => {
  const { branchId, name, type, price } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('branchId', sql.Int, branchId)
      .input('name', sql.NVarChar, name)
      .input('type', sql.NVarChar, type)
      .input('price', sql.Decimal(10, 2), price)
      .query(`
        INSERT INTO fields (branch_id, name, type, price_per_hour, status)
        OUTPUT INSERTED.*
        VALUES (@branchId, @name, @type, @price, 'active')
      `);
    const field = result.recordset[0];
    res.json({ success: true, data: { ...field, price: field.price_per_hour } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.put('/api/admin/fields/:id', async (req, res) => {
  const { id } = req.params;
  const { branchId, name, type, price } = req.body;
  try {
    const pool = await getPool();
    const result = await pool.request()
      .input('id', sql.Int, id)
      .input('branchId', sql.Int, branchId)
      .input('name', sql.NVarChar, name)
      .input('type', sql.NVarChar, type)
      .input('price', sql.Decimal(10, 2), price)
      .query(`
        UPDATE fields 
        SET branch_id = @branchId, name = @name, type = @type, price_per_hour = @price
        OUTPUT INSERTED.*
        WHERE id = @id
      `);
    const field = result.recordset[0];
    res.json({ success: true, data: { ...field, price: field.price_per_hour } });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

app.delete('/api/admin/fields/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request().input('id', sql.Int, id).query('DELETE FROM fields WHERE id = @id');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Approve booking
app.post('/api/admin/bookings/:id/approve', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query(`UPDATE bookings SET booking_status = N'Đã duyệt' WHERE id = @id`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Cancel booking
app.post('/api/admin/bookings/:id/cancel', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query(`UPDATE bookings SET booking_status = N'Đã huỷ' WHERE id = @id`);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Delete booking
app.delete('/api/admin/bookings/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request()
      .input('id', sql.Int, id)
      .query('DELETE FROM bookings WHERE id = @id');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// --- PAYMENT SYSTEM ---
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || 'sporty-sepay-secret-2025';
const BANK_ID        = process.env.BANK_CODE       || 'MB';       // MB Bank
const ACCOUNT_NO     = process.env.BANK_ACCOUNT_NO || '270320057979';
const ACCOUNT_NAME   = process.env.BANK_ACCOUNT_NAME || 'TRUONG MINH SANG';
const IS_PRODUCTION  = process.env.NODE_ENV === 'production';

console.log(`[PAYMENT] Provider: ${process.env.PAYMENT_PROVIDER || 'sepay'}, Production: ${IS_PRODUCTION}`);
console.log(`[PAYMENT] Bank: ${BANK_ID} - ${ACCOUNT_NO} - ${ACCOUNT_NAME}`);

// Tạo QR và lưu lịch sử payment
app.post('/api/payment/request', async (req, res) => {
  const { bookingId } = req.body;
  if (!bookingId)
    return res.status(400).json({ success: false, message: 'Thiếu bookingId.' });

  try {
    const pool = await getPool();
    const bk = await pool.request().input('id', sql.Int, bookingId)
      .query(`SELECT booking_code, total_price, payment_status FROM bookings WHERE id=@id`);
    if (bk.recordset.length === 0)
      return res.status(404).json({ success: false, message: 'Không tìm thấy đơn.' });

    const { booking_code, total_price, payment_status } = bk.recordset[0];
    if (payment_status !== 'pending_payment')
      return res.status(400).json({ success: false, message: 'Đơn không ở trạng thái chờ thanh toán.' });

    const amount = Number(total_price);
    // Nội dung chuyển khoản = booking_code để webhook nhận diện
    const addInfo = encodeURIComponent(booking_code);
    const qrUrl = `https://img.vietqr.io/image/${BANK_ID}-${ACCOUNT_NO}-compact2.png?amount=${amount}&addInfo=${addInfo}&accountName=${encodeURIComponent(ACCOUNT_NAME)}`;

    // Lưu payments record (dùng booking_code làm transaction_code)
    // Dùng TRY CATCH trong SQL Server và kiểm tra transaction_code để xử lý race condition và cho phép thử lại
    await pool.request()
      .input('bookingId', sql.Int, bookingId)
      .input('amount', sql.Decimal(10,2), amount)
      .input('txCode', sql.NVarChar, booking_code)
      .query(`
        BEGIN TRY
          IF NOT EXISTS (SELECT 1 FROM payments WHERE transaction_code = @txCode)
          BEGIN
            INSERT INTO payments (booking_id, amount, transaction_code, status)
            VALUES (@bookingId, @amount, @txCode, N'Đang xử lý');
          END
          ELSE
          BEGIN
            -- Nếu đã có giao dịch nhưng ở trạng thái khác 'Thành công', ta đưa về 'Đang xử lý'
            UPDATE payments
            SET status = N'Đang xử lý', amount = @amount
            WHERE transaction_code = @txCode AND status != N'Thành công';
          END
        END TRY
        BEGIN CATCH
          -- Bỏ qua lỗi vi phạm UNIQUE constraint (2627 hoặc 2601) nếu xảy ra ghi trùng đồng thời (race condition)
          IF ERROR_NUMBER() NOT IN (2627, 2601)
          BEGIN
            THROW;
          END
        END CATCH
      `);

    res.json({ success: true, transactionId: booking_code, bookingCode: booking_code, qrUrl, amount });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

// Huỷ giao dịch chủ động từ user
app.post('/api/payment/cancel-booking/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const pool = await getPool();
    await pool.request().input('bId', sql.Int, id).query(`
      UPDATE bookings
      SET booking_status=N'Đã huỷ', payment_status='expired'
      WHERE id=@bId AND payment_status='pending_payment';

      UPDATE payments
      SET status=N'Thất bại'
      WHERE booking_id=@bId AND status=N'Đang xử lý';
    `);
    res.json({ success: true, message: 'Đã huỷ đơn.' });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

// API Hướng Frontend (để check kết quả real-time Webhook đã duyệt chưa)
app.get('/api/payment/check/:id', async (req, res) => {
  const { id } = req.params;
  try {
     const pool = await getPool();
     const txCount = await pool.request()
       .input('txCode', sql.NVarChar, id)
       .query(`SELECT status FROM payments WHERE transaction_code = @txCode`);
     
     if (txCount.recordset.length === 0) return res.status(404).json({ success: false, message: 'Giao dịch không tồn tại' });
     
     const dbStatus = txCount.recordset[0].status; // 'Đang xử lý', 'Thành công'
     
     let frontendStatus = 'waiting';
     if(dbStatus === 'Thành công') frontendStatus = 'success';
     else if(dbStatus === 'Thất bại') frontendStatus = 'timeout';

     res.json({ success: true, status: frontendStatus });
  } catch (e) {
     res.status(500).json({ success: false, message: e.message });
  }
});

// WEBHOOK nhận từ SePay (format thật)
// SePay gửi: POST với header 'apikey: YOUR_API_KEY' hoặc body chứa token
// Doc: https://docs.sepay.vn/webhook.html
app.post('/api/payment/webhook', async (req, res) => {
  // ── Xác thực SePay: dùng API Key trong header hoặc WEBHOOK_SECRET ──
  const apiKey = req.headers['apikey'] || req.headers['api-key'] || '';
  const tokenHeader = req.headers['x-webhook-token'] || req.query.token || '';

  const isValidSePay = apiKey && process.env.SEPAY_API_KEY && apiKey === process.env.SEPAY_API_KEY;
  const isValidSecret = tokenHeader === WEBHOOK_SECRET;

  if (!isValidSePay && !isValidSecret) {
    console.warn('[WEBHOOK] Unauthorized. apikey:', apiKey ? 'present' : 'missing', 'token:', tokenHeader ? 'present' : 'missing');
    return res.status(401).json({ success: false, message: 'Unauthorized' });
  }

  const body = req.body;
  console.log('[WEBHOOK] Authenticated. Body:', JSON.stringify(body).slice(0, 300));

  // SePay gửi 1 object, không phải array
  // Format SePay: { id, gateway, transactionDate, accountNumber, subAccount, 
  //                 code, content, transferType, transferAmount, accumulated,
  //                 referenceCode, description }
  const transactions = Array.isArray(body.data) ? body.data
    : body.transferAmount !== undefined ? [body]   // SePay single object
    : body.data ? [body.data]
    : [];

  if (transactions.length === 0)
    return res.json({ success: true, message: 'OK - no transactions' });

  try {
    const pool = await getPool();
    for (const tx of transactions) {
      // SePay fields: content/description, transferAmount, id/referenceCode
      const content  = (tx.content || tx.description || tx.transaction_content || '').toUpperCase();
      const amountIn = Number(tx.transferAmount || tx.amount_in || tx.amount || 0);
      const bankTxId = String(tx.id || tx.referenceCode || tx.transaction_id || `AUTO-${Date.now()}`);
      const gateway  = tx.gateway || tx.bankName || BANK_ID;

      // Tìm booking_code dạng SP + 12 ký tự số
      const match = content.match(/SP\d{12}/i);
      if (!match) { console.log('[WEBHOOK] No booking_code in:', content); continue; }
      const bookingCode = match[0].toUpperCase();
      console.log(`[WEBHOOK] Found code=${bookingCode}, amount=${amountIn}, bankTxId=${bankTxId}`);

      // Chống xử lý trùng
      const dupCheck = await pool.request().input('txId', sql.NVarChar, bankTxId)
        .query(`SELECT id FROM bookings WHERE payment_transaction_id=@txId`);
      if (dupCheck.recordset.length > 0) {
        console.log(`[WEBHOOK] Duplicate transaction ${bankTxId}, skip.`);
        continue;
      }

      // Tìm booking
      const bkRes = await pool.request().input('code', sql.NVarChar, bookingCode)
        .query(`SELECT id, total_price, payment_status, payment_expired_at FROM bookings WHERE booking_code=@code`);
      if (bkRes.recordset.length === 0) { console.log(`[WEBHOOK] Booking ${bookingCode} not found`); continue; }

      const bk = bkRes.recordset[0];

      // Kiểm tra còn hiệu lực
      if (bk.payment_status !== 'pending_payment') {
        console.log(`[WEBHOOK] Booking ${bookingCode} status=${bk.payment_status}, skip.`); continue;
      }
      if (bk.payment_expired_at && new Date() > new Date(bk.payment_expired_at)) {
        console.log(`[WEBHOOK] Booking ${bookingCode} expired, skip.`); continue;
      }

      // Kiểm tra số tiền (cho phép lệch 1000đ)
      if (amountIn < Number(bk.total_price) - 1000) {
        console.log(`[WEBHOOK] Amount mismatch: got ${amountIn}, need ${bk.total_price}`); continue;
      }

      // Cập nhật booking + payments
      const now = new Date();
      await pool.request()
        .input('bId', sql.Int, bk.id)
        .input('txId', sql.NVarChar, bankTxId)
        .input('paidAt', sql.DateTime2, now)
        .query(`
          UPDATE bookings
          SET booking_status=N'Đã đặt sân', payment_status='paid',
              paid_at=@paidAt, payment_transaction_id=@txId
          WHERE id=@bId
        `);

      await pool.request().input('code', sql.NVarChar, bookingCode)
        .query(`UPDATE payments SET status=N'Thành công' WHERE transaction_code=@code`);

      // Thông báo cho user
      try {
        await pool.request().input('bId', sql.Int, bk.id).query(`
          INSERT INTO notifications (user_id, title, content)
          SELECT user_id, N'Thanh toán thành công 🎉',
                 N'Đơn ' + booking_code + N' đã thanh toán. Chúc bạn thi đấu vui vẻ!'
          FROM bookings WHERE id=@bId
        `);
      } catch (_) {}

      console.log(`[WEBHOOK] ✅ Auto-confirmed booking ${bookingCode} (id=${bk.id})`);
    }
    res.json({ success: true, message: 'Webhook processed' });
  } catch (e) {
    console.error('[WEBHOOK ERROR]:', e);
    res.status(500).json({ success: false, message: e.message });
  }
});

// [DEV ONLY] Giả lập ngân hàng — CHỈ hoạt động khi NODE_ENV != 'production'
app.post('/api/payment/simulate-webhook/:bookingCode', async (req, res) => {
  if (IS_PRODUCTION) {
    return res.status(403).json({ success: false, message: 'Không khả dụng trong môi trường production.' });
  }
  const { bookingCode } = req.params;
  try {
    const pool = await getPool();
    const bk = await pool.request().input('code', sql.NVarChar, bookingCode)
      .query(`SELECT total_price FROM bookings WHERE booking_code=@code`);
    if (bk.recordset.length === 0)
      return res.status(404).json({ success: false, message: 'Không tìm thấy booking.' });
    const amount = Number(bk.recordset[0].total_price);

    // Giả lập đúng format SePay
    const fakePayload = {
      id: `SIM${Date.now()}`,
      gateway: 'MB',
      transactionDate: new Date().toISOString(),
      accountNumber: ACCOUNT_NO,
      content: `CHUYEN KHOAN ${bookingCode} SPORTY`,
      transferType: 'in',
      transferAmount: amount,
      referenceCode: `SIM${Date.now()}`,
      description: `Demo payment ${bookingCode}`,
    };

    await fetch(`http://localhost:${PORT}/api/payment/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-webhook-token': WEBHOOK_SECRET   // dùng secret thay vì API key cho dev
      },
      body: JSON.stringify(fakePayload)
    });
    res.json({ success: true, message: `[DEV] Đã giả lập thanh toán cho ${bookingCode}!` });
  } catch (e) {
    res.status(500).json({ success: false, message: e.message });
  }
});

// CRON: Tự động expire đơn quá hạn (1 phút/lần)
setInterval(async () => {
  try {
    const pool = await getPool();
    const result = await pool.request().query(`
      UPDATE bookings
      SET payment_status='expired', booking_status=N'Hết hạn'
      OUTPUT INSERTED.id
      WHERE payment_status='pending_payment'
        AND payment_expired_at IS NOT NULL
        AND payment_expired_at < GETUTCDATE()
    `);
    if (result.recordset.length > 0) {
      const ids = result.recordset.map(r => r.id);
      console.log(`[CRON] Expired bookings: ${ids.join(', ')}`);
      for (const bId of ids) {
        await pool.request().input('bId', sql.Int, bId)
          .query(`UPDATE payments SET status=N'Thất bại' WHERE booking_id=@bId AND status=N'Đang xử lý'`);
      }
    }
  } catch (err) {
    console.error('[CRON ERROR]', err.message);
  }
}, 60000);

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
