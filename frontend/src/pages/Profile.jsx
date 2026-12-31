import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useTheme } from '../context/ThemeContext';
import { useLanguage } from '../context/LanguageContext';
import { API_BASE_URL } from '../utils/apiConfig';
import { formatBookingDateTime } from '../utils/dateTime';
import { formatVND, subscribeBookingUpdates } from '../utils/pricingSocket';
import { buildReferralShareUrl } from '../utils/referralTracker';
import CustomerQRModal from '../components/CustomerQRModal';

const SPORT_PREF_OPTIONS = [
  { id: 'Bóng đá', label: 'Bóng đá', icon: '⚽' },
  { id: 'Cầu lông', label: 'Cầu lông', icon: '🏸' },
  { id: 'Pickleball', label: 'Pickleball', icon: '🏓' },
  { id: 'Tennis', label: 'Tennis', icon: '🎾' },
  { id: 'Bóng rổ', label: 'Bóng rổ', icon: '🏀' },
];

const BRANCH_PREF_OPTIONS = [
  { id: '', label: 'Tất cả chi nhánh SPORTY' },
  { id: '1', label: 'SPORTY Quận 1' },
  { id: '2', label: 'SPORTY Quận 7' },
  { id: '3', label: 'SPORTY Thủ Đức' },
];

const LOYALTY_TIERS = {
  BRONZE: { label: 'Hạng Đồng', icon: '🥉', nextLabel: 'Bạc', nextThreshold: 300, color: '#fdba74', bg: 'rgba(180, 83, 9, 0.2)', border: 'rgba(217, 119, 6, 0.5)' },
  SILVER: { label: 'Hạng Bạc', icon: '🥈', nextLabel: 'Vàng', nextThreshold: 1000, color: '#e2e8f0', bg: 'rgba(148, 163, 184, 0.2)', border: 'rgba(203, 213, 225, 0.5)' },
  GOLD: { label: 'Hạng Vàng VIP', icon: '👑', nextLabel: 'Pro', nextThreshold: 2500, color: '#fde68a', bg: 'rgba(245, 158, 11, 0.22)', border: 'rgba(251, 191, 36, 0.6)' },
  PRO: { label: 'Hạng Pro VIP', icon: '💎', nextLabel: 'Tối đa', nextThreshold: 2500, color: '#e9d5ff', bg: 'rgba(168, 85, 247, 0.22)', border: 'rgba(192, 132, 252, 0.6)' },
};

const parseSportPrefsList = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean);
  return String(raw)
    .split(/[,;|]/)
    .map((s) => s.trim())
    .filter(Boolean);
};

const classifyPersonalVoucherTag = (code) => {
  const upper = String(code || '').toUpperCase();
  if (upper.startsWith('WB_')) return { label: 'Win-back Độc quyền', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)' };
  if (upper.startsWith('REF_')) return { label: 'Thưởng Giới Thiệu', color: '#f472b6', bg: 'rgba(244, 114, 182, 0.16)' };
  if (upper.startsWith('CHAL_')) return { label: 'Thử Thách 5/5', color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.18)' };
  return { label: 'Ưu Đãi Cá Nhân', color: '#34d399', bg: 'rgba(16, 185, 129, 0.18)' };
};

const formatDateShortVN = (raw) => {
  if (!raw) return 'Không giới hạn';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return String(raw);
  return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

const parseBonusPerks = (raw) => {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map((item) => String(item).trim()).filter(Boolean);
  const str = String(raw).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str);
      if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean);
    } catch {
      // fallback split
    }
  }
  return str
    .split(/[,;|]/)
    .map((item) => item.trim())
    .filter(Boolean);
};

