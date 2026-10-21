import React from 'react';
import { Bell, List, Mail, Moon, Menu } from 'lucide-react';

const Topbar = ({ title, user }) => {
  return (
    <div className="h-16 shrink-0 w-full flex items-center justify-between px-6 bg-[#181a20]/80 backdrop-blur-md border-b border-white/10 z-30 sticky top-0 shadow-sm">
      
      <div className="flex items-center gap-4">
        <button className="text-gray-400 hover:text-white">
          <Menu size={24} />
        </button>
        <div className="hidden md:flex gap-6 text-[15px] font-medium text-gray-400">
          <span className="text-white cursor-pointer hover:text-white">Dashboard</span>
          <span className="hover:text-white cursor-pointer">Users</span>
          <span className="hover:text-white cursor-pointer">Settings</span>
        </div>
      </div>

      <div className="flex items-center gap-4 border-l border-[#2e3442] pl-4">
        <button className="text-gray-400 hover:text-white relative">
          <Bell size={20} />
        </button>
        <button className="text-gray-400 hover:text-white">
          <List size={20} />
        </button>
        <button className="text-gray-400 hover:text-white">
          <Mail size={20} />
        </button>
        <button className="text-gray-400 hover:text-white border-l border-[#2e3442] pl-4 ml-2">
          <Moon size={20} />
        </button>

        <div className="w-9 h-9 ml-2 rounded-full bg-gray-600 overflow-hidden cursor-pointer flex items-center justify-center text-white font-bold ring-2 ring-[#2e3442]">
          {user?.name?.charAt(0).toUpperCase()}
        </div>
      </div>
    </div>
  );
};

export default Topbar;
