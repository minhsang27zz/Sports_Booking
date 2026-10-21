import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { cn } from '../../utils/cn';
import { 
  Activity, MapPin, Database, Calendar, Users, LogOut, PieChart, ChevronRight, ChevronDown 
} from 'lucide-react';

const Sidebar = ({ activeTab, setActiveTab, user, onLogout }) => {
  const [isReportOpen, setIsReportOpen] = useState(activeTab.startsWith('report'));

  const navItems = [
    { id: 'overview', icon: Activity, label: 'Dashboard' },
    { id: 'branches', icon: MapPin, label: 'Chi nhánh' },
    { id: 'fields', icon: Database, label: 'Sân bóng' },
    { id: 'bookings', icon: Calendar, label: 'Đặt Sân' },
  ];

  if (user?.role_id === 1) {
    navItems.push({ id: 'users', icon: Users, label: 'Khách hàng', isNew: true });
  }

  return (
    <div className="w-64 shrink-0 h-full bg-[#111319]/90 backdrop-blur-md border-r border-white/5 flex flex-col z-40 hidden md:flex">
      
      {/* Brand */}
      <div className="h-20 flex items-center justify-center gap-3 border-b border-white/5 bg-transparent">
        <div className="flex items-center gap-2">
          <span className="text-2xl">⚽</span>
          <span className="font-bold text-xl tracking-[2px] text-white">SPORTY</span>
        </div>
      </div>

      {/* Nav Menu */}
      <div className="flex-1 overflow-y-auto py-4 scrollbar-hide">
        <ul className="space-y-1 px-3">
          {navItems.map((item) => (
            <li key={item.id}>
              <button
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  "w-full flex items-center gap-4 px-4 py-3 rounded-none text-[14px] font-medium transition-all duration-150 relative",
                  activeTab === item.id 
                    ? "bg-gradient-to-r from-[#2ecc71]/20 to-transparent border-l-[3px] border-[#2ecc71] text-white" 
                    : "text-gray-400 hover:text-white hover:bg-white/5 border-l-[3px] border-transparent"
                )}
              >
                <item.icon size={20} className={cn(activeTab === item.id ? "text-[#2ecc71]" : "text-gray-400")} />
                {item.label}
                {item.isNew && (
                  <span className="absolute right-4 bg-[#3399ff] text-white text-[10px] font-bold px-2 py-0.5 rounded-full">NEW</span>
                )}
              </button>
            </li>
          ))}

          {/* Category Label */}
          <li className="pt-6 pb-2 px-4 text-[11px] font-bold text-gray-500 uppercase tracking-wider">
            Reports
          </li>
          <li>
            <button
              onClick={() => setIsReportOpen(!isReportOpen)}
              className={cn(
                "w-full flex items-center justify-between px-4 py-3 rounded-none text-[14px] font-medium transition-all duration-150",
                activeTab.startsWith('report') ? "bg-gradient-to-r from-[#2ecc71]/20 to-transparent border-l-[3px] border-[#2ecc71] text-white" : "text-gray-400 hover:text-white hover:bg-white/5 border-l-[3px] border-transparent"
              )}
            >
              <div className="flex items-center gap-4">
                <PieChart size={20} className={activeTab.startsWith('report') ? "text-[#2ecc71]" : "text-gray-400"} />
                Phân tích
              </div>
              {isReportOpen ? <ChevronDown size={16} className="text-gray-500" /> : <ChevronRight size={16} className="text-gray-500" />}
            </button>
            <AnimatePresence>
              {isReportOpen && (
                <motion.ul
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  className="overflow-hidden pl-11 pr-2 space-y-1 mt-1"
                >
                  <li>
                    <button 
                      onClick={() => setActiveTab('report-overview')}
                      className={cn("w-full text-left py-2 px-3 rounded-md text-[13px] transition-colors", activeTab === 'report-overview' ? "text-[#2ecc71] font-semibold" : "text-gray-400 hover:text-white")}
                    >
                      Tổng quan
                    </button>
                  </li>
                  <li>
                    <button 
                      onClick={() => setActiveTab('report-detail')}
                      className={cn("w-full text-left py-2 px-3 rounded-md text-[13px] transition-colors", activeTab === 'report-detail' ? "text-[#2ecc71] font-semibold" : "text-gray-400 hover:text-white")}
                    >
                      Chi tiết
                    </button>
                  </li>
                </motion.ul>
              )}
            </AnimatePresence>
          </li>
        </ul>
      </div>

      <div className="mt-auto px-4 py-4">
        <button
          onClick={onLogout}
          className="w-full flex items-center justify-center gap-3 bg-[#323a49] hover:bg-[#4b5563] text-white px-4 py-2.5 rounded-md text-sm font-medium transition-colors"
        >
          <LogOut size={16} />
          Đăng xuất
        </button>
      </div>
    </div>
  );
};

export default Sidebar;
