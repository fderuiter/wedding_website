'use client';

import { useEffect, useRef } from 'react';

export const DRAFT_UPDATE = 'DRAFT_UPDATE' as const;

export type DraftPreviewType = 'config' | 'content' | 'wedding-party' | 'attractions';

interface UseDraftPreviewListenerOptions {
  enabled?: boolean;
}

const VALID_DRAFT_PREVIEW_TYPES: ReadonlySet<string> = new Set<DraftPreviewType>([
  'config',
  'content',
  'wedding-party',
  'attractions',
]);

function isDraftPreviewType(value: unknown): value is DraftPreviewType {
  return typeof value === 'string' && VALID_DRAFT_PREVIEW_TYPES.has(value);
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDefaultPreviewContext(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const isIframe = window !== window.parent;
  const isPreviewQuery =
    new URLSearchParams(window.location.search).get('preview') === 'true';
  return isIframe || isPreviewQuery;
}

export function useDraftPreviewListener(
  draftType: DraftPreviewType,
  onDraftUpdate: (draftData: unknown) => void,
  options?: UseDraftPreviewListenerOptions,
): void;
export function useDraftPreviewListener(
  onDraftUpdate: (draftType: DraftPreviewType, draftData: unknown) => void,
  options?: UseDraftPreviewListenerOptions,
): void;
export function useDraftPreviewListener(
  draftTypeOrHandler:
    | DraftPreviewType
    | ((draftType: DraftPreviewType, draftData: unknown) => void),
  handlerOrOptions?:
    | ((draftData: unknown) => void)
    | UseDraftPreviewListenerOptions,
  maybeOptions?: UseDraftPreviewListenerOptions,
): void {
  const filterType: DraftPreviewType | null =
    typeof draftTypeOrHandler === 'string' ? draftTypeOrHandler : null;
  const callback =
    typeof draftTypeOrHandler === 'string'
      ? (handlerOrOptions as (draftData: unknown) => void)
      : draftTypeOrHandler;
  const options =
    typeof draftTypeOrHandler === 'string'
      ? maybeOptions
      : (handlerOrOptions as UseDraftPreviewListenerOptions | undefined);
  const enabled = options?.enabled;

  const callbackRef = useRef<
    | ((draftData: unknown) => void)
    | ((draftType: DraftPreviewType, draftData: unknown) => void)
  >(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const isActive = enabled ?? isDefaultPreviewContext();
    if (!isActive) {
      return;
    }

    const handleMessage = (event: MessageEvent) => {
      if (!event.origin || event.origin !== window.location.origin) {
        return;
      }

      const data: unknown = event.data;
      if (!isObjectRecord(data) || data.type !== DRAFT_UPDATE) {
        return;
      }

      const incomingDraftType = data.draftType;
      if (!isDraftPreviewType(incomingDraftType)) {
        return;
      }

      if (filterType !== null) {
        if (incomingDraftType !== filterType) {
          return;
        }
        (callbackRef.current as (draftData: unknown) => void)(data.draftData);
        return;
      }

      (callbackRef.current as (draftType: DraftPreviewType, draftData: unknown) => void)(
        incomingDraftType,
        data.draftData,
      );
    };

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
    };
  }, [enabled, filterType]);
}
