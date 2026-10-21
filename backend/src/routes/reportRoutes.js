import express from 'express';
import poolPromise from '../config/db.js';
import sql from 'mssql';

const router = express.Router();
const getPool = () => poolPromise;

// Build filter conditions
const buildFilters = (req) => {
  let conditions = ['1=1'];
  let { startDate, endDate, branchId, fieldId, status, paymentMethod } = req.query;

  if (startDate) conditions.push(`CAST(b.created_at AS DATE) >= '${startDate}'`);
  if (endDate) conditions.push(`CAST(b.created_at AS DATE) <= '${endDate}'`);
  if (branchId) conditions.push(`f.branch_id = ${branchId}`);
  if (fieldId) conditions.push(`b.field_id = ${fieldId}`);
  if (status) conditions.push(`b.booking_status = N'${status}'`);
  if (paymentMethod) conditions.push(`b.payment_method = N'${paymentMethod}'`);

  return conditions.join(' AND ');
};

// 1. Tổng quan (Overview)
router.get('/overview', async (req, res) => {
  try {
    const pool = await getPool();
    const filter = buildFilters(req);
    
    // Dùng b.created_at thay vì b.booking_date cho revenue để tính thời điểm tạo đơn. Nhưng b.booking_date cũng ok.
    const statsQuery = `
      SELECT 
        (SELECT ISNULL(SUM(total_price), 0) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.payment_status = 'paid' AND ${filter}) as total_revenue,
        (SELECT COUNT(*) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE ${filter}) as total_bookings,
        (SELECT COUNT(*) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.payment_status = 'paid' AND ${filter}) as paid_bookings,
        (SELECT COUNT(*) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.payment_status = 'pending_payment' AND ${filter}) as pending_bookings,
        (SELECT COUNT(*) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.booking_status = N'Đã huỷ' AND ${filter}) as cancelled_bookings,
        (SELECT COUNT(*) FROM fields WHERE status = 'active') as active_fields,
        (SELECT COUNT(*) FROM fields WHERE status = 'maintenance') as maintenance_fields,
        (SELECT COUNT(*) FROM users WHERE role_id = 3) as total_customers,
        (SELECT COUNT(*) FROM branches) as total_branches,
        (SELECT ISNULL(SUM(total_price), 0) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.payment_status = 'paid' AND CAST(b.created_at AS DATE) = CAST(GETDATE() AS DATE) AND ${filter}) as revenue_today,
        (SELECT ISNULL(SUM(total_price), 0) FROM bookings b JOIN fields f ON b.field_id = f.id WHERE b.payment_status = 'paid' AND MONTH(b.created_at) = MONTH(GETDATE()) AND YEAR(b.created_at) = YEAR(GETDATE()) AND ${filter}) as revenue_month
    `;

    const stats = await pool.request().query(statsQuery);

    const revenue7Days = await pool.request().query(`
      SELECT CAST(b.created_at AS DATE) as date, ISNULL(SUM(b.total_price), 0) as revenue, COUNT(b.id) as bookings
      FROM bookings b JOIN fields f ON b.field_id = f.id
      WHERE b.payment_status = 'paid' AND ${filter}
      GROUP BY CAST(b.created_at AS DATE)
      ORDER BY date ASC
    `);

    const branchRev = await pool.request().query(`
      SELECT br.name, ISNULL(SUM(b.total_price), 0) as revenue
      FROM bookings b
      JOIN fields f ON b.field_id = f.id
      JOIN branches br ON f.branch_id = br.id
      WHERE b.payment_status = 'paid' AND ${filter}
      GROUP BY br.name
    `);

    res.json({
      success: true,
      stats: stats.recordset[0],
      charts: {
        revenueByDate: revenue7Days.recordset,
        branchRevenue: branchRev.recordset
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 2. Doanh thu (Revenue)
router.get('/revenue', async (req, res) => {
  try {
    const pool = await getPool();
    const filter = buildFilters(req);

    const data = await pool.request().query(`
      SELECT b.id, b.booking_code, u.full_name as customer, u.phone, f.name as field, br.name as branch,
             b.booking_date, b.start_time, b.total_price, b.payment_status, b.booking_status
      FROM bookings b
      JOIN users u ON b.user_id = u.id
      JOIN fields f ON b.field_id = f.id
      JOIN branches br ON f.branch_id = br.id
      WHERE ${filter}
      ORDER BY b.created_at DESC
    `);

    res.json({ success: true, data: data.recordset });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// 3. Lượt đặt sân (Bookings)
router.get('/bookings', async (req, res) => {
    try {
        const pool = await getPool();
        const filter = buildFilters(req);
        const data = await pool.request().query(`
            SELECT b.*, u.full_name as customer, f.name as field, br.name as branch
            FROM bookings b
            JOIN users u ON b.user_id = u.id
            JOIN fields f ON b.field_id = f.id
            JOIN branches br ON f.branch_id = br.id
            WHERE ${filter}
            ORDER BY b.created_at DESC
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 4. Thanh toán (Payments)
router.get('/payments', async (req, res) => {
    try {
        const pool = await getPool();
        // Lấy từ bảng payments
        const data = await pool.request().query(`
            SELECT p.id, p.amount, p.transaction_code, p.payment_method, p.status, p.created_at,
                   b.booking_code, u.full_name as customer
            FROM payments p
            JOIN bookings b ON p.booking_id = b.id
            JOIN users u ON b.user_id = u.id
            ORDER BY p.created_at DESC
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 5. Sân bóng (Fields)
router.get('/fields', async (req, res) => {
    try {
        const pool = await getPool();
        const data = await pool.request().query(`
            SELECT f.id, f.name, f.type, f.price_per_hour, f.status, br.name as branch,
                   COUNT(b.id) as total_bookings,
                   ISNULL(SUM(b.total_price), 0) as total_revenue
            FROM fields f
            LEFT JOIN branches br ON f.branch_id = br.id
            LEFT JOIN bookings b ON b.field_id = f.id AND b.payment_status = 'paid'
            GROUP BY f.id, f.name, f.type, f.price_per_hour, f.status, br.name
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 6. Chi nhánh (Branches)
router.get('/branches', async (req, res) => {
    try {
        const pool = await getPool();
        const data = await pool.request().query(`
            SELECT br.id, br.name, br.address,
                   (SELECT COUNT(*) FROM fields f WHERE f.branch_id = br.id) as total_fields,
                   COUNT(b.id) as total_bookings,
                   ISNULL(SUM(b.total_price), 0) as total_revenue
            FROM branches br
            LEFT JOIN fields f2 ON f2.branch_id = br.id
            LEFT JOIN bookings b ON b.field_id = f2.id AND b.payment_status = 'paid'
            GROUP BY br.id, br.name, br.address
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 7. Khách hàng (Customers)
router.get('/customers', async (req, res) => {
    try {
        const pool = await getPool();
        const data = await pool.request().query(`
            SELECT u.id, u.username, ISNULL(u.full_name, u.username) as full_name, u.phone, u.email,
                   COUNT(b.id) as total_bookings,
                   ISNULL(SUM(CASE WHEN b.payment_status = 'paid' THEN b.total_price ELSE 0 END), 0) as total_spent
            FROM users u
            LEFT JOIN bookings b ON b.user_id = u.id
            WHERE u.role_id = 3
            GROUP BY u.id, u.username, u.full_name, u.phone, u.email
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 8. Nhân sự (Staff)
router.get('/staff', async (req, res) => {
    try {
        const pool = await getPool();
        const data = await pool.request().query(`
            SELECT u.id, u.username, ISNULL(u.full_name, u.username) as full_name, u.phone, u.is_locked,
                   br.name as branch_name
            FROM users u
            LEFT JOIN branches br ON u.branch_id = br.id
            WHERE u.role_id = 2
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// 9. Chi tiết (Detail)
router.get('/detail', async (req, res) => {
    try {
        const pool = await getPool();
        const filter = buildFilters(req);
        const data = await pool.request().query(`
            SELECT b.id, b.booking_code, b.booking_date, b.start_time, b.end_time, b.total_price,
                   b.payment_status, b.booking_status,
                   u.full_name as customer, u.phone, 
                   f.name as field, br.name as branch
            FROM bookings b
            JOIN users u ON b.user_id = u.id
            JOIN fields f ON b.field_id = f.id
            JOIN branches br ON f.branch_id = br.id
            WHERE ${filter}
            ORDER BY f.name, b.booking_date DESC
        `);
        res.json({ success: true, data: data.recordset });
    } catch(err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
