import React, { useState, useEffect } from 'react';
import { X, User, Phone, Mail, Shield, Save, Pencil } from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const ROLE_LABEL = { 1: '🌟 Admin', 2: '⚡ Staff', 3: '⭐ Member' };
const ROLE_COLOR = { 1: '#3399ff', 2: '#8b5cf6', 3: '#2ecc71' };

export default function ProfileModal({ onClose }) {
  const [user, setUser] = useState(null);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({ name: '', phone: '', email: '' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    try {
      const u = JSON.parse(localStorage.getItem('user') || '{}');
      setUser(u);
      setForm({ name: u.name || '', phone: u.phone || '', email: u.email || '' });
    } catch { onClose(); }
  }, []);

  const handleSave = async () => {
    if (!form.name.trim()) { setMsg('Tên không được để trống!'); return; }
    setSaving(true); setMsg('');
    try {
      const res = await fetch(`${API_BASE_URL}/api/auth/profile`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: user.id, name: form.name, phone: form.phone, email: form.email }),
      });
      const d = await res.json();
      if (d.success) {
        const updated = { ...user, ...d.user };
        localStorage.setItem('user', JSON.stringify(updated));
        setUser(updated);
        setEditing(false);
        setMsg('✅ Cập nhật thành công!');
        setTimeout(() => setMsg(''), 3000);
      } else {
        setMsg(d.message || 'Có lỗi xảy ra!');
      }
    } catch { setMsg('Lỗi kết nối server!'); }
    setSaving(false);
  };

  if (!user) return null;

  const initial = (user.name || user.username || 'A')[0].toUpperCase();
  const completion = [user.name, user.username, user.phone, user.email].filter(Boolean).length * 25;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-[#0f1523] border border-white/15 rounded-2xl shadow-2xl w-full max-w-[480px] max-h-[90vh] overflow-y-auto touch-scroll">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <h3 className="text-white font-bold text-base flex items-center gap-2">
            <User size={16} className="text-[#2ecc71]" /> Hồ sơ cá nhân
          </h3>
          <button onClick={onClose} className="text-gray-400 hover:text-white transition-colors p-1 rounded-lg hover:bg-white/5">
            <X size={16} />
          </button>
        </div>

        {/* Avatar + name */}
        <div className="flex flex-col items-center pt-6 pb-4 px-6">
          <div className="w-20 h-20 rounded-full flex items-center justify-center text-3xl font-black text-white mb-3 shadow-lg"
            style={{ background: 'linear-gradient(135deg, #2ecc71, #1abc9c)', boxShadow: '0 0 24px rgba(46,204,113,0.4)' }}>
            {initial}
          </div>
          <p className="text-white font-bold text-lg leading-tight">{user.name || user.username}</p>
          <span className="text-[11px] font-bold px-3 py-1 rounded-full mt-1"
            style={{ background: `${ROLE_COLOR[user.role_id]}20`, color: ROLE_COLOR[user.role_id], border: `1px solid ${ROLE_COLOR[user.role_id]}40` }}>
            {ROLE_LABEL[user.role_id] || 'User'}
          </span>

          {/* Progress */}
          <div className="w-full mt-4 bg-white/5 rounded-full h-1.5 overflow-hidden">
            <div className="h-full rounded-full bg-[#2ecc71] transition-all duration-500"
              style={{ width: `${completion}%`, boxShadow: '0 0 8px rgba(46,204,113,0.6)' }} />
          </div>
          <p className="text-gray-500 text-[10px] mt-1">Hồ sơ hoàn thành {completion}%</p>
        </div>

        {/* Info */}
        <div className="px-6 pb-4 flex flex-col gap-3">
          {msg && (
            <p className={`text-xs px-3 py-2 rounded-lg border ${msg.includes('✅') ? 'text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20' : 'text-rose-400 bg-rose-400/10 border-rose-400/20'}`}>
              {msg}
            </p>
          )}

          {/* Username (read-only) */}
          <div className="bg-white/5 border border-white/10 rounded-xl p-3">
            <p className="text-gray-500 text-[10px] mb-1 font-semibold uppercase tracking-wide">Tên tài khoản</p>
            <p className="text-white text-sm font-medium">@{user.username}</p>
          </div>

          {/* Editable fields */}
          {[
            { key: 'name', label: 'Họ tên', icon: User, placeholder: 'Nguyễn Văn A' },
            { key: 'phone', label: 'Số điện thoại', icon: Phone, placeholder: '090xxxxxxx' },
            { key: 'email', label: 'Email', icon: Mail, placeholder: 'email@example.com', type: 'email' },
          ].map(({ key, label, icon: Icon, placeholder, type }) => (
            <div key={key} className="bg-white/5 border border-white/10 rounded-xl p-3">
              <p className="text-gray-500 text-[10px] mb-1.5 font-semibold uppercase tracking-wide flex items-center gap-1">
                <Icon size={10} /> {label}
              </p>
              {editing ? (
                <input
                  type={type || 'text'}
                  value={form[key]}
                  onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))}
                  placeholder={placeholder}
                  className="w-full bg-transparent text-white text-sm outline-none placeholder-gray-600 border-b border-white/15 pb-1 focus:border-[#2ecc71]/60 transition-colors"
                />
              ) : (
                <p className="text-white text-sm font-medium">
                  {user[key] || <span className="text-gray-600 italic text-xs">Chưa cập nhật</span>}
                </p>
              )}
            </div>
          ))}

          {/* Role info */}
          <div className="bg-white/5 border border-white/10 rounded-xl p-3">
            <p className="text-gray-500 text-[10px] mb-1 font-semibold uppercase tracking-wide flex items-center gap-1">
              <Shield size={10} /> Vai trò
            </p>
            <p className="text-white text-sm font-medium">{ROLE_LABEL[user.role_id] || 'User'}</p>
          </div>
        </div>

        {/* Footer actions */}
        <div className="flex gap-3 px-6 py-4 border-t border-white/10">
          {!editing ? (
            <button onClick={() => setEditing(true)}
              className="flex-1 flex items-center justify-center gap-2 bg-[#2ecc71]/10 hover:bg-[#2ecc71]/20 border border-[#2ecc71]/30 text-[#2ecc71] text-sm font-semibold py-2.5 rounded-xl transition-colors">
              <Pencil size={14} /> Chỉnh sửa
            </button>
          ) : (
            <>
              <button onClick={() => { setEditing(false); setMsg(''); }}
                className="flex-1 py-2.5 text-sm border border-white/10 rounded-xl text-gray-400 hover:text-white transition-colors">
                Huỷ
              </button>
              <button onClick={handleSave} disabled={saving}
                className="flex-1 flex items-center justify-center gap-2 bg-[#2ecc71] text-black font-bold text-sm py-2.5 rounded-xl hover:bg-[#27ae60] disabled:opacity-50 transition-colors">
                <Save size={14} /> {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
