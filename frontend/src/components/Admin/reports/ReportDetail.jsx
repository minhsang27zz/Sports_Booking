import React, { useState, useMemo } from 'react';
import { ChevronDown, ChevronRight, Calendar, User, Clock, CreditCard } from 'lucide-react';

export default function ReportDetail({ data }) {
  const { data: list = [] } = data;
  
  // State for expanded rows
  const [expandedFields, setExpandedFields] = useState({});
  const [expandedDates, setExpandedDates] = useState({});

  const toggleField = (fieldId) => setExpandedFields(p => ({ ...p, [fieldId]: !p[fieldId] }));
  const toggleDate = (dateKey) => setExpandedDates(p => ({ ...p, [dateKey]: !p[dateKey] }));

  const fmtCurrency = (val) => new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(val || 0);
  const fmtTime = (timeStr) => timeStr ? timeStr.slice(0, 5) : '';

  // Grouping logic: Field -> Date -> Bookings
  const groupedData = useMemo(() => {
    const fieldsMap = {};

    list.forEach(bk => {
      const fieldKey = bk.field || 'Sân không xác định';
      const dateKey = new Date(bk.booking_date).toLocaleDateString('vi-VN');
      const compositeDateKey = `${fieldKey}_${dateKey}`;

      if (!fieldsMap[fieldKey]) {
        fieldsMap[fieldKey] = {
          name: fieldKey,
          branch: bk.branch || 'Chi nhánh không xác định',
          totalRevenue: 0,
          totalBookings: 0,
          datesMap: {}
        };
      }

      if (!fieldsMap[fieldKey].datesMap[dateKey]) {
        fieldsMap[fieldKey].datesMap[dateKey] = {
          date: dateKey,
          compositeKey: compositeDateKey,
          revenue: 0,
          bookings: []
        };
      }

      // Add to field totals
      fieldsMap[fieldKey].totalBookings += 1;
      if (bk.payment_status === 'paid') {
        fieldsMap[fieldKey].totalRevenue += Number(bk.total_price);
        fieldsMap[fieldKey].datesMap[dateKey].revenue += Number(bk.total_price);
      }

      // Add to date
      fieldsMap[fieldKey].datesMap[dateKey].bookings.push(bk);
    });

    // Convert to sorted arrays
    return Object.values(fieldsMap).map(f => {
      f.dates = Object.values(f.datesMap).sort((a, b) => {
        const da = a.date.split('/').reverse().join('');
        const db = b.date.split('/').reverse().join('');
        return db.localeCompare(da); // Descending date
      });
      return f;
    }).sort((a, b) => b.totalRevenue - a.totalRevenue);

  }, [list]);

  if (list.length === 0) {
    return <div className="text-center py-10 text-gray-500">Không có dữ liệu cho bộ lọc hiện tại.</div>;
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-black/30 border border-white/10 rounded-xl p-4 min-h-[500px]">
        <h3 className="text-white text-sm font-semibold mb-4">Báo cáo chi tiết theo Sân và Ngày</h3>
        
        <div className="flex flex-col gap-3">
          {groupedData.map((field) => (
            <div key={field.name} className="bg-[#1a1d27] border border-white/5 rounded-lg overflow-hidden">
              
              {/* Field Header */}
              <div 
                onClick={() => toggleField(field.name)}
                className="flex items-center justify-between p-3 cursor-pointer hover:bg-white/5 transition-colors border-b border-white/5"
              >
                <div className="flex items-center gap-3">
                  <div className="text-[#3399ff]">
                    {expandedFields[field.name] ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                  </div>
                  <div>
                    <div className="text-white font-bold text-[14px]">{field.name}</div>
                    <div className="text-gray-500 text-[10px]">{field.branch}</div>
                  </div>
                </div>
                <div className="flex items-center gap-3 sm:gap-6 text-right flex-wrap justify-end">
                  <div>
                    <div className="text-gray-500 text-[10px]">Lượt đặt</div>
                    <div className="text-white font-semibold text-[13px]">{field.totalBookings}</div>
                  </div>
                  <div>
                    <div className="text-gray-500 text-[10px]">Doanh thu</div>
                    <div className="text-[#2ecc71] font-bold text-[13px] sm:text-[14px]">{fmtCurrency(field.totalRevenue)}</div>
                  </div>
                </div>
              </div>

              {/* Dates within Field */}
              {expandedFields[field.name] && (
                <div className="bg-black/20 p-3 flex flex-col gap-2 border-t border-black/50">
                  {field.dates.map((day) => (
                    <div key={day.compositeKey} className="bg-[#242835] border border-white/5 rounded-md overflow-hidden">
                      
                      {/* Date Header */}
                      <div 
                        onClick={() => toggleDate(day.compositeKey)}
                        className="flex items-center justify-between p-2.5 cursor-pointer hover:bg-white/5 transition-colors"
                      >
                        <div className="flex items-center gap-2">
                          <div className="text-gray-400">
                            {expandedDates[day.compositeKey] ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Calendar size={14} className="text-[#8b5cf6]" />
                            <span className="text-gray-300 font-semibold text-[12px]">{day.date}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-4 text-right">
                          <span className="text-gray-400 text-[11px]">{day.bookings.length} lượt</span>
                          <span className="text-[#2ecc71] font-bold text-[12px]">{fmtCurrency(day.revenue)}</span>
                        </div>
                      </div>

                      {/* Bookings Table / Cards */}
                      {expandedDates[day.compositeKey] && (
                        <div className="p-0 border-t border-white/5">
                          {/* Mobile Cards (sm:hidden) */}
                          <div className="sm:hidden p-2.5 space-y-2 bg-black/40">
                            {day.bookings.map(bk => (
                              <div key={bk.id} className="bg-[#1a1d27]/70 border border-white/5 rounded p-2.5 space-y-1.5 text-[11px]">
                                <div className="flex items-center justify-between">
                                  <span className="font-semibold text-white">{bk.customer}</span>
                                  <span className="text-[#3399ff] font-mono text-[10px]">{bk.booking_code}</span>
                                </div>
                                <div className="flex items-center justify-between text-gray-400 text-[10px]">
                                  <span>{fmtTime(bk.start_time)} - {fmtTime(bk.end_time)}</span>
                                  <span className="font-bold text-[#2ecc71] text-xs">{fmtCurrency(bk.total_price)}</span>
                                </div>
                                <div className="flex items-center gap-1.5 pt-1 border-t border-white/5">
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${bk.payment_status==='paid'?'bg-[#2ecc71]/10 text-[#2ecc71]': bk.payment_status==='refunded'?'bg-rose-500/10 text-rose-500' : bk.payment_status==='expired'?'bg-gray-500/10 text-gray-400' : 'bg-amber-500/10 text-amber-500'}`}>
                                    {bk.payment_status === 'paid' ? 'Đã TT' : bk.payment_status === 'pending_payment' ? 'Chờ TT' : bk.payment_status === 'expired' ? 'Hết hạn' : bk.payment_status === 'refunded' ? 'Hoàn tiền' : bk.payment_status}
                                  </span>
                                  <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${bk.booking_status?.includes('huỷ')?'bg-rose-500/10 text-rose-500': 'bg-[#3399ff]/10 text-[#3399ff]'}`}>
                                    {bk.booking_status}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>

                          {/* Desktop Table (hidden sm:block) */}
                          <div className="hidden sm:block overflow-x-auto touch-scroll">
                            <table className="w-full text-left text-[11px] text-gray-300 bg-black/40">
                              <thead className="text-[10px] uppercase text-gray-500">
                                <tr>
                                  <th className="px-4 py-2">Khách hàng</th>
                                  <th className="px-4 py-2">Khung giờ</th>
                                  <th className="px-4 py-2">Mã đơn</th>
                                  <th className="px-4 py-2 text-right">Thành tiền</th>
                                  <th className="px-4 py-2 text-center">Trạng thái</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/5">
                                {day.bookings.map(bk => (
                                  <tr key={bk.id} className="hover:bg-white/5">
                                    <td className="px-4 py-2">
                                      <div className="flex items-center gap-1.5">
                                        <User size={12} className="text-gray-500" />
                                        <span className="font-medium text-white">{bk.customer}</span>
                                      </div>
                                      <div className="text-gray-500 ml-4">{bk.phone}</div>
                                    </td>
                                    <td className="px-4 py-2">
                                      <div className="flex items-center gap-1.5 text-gray-300">
                                        <Clock size={12} className="text-[#3399ff]" />
                                        {fmtTime(bk.start_time)} - {fmtTime(bk.end_time)}
                                      </div>
                                    </td>
                                    <td className="px-4 py-2 text-gray-400">{bk.booking_code}</td>
                                    <td className="px-4 py-2 text-right font-bold text-[#2ecc71]">{fmtCurrency(bk.total_price)}</td>
                                    <td className="px-4 py-2 text-center flex flex-col items-center gap-1 justify-center">
                                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${bk.payment_status==='paid'?'bg-[#2ecc71]/10 text-[#2ecc71]': bk.payment_status==='refunded'?'bg-rose-500/10 text-rose-500' : bk.payment_status==='expired'?'bg-gray-500/10 text-gray-400' : 'bg-amber-500/10 text-amber-500'}`}>
                                        {bk.payment_status === 'paid' ? 'Đã TT' : bk.payment_status === 'pending_payment' ? 'Chờ TT' : bk.payment_status === 'expired' ? 'Hết hạn' : bk.payment_status === 'refunded' ? 'Hoàn tiền' : bk.payment_status}
                                      </span>
                                      <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${bk.booking_status?.includes('huỷ')?'bg-rose-500/10 text-rose-500': 'bg-[#3399ff]/10 text-[#3399ff]'}`}>
                                        {bk.booking_status}
                                      </span>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
