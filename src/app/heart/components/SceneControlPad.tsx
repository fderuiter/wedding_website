'use client';

import type React from 'react';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { cn } from '@/utils/cn';

interface SceneControlPadProps {
  assetNoun: string;
  assetTitle: string;
  onMove: (dx: number, dy: number, directionLabel: string) => void;
  showBreakAction?: boolean;
  isBroken?: boolean;
  onToggleBreak?: () => void;
  controlsBottomClass?: string;
  controlsRightClass?: string;
}

const DIRECTION_BUTTON_STYLE = {
  '--btn-ghost-bg': 'rgba(28, 25, 23, 0.92)',
  '--btn-ghost-text': '#ffffff',
  '--btn-ghost-hover-bg': 'rgba(41, 37, 36, 0.96)',
  '--btn-focus-ring': '#ffffff',
  borderRadius: '0.5rem',
  padding: 0,
} as React.CSSProperties;

const BREAK_BUTTON_STYLE = {
  '--btn-ghost-bg': 'rgba(28, 25, 23, 0.92)',
  '--btn-ghost-text': '#fecdd3',
  '--btn-ghost-hover-bg': 'rgba(41, 37, 36, 0.96)',
  '--btn-focus-ring': '#fda4af',
  borderRadius: '0.5rem',
  padding: 0,
} as React.CSSProperties;

const PAD_BUTTON_BASE_CLASS =
  'pointer-events-auto h-11 w-11 min-h-0 p-0 touch-manipulation rounded-lg shadow-lg backdrop-blur-sm active:scale-95 focus-visible:ring-offset-black forced-colors:border forced-colors:border-[ButtonText]';

const DIRECTION_BUTTON_CLASS = cn(PAD_BUTTON_BASE_CLASS, 'border border-white/25');
const BREAK_BUTTON_CLASS = cn(PAD_BUTTON_BASE_CLASS, 'border border-rose-400/70');

export function SceneControlPad({
  assetNoun,
  assetTitle,
  onMove,
  showBreakAction = false,
  isBroken = false,
  onToggleBreak,
  controlsBottomClass = 'bottom-16',
  controlsRightClass = 'right-4',
}: SceneControlPadProps) {
  const breakActionLabel = isBroken ? `Reconstruct ${assetNoun}` : `Break ${assetNoun}`;

  return (
    <div
      role="group"
      aria-label={`${assetTitle} movement controls`}
      className={cn(
        'pointer-events-none absolute z-30 grid grid-cols-3 gap-1.5 transition-all duration-300 motion-reduce:transition-none',
        controlsRightClass,
        controlsBottomClass,
      )}
    >
      <div aria-hidden="true" className="h-11 w-11" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Move ${assetNoun} up`}
        title={`Move ${assetNoun} up`}
        style={DIRECTION_BUTTON_STYLE}
        className={DIRECTION_BUTTON_CLASS}
        onClick={() => onMove(0, 1, 'Moved up')}
      >
        <Icon name="ArrowUp" size={18} />
      </Button>
      <div aria-hidden="true" className="h-11 w-11" />

      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Move ${assetNoun} left`}
        title={`Move ${assetNoun} left`}
        style={DIRECTION_BUTTON_STYLE}
        className={DIRECTION_BUTTON_CLASS}
        onClick={() => onMove(-1, 0, 'Moved left')}
      >
        <Icon name="ArrowLeft" size={18} />
      </Button>
      {showBreakAction ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={breakActionLabel}
          title={breakActionLabel}
          style={BREAK_BUTTON_STYLE}
          className={BREAK_BUTTON_CLASS}
          onClick={onToggleBreak}
        >
          <Icon name={isBroken ? 'RotateCw' : 'HeartCrack'} size={18} />
        </Button>
      ) : (
        <div aria-hidden="true" className="h-11 w-11" />
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Move ${assetNoun} right`}
        title={`Move ${assetNoun} right`}
        style={DIRECTION_BUTTON_STYLE}
        className={DIRECTION_BUTTON_CLASS}
        onClick={() => onMove(1, 0, 'Moved right')}
      >
        <Icon name="ArrowRight" size={18} />
      </Button>

      <div aria-hidden="true" className="h-11 w-11" />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={`Move ${assetNoun} down`}
        title={`Move ${assetNoun} down`}
        style={DIRECTION_BUTTON_STYLE}
        className={DIRECTION_BUTTON_CLASS}
        onClick={() => onMove(0, -1, 'Moved down')}
      >
        <Icon name="ArrowDown" size={18} />
      </Button>
      <div aria-hidden="true" className="h-11 w-11" />
    </div>
  );
}
