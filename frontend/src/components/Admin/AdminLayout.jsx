import React from 'react';

const AdminLayout = ({ children }) => {
  return (
    <div className="relative flex h-screen w-full text-slate-200 font-sans overflow-hidden bg-[#060911]">
      {/* Subtle Background Image */}
      <div
        className="absolute inset-0 bg-cover bg-center bg-no-repeat z-0 opacity-20"
        style={{ backgroundImage: "url('/soccer_bg.png')" }}
      />

      {/* Deep Dark Enterprise Overlay & Radial Ambient Glows */}
      <div
        className="absolute inset-0 z-0"
        style={{
          background:
            'radial-gradient(circle at 15% 15%, rgba(16, 185, 129, 0.08) 0%, transparent 45%), radial-gradient(circle at 85% 80%, rgba(59, 130, 246, 0.07) 0%, transparent 45%), linear-gradient(180deg, rgba(6, 9, 17, 0.92) 0%, rgba(9, 13, 24, 0.88) 50%, rgba(6, 9, 17, 0.96) 100%)',
        }}
      />

      {/* Subtle Grid Pattern Overlay */}
      <div
        className="absolute inset-0 z-0 opacity-[0.03] pointer-events-none"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,1) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,1) 1px, transparent 1px)',
          backgroundSize: '36px 36px',
        }}
      />

      {/* Main Content Container */}
      <div className="relative z-10 flex h-full w-full overflow-hidden">
        {children}
      </div>
    </div>
  );
};

export default AdminLayout;
