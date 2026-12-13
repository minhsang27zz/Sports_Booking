import { useState, useEffect, useCallback, useRef } from 'react';
import { trackBannerImpression, normalizeVariantKey } from '../utils/analyticsClient';

export interface UseBannerImpressionParams {
  campaignCode?: string | null;
  placement: string;
  variant?: string | null;
  enabled?: boolean;
  threshold?: number;
  dwellMs?: number;
}

/**
 * Valid Banner Impression Hook (>= 1000ms at >= 50% viewport visibility).
 * - Cancels pending timer immediately when element leaves viewport < 1000ms (zero fast-scroll spam).
 * - Fires trackBannerImpression() at most ONCE per continuous view cycle for the current
 *   (campaignCode, placement, variant), and re-arms automatically when the active campaign/variant changes.
 */
export function useBannerImpression({
  campaignCode,
  placement,
  variant = 'SINGLE',
  enabled = true,
  threshold = 0.5,
  dwellMs = 1000,
}: UseBannerImpressionParams): (node: HTMLElement | null) => void {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const firedKeyRef = useRef<string>('');
  const timerRef = useRef<number | null>(null);

  const refCallback = useCallback((node: HTMLElement | null) => {
    setElement(node);
  }, []);

  const cleanCode = String(campaignCode ?? '').trim();
  const cleanPlacement = String(placement ?? '').trim().toUpperCase();
  const cleanVariant = normalizeVariantKey(variant);
  const impressionKey = `${cleanCode}|${cleanPlacement}|${cleanVariant}`;

  useEffect(() => {
    // Re-arm whenever the observed banner identity changes (e.g. carousel slide switch)
    if (firedKeyRef.current !== impressionKey) {
      firedKeyRef.current = '';
    }

    const clearPendingTimer = () => {
      if (timerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    if (!enabled || !element || !cleanCode || !cleanPlacement || typeof window === 'undefined') {
      clearPendingTimer();
      return;
    }

    const scheduleFire = () => {
      if (firedKeyRef.current === impressionKey || timerRef.current !== null) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        if (firedKeyRef.current === impressionKey) return;
        firedKeyRef.current = impressionKey;
        trackBannerImpression({
          campaign_code: cleanCode,
          placement: cleanPlacement,
          variant: cleanVariant,
        });
      }, dwellMs);
    };

    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        clearPendingTimer();
      }
    };

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }

    if (typeof IntersectionObserver === 'undefined') {
      scheduleFire();
      return () => {
        clearPendingTimer();
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const isVisibleEnough = entry.isIntersecting && entry.intersectionRatio >= threshold;
        if (isVisibleEnough) {
          scheduleFire();
        } else {
          // Element left viewport (< 50%): cancel timer immediately AND allow re-arm on next view cycle
          clearPendingTimer();
          if (firedKeyRef.current === impressionKey) {
            firedKeyRef.current = '';
          }
        }
      },
      { threshold }
    );

    observer.observe(element);

    return () => {
      clearPendingTimer();
      observer.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [element, enabled, cleanCode, cleanPlacement, cleanVariant, impressionKey, threshold, dwellMs]);

  return refCallback;
}

export default useBannerImpression;
