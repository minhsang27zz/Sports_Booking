import React, { useState, useEffect } from 'react';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';
import { API_BASE_URL } from '../utils/apiConfig';

const Contact = () => {
  const { t } = useLanguage();
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  const [branches, setBranches] = useState([]);
  const [selectedBranch, setSelectedBranch] = useState(0);
  const [loading, setLoading] = useState(true);

  const cardBg = isDark ? 'rgba(20, 24, 32, 0.5)' : 'rgba(255, 255, 255, 0.85)';
  const cardBorder = isDark ? '1px solid rgba(255,255,255,0.06)' : '1px solid rgba(0,0,0,0.06)';
  const textMain = isDark ? '#fff' : '#1a1a2e';
  const textSub = isDark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.5)';

  useEffect(() => {
    const fetchBranches = async () => {
      try {
        const res = await fetch(`${API_BASE_URL}/api/branches`);
        const data = await res.json();
        if (data.success) {
          setBranches(data.data);
        }
      } catch (e) {
        console.error("Lỗi khi tải chi nhánh:", e);
      }
      setLoading(false);
    };
    fetchBranches();
  }, []);

  const openGoogleMaps = (branch) => {
    if (branch.lat && branch.lng) {
      window.open(`https://www.google.com/maps/search/?api=1&query=${branch.lat},${branch.lng}`, '_blank');
    } else {
      window.open(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(branch.address)}`, '_blank');
    }
  };

  if (loading) return <div className="text-center py-5 mt-5 text-white">Loading...</div>;

  return (
    <div style={{ minHeight: '100vh', paddingTop: 'clamp(90px, 12vh, 140px)', paddingBottom: '60px', position: 'relative', zIndex: 10 }}>
      <div className="container px-3 px-sm-4 auth-fade-in">

        {/* Hero Header */}
        <div className="text-center mb-4 mb-md-5 pb-2">
          <div className="d-flex align-items-center justify-content-center mb-2 mb-md-3">
            <span style={{ fontSize: '2rem', marginRight: '10px' }}>⚽</span>
            <span style={{ fontWeight: 900, letterSpacing: '4px', fontSize: '1.4rem', color: textMain }}>SPORTY</span>
          </div>
          <h1 style={{ fontWeight: 900, fontSize: 'clamp(1.8rem, 5vw, 3.5rem)', letterSpacing: '-1px', color: textMain, marginBottom: '16px' }}>
            {t('contact.title')}
          </h1>
          <p style={{ color: textSub, fontSize: 'clamp(0.95rem, 2vw, 1.1rem)', maxWidth: '600px', margin: '0 auto', lineHeight: 1.6 }}>
            {t('contact.subtitle')}
          </p>
        </div>

        {/* Contact Info Cards */}
        <div className="row g-4 mb-5" style={{ maxWidth: '1000px', margin: '0 auto' }}>
          {[
            { icon: (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2ecc71" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>), title: t('contact.address'), info: branches.length > 0 ? branches[0].address : '...' },
            { icon: (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2ecc71" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.11 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>), title: t('contact.hotline'), info: branches.length > 0 ? branches[0].phone : '1900 1234' },
            { icon: (<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#2ecc71" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>), title: t('contact.email'), info: 'contact@sporty.vn' },
          ].map((item, idx) => (
            <div className="col-md-4" key={idx}>
              <div className="contact-card h-100 text-center p-4 rounded-4 position-relative overflow-hidden shadow-sm" style={{ background: cardBg, border: cardBorder, backdropFilter: 'blur(20px)', transition: 'all 0.3s ease' }}>
                <div className="mx-auto mb-3 d-flex align-items-center justify-content-center rounded-circle" style={{ width: '56px', height: '56px', background: 'rgba(46,204,113,0.08)', border: '1px solid rgba(46,204,113,0.15)' }}>
                  {item.icon}
                </div>
                <h6 className="fw-bold mb-2" style={{ color: textMain, fontSize: '1rem' }}>{item.title}</h6>
                <p className="mb-0 text-muted small" style={{ lineHeight: 1.6, whiteSpace: 'pre-line' }}>{item.info}</p>
              </div>
            </div>
          ))}
        </div>

        {/* Branches + Map Section */}
        {branches.length > 0 && (
          <div className="row g-4 mb-5" style={{ maxWidth: '1100px', margin: '0 auto' }}>
            <div className="col-lg-5">
              <div className="p-4 rounded-4 h-100 shadow-sm" style={{ background: cardBg, border: cardBorder, backdropFilter: 'blur(20px)' }}>
                <h6 className="fw-bold mb-4 opacity-75" style={{ color: textMain, letterSpacing: '1px' }}>{t('contact.branches')}</h6>
                <div className="branch-list" style={{ maxHeight: '420px', overflowY: 'auto', paddingRight: '5px' }}>
                  {branches.map((branch, i) => (
                    <div
                      key={branch.id}
                      className={`p-3 rounded-3 mb-2 cursor-pointer transition-all ${selectedBranch === i ? 'branch-active' : ''}`}
                      onClick={() => setSelectedBranch(i)}
                      style={{
                        background: selectedBranch === i ? 'rgba(46,204,113,0.08)' : 'transparent',
                        border: `1px solid ${selectedBranch === i ? 'rgba(46,204,113,0.2)' : 'transparent'}`,
                        cursor: 'pointer'
                      }}
                    >
                      <h6 className="fw-bold mb-1" style={{ color: selectedBranch === i ? '#2ecc71' : textMain, fontSize: '0.95rem' }}>{branch.name}</h6>
                      <p className="small text-muted mb-0">{branch.address}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="col-lg-7">
              <div className="rounded-4 overflow-hidden h-100 position-relative shadow-lg" style={{ border: cardBorder, minHeight: '300px' }}>
                <iframe
                  title="SPORTY Location"
                  src={branches[selectedBranch]?.mapEmbed || ""}
                  width="100%"
                  height="100%"
                  style={{ border: 0, minHeight: '300px', filter: isDark ? 'brightness(0.7) contrast(1.2) saturate(0)' : 'none' }}
                  loading="lazy"
                ></iframe>
                <div className="position-absolute bottom-0 start-0 end-0 p-3 d-flex justify-content-between align-items-center" style={{ background: isDark ? 'linear-gradient(to top, rgba(15,17,21,0.95), transparent)' : 'linear-gradient(to top, rgba(255,255,255,0.95), transparent)' }}>
                  <div className="d-flex align-items-center pe-3">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="#2ecc71" className="me-2 flex-shrink-0"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3" fill={isDark ? '#141820' : '#fff'}/></svg>
                    <span className="small fw-bold text-truncate" style={{ color: textMain }}>{branches[selectedBranch]?.name}</span>
                  </div>
                  <button onClick={() => openGoogleMaps(branches[selectedBranch])} className="btn btn-sm btn-success rounded-pill px-3 fw-bold text-dark" style={{ whiteSpace: 'nowrap', fontSize: '0.75rem' }}>
                    Google Maps ↗
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Working Hours */}
        <div className="glass-card p-4 p-lg-5 rounded-4 border border-light border-opacity-10 shadow-sm" style={{ maxWidth: '1100px', margin: '0 auto', background: cardBg }}>
          <div className="d-flex align-items-center mb-4">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#2ecc71" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="me-3"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
            <h6 className="fw-bold m-0" style={{ color: textMain, letterSpacing: '1px', fontSize: '0.85rem' }}>{t('contact.hours')}</h6>
          </div>
          <div className="row g-3">
            {[
              { day: t('contact.weekday'), time: '06:00 — 23:00' },
              { day: t('contact.weekend'), time: '06:00 — 24:00' },
              { day: t('contact.holiday'), time: '07:00 — 22:00' },
            ].map((s, i) => (
              <div className="col-md-4" key={i}>
                <div className="d-flex justify-content-between align-items-center p-3 rounded-3" style={{ background: isDark ? 'rgba(255,255,255,0.02)' : 'rgba(0,0,0,0.02)', border: cardBorder }}>
                  <span className="small text-muted">{s.day}</span>
                  <span className="small fw-bold" style={{ color: '#2ecc71' }}>{s.time}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <style>{`
        .branch-active { background: rgba(46,204,113,0.1) !important; }
        .cursor-pointer { cursor: pointer; }
        .branch-list::-webkit-scrollbar { width: 4px; }
        .branch-list::-webkit-scrollbar-thumb { background: rgba(46,204,113,0.3); border-radius: 10px; }
        .contact-card:hover { transform: translateY(-5px); border-color: rgba(46,204,113,0.3) !important; box-shadow: 0 10px 20px rgba(0,0,0,0.1) !important; }
      `}</style>
    </div>
  );
};

export default Contact;
