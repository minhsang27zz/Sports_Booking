import React from 'react';

const DashboardCard = ({ title, value, percentage, isPositive, colorClass, sparklineData, icon: Icon, iconBgColor, sparklineColor }) => {
  const points = sparklineData ? sparklineData.map((val, i) => `${i * 20},${30 - (val / 100) * 30}`).join(' L ') : '0,20 L 20,10 L 40,25 L 60,5 L 80,15 L 100,20';

  return (
    <div className={`relative overflow-hidden rounded-xl shadow-lg flex flex-col justify-center p-5 h-36 ${colorClass}`}>
      <div className="flex justify-between items-center z-10 relative">
        <div className="flex items-center gap-4">
          {Icon && (
            <div className={`w-12 h-12 shrink-0 rounded-full flex items-center justify-center ${iconBgColor}`}>
              <Icon size={22} className="text-white" />
            </div>
          )}
          <div className="flex flex-col">
             <div className="text-[13px] text-gray-400 font-medium mb-1">{title}</div>
             <div className="text-2xl font-bold text-white tracking-tight leading-none">{value}</div>
          </div>
        </div>
        
        {/* Fake Sparkline SVG */}
        <div className="w-24 h-10 opacity-80 shrink-0">
          <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="w-full h-full">
            <path d={`M 0,${points.split(',')[1]} L ${points}`} fill="none" stroke={sparklineColor || "#2ecc71"} strokeWidth="2.5" style={{ filter: `drop-shadow(0 4px 6px ${sparklineColor || '#2ecc71'}40)` }} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
      
      {percentage !== undefined && (
        <div className="text-[12px] font-medium text-gray-400 mt-4 z-10 relative pl-[64px]">
          <span className={isPositive ? 'text-emerald-400' : 'text-rose-400'}>
            {isPositive ? '↑' : '↓'} {percentage}%
          </span> <span className="opacity-70">so với tháng trước</span>
        </div>
      )}
    </div>
  );
};

export default DashboardCard;
