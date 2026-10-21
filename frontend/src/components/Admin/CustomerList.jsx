import React from 'react';

const CustomerList = ({ customers }) => {
  return (
    <div className="bg-[#0a0a0a] rounded-xl p-5 border border-white/10 h-full flex flex-col">
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-neutral-200">Khách hàng hàng đầu</h3>
      </div>
      
      <div className="flex-1 overflow-y-auto pr-2 scrollbar-hide space-y-2">
        {customers.map((cust, idx) => (
          <div 
            key={idx} 
            className="flex items-center justify-between p-2.5 rounded-md hover:bg-white/5 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-full bg-[#111] border border-white/10 flex items-center justify-center text-xs font-bold text-white">
                {cust.name.charAt(0).toUpperCase()}
              </div>
              <div>
                <div className="font-medium text-neutral-200 text-sm leading-tight">{cust.name}</div>
                <div className="text-xs text-neutral-500">{cust.bookingsCount} lượt đặt</div>
              </div>
            </div>
            <div className="font-medium text-white text-sm">
              {cust.totalSpent.toLocaleString()}đ
            </div>
          </div>
        ))}
        {customers.length === 0 && (
          <div className="text-center text-neutral-500 py-8 text-sm">Chưa có dữ liệu</div>
        )}
      </div>
    </div>
  );
};

export default CustomerList;
