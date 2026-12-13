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
import EventsHub from './pages/EventsHub';
import TournamentDetail from './pages/TournamentDetail';
import LeaderboardPage from './pages/LeaderboardPage';
import UnsubscribePage from './pages/UnsubscribePage';
import SportsNewsHub from './pages/SportsNewsHub';
import SportsNewsDetail from './pages/SportsNewsDetail';
import FloatingChatWidget from './components/FloatingChatWidget';
import CampaignPosterQueueModal from './components/marketing/CampaignPosterQueueModal';

import { useTheme } from './context/ThemeContext';
import { captureAttributionFromUrl } from './utils/attributionTracker';
import { captureReferralFromUrl } from './utils/referralTracker';

function App() {
  const { theme } = useTheme();
  const [currentBgIndex, setCurrentBgIndex] = useState(0);
  const [hasTopTicker, setHasTopTicker] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState(() => {
    try {
      const storedUser = localStorage.getItem('user');
      if (!storedUser) return null;
      const parsed = JSON.parse(storedUser);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  });

  const backgrounds = [
    "/soccer_bg.png",
    "/basketball_bg.png",
    "/tennis_bg.png"
  ];

  useEffect(() => {
    const syncAuthUser = () => {
      const storedUser = localStorage.getItem('user');
      if (storedUser) {
        try {
          const parsed = JSON.parse(storedUser);
          if (parsed && typeof parsed === 'object') {
            setUser(parsed);

            // Redirect Admin away from public pages
            const publicPaths = ['/', '/fields', '/contact', '/payment'];
            if (Number(parsed.role_id) === 1 && publicPaths.includes(location.pathname)) {
              navigate('/dashboard');
            }
          } else {
            localStorage.removeItem('user');
            setUser(null);
          }
        } catch (e) {
          localStorage.removeItem('user');
          setUser(null);
        }
      } else {
        setUser(null);
      }
    };

    syncAuthUser();
    window.addEventListener('sporty:auth-changed', syncAuthUser);
    window.addEventListener('storage', syncAuthUser);
    return () => {
      window.removeEventListener('sporty:auth-changed', syncAuthUser);
      window.removeEventListener('storage', syncAuthUser);
    };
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
  const isPosterSuppressedRoute =
    isDashboard ||
    location.pathname.startsWith('/login') ||
    location.pathname.startsWith('/unsubscribe');

  // Capture stateless Last-Touch attribution params & 14-day referral code (?ref=...) on route/location changes
  useEffect(() => {
    captureAttributionFromUrl(location.search);
    captureReferralFromUrl(location.search, location.pathname);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (isDashboard) setHasTopTicker(false);
  }, [isDashboard]);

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

      {!isDashboard && <Navbar onTickerVisibilityChange={setHasTopTicker} />}
      <div
        className={!isDashboard ? "layout-content" : ""}
        style={
          !isDashboard && hasTopTicker
            ? { paddingTop: '48px', transition: 'padding-top 0.2s ease' }
            : { transition: 'padding-top 0.2s ease' }
        }
      >
        <Routes>
          <Route path="/" element={<Home bgIndex={currentBgIndex} user={user} />} />
          <Route path="/events" element={<EventsHub />} />
          <Route path="/events/:slug" element={<TournamentDetail />} />
          <Route path="/fields" element={<FieldList />} />
          <Route path="/fields/:sport" element={<FieldList />} />
          <Route path="/login" element={<Auth />} />
          <Route path="/contact" element={<Contact />} />
          <Route path="/payment" element={<Payment />} />
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/matchmaking" element={<Matchmaking />} />
          <Route path="/leaderboard" element={<LeaderboardPage />} />
          <Route path="/unsubscribe" element={<UnsubscribePage />} />
          <Route path="/news" element={<SportsNewsHub />} />
          <Route path="/news/:slug" element={<SportsNewsDetail />} />
        </Routes>
      </div>

      {/* Global Daily Campaign Poster Modal (logged-in customers only, resets at 00:00 VN midnight) */}
      {!isPosterSuppressedRoute && <CampaignPosterQueueModal user={user} />}

      {/* Floating AI Booking & Voice Assistant Widget */}
      {!isDashboard && <FloatingChatWidget />}
    </div>
  );
}

export default App;
