import React, { useState } from 'react';
import {
  Search,
  Check,
  X,
  Trash2,
  Calendar,
  Clock,
  CheckCircle2,
  DollarSign,
  Plus,
  QrCode,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';
import CustomerQRModal from '../CustomerQRModal';

export default function TabBookings({ bookings = [], setBookings, fields = [] }) {
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [fieldFilter, setFieldFilter] = useState('ALL');
  const [qrBooking, setQrBooking] = useState(null);
  const [showWalkInModal, setShowWalkInModal] = useState(false);
  const [walkInForm, setWalkInForm] = useState({
    username: '',
    phone: '',
    field_id: '',
    booking_date: new Date().toISOString().split('T')[0],
    time_slot: '18:00 - 19:00',
    total_price: 200000,
  });

  const updateStatus = async (id, status) => {
    const r = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (r.ok) {
      setBookings(bookings.map((b) => (b.id === id ? { ...b, status } : b)));
    }
  };

  const del = async (id) => {
    if (!window.confirm('Xóa lịch đặt sân này?')) return;
    const r = await fetch(`${API_BASE_URL}/api/admin/bookings/${id}`, { method: 'DELETE' });
    if (r.ok) setBookings(bookings.filter((b) => b.id !== id));
  };

  const handleCreateWalkIn = async (e) => {
    e.preventDefault();
    const chosenField = fields.find((f) => String(f.id) === String(walkInForm.field_id)) || fields[0];
    const startHour = (walkInForm.time_slot || '18:00').split('-')[0].trim();
    const isoDate = `${walkInForm.booking_date}T${startHour}:00`;
    try {
      const r = await fetch(`${API_BASE_URL}/api/bookings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: 1,
          field_id: chosenField?.id || 1,
          booking_date: isoDate,
          time_slot: walkInForm.time_slot,
          total_price: Number(walkInForm.total_price || chosenField?.price_per_hour || 200000),
          CustomerPhone: walkInForm.phone || '0900000000',
          Note: `Khách tại quầy: ${walkInForm.username}`,
        }),
      });
      const d = await r.json().catch(() => ({}));
      const newBk = {
        id: d?.booking?.id || d?.id || Date.now(),
        username: walkInForm.username || 'Khách tại quầy',
        fieldName: chosenField?.name || 'Sân bóng tiêu chuẩn',
        field_id: chosenField?.id || 1,
        booking_date: isoDate,
        total_price: Number(walkInForm.total_price || chosenField?.price_per_hour || 200000),
        status: 'Đã xác nhận',
      };
      setBookings([newBk, ...bookings]);
      setShowWalkInModal(false);
    } catch (err) {
      console.error(err);
    }
  };

  const filtered = bookings.filter((b) => {
    const kw = q.toLowerCase();
    const matchQ =
      !kw ||
      String(b.id).includes(kw) ||
      (b.username || '').toLowerCase().includes(kw) ||
      (b.fieldName || '').toLowerCase().includes(kw) ||
      (b.status || '').toLowerCase().includes(kw);

    const s = (b.status || '').toLowerCase();
    const matchStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'PENDING' && (s.includes('chờ') || s.includes('pending') || s.includes('hold'))) ||
      (statusFilter === 'CONFIRMED' && (s.includes('xác nhận') || s.includes('confirmed') || s.includes('paid'))) ||
      (statusFilter === 'CANCELLED' && (s.includes('huỷ') || s.includes('hủy') || s.includes('cancel')));

    const matchField =
      fieldFilter === 'ALL' ||
      String(b.field_id) === String(fieldFilter) ||
      (b.fieldName || '') === fieldFilter;

    return matchQ && matchStatus && matchField;
  });

  const pendingCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('chờ') || s.includes('pending') || s.includes('hold');
  }).length;

  const confirmedCount = bookings.filter((b) => {
    const s = (b.status || '').toLowerCase();
    return s.includes('xác nhận') || s.includes('confirmed') || s.includes('paid');
  }).length;

  const filteredRevenue = filtered.reduce((acc, b) => {
    const s = (b.status || '').toLowerCase();
    if (s.includes('huỷ') || s.includes('hủy') || s.includes('cancel')) return acc;
    return acc + Number(b.total_price || 0);
  }, 0);

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng đơn đặt sân</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{bookings.length} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Calendar size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đang chờ xác nhận</div>
            <div className="text-amber-400 font-extrabold text-xl mt-0.5">{pendingCount} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <Clock size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Đã duyệt & Thanh toán</div>
            <div className="text-emerald-400 font-extrabold text-xl mt-0.5">{confirmedCount} đơn</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <CheckCircle2 size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Doanh thu theo bộ lọc</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">{filteredRevenue.toLocaleString()}đ</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <DollarSign size={18} />
          </div>
        </div>
      </div>

      {/* Main Content Box */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Filter & Action Bar */}
        <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 mb-4 shrink-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'ALL', label: `Tất cả (${bookings.length})` },
              { id: 'PENDING', label: `Chờ duyệt (${pendingCount})` },
              { id: 'CONFIRMED', label: `Đã xác nhận (${confirmedCount})` },
              { id: 'CANCELLED', label: 'Đã huỷ' },
            ].map((st) => (
              <button
                key={st.id}
                onClick={() => setStatusFilter(st.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-all ${
                  statusFilter === st.id
                    ? 'bg-emerald-500 text-slate-950 shadow'
                    : 'bg-white/5 text-slate-400 hover:text-white hover:bg-white/10'
                }`}
              >
                {st.label}
              </button>
            ))}

            <select
              value={fieldFilter}
              onChange={(e) => setFieldFilter(e.target.value)}
              className="bg-slate-900 border border-white/10 rounded-xl px-3 py-1.5 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">Tất cả sân thể thao</option>
              {fields.map((f) => (
                <option key={f.id} value={f.name}>
                  {f.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-60">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Tìm mã đơn, khách hàng, sân..."
                className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
            <button
              onClick={() => {
                setWalkInForm((prev) => ({
                  ...prev,
                  field_id: fields[0]?.id || '',
                  total_price: fields[0]?.price_per_hour || 200000,
                }));
                setShowWalkInModal(true);
              }}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Đặt sân tại quầy
            </button>
          </div>
        </div>

        {/* Bookings Table */}
        <div className="flex-1 min-h-0 overflow-auto rounded-xl border border-white/[0.07]">
          <table className="w-full text-left border-collapse min-w-[780px]">
            <thead>
              <tr className="text-slate-400 text-[11px] uppercase tracking-wider border-b border-white/10 bg-slate-900/90 sticky top-0 z-10">
                <th className="py-3 px-4 font-semibold">Mã đơn</th>
                <th className="py-3 px-3 font-semibold">Khách hàng</th>
                <th className="py-3 px-3 font-semibold">Sân thể thao</th>
                <th className="py-3 px-3 font-semibold">Thời gian nhận sân</th>
                <th className="py-3 px-3 font-semibold">Tổng tiền</th>
                <th className="py-3 px-3 font-semibold">Trạng thái</th>
                <th className="py-3 px-4 font-semibold text-right">Thao tác vận hành</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-xs">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-500">
                    Không có lịch đặt sân nào khớp với bộ lọc hiện tại.
                  </td>
                </tr>
              ) : (
                filtered.map((b) => {
                  const s = (b.status || '').toLowerCase();
                  const isCancel = s.includes('huỷ') || s.includes('hủy') || s.includes('cancel');
                  const isPend = s.includes('chờ') || s.includes('pending') || s.includes('hold');
                  return (
                    <tr key={b.id} className="hover:bg-white/[0.03] transition-colors">
                      <td className="py-3 px-4 text-slate-400 font-mono font-bold">#{b.id}</td>
                      <td className="py-3 px-3">
                        <div className="text-white font-semibold">{b.username || `Khách hàng #${b.user_id || 1}`}</div>
                        <div className="text-[10px] text-slate-500">Đặt trực tuyến / VietQR</div>
                      </td>
                      <td className="py-3 px-3 text-slate-200 font-medium">{b.fieldName || `Sân #${b.field_id || 1}`}</td>
                      <td className="py-3 px-3 text-slate-300">{new Date(b.booking_date).toLocaleString('vi-VN')}</td>
                      <td className="py-3 px-3 text-emerald-400 font-extrabold">
                        {Number(b.total_price || 0).toLocaleString()}đ
                      </td>
                      <td className="py-3 px-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-md border text-[10px] font-bold ${
                            isCancel
                              ? 'text-rose-300 bg-rose-500/15 border-rose-500/30'
                              : isPend
                              ? 'text-amber-300 bg-amber-500/15 border-amber-500/30'
                              : 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                          }`}
                        >
                          {b.status || 'Đã xác nhận'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => setQrBooking(b)}
                            title="Xem mã QR Check-in của đơn này"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-300 border border-indigo-500/30 text-[11px] font-semibold transition-colors"
                          >
                            <QrCode size={12} /> QR
                          </button>
                          {b.status !== 'Đã xác nhận' && (
                            <button
                              onClick={() => updateStatus(b.id, 'Đã xác nhận')}
                              title="Xác nhận đơn"
                              className="p-1.5 bg-emerald-500/15 hover:bg-emerald-500/30 rounded-lg text-emerald-300 border border-emerald-500/30 transition-colors"
                            >
                              <Check size={13} />
                            </button>
                          )}
                          {b.status !== 'Đã huỷ' && (
                            <button
                              onClick={() => updateStatus(b.id, 'Đã huỷ')}
                              title="Huỷ đơn"
                              className="p-1.5 bg-amber-500/15 hover:bg-amber-500/30 rounded-lg text-amber-300 border border-amber-500/30 transition-colors"
                            >
                              <X size={13} />
                            </button>
                          )}
                          <button
                            onClick={() => del(b.id)}
                            title="Xoá đơn"
                            className="p-1.5 bg-rose-500/15 hover:bg-rose-500/30 rounded-lg text-rose-300 border border-rose-500/30 transition-colors"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Customer QR Modal for Admin Inspection */}
      {qrBooking && <CustomerQRModal booking={qrBooking} onClose={() => setQrBooking(null)} />}

      {/* Walk-in Booking Modal */}
      {showWalkInModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleCreateWalkIn}
            className="bg-[#0f1628] border border-white/15 rounded-2xl max-w-md w-full p-5 shadow-2xl space-y-3 text-xs"
          >
            <div className="flex justify-between items-center pb-2 border-b border-white/10">
              <h3 className="text-white font-bold text-base">Tạo Đơn Đặt Sân Trực Tiếp Tại Quầy</h3>
              <button type="button" onClick={() => setShowWalkInModal(false)} className="text-slate-400 hover:text-white">
                <X size={18} />
              </button>
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Tên khách hàng *</label>
              <input
                required
                value={walkInForm.username}
                onChange={(e) => setWalkInForm({ ...walkInForm, username: e.target.value })}
                placeholder="VD: Anh Minh (Khách đặt tại quầy)"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Số điện thoại liên hệ</label>
              <input
                value={walkInForm.phone}
                onChange={(e) => setWalkInForm({ ...walkInForm, phone: e.target.value })}
                placeholder="0909 888 999"
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Chọn sân thể thao *</label>
              <select
                value={walkInForm.field_id}
                onChange={(e) => {
                  const f = fields.find((x) => String(x.id) === String(e.target.value));
                  setWalkInForm({
                    ...walkInForm,
                    field_id: e.target.value,
                    total_price: f?.price_per_hour || walkInForm.total_price,
                  });
                }}
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              >
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({Number(f.price_per_hour || 0).toLocaleString()}đ/h)
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-slate-300 block mb-1">Ngày nhận sân</label>
                <input
                  type="date"
                  value={walkInForm.booking_date}
                  onChange={(e) => setWalkInForm({ ...walkInForm, booking_date: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Khung giờ</label>
                <select
                  value={walkInForm.time_slot}
                  onChange={(e) => setWalkInForm({ ...walkInForm, time_slot: e.target.value })}
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                >
                  <option>06:00 - 07:00</option>
                  <option>07:00 - 08:00</option>
                  <option>16:00 - 17:00</option>
                  <option>17:00 - 18:00</option>
                  <option>18:00 - 19:00</option>
                  <option>19:00 - 20:00</option>
                  <option>20:00 - 21:00</option>
                </select>
              </div>
            </div>
            <div>
              <label className="text-slate-300 block mb-1">Tổng thanh toán (VNĐ)</label>
              <input
                type="number"
                value={walkInForm.total_price}
                onChange={(e) => setWalkInForm({ ...walkInForm, total_price: Number(e.target.value) })}
                className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-emerald-400 font-bold"
              />
            </div>
            <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowWalkInModal(false)}
                className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
              >
                Huỷ
              </button>
              <button type="submit" className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold">
                Xác nhận đặt sân
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
