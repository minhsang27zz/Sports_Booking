import React from 'react';

const AdminLayout = ({ children }) => {
  return (
    <div className="relative flex h-screen w-full text-gray-300 font-sans overflow-hidden bg-slate-950">
      {/* Background Image */}
      <div 
        className="absolute inset-0 bg-cover bg-center bg-no-repeat z-0" 
        style={{ backgroundImage: "url('/soccer_bg.png')" }}
      />
      {/* Dark Overlay */}
      <div className="absolute inset-0 z-0" style={{ background: 'linear-gradient(to bottom, rgba(10,15,25,0.82) 0%, rgba(10,15,25,0.70) 50%, rgba(10,15,25,0.88) 100%)' }} />
      
      {/* Content */}
      <div className="relative z-10 flex h-full w-full">
        {children}
      </div>
    </div>
  );
};

export default AdminLayout;
