import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import axios from 'axios';
import { API_BASE_URL } from '../utils/apiConfig';
import {
  captureReferralFromUrl,
  getActiveReferralCode,
  clearReferralCode,
  normalizeReferralCode,
} from '../utils/referralTracker';

const Auth = () => {
  const location = useLocation();
  const [isLogin, setIsLogin] = useState(() => {
    const params = new URLSearchParams(location.search);
    return !(params.get('mode') === 'register' || params.get('ref'));
  });
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [referralCode, setReferralCode] = useState(() =>
    captureReferralFromUrl(location.search, location.pathname) || getActiveReferralCode() || ''
  );
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const navigate = useNavigate();

  useEffect(() => {
    const captured = captureReferralFromUrl(location.search, location.pathname) || getActiveReferralCode();
    if (captured) {
      setReferralCode((prev) => prev || captured);
    }
    const params = new URLSearchParams(location.search);
    if (params.get('ref') || params.get('mode') === 'register') {
      setIsLogin(false);
    }
  }, [location.search, location.pathname]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    
    if (isLogin) {
      setLoading(true);
      try {
        const res = await axios.post(`${API_BASE_URL}/api/auth/login`, {
          identifier,
          password
        });
        
        if (res.data.success) {
          localStorage.setItem('user', JSON.stringify(res.data.user));
          localStorage.setItem('token', res.data.token);
          window.dispatchEvent(new Event('sporty:auth-changed'));
          
          if (res.data.user.role_id === 1 || res.data.user.role_id === 2) {
            navigate('/dashboard');
          } else {
            navigate('/');
          }
        }
      } catch (err) {
        setError(err.response?.data?.message || 'Lỗi kết nối máy chủ');
      } finally {
        setLoading(false);
      }
    } else {
      setLoading(true);
      try {
        const cleanRef = normalizeReferralCode(referralCode || getActiveReferralCode() || '');
        const registerPayload = {
          username: identifier,
          password: password,
          phone: phone,
          ...(cleanRef ? { referral_code: cleanRef } : {}),
        };
        const res = await axios.post(`${API_BASE_URL}/api/auth/register`, registerPayload);
        
        if (res.data.success) {
          clearReferralCode();
          alert('Đăng ký tài khoản thành công! Khởi tạo trang đăng nhập...');
          // Chuyển sang chế độ đăng nhập nhưng giữ lại tài khoản
          setIsLogin(true);
          setPassword('');
          setPhone('');
          setReferralCode('');
        }
      } catch (err) {
        setError(err.response?.data?.message || 'Lỗi hệ thống khi đăng ký');
      } finally {
        setLoading(false);
      }
    }
  };

  return (
    <div className="container d-flex justify-content-center align-items-center px-3 px-sm-4" style={{ minHeight: '100vh', paddingTop: 'clamp(80px, 12vh, 100px)', paddingBottom: '40px', position: 'relative', zIndex: 10 }}>
      <div className="auth-split-container auth-fade-in shadow-2xl">
        {/* Left Sidebar - Image Section */}
        <div className="auth-sidebar" style={{ backgroundImage: 'url(/auth_bg.png)' }}>
          <div className="auth-sidebar-overlay"></div>
          <div className="auth-sidebar-content">
            <div className="mb-3 d-inline-block px-3 py-1" style={{ background: 'var(--primary-neon)', color: '#000', borderRadius: '50px', fontSize: '0.75rem', fontWeight: 900, letterSpacing: '1px' }}>
              OFFICIAL PARTNER
            </div>
            <h1 style={{ fontWeight: 900, fontSize: 'clamp(2.5rem, 6vw, 4rem)', margin: '0 0 10px 0', letterSpacing: '2px', textShadow: '0 0 30px rgba(46, 204, 113, 0.4)' }}>SPORTY</h1>
            <p style={{ color: 'rgba(255,255,255,0.8)', fontSize: '1.1rem', fontWeight: 500, lineHeight: 1.4 }}>
              Hệ thống quản lý & đặt sân <br /><span style={{ color: 'var(--primary-neon)' }}>chuyên nghiệp nhất</span> Việt Nam.
            </p>
          </div>
        </div>

        {/* Right Section - Form */}
        <div className="auth-form-section">
          <div className="mb-4 mb-md-5">
            <h2 style={{ fontWeight: 900, letterSpacing: '-1px', color: '#fff', fontSize: 'clamp(1.8rem, 5vw, 2.8rem)', marginBottom: '10px' }}>
               {isLogin ? 'Đăng nhập' : 'Đăng ký'}
            </h2>
            <div style={{ width: '50px', height: '4px', background: 'var(--primary-neon)', borderRadius: '2px', marginBottom: '16px' }}></div>
            <p className="text-muted" style={{ fontSize: '0.9rem' }}>
              Chào mừng bạn trở lại! Vui lòng điền thông tin bên dưới để tiếp tục.
            </p>
            {error && <div className="alert alert-danger p-2 small">{error}</div>}
          </div>

          <form onSubmit={handleSubmit}>
            {!isLogin && (
              <div className="mb-4">
                <label className="form-label text-muted small fw-bold mb-2" style={{ letterSpacing: '1px' }}>SỐ ĐIỆN THOẠI</label>
                <input 
                  type="text" 
                  className="form-control professional-input" 
                  placeholder="0912345678" 
                  value={phone}
                  onChange={e => setPhone(e.target.value)}
                  required 
                />
              </div>
            )}
            
            <div className="mb-4">
              <label className="form-label text-muted small fw-bold mb-2" style={{ letterSpacing: '1px' }}>TÀI KHOẢN (Tên/Email)</label>
              <input 
                type="text" 
                className="form-control professional-input" 
                placeholder="Ví dụ: admin, staff, user" 
                value={identifier}
                onChange={e => setIdentifier(e.target.value)}
                required 
              />
            </div>

            <div className={isLogin ? 'mb-5' : 'mb-4'}>
              <div className="d-flex justify-content-between align-items-center mb-2">
                <label className="form-label text-muted small fw-bold m-0" style={{ letterSpacing: '1px' }}>MẬT KHẨU</label>
                {isLogin && <a href="#" className="small text-decoration-none" style={{ color: 'var(--primary-neon)', fontSize: '0.8rem', fontWeight: 600 }}>Quên mật khẩu?</a>}
              </div>
              <input 
                type="password" 
                className="form-control professional-input" 
                placeholder="••••••••" 
                value={password}
                onChange={e => setPassword(e.target.value)}
                required 
              />
            </div>

            {!isLogin && (
              <div className="mb-4">
                <label className="form-label text-muted small fw-bold mb-2" style={{ letterSpacing: '1px' }}>
                  MÃ GIỚI THIỆU ĐỒNG ĐỘI (Tùy chọn)
                </label>
                <input
                  type="text"
                  className="form-control professional-input"
                  placeholder="VD: REF_HOANGHAI_2 (nhận thưởng sau đơn đầu tiên)"
                  value={referralCode}
                  onChange={(e) => setReferralCode(e.target.value.toUpperCase())}
                />
                {normalizeReferralCode(referralCode) && (
                  <div
                    className="mt-2 px-3 py-1.5 rounded-3 small fw-bold"
                    style={{
                      background: 'rgba(16, 185, 129, 0.14)',
                      border: '1px solid rgba(52, 211, 153, 0.4)',
                      color: '#6ee7b7',
                    }}
                  >
                    🎁 Đã áp mã giới thiệu <strong>{normalizeReferralCode(referralCode)}</strong> — Hoàn tất đơn đặt sân/giải đầu tiên để cả 2 cùng nhận thưởng +100 điểm & Voucher -15%!
                  </div>
                )}
              </div>
            )}

            <button type="submit" disabled={loading} className="btn btn-professional w-100 py-3 mb-4 shadow-lg text-uppercase">
               {loading ? 'ĐANG XỬ LÝ...' : (isLogin ? 'Vào hệ thống' : 'Tạo tài khoản ngay')}
            </button>
          </form>

          <div className="mt-4 pt-4 border-top border-secondary border-opacity-10 text-center">
            <p className="text-muted small mb-0" style={{ fontSize: '0.9rem' }}>
              {isLogin ? 'Chưa có tài khoản Sporty?' : 'Bạn đã có tài khoản?'} 
              <button 
                className="btn btn-link p-0 ms-2" 
                style={{ color: 'var(--primary-neon)', fontWeight: 800, textDecoration: 'none', fontSize: '0.9rem' }}
                onClick={() => setIsLogin(!isLogin)}
              >
                 {isLogin ? 'Đăng ký miễn phí' : 'Đăng nhập ngay'}
              </button>
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};

// Removed old inputStyle as we use CSS classes now

export default Auth;
