import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { io, Socket } from 'socket.io-client';
import {
  Bell,
  Trophy,
  Sparkles,
  Flame,
  CalendarClock,
  Ticket,
  CreditCard,
  Crown,
  Gift,
  Award,
  CheckCheck,
  Inbox,
  ExternalLink,
} from 'lucide-react';
import { API_BASE_URL, SOCKET_URL } from '../utils/apiConfig';

export interface UserNotificationItem {
  id: number;
  user_id?: number;
  notification_type?: string;
  notificationType?: string;
  title: string;
  message: string;
  action_url?: string | null;
  actionUrl?: string | null;
  metadata_json?: string | null;
  is_read?: boolean | number;
  isRead?: boolean | number;
  read_at?: string | null;
  created_at?: string;
  createdAt?: string;
}

export interface NotificationBellProps {
  user?: Record<string, any> | null;
}

function getAuthToken(): string {
  try {
    return (localStorage.getItem('token') || '').trim();
  } catch {
    return '';
  }
}

function isItemRead(item: UserNotificationItem): boolean {
  return Boolean(item.is_read ?? item.isRead);
}

function formatRelativeTimeVN(raw?: string | null): string {
  if (!raw) return 'Vừa xong';
  const ms = new Date(raw).getTime();
  if (Number.isNaN(ms)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Vừa xong';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} phút trước`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} giờ trước`;
  if (diffSec < 7 * 86400) return `${Math.floor(diffSec / 86400)} ngày trước`;
  return new Date(ms).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

function getNotificationIconMeta(rawType?: string): {
  icon: React.ReactNode;
  bg: string;
  border: string;
  label: string;
} {
  const type = String(rawType || '').trim().toUpperCase();
  switch (type) {
    case 'NEW_TOURNAMENT_SPORT':
      return {
        icon: <Trophy size={15} color="#fbbf24" />,
        bg: 'rgba(245, 158, 11, 0.18)',
        border: 'rgba(251, 191, 36, 0.45)',
        label: 'Giải đấu mới',
      };
    case 'TOURNAMENT_OPENED':
      return {
        icon: <Sparkles size={15} color="#34d399" />,
        bg: 'rgba(16, 185, 129, 0.18)',
        border: 'rgba(52, 211, 153, 0.45)',
        label: 'Mở đăng ký',
      };
    case 'LOW_SLOTS_FOMO':
      return {
        icon: <Flame size={15} color="#fb7185" />,
        bg: 'rgba(244, 63, 94, 0.2)',
        border: 'rgba(251, 113, 133, 0.5)',
        label: 'Sắp hết suất',
      };
    case 'MATCH_REMINDER_24H':
      return {
        icon: <CalendarClock size={15} color="#38bdf8" />,
        bg: 'rgba(56, 189, 248, 0.18)',
        border: 'rgba(56, 189, 248, 0.45)',
        label: 'Nhắc lịch 24h',
      };
    case 'VOUCHER_GRANTED':
      return {
        icon: <Ticket size={15} color="#34d399" />,
        bg: 'rgba(16, 185, 129, 0.18)',
        border: 'rgba(52, 211, 153, 0.45)',
        label: 'Voucher mới',
      };
    case 'COURT_CREDIT_105':
      return {
        icon: <CreditCard size={15} color="#22d3ee" />,
        bg: 'rgba(6, 182, 212, 0.2)',
        border: 'rgba(34, 211, 238, 0.5)',
        label: 'Tín dụng 105%',
      };
    case 'LOYALTY_TIER_UP':
      return {
        icon: <Crown size={15} color="#facc15" />,
        bg: 'rgba(234, 179, 8, 0.22)',
        border: 'rgba(250, 204, 21, 0.55)',
        label: 'Thăng hạng VIP',
      };
    case 'REFERRAL_REWARD':
      return {
        icon: <Gift size={15} color="#f472b6" />,
        bg: 'rgba(236, 72, 153, 0.2)',
        border: 'rgba(244, 114, 182, 0.5)',
        label: 'Thưởng giới thiệu',
      };
    case 'CHALLENGE_COMPLETED':
      return {
        icon: <Award size={15} color="#fbbf24" />,
        bg: 'rgba(245, 158, 11, 0.2)',
        border: 'rgba(251, 191, 36, 0.5)',
        label: 'Thử thách 5/5',
      };
    default:
      return {
        icon: <Bell size={15} color="#6ee7b7" />,
        bg: 'rgba(16, 185, 129, 0.15)',
        border: 'rgba(52, 211, 153, 0.35)',
        label: 'Thông báo',
      };
  }
}

const NotificationBell: React.FC<NotificationBellProps> = ({ user }) => {
  const navigate = useNavigate();

  const [isOpen, setIsOpen] = useState<boolean>(false);
  const [filterTab, setFilterTab] = useState<'all' | 'unread'>('all');
  const [items, setItems] = useState<UserNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [markingAll, setMarkingAll] = useState<boolean>(false);
  const [shaking, setShaking] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const shakeTimerRef = useRef<number | null>(null);
  const filterTabRef = useRef<'all' | 'unread'>(filterTab);
  filterTabRef.current = filterTab;

  const userId = user?.id ?? user?.user_id ?? null;

  const triggerBellShake = useCallback(() => {
    setShaking(true);
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    shakeTimerRef.current = window.setTimeout(() => {
      setShaking(false);
    }, 800);
  }, []);

  const fetchNotifications = useCallback(
    async (tab: 'all' | 'unread' = filterTabRef.current, silent = false) => {
      const token = getAuthToken();
      if (!token || !userId) return;
      if (!silent) setLoading(true);
      try {
        const res = await axios.get(`${API_BASE_URL}/api/notifications`, {
          params: { filter: tab, page: 1, limit: 20 },
          headers: { Authorization: `Bearer ${token}` },
        });
        const list: UserNotificationItem[] = Array.isArray(res.data?.data)
          ? res.data.data
          : Array.isArray(res.data?.notifications)
          ? res.data.notifications
          : [];
        setItems(list);
        const rawUnread = res.data?.unread_count ?? res.data?.unreadCount;
        if (typeof rawUnread === 'number' && Number.isFinite(rawUnread)) {
          setUnreadCount(Math.max(0, rawUnread));
        } else {
          setUnreadCount(list.filter((n) => !isItemRead(n)).length);
        }
      } catch {
        // Silent fail so navbar stays smooth even if service restarts
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [userId]
  );

  // Initial fetch when logged in
  useEffect(() => {
    if (!userId) {
      setItems([]);
      setUnreadCount(0);
      setIsOpen(false);
      return;
    }
    fetchNotifications('all', true);
  }, [userId, fetchNotifications]);

  // Refetch when dropdown opens or tab changes
  useEffect(() => {
    if (isOpen && userId) {
      fetchNotifications(filterTab, false);
    }
  }, [isOpen, filterTab, userId, fetchNotifications]);

  // Real-time authenticated Socket.io connection for `notification:new` & `notification:unread_count`
  useEffect(() => {
    const token = getAuthToken();
    if (!token || !userId) return;

    const socket: Socket = io(SOCKET_URL || undefined, {
      path: '/socket.io',
      transports: ['websocket', 'polling'],
      auth: { token },
      query: { token },
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: 2000,
    });

    socket.on('connect', () => {
      const favRaw = user?.favorite_sports || user?.favoriteSports || '';
      const sports = Array.isArray(favRaw)
        ? favRaw
        : String(favRaw)
            .split(/[,;|]/)
            .map((s) => s.trim())
            .filter(Boolean);
      socket.emit('notifications:subscribe', {
        userId: Number(userId),
        token,
        favoriteSports: sports,
      });
    });

    socket.on('notification:new', (payload: any) => {
      const notif: UserNotificationItem | null =
        payload?.notification && typeof payload.notification === 'object'
          ? payload.notification
          : payload?.id || payload?.title
          ? payload
          : null;

      if (notif) {
        setItems((prev) => {
          const exists = notif.id && prev.some((p) => p.id === notif.id);
          if (exists) return prev;
          return [notif, ...prev].slice(0, 30);
        });
      }

      const nextUnread = payload?.unread_count ?? payload?.unreadCount;
      if (typeof nextUnread === 'number' && Number.isFinite(nextUnread)) {
        setUnreadCount(Math.max(0, nextUnread));
      } else {
        setUnreadCount((prev) => prev + 1);
      }

      triggerBellShake();
    });

    socket.on('notification:unread_count', (payload: any) => {
      const count =
        typeof payload === 'number'
          ? payload
          : payload?.unread_count ?? payload?.unreadCount ?? payload?.count;
      if (typeof count === 'number' && Number.isFinite(count)) {
        setUnreadCount(Math.max(0, count));
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [userId, user?.favorite_sports, user?.favoriteSports, triggerBellShake]);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);

  if (!userId) return null;

  const handleMarkAllRead = async () => {
    const token = getAuthToken();
    if (!token || markingAll) return;
    setMarkingAll(true);
    try {
      await axios.post(
        `${API_BASE_URL}/api/notifications/read-all`,
        {},
        { headers: { Authorization: `Bearer ${token}` } }
      );
      setUnreadCount(0);
      setItems((prev) =>
        filterTab === 'unread'
          ? []
          : prev.map((it) => ({ ...it, is_read: true, isRead: true }))
      );
    } catch {
      // ignore error
    } finally {
      setMarkingAll(false);
    }
  };

  const handleClickItem = async (item: UserNotificationItem) => {
    const token = getAuthToken();
    const alreadyRead = isItemRead(item);

    if (!alreadyRead && token && item.id) {
      setUnreadCount((prev) => Math.max(0, prev - 1));
      setItems((prev) =>
        filterTab === 'unread'
          ? prev.filter((x) => x.id !== item.id)
          : prev.map((x) => (x.id === item.id ? { ...x, is_read: true, isRead: true } : x))
      );
      axios
        .patch(
          `${API_BASE_URL}/api/notifications/${item.id}/read`,
          {},
          { headers: { Authorization: `Bearer ${token}` } }
        )
        .catch(() => {});
    }

    setIsOpen(false);
    const targetUrl = String(item.action_url || item.actionUrl || '').trim();
    if (targetUrl) {
      if (/^https?:\/\//i.test(targetUrl)) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
      } else if (targetUrl.startsWith('/')) {
        navigate(targetUrl);
      }
    }
  };

  return (
    <div ref={containerRef} className="position-relative sporty-notif-root">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-label="Thông báo của bạn"
        title="Thông báo của bạn"
        className={`btn btn-sm rounded-circle position-relative d-flex align-items-center justify-content-center p-0 ${
          shaking ? 'sporty-bell-shake' : ''
        }`}
        style={{
          width: '36px',
          height: '36px',
          background: isOpen ? 'rgba(16, 185, 129, 0.24)' : 'rgba(0, 0, 0, 0.42)',
          border: isOpen
            ? '1px solid rgba(52, 211, 153, 0.65)'
            : '1px solid rgba(255, 255, 255, 0.16)',
          backdropFilter: 'blur(10px)',
          color: '#ffffff',
          cursor: 'pointer',
          transition: 'all 0.2s ease',
        }}
      >
        <Bell size={17} color={unreadCount > 0 ? '#6ee7b7' : '#e2e8f0'} />
        {unreadCount > 0 && (
          <span
            className="position-absolute d-flex align-items-center justify-content-center rounded-pill sporty-notif-badge"
            style={{
              top: '-4px',
              right: '-4px',
              minWidth: '18px',
              height: '18px',
              padding: '0 5px',
              background: 'linear-gradient(135deg, #f43f5e, #ef4444)',
              border: '1.5px solid #0b131e',
              fontSize: '0.65rem',
              fontWeight: 900,
              color: '#ffffff',
              lineHeight: 1,
            }}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          className="position-absolute end-0 mt-2 rounded-4 shadow-lg overflow-hidden sporty-notif-dropdown"
          style={{
            width: 'min(390px, calc(100vw - 24px))',
            background: 'rgba(11, 19, 30, 0.97)',
            border: '1px solid rgba(52, 211, 153, 0.35)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.65)',
            zIndex: 1150,
          }}
        >
          {/* Header */}
          <div
            className="px-3.5 py-3 d-flex align-items-center justify-content-between gap-2"
            style={{ borderBottom: '1px solid rgba(255,255,255,0.09)' }}
          >
            <div className="d-flex align-items-center gap-2">
              <Bell size={15} color="#34d399" />
              <span className="fw-bold sporty-notif-white" style={{ fontSize: '0.92rem' }}>
                Thông báo
              </span>
              {unreadCount > 0 && (
                <span
                  className="rounded-pill px-2 py-0.5 sporty-notif-emerald"
                  style={{
                    background: 'rgba(16, 185, 129, 0.18)',
                    border: '1px solid rgba(52, 211, 153, 0.4)',
                    fontSize: '0.7rem',
                    fontWeight: 800,
                  }}
                >
                  {unreadCount} mới
                </span>
              )}
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                disabled={markingAll}
                className="btn btn-sm p-0 border-0 bg-transparent d-inline-flex align-items-center gap-1 sporty-notif-emerald"
                style={{ fontSize: '0.73rem', fontWeight: 700, cursor: 'pointer' }}
              >
                <CheckCheck size={13} />
                <span className="sporty-notif-emerald">
                  {markingAll ? 'Đang cập nhật...' : 'Đánh dấu đã đọc tất cả'}
                </span>
              </button>
            )}
          </div>

          {/* Filter Tabs: Tất cả / Chưa đọc */}
          <div
            className="px-3 py-2 d-flex align-items-center gap-2"
            style={{ borderBottom: '1px solid rgba(255,255,255,0.07)' }}
          >
            <button
              type="button"
              onClick={() => setFilterTab('all')}
              className="btn btn-sm rounded-pill px-3 py-1 border-0 fw-bold"
              style={{
                fontSize: '0.75rem',
                background:
                  filterTab === 'all' ? 'rgba(16, 185, 129, 0.24)' : 'rgba(255,255,255,0.05)',
                color: filterTab === 'all' ? '#6ee7b7' : '#cbd5e1',
              }}
            >
              <span className={filterTab === 'all' ? 'sporty-notif-emerald' : 'sporty-notif-muted'}>
                Tất cả
              </span>
            </button>
            <button
              type="button"
              onClick={() => setFilterTab('unread')}
              className="btn btn-sm rounded-pill px-3 py-1 border-0 fw-bold"
              style={{
                fontSize: '0.75rem',
                background:
                  filterTab === 'unread' ? 'rgba(16, 185, 129, 0.24)' : 'rgba(255,255,255,0.05)',
                color: filterTab === 'unread' ? '#6ee7b7' : '#cbd5e1',
              }}
            >
              <span className={filterTab === 'unread' ? 'sporty-notif-emerald' : 'sporty-notif-muted'}>
                Chưa đọc {unreadCount > 0 ? `(${unreadCount})` : ''}
              </span>
            </button>
          </div>

          {/* Notification Items List */}
          <div style={{ maxHeight: '380px', overflowY: 'auto' }}>
            {loading ? (
              <div className="py-5 text-center sporty-notif-muted" style={{ fontSize: '0.8rem' }}>
                Đang tải thông báo...
              </div>
            ) : items.length === 0 ? (
              <div className="py-5 px-4 text-center">
                <Inbox size={28} color="#64748b" className="mx-auto mb-2" />
                <div className="fw-bold sporty-notif-white" style={{ fontSize: '0.84rem' }}>
                  {filterTab === 'unread' ? 'Bạn đã đọc hết tất cả thông báo!' : 'Chưa có thông báo nào'}
                </div>
                <div className="sporty-notif-muted mt-1" style={{ fontSize: '0.74rem' }}>
                  Giải đấu mới, voucher cá nhân và thăng hạng VIP sẽ hiện ngay tại đây.
                </div>
              </div>
            ) : (
              items.map((item) => {
                const read = isItemRead(item);
                const meta = getNotificationIconMeta(
                  item.notification_type || item.notificationType
                );
                const actionUrl = String(item.action_url || item.actionUrl || '').trim();
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleClickItem(item)}
                    className="w-100 text-start border-0 d-flex align-items-start gap-2.5 px-3.5 py-3 sporty-notif-item"
                    style={{
                      background: read ? 'transparent' : 'rgba(16, 185, 129, 0.08)',
                      borderBottom: '1px solid rgba(255,255,255,0.06)',
                      cursor: 'pointer',
                      transition: 'background 0.15s ease',
                    }}
                  >
                    <div
                      className="rounded-3 d-flex align-items-center justify-content-center shrink-0 mt-0.5"
                      style={{
                        width: '34px',
                        height: '34px',
                        background: meta.bg,
                        border: `1px solid ${meta.border}`,
                      }}
                    >
                      {meta.icon}
                    </div>

                    <div className="flex-grow-1" style={{ minWidth: 0 }}>
                      <div className="d-flex align-items-center justify-content-between gap-2 mb-0.5">
                        <span
                          className="sporty-notif-emerald"
                          style={{ fontSize: '0.67rem', fontWeight: 800, textTransform: 'uppercase' }}
                        >
                          {meta.label}
                        </span>
                        <span className="sporty-notif-muted" style={{ fontSize: '0.67rem' }}>
                          {formatRelativeTimeVN(item.created_at || item.createdAt)}
                        </span>
                      </div>

                      <div
                        className="fw-bold sporty-notif-white mb-0.5"
                        style={{ fontSize: '0.82rem', lineHeight: 1.3 }}
                      >
                        {item.title}
                      </div>

                      <div
                        className="sporty-notif-muted"
                        style={{
                          fontSize: '0.75rem',
                          lineHeight: 1.4,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {item.message}
                      </div>

                      {actionUrl && (
                        <div
                          className="mt-1 d-inline-flex align-items-center gap-1 sporty-notif-emerald"
                          style={{ fontSize: '0.7rem', fontWeight: 700 }}
                        >
                          <span>Xem chi tiết</span>
                          <ExternalLink size={10} />
                        </div>
                      )}
                    </div>

                    {!read && (
                      <span
                        className="rounded-circle shrink-0 mt-2"
                        style={{
                          width: '8px',
                          height: '8px',
                          background: '#10b981',
                          boxShadow: '0 0 8px rgba(16, 185, 129, 0.8)',
                        }}
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}

      <style>{`
        @keyframes sportyBellShake {
          0%, 100% { transform: rotate(0deg); }
          15% { transform: rotate(14deg); }
          30% { transform: rotate(-12deg); }
          45% { transform: rotate(10deg); }
          60% { transform: rotate(-8deg); }
          75% { transform: rotate(4deg); }
        }
        .sporty-bell-shake {
          animation: sportyBellShake 0.7s ease-in-out;
        }
        .sporty-notif-item:hover {
          background: rgba(255, 255, 255, 0.06) !important;
        }
        .light-mode .sporty-notif-root .sporty-notif-white,
        .sporty-notif-root .sporty-notif-white { color: #ffffff !important; }
        .light-mode .sporty-notif-root .sporty-notif-muted,
        .sporty-notif-root .sporty-notif-muted { color: #cbd5e1 !important; }
        .light-mode .sporty-notif-root .sporty-notif-emerald,
        .sporty-notif-root .sporty-notif-emerald { color: #6ee7b7 !important; }
        .light-mode .sporty-notif-root .sporty-notif-badge,
        .sporty-notif-root .sporty-notif-badge { color: #ffffff !important; }
      `}</style>
    </div>
  );
};

export default NotificationBell;
