'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { Overlay } from '@/components/ui/Overlay';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import type {
  Scene3DAnimationId,
  Scene3DAssetId,
  Scene3DBackdropId,
  Scene3DLightingId,
  ThemeScene3D,
} from '@/lib/theme/scene3d';
import {
  SCENE_3D_ANIMATION_METADATA_LIST,
  SCENE_3D_ASSET_METADATA_LIST,
  SCENE_3D_BACKDROP_METADATA_LIST,
  SCENE_3D_LIGHTING_METADATA_LIST,
} from '@/lib/theme/scene3dPresets';
import { AssetFallbackSvg } from './AssetFallbackSvg';

type CustomizerTab = 'asset' | 'motion' | 'lighting' | 'backdrop';

const TABS: Array<{ id: CustomizerTab; label: string }> = [
  { id: 'asset', label: 'Asset' },
  { id: 'motion', label: 'Motion' },
  { id: 'lighting', label: 'Lighting' },
  { id: 'backdrop', label: 'Backdrop' },
];

const MOBILE_MODAL_BREAKPOINT = 640;

function isMobileDrawerViewport(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  if (typeof window.innerWidth === 'number' && window.innerWidth > 0) {
    return window.innerWidth < MOBILE_MODAL_BREAKPOINT;
  }
  if (typeof window.matchMedia === 'function') {
    try {
      return !window.matchMedia(`(min-width: ${MOBILE_MODAL_BREAKPOINT}px)`).matches;
    } catch {
      return false;
    }
  }
  return false;
}

export interface SceneCustomizerDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  triggerRef?: RefObject<HTMLElement | null>;
  activeScene: ThemeScene3D;
  primaryColor: string;
  secondaryColor: string;
  onSelectAsset: (asset: Scene3DAssetId) => void;
  onSelectAnimation: (animation: Scene3DAnimationId) => void;
  onSelectLighting: (lighting: Scene3DLightingId) => void;
  onSelectBackdrop: (backdrop: Scene3DBackdropId) => void;
  onResetDefaults: () => void;
  isAdmin: boolean;
  hasUnsavedChanges?: boolean;
  prefersReducedMotion?: boolean;
  isSaving?: boolean;
  saveStatus?: { type: 'idle' | 'info' | 'success' | 'error'; message: string };
  onSaveForGuests?: () => void;
  bottomPaddingClass?: string;
}

function TabIcon({ tab }: { tab: CustomizerTab }) {
  const common = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };

  if (tab === 'asset') {
    return (
      <svg {...common}>
        <path d="M12 2.5 20 7v10l-8 4.5L4 17V7l8-4.5Z" />
        <path d="M12 12 20 7" />
        <path d="M12 12v9.5" />
        <path d="M12 12 4 7" />
      </svg>
    );
  }
  if (tab === 'motion') {
    return (
      <svg {...common}>
        <circle cx="15" cy="9" r="5" />
        <path d="M10.5 13.5a5 5 0 1 1-4-4" />
        <path d="M6.5 17.5a5 5 0 0 1-2.5-4.3" />
      </svg>
    );
  }
  if (tab === 'lighting') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2.5M12 19.5V22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M2 12h2.5M19.5 12H22M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8" />
      </svg>
    );
  }
  return (
    <svg {...common}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 15-4.5-4.5L7 20" />
    </svg>
  );
}

function MotionBadgeIcon({ animationId }: { animationId: Scene3DAnimationId }) {
  const common = {
    width: 22,
    height: 22,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true as const,
  };

  switch (animationId) {
    case 'classic-spin':
      return (
        <svg {...common}>
          <path d="M21 12a9 9 0 1 1-3-6.7" />
          <path d="M21 3v6h-6" />
        </svg>
      );
    case 'gentle-float':
      return (
        <svg {...common}>
          <path d="M4 14c2-2 4-2 6 0s4 2 6 0 4-2 4 0" />
          <path d="M12 4v6" />
          <path d="m9 7 3-3 3 3" />
        </svg>
      );
    case 'heartbeat-pulse':
      return (
        <svg {...common}>
          <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
        </svg>
      );
    case 'waltz-orbit':
      return (
        <svg {...common}>
          <ellipse cx="12" cy="12" rx="9" ry="4.5" transform="rotate(-25 12 12)" />
          <circle cx="12" cy="12" r="2" />
        </svg>
      );
    case 'still-monument':
      return (
        <svg {...common}>
          <path d="M6 20h12" />
          <path d="M8 20V8l4-4 4 4v12" />
        </svg>
      );
  }
}

