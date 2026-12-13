import React from 'react';
import ActiveCampaignBannerSection from '../components/ActiveCampaignBannerSection';
import SportsNewsHomeSection from '../components/SportsNewsHomeSection';

const Home = () => {
  return (
    <main className="w-full min-h-screen bg-[#060b13] relative" style={{ zIndex: 5 }}>
      {/* Unified Full-Bleed Cinematic Hero Slider (Hybrid Ambient Video + Ken Burns Photo) */}
      <ActiveCampaignBannerSection />

      {/* Daily AI Sports News Bento Section (ZERO space when empty) */}
      <SportsNewsHomeSection />
    </main>
  );
};

export default Home;
