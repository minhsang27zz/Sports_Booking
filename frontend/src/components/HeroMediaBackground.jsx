import React, { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '../utils/apiConfig';

const CLEAN_SPORT_BACKGROUNDS = {
  football: '/soccer_bg.png',
  badminton: '/badminton_bg.png',
  basketball: '/basketball_bg.png',
  tennis: '/tennis_bg.png',
  pickleball: '/tennis_bg.png',
  brand: '/soccer_bg.png',
};

function stripDiacritics(input) {
  return String(input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function detectSportMediaKey(sportTypes, fallbackText = '') {
  const list = Array.isArray(sportTypes)
    ? sportTypes
    : typeof sportTypes === 'string' && sportTypes.trim()
    ? sportTypes.split(/[,;|]/)
    : [];

  const combined = [...list, fallbackText].map(stripDiacritics).join(' ');
  if (combined.includes('cau long') || combined.includes('badminton')) return 'badminton';
  if (combined.includes('bong ro') || combined.includes('basketball')) return 'basketball';
  if (combined.includes('pickleball')) return 'pickleball';
  if (combined.includes('tennis') || combined.includes('quan vot')) return 'tennis';
  if (
    combined.includes('bong da') ||
    combined.includes('football') ||
    combined.includes('soccer') ||
    combined.includes('futsal')
  ) {
    return 'football';
  }
  return 'brand';
}

export function resolveRemoteMediaUrl(url) {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const clean = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${API_BASE_URL}${clean}`;
}

/**
 * Resolves a clean text-free high-res background image for a Hero slide.
 * NEVER returns AI-generated posters with baked-in text.
 * Only permits explicit admin-uploaded clean wide banners when posterSource === 'CUSTOM_UPLOAD'.
 */
export function resolveCleanHeroPhoto({ slideKind, banner, sportTypes, headline }) {
  const sportKey = detectSportMediaKey(sportTypes, headline);
  const localFallback = CLEAN_SPORT_BACKGROUNDS[sportKey] || CLEAN_SPORT_BACKGROUNDS.brand;

  if (slideKind === 'BRAND' || !banner) {
    return {
      photoUrl: localFallback,
      localFallback,
      sportKey,
    };
  }

  const posterSource = String(banner.posterSource || banner.poster_source || '')
    .trim()
    .toUpperCase();
  const wideCustomUrl =
    posterSource === 'CUSTOM_UPLOAD'
      ? resolveRemoteMediaUrl(banner.bannerWideUrl || banner.banner_wide_url)
      : null;

  return {
    photoUrl: wideCustomUrl || localFallback,
    localFallback,
    sportKey,
  };
}

function parseBannerMetadata(banner) {
  const raw =
    banner?.eventMetadata ??
    banner?.event_metadata ??
    banner?.eventMetadataJson ??
    banner?.event_metadata_json;
  if (!raw) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
}

/**
 * Hybrid Clean-Text Hero Media Background (2-level local video priority, ZERO external stock URLs):
 * 1) Campaign's own uploaded video (`banner.videoUrl || banner.video_url || bannerMeta.video_url`)
 * 2) Homepage default background video (`heroMediaConfig.default_background_video_url`)
 *    when `heroMediaConfig.enabled !== false` AND (`slideKind !== 'PROMOTION' || heroMediaConfig.apply_to_promotions !== false`)
 * 3) Local crisp sport photo with smooth Ken Burns zoom fallback.
 * - Imperatively plays/unmutes ONLY while active and always mutes + pauses hidden slides (zero audio overlap).
 * - Preserves refined left-side contrast gradient so typography pops while center & right video stay vivid.
 */
const HeroMediaBackground = ({
  slideId,
  slideKind, // 'BRAND' | 'PROMOTION' | 'TOURNAMENT' | 'COMPETITION' | 'EVENT' | 'ANNOUNCEMENT'
  banner,
  sportTypes,
  headline,
  isActive,
  isMuted = true,
  onVideoActiveChange,
  durationMs = 7000,
  reducedMotion = false,
  heroMediaConfig = null,
}) => {
  const videoRef = useRef(null);
  const isMutedRef = useRef(isMuted);
  isMutedRef.current = isMuted;

  const [photoFailed, setPhotoFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoReady, setVideoReady] = useState(false);

  const { photoUrl, localFallback } = resolveCleanHeroPhoto({
    slideKind,
    banner,
    sportTypes,
    headline,
  });

  const bannerMeta = parseBannerMetadata(banner);
  const campaignUploadedVideoUrl = resolveRemoteMediaUrl(
    banner?.videoUrl ||
      banner?.video_url ||
      bannerMeta?.video_url ||
      bannerMeta?.videoUrl ||
      banner?.ambientVideoUrl ||
      banner?.ambient_video_url
  );

  // Clean 2-level backdrop video priority (ZERO external links, NO per-sport fallback clutter):
  // 1) Campaign's own uploaded video
  // 2) Homepage default background video (respecting enabled & apply_to_promotions toggles)
  const heroEnabled = heroMediaConfig ? heroMediaConfig.enabled !== false : true;
  const applyToPromos = heroMediaConfig ? heroMediaConfig.apply_to_promotions !== false : true;
  const defaultUploadedUrl = heroEnabled
    ? resolveRemoteMediaUrl(heroMediaConfig?.default_background_video_url || null)
    : null;
  const allowDefaultVideoOnSlide = slideKind !== 'PROMOTION' || applyToPromos;

  const videoSrc = !reducedMotion
    ? campaignUploadedVideoUrl || (allowDefaultVideoOnSlide ? defaultUploadedUrl : null)
    : null;

  useEffect(() => {
    setPhotoFailed(false);
    setVideoFailed(false);
    setVideoReady(false);
  }, [slideId, photoUrl, videoSrc]);

  const effectivePhotoSrc = photoFailed ? localFallback : photoUrl;
  const showVideoLayer = Boolean(videoSrc && !videoFailed && !reducedMotion);
  const hasVideoReady = Boolean(showVideoLayer && videoReady);
  const runKenBurns = Boolean(isActive && !reducedMotion && !hasVideoReady);

  // Notify parent when active slide's video readiness changes so audio toggle shows accurately
  useEffect(() => {
    if (!isActive || typeof onVideoActiveChange !== 'function') return;
    onVideoActiveChange(hasVideoReady);
  }, [isActive, hasVideoReady, slideId, onVideoActiveChange]);

  // Imperatively sync muted state without restarting playback; hidden slides are ALWAYS muted
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid) return;
    const shouldMute = Boolean(isMuted || !isActive);
    vid.muted = shouldMute;
    if (!shouldMute && vid.volume === 0) {
      vid.volume = 1;
    }
  }, [isMuted, isActive, videoSrc, showVideoLayer]);

  // Imperatively play ONLY when active & pause + mute hidden slides to save RAM/CPU and prevent audio overlap
  useEffect(() => {
    const vid = videoRef.current;
    if (!vid || !videoSrc || videoFailed || reducedMotion) return;

    if (isActive) {
      vid.muted = Boolean(isMutedRef.current);
      if (vid.readyState >= 2) {
        setVideoReady(true);
      }
      const playPromise = vid.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {
          // If unmuted autoplay is blocked on slide transition, fall back to muted playback rather than failing
          if (!vid.muted) {
            vid.muted = true;
            const retryPromise = vid.play();
            if (retryPromise && typeof retryPromise.catch === 'function') {
              retryPromise.catch(() => setVideoFailed(true));
            }
          } else {
            setVideoFailed(true);
          }
        });
      }
    } else {
      try {
        vid.muted = true;
        vid.pause();
      } catch {
        // ignore pause errors
      }
    }
  }, [isActive, videoSrc, videoFailed, reducedMotion]);

  return (
    <div
      aria-hidden="true"
      className={`absolute inset-0 overflow-hidden transition-opacity duration-700 ease-out ${
        isActive ? 'opacity-100 z-[1]' : 'opacity-0 z-0 pointer-events-none'
      }`}
    >
      {/* Clean High-Res Sport Photo Base Layer (Zero black screen, smooth Ken Burns zoom) */}
      <img
        src={effectivePhotoSrc}
        alt=""
        onError={() => {
          if (!photoFailed && effectivePhotoSrc !== localFallback) {
            setPhotoFailed(true);
          }
        }}
        draggable={false}
        className="w-full h-full object-cover object-center select-none"
        style={{
          transform: runKenBurns ? 'scale(1.07)' : 'scale(1)',
          transition: runKenBurns
            ? `transform ${durationMs}ms cubic-bezier(0.22, 0.61, 0.36, 1)`
            : 'transform 400ms ease-out',
          willChange: runKenBurns ? 'transform' : 'auto',
        }}
      />

      {/* Ambient Backdrop Video Layer (Fades in cleanly onCanPlay; seamless fallback on error) */}
      {showVideoLayer && (
        <video
          ref={videoRef}
          src={videoSrc}
          poster={effectivePhotoSrc}
          muted={Boolean(isMuted || !isActive)}
          loop
          playsInline
          preload={isActive ? 'auto' : 'metadata'}
          onCanPlay={() => setVideoReady(true)}
          onPlaying={() => setVideoReady(true)}
          onError={() => {
            setVideoFailed(true);
            setVideoReady(false);
          }}
          className={`absolute inset-0 w-full h-full object-cover object-center transition-opacity duration-700 ${
            videoReady ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}

      {/* Contrast Protection Overlay 1: Tight left-edge vignette so left text pops while center & right video stay vivid */}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(90deg, rgba(2,6,23,0.92) 0%, rgba(2,6,23,0.68) 30%, rgba(2,6,23,0.22) 54%, rgba(2,6,23,0) 76%)',
        }}
      />

      {/* Contrast Protection Overlay 2: Smooth bottom-to-top grounding + subtle top navbar readability */}
      <div className="absolute inset-0 bg-gradient-to-t from-[#060b13] via-[#060b13]/25 to-slate-950/35" />
    </div>
  );
};

export default HeroMediaBackground;