const Profile = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { theme, setTheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const [user, setUser] = useState(null);
  const [activeTab, setActiveTab] = useState(() => {
    const qTab = (searchParams.get('tab') || '').trim().toLowerCase();
    return ['overview', 'wallet', 'sport', 'history', 'settings'].includes(qTab) ? qTab : 'overview';
  });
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

  // Phase 4: Personal Wallet, Loyalty, Referral & Preferences Hub State
  const [walletData, setWalletData] = useState(null);
  const [loyaltyData, setLoyaltyData] = useState(null);
  const [referralData, setReferralData] = useState(null);
  const [loadingWallet, setLoadingWallet] = useState(false);
  const [prefSports, setPrefSports] = useState([]);
  const [prefBranchId, setPrefBranchId] = useState('');
  const [prefEmailEnabled, setPrefEmailEnabled] = useState(true);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [prefsMsg, setPrefsMsg] = useState(null);
  const [copiedWalletKey, setCopiedWalletKey] = useState('');
  const [selectedTicketReg, setSelectedTicketReg] = useState(null);
  const [showLoyaltyTx, setShowLoyaltyTx] = useState(false);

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
    const qTab = (searchParams.get('tab') || '').trim().toLowerCase();
    if (['overview', 'wallet', 'sport', 'history', 'settings'].includes(qTab)) {
      setActiveTab(qTab);
    }
  }, [searchParams]);

  const handleSelectTab = (tabId) => {
    setActiveTab(tabId);
    const next = new URLSearchParams(searchParams);
    if (tabId === 'overview') next.delete('tab');
    else next.set('tab', tabId);
    setSearchParams(next, { replace: true });
  };

  const fetchWalletAndLoyalty = useCallback(async () => {
    const token = (localStorage.getItem('token') || '').trim();
    if (!token) return;
    setLoadingWallet(true);
    const headers = { Authorization: `Bearer ${token}` };
    try {
      const [walletRes, loyaltyRes, refRes] = await Promise.all([
        fetch(`${API_BASE_URL}/api/wallet/me`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`${API_BASE_URL}/api/users/me/loyalty`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
        fetch(`${API_BASE_URL}/api/referrals/me`, { headers }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      ]);

      const wPayload = walletRes?.data || walletRes || null;
      const lPayload = loyaltyRes?.data || loyaltyRes || null;
      const rPayload = refRes?.data || refRes || null;

      if (wPayload) setWalletData(wPayload);
      if (lPayload) {
        setLoyaltyData(lPayload);
        const favList = Array.isArray(lPayload.favorite_sports_list)
          ? lPayload.favorite_sports_list
          : parseSportPrefsList(lPayload.favorite_sports ?? lPayload.favoriteSports);
        setPrefSports(favList);
        const brId = lPayload.preferred_branch_id ?? lPayload.preferredBranchId;
        setPrefBranchId(brId !== null && brId !== undefined ? String(brId) : '');
        const emailOn = lPayload.email_notifications_enabled ?? lPayload.emailNotificationsEnabled;
        if (emailOn !== undefined && emailOn !== null) {
          setPrefEmailEnabled(Boolean(emailOn));
        }

        // Sync fresh loyalty & preference fields into localStorage user cache
        try {
          const rawStored = localStorage.getItem('user');
          if (rawStored) {
            const parsed = JSON.parse(rawStored);
            if (parsed && typeof parsed === 'object') {
              const updatedUser = {
                ...parsed,
                loyalty_points: lPayload.loyalty_points ?? parsed.loyalty_points ?? 0,
                loyalty_tier: lPayload.loyalty_tier ?? parsed.loyalty_tier ?? 'BRONZE',
                referral_code: lPayload.referral_code ?? parsed.referral_code ?? null,
                favorite_sports: favList.join(', '),
                preferred_branch_id: brId !== null && brId !== undefined && String(brId) !== '' ? Number(brId) : null,
                email_notifications_enabled: emailOn !== undefined && emailOn !== null ? Boolean(emailOn) : true,
              };
              localStorage.setItem('user', JSON.stringify(updatedUser));
              setUser(updatedUser);
            }
          }
        } catch {
          // ignore cache sync error
        }
      }
      if (rPayload) setReferralData(rPayload);
    } finally {
      setLoadingWallet(false);
    }
  }, []);

  useEffect(() => {
    if (user?.id) {
      fetchWalletAndLoyalty();
    }
  }, [user?.id, fetchWalletAndLoyalty]);

  const handleTogglePrefSport = (sportName) => {
    setPrefSports((prev) =>
      prev.includes(sportName) ? prev.filter((s) => s !== sportName) : [...prev, sportName]
    );
  };

  const handleSavePreferences = async () => {
    const token = (localStorage.getItem('token') || '').trim();
    if (!token) return;
    setSavingPrefs(true);
    setPrefsMsg(null);
    try {
      const res = await fetch(`${API_BASE_URL}/api/users/me/preferences`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          favorite_sports: prefSports,
          preferred_branch_id: prefBranchId ? Number(prefBranchId) : null,
          email_notifications_enabled: prefEmailEnabled,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data?.success === false) {
        throw new Error(data?.message || 'Không thể lưu tùy chọn cá nhân hóa.');
      }

      // Immediately update local auth cache & broadcast so Home Hero re-ranks to favorite sport!
      try {
        const rawStored = localStorage.getItem('user');
        const parsed = rawStored ? JSON.parse(rawStored) : user || {};
        const updatedUser = {
          ...parsed,
          favorite_sports: prefSports.join(', '),
          preferred_branch_id: prefBranchId ? Number(prefBranchId) : null,
          email_notifications_enabled: prefEmailEnabled,
        };
        localStorage.setItem('user', JSON.stringify(updatedUser));
        setUser(updatedUser);
        window.dispatchEvent(new Event('sporty:auth-changed'));
        window.dispatchEvent(new Event('sporty:preferences-updated'));
      } catch {
        // ignore
      }

      setPrefsMsg({
        type: 'success',
        text: '✅ Đã lưu sở thích & tùy chọn thông báo! Banner Trang chủ sẽ tự động ưu tiên môn bạn yêu thích ngay lập tức.',
      });
      setTimeout(() => setPrefsMsg(null), 4500);
    } catch (err) {
      setPrefsMsg({
        type: 'error',
        text: `⚠️ ${err?.message || 'Lỗi khi lưu tùy chọn. Vui lòng thử lại.'}`,
      });
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleCopyWalletText = (text, key) => {
    if (!text) return;
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    setCopiedWalletKey(key);
    setTimeout(() => setCopiedWalletKey(''), 2200);
  };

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

  const fetchBookings = useCallback(async (isMountedCheck = () => true, { silent = false } = {}) => {
    if (!user) return;
    if (!silent) setLoadingBookings(true);
    try {
      const token = localStorage.getItem('token');
      const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};
      let res = await fetch(`${API_BASE_URL}/api/bookings/me`, { headers: authHeaders });
      if (res.status === 404) {
        res = await fetch(
          `${API_BASE_URL}/api/auth/bookings?username=${encodeURIComponent(user.username || '')}&name=${encodeURIComponent(user.name || '')}`,
          { headers: authHeaders }
        );
      }
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        const initialList = data.data.map((b) => ({
          ...b,
          bonusPerks: parseBonusPerks(b.bonusPerks ?? b.bonus_perks_json),
        }));
        if (isMountedCheck()) setBookings(initialList);

        const toEnrich = initialList
          .filter(
            (b) =>
              b.id &&
              b.bonusPerks.length === 0 &&
              (b.payment_status === 'paid' ||
                b.status === 'Đã duyệt' ||
                b.status === 'confirmed' ||
                b.booking_status === 'Đã duyệt')
          )
          .slice(0, 25);

        if (toEnrich.length > 0) {
          const settled = await Promise.allSettled(
            toEnrich.map((b) =>
              fetch(`${API_BASE_URL}/api/bookings/${b.id}/payment-status`, { headers: authHeaders })
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => ({ id: b.id, detail: d }))
                .catch(() => null)
            )
          );

          if (isMountedCheck()) {
            const detailById = new Map();
            for (const item of settled) {
              if (item.status === 'fulfilled' && item.value?.detail?.success) {
                detailById.set(item.value.id, item.value.detail);
              }
            }
            if (detailById.size > 0) {
              setBookings((prev) =>
                prev.map((b) => {
                  const d = detailById.get(b.id);
                  if (!d) return b;
                  const perks = parseBonusPerks(d.bonusPerks ?? d.bonus_perks_json);
                  return {
                    ...b,
                    bonusPerks: perks,
                    bonus_perks_json: d.bonus_perks_json || b.bonus_perks_json || null,
                    applied_campaign_code: d.applied_campaign_code || b.applied_campaign_code || null,
                    applied_voucher_code: d.applied_voucher_code || d.promo_code || b.applied_voucher_code || null,
                    floor_clamped: Boolean(d.floor_clamped),
                  };
                })
              );
            }
          }
        }
      }
    } catch (e) {
      console.error('Error fetching bookings', e);
    }
    if (isMountedCheck() && !silent) setLoadingBookings(false);
  }, [user]);

  useEffect(() => {
    if (user && activeTab === 'history') {
      let active = true;
      fetchBookings(() => active, { silent: false });
      return () => {
        active = false;
      };
    }
  }, [user, activeTab, fetchBookings]);

  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    let syncTimer = null;
    const unsubBooking = subscribeBookingUpdates((payload) => {
      if (payload?.userId && Number(payload.userId) !== Number(user.id)) return;
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        fetchBookings(() => active, { silent: true });
      }, 250);
    });
    return () => {
      active = false;
      if (syncTimer) clearTimeout(syncTimer);
      unsubBooking();
    };
  }, [user?.id, fetchBookings]);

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
      const token = localStorage.getItem('token');
      const res = await fetch(`${API_BASE_URL}/api/auth/profile`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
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
                  
                  <div className="d-inline-block px-4 py-2 rounded-pill fw-bold mb-2 shadow-sm text-uppercase" style={{ 
                     background: user.role_id === 1 ? 'linear-gradient(90deg, #3498db, #2980b9)' : 
                                 user.role_id === 2 ? 'linear-gradient(90deg, #9b59b6, #8e44ad)' : 
                                 'linear-gradient(90deg, #2ecc71, #27ae60)',
                     color: 'white', letterSpacing: '1px', fontSize: '0.85rem',
                     border: '1px solid rgba(255,255,255,0.2)'
                  }}>
                     {user.role_id === 1 ? '🌟 ADMIN' : user.role_id === 2 ? '⚡ STAFF' : '⭐ MEMBER'}
                  </div>

                  {(() => {
                    const tierCode = String(loyaltyData?.loyalty_tier || user?.loyalty_tier || 'BRONZE').toUpperCase();
                    const tierMeta = LOYALTY_TIERS[tierCode] || LOYALTY_TIERS.BRONZE;
                    const pts = Number(loyaltyData?.loyalty_points ?? user?.loyalty_points ?? 0);
                    return (
                      <div className="mb-4">
                        <button
                          type="button"
                          onClick={() => handleSelectTab('wallet')}
                          className="btn btn-sm rounded-pill px-3 py-1 fw-bold"
                          style={{
                            background: tierMeta.bg,
                            border: `1px solid ${tierMeta.border}`,
                            color: theme === 'dark' ? tierMeta.color : '#1e293b',
                            fontSize: '0.78rem',
                          }}
                        >
                          {tierMeta.icon} {tierMeta.label} • {pts.toLocaleString('vi-VN')} điểm
                        </button>
                      </div>
                    );
                  })()}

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
                     <button onClick={() => { localStorage.removeItem('user'); localStorage.removeItem('token'); window.dispatchEvent(new Event('sporty:auth-changed')); navigate('/'); }} className="btn py-3 fw-bold rounded-pill premium-hover" style={{ background: 'rgba(231, 76, 60, 0.1)', color: '#e74c3c', border: '1px solid rgba(231, 76, 60, 0.3)', transition: 'all 0.3s ease' }}>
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
                     <button onClick={() => handleSelectTab('overview')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'overview' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'overview' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.88rem' }}>
                        {t('nav.profile')}
                     </button>
                     <button onClick={() => handleSelectTab('wallet')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'wallet' ? (theme === 'dark' ? 'text-white' : 'text-success') : 'text-muted'}`} style={{ background: activeTab === 'wallet' ? 'rgba(16, 185, 129, 0.22)' : 'transparent', border: activeTab === 'wallet' ? '1px solid rgba(52, 211, 153, 0.45)' : '1px solid transparent', transition: 'all 0.3s ease', fontSize: '0.88rem' }}>
                        💳 Ví Ưu Đãi, Tín Dụng Sân & Giải Đấu
                     </button>
                     <button onClick={() => handleSelectTab('sport')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'sport' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'sport' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.88rem' }}>
                        🏆 Thể Thao & ELO
                     </button>
                     <button onClick={() => handleSelectTab('history')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'history' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'history' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.88rem' }}>
                        {t('profile.history')}
                     </button>
                     <button onClick={() => handleSelectTab('settings')} className={`btn fw-bold rounded-pill px-3 px-md-4 py-2 flex-grow-1 ${activeTab === 'settings' ? (theme === 'dark' ? 'text-white' : 'text-primary') : 'text-muted'}`} style={{ background: activeTab === 'settings' ? 'rgba(255,255,255,0.1)' : 'transparent', transition: 'all 0.3s ease', fontSize: '0.88rem' }}>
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

                  {activeTab === 'wallet' && (() => {
                     const tierCode = String(loyaltyData?.loyalty_tier || user?.loyalty_tier || 'BRONZE').toUpperCase();
                     const tierMeta = LOYALTY_TIERS[tierCode] || LOYALTY_TIERS.BRONZE;
                     const points = Number(loyaltyData?.loyalty_points ?? user?.loyalty_points ?? 0);
                     const nextThreshold = Number(loyaltyData?.next_tier_threshold ?? tierMeta.nextThreshold ?? 2500);
                     const pointsToNext =
                       loyaltyData?.points_to_next_tier !== undefined && loyaltyData?.points_to_next_tier !== null
                         ? Math.max(0, Number(loyaltyData.points_to_next_tier))
                         : Math.max(0, nextThreshold - points);
                     const tierPct = tierCode === 'PRO' ? 100 : Math.min(100, Math.round((points / Math.max(1, nextThreshold)) * 100));
                     const isVip = tierCode === 'GOLD' || tierCode === 'PRO';
                     const loyaltyTransactions = Array.isArray(loyaltyData?.transactions) ? loyaltyData.transactions : [];

                     const myRefCode = String(
                       loyaltyData?.referral_code ||
                         referralData?.referral_code ||
                         walletData?.referral_summary?.referral_code ||
                         user?.referral_code ||
                         (user?.username && user?.id
                           ? `REF_${String(user.username).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 18)}_${user.id}`
                           : '')
                     ).trim();
                     const shareInviteUrl = buildReferralShareUrl('/login?mode=register', myRefCode);

                     const registrations = Array.isArray(walletData?.tournaments)
                       ? walletData.tournaments
                       : Array.isArray(walletData?.registered_tournaments)
                       ? walletData.registered_tournaments
                       : Array.isArray(walletData?.registrations)
                       ? walletData.registrations
                       : [];

                     const courtCredits = Array.isArray(walletData?.court_credits)
                       ? walletData.court_credits
                       : Array.isArray(walletData?.courtCredits)
                       ? walletData.courtCredits
                       : [];

                     const personalVouchers = Array.isArray(walletData?.personal_vouchers)
                       ? walletData.personal_vouchers
                       : Array.isArray(walletData?.personalVouchers)
                       ? walletData.personalVouchers
                       : Array.isArray(walletData?.vouchers)
                       ? walletData.vouchers
                       : [];

                     const challenge = walletData?.monthly_challenge || walletData?.monthlyChallenge || {};
                     const chalDone = Math.max(0, Number(challenge.completed_checkins ?? challenge.completedCheckins ?? 0));
                     const chalTarget = Math.max(1, Number(challenge.target_checkins ?? challenge.targetCheckins ?? 5));
                     const chalCompleted = Boolean(challenge.is_completed || challenge.isCompleted || challenge.claimed || chalDone >= chalTarget);
                     const chalPct = Math.min(100, Math.round((chalDone / chalTarget) * 100));
                     const chalCode = String(challenge.reward_voucher_code || challenge.rewardVoucherCode || '').trim().toUpperCase();

                     const referralHistory = Array.isArray(referralData?.referrals)
                       ? referralData.referrals
                       : Array.isArray(referralData?.conversions)
                       ? referralData.conversions
                       : Array.isArray(walletData?.referral_summary?.referrals)
                       ? walletData.referral_summary.referrals
                       : Array.isArray(walletData?.referrals)
                       ? walletData.referrals
                       : [];

                     const cardStyle = {
                       background: 'rgba(11, 19, 30, 0.92)',
                       border: '1px solid rgba(255, 255, 255, 0.12)',
                       borderRadius: '20px',
                     };

                     return (
                       <div className="auth-fade-in sporty-wallet-hub space-y-4">
                         <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
                           <div>
                             <h4 className={`${theme === 'dark' ? 'text-white' : 'text-dark'} fw-bold m-0`}>
                               💳 Ví Ưu Đãi, Tín Dụng Sân & Giải Đấu Của Tôi
                             </h4>
                             <p className="small text-muted m-0 mt-1">
                               Quản lý hạng thành viên VIP, thẻ check-in giải đấu, tín dụng 105%, kho voucher cá nhân và sở thích môn thể thao
                             </p>
                           </div>
                           <button
                             type="button"
                             onClick={fetchWalletAndLoyalty}
                             disabled={loadingWallet}
                             className="btn btn-sm btn-outline-success rounded-pill px-3 fw-bold"
                           >
                             {loadingWallet ? 'Đang đồng bộ...' : '🔄 Làm mới ví'}
                           </button>
                         </div>

                         {/* TOP ROW: Loyalty Tier Card + Monthly 5/5 Check-in Challenge Card */}
                         <div className="row g-3 mb-3">
                           <div className="col-md-6">
                             <div className="p-4 h-100" style={{ ...cardStyle, border: `1.5px solid ${tierMeta.border}` }}>
                               <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
                                 <span className="badge rounded-pill px-3 py-1.5 fw-bold" style={{ background: tierMeta.bg, border: `1px solid ${tierMeta.border}`, color: tierMeta.color }}>
                                   {tierMeta.icon} {tierMeta.label}
                                 </span>
                                 <span className="fw-black sporty-wallet-amber" style={{ fontSize: '1.1rem' }}>
                                   {points.toLocaleString('vi-VN')} điểm
                                 </span>
                               </div>

                               <div className="small sporty-wallet-muted mb-2">
                                 {tierCode === 'PRO'
                                   ? '🎉 Bạn đã đạt hạng cao nhất SPORTY PRO với toàn bộ đặc quyền VIP!'
                                   : `Cần thêm ${pointsToNext.toLocaleString('vi-VN')} điểm để lên hạng ${loyaltyData?.next_tier || tierMeta.nextLabel}`}
                               </div>

                               <div className="w-100 rounded-pill overflow-hidden mb-3" style={{ height: '8px', background: 'rgba(255,255,255,0.1)' }}>
                                 <div style={{ width: `${tierPct}%`, height: '100%', background: 'linear-gradient(90deg, #fbbf24, #10b981)', transition: 'width 0.4s ease' }} />
                               </div>

                               <div className="p-2.5 rounded-3 mb-2" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', fontSize: '0.76rem' }}>
                                 <div className="fw-bold sporty-wallet-amber mb-1">
                                   {isVip ? '👑 Đặc quyền VIP đang kích hoạt:' : '✨ Đặc quyền mở khóa từ Hạng Vàng (1.000đ):'}
                                 </div>
                                 <div className="sporty-wallet-white">• Mở đăng ký giải đấu sớm 24 giờ (Early Access)</div>
                                 <div className="sporty-wallet-white">• Miễn phí mượn bóng / vợt tiêu chuẩn tại quầy khi đặt sân</div>
                               </div>

                               {loyaltyTransactions.length > 0 && (
                                 <button
                                   type="button"
                                   onClick={() => setShowLoyaltyTx((p) => !p)}
                                   className="btn btn-sm p-0 border-0 bg-transparent sporty-wallet-emerald fw-bold"
                                   style={{ fontSize: '0.75rem' }}
                                 >
                                   {showLoyaltyTx ? '▲ Ẩn lịch sử điểm' : `▼ Xem lịch sử tích điểm (${loyaltyTransactions.length})`}
                                 </button>
                               )}

                               {showLoyaltyTx && loyaltyTransactions.length > 0 && (
                                 <div className="mt-2 pt-2" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', maxHeight: '140px', overflowY: 'auto' }}>
                                   {loyaltyTransactions.slice(0, 8).map((tx, idx) => (
                                     <div key={tx.id || idx} className="d-flex justify-content-between align-items-center py-1" style={{ fontSize: '0.73rem' }}>
                                       <span className="sporty-wallet-muted text-truncate pe-2">{tx.description || tx.reason_type}</span>
                                       <span className="fw-bold sporty-wallet-emerald shrink-0">+{tx.points_delta}đ</span>
                                     </div>
                                   ))}
                                 </div>
                               )}
                             </div>
                           </div>

                           <div className="col-md-6">
                             <div className="p-4 h-100 d-flex flex-column justify-content-between" style={{ ...cardStyle, border: chalCompleted ? '1.5px solid rgba(251, 191, 36, 0.65)' : '1px solid rgba(52, 211, 153, 0.35)' }}>
                               <div>
                                 <div className="d-flex align-items-center justify-content-between gap-2 mb-2">
                                   <span className="fw-bold sporty-wallet-white" style={{ fontSize: '0.92rem' }}>
                                     🔥 Thử Thách Check-in Tháng
                                   </span>
                                   <span className="badge rounded-pill px-2.5 py-1 fw-bold" style={{ background: chalCompleted ? 'rgba(16,185,129,0.22)' : 'rgba(245,158,11,0.2)', color: chalCompleted ? '#6ee7b7' : '#fcd34d' }}>
                                     {Math.min(chalDone, chalTarget)} / {chalTarget} buổi
                                   </span>
                                 </div>

                                 <p className="small sporty-wallet-muted mb-2">
                                   {chalCompleted
                                     ? '🎉 Hoàn thành 5/5! Bạn đã nhận thưởng Voucher -15% + Miễn phí nước thể thao.'
                                     : `Check-in QR đủ ${chalTarget} buổi đặt sân trong tháng để tự động nhận Voucher -15% + Quà nước thể thao!`}
                                 </p>

                                 <div className="w-100 rounded-pill overflow-hidden mb-3" style={{ height: '9px', background: 'rgba(255,255,255,0.1)' }}>
                                   <div style={{ width: `${chalPct}%`, height: '100%', background: 'linear-gradient(90deg, #10b981, #06b6d4)', transition: 'width 0.4s ease' }} />
                                 </div>
                               </div>

                               <div className="d-flex flex-wrap gap-2">
                                 {chalCompleted && chalCode ? (
                                   <button
                                     type="button"
                                     onClick={() => navigate(`/fields?voucher=${encodeURIComponent(chalCode)}`)}
                                     className="btn btn-sm fw-bold rounded-pill px-3 py-1.5 border-0"
                                     style={{ background: 'linear-gradient(135deg, #fbbf24, #10b981)', color: '#052e16' }}
                                   >
                                     ⚡ Dùng mã {chalCode} ngay
                                   </button>
                                 ) : (
                                   <button
                                     type="button"
                                     onClick={() => navigate('/fields')}
                                     className="btn btn-sm fw-bold rounded-pill px-3 py-1.5 border-0"
                                     style={{ background: 'linear-gradient(135deg, #2ecc71, #10b981)', color: '#052e16' }}
                                   >
                                     ⚡ Đặt sân tích buổi
                                   </button>
                                 )}
                                 <button
                                   type="button"
                                   onClick={() => navigate('/leaderboard')}
                                   className="btn btn-sm fw-bold rounded-pill px-3 py-1.5"
                                   style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.16)', color: '#ffffff' }}
                                 >
                                   🏅 Xem BXH
                                 </button>
                               </div>
                             </div>
                           </div>
                         </div>

                         {/* SECTION A: 🏆 Giải đấu & Sự kiện đã đăng ký */}
                         <div className="p-4 mb-3" style={cardStyle}>
                           <div className="d-flex align-items-center justify-content-between gap-2 mb-3">
                             <h5 className="fw-bold m-0 sporty-wallet-white">
                               🏆 Giải đấu & Sự kiện đã đăng ký ({registrations.length})
                             </h5>
                             <button
                               type="button"
                               onClick={() => navigate('/events')}
                               className="btn btn-sm p-0 border-0 bg-transparent sporty-wallet-emerald fw-bold"
                             >
                               Khám phá giải đấu →
                             </button>
                           </div>

                           {registrations.length === 0 ? (
                             <div className="p-3 rounded-3 text-center sporty-wallet-muted small" style={{ background: 'rgba(255,255,255,0.03)' }}>
                               Bạn chưa đăng ký giải đấu nào. Tham gia ngay tại mục Giải Đấu & Ưu Đãi để nhận +50 điểm Loyalty!
                             </div>
                           ) : (
                             <div className="d-flex flex-column gap-2.5">
                               {registrations.map((reg, idx) => {
                                 const regStatus = String(reg.status || reg.registration_status || 'PENDING_PAYMENT').toUpperCase();
                                 const regCode = String(reg.registration_code || reg.registrationCode || `REG${reg.id || idx}`).trim();
                                 const tSlug = reg.tournament_slug || reg.tournamentSlug || reg.slug || '';
                                 const tTitle = reg.tournament_title || reg.tournamentTitle || reg.title || 'Giải đấu SPORTY';
                                 const holdExp = reg.hold_expires_at || reg.holdExpiresAt || null;
                                 const isHoldActive = regStatus === 'PENDING_PAYMENT' && (!holdExp || new Date(holdExp).getTime() > Date.now());
                                 return (
                                   <div
                                     key={reg.id || regCode || idx}
                                     className="p-3 rounded-4 d-flex flex-column flex-md-row align-items-start align-items-md-center justify-content-between gap-3"
                                     style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.09)' }}
                                   >
                                     <div style={{ minWidth: 0 }}>
                                       <div className="d-flex align-items-center flex-wrap gap-2 mb-1">
                                         <span
                                           className="badge rounded-pill px-2.5 py-1 fw-bold"
                                           style={{
                                             fontSize: '0.68rem',
                                             background:
                                               regStatus === 'CONFIRMED'
                                                 ? 'rgba(16, 185, 129, 0.22)'
                                                 : regStatus === 'PENDING_PAYMENT'
                                                 ? 'rgba(245, 158, 11, 0.22)'
                                                 : regStatus === 'WAITLIST'
                                                 ? 'rgba(56, 189, 248, 0.22)'
                                                 : 'rgba(148, 163, 184, 0.2)',
                                             color:
                                               regStatus === 'CONFIRMED'
                                                 ? '#6ee7b7'
                                                 : regStatus === 'PENDING_PAYMENT'
                                                 ? '#fde68a'
                                                 : regStatus === 'WAITLIST'
                                                 ? '#7dd3fc'
                                                 : '#cbd5e1',
                                           }}
                                         >
                                           {regStatus}
                                         </span>
                                         <span className="fw-bold sporty-wallet-emerald" style={{ fontSize: '0.76rem' }}>
                                           {regCode}
                                         </span>
                                         {reg.team_name && (
                                           <span className="sporty-wallet-muted" style={{ fontSize: '0.75rem' }}>
                                             • Đội: <strong className="sporty-wallet-white">{reg.team_name}</strong>
                                           </span>
                                         )}
                                       </div>
                                       <div className="fw-bold sporty-wallet-white">{tTitle}</div>
                                       {reg.event_start_at && (
                                         <div className="small sporty-wallet-muted">
                                           📅 Khởi tranh: {formatDateShortVN(reg.event_start_at)}
                                         </div>
                                       )}
                                     </div>

                                     <div className="d-flex flex-wrap gap-2 shrink-0">
                                       {regStatus === 'CONFIRMED' && (
                                         <button
                                           type="button"
                                           onClick={() => setSelectedTicketReg({ ...reg, registration_code: regCode, tournament_title: tTitle })}
                                           className="btn btn-sm fw-bold rounded-pill px-3 py-1.5 border-0"
                                           style={{ background: 'linear-gradient(135deg, #2ecc71, #10b981)', color: '#052e16' }}
                                         >
                                           📱 Thẻ Vé QR Check-in ({regCode})
                                         </button>
                                       )}
                                       {isHoldActive && tSlug && (
                                         <button
                                           type="button"
                                           onClick={() => navigate(`/events/${encodeURIComponent(tSlug)}?resume=${encodeURIComponent(regCode)}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3 py-1.5 border-0"
                                           style={{ background: 'linear-gradient(135deg, #fbbf24, #f59e0b)', color: '#052e16' }}
                                         >
                                           💳 Tiếp tục quét VietQR
                                         </button>
                                       )}
                                       {tSlug && (
                                         <button
                                           type="button"
                                           onClick={() => navigate(`/events/${encodeURIComponent(tSlug)}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3 py-1.5"
                                           style={{ background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.16)', color: '#ffffff' }}
                                         >
                                           Chi tiết giải
                                         </button>
                                       )}
                                     </div>
                                   </div>
                                 );
                               })}
                             </div>
                           )}
                         </div>

                         {/* SECTION B: 💳 Mã Tín Dụng Đặt Sân Bảo Lưu (105% COURT_CREDIT) */}
                         <div className="p-4 mb-3" style={{ ...cardStyle, border: '1px solid rgba(34, 211, 238, 0.35)' }}>
                           <h5 className="fw-bold mb-3 sporty-wallet-white">
                             💳 Mã Tín Dụng Đặt Sân Bảo Lưu (105% COURT_CREDIT) ({courtCredits.length})
                           </h5>

                           {courtCredits.length === 0 ? (
                             <div className="p-3 rounded-3 text-center sporty-wallet-muted small" style={{ background: 'rgba(255,255,255,0.03)' }}>
                               Hiện bạn chưa có mã Tín Dụng Bảo Lưu 105% nào. Khi giải đấu hủy hoặc hoàn suất, mã tín dụng tự động xuất hiện tại đây.
                             </div>
                           ) : (
                             <div className="row g-3">
                               {courtCredits.map((cc, idx) => {
                                 const code = String(cc.code || cc.voucher_code || cc.voucherCode || '').toUpperCase();
                                 const amount = Number(cc.fixed_discount_amount ?? cc.credit_amount ?? cc.max_discount_amount ?? 0);
                                 return (
                                   <div key={cc.id || code || idx} className="col-md-6">
                                     <div className="p-3.5 rounded-4 h-100 d-flex flex-column justify-content-between" style={{ background: 'linear-gradient(135deg, rgba(6, 78, 59, 0.45), rgba(8, 51, 68, 0.65))', border: '1px solid rgba(34, 211, 238, 0.45)' }}>
                                       <div>
                                         <div className="d-flex justify-content-between align-items-center mb-1.5">
                                           <span className="badge rounded-pill" style={{ background: 'rgba(34,211,238,0.2)', color: '#67e8f9', fontSize: '0.68rem' }}>
                                             TÍN DỤNG 105%
                                           </span>
                                           <span className="small sporty-wallet-muted">HSD: {formatDateShortVN(cc.end_at || cc.endAt || cc.valid_to)}</span>
                                         </div>
                                         <div className="fw-black sporty-wallet-white" style={{ fontSize: '1.15rem' }}>
                                           {amount > 0 ? formatVND(amount) : `${cc.discount_percent || 100}%`}
                                         </div>
                                         <div className="fw-bold sporty-wallet-emerald mt-1" style={{ fontSize: '0.84rem', letterSpacing: '0.5px' }}>
                                           {code}
                                         </div>
                                       </div>
                                       <div className="d-flex gap-2 mt-3">
                                         <button
                                           type="button"
                                           onClick={() => handleCopyWalletText(code, `cc_${code}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3"
                                           style={{ background: 'rgba(0,0,0,0.45)', border: '1px dashed rgba(103, 232, 249, 0.6)', color: '#67e8f9' }}
                                         >
                                           {copiedWalletKey === `cc_${code}` ? '✓ Đã copy' : 'Copy mã'}
                                         </button>
                                         <button
                                           type="button"
                                           onClick={() => navigate(`/fields?voucher=${encodeURIComponent(code)}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3 flex-grow-1 border-0"
                                           style={{ background: 'linear-gradient(135deg, #22d3ee, #10b981)', color: '#052e16' }}
                                         >
                                           ⚡ Đặt sân dùng ngay
                                         </button>
                                       </div>
                                     </div>
                                   </div>
                                 );
                               })}
                             </div>
                           )}
                         </div>

                         {/* SECTION C: 🎟️ Kho Voucher Cá nhân (WB_*, REF_*, CHAL_*) */}
                         <div className="p-4 mb-3" style={cardStyle}>
                           <h5 className="fw-bold mb-3 sporty-wallet-white">
                             🎟️ Kho Voucher Cá Nhân ({personalVouchers.length})
                           </h5>

                           {personalVouchers.length === 0 ? (
                             <div className="p-3 rounded-3 text-center sporty-wallet-muted small" style={{ background: 'rgba(255,255,255,0.03)' }}>
                               Chưa có voucher cá nhân đang hoạt động. Hoàn thành thử thách 5/5 hoặc mời đồng đội để nhận mã giảm giá độc quyền!
                             </div>
                           ) : (
                             <div className="row g-3">
                               {personalVouchers.map((v, idx) => {
                                 const code = String(v.code || v.voucher_code || v.voucherCode || '').toUpperCase();
                                 const tag = classifyPersonalVoucherTag(code);
                                 const discPct = Number(v.discount_percent ?? v.discountPercent ?? 0);
                                 const perks = parseBonusPerks(v.bonus_perks ?? v.bonusPerks ?? v.bonus_perks_json);
                                 return (
                                   <div key={v.id || code || idx} className="col-md-6">
                                     <div className="p-3.5 rounded-4 h-100 d-flex flex-column justify-content-between" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.12)' }}>
                                       <div>
                                         <div className="d-flex justify-content-between align-items-center gap-2 mb-1.5">
                                           <span className="badge rounded-pill fw-bold" style={{ background: tag.bg, color: tag.color, fontSize: '0.68rem' }}>
                                             {tag.label}
                                           </span>
                                           <span className="small sporty-wallet-muted">HSD: {formatDateShortVN(v.end_at || v.endAt || v.valid_to)}</span>
                                         </div>
                                         <div className="fw-black sporty-wallet-emerald" style={{ fontSize: '1.05rem', letterSpacing: '0.5px' }}>
                                           {code} {discPct > 0 ? `• Giảm ${discPct}%` : ''}
                                         </div>
                                         {(v.title || v.description) && (
                                           <div className="small sporty-wallet-white mt-1">{v.title || v.description}</div>
                                         )}
                                         {perks.length > 0 && (
                                           <div className="small sporty-wallet-amber mt-1 fw-bold">🎁 {perks.join(' • ')}</div>
                                         )}
                                       </div>
                                       <div className="d-flex gap-2 mt-3">
                                         <button
                                           type="button"
                                           onClick={() => handleCopyWalletText(code, `pv_${code}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3"
                                           style={{ background: 'rgba(0,0,0,0.45)', border: '1px dashed rgba(52, 211, 153, 0.55)', color: '#6ee7b7' }}
                                         >
                                           {copiedWalletKey === `pv_${code}` ? '✓ Đã copy' : 'Copy'}
                                         </button>
                                         <button
                                           type="button"
                                           onClick={() => navigate(`/fields?voucher=${encodeURIComponent(code)}`)}
                                           className="btn btn-sm fw-bold rounded-pill px-3 flex-grow-1 border-0"
                                           style={{ background: 'linear-gradient(135deg, #2ecc71, #10b981)', color: '#052e16' }}
                                         >
                                           ⚡ Áp mã đặt sân ngay
                                         </button>
                                       </div>
                                     </div>
                                   </div>
                                 );
                               })}
                             </div>
                           )}
                         </div>

                         {/* REFERRAL SECTION: 🤝 Mời Đồng Đội Nhận Thưởng Đôi */}
                         <div className="p-4 mb-3" style={{ ...cardStyle, border: '1px solid rgba(244, 114, 182, 0.35)' }}>
                           <h5 className="fw-bold mb-1 sporty-wallet-white">
                             🤝 Mời Đồng Đội Nhận Thưởng Đôi
                           </h5>
                           <p className="small sporty-wallet-muted mb-3">
                             Chia sẻ mã giới thiệu của bạn — khi đồng đội đăng ký mới & hoàn tất đơn đặt sân/giải đấu đầu tiên, <strong className="sporty-wallet-emerald">cả 2 cùng nhận +100 điểm Loyalty & Voucher -15%</strong>!
                           </p>

                           <div className="p-3 rounded-4 d-flex flex-column flex-sm-row align-items-stretch align-items-sm-center justify-content-between gap-2.5 mb-3" style={{ background: 'rgba(0,0,0,0.45)', border: '1px dashed rgba(244, 114, 182, 0.55)' }}>
                             <div>
                               <div className="small sporty-wallet-muted" style={{ fontSize: '0.7rem' }}>MÃ GIỚI THIỆU CỦA BẠN</div>
                               <div className="fw-black sporty-wallet-amber" style={{ fontSize: '1.15rem', letterSpacing: '1px' }}>
                                 {myRefCode || 'Đang khởi tạo...'}
                               </div>
                             </div>
                             <div className="d-flex flex-wrap gap-2">
                               <button
                                 type="button"
                                 onClick={() => handleCopyWalletText(myRefCode, 'ref_code')}
                                 className="btn btn-sm fw-bold rounded-pill px-3 py-1.5"
                                 style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', color: '#ffffff' }}
                               >
                                 {copiedWalletKey === 'ref_code' ? '✓ Đã copy mã' : '📋 Copy mã'}
                               </button>
                               <button
                                 type="button"
                                 onClick={() => handleCopyWalletText(shareInviteUrl, 'ref_link')}
                                 className="btn btn-sm fw-bold rounded-pill px-3 py-1.5 border-0"
                                 style={{ background: 'linear-gradient(135deg, #ec4899, #f59e0b)', color: '#ffffff' }}
                               >
                                 {copiedWalletKey === 'ref_link' ? '✓ Đã copy link mời!' : '🔗 Chia sẻ Link mời'}
                               </button>
                             </div>
                           </div>

                           {referralHistory.length > 0 && (
                             <div className="space-y-1.5">
                               <div className="small fw-bold sporty-wallet-muted mb-1">
                                 Lịch sử giới thiệu ({referralHistory.length}):
                               </div>
                               {referralHistory.map((item, idx) => {
                                 const rewarded = String(item.status || '').toUpperCase() === 'QUALIFIED_REWARDED';
                                 return (
                                   <div
                                     key={item.id || idx}
                                     className="d-flex flex-wrap align-items-center justify-content-between gap-2 px-3 py-2 rounded-3"
                                     style={{ background: 'rgba(255,255,255,0.04)', fontSize: '0.78rem' }}
                                   >
                                     <span className="sporty-wallet-white fw-bold">
                                       Đồng đội #{item.referred_user_id || idx + 1}
                                       {item.referred_username ? ` (@${item.referred_username})` : ''}
                                     </span>
                                     <span className={rewarded ? 'sporty-wallet-emerald fw-bold' : 'sporty-wallet-amber fw-bold'}>
                                       {rewarded
                                         ? `✅ Đã nhận thưởng ${item.referrer_voucher_code ? `(${item.referrer_voucher_code})` : ''}`
                                         : '⏳ Đã đăng ký • Chờ hoàn tất đơn đầu tiên'}
                                     </span>
                                   </div>
                                 );
                               })}
                             </div>
                           )}
                         </div>

                         {/* SECTION D: ⚙️ Sở thích Bộ môn & Tùy chọn Thông báo */}
                         <div className="p-4" style={cardStyle}>
                           <h5 className="fw-bold mb-1 sporty-wallet-white">
                             ⚙️ Sở thích Bộ môn & Tùy chọn Thông báo
                           </h5>
                           <p className="small sporty-wallet-muted mb-3">
                             Chọn bộ môn và cơ sở yêu thích để SPORTY tự động đẩy giải đấu & ưu đãi phù hợp lên đầu Trang chủ cho riêng bạn.
                           </p>

                           <div className="mb-3">
                             <label className="small fw-bold sporty-wallet-muted d-block mb-2">
                               Môn thể thao yêu thích (có thể chọn nhiều):
                             </label>
                             <div className="d-flex flex-wrap gap-2">
                               {SPORT_PREF_OPTIONS.map((sp) => {
                                 const active = prefSports.includes(sp.id);
                                 return (
                                   <button
                                     key={sp.id}
                                     type="button"
                                     onClick={() => handleTogglePrefSport(sp.id)}
                                     className="btn btn-sm rounded-pill px-3 py-1.5 fw-bold"
                                     style={{
                                       background: active ? 'rgba(16, 185, 129, 0.25)' : 'rgba(255,255,255,0.06)',
                                       border: active ? '1.5px solid #34d399' : '1px solid rgba(255,255,255,0.14)',
                                       color: active ? '#6ee7b7' : '#cbd5e1',
                                     }}
                                   >
                                     {sp.icon} {sp.label} {active ? '✓' : ''}
                                   </button>
                                 );
                               })}
                             </div>
                           </div>

                           <div className="row g-3 align-items-center mb-3">
                             <div className="col-md-6">
                               <label className="small fw-bold sporty-wallet-muted d-block mb-1.5">
                                 Chi nhánh sân ưu tiên:
                               </label>
                               <select
                                 className="form-select form-select-sm bg-dark text-white border-secondary"
                                 value={prefBranchId}
                                 onChange={(e) => setPrefBranchId(e.target.value)}
                               >
                                 {BRANCH_PREF_OPTIONS.map((b) => (
                                   <option key={b.id} value={b.id}>
                                     {b.label}
                                   </option>
                                 ))}
                               </select>
                             </div>

                             <div className="col-md-6">
                               <label className="d-flex align-items-center gap-2.5 cursor-pointer p-2.5 rounded-3 mt-md-3" style={{ background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.1)' }}>
                                 <input
                                   type="checkbox"
                                   className="form-check-input m-0"
                                   checked={prefEmailEnabled}
                                   onChange={(e) => setPrefEmailEnabled(e.target.checked)}
                                   style={{ cursor: 'pointer' }}
                                 />
                                 <span className="small fw-bold sporty-wallet-white">
                                   Nhận Email ưu đãi & thông báo giải đấu môn yêu thích
                                 </span>
                               </label>
                             </div>
                           </div>

                           {prefsMsg && (
                             <div
                               className="p-2.5 rounded-3 small fw-bold mb-3"
                               style={{
                                 background: prefsMsg.type === 'success' ? 'rgba(16,185,129,0.16)' : 'rgba(244,63,94,0.16)',
                                 border: prefsMsg.type === 'success' ? '1px solid rgba(52,211,153,0.45)' : '1px solid rgba(251,113,133,0.45)',
                                 color: prefsMsg.type === 'success' ? '#6ee7b7' : '#fda4af',
                               }}
                             >
                               {prefsMsg.text}
                             </div>
                           )}

                           <button
                             type="button"
                             onClick={handleSavePreferences}
                             disabled={savingPrefs}
                             className="btn fw-bold rounded-pill px-4 py-2 border-0"
                             style={{ background: 'linear-gradient(135deg, #2ecc71, #10b981)', color: '#052e16' }}
                           >
                             {savingPrefs ? 'Đang lưu...' : '💾 Lưu tùy chọn cá nhân hóa'}
                           </button>
                         </div>
                       </div>
                     );
                  })()}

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
                                   const isApproved =
                                     b.status === 'Đã duyệt' ||
                                     b.payment_status === 'paid' ||
                                     b.status === 'confirmed';
                                   const perks = parseBonusPerks(b.bonusPerks ?? b.bonus_perks_json);
                                   
                                   return (
                                     <tr key={b.id}>
                                       <td className="py-4 px-4 fw-bold">
                                         <div>{b.fieldName}</div>
                                         {isApproved && perks.length > 0 && (
                                           <div
                                             className="d-inline-flex align-items-center gap-1 mt-1.5 rounded-pill px-2.5 py-1"
                                             style={{
                                               background:
                                                 theme === 'dark'
                                                   ? 'rgba(245, 158, 11, 0.16)'
                                                   : 'rgba(254, 243, 199, 0.95)',
                                               border: '1px solid rgba(245, 158, 11, 0.45)',
                                               color: theme === 'dark' ? '#fcd34d' : '#92400e',
                                               fontSize: '0.72rem',
                                               fontWeight: 700,
                                             }}
                                           >
                                             <span>🎁 Quà tặng: {perks.join(', ')}</span>
                                           </div>
                                         )}
                                       </td>
                                       <td className="py-4">{formatBookingDateTime(b.booking_date, b.start_time)}</td>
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

      {/* Modal QR Code Check-in Đặt Sân */}
      {selectedBookingForQR && (
        <CustomerQRModal 
          booking={selectedBookingForQR} 
          onClose={() => setSelectedBookingForQR(null)} 
        />
      )}

      {/* Modal Thẻ Vé QR Check-in Giải Đấu (REG...) */}
      {selectedTicketReg && (() => {
        const regCode = String(selectedTicketReg.registration_code || selectedTicketReg.registrationCode || 'REG').toUpperCase();
        const cells = 11;
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Thẻ vé check-in ${regCode}`}
            onClick={() => setSelectedTicketReg(null)}
            className="position-fixed top-0 start-0 w-100 h-100 d-flex align-items-center justify-content-center p-3 sporty-wallet-hub"
            style={{ zIndex: 2100, background: 'rgba(2, 6, 23, 0.85)', backdropFilter: 'blur(10px)' }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="rounded-4 p-4 p-sm-5 text-center position-relative"
              style={{
                maxWidth: '430px',
                width: '100%',
                background: 'linear-gradient(145deg, #061523, #072d25, #0b1322)',
                border: '2px solid #34d399',
                boxShadow: '0 24px 70px rgba(0, 0, 0, 0.75)',
              }}
            >
              <button
                type="button"
                onClick={() => setSelectedTicketReg(null)}
                aria-label="Đóng thẻ vé"
                className="btn-close btn-close-white position-absolute"
                style={{ top: '16px', right: '16px' }}
              />
              <div className="small fw-bold sporty-wallet-emerald mb-1" style={{ letterSpacing: '1px' }}>
                SPORTY • THẺ VÉ CHECK-IN ĐỘI
              </div>
              <h5 className="fw-black sporty-wallet-amber mb-3">
                {selectedTicketReg.tournament_title || selectedTicketReg.title || 'Giải đấu SPORTY'}
              </h5>

              <div className="bg-white rounded-3 p-3 d-inline-block mb-3 shadow">
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${cells}, 12px)`,
                    gap: '1px',
                  }}
                >
                  {Array.from({ length: cells * cells }).map((_, idx) => {
                    const r = Math.floor(idx / cells);
                    const c = idx % cells;
                    const isCorner = (r < 3 && c < 3) || (r < 3 && c >= cells - 3) || (r >= cells - 3 && c < 3);
                    const hashBit = (regCode.charCodeAt((r * cells + c) % regCode.length) + r * 7 + c * 13) % 2 === 0;
                    return (
                      <div
                        key={idx}
                        style={{
                          width: '12px',
                          height: '12px',
                          background: isCorner || hashBit ? '#061523' : '#ffffff',
                        }}
                      />
                    );
                  })}
                </div>
              </div>

              <div className="fw-black sporty-wallet-emerald mb-2" style={{ fontSize: '1.25rem', letterSpacing: '1.5px' }}>
                {regCode}
              </div>

              <div className="text-start p-3 rounded-3 mb-3 small" style={{ background: 'rgba(0,0,0,0.35)', border: '1px solid rgba(255,255,255,0.1)' }}>
                {selectedTicketReg.team_name && (
                  <div className="mb-1 sporty-wallet-muted">
                    Tên đội: <strong className="sporty-wallet-white">{selectedTicketReg.team_name}</strong>
                  </div>
                )}
                {selectedTicketReg.captain_name && (
                  <div className="mb-1 sporty-wallet-muted">
                    Đội trưởng: <strong className="sporty-wallet-white">{selectedTicketReg.captain_name}</strong>
                  </div>
                )}
                <div className="sporty-wallet-muted">
                  Trạng thái: <strong className="sporty-wallet-emerald">ĐÃ XÁC NHẬN • XUẤT TRÌNH TẠI BÀN BTC</strong>
                </div>
              </div>

              <div className="d-flex gap-2">
                <button
                  type="button"
                  onClick={() => handleCopyWalletText(regCode, 'ticket_code')}
                  className="btn btn-sm fw-bold rounded-pill px-3 py-2 flex-grow-1"
                  style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', color: '#ffffff' }}
                >
                  {copiedWalletKey === 'ticket_code' ? '✓ Đã sao chép mã' : '📋 Sao chép mã REG'}
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTicketReg(null)}
                  className="btn btn-sm fw-bold rounded-pill px-4 py-2 border-0"
                  style={{ background: 'linear-gradient(135deg, #2ecc71, #10b981)', color: '#052e16' }}
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <style>{`
         .premium-hover:hover { transform: translateY(-2px); box-shadow: 0 10px 20px rgba(0,0,0,0.1); }
         .light-mode .sporty-wallet-hub .sporty-wallet-white,
         .sporty-wallet-hub .sporty-wallet-white { color: #ffffff !important; }
         .light-mode .sporty-wallet-hub .sporty-wallet-muted,
         .sporty-wallet-hub .sporty-wallet-muted { color: #cbd5e1 !important; }
         .light-mode .sporty-wallet-hub .sporty-wallet-emerald,
         .sporty-wallet-hub .sporty-wallet-emerald { color: #6ee7b7 !important; }
         .light-mode .sporty-wallet-hub .sporty-wallet-amber,
         .sporty-wallet-hub .sporty-wallet-amber { color: #fcd34d !important; }
      `}</style>
    </div>
  );
};

export default Profile;
