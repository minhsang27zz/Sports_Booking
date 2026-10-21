import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useLanguage } from '../context/LanguageContext';

const Navbar = () => {
  const { t } = useLanguage();
  const [user, setUser] = useState(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      try {
        const parsed = JSON.parse(storedUser);
        if (parsed && typeof parsed === 'object' && parsed.name) {
          setUser(parsed);
        } else {
          localStorage.removeItem('user');
          setUser(null);
        }
      } catch (e) {
        localStorage.removeItem('user');
        setUser(null);
      }
    } else {
      setUser(null);
    }
  }, [location]);

  const handleLogout = () => {
    localStorage.removeItem('user');
    localStorage.removeItem('token');
    setUser(null);
    navigate('/');
  };

  return (
    <div className="fixed-top w-100" style={{ zIndex: 1000, padding: '15px 0' }}>
      <div className="container">
        <nav className="navbar navbar-expand-lg navbar-dark navbar-glass p-0">
          <div className="container-fluid p-0">
            <Link className="navbar-brand d-flex align-items-center" to="/">
              <span className="me-2" style={{ fontSize: '1.5rem' }}>⚽</span>
              <span style={{ fontWeight: 900, letterSpacing: '2px', color: '#FFFFFF' }}>SPORTY</span>
            </Link>

            <div className="d-flex align-items-center gap-2 ms-auto order-lg-last">
              {user && (user.role_id === 1 || user.role_id === 2) && (
                <Link to="/dashboard" className="btn btn-sm rounded-pill text-white px-3 py-2 fw-bold d-flex align-items-center premium-dashboard-btn" style={{ background: 'rgba(46, 204, 113, 0.15)', border: '1px solid rgba(46, 204, 113, 0.3)', backdropFilter: 'blur(10px)', transition: 'all 0.3s ease' }}>
                  <span className="me-1 d-none d-sm-inline">📊</span> <span className="d-none d-sm-inline">{t('nav.dashboard')}</span><span className="d-inline d-sm-none">Dash</span>
                </Link>
              )}
              {user ? (
                <div className="d-flex align-items-center p-1 rounded-pill shadow" style={{ background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', backdropFilter: 'blur(10px)' }}>
                  <div className="dropdown">
                    <button className="btn btn-sm rounded-pill text-white text-decoration-none d-flex align-items-center px-3 py-1 premium-nav-btn" type="button" data-bs-toggle="dropdown" aria-expanded="false" style={{ transition: 'all 0.3s ease' }}>
                      <div className="rounded-circle d-flex align-items-center justify-content-center me-sm-2 position-relative shadow-sm" style={{ width: '34px', height: '34px', fontWeight: 'bold', textTransform: 'uppercase', background: 'linear-gradient(135deg, #2ecc71, #27ae60)', border: '2px solid rgba(255,255,255,0.2)' }}>
                        {user.name ? user.name.charAt(0) : 'U'}
                      </div>
                      <span className="fw-bold d-none d-sm-inline" style={{ letterSpacing: '0.5px' }}>{user.name || 'User'}</span>
                      <span className="ms-2 small d-none d-sm-inline" style={{ opacity: 0.6 }}>▼</span>
                    </button>
                    <ul className="dropdown-menu dropdown-menu-end shadow-lg mt-3 rounded-4 p-2" style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(20, 24, 32, 0.95)', backdropFilter: 'blur(10px)' }}>
                      <li><span className="dropdown-item-text text-muted small fw-bold px-3">Role: <span className={user.role_id === 1 ? 'text-primary' : user.role_id === 2 ? 'text-info' : 'text-success'}>{user.role_id === 1 ? 'ADMIN' : user.role_id === 2 ? 'STAFF' : 'USER'}</span></span></li>
                      <li><hr className="dropdown-divider border-secondary opacity-25 my-2" /></li>
                      <li><Link className="dropdown-item fw-bold text-white" to="/profile">👤 {t('nav.profile')}</Link></li>
                      <li><hr className="dropdown-divider" style={{ borderColor: 'rgba(255,255,255,0.1)' }} /></li>
                      <li><button onClick={handleLogout} className="dropdown-item fw-bold text-danger">🚪 {t('nav.logout')}</button></li>
                    </ul>
                  </div>
                </div>
              ) : (
                <Link to="/login" className="btn btn-login d-flex align-items-center">
                  {t('nav.login')}
                </Link>
              )}
            </div>

            <button className="navbar-toggler border-0 ms-2" type="button" data-bs-toggle="collapse" data-bs-target="#navbarNav">
              <span className="navbar-toggler-icon"></span>
            </button>

            <div className="collapse navbar-collapse" id="navbarNav">
              <ul className="navbar-nav mx-auto">
                {(!user || user.role_id !== 1) && (
                  <>
                    <li className="nav-item">
                      <Link className={`nav-link ${location.pathname === '/' ? 'active' : ''}`} to="/">{t('nav.home')}</Link>
                    </li>
                    <li className="nav-item">
                      <Link className={`nav-link ${location.pathname.startsWith('/fields') ? 'active' : ''}`} to="/fields">{t('nav.fields')}</Link>
                    </li>
                    <li className="nav-item">
                      <Link className={`nav-link ${location.pathname === '/contact' ? 'active' : ''}`} to="/contact">{t('nav.contact')}</Link>
                    </li>
                  </>
                )}
              </ul>
            </div>
          </div>
        </nav>
        <style>{`
          .premium-nav-btn:hover {
            background-color: rgba(255,255,255,0.1) !important;
            transform: translateY(-1px);
          }
          .premium-dashboard-btn:hover {
            background-color: rgba(46, 204, 113, 0.25) !important;
            transform: translateY(-1px);
            box-shadow: 0 4px 12px rgba(46, 204, 113, 0.2);
          }
        `}</style>
      </div>
    </div>
  );
};

export default Navbar;
