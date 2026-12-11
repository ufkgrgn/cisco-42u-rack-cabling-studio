import { useEffect, useState } from 'react';

export type ViewportTier = 'mobile' | 'tablet' | 'desktop';

const MOBILE_MEDIA_QUERY = '(max-width: 767px)';
const TABLET_MEDIA_QUERY = '(min-width: 768px) and (max-width: 1023px)';
const DESKTOP_MEDIA_QUERY = '(min-width: 1024px)';

function getTierFromInnerWidth(): ViewportTier {
  if (typeof window === 'undefined') return 'desktop';
  const width = window.innerWidth;
  if (!Number.isFinite(width) || width >= 1024) return 'desktop';
  if (width >= 768) return 'tablet';
  return 'mobile';
}

export function resolveViewportTier(): ViewportTier {
  if (typeof window === 'undefined') return 'desktop';

  if (typeof window.matchMedia === 'function') {
    const mobileMql = window.matchMedia(MOBILE_MEDIA_QUERY);
    if (mobileMql.matches) return 'mobile';

    const tabletMql = window.matchMedia(TABLET_MEDIA_QUERY);
    if (tabletMql.matches) return 'tablet';

    const desktopMql = window.matchMedia(DESKTOP_MEDIA_QUERY);
    if (desktopMql.matches) return 'desktop';
  }

  return getTierFromInnerWidth();
}

export function useViewportTier(): ViewportTier {
  const [tier, setTier] = useState<ViewportTier>(() => resolveViewportTier());

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const updateTier = () => {
      setTier((prev) => {
        const next = resolveViewportTier();
        return prev === next ? prev : next;
      });
    };

    updateTier();

    const cleanups: Array<() => void> = [];

    if (typeof window.matchMedia === 'function') {
      const queries = [
        window.matchMedia(MOBILE_MEDIA_QUERY),
        window.matchMedia(TABLET_MEDIA_QUERY),
        window.matchMedia(DESKTOP_MEDIA_QUERY),
      ];

      for (const mql of queries) {
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', updateTier);
          cleanups.push(() => mql.removeEventListener('change', updateTier));
        } else if (typeof mql.addListener === 'function') {
          mql.addListener(updateTier);
          cleanups.push(() => mql.removeListener(updateTier));
        }
      }
    }

    window.addEventListener('resize', updateTier);
    cleanups.push(() => window.removeEventListener('resize', updateTier));

    return () => {
      for (const cleanup of cleanups) {
        cleanup();
      }
    };
  }, []);

  return tier;
}
