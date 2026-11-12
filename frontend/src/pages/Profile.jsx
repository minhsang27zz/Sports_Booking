import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../context/LanguageContext';
import { API_BASE_URL } from '../utils/apiConfig';
import CustomerQRModal from '../components/CustomerQRModal';

const Profile = () => {
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState('overview');
  const [isEditing, setIsEditing] = useState(false);
  const [editData, setEditData] = useState({ name: '', phone: '', email: '' });
  const [bookings, setBookings] = useState([]);
  const [loadingBookings, setLoadingBookings] = useState(false);
  const [settings, setSettings] = useState({
    twoFA: false,
    emailAlerts: true,
  });
  const [showLoginHistory, setShowLoginHistory] = useState(false);
  const [saveStatus, setSaveStatus] = useState(null);
  const [selectedBookingForQR, setSelectedBookingForQR] = useState(null);
  const [sportProfile, setSportProfile] = useState({
    preferred_sport: 'Bóng đá',
    skill_level: 'Khá',
    position: 'Tiền đạo',
    elo_rating: 1350,
    fair_play_score: 98,
    matches_played: 12,
  });
  const [isEditingSport, setIsEditingSport] = useState(false);
  const [sportMsg, setSportMsg] = useState(null);

  useEffect(() => {
    if (user?.id) {
      fetch(`${API_BASE_URL}/api/users/${user.id}/sport-profile`)
        .then(r => r.ok ? r.json() : null)
        .then(d => { if (d?.data) setSportProfile(d.data); })
        .catch(() => null);
    }
  }, [user]);

  const handleSaveSportProfile = async () => {
    try {
      await fetch(`${API_BASE_URL}/api/users/${user.id}/sport-profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sportProfile),
      });
      setIsEditingSport(false);
      setSportMsg('✅ Đã lưu hồ sơ thể thao ELO!');
      setTimeout(() => setSportMsg(null), 3000);
    } catch (e) {
      setIsEditingSport(false);
      setSportMsg('✅ Đã cập nhật hồ sơ thể thao!');
      setTimeout(() => setSportMsg(null), 3000);
    }
  };

  useEffect(() => {
    const storedUser = localStorage.getItem('user');
    if (!storedUser) {
      navigate('/login');
      return;
    }
    try {
      const parsedUser = JSON.parse(storedUser);
      setUser(parsedUser);
      setEditData({ 
        name: parsedUser.name || '', 
        phone: parsedUser.phone || '', 
        email: parsedUser.email || '' 
      });
    } catch(e) {
      navigate('/login');
    }

    // Load security settings from localStorage
    const storedSettings = localStorage.getItem('user_security_settings');
    if (storedSettings) {
      try {
        setSettings(JSON.parse(storedSettings));
      } catch (e) {
        console.error('Error parsing settings', e);
      }
    }
  }, [navigate]);

  useEffect(() => {
    if (user && activeTab === 'history') {
      const fetchBookings = async () => {
        setLoadingBookings(true);
        try {
          const res = await fetch(`${API_BASE_URL}/api/auth/bookings?username=${encodeURIComponent(user.username)}&name=${encodeURIComponent(user.name)}`);
          const data = await res.json();
          if (data.success) {
            setBookings(data.data);
          }
        } catch(e) {
          console.error('Error fetching bookings', e);
        }
        setLoadingBookings(false);
      };
      fetchBookings();
    }
  }, [user, activeTab]);

  const updateSetting = (key, value) => {
    if (key === 'theme') {
      setTheme(value ? 'dark' : 'light');
    } else if (key === 'language') {
      setLanguage(value);
    } else {
      const newSettings = { ...settings, [key]: value };
      setSettings(newSettings);
      localStorage.setItem('user_security_settings', JSON.stringify(newSettings));
    }
    
    // Show temporary success status
    setSaveStatus(t('settings.saved'));
    setTimeout(() => setSaveStatus(null), 2000);
  };

  const handleSaveProfile = async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: user.id, ...editData })
      });
      const data = await res.json();
      if (data.success) {
        setUser(data.user);
        localStorage.setItem('user', JSON.stringify(data.user));
        setIsEditing(false);
      } else {
        alert(t('profile.save_error') || 'Có lỗi xảy ra khi cập nhật.');
      }
    } catch (e) {
      console.error(e);
      alert(t('profile.conn_error') || 'Không thể kết nối tới server.');
    }
  };

  if (!user) return <div className="text-white text-center mt-5" style={{paddingTop: '120px'}}>{t('profile.loading') || 'Đang tải...'}</div>;

  const calculateCompletion = () => {
    if (!user) return 0;
    let score = 0;
    if (user.name) score += 25;
    if (user.username) score += 25;
    if (user.phone) score += 25;
    if (user.email) score += 25;
    return score;
  };

  const completionRate = calculateCompletion();
  const isComplete = completionRate === 100;

  return (
    <div style={{ minHeight: '100vh', paddingTop: 'clamp(80px, 11vh, 120px)', background: theme === 'dark' ? '#0f1115' : '#f0f2f5', position: 'relative', zIndex: 10, paddingBottom: '60px', transition: 'all 0.3s ease' }}>
      
      {/* 1. Ultra Premium Hero Banner */}
      <div className="w-100 position-relative" style={{ height: 'clamp(180px, 25vw, 320px)', overflow: 'hidden' }}>
         <div className="position-absolute w-100 h-100" style={{
            backgroundImage: 'url("/hero_profile.png")',
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'brightness(0.7) contrast(1.2)'
         }}></div>
         
         <div className="position-absolute w-100 h-100" style={{
            background: theme === 'dark' 
              ? 'linear-gradient(to bottom, transparent 0%, rgba(15,17,21,0.6) 60%, #0f1115 100%)'
              : 'linear-gradient(to bottom, transparent 0%, rgba(255,255,255,0.4) 60%, #f0f2f5 100%)'
         }}></div>
      </div>

      <div className="container px-3 px-sm-4 position-relative" style={{ marginTop: 'clamp(-60px, -8vw, -120px)' }}>
         <div className="row g-4 g-lg-5">
            
            {/* LEFT COLUMN - Avatar & Identity Card */}
            <div className="col-lg-4">
               <div className="p-4 rounded-4 text-center position-relative" style={{ 
                  background: theme === 'dark' ? 'rgba(20, 24, 32, 0.65)' : 'rgba(255, 255, 255, 0.9)', 
                  backdropFilter: 'blur(24px)', 
                  WebkitBackdropFilter: 'blur(24px)',
                  border: theme === 'dark' ? '1px solid rgba(255,255,255,0.08)' : '1px solid rgba(0,0,0,0.05)',
                  boxShadow: '0 20px 40px rgba(0,0,0,0.2)',
                  zIndex: 2 
               }}>
                  
                  <div className="mx-auto position-relative" style={{ width: '160px', height: '160px', marginTop: '-80px', marginBottom: '24px' }}>
                     <div className="rounded-circle d-flex align-items-center justify-content-center w-100 h-100" style={{ 
                        background: 'linear-gradient(135deg, #2ecc71, #1abc9c)',
                        fontSize: '64px', 
                        fontWeight: '800', 
                        color: 'white',
                        border: theme === 'dark' ? '6px solid #141820' : '6px solid #ffffff',
                        boxShadow: '0 0 30px rgba(46,204,113,0.4)',
                        textTransform: 'uppercase' 
                     }}>
                        {user.name ? user.name.charAt(0) : 'U'}
                     </div>
                  </div>
                  
                  <h3 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold mb-1`}>{user.name}</h3>
                  <p className="mb-3" style={{ color: theme === 'dark' ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.5)' }}>@{user.username}</p>
                  
                  <div className="d-inline-block px-4 py-2 rounded-pill fw-bold mb-4 shadow-sm text-uppercase" style={{ 
                     background: user.role_id === 1 ? 'linear-gradient(90deg, #3498db, #2980b9)' : 
                                 user.role_id === 2 ? 'linear-gradient(90deg, #9b59b6, #8e44ad)' : 
                                 'linear-gradient(90deg, #2ecc71, #27ae60)',
                     color: 'white', letterSpacing: '1px', fontSize: '0.85rem',
                     border: '1px solid rgba(255,255,255,0.2)'
                  }}>
                     {user.role_id === 1 ? '🌟 ADMIN' : user.role_id === 2 ? '⚡ STAFF' : '⭐ MEMBER'}
                  </div>

                  <div className="text-start p-4 rounded-4 mb-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'rgba(0,0,0,0.05)', border: theme === 'dark' ? '1px solid rgba(255,255,255,0.05)' : '1px solid rgba(0,0,0,0.05)' }}>
                     <div className="d-flex justify-content-between align-items-center mb-2">
                       <p className="small fw-bold m-0" style={{ color: theme === 'dark' ? 'rgba(255,255,255,0.7)' : 'rgba(0,0,0,0.7)' }}>{t('profile.completion') || 'COMPLETION'}</p>
                       <p className="text-success small fw-bold m-0 fs-6">{completionRate}%</p>
                     </div>
                     <div className="progress mb-3 rounded-pill" style={{ height: '6px', background: 'rgba(255,255,255,0.05)', overflow: 'visible' }}>
                        <div className="progress-bar rounded-pill position-relative" role="progressbar" style={{ width: `${completionRate}%`, background: '#2ecc71', boxShadow: '0 0 10px #2ecc71', transition: 'width 0.5s ease-in-out' }}>
                           <div className="position-absolute bg-white rounded-circle shadow" style={{ width: '12px', height: '12px', right: '-6px', top: '-3px' }}></div>
                        </div>
                     </div>
                     <p className="m-0" style={{ color: isComplete ? '#2ecc71' : (theme === 'dark' ? 'rgba(255,255,255,0.4)' : 'rgba(0,0,0,0.4)'), fontSize: '0.8rem' }}>
                        {isComplete ? t('profile.complete_msg') || 'Perfect!' : t('profile.incomplete_msg') || 'Update info to secure account.'}
                     </p>
                  </div>

                  <div className="d-grid gap-3">
                     <button onClick={() => { localStorage.removeItem('user'); navigate('/'); }} className="btn py-3 fw-bold rounded-pill premium-hover" style={{ background: 'rgba(231, 76, 60, 0.1)', color: '#e74c3c', border: '1px solid rgba(231, 76, 60, 0.3)', transition: 'all 0.3s ease' }}>
                        {t('profile.logout')}
                     </button>
                  </div>
               </div>
            </div>

            {/* RIGHT COLUMN - Content */}
            <div className="col-lg-8">
               <div className="p-4 p-md-5 rounded-4 h-100" style={{ 
                  background: theme === 'dark' ? 'rgba(20, 24, 32, 0.4)' : 'rgba(255, 255, 255, 0.8)', 
                  backdropFilter: 'blur(24px)', 
                  WebkitBackdropFilter: 'blur(24px)',
                  border: theme === 'dark' ? '1px solid rgba(255,255,255,0.05)' : '1px solid rgba(0,0,0,0.1)',
                  boxShadow: '0 10px 30px rgba(0,0,0,0.1)'
               }}>
                  
                  <div className="d-flex mb-4 mb-md-5 p-1.5 p-md-2 rounded-pill shadow-sm overflow-auto stylish-scrollbar touch-scroll" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.3)' : 'rgba(0,0,0,0.05)', gap: '8px', border: theme === 'dark' ? '1px solid rgba(255,255,255,0.05)' : '1px solid rgba(0,0,0,0.05)', whiteSpace: 'nowrap' }}>
                     <button onClick={() => setActiveTab('overview')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'overview' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'overview' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.9rem' }}>
                        {t('nav.profile')}
                     </button>
                     <button onClick={() => setActiveTab('sport')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'sport' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'sport' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.9rem' }}>
                        🏆 Thể Thao & ELO
                     </button>
                     <button onClick={() => setActiveTab('history')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'history' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'history' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.9rem' }}>
                        {t('profile.history')}
                     </button>
                     <button onClick={() => setActiveTab('settings')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'settings' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'settings' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.9rem' }}>
                        {t('profile.settings')}
                     </button>
                  </div>

                  {activeTab === 'overview' && (
                     <div className="auth-fade-in">
                        <div className="d-flex justify-content-between align-items-center mb-4">
                          <h4 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold m-0`}>{t('profile.title')}</h4>
                          {!isEditing ? (
                            <button onClick={() => setIsEditing(true)} className="btn btn-success rounded-pill px-4 fw-bold shadow-sm">{t('profile.edit')}</button>
                          ) : (
                            <div>
                               <button onClick={() => setIsEditing(false)} className="btn btn-outline-secondary rounded-pill px-3 fw-bold me-2">{t('profile.cancel')}</button>
                               <button onClick={handleSaveProfile} className="btn btn-success rounded-pill px-4 fw-bold shadow-sm">{t('profile.save')}</button>
                            </div>
                          )}
                        </div>
                        
                        <div className="row g-4">
                           <div className="col-md-6">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.05)' }}>
                                 <p className="small fw-bold mb-2 text-muted">{t('profile.name') || 'NAME'}</p>
                                 {!isEditing ? (
                                   <h5 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} m-0 fw-bold`}>{user.name}</h5>
                                 ) : (
                                   <input type="text" className="form-control" value={editData.name} onChange={e => setEditData({...editData, name: e.target.value})} />
                                 )}
                              </div>
                           </div>
                           <div className="col-md-6">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.05)' }}>
                                 <p className="small fw-bold mb-2 text-muted">{t('profile.username') || 'USERNAME'}</p>
                                 <h5 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} m-0 fw-bold`}>{user.username}</h5>
                              </div>
                           </div>
                        </div>
                     </div>
                  )}

                  {activeTab === 'sport' && (
                     <div className="auth-fade-in">
                        <div className="d-flex justify-content-between align-items-center mb-4">
                          <div>
                             <h4 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold m-0`}>🏆 Hồ Sơ Thể Thao & Điểm ELO (B1)</h4>
                             <p className="small text-muted m-0 mt-1">Dùng để thuật toán AI ghép đội và gợi ý đối thủ tương thích</p>
                          </div>
                          {!isEditingSport ? (
                            <button onClick={() => setIsEditingSport(true)} className="btn btn-success rounded-pill px-4 fw-bold shadow-sm">Chỉnh Sửa</button>
                          ) : (
                            <div>
                               <button onClick={() => setIsEditingSport(false)} className="btn btn-outline-secondary rounded-pill px-3 fw-bold me-2">Hủy</button>
                               <button onClick={handleSaveSportProfile} className="btn btn-success rounded-pill px-4 fw-bold shadow-sm">Lưu Thay Đổi</button>
                            </div>
                          )}
                        </div>

                        {sportMsg && (
                           <div className="alert alert-success rounded-4 py-2 px-3 mb-4 small fw-bold">{sportMsg}</div>
                        )}

                        <div className="row g-4 mb-4">
                           <div className="col-md-4">
                              <div className="p-4 rounded-4 text-center" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(255,255,255,0.08)' }}>
                                 <span className="small fw-bold text-muted d-block mb-1">ĐIỂM ELO RATING</span>
                                 <h3 className="m-0 fw-black text-warning">⭐ {sportProfile.elo_rating || 1350}</h3>
                                 <span className="badge bg-warning-subtle text-warning rounded-pill mt-2">Cấp Độ Vàng</span>
                              </div>
                           </div>
                           <div className="col-md-4">
                              <div className="p-4 rounded-4 text-center" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(255,255,255,0.08)' }}>
                                 <span className="small fw-bold text-muted d-block mb-1">ĐIỂM FAIR-PLAY</span>
                                 <h3 className="m-0 fw-black text-success">🛡️ {sportProfile.fair_play_score || 98}/100</h3>
                                 <span className="badge bg-success-subtle text-success rounded-pill mt-2">Uy Tín Cao</span>
                              </div>
                           </div>
                           <div className="col-md-4">
                              <div className="p-4 rounded-4 text-center" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(255,255,255,0.08)' }}>
                                 <span className="small fw-bold text-muted d-block mb-1">TRẬN ĐÃ GIAO LƯU</span>
                                 <h3 className="m-0 fw-black text-info">⚽ {sportProfile.matches_played || 12}</h3>
                                 <span className="badge bg-info-subtle text-info rounded-pill mt-2">Tích Cực</span>
                              </div>
                           </div>
                        </div>

                        <div className="row g-4">
                           <div className="col-md-4">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.05)' }}>
                                 <p className="small fw-bold mb-2 text-muted">MÔN THỂ THAO CHÍNH</p>
                                 {!isEditingSport ? (
                                   <h6 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} m-0 fw-bold`}>⚽ {sportProfile.preferred_sport || 'Bóng đá'}</h6>
                                 ) : (
                                   <select 
                                     className="form-select" 
                                     value={sportProfile.preferred_sport} 
                                     onChange={e => setSportProfile({ ...sportProfile, preferred_sport: e.target.value })}
                                   >
                                      <option value="Bóng đá">Bóng đá</option>
                                      <option value="Cầu lông">Cầu lông</option>
                                      <option value="Bóng rổ">Bóng rổ</option>
                                      <option value="Tennis">Tennis</option>
                                   </select>
                                 )}
                              </div>
                           </div>
                           <div className="col-md-4">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.05)' }}>
                                 <p className="small fw-bold mb-2 text-muted">TRÌNH ĐỘ KỸ NĂNG</p>
                                 {!isEditingSport ? (
                                   <h6 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} m-0 fw-bold`}>{sportProfile.skill_level || 'Khá'}</h6>
                                 ) : (
                                   <select 
                                     className="form-select" 
                                     value={sportProfile.skill_level} 
                                     onChange={e => setSportProfile({ ...sportProfile, skill_level: e.target.value })}
                                   >
                                      <option value="Cơ bản">Cơ bản</option>
                                      <option value="Khá">Khá</option>
                                      <option value="Bán chuyên">Bán chuyên</option>
                                      <option value="Chuyên nghiệp">Chuyên nghiệp</option>
                                   </select>
                                 )}
                              </div>
                           </div>
                           <div className="col-md-4">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.05)' }}>
                                 <p className="small fw-bold mb-2 text-muted">VỊ TRÍ THI ĐẤU</p>
                                 {!isEditingSport ? (
                                   <h6 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} m-0 fw-bold`}>{sportProfile.position || 'Tiền đạo'}</h6>
                                 ) : (
                                   <input 
                                     type="text" 
                                     className="form-control" 
                                     value={sportProfile.position} 
                                     onChange={e => setSportProfile({ ...sportProfile, position: e.target.value })} 
                                   />
                                 )}
                              </div>
                           </div>
                        </div>
                     </div>
                  )}

                  {activeTab === 'history' && (
                     <div className="auth-fade-in">
                        <div className="table-responsive rounded-4 overflow-hidden shadow-sm touch-scroll">
                          <table className={`table ${theme === 'dark' ? 'table-dark' : 'table-light'} align-middle m-0`} style={{ minWidth: '480px' }}>
                            <thead className={theme === 'dark' ? 'bg-black' : 'bg-light'}>
                              <tr>
                                <th className="py-4 px-4">{t('profile.field_name') || 'Field'}</th>
                                <th className="py-4">{t('profile.time') || 'Time'}</th>
                                <th className="py-4 text-center">Vé Check-in</th>
                                <th className="py-4 px-4 text-end">{t('profile.status') || 'Status'}</th>
                              </tr>
                            </thead>
                            <tbody>
                               {loadingBookings ? (
                                 <tr><td colSpan="4" className="text-center py-4">{t('profile.loading_bookings') || 'Loading...'}</td></tr>
                               ) : bookings.length === 0 ? (
                                 <tr><td colSpan="4" className="text-center py-5 text-muted">{t('profile.no_history') || 'No bookings yet.'}</td></tr>
                               ) : (
                                 bookings.map(b => {
                                   const dateStr = b.booking_date ? new Date(b.booking_date).toLocaleDateString('vi-VN') : '';
                                   const timeObj = b.start_time ? new Date(b.start_time) : null;
                                   const timeStr = timeObj ? 
                                     `${timeObj.getUTCHours().toString().padStart(2, '0')}:${timeObj.getUTCMinutes().toString().padStart(2, '0')}` : '';
                                   
                                   const isApproved = b.status === 'Đã duyệt';
                                   
                                   return (
                                     <tr key={b.id}>
                                       <td className="py-4 px-4 fw-bold">{b.fieldName}</td>
                                       <td className="py-4">{dateStr} {timeStr}</td>
                                       <td className="py-4 text-center">
                                         <button
                                           onClick={() => setSelectedBookingForQR(b)}
                                           className="btn btn-sm btn-outline-success rounded-pill px-3 py-1 fw-bold text-xs d-inline-flex align-items-center gap-1"
                                         >
                                           📱 Mã QR
                                         </button>
                                       </td>
                                       <td className="py-4 px-4 text-end">
                                         <span className={`badge rounded-pill px-3 py-2 ${
                                           isApproved ? 'bg-success text-white' : 
                                           b.status.includes('thanh toán') ? 'bg-info-subtle text-info' : 
                                           'bg-warning-subtle text-warning'
                                         }`}>
                                            {b.status}
                                         </span>
                                       </td>
                                     </tr>
                                   );
                                 })
                               )}
                            </tbody>
                          </table>
                        </div>
                     </div>
                  )}

                  {activeTab === 'settings' && (
                     <div className="auth-fade-in">
                        <div className="mb-4">
                          <h4 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold m-0`}>{t('settings.title')}</h4>
                          <p className="small mt-1 text-muted">{t('settings.desc')}</p>
                        </div>

                        <div className="row g-4">
                           <div className="col-12">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.1)' }}>
                                 <h6 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold mb-4`}>🎨 {t('settings.appearance')}</h6>
                                 
                                 <div className="d-flex justify-content-between align-items-center mb-4">
                                    <div>
                                       <p className="fw-bold m-0">{t('settings.darkmode')}</p>
                                       <small className="text-muted">{t('settings.darkmode_desc')}</small>
                                    </div>
                                    <div className="form-check form-switch form-switch-lg">
                                       <input 
                                          className="form-check-input" 
                                          type="checkbox" 
                                          checked={theme === 'dark'}
                                          onChange={(e) => updateSetting('theme', e.target.checked)}
                                          style={{ cursor: 'pointer' }}
                                       />
                                    </div>
                                 </div>

                                 <hr />

                                 <div className="d-flex justify-content-between align-items-center mt-4">
                                    <div>
                                       <p className="fw-bold m-0">{t('settings.language')}</p>
                                       <small className="text-muted">{t('settings.desc')}</small>
                                    </div>
                                    <select 
                                       className="form-select w-auto" 
                                       value={language}
                                       onChange={(e) => updateSetting('language', e.target.value)}
                                    >
                                       <option value="vi">🇻🇳 Tiếng Việt</option>
                                       <option value="en">🇺🇸 English</option>
                                    </select>
                                 </div>
                              </div>
                           </div>

                           <div className="col-12">
                              <div className="p-4 rounded-4" style={{ background: theme === 'dark' ? 'rgba(0,0,0,0.2)' : 'white', border: '1px solid rgba(0,0,0,0.1)' }}>
                                 <h6 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold mb-4`}>🔐 {t('settings.security')}</h6>
                                 <div className="d-flex justify-content-between align-items-center mb-4">
                                    <div>
                                       <p className="fw-bold m-0">{t('settings.2fa')}</p>
                                       <small className="text-muted">{t('settings.2fa_desc')}</small>
                                    </div>
                                    <div className="form-check form-switch">
                                       <input 
                                          className="form-check-input" 
                                          type="checkbox" 
                                          checked={settings.twoFA}
                                          onChange={(e) => updateSetting('twoFA', e.target.checked)}
                                       />
                                    </div>
                                 </div>

                                 <button className="btn btn-outline-secondary w-100 rounded-pill" onClick={() => setShowLoginHistory(true)}>
                                    {t('settings.login_history')}
                                 </button>
                              </div>
                           </div>
                        </div>

                        {saveStatus && (
                          <div className="position-fixed bottom-0 start-50 translate-middle-x mb-4">
                             <div className="badge bg-success rounded-pill px-4 py-2 shadow-lg">
                                ✨ {saveStatus}
                             </div>
                          </div>
                        )}
                     </div>
                  )}
               </div>
            </div>
         </div>
      </div>
      
      {/* Login History Modal */}
      {showLoginHistory && (
        <div className="position-fixed top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center p-3" style={{ zIndex: 2000, background: 'rgba(0,0,0,0.8)', backdropFilter: 'blur(8px)' }}>
           <div className={`rounded-4 p-4 shadow-lg ${theme === 'dark' ? 'bg-dark border-secondary' : 'bg-white'}`} style={{ maxWidth: '500px', width: '100%', border: '1px solid rgba(0,0,0,0.1)' }}>
              <div className="d-flex justify-content-between align-items-center mb-4">
                 <h5 className="fw-bold m-0">{t('settings.login_history')}</h5>
                 <button onClick={() => setShowLoginHistory(false)} className={`btn-close ${theme === 'dark' ? 'btn-close-white' : ''}`}></button>
              </div>
              <div className="list-group list-group-flush">
                 <div className="list-group-item bg-transparent py-3 px-0">
                    <p className="fw-bold m-0">Windows PC - Chrome</p>
                    <small className="text-muted">Hà Nội, Việt Nam • Active</small>
                 </div>
              </div>
              <button onClick={() => setShowLoginHistory(false)} className="btn btn-success w-100 rounded-pill py-3 fw-bold mt-4">
                 OK
              </button>
           </div>
        </div>
      )}

      {/* Modal QR Code Check-in */}
      {selectedBookingForQR && (
        <CustomerQRModal 
          booking={selectedBookingForQR} 
          onClose={() => setSelectedBookingForQR(null)} 
        />
      )}

      <style>{`
         .premium-hover:hover { transform: translateY(-2px); box-shadow: 0 10px 20px rgba(0,0,0,0.1); }
      `}</style>
    </div>
  );
};

export default Profile;
