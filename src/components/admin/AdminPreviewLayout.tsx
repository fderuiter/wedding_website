'use client';
import React, { useState, useEffect, useRef } from 'react';

import { useToast } from '@/components/ui/ToastProvider';
import { Icon } from '@/components/ui/Icon';
import { formatDate } from '@/utils/intl';
import { apiClient } from '@/features/admin';
import { withBasePath } from '@/lib/basePath';
import {
  extractSnapshotSummaryLabel,
  isAppConfigFeatureDelta,
} from '@/utils/versionSnapshots';

export interface AdminPreviewRoute {
  id: string;
  label: string;
  url: string;
  disabled?: boolean;
  disabledTitle?: string;
  disabledReason?: string;
  disabledActionLabel?: string;
  onDisabledAction?: () => void;
}

interface AdminPreviewLayoutProps {
  children: React.ReactNode;
  previewUrl: string;
  previewRoutes?: AdminPreviewRoute[];
  activePreviewRoute?: string;
  onPreviewRouteChange?: (url: string) => void;
  mobilePane?: 'editor' | 'preview';
  onMobilePaneChange?: (pane: 'editor' | 'preview') => void;
  draftData: any; // The current form state
  draftType: 'config' | 'content' | 'wedding-party' | 'attractions';
  entityId?: string; // e.g. 'global' or content node id
  onRestore?: () => void;
}

interface StudioVersionRecord {
  id: string;
  entityType?: string;
  entityId?: string;
  author?: string;
  createdAt: string | Date;
  summaryLabel?: string | null;
  restorable?: boolean;
  data?: unknown;
}

const SECTION_SCOPE_LABELS: Record<
  AdminPreviewLayoutProps['draftType'],
  { all: string; selected: string; entityType: string }
