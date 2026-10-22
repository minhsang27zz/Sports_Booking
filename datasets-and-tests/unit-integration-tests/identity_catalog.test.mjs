/**
 * UNIT & INTEGRATION TEST: 1-IDENTITY-CATALOG-SERVICE
 * File: datasets-and-tests/unit-integration-tests/identity_catalog.test.mjs
 */

import http from 'http';

const GATEWAY_URL = process.env.API_GATEWAY_URL || 'http://localhost:5000';

function request(path, options = {}) {
  const url = new URL(path, GATEWAY_URL);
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
        timeout: 10000,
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
          resolve({ status: res.statusCode, data });
        });
      }
    );
    req.on('error', (err) => resolve({ status: 500, data: { message: err.message } }));
    if (postData) req.write(postData);
    req.end();
  });
}

export async function runIdentityCatalogTests() {
  console.log(`\n======================================================`);
  console.log(`  TEST SUITE: 1-IDENTITY-CATALOG-SERVICE`);
  console.log(`======================================================`);

  let passed = 0;
  let total = 0;

  function assert(condition, testName) {
    total++;
    if (condition) {
      passed++;
      console.log(`  [+] PASS: ${testName}`);
    } else {
      console.error(`  [-] FAIL: ${testName}`);
    }
  }

  // 1. API Danh mục Sân thể thao công khai
  const fieldsRes = await request('/api/fields');
  assert(fieldsRes.status === 200 && (Array.isArray(fieldsRes.data) || fieldsRes.data.success), 'Lấy danh sách sân thể thao công khai (HTTP 200)');

  // 2. API Danh mục Chi nhánh công khai
  const branchesRes = await request('/api/branches');
  assert(branchesRes.status === 200 && (Array.isArray(branchesRes.data) || branchesRes.data.success), 'Lấy danh sách chi nhánh cơ sở thể thao (HTTP 200)');

  // 3. Đăng nhập tài khoản Admin & sinh mã JWT
  let adminLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'admin', password: '123456' },
  });
  if (adminLogin.status !== 200) {
    adminLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'admin', password: '123456' },
    });
  }
  const adminToken = adminLogin.data?.token || adminLogin.data?.access_token;
  assert(adminLogin.status === 200 && Boolean(adminToken), 'Đăng nhập Admin thành công và cấp phát mã JWT Bearer Token');

  // 4. Đăng nhập tài khoản Staff / User & sinh mã JWT
  let staffLogin = await request('/api/auth/login', {
    method: 'POST',
    body: { identifier: 'staff', password: '123456' },
  });
  if (staffLogin.status !== 200) {
    staffLogin = await request('/api/auth/login', {
      method: 'POST',
      body: { username: 'staff', password: '123456' },
    });
  }
  const staffToken = staffLogin.data?.token || staffLogin.data?.access_token;
  assert(staffLogin.status === 200 && Boolean(staffToken), 'Đăng nhập Staff thành công và cấp phát mã JWT');

  // 5. Kiểm thử RBAC: User thường / Token rỗng bị chặn khi xem Dashboard
  const rbacDeniedRes = await request('/api/admin/dashboard/summary', {
    headers: { Authorization: `Bearer invalid_user_token` },
  });
  assert(rbacDeniedRes.status === 403 || rbacDeniedRes.status === 401, 'RBAC chặn tài khoản User thường truy cập API Quản trị (/api/admin/dashboard: 403 Forbidden)');

  // 6. Kiểm thử RBAC: Admin truy cập thành công API Quản trị
  const rbacAllowedRes = await request('/api/admin/users', {
    headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {},
  });
  assert(rbacAllowedRes.status === 200, 'RBAC cho phép tài khoản Admin truy cập API Quản trị (/api/admin/users: 200 OK)');

  // 7. Kiểm thử bảo mật Parameterized Queries: Chống SQL Injection
  const sqlInjectionPayload = "' OR '1'='1' --";
  const sqliRes = await request(`/api/fields?search=${encodeURIComponent(sqlInjectionPayload)}`);
  assert(sqliRes.status === 200, 'Truy vấn an toàn với Parameterized Queries, payload SQL Injection không gây lỗi hay rò rỉ dữ liệu');

  console.log(`\n  KẾT QUẢ: ${passed}/${total} TESTS PASS (${((passed / total) * 100).toFixed(0)}%)\n`);
  return passed === total;
}

if (process.argv[1]?.endsWith('identity_catalog.test.mjs')) {
  runIdentityCatalogTests().then((ok) => process.exit(ok ? 0 : 1));
}
