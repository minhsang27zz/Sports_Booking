import React, { useState } from 'react';
import {
  MapPin,
  Phone,
  Edit2,
  Trash2,
  Plus,
  X,
  Navigation,
  Search,
  Store,
  Layers,
  ExternalLink,
  DollarSign,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

export default function TabBranches({ branches = [], setBranches, fields = [], bookings = [] }) {
  const [modal, setModal] = useState(false);
  const [editItem, setEditItem] = useState(null);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState({ name: '', address: '', phone: '', lat: '', lng: '' });
  const [loadingGeo, setLoadingGeo] = useState(false);

  const openAdd = () => {
    setEditItem(null);
    setForm({ name: '', address: '', phone: '', lat: '', lng: '' });
    setModal(true);
  };
  const openEdit = (b) => {
    setEditItem(b);
    setForm({
      name: b.name || '',
      address: b.address || '',
      phone: b.phone || '',
      lat: b.lat || '',
      lng: b.lng || '',
    });
    setModal(true);
  };

  const fetchCoordinates = async () => {
    if (!form.address) return alert('Vui lòng nhập địa chỉ trước khi lấy tọa độ!');
    setLoadingGeo(true);
    try {
      const r = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(form.address)}`
      );
      const d = await r.json();
      if (d && d.length > 0) {
        setForm((prev) => ({
          ...prev,
          lat: parseFloat(d[0].lat).toFixed(6),
          lng: parseFloat(d[0].lon).toFixed(6),
        }));
      } else {
        alert('Không tìm thấy tọa độ cho địa chỉ này. Vui lòng nhập gọn hơn (VD: Quận 1, TP.HCM).');
      }
    } catch {
      alert('Lỗi khi tra cứu tọa độ tự động!');
    } finally {
      setLoadingGeo(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    const url = editItem
      ? `${API_BASE_URL}/api/admin/branches/${editItem.id}`
      : `${API_BASE_URL}/api/admin/branches`;
    const r = await fetch(url, {
      method: editItem ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...form,
        lat: form.lat ? parseFloat(form.lat) : null,
        lng: form.lng ? parseFloat(form.lng) : null,
      }),
    });
    if (r.ok) {
      const d = await r.json();
      if (editItem) {
        setBranches(branches.map((b) => (b.id === editItem.id ? { ...b, ...form } : b)));
      } else {
        setBranches([...branches, d.branch || { id: Date.now(), ...form }]);
      }
      setModal(false);
    } else {
      const err = await r.json().catch(() => ({}));
      alert(err.error || err.message || 'Có lỗi xảy ra!');
    }
  };

  const del = async (id) => {
    if (!window.confirm('Bạn có chắc muốn xóa chi nhánh này?')) return;
    const r = await fetch(`${API_BASE_URL}/api/admin/branches/${id}`, { method: 'DELETE' });
    if (r.ok) {
      setBranches(branches.filter((b) => b.id !== id));
    } else {
      const err = await r.json().catch(() => ({}));
      alert(err.error || err.message || 'Không thể xóa!');
    }
  };

  const filtered = branches.filter((b) => {
    const q = search.toLowerCase();
    return (
      !q ||
      (b.name || '').toLowerCase().includes(q) ||
      (b.address || '').toLowerCase().includes(q) ||
      (b.phone || '').toLowerCase().includes(q)
    );
  });

  const gpsCount = branches.filter((b) => b.lat && b.lng).length;
  const totalRevenue = bookings.reduce((s, b) => s + Number(b.total_price || 0), 0);

  return (
    <div className="flex-1 flex flex-col gap-4 min-h-0 overflow-hidden">
      {/* 4 KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng số chi nhánh</div>
            <div className="text-white font-extrabold text-xl mt-0.5">{branches.length} cơ sở</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <Store size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng số sân trực thuộc</div>
            <div className="text-blue-400 font-extrabold text-xl mt-0.5">{fields.length} sân</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center text-blue-400">
            <Layers size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Định vị GPS Haversine</div>
            <div className="text-purple-400 font-extrabold text-xl mt-0.5">
              {gpsCount}/{branches.length}
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-purple-500/15 border border-purple-500/30 flex items-center justify-center text-purple-400">
            <MapPin size={18} />
          </div>
        </div>
        <div className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-3.5 flex items-center justify-between">
          <div>
            <div className="text-slate-400 text-[11px]">Tổng doanh thu toàn chuỗi</div>
            <div className="text-amber-400 font-extrabold text-xl mt-0.5">{totalRevenue.toLocaleString()}đ</div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <DollarSign size={18} />
          </div>
        </div>
      </div>

      {/* Main Content Box */}
      <div className="flex-1 min-h-0 bg-[#0d1322]/90 backdrop-blur-xl border border-white/10 rounded-2xl p-4 flex flex-col">
        {/* Top Action & Search Bar */}
        <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 mb-4 shrink-0">
          <div>
            <h2 className="text-white font-bold text-base">Hệ thống Chi nhánh Cơ sở Thể thao</h2>
            <p className="text-slate-400 text-xs">
              Quản lý địa điểm, hotline và tọa độ GPS phục vụ tìm kiếm bán kính gần nhất & ghép đội Haversine
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative flex-1 sm:w-64">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm tên chi nhánh, địa chỉ..."
                className="w-full bg-slate-900/90 border border-white/10 rounded-xl pl-8 pr-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
              />
            </div>
            <button
              onClick={openAdd}
              className="flex items-center gap-1.5 bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-slate-950 font-bold text-xs px-3.5 py-2 rounded-xl shadow-lg shadow-emerald-500/20 shrink-0 transition-all"
            >
              <Plus size={14} /> Thêm chi nhánh
            </button>
          </div>
        </div>

        {/* Cards Grid */}
        <div className="flex-1 min-h-0 overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 content-start pr-1">
          {filtered.map((b, idx) => {
            const branchFields = fields.filter((f) => Number(f.branch_id) === Number(b.id));
            return (
              <div
                key={b.id}
                className="bg-slate-900/75 border border-white/10 hover:border-emerald-500/40 rounded-2xl p-4 flex flex-col justify-between gap-3 transition-all group shadow-md"
              >
                <div>
                  <div className="flex justify-between items-start gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 font-bold text-xs shrink-0">
                        #{idx + 1}
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-white font-bold text-sm truncate">{b.name}</h3>
                        <span className="inline-block text-[10px] text-emerald-400 font-semibold">
                          🏟️ {branchFields.length} sân thể thao trực thuộc
                        </span>
                      </div>
                    </div>
                    <div className="flex gap-1 shrink-0">
                      <button
                        onClick={() => openEdit(b)}
                        title="Chỉnh sửa chi nhánh"
                        className="p-1.5 bg-white/5 hover:bg-blue-500/20 rounded-lg text-blue-400 border border-white/10 transition-colors"
                      >
                        <Edit2 size={13} />
                      </button>
                      <button
                        onClick={() => del(b.id)}
                        title="Xoá chi nhánh"
                        className="p-1.5 bg-white/5 hover:bg-rose-500/20 rounded-lg text-rose-400 border border-white/10 transition-colors"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 space-y-1.5 text-xs text-slate-300">
                    <div className="flex items-start gap-2">
                      <MapPin size={13} className="text-emerald-400 shrink-0 mt-0.5" />
                      <span className="line-clamp-2">{b.address || 'Chưa cập nhật địa chỉ'}</span>
                    </div>
                    {b.phone && (
                      <div className="flex items-center gap-2 text-slate-400">
                        <Phone size={13} className="text-blue-400 shrink-0" />
                        <span>Hotline: {b.phone}</span>
                      </div>
                    )}
                  </div>
                </div>

                <div className="pt-2.5 border-t border-white/[0.07] flex items-center justify-between text-[11px]">
                  {b.lat && b.lng ? (
                    <>
                      <span className="text-slate-400 font-mono">
                        📍 {Number(b.lat).toFixed(4)}, {Number(b.lng).toFixed(4)}
                      </span>
                      <a
                        href={`https://www.google.com/maps?q=${b.lat},${b.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-semibold"
                      >
                        Bản đồ <ExternalLink size={11} />
                      </a>
                    </>
                  ) : (
                    <span className="text-amber-400/80 text-[10px]">⚠️ Chưa cấu hình tọa độ GPS</span>
                  )}
                </div>
              </div>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full py-12 text-center text-slate-500 text-sm">
              Không tìm thấy chi nhánh nào phù hợp.
            </div>
          )}
        </div>
      </div>

      {/* Modal Add / Edit Branch */}
      {modal && (
        <div className="fixed inset-0 bg-black/75 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0f1628] border border-white/15 rounded-2xl w-full max-w-md p-5 relative shadow-2xl">
            <button
              onClick={() => setModal(false)}
              className="absolute top-4 right-4 text-slate-400 hover:text-white"
            >
              <X size={18} />
            </button>
            <h3 className="text-white font-bold text-base mb-4">
              {editItem ? 'Cập nhật Chi nhánh' : 'Thêm Chi nhánh Mới'}
            </h3>
            <form onSubmit={save} className="flex flex-col gap-3 text-xs">
              <div>
                <label className="text-slate-300 block mb-1">Tên chi nhánh *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="VD: SPORTY Quận 1"
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Địa chỉ chi tiết *</label>
                <div className="flex gap-2">
                  <input
                    required
                    value={form.address}
                    onChange={(e) => setForm({ ...form, address: e.target.value })}
                    placeholder="VD: 123 Nguyễn Huệ, Quận 1, TP.HCM"
                    className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={fetchCoordinates}
                    disabled={loadingGeo}
                    className="bg-blue-500/20 text-blue-300 border border-blue-500/30 px-3 rounded-xl text-xs font-semibold flex items-center gap-1 hover:bg-blue-500/30 shrink-0"
                  >
                    <Navigation size={12} /> {loadingGeo ? 'Đang dò...' : 'Lấy GPS'}
                  </button>
                </div>
              </div>
              <div>
                <label className="text-slate-300 block mb-1">Số điện thoại liên hệ</label>
                <input
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  placeholder="0909 123 456"
                  className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="text-slate-400 text-[11px] block mb-1">Vĩ độ (Latitude)</label>
                  <input
                    type="number"
                    step="any"
                    value={form.lat}
                    onChange={(e) => setForm({ ...form, lat: e.target.value })}
                    placeholder="10.7769"
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-slate-400 text-[11px] block mb-1">Kinh độ (Longitude)</label>
                  <input
                    type="number"
                    step="any"
                    value={form.lng}
                    onChange={(e) => setForm({ ...form, lng: e.target.value })}
                    placeholder="106.7009"
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
              </div>
              <div className="pt-3 border-t border-white/10 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModal(false)}
                  className="px-4 py-2 rounded-xl bg-white/5 text-slate-300"
                >
                  Huỷ
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-emerald-500 text-slate-950 font-bold hover:bg-emerald-400 transition-colors"
                >
                  Lưu thông tin
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
