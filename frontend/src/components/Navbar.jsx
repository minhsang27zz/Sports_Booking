import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Menu, X, ChevronDown } from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import TopAnnouncementBar from './marketing/TopAnnouncementBar';
import NotificationBell from './NotificationBell';

const Navbar = ({ onTickerVisibilityChange }) => {
  const { t } = useLanguage();
  const [user, setUser] = useState(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isScrolled, setIsScrolled] = useState(false);
  const navRef = useRef(null);
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setIsMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 24);
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    if (!isMenuOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') setIsMenuOpen(false);
    };
    const handleClickOutside = (e) => {
      if (navRef.current && !navRef.current.contains(e.target)) {
        setIsMenuOpen(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isMenuOpen]);

  useEffect(() => {
    const syncUser = () => {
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
    };

    syncUser();
    window.addEventListener('sporty:auth-changed', syncUser);
    window.addEventListener('storage', syncUser);
    return () => {
      window.removeEventListener('sporty:auth-changed', syncUser);
      window.removeEventListener('storage', syncUser);
    };
  }, [location]);

  const handleLogout = () => {
    localStorage.removeItem('user');
    localStorage.removeItem('token');
    window.dispatchEvent(new Event('sporty:auth-changed'));
    setUser(null);
    setIsMenuOpen(false);
    navigate('/');
  };

  const navItems = [
    { to: '/', label: t('nav.home'), isActive: location.pathname === '/' },
    { to: '/fields', label: t('nav.fields'), isActive: location.pathname.startsWith('/fields') },
    { to: '/events', label: '🏆 Giải Đấu & Ưu Đãi', isActive: location.pathname.startsWith('/events') },
    { to: '/matchmaking', label: '🤝 Ghép Đội', isActive: location.pathname.startsWith('/matchmaking') },
    { to: '/news', label: '📰 Tin Thể Thao', isActive: location.pathname.startsWith('/news') },
    { to: '/leaderboard', label: '🏅 Bảng xếp hạng', isActive: location.pathname.startsWith('/leaderboard') },
    { to: '/contact', label: t('nav.contact'), isActive: location.pathname === '/contact' },
  ];

  return (
    <div
      ref={navRef}
      className="fixed top-0 inset-x-0 z-50 pointer-events-none"
      style={{ zIndex: 1000 }}
    >
      <header
        className={`sporty-cinematic-header pointer-events-auto relative z-20 w-full backdrop-blur-md border-b transition-all duration-300 ${
          isScrolled || isMenuOpen
            ? 'bg-slate-950/90 border-white/10 shadow-lg shadow-slate-950/50'
            : 'bg-gradient-to-b from-slate-950/85 via-slate-950/50 to-transparent border-white/5'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6">
          <nav
            className="flex items-center justify-between h-16 py-2.5 gap-2 lg:gap-4"
            aria-label="Primary navigation"
          >
            {/* Brand Logo */}
            <Link
              to="/"
              onClick={() => setIsMenuOpen(false)}
              className="inline-flex items-center gap-1.5 sm:gap-2 shrink-0 no-underline group"
            >
              <span className="text-xl sm:text-2xl leading-none transition-transform duration-200 group-hover:scale-110">
                ⚽
              </span>
              <span className="sporty-nav-white text-white font-black tracking-[0.14em] text-lg sm:text-xl leading-none">
                SPORTY
              </span>
            </Link>

            {/* Desktop Center Nav Links */}
            <div className="hidden lg:flex items-center justify-center gap-0.5 xl:gap-1.5 flex-1 min-w-0">
              {navItems.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setIsMenuOpen(false)}
                  aria-current={item.isActive ? 'page' : undefined}
                  className={`relative inline-flex items-center px-2 xl:px-3 py-2 rounded-lg text-[13px] xl:text-sm font-semibold whitespace-nowrap no-underline transition-colors duration-200 ${
                    item.isActive
                      ? 'text-emerald-400 hover:text-emerald-300'
                      : 'text-slate-200 hover:text-white hover:bg-white/[0.06]'
                  }`}
                >
                  {item.label}
                  {item.isActive && (
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0.5 left-2.5 right-2.5 h-[2px] rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                    />
                  )}
                </Link>
              ))}
            </div>

            {/* Right Actions */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {user && (user.role_id === 1 || user.role_id === 2) && (
                <Link
                  to="/dashboard"
                  onClick={() => setIsMenuOpen(false)}
                  className="inline-flex items-center gap-1.5 rounded-full px-2.5 sm:px-3 py-1.5 text-xs font-bold text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/25 hover:border-emerald-400/45 transition-all duration-200 whitespace-nowrap no-underline"
                >
                  <span className="hidden sm:inline sporty-nav-emerald text-emerald-300">📊</span>
                  <span className="hidden sm:inline sporty-nav-emerald text-emerald-300">{t('nav.dashboard')}</span>
                  <span className="inline sm:hidden sporty-nav-emerald text-emerald-300">Dash</span>
                </Link>
              )}

              {user ? (
                <div className="flex items-center gap-1.5 sm:gap-2">
                  <NotificationBell user={user} />

                  <div className="dropdown">
                    <button
                      type="button"
                      data-bs-toggle="dropdown"
                      aria-expanded="false"
                      className="inline-flex items-center gap-1.5 sm:gap-2 rounded-full pl-1 pr-2 sm:pr-3 py-1 bg-white/[0.07] hover:bg-white/[0.13] border border-white/10 transition-all duration-200 text-white cursor-pointer"
                    >
                      <span className="sporty-nav-dark w-7 h-7 rounded-full inline-flex items-center justify-center text-xs font-black uppercase text-slate-950 bg-gradient-to-br from-emerald-400 to-emerald-600 shadow-sm shrink-0">
                        {user.name ? user.name.charAt(0) : 'U'}
                      </span>
                      <span className="sporty-nav-white hidden sm:inline text-xs sm:text-sm font-semibold text-white max-w-[96px] xl:max-w-[130px] truncate">
                        {user.name || 'User'}
                      </span>
                      <ChevronDown className="hidden sm:inline w-3.5 h-3.5 text-slate-400 shrink-0" />
                    </button>

                    <ul
                      className="dropdown-menu dropdown-menu-end sporty-user-dropdown shadow-2xl mt-2.5 rounded-2xl p-2 min-w-[220px]"
                      style={{
                        background: 'rgba(10, 15, 28, 0.96)',
                        border: '1px solid rgba(255, 255, 255, 0.1)',
                        backdropFilter: 'blur(20px)',
                        WebkitBackdropFilter: 'blur(20px)',
                      }}
                    >
                      <li>
                        <span className="dropdown-item-text sporty-nav-muted text-slate-400 text-xs font-semibold px-3 py-1.5 block">
                          Role:{' '}
                          <span
                            className={
                              user.role_id === 1
                                ? 'sporty-nav-sky text-sky-400 font-bold'
                                : user.role_id === 2
                                ? 'sporty-nav-cyan text-cyan-300 font-bold'
                                : 'sporty-nav-emerald text-emerald-400 font-bold'
                            }
                          >
                            {user.role_id === 1 ? 'ADMIN' : user.role_id === 2 ? 'STAFF' : 'USER'}
                          </span>
                        </span>
                      </li>
                      <li>
                        <hr className="dropdown-divider my-1.5 border-white/10" />
                      </li>
                      <li>
                        <Link
                          className="dropdown-item font-semibold text-white no-underline"
                          to="/profile"
                          onClick={() => setIsMenuOpen(false)}
                        >
                          👤 {t('nav.profile')}
                        </Link>
                      </li>
                      <li>
                        <Link
                          className="dropdown-item sporty-dropdown-wallet font-semibold text-emerald-300 no-underline"
                          to="/profile?tab=wallet"
                          onClick={() => setIsMenuOpen(false)}
                        >
                          💳 Ví Ưu Đãi &amp; Loyalty
                        </Link>
                      </li>
                      <li>
                        <hr className="dropdown-divider my-1.5 border-white/10" />
                      </li>
                      <li>
                        <button
                          type="button"
                          onClick={handleLogout}
                          className="dropdown-item sporty-dropdown-logout font-semibold text-rose-400"
                        >
                          🚪 {t('nav.logout')}
                        </button>
                      </li>
                    </ul>
                  </div>
                </div>
              ) : (
                <Link
                  to="/login"
                  onClick={() => setIsMenuOpen(false)}
                  className="inline-flex items-center justify-center rounded-full px-4 sm:px-5 py-2 text-xs sm:text-[13px] font-extrabold uppercase tracking-wide bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md shadow-emerald-500/20 hover:shadow-emerald-400/30 transition-all duration-200 whitespace-nowrap no-underline"
                >
                  {t('nav.login')}
                </Link>
              )}

              {/* Mobile Hamburger Toggle */}
              <button
                type="button"
                onClick={() => setIsMenuOpen((prev) => !prev)}
                aria-label="Toggle navigation"
                aria-expanded={isMenuOpen}
                aria-controls="sporty-mobile-nav"
                className="lg:hidden inline-flex items-center justify-center w-10 h-10 rounded-xl text-slate-200 hover:text-white bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 transition-colors duration-200 cursor-pointer"
              >
                {isMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
            </div>
          </nav>
        </div>

        {/* Mobile Dark Glass Dropdown Menu */}
        {isMenuOpen && (
          <div
            id="sporty-mobile-nav"
            className="lg:hidden absolute top-full inset-x-0 bg-slate-950/95 backdrop-blur-xl border-b border-white/10 shadow-2xl shadow-black/75"
          >
            <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col gap-1">
              {navItems.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setIsMenuOpen(false)}
                  aria-current={item.isActive ? 'page' : undefined}
                  className={`flex items-center justify-between px-4 py-3 rounded-xl text-sm font-semibold no-underline transition-colors duration-200 ${
                    item.isActive
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'text-slate-200 hover:text-white hover:bg-white/[0.06]'
                  }`}
                >
                  <span
                    className={
                      item.isActive
                        ? 'sporty-nav-emerald text-emerald-400'
                        : 'sporty-nav-slate text-slate-200'
                    }
                  >
                    {item.label}
                  </span>
                  {item.isActive && (
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]"
                    />
                  )}
                </Link>
              ))}
            </div>
          </div>
        )}
      </header>

      {/* Top Announcement Bar cleanly aligned below the fixed header */}
      <div className="pointer-events-auto relative z-10 max-w-7xl mx-auto px-4 sm:px-6">
        <TopAnnouncementBar onVisibilityChange={onTickerVisibilityChange} />
      </div>

      <style>{`
        .sporty-user-dropdown {
          --bs-dropdown-bg: rgba(10, 15, 28, 0.96);
          --bs-dropdown-color: #e2e8f0;
          --bs-dropdown-border-color: rgba(255, 255, 255, 0.1);
          --bs-dropdown-link-color: #f8fafc;
          --bs-dropdown-link-hover-color: #ffffff;
          --bs-dropdown-link-hover-bg: rgba(255, 255, 255, 0.08);
          --bs-dropdown-link-active-color: #34d399;
          --bs-dropdown-link-active-bg: rgba(16, 185, 129, 0.15);
          --bs-dropdown-divider-bg: rgba(255, 255, 255, 0.08);
        }
        .sporty-user-dropdown .dropdown-item {
          border-radius: 0.625rem;
          padding: 0.5rem 0.75rem;
          font-size: 0.875rem;
          transition: background-color 0.15s ease, color 0.15s ease;
        }
        .sporty-user-dropdown .sporty-dropdown-wallet:hover,
        .sporty-user-dropdown .sporty-dropdown-wallet:focus {
          color: #6ee7b7;
          background-color: rgba(16, 185, 129, 0.14);
        }
        .sporty-user-dropdown .sporty-dropdown-logout:hover,
        .sporty-user-dropdown .sporty-dropdown-logout:focus {
          color: #fda4af;
          background-color: rgba(244, 63, 94, 0.14);
        }
        .light-mode .sporty-cinematic-header .sporty-nav-white {
          color: #ffffff !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-slate {
          color: #e2e8f0 !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-muted {
          color: #94a3b8 !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-emerald {
          color: #34d399 !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-dark {
          color: #020617 !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-sky {
          color: #38bdf8 !important;
        }
        .light-mode .sporty-cinematic-header .sporty-nav-cyan {
          color: #22d3ee !important;
        }
      `}</style>
    </div>
  );
};

export default Navbar;
