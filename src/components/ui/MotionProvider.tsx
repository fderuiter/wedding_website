'use client';

import React from 'react';
import { MotionConfig, MotionGlobalConfig } from 'framer-motion';

if (
  typeof window !== 'undefined' &&
  MotionGlobalConfig &&
  (window.navigator.userAgent.includes('HeadlessChrome') ||
    window.navigator.webdriver === true ||
    (typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches))
) {
  MotionGlobalConfig.skipAnimations = true;
}

interface MotionProviderProps {
  children: React.ReactNode;
}

/**
 * Route-scoped Framer Motion configuration wrapper.
 * Initializes reduced-motion and headless-browser animation guards only on routes
 * that actually render Framer Motion components, keeping framer-motion out of the
 * shared root layout bundle.
 */
export function MotionProvider({ children }: MotionProviderProps) {
  if (typeof MotionConfig === 'function') {
    return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
  }
  return <>{children}</>;
}
