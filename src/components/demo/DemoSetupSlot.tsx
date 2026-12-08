'use client';

import type React from 'react';
import LazySetupWizard from '@/components/setup/LazySetupWizard';

interface DemoSetupSlotProps {
  className?: string;
  resetCounter?: number;
  onDemoComplete?: () => void;
}

export function DemoSetupSlot({
  className,
  resetCounter = 0,
  onDemoComplete,
}: DemoSetupSlotProps): React.JSX.Element | null {
  return (
    <div className={className}>
      <LazySetupWizard
        key={`demo-setup-${resetCounter}`}
        onDemoComplete={onDemoComplete}
      />
    </div>
  );
}
