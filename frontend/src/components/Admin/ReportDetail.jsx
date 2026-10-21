import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import { Search, Download, FileText, X, Filter } from 'lucide-react';

// Chuyển tiếng Việt có dấu → không dấu (để jsPDF hiển thị đúng)
const vn = str => {
  if (!str) return '';
  return String(str)
    .replace(/[àáâãäåăắặẵẳầấậẫẩ]/g, 'a')
    .replace(/[ÀÁÂÃÄÅĂẮẶẴẲẦẤẬẪẨ]/g, 'A')
    .replace(/[èéêëẹẻẽềếệểễ]/g, 'e')
    .replace(/[ÈÉÊËẸẺẼỀẾỆỂỄ]/g, 'E')
    .replace(/[ìíîïịỉĩ]/g, 'i')
    .replace(/[ÌÍÎÏỊỈĨ]/g, 'I')
    .replace(/[òóôõöøọỏõồốộổỗơờớợởỡ]/g, 'o')
    .replace(/[ÒÓÔÕÖØỌỎÕỒỐỘỔỖƠỜỚỢỞỠ]/g, 'O')
    .replace(/[ùúûüụủũưừứựửữ]/g, 'u')
    .replace(/[ÙÚÛÜỤỦŨƯỪỨỰỬỮ]/g, 'U')
    .replace(/[ỳýỵỷỹ]/g, 'y')
    .replace(/[ỲÝỴỶỸ]/g, 'Y')
    .replace(/[đ]/g, 'd')
    .replace(/[Đ]/g, 'D')
    .replace(/[ß]/g, 'ss');
};

const fmtDate = d => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    return `${String(dt.getDate()).padStart(2,'0')}/${String(dt.getMonth()+1).padStart(2,'0')}/${dt.getFullYear()}`;
  } catch { return '—'; }
};

const fmtTime = d => {
  if (!d) return '—';
  try {
    const dt = new Date(d);
    return `${String(dt.getHours()).padStart(2,'0')}:${String(dt.getMinutes()).padStart(2,'0')}`;
  } catch { return '—'; }
};

const StatusBadge = ({ s }) => {
  const v = (s || '').toLowerCase();
  if (v.includes('chờ') || v.includes('pending'))
    return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-amber-400 bg-amber-400/10 border-amber-400/20">Chờ duyệt</span>;
  if (v.includes('huỷ') || v.includes('cancel'))
    return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-rose-400 bg-rose-400/10 border-rose-400/20">Đã huỷ</span>;
  return <span className="text-[10px] font-bold px-2 py-0.5 rounded border text-[#2ecc71] bg-[#2ecc71]/10 border-[#2ecc71]/20">Đã duyệt</span>;
};