> = {
  config: { all: 'All Settings', selected: 'Selected Profile', entityType: 'AppConfig' },
  content: { all: 'All Content', selected: 'Selected Item', entityType: 'ContentNode' },
  'wedding-party': {
    all: 'All Members',
    selected: 'Selected Member',
    entityType: 'WeddingPartyMember',
  },
  attractions: { all: 'All Attractions', selected: 'Selected Card', entityType: 'Attraction' },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function buildHistoricalPreviewPayload(
  draftType: AdminPreviewLayoutProps['draftType'],
  liveDraftData: unknown,
  version: StudioVersionRecord
): unknown {
  const rawSnapshot = version.data;

  if (draftType === 'config') {
    const baseConfig = isPlainRecord(liveDraftData) ? liveDraftData : {};
    if (!isPlainRecord(rawSnapshot)) {
      return baseConfig;
    }
    const resolvedSnapshot =
      rawSnapshot.deleted === true && isPlainRecord(rawSnapshot.previous)
        ? rawSnapshot.previous
        : rawSnapshot;
    if (isAppConfigFeatureDelta(resolvedSnapshot)) {
      return {
        ...baseConfig,
        features: resolvedSnapshot.current,
      };
    }
    if (resolvedSnapshot.deleted === true) {
      return baseConfig;
    }
    return {
      ...baseConfig,
      ...resolvedSnapshot,
    };
  }

  const baseItems = Array.isArray(liveDraftData)
    ? liveDraftData.filter(
      (item): item is Record<string, unknown> =>
        isPlainRecord(item) && item.deleted !== true
    )
    : [];

  if (Array.isArray(rawSnapshot)) {
    return rawSnapshot.filter(
      (item): item is Record<string, unknown> =>
        isPlainRecord(item) && item.deleted !== true
    );
  }

  if (!isPlainRecord(rawSnapshot)) {
    return baseItems;
  }

  const targetId =
    typeof rawSnapshot.id === 'string' && rawSnapshot.id.trim().length > 0
      ? rawSnapshot.id
      : version.entityId;

  if (rawSnapshot.deleted === true) {
    return baseItems.filter((item) => item.id !== targetId && item.deleted !== true);
  }

  const normalizedSnapshot: Record<string, unknown> = {
    ...rawSnapshot,
    ...(targetId ? { id: targetId } : {}),
  };

  let replaced = false;
  const merged = baseItems.map((item) => {
    if (targetId && item.id === targetId) {
      replaced = true;
      return { ...item, ...normalizedSnapshot };
    }
    return item;
  });

  if (!replaced) {
    merged.push(normalizedSnapshot);
  }

  if (draftType === 'wedding-party') {
    merged.sort((a, b) => {
      const orderA = typeof a.order === 'number' ? a.order : 0;
      const orderB = typeof b.order === 'number' ? b.order : 0;
      return orderA - orderB;
    });
  }

  return merged;
}

function buildPreviewIframeSrc(previewUrl: string): string {
  const hashIndex = previewUrl.indexOf('#');
  const basePath = hashIndex >= 0 ? previewUrl.slice(0, hashIndex) : previewUrl;
  const hashFragment = hashIndex >= 0 ? previewUrl.slice(hashIndex) : '';
  const normalizedBase = withBasePath(basePath || '/');
  const separator = normalizedBase.includes('?') ? '&' : '?';
  return `${normalizedBase}${separator}preview=true${hashFragment}`;
}

export default function AdminPreviewLayout({ 
  children, 
  previewUrl, 
  previewRoutes,
  activePreviewRoute,
  onPreviewRouteChange,
  mobilePane,
  onMobilePaneChange,
  draftData, 
  draftType,
  entityId,
  onRestore
}: AdminPreviewLayoutProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [viewState, setViewState] = useState<'Live' | 'Draft' | 'Historical'>('Live');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [internalMobilePane, setInternalMobilePane] = useState<'editor' | 'preview'>('editor');
  const activeMobilePane = mobilePane ?? internalMobilePane;
  const selectMobilePane = (nextPane: 'editor' | 'preview') => {
    setInternalMobilePane(nextPane);
    onMobilePaneChange?.(nextPane);
  };
  const [internalPreviewRoute, setInternalPreviewRoute] = useState<string>(previewUrl);
  const desktopBtnRef = useRef<HTMLButtonElement>(null);
  const mobileBtnRef = useRef<HTMLButtonElement>(null);
  const routeBtnRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [versions, setVersions] = useState<StudioVersionRecord[]>([]);
  const [historyScope, setHistoryScope] = useState<'section' | 'entity'>(
    entityId ? 'entity' : 'section'
  );
  const [previewingVersionId, setPreviewingVersionId] = useState<string | null>(null);
  const contextKey = `${draftType}:${entityId ?? ''}`;
  const [prevContextKey, setPrevContextKey] = useState(contextKey);

  // Clear stale item-specific history state on entity or studio switches
  if (prevContextKey !== contextKey) {
    setPrevContextKey(contextKey);
    setVersions([]);
    setPreviewingVersionId(null);
    setHistoryScope(entityId ? 'entity' : 'section');
  }

  const handleViewportKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    current: 'desktop' | 'mobile',
  ) => {
    let next: 'desktop' | 'mobile' | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      next = current === 'desktop' ? 'mobile' : 'desktop';
    } else if (e.key === 'Home') {
      next = 'desktop';
    } else if (e.key === 'End') {
      next = 'mobile';
    }
    if (!next) return;
    e.preventDefault();
    setViewport(next);
    if (next === 'desktop') {
      desktopBtnRef.current?.focus();
    } else {
      mobileBtnRef.current?.focus();
    }
  };
  const [showVersions, setShowVersions] = useState(false);
  const { confirm, addToast } = useToast();

  const effectiveScope: 'section' | 'entity' =
    entityId && historyScope === 'entity' ? 'entity' : 'section';
  const scopeConfig = SECTION_SCOPE_LABELS[draftType];

  const postDraftToIframe = (payloadData: unknown = draftData) => {
    if (
      typeof window === 'undefined' ||
      !window.location?.origin ||
      !iframeRef.current?.contentWindow
    ) {
      return;
    }
    iframeRef.current.contentWindow.postMessage(
      {
        type: 'DRAFT_UPDATE',
        draftType,
        draftData: payloadData,
      },
      window.location.origin
    );
  };

  const displayViewState: 'Live' | 'Draft' | 'Historical' = showVersions
    ? 'Historical'
    : viewState;

  // Send draft updates to the iframe within 500ms unless actively previewing a historical snapshot
  useEffect(() => {
    if (!iframeRef.current || !iframeRef.current.contentWindow) return;
    if (showVersions && previewingVersionId) return;

    const timer = setTimeout(() => {
      setViewState('Draft');
      postDraftToIframe(draftData);
    }, 300); // 300ms debounce

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftData, draftType, showVersions, previewingVersionId]);

  useEffect(() => {
    if (!showVersions) return;

    let cancelled = false;
    const entityType = scopeConfig.entityType;
    const queryUrl =
      effectiveScope === 'entity' && entityId
        ? `/api/admin/versions?entityType=${entityType}&entityId=${encodeURIComponent(entityId)}`
        : `/api/admin/versions?entityType=${entityType}&includeData=true`;

    apiClient
      .get<any>(queryUrl)
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data)) {
          setVersions(data);
        } else if (data && Array.isArray(data.items)) {
          setVersions(data.items);
        } else {
          setVersions([]);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error(err);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [entityId, showVersions, effectiveScope, scopeConfig.entityType]);

  const handleRestore = async (versionId: string) => {
    if (!(await confirm('Are you sure you want to restore this version? This will instantly replace the Live content.'))) return;
    try {
      await apiClient.post(`/api/admin/versions/${versionId}/restore`);
      addToast('Restored successfully.', 'success');
      setPreviewingVersionId(null);
      setShowVersions(false);
      if (onRestore) onRestore();
    } catch (e: any) {
      addToast(e.message || 'Failed to restore.', 'error');
    }
  };

  const resolvedPreviewUrl =
    activePreviewRoute ??
    (previewRoutes && previewRoutes.length > 0 ? internalPreviewRoute : previewUrl);

  const activeRouteConfig = previewRoutes?.find((route) => route.url === resolvedPreviewUrl);
  const fallbackEnabledRoute = previewRoutes?.find((route) => !route.disabled);

  const selectPreviewRoute = (nextUrl: string) => {
    setInternalPreviewRoute(nextUrl);
    onPreviewRouteChange?.(nextUrl);
  };

  const handleRouteKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    index: number
  ) => {
    if (!previewRoutes || previewRoutes.length === 0) return;
    const count = previewRoutes.length;
    let nextIndex = index;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (index + 1) % count;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (index - 1 + count) % count;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = count - 1;
    } else {
      return;
    }
    e.preventDefault();
    const nextRoute = previewRoutes[nextIndex];
    selectPreviewRoute(nextRoute.url);
    routeBtnRefs.current[nextIndex]?.focus();
  };

  const iframeSrc = buildPreviewIframeSrc(resolvedPreviewUrl);

  return (
    <div
      data-testid="studio-split-pane"
      className="flex flex-col md:flex-row w-full bg-gray-100 dark:bg-gray-900 overflow-hidden"
      style={{
        height:
          'max(20rem, calc(100dvh - var(--header-h, 64px) - var(--sticky-bottom-extra, 0px)))',
      }}
    >
      {/* Mobile Full-Width Workspace Switcher */}
      <div
        role="tablist"
        aria-label="Studio workspace views"
        data-testid="studio-mobile-tabs"
        className="flex md:hidden w-full border-b border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 shrink-0 z-20"
      >
        <button
          id="studio-mobile-tab-editor"
          type="button"
          role="tab"
          aria-selected={activeMobilePane === 'editor'}
          aria-controls="studio-left-pane"
          data-testid="studio-mobile-tab-editor"
          onClick={() => selectMobilePane('editor')}
          className={`flex-1 py-3 px-4 text-sm font-semibold border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
            activeMobilePane === 'editor'
              ? 'border-primary text-primary bg-gray-50 dark:bg-gray-900/50'
              : 'border-transparent text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/50'
          }`}
        >
          Editor
        </button>
        <button
          id="studio-mobile-tab-preview"
          type="button"
          role="tab"
          aria-selected={activeMobilePane === 'preview'}
          aria-controls="studio-right-pane"
          data-testid="studio-mobile-tab-preview"
          onClick={() => selectMobilePane('preview')}
          className={`flex-1 py-3 px-4 text-sm font-semibold border-b-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
            activeMobilePane === 'preview'
              ? 'border-primary text-primary bg-gray-50 dark:bg-gray-900/50'
              : 'border-transparent text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/50'
          }`}
        >
          Live Preview
        </button>
      </div>

      {/* Editor Pane */}
      <div
        id="studio-left-pane"
        data-testid="studio-left-pane"
        data-scroll-region=""
        className={`${
          activeMobilePane === 'editor' ? 'flex' : 'hidden'
        } md:flex flex-col w-full md:w-1/2 flex-1 min-w-0 min-h-0 md:h-full overflow-y-auto md:border-r border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 shadow-xl z-10 relative`}
      >
        <div className="flex items-center justify-end px-4 sm:px-6 pt-3 pb-2 border-b border-gray-100 dark:border-gray-700/60 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (showVersions) {
                setPreviewingVersionId(null);
              }
              setShowVersions(!showVersions);
            }}
            className="px-3 py-1.5 bg-gray-200 dark:bg-gray-700 text-gray-800 dark:text-gray-100 rounded-lg text-sm font-semibold hover:bg-gray-300 dark:hover:bg-gray-600 transition-colors"
          >
            {showVersions ? 'Hide History' : 'Version History'}
          </button>
        </div>

        <div
          data-testid="studio-history-pane"
          className={showVersions ? 'p-5 sm:p-6' : 'hidden'}
          hidden={!showVersions}
          aria-hidden={!showVersions}
        >
          <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-gray-100">
              Version History
            </h2>
            {draftType !== 'config' && (
              <div
                role="group"
                aria-label="Version History Filter"
                className="inline-flex items-center bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg p-0.5 text-xs font-medium"
              >
                <button
                  type="button"
                  aria-pressed={effectiveScope === 'section'}
                  onClick={() => setHistoryScope('section')}
                  className={`px-2.5 py-1 rounded-md transition-colors ${
                    effectiveScope === 'section'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm font-semibold'
                      : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {scopeConfig.all}
                </button>
                <button
                  type="button"
                  disabled={!entityId}
                  aria-pressed={effectiveScope === 'entity'}
                  onClick={() => {
                    if (entityId) setHistoryScope('entity');
                  }}
                  className={`px-2.5 py-1 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    effectiveScope === 'entity'
                      ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm font-semibold'
                      : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                  }`}
                >
                  {scopeConfig.selected}
                </button>
              </div>
            )}
          </div>
          <div className="space-y-3" data-purpose="snapshot-list">
            {versions.length === 0 && (
              <p className="text-gray-500 dark:text-gray-400">No versions found.</p>
            )}
            {versions.map((v) => {
              const isDeleted =
                isPlainRecord(v.data) && v.data.deleted === true;
              const isPreviewing = previewingVersionId === v.id;
              const itemTitle =
                (typeof v.summaryLabel === 'string' && v.summaryLabel.trim()) ||
                extractSnapshotSummaryLabel(
                  v.entityType || scopeConfig.entityType,
                  v.entityId,
                  v.data
                );
              const formattedTimestamp = formatDate(v.createdAt, {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
              });

              return (
                <article
                  key={v.id}
                  className={`bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                    isPreviewing
                      ? 'border-l-4 border-l-purple-600 dark:border-l-purple-400'
                      : 'hover:border-gray-300 dark:hover:border-gray-600'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-sm font-semibold text-gray-900 dark:text-gray-100 truncate">
                        {itemTitle || formattedTimestamp}
                      </h3>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          isDeleted
                            ? 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300'
                            : 'bg-blue-50 text-blue-700 dark:bg-blue-900/40 dark:text-blue-300'
                        }`}
                      >
                        {isDeleted ? 'Deleted' : 'Updated'}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                      <span>{formattedTimestamp}</span>
                      {' · '}
                      <span>By {v.author || 'System'}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      aria-pressed={isPreviewing}
                      onClick={() => {
                        const previewPayload = buildHistoricalPreviewPayload(
                          draftType,
                          draftData,
                          v
                        );
                        setPreviewingVersionId(v.id);
                        setViewState('Historical');
                        postDraftToIframe(previewPayload);
                        selectMobilePane('preview');
                      }}
                      className={`px-2.5 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
                        isPreviewing
                          ? 'text-purple-700 dark:text-purple-200 bg-purple-50 dark:bg-purple-900/40 border-purple-300 dark:border-purple-600'
                          : 'text-gray-700 dark:text-gray-200 bg-white dark:bg-gray-700 border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                      }`}
                    >
                      {isPreviewing ? 'Previewing' : 'Preview'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRestore(v.id)}
                      className="px-3 py-1.5 bg-primary text-white rounded-md text-xs font-semibold hover:opacity-90 transition-opacity"
                    >
                      Restore
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </div>

        <div
          data-testid="studio-editor-pane"
          className={showVersions ? 'hidden' : 'flex-1'}
          hidden={showVersions}
          aria-hidden={showVersions}
        >
          {children}
        </div>
      </div>

      {/* Preview Pane */}
      <div
        id="studio-right-pane"
        data-testid="studio-right-pane"
        className={`${
          activeMobilePane === 'preview' ? 'flex' : 'hidden'
        } md:flex flex-col w-full md:w-1/2 flex-1 min-w-0 min-h-0 md:h-full bg-gray-100 dark:bg-gray-950`}
      >
        {/* Viewport Toggle, Route Switcher & Status Toolbar */}
        <div
          role="toolbar"
          aria-label="Preview controls"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 bg-white dark:bg-gray-900 border-b border-gray-200 dark:border-gray-800 shrink-0"
        >
          <div className="flex flex-wrap items-center gap-2.5">
            {previewRoutes && previewRoutes.length > 1 && (
              <div
                role="group"
                aria-label="Preview route"
                className="inline-flex items-center rounded-lg bg-gray-100 dark:bg-gray-800 p-1 border border-gray-200 dark:border-gray-700"
              >
                {previewRoutes.map((route, index) => {
                  const isActive = resolvedPreviewUrl === route.url;
                  return (
                    <button
                      key={route.id}
                      ref={(el) => {
                        routeBtnRefs.current[index] = el;
                      }}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => selectPreviewRoute(route.url)}
                      onKeyDown={(e) => handleRouteKeyDown(e, index)}
                      className={`inline-flex min-h-[30px] items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                        isActive
                          ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                          : 'text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                      } ${route.disabled ? 'opacity-80' : ''}`}
                    >
                      <span>{route.label}</span>
                      {route.disabled && (
                        <span
                          className="inline-flex items-center rounded-full bg-amber-100 dark:bg-amber-900/60 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:text-amber-200"
                          aria-label="Currently disabled"
                        >
                          Off
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div
              role="group"
              aria-label="Preview viewport"
              className="inline-flex items-center rounded-lg bg-gray-100 dark:bg-gray-800 p-1 border border-gray-200 dark:border-gray-700"
            >
              <button
                ref={desktopBtnRef}
                type="button"
                aria-pressed={viewport === 'desktop'}
                onClick={() => setViewport('desktop')}
                onKeyDown={(e) => handleViewportKeyDown(e, 'desktop')}
                className={`inline-flex min-h-[30px] items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  viewport === 'desktop'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Icon name="Monitor" size={14} />
                <span>Desktop</span>
              </button>
              <button
                ref={mobileBtnRef}
                type="button"
                aria-pressed={viewport === 'mobile'}
                onClick={() => setViewport('mobile')}
                onKeyDown={(e) => handleViewportKeyDown(e, 'mobile')}
                className={`inline-flex min-h-[30px] items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  viewport === 'mobile'
                    ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                    : 'text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white'
                }`}
              >
                <Icon name="Smartphone" size={14} />
                <span>Mobile (375px)</span>
              </button>
            </div>
          </div>

          <span
            className={`px-3 py-1 rounded-full text-xs font-bold text-white shadow ${
              displayViewState === 'Draft'
                ? 'bg-amber-800'
                : displayViewState === 'Historical'
                  ? 'bg-purple-700'
                  : 'bg-emerald-700'
            }`}
          >
            {displayViewState} Preview
          </span>
        </div>

        <div className="flex-1 w-full overflow-auto flex justify-center bg-gray-100 dark:bg-black">
          <div
            data-testid="admin-preview-viewport"
            data-viewport={viewport}
            style={viewport === 'mobile' ? { width: '375px', maxWidth: '100%' } : undefined}
            className={
              viewport === 'mobile'
                ? 'h-full bg-white dark:bg-gray-900 border-x border-gray-300 dark:border-gray-700 shadow-2xl transition-all'
                : 'w-full h-full'
            }
          >
            {activeRouteConfig?.disabled ? (
              <div
                role="status"
                aria-live="polite"
                data-testid="preview-route-disabled-notice"
                className="flex h-full w-full items-center justify-center p-6 bg-gray-50 dark:bg-gray-950"
              >
                <div className="max-w-md rounded-xl border border-amber-200 dark:border-amber-800/70 bg-white dark:bg-gray-900 p-6 shadow-sm text-center space-y-4">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300">
                    <Icon name="AlertTriangle" size={24} />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
                      {activeRouteConfig.disabledTitle || `${activeRouteConfig.label} Preview Unavailable`}
                    </h3>
                    <p className="text-sm text-gray-600 dark:text-gray-300">
                      {activeRouteConfig.disabledReason ||
                        'This page is currently disabled in your site modules. Re-enable it to preview this route.'}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                    {activeRouteConfig.onDisabledAction && (
                      <button
                        type="button"
                        onClick={activeRouteConfig.onDisabledAction}
                        className="inline-flex min-h-[36px] items-center justify-center rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white hover:opacity-90 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      >
                        {activeRouteConfig.disabledActionLabel || `Enable ${activeRouteConfig.label}`}
                      </button>
                    )}
                    {fallbackEnabledRoute && (
                      <button
                        type="button"
                        onClick={() => selectPreviewRoute(fallbackEnabledRoute.url)}
                        className="inline-flex min-h-[36px] items-center justify-center rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-4 py-2 text-xs font-semibold text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                      >
                        Switch to {fallbackEnabledRoute.label}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <iframe
                ref={iframeRef}
                src={iframeSrc}
                onLoad={() => postDraftToIframe(draftData)}
                className="w-full h-full border-none"
                title="Live Preview"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
