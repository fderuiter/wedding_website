import { useState, useEffect } from 'react';
import { useTheme } from '@/components/ThemeProvider';

export function useReducedMotion() {
  const { hasThemeProvider, isReducedMotion } = useTheme();
  const [osReduceMotion, setOsReduceMotion] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
  });

  useEffect(() => {
    if (hasThemeProvider) return;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;

    const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!mediaQuery?.addEventListener) return;

    const handleChange = (e: MediaQueryListEvent) => {
      setOsReduceMotion(e.matches);
    };

    mediaQuery.addEventListener('change', handleChange);

    return () => {
      mediaQuery.removeEventListener?.('change', handleChange);
    };
  }, [hasThemeProvider]);

  return hasThemeProvider ? isReducedMotion : osReduceMotion;
}