export default function ReportDetail({ bookings, branches, fields }) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [branchId, setBranchId] = useState('');
  const [fieldId, setFieldId] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');

  // Helper
  const getFieldName = id => fields.find(f => f.id === id)?.name || '—';
  const getBranchByField = fid => {
    const field = fields.find(f => f.id === fid);
    return branches.find(b => b.id === field?.branch_id)?.name || '—';
  };
  const getBranchIdByField = fid => fields.find(f => f.id === fid)?.branch_id;

  // Lọc fields theo branch
  const filteredFieldOptions = branchId
    ? fields.filter(f => String(f.branch_id) === String(branchId))
    : fields;

  // Lọc dữ liệu
  const filtered = useMemo(() => {
    return bookings.filter(bk => {
      const bkDate = bk.booking_date ? bk.booking_date.split('T')[0] : '';
      if (fromDate && bkDate < fromDate) return false;
      if (toDate && bkDate > toDate) return false;
      if (fieldId && String(bk.field_id) !== String(fieldId)) return false;
      if (branchId && String(getBranchIdByField(bk.field_id)) !== String(branchId)) return false;
      if (status) {
        const v = (bk.status || bk.booking_status || '').toLowerCase();
        if (status === 'pending' && !v.includes('chờ')) return false;
        if (status === 'approved' && !(v.includes('duyệt') || v.includes('xác nhận'))) return false;
        if (status === 'cancelled' && !v.includes('huỷ')) return false;
      }
      if (q) {
        const keyword = q.toLowerCase();
        const match = (bk.username || '').toLowerCase().includes(keyword)
          || getFieldName(bk.field_id).toLowerCase().includes(keyword)
          || String(bk.id).includes(keyword);
        if (!match) return false;
      }
      return true;
    });
  }, [bookings, fromDate, toDate, fieldId, branchId, status, q]);

  const totalFiltered = filtered.reduce((s, b) => s + Number(b.total_price || 0), 0);

  // ── Xuất Excel ──
  const exportExcel = () => {
    const rows = [
      ['Báo cáo chi tiết lượt đặt sân - SPORTY'],
      ['Thời gian lọc:', fromDate || 'Tất cả', '→', toDate || 'Tất cả'],
      [],
      ['Mã đặt sân', 'Khách hàng', 'Sân bóng', 'Chi nhánh', 'Ngày đặt', 'Khung giờ', 'Trạng thái', 'Tổng tiền (đ)'],
      ...filtered.map(bk => [
        `#${bk.id}`,
        bk.username || '—',
        getFieldName(bk.field_id),
        getBranchByField(bk.field_id),
        fmtDate(bk.booking_date),
        fmtTime(bk.booking_date),
        bk.status || bk.booking_status || '—',
        Number(bk.total_price || 0),
      ]),
      [],
      ['', '', '', '', '', '', 'Tổng cộng:', totalFiltered],
    ];
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [{ wch: 12 }, { wch: 20 }, { wch: 24 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 14 }, { wch: 16 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Chi tiet');
    XLSX.writeFile(wb, 'bao-cao-chi-tiet.xlsx');
  };

  // ── Xuất PDF ──
  const exportPDF = () => {
    const doc = new jsPDF({ orientation: 'landscape' });

    // Tiêu đề
    doc.setFontSize(14);
    doc.text(vn('Bao cao chi tiet luot dat san - SPORTY'), 14, 16);
    doc.setFontSize(9);
    doc.setTextColor(100);
    doc.text(
      vn(`Thoi gian: ${fromDate || 'Tat ca'} - ${toDate || 'Tat ca'}  |  Tong: ${filtered.length} luot | Doanh thu: ${totalFiltered.toLocaleString()}d`),
      14, 23
    );
    doc.setTextColor(0);

    autoTable(doc, {
      startY: 28,
      head: [[
        vn('Ma dat san'),
        vn('Khach hang'),
        vn('San bong'),
        vn('Chi nhanh'),
        vn('Ngay dat'),
        vn('Gio'),
        vn('Trang thai'),
        vn('Tong tien (d)'),
      ]],
      body: filtered.map(bk => [
        `#${bk.id}`,
        vn(bk.username || '—'),
        vn(getFieldName(bk.field_id)),
        vn(getBranchByField(bk.field_id)),
        fmtDate(bk.booking_date),
        fmtTime(bk.booking_date),
        vn(bk.status || bk.booking_status || '—'),
        Number(bk.total_price || 0).toLocaleString(),
      ]),
      styles: { fontSize: 8, cellPadding: 2, font: 'helvetica' },
      headStyles: { fillColor: [46, 204, 113], textColor: [0, 0, 0], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [245, 245, 245] },
      foot: [[
        '', '', '', '', '', '',
        vn('Tong cong:'),
        `${totalFiltered.toLocaleString()}d`,
      ]],
      footStyles: { fillColor: [220, 220, 220], fontStyle: 'bold', fontSize: 9 },
      columnStyles: {
        0: { cellWidth: 18 },
        7: { halign: 'right' },
      },
    });

    doc.save('bao-cao-chi-tiet.pdf');
  };

  const resetFilters = () => {
    setFromDate(''); setToDate(''); setBranchId('');
    setFieldId(''); setStatus(''); setQ('');
  };

  return (
    <div className="flex flex-col h-full gap-3">
      {/* Header */}
      <div className="flex items-center justify-between shrink-0">
        <div>
          <h2 className="text-white font-bold text-xl">Báo cáo chi tiết</h2>
          <p className="text-gray-400 text-xs mt-0.5">{filtered.length} lượt đặt · Tổng: <span className="text-[#2ecc71] font-semibold">{totalFiltered.toLocaleString()}đ</span></p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={exportExcel}
            className="flex items-center gap-2 bg-[#2ecc71]/10 hover:bg-[#2ecc71]/20 border border-[#2ecc71]/30 text-[#2ecc71] text-xs font-semibold px-3 py-2 rounded-lg transition-colors">
            <Download size={13} /> Xuất Excel
          </button>
          <button onClick={exportPDF}
            className="flex items-center gap-2 bg-[#3399ff]/10 hover:bg-[#3399ff]/20 border border-[#3399ff]/30 text-[#3399ff] text-xs font-semibold px-3 py-2 rounded-lg transition-colors">
            <FileText size={13} /> Xuất PDF
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-black/30 backdrop-blur-md border border-white/10 rounded-xl px-4 py-3 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <Filter size={13} className="text-gray-400 shrink-0" />

          <div className="flex items-center gap-1.5">
            <label className="text-gray-500 text-[10px]">Từ ngày</label>
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)}
              className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white text-xs outline-none focus:border-[#2ecc71]/50 [color-scheme:dark]" />
          </div>

          <div className="flex items-center gap-1.5">
            <label className="text-gray-500 text-[10px]">Đến ngày</label>
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)}
              className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white text-xs outline-none focus:border-[#2ecc71]/50 [color-scheme:dark]" />
          </div>

          <select value={branchId} onChange={e => { setBranchId(e.target.value); setFieldId(''); }}
            className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white text-xs outline-none focus:border-[#2ecc71]/50">
            <option value="" className="bg-[#0f1523]">Tất cả chi nhánh</option>
            {branches.map(b => <option key={b.id} value={b.id} className="bg-[#0f1523]">{b.name}</option>)}
          </select>

          <select value={fieldId} onChange={e => setFieldId(e.target.value)}
            className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white text-xs outline-none focus:border-[#2ecc71]/50">
            <option value="" className="bg-[#0f1523]">Tất cả sân</option>
            {filteredFieldOptions.map(f => <option key={f.id} value={f.id} className="bg-[#0f1523]">{f.name}</option>)}
          </select>

          <select value={status} onChange={e => setStatus(e.target.value)}
            className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-white text-xs outline-none focus:border-[#2ecc71]/50">
            <option value="" className="bg-[#0f1523]">Tất cả trạng thái</option>
            <option value="pending" className="bg-[#0f1523]">Chờ duyệt</option>
            <option value="approved" className="bg-[#0f1523]">Đã duyệt</option>
            <option value="cancelled" className="bg-[#0f1523]">Đã huỷ</option>
          </select>

          <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-lg px-2 py-1 ml-auto">
            <Search size={11} className="text-gray-400" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Tìm khách, sân, mã..."
              className="bg-transparent text-white text-xs outline-none w-32 placeholder-gray-600" />
          </div>

          {(fromDate || toDate || branchId || fieldId || status || q) && (
            <button onClick={resetFilters} className="text-gray-400 hover:text-white text-[10px] flex items-center gap-1 transition-colors">
              <X size={11} /> Xoá lọc
            </button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-auto rounded-xl border border-white/10 bg-black/20 backdrop-blur-md">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-white/10 text-gray-400 text-xs sticky top-0 bg-[#0a0e18]/95 backdrop-blur-md">
              <th className="text-left px-3 py-3">Mã đặt sân</th>
              <th className="text-left px-3 py-3">Khách hàng</th>
              <th className="text-left px-3 py-3">Sân bóng</th>
              <th className="text-left px-3 py-3">Chi nhánh</th>
              <th className="text-left px-3 py-3">Ngày đặt</th>
              <th className="text-left px-3 py-3">Khung giờ</th>
              <th className="text-left px-3 py-3">Trạng thái</th>
              <th className="text-right px-3 py-3">Tổng tiền</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="text-center py-16 text-gray-500">
                  <div className="flex flex-col items-center gap-2">
                    <Search size={28} className="opacity-30" />
                    <p>Không có dữ liệu phù hợp</p>
                  </div>
                </td>
              </tr>
            )}
            {filtered.map((bk, i) => (
              <tr key={bk.id} className={`border-b border-white/5 hover:bg-white/5 transition-colors ${i%2===0?'':'bg-white/[0.02]'}`}>
                <td className="px-3 py-2.5 text-[#2ecc71] font-bold text-xs">#{bk.id}</td>
                <td className="px-3 py-2.5 text-white text-xs">{bk.username || '—'}</td>
                <td className="px-3 py-2.5 text-gray-300 text-xs">{getFieldName(bk.field_id)}</td>
                <td className="px-3 py-2.5 text-gray-400 text-xs">{getBranchByField(bk.field_id)}</td>
                <td className="px-3 py-2.5 text-gray-300 text-xs">{fmtDate(bk.booking_date)}</td>
                <td className="px-3 py-2.5 text-gray-300 text-xs">{fmtTime(bk.booking_date)}</td>
                <td className="px-3 py-2.5"><StatusBadge s={bk.status || bk.booking_status} /></td>
                <td className="px-3 py-2.5 text-right text-[#2ecc71] font-semibold text-xs">{Number(bk.total_price||0).toLocaleString()}đ</td>
              </tr>
            ))}
          </tbody>
          {filtered.length > 0 && (
            <tfoot>
              <tr className="border-t border-white/10 bg-white/5">
                <td colSpan={7} className="px-3 py-2.5 text-right text-gray-400 text-xs font-semibold">Tổng cộng ({filtered.length} lượt):</td>
                <td className="px-3 py-2.5 text-right text-[#2ecc71] font-bold text-sm">{totalFiltered.toLocaleString()}đ</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}
