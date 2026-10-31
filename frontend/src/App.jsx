import React, { useState, useEffect } from 'react';
import { Routes, Route, useLocation, useNavigate } from 'react-router-dom';
import Navbar from './components/Navbar';
import Home from './pages/Home';
import FieldList from './pages/FieldList';
import Auth from './pages/Auth';
import Contact from './pages/Contact';
import Payment from './pages/Payment';
import Dashboard from './pages/Dashboard';
import Profile from './pages/Profile';
import Matchmaking from './pages/Matchmaking';
import FloatingChatWidget from './components/FloatingChatWidget';

import { useTheme } from './context/ThemeContext';

function App() {
  const { theme } = useTheme();
  const [currentBgIndex, setCurrentBgIndex] = useState(0);
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState(null);

  const backgrounds = [
    "/soccer_bg.png",
    "/basketball_bg.png",
    "/tennis_bg.png"
  ];

  useEffect(() => {
    const storedUser = localStorage.getItem('user');
    if (storedUser) {
      try {
        const parsed = JSON.parse(storedUser);
        setUser(parsed);
        
        // Redirect Admin away from public pages
        const publicPaths = ['/', '/fields', '/contact', '/payment'];
        if (parsed.role_id === 1 && publicPaths.includes(location.pathname)) {
          navigate('/dashboard');
        }
      } catch (e) {
        localStorage.removeItem('user');
      }
    } else {
      setUser(null);
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    // Detect sport from URL
    const path = location.pathname;
    
    if (path === '/') {
      // Home page: Cycle background every 5 seconds
      const interval = setInterval(() => {
        setCurrentBgIndex((prevIndex) => (prevIndex + 1) % backgrounds.length);
      }, 5000);
      return () => clearInterval(interval);
    } 
    
    // Check for sport pages
    if (path.includes('/fields/soccer')) {
      setCurrentBgIndex(0);
    } else if (path.includes('/fields/basketball')) {
      setCurrentBgIndex(1);
    } else if (path.includes('/fields/tennis')) {
      setCurrentBgIndex(2);
    } else if (path.includes('/login')) {
      // Maybe keep a neutral login background or stay at current
      setCurrentBgIndex(0);
    }
    
    // If not Home, we don't return an interval so it stops cycling
  }, [location.pathname, backgrounds.length]);

  const isDashboard = location.pathname.startsWith('/dashboard');

  return (
    <div className={!isDashboard ? `container-fluid p-0 hero-container ${theme === 'light' ? 'light-mode' : ''}` : ''}>
      {/* Global Background Slider */}
      {!isDashboard && (
        <div className="bg-slider">
          {backgrounds.map((bg, index) => (
            <div 
              key={index}
              className={`bg-layer ${index === currentBgIndex ? 'active' : ''}`}
              style={{ backgroundImage: `url(${bg})` }}
            />
          ))}
          <div className="bg-overlay" style={{ background: theme === 'light' ? 'rgba(255,255,255,0.7)' : 'linear-gradient(rgba(0,0,0,0.4) 0%, rgba(0,0,0,0.7) 100%)' }}></div>
        </div>
      )}

      {!isDashboard && <Navbar />}
      <div className={!isDashboard ? "layout-content" : ""}>
        <Routes>
          <Route path="/" element={<Home bgIndex={currentBgIndex} />} />
          <Route path="/fields" element={<FieldList />} />
          <Route path="/fields/:sport" element={<FieldList />} />
          <Route path="/login" element={<Auth />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/payment" element={<Payment />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/matchmaking" element={<Matchmaking />} />
        </Routes>
      </div>

      {/* Floating AI Booking & Voice Assistant Widget */}
      {!isDashboard && <FloatingChatWidget />}
    </div>
  );
}

export default App;
