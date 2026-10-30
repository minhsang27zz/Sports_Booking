import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import axios from 'axios';
import { useLanguage } from '../context/LanguageContext';
import { API_BASE_URL } from '../utils/apiConfig';

const Home = ({ bgIndex }) => {
  const { t } = useLanguage();
  const [backendStatus, setBackendStatus] = useState('...');
  const navigate = useNavigate();

  // Hero images for different sports
  const heroImages = [
    "/soccer_ball_hero.png",
    "/basketball_ball_hero.png",
    "/tennis_ball_hero.png"
  ];

  useEffect(() => {
    // Check backend connection
    axios.get(`${API_BASE_URL}/api/test`)
      .then(response => setBackendStatus(response.data.message))
      .catch(() => setBackendStatus('Error!'));
  }, []);

  return (
    <div className="container d-flex align-items-center hero-content-wrapper px-3 px-sm-4" style={{ minHeight: '100vh', paddingTop: 'clamp(90px, 14vh, 150px)', paddingBottom: '60px', position: 'relative', zIndex: 5 }}>
        <div className="row align-items-center w-100 m-0">
          <div className="col-lg-7 text-start p-0">
            <span className="badge-text">{t('home.badge')}</span>
            <h1 className="hero-title">
              {t('home.title_1')}<br />
              <span>{t('home.title_2')}</span>{t('home.title_3')}
            </h1>
            <p className="hero-subtitle">
              {t('home.subtitle')}
            </p>
            
            <div className="d-flex flex-column flex-sm-row gap-3 mt-4 mt-sm-5" style={{ maxWidth: '420px' }}>
              <button className="btn-cta-primary shadow-lg" onClick={() => navigate('/fields')}>{t('fields.book_now')}</button>
              <button className="btn-cta-outline" onClick={() => navigate('/fields')}>{t('home.btn_list')}</button>
            </div>

            {/* Status Indicator */}
            <div className="mt-4 mt-sm-5 small" style={{color: 'rgba(255,255,255,0.4)'}}>
              Network: <span className={backendStatus.includes('Error') ? 'text-danger' : 'text-success fw-bold'}>{backendStatus}</span>
            </div>
          </div>
          
          <div className="col-lg-5 text-center d-none d-lg-block">
            <div className="hero-image-wrapper">
              {heroImages.map((img, index) => (
                <img 
                  key={index}
                  src={img} 
                  alt="Sports Hero" 
                  className={`sports-hero-img img-fluid ${index === bgIndex ? 'active' : ''}`} 
                />
              ))}
            </div>
          </div>
        </div>
      </div>
  );
};

export default Home;
