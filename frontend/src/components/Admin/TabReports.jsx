import React, { useState, useEffect } from 'react';
import { Calendar, Filter, Download, RefreshCw, FileText, FileSpreadsheet, MapPin, Database } from 'lucide-react';
import axios from 'axios';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import html2canvas from 'html2canvas';
import { API_BASE_URL } from '../../utils/apiConfig';

import ReportOverview from './reports/ReportOverview';
import ReportRevenue from './reports/ReportRevenue';
import ReportBookings from './reports/ReportBookings';
import ReportPayments from './reports/ReportPayments';
import ReportFields from './reports/ReportFields';
import ReportBranches from './reports/ReportBranches';
import ReportCustomers from './reports/ReportCustomers';
import ReportStaff from './reports/ReportStaff';
import ReportDetail from './reports/ReportDetail';

export default function TabReports({ currentSubTab, branches, fields }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1).toISOString().split('T')[0];
  const currentDay = today.toISOString().split('T')[0];

  // Filters
  const [startDate, setStartDate] = useState(firstDay);
  const [endDate, setEndDate] = useState(currentDay);
  const [branchId, setBranchId] = useState('');
  const [fieldId, setFieldId] = useState('');
  const [status, setStatus] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');

  const [showExportMenu, setShowExportMenu] = useState(false);

  const fetchReportData = async () => {
    setLoading(true);
    setData(null);
    setError('');
    try {
      let sd = startDate, ed = endDate;
      const params = {};
      if (sd) params.startDate = sd;
      if (ed) params.endDate = ed;
      if (branchId) params.branchId = branchId;
      if (fieldId) params.fieldId = fieldId;
      if (status) params.status = status;
      if (paymentMethod) params.paymentMethod = paymentMethod;

      const res = await axios.get(`${API_BASE_URL}/api/admin/reports/${currentSubTab}`, { params });
      if (res.data.success) {
        setData(res.data);
      } else {
        setError(res.data.message);
      }
    } catch (err) {
      console.error(err);
      setError('Lỗi khi tải dữ liệu báo cáo');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchReportData();
  }, [currentSubTab, startDate, endDate, branchId, fieldId, status, paymentMethod]);

  const resetFilters = () => {
    setStartDate(firstDay);
    setEndDate(currentDay);
    setBranchId('');
    setFieldId('');
    setStatus('');
    setPaymentMethod('');
  };

  const removeVietnameseTones = (str) => {
    if (!str) return '';
    str = String(str);
    str = str.replace(/à|á|ạ|ả|ã|â|ầ|ấ|ậ|ẩ|ẫ|ă|ằ|ắ|ặ|ẳ|ẵ/g,"a"); 
    str = str.replace(/è|é|ẹ|ẻ|ẽ|ê|ề|ế|ệ|ể|ễ/g,"e"); 
    str = str.replace(/ì|í|ị|ỉ|ĩ/g,"i"); 
    str = str.replace(/ò|ó|ọ|ỏ|õ|ô|ồ|ố|ộ|ổ|ỗ|ơ|ờ|ớ|ợ|ở|ỡ/g,"o"); 
    str = str.replace(/ù|ú|ụ|ủ|ũ|ư|ừ|ứ|ự|ử|ữ/g,"u"); 
    str = str.replace(/ỳ|ý|ỵ|ỷ|ỹ/g,"y"); 
    str = str.replace(/đ/g,"d");
    str = str.replace(/À|Á|Ạ|Ả|Ã|Â|Ầ|Ấ|Ậ|Ẩ|Ẫ|Ă|Ằ|Ắ|Ặ|Ẳ|Ẵ/g, "A");
    str = str.replace(/È|É|Ẹ|Ẻ|Ẽ|Ê|Ề|Ế|Ệ|Ể|Ễ/g, "E");
    str = str.replace(/Ì|Í|Ị|Ỉ|Ĩ/g, "I");
    str = str.replace(/Ò|Ó|Ọ|Ỏ|Õ|Ô|Ồ|Ố|Ộ|Ổ|Ỗ|Ơ|Ờ|Ớ|Ợ|Ở|Ỡ/g, "O");
    str = str.replace(/Ù|Ú|Ụ|Ủ|Ũ|Ư|Ừ|Ứ|Ự|Ử|Ữ/g, "U");
    str = str.replace(/Ỳ|Ý|Ỵ|Ỷ|Ỹ/g, "Y");
    str = str.replace(/Đ/g, "D");
    return str;
  };

  const getMappedData = (items, tab) => {
    let headers = [];
    let bodyData = [];

    if (tab === 'bookings' || tab === 'revenue' || tab === 'detail') {
      headers = ['MÃ ĐƠN', 'KHÁCH HÀNG', 'SÂN BÓNG', 'CHI NHÁNH', 'NGÀY ĐẶT', 'THỜI GIAN', 'TỔNG TIỀN', 'TRẠNG THÁI'];
      bodyData = items.map(item => [
        item.booking_code || `#${item.id}`,
        item.customer || item.username || '',
        item.field || '',
        item.branch || '',
        item.booking_date ? new Date(item.booking_date).toLocaleDateString('vi-VN') : '',
        `${item.start_time?.slice(0,5) || ''} - ${item.end_time?.slice(0,5) || ''}`,
        Number(item.total_price || 0).toLocaleString(),
        item.booking_status || ''
      ]);
    } else if (tab === 'payments') {
      headers = ['MÃ GD', 'MÃ ĐƠN', 'KHÁCH HÀNG', 'SỐ TIỀN', 'PHƯƠNG THỨC', 'TRẠNG THÁI', 'NGÀY TT'];
      bodyData = items.map(item => [
        item.transaction_code || `#${item.id}`,
        item.booking_code || '',
        item.customer || '',
        Number(item.amount || 0).toLocaleString(),
        item.payment_method || '',
        item.status === 'paid' ? 'Đã thanh toán' : (item.status === 'pending_payment' ? 'Chờ thanh toán' : item.status || ''),
        item.created_at ? new Date(item.created_at).toLocaleDateString('vi-VN') : ''
      ]);
    } else if (tab === 'fields') {
      headers = ['ID', 'TÊN SÂN', 'LOẠI', 'GIÁ/GIỜ', 'TRẠNG THÁI', 'CHI NHÁNH', 'TỔNG LƯỢT', 'DOANH THU'];
      bodyData = items.map(item => [
        item.id,
        item.name || '',
        item.type || '',
        Number(item.price_per_hour || 0).toLocaleString(),
        item.status === 'active' ? 'Hoạt động' : 'Bảo trì',
        item.branch || '',
        item.total_bookings || 0,
        Number(item.total_revenue || 0).toLocaleString()
      ]);
    } else if (tab === 'branches') {
      headers = ['ID', 'CHI NHÁNH', 'ĐỊA CHỈ', 'TỔNG SÂN', 'LƯỢT ĐẶT', 'DOANH THU'];
      bodyData = items.map(item => [
        item.id,
        item.name || '',
        item.address || '',
        item.total_fields || 0,
        item.total_bookings || 0,
        Number(item.total_revenue || 0).toLocaleString()
      ]);
    } else if (tab === 'customers') {
      headers = ['ID', 'TÀI KHOẢN', 'HỌ TÊN', 'SĐT', 'EMAIL', 'LƯỢT ĐẶT', 'TỔNG CHI'];
      bodyData = items.map(item => [
        item.id,
        item.username || '',
        item.full_name || '',
        item.phone || '',
        item.email || '',
        item.total_bookings || 0,
        Number(item.total_spent || 0).toLocaleString()
      ]);
    } else if (tab === 'staff') {
      headers = ['ID', 'TÀI KHOẢN', 'HỌ TÊN', 'SĐT', 'CHI NHÁNH', 'TRẠNG THÁI'];
      bodyData = items.map(item => [
        item.id,
        item.username || '',
        item.full_name || '',
        item.phone || '',
        item.branch_name || '',
        item.is_locked ? 'Khoá' : 'Hoạt động'
      ]);
    } else {
      const excludeCols = ['user_id', 'field_id', 'promotion_id', 'created_at', 'updated_at', 'paid_at', 'payment_expired_at', 'payment_transaction_id', 'password', 'role', 'manager_id', 'id'];
      const keys = Object.keys(items[0]).filter(k => !excludeCols.includes(k.toLowerCase()));
      headers = keys.map(k => k.toUpperCase());
      bodyData = items.map(item => keys.map(k => {
        let v = item[k];
        if (v === 'paid') return 'Đã thanh toán';
        if (v === 'pending_payment') return 'Chờ thanh toán';
        if (v === 'expired') return 'Hết hạn';
        if (v === 'refunded') return 'Hoàn tiền';
        if (v === 'active') return 'Hoạt động';
        if (v === 'maintenance') return 'Bảo trì';
        return v;
      }));
    }
    return { headers, bodyData };
  };

  const handleExportPDF = async () => {
    if (!data) return;
    const doc = new jsPDF('landscape');
    doc.setFontSize(16);
    doc.text(`BAO CAO: ${currentSubTab.toUpperCase()}`, 14, 15);
    doc.setFontSize(10);
    doc.text(`Ngay xuat: ${new Date().toLocaleDateString('vi-VN')} | Tu: ${startDate || 'Tat ca'} - Den: ${endDate || 'Tat ca'}`, 14, 22);

    // Capture dashboard UI (Charts & Stats)
    const element = document.getElementById('report-dashboard-content');
    if (element) {
      try {
        const canvas = await html2canvas(element, { backgroundColor: '#020617', scale: 2 });
        const imgData = canvas.toDataURL('image/png');
        // Calculate image dimensions to fit within PDF page
        const pdfWidth = doc.internal.pageSize.getWidth() - 28;
        const pdfHeight = (canvas.height * pdfWidth) / canvas.width;
        doc.addImage(imgData, 'PNG', 14, 28, pdfWidth, pdfHeight);
        
        // Add a new page for the data table
        doc.addPage();
      } catch (err) {
        console.error("Error capturing dashboard for PDF:", err);
      }
    }

    doc.setFontSize(12);
    doc.text("BANG DU LIEU CHI TIET:", 14, 15);

    if (data.data && data.data.length > 0) {
      const { headers, bodyData } = getMappedData(data.data, currentSubTab);
      
      const head = [headers.map(h => removeVietnameseTones(h))];
      const body = bodyData.map(row => row.map(cell => removeVietnameseTones(cell)));
      
      autoTable(doc, {
        startY: 22,
        head: head,
        body: body,
        styles: { fontSize: 8 },
        headStyles: { fillColor: [46, 204, 113] }
      });
    } else if (data.stats) {
      const statsObj = data.stats;
      const head = [['CHI TIEU', 'GIA TRI']];
      const body = Object.keys(statsObj).map(k => [removeVietnameseTones(k).toUpperCase(), String(statsObj[k] ?? 0)]);
      autoTable(doc, { startY: 22, head, body, headStyles: { fillColor: [46, 204, 113] } });
    } else {
      doc.text("Khong co du lieu de xuat", 14, 25);
    }

    doc.save(`Report_${currentSubTab}.pdf`);
  };

  const handleExportExcel = () => {
    if (!data || (!data.data && !data.stats)) return;
    
    let worksheet;
    if (data.data && data.data.length > 0) {
      const { headers, bodyData } = getMappedData(data.data, currentSubTab);
      const rows = [headers, ...bodyData];
      worksheet = XLSX.utils.aoa_to_sheet(rows);
    } else {
      const statsObj = data.stats;
      const rows = [['CHỈ TIÊU', 'GIÁ TRỊ'], ...Object.keys(statsObj).map(k => [k.toUpperCase(), statsObj[k] ?? 0])];
      worksheet = XLSX.utils.aoa_to_sheet(rows);
    }

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, currentSubTab);
    XLSX.writeFile(workbook, `Report_${currentSubTab}.xlsx`);
  };

  // Render correct sub-component
  const renderContent = () => {
    if (loading) return <div className="flex-1 flex items-center justify-center text-gray-400">Đang tải dữ liệu...</div>;
    if (error) return <div className="flex-1 flex items-center justify-center text-rose-500">{error}</div>;
    if (!data) return null;

    switch (currentSubTab) {
      case 'overview': return <ReportOverview data={data} />;
      case 'revenue': return <ReportRevenue data={data} />;
      case 'bookings': return <ReportBookings data={data} />;
      case 'payments': return <ReportPayments data={data} />;
      case 'fields': return <ReportFields data={data} />;
      case 'branches': return <ReportBranches data={data} />;
      case 'customers': return <ReportCustomers data={data} />;
      case 'staff': return <ReportStaff data={data} />;
      case 'detail': return <ReportDetail data={data} />;
      default: return <div className="text-gray-400">Vui lòng chọn báo cáo.</div>;
    }
  };

  return (
    <div className="flex flex-col h-full bg-[#0a0e18] rounded-xl border border-white/5 overflow-hidden">
      {/* ── Filter Bar ── */}
      <div className="p-3 md:p-4 border-b border-white/5 bg-black/20 flex flex-wrap gap-2.5 items-end shrink-0">
        
        {/* Date Filter */}
        <div className="flex flex-col gap-1 flex-1 min-w-[130px]">
          <label className="text-[10px] text-gray-500 font-medium">Từ ngày</label>
          <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} className="bg-[#1a1d27] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none w-full" />
        </div>
        <div className="flex flex-col gap-1 flex-1 min-w-[130px]">
          <label className="text-[10px] text-gray-500 font-medium">Đến ngày</label>
          <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} className="bg-[#1a1d27] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none w-full" />
        </div>

        <div className="flex flex-col gap-1 flex-1 min-w-[120px]">
          <label className="text-[10px] text-gray-500 font-medium">Chi nhánh</label>
          <select value={branchId} onChange={e => setBranchId(e.target.value)} className="bg-[#1a1d27] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none w-full">
            <option value="">Tất cả</option>
            {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>

        <div className="flex flex-col gap-1 flex-1 min-w-[120px]">
          <label className="text-[10px] text-gray-500 font-medium">Sân bóng</label>
          <select value={fieldId} onChange={e => setFieldId(e.target.value)} className="bg-[#1a1d27] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-white outline-none w-full">
            <option value="">Tất cả</option>
            {fields.filter(f => !branchId || f.branch_id === parseInt(branchId)).map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </div>

        {/* Buttons */}
        <div className="w-full sm:w-auto sm:ml-auto flex items-center justify-end gap-2 relative mt-2 sm:mt-0">
          <button onClick={resetFilters} className="px-3 py-2 text-xs text-gray-400 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg flex items-center gap-1.5 transition-all">
            <RefreshCw size={12} /> Làm mới
          </button>
          
          <button onClick={() => setShowExportMenu(!showExportMenu)} className="px-3 py-2 text-xs text-black bg-[#2ecc71] hover:bg-[#27ae60] rounded-lg flex items-center gap-1.5 font-bold transition-all shadow-[0_0_15px_rgba(46,204,113,0.3)]">
            <Download size={14} /> Xuất Báo Cáo
          </button>

          {showExportMenu && (
            <div className="absolute top-full right-0 mt-2 w-48 bg-[#1a1d27] border border-white/10 rounded-xl shadow-2xl z-50 overflow-hidden py-1">
              <button onClick={() => { handleExportPDF(); setShowExportMenu(false); }} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-gray-300 hover:text-white hover:bg-white/5">
                <FileText size={14} className="text-rose-400" /> Xuất PDF
              </button>
              <button onClick={() => { handleExportExcel(); setShowExportMenu(false); }} className="w-full flex items-center gap-2 px-4 py-2.5 text-xs text-gray-300 hover:text-white hover:bg-white/5">
                <FileSpreadsheet size={14} className="text-[#2ecc71]" /> Xuất Excel
              </button>
            </div>
          )}
        </div>

      </div>

      {/* ── Report Content ── */}
      <div id="report-dashboard-content" className="flex-1 min-h-0 overflow-y-auto p-3 md:p-4 bg-black/10 touch-scroll">
        {renderContent()}
      </div>
    </div>
  );
}
