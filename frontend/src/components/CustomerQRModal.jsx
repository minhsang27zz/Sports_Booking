import React, { useState, useEffect } from 'react';
import { QrCode, X, Clock, MapPin, CheckCircle, Shield, Download } from 'lucide-react';
import { API_BASE_URL } from '../utils/apiConfig';

export default function CustomerQRModal({ booking, onClose }) {
  const [qrToken, setQrToken] = useState(booking?.qr_token || `QR_CHECKIN_${booking?.id || 101}_${Date.now()}`);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (booking?.id) {
      const fetchQR = async () => {
        setLoading(true);
        try {
          const res = await fetch(`${API_BASE_URL}/api/bookings/${booking.id}/checkin-qr`);
          if (res.ok) {
            const data = await res.json();
            if (data.qr_token) setQrToken(data.qr_token);
          }
        } catch (e) {
          console.error(e);
        } finally {
          setLoading(false);
        }
      };
      fetchQR();
    }
  }, [booking]);

  const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(qrToken)}&bgcolor=ffffff&color=0f1523&margin=2`;

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div className="bg-[#0f1523] border border-white/15 rounded-3xl w-full max-w-sm p-6 shadow-2xl relative text-center">
        <button
          onClick={onClose}
          className="absolute right-5 top-5 text-gray-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors"
        >
          <X size={18} />
        </button>

        <div className="mb-4">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/30 text-emerald-400 text-[10px] font-bold uppercase tracking-wider mb-2">
            <Shield size={12} /> Vé Điện Tử • QR Check-in 1 Lần
          </div>
          <h3 className="text-lg font-bold text-white">Mã Điểm Danh Vào Sân</h3>
          <p className="text-xs text-gray-400">Xuất trình cho nhân viên tại cổng sân để quét điểm danh</p>
        </div>

        {/* QR Code Container */}
        <div className="bg-white p-4 rounded-2xl inline-block mx-auto shadow-2xl mb-4">
          <img
            src={qrImageUrl}
            alt="Mã QR Check-in"
            className="w-44 h-44 mx-auto object-contain"
          />
        </div>

        {/* Token string */}
        <div className="bg-slate-900 p-2.5 rounded-xl border border-white/10 mb-4">
          <span className="text-[10px] text-gray-500 block">Mã Token kiểm tra:</span>
          <span className="text-xs font-mono font-bold text-emerald-400 select-all">{qrToken}</span>
        </div>

        {/* Booking Specs */}
        <div className="space-y-1.5 text-xs text-left bg-black/40 p-3.5 rounded-xl border border-white/5 mb-4">
          <div className="flex justify-between text-gray-300">
            <span className="text-gray-500">Sân bóng:</span>
            <strong className="text-white">{booking?.fieldName || booking?.field_name || 'Sân bóng số 1'}</strong>
          </div>
          <div className="flex justify-between text-gray-300">
            <span className="text-gray-500">Thời gian:</span>
            <strong className="text-emerald-400">{booking?.booking_date ? new Date(booking.booking_date).toLocaleDateString('vi-VN') : 'Hôm nay'}</strong>
          </div>
          <div className="flex justify-between text-gray-300">
            <span className="text-gray-500">Trạng thái vé:</span>
            <span className="text-emerald-400 font-bold flex items-center gap-1">
              <CheckCircle size={12} /> Hợp lệ (Chưa sử dụng)
            </span>
          </div>
        </div>

        <button
          onClick={onClose}
          className="w-full py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs transition-all border border-white/10"
        >
          Đóng Vé
        </button>
      </div>
    </div>
  );
}