export function SceneCustomizerDrawer({
  isOpen,
  onClose,
  triggerRef,
  activeScene,
  primaryColor,
  secondaryColor,
  onSelectAsset,
  onSelectAnimation,
  onSelectLighting,
  onSelectBackdrop,
  onResetDefaults,
  isAdmin,
  hasUnsavedChanges = false,
  prefersReducedMotion = false,
  isSaving = false,
  saveStatus = { type: 'idle', message: '' },
  onSaveForGuests,
  bottomPaddingClass = 'pb-6',
}: SceneCustomizerDrawerProps) {
  const [activeTab, setActiveTab] = useState<CustomizerTab>('asset');
  const [isMobileModal, setIsMobileModal] = useState<boolean>(() => isMobileDrawerViewport());
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const updateViewport = () => {
      setIsMobileModal(isMobileDrawerViewport());
    };
    updateViewport();
    window.addEventListener('resize', updateViewport);
    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia(`(min-width: ${MOBILE_MODAL_BREAKPOINT}px)`)
        : null;
    mediaQuery?.addEventListener?.('change', updateViewport);
    return () => {
      window.removeEventListener('resize', updateViewport);
      mediaQuery?.removeEventListener?.('change', updateViewport);
    };
  }, []);

  useEffect(() => {
    if (!isOpen || isMobileModal) return;
    closeButtonRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isMobileModal, onClose]);

  if (!isOpen) {
    return null;
  }

  const drawerContent = (
    <>
      {/* Top Header & Tabs */}
      <div className="flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2
              id="scene-customizer-title"
              className="font-serif text-xl font-medium tracking-tight text-[#e6e1e5]"
            >
              Customize Scene
            </h2>
            <p className="mt-1 text-xs text-[#d0c5af]">3D Centerpiece Studio</p>
            {isMobileModal && (
              <p
                id="scene-customizer-dismiss-hint"
                className="mt-1 text-[11px] leading-snug text-[#b8afa0]"
              >
                Press Escape or tap outside to return to the 3D scene
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {isAdmin && hasUnsavedChanges && (
              <span
                data-testid="scene-unsaved-badge"
                className="whitespace-nowrap rounded-full border border-white/15 bg-[#2b292d]/90 px-2.5 py-1 text-[11px] font-medium tracking-wide text-[#e6e1e5]"
              >
                Unsaved changes
              </span>
            )}
            <button
              ref={closeButtonRef}
              type="button"
              onClick={onClose}
              aria-label="Close customize scene drawer"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#d0c5af] transition-colors hover:bg-white/10 hover:text-[#e6e1e5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] focus-visible:ring-offset-2 focus-visible:ring-offset-[#201f22]"
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18" />
                <path d="m6 6 12 12" />
              </svg>
            </button>
          </div>
        </div>

        <SegmentedTabs<CustomizerTab>
          variant="custom"
          aria-label="Scene customization tabs"
          idPrefix="scene"
          panelId="scene-customizer-panel"
          tabListClassName="grid grid-cols-4 gap-1 border-b border-white/10"
          value={activeTab}
          onChange={setActiveTab}
          tabs={TABS.map((tab) => {
            const isSelected = activeTab === tab.id;
            return {
              value: tab.id,
              id: `scene-tab-${tab.id}`,
              label: tab.label,
              icon: <TabIcon tab={tab.id} />,
              className: `flex flex-col items-center gap-1 border-b-2 pb-2 pt-1 text-xs font-medium tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] ${
                isSelected
                  ? 'border-[#f2ca50] font-semibold text-[#f2ca50]'
                  : 'border-transparent text-[#d0c5af] hover:text-[#e6e1e5]'
              }`,
            };
          })}
        />
      </div>

      {/* Middle Scrollable Panel */}
      <SegmentedTabPanel
        id="scene-customizer-panel"
        tabId={`scene-tab-${activeTab}`}
        className="flex-1 overflow-y-auto py-4 pr-1 focus-visible:ring-[#f2ca50]"
      >
        {activeTab === 'asset' && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              {SCENE_3D_ASSET_METADATA_LIST.map((preset) => {
                const isSelected = activeScene.asset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectAsset(preset.id)}
                    className={`group flex flex-col items-center justify-center gap-2 rounded-xl p-3.5 text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] ${
                      isSelected
                        ? 'border-2 border-[#d4af37] bg-[#d4af37]/15 shadow-lg'
                        : 'border border-white/15 bg-[#2b292d]/70 hover:bg-[#3a383c]/60'
                    }`}
                  >
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                        isSelected
                          ? 'bg-[#d4af37]/20 text-[#f2ca50]'
                          : 'bg-[#363438]/80 text-[#d0c5af] group-hover:text-[#e6e1e5]'
                      }`}
                    >
                      <AssetFallbackSvg
                        assetPreset={preset.id}
                        primaryColor={isSelected ? '#f2ca50' : primaryColor}
                        secondaryColor={isSelected ? '#ffe088' : secondaryColor}
                        width={24}
                        height={24}
                      />
                    </div>
                    <span
                      className={`text-xs font-medium leading-tight ${
                        isSelected ? 'text-[#f2ca50]' : 'text-[#e6e1e5]'
                      }`}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-[#d0c5af]">
              All presets are optimized for smooth mobile frame rates.
            </p>
          </div>
        )}

        {activeTab === 'motion' && (
          <div className="flex flex-col gap-4">
            {prefersReducedMotion && (
              <LiveStatusRegion
                visuallyHidden={false}
                data-testid="scene-customizer-reduced-motion-notice"
                className="flex items-start gap-2.5 rounded-xl border border-[#d4af37]/35 bg-[#2b292d]/80 p-3 text-xs leading-relaxed text-[#e6e1e5]"
              >
                <Icon
                  name="Info"
                  size={16}
                  className="mt-0.5 shrink-0 text-[#f2ca50]"
                  aria-hidden="true"
                />
                <span>
                  Reduced motion is active in your browser. Scene motion stays paused to respect
                  your preference.
                </span>
              </LiveStatusRegion>
            )}
            <div className="grid grid-cols-2 gap-3">
              {SCENE_3D_ANIMATION_METADATA_LIST.map((preset) => {
                const isSelected = activeScene.animation === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectAnimation(preset.id)}
                    className={`group flex flex-col items-center justify-center gap-2 rounded-xl p-3.5 text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] ${
                      isSelected
                        ? 'border-2 border-[#d4af37] bg-[#d4af37]/15 shadow-lg'
                        : 'border border-white/15 bg-[#2b292d]/70 hover:bg-[#3a383c]/60'
                    }`}
                  >
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                        isSelected
                          ? 'bg-[#d4af37]/20 text-[#f2ca50]'
                          : 'bg-[#363438]/80 text-[#d0c5af] group-hover:text-[#e6e1e5]'
                      }`}
                    >
                      <MotionBadgeIcon animationId={preset.id} />
                    </div>
                    <span
                      className={`text-xs font-medium leading-tight ${
                        isSelected ? 'text-[#f2ca50]' : 'text-[#e6e1e5]'
                      }`}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-[#d0c5af]">
              Motion automatically pauses when reduced motion or Pause Animation is active.
            </p>
          </div>
        )}

        {activeTab === 'lighting' && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              {SCENE_3D_LIGHTING_METADATA_LIST.map((preset) => {
                const isSelected = activeScene.lighting === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectLighting(preset.id)}
                    className={`group flex flex-col items-center justify-center gap-2.5 rounded-xl p-3.5 text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] ${
                      isSelected
                        ? 'border-2 border-[#d4af37] bg-[#d4af37]/15 shadow-lg'
                        : 'border border-white/15 bg-[#2b292d]/70 hover:bg-[#3a383c]/60'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 rounded-lg bg-[#141316]/80 px-2.5 py-2">
                      {preset.swatchColors.map((swatch, idx) => (
                        <span
                          key={`${preset.id}-swatch-${idx}`}
                          aria-hidden="true"
                          className="h-4 w-4 rounded-full border border-white/25 shadow-sm"
                          style={{ backgroundColor: swatch }}
                        />
                      ))}
                    </div>
                    <span
                      className={`text-xs font-medium leading-tight ${
                        isSelected ? 'text-[#f2ca50]' : 'text-[#e6e1e5]'
                      }`}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-[#d0c5af]">
              Bloom and reflections step down automatically on low-power devices.
            </p>
          </div>
        )}

        {activeTab === 'backdrop' && (
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              {SCENE_3D_BACKDROP_METADATA_LIST.map((preset) => {
                const isSelected = activeScene.backdrop === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectBackdrop(preset.id)}
                    className={`group flex flex-col items-center justify-center gap-2.5 rounded-xl p-3.5 text-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50] ${
                      isSelected
                        ? 'border-2 border-[#d4af37] bg-[#d4af37]/15 shadow-lg'
                        : 'border border-white/15 bg-[#2b292d]/70 hover:bg-[#3a383c]/60'
                    }`}
                  >
                    <div
                      aria-hidden="true"
                      className="h-10 w-full rounded-lg border border-white/20 shadow-inner"
                      style={{ background: preset.swatchGradient }}
                    />
                    <span
                      className={`text-xs font-medium leading-tight ${
                        isSelected ? 'text-[#f2ca50]' : 'text-[#e6e1e5]'
                      }`}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs leading-relaxed text-[#d0c5af]">
              Matching backdrop gradients also power the 2D fallback view.
            </p>
          </div>
        )}
      </SegmentedTabPanel>

      {/* Sticky Footer */}
      <div className="flex flex-col gap-2 border-t border-white/10 pt-4">
        {(() => {
          const resolvedStatusType =
            saveStatus.type === 'idle' && isAdmin && hasUnsavedChanges ? 'info' : saveStatus.type;
          const resolvedStatusMessage =
            saveStatus.type === 'idle' && isAdmin && hasUnsavedChanges
              ? 'Unsaved changes. Click Save for Guests to apply.'
              : saveStatus.message;
          return (
            <div
              role="status"
              aria-live="polite"
              data-testid="scene-save-status"
              className={`min-h-[1rem] text-xs ${
                resolvedStatusType === 'error'
                  ? 'text-[#ffb4ab]'
                  : resolvedStatusType === 'success'
                    ? 'text-[#f2ca50]'
                    : resolvedStatusType === 'info'
                      ? 'text-[#d0c5af]'
                      : 'sr-only'
              }`}
            >
              {resolvedStatusMessage}
            </div>
          );
        })()}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onResetDefaults}
            className="flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-[#d0c5af] transition-colors hover:bg-white/10 hover:text-[#e6e1e5] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50]"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
            </svg>
            <span>Reset Defaults</span>
          </button>

          {isAdmin ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={onSaveForGuests}
              className="rounded-lg border border-[#d4af37]/40 bg-[#8d1d20] px-4 py-2 text-sm font-medium text-[#e6e1e5] shadow-lg transition-colors hover:bg-[#a12226] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f2ca50]"
            >
              {isSaving ? 'Saving…' : 'Save for Guests'}
            </button>
          ) : (
            <span className="text-right text-[11px] text-[#d0c5af]">
              Admin login required to save
            </span>
          )}
        </div>
      </div>
    </>
  );

  if (isMobileModal) {
    return (
      <Overlay
        isOpen={isOpen}
        onClose={onClose}
        id="scene-customizer-drawer"
        modal
        role="dialog"
        aria-modal={true}
        aria-labelledby="scene-customizer-title"
        aria-describedby="scene-customizer-dismiss-hint"
        triggerRef={triggerRef}
        animationType="fade"
        layoutClassName="fixed inset-0 z-[70] flex justify-end"
        className={`flex h-full w-[calc(100%-30px)] max-w-[360px] flex-col justify-between rounded-l-xl border-l border-white/15 bg-[#201f22]/95 px-5 pt-6 ${bottomPaddingClass} text-[#e6e1e5] shadow-[-16px_0_40px_rgba(0,0,0,0.65)] backdrop-blur-xl`}
      >
        <div data-testid="scene-customizer-drawer" className="flex h-full flex-col justify-between">
          {drawerContent}
        </div>
      </Overlay>
    );
  }

  return (
    <aside
      id="scene-customizer-drawer"
      aria-labelledby="scene-customizer-title"
      data-testid="scene-customizer-drawer"
      className={`fixed right-0 top-0 z-[70] flex h-full w-full max-w-[360px] flex-col justify-between rounded-l-xl border-l border-white/15 bg-[#201f22]/90 px-6 pt-6 ${bottomPaddingClass} text-[#e6e1e5] shadow-2xl backdrop-blur-xl`}
    >
      {drawerContent}
    </aside>
  );
}
