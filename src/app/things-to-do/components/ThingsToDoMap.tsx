'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MapContainer, TileLayer, Marker, Popup, useMap } from 'react-leaflet';
import type { AttractionDTO } from '@/features/attractions';
import {
  resolveDirectionsUrl,
  hasValidCoordinates,
  isNonPlaceholderVenueText,
  formatDistanceFromVenue,
  type LatLonCoordinates,
} from '@/utils/maps';
import { formatCategoryLabel } from '@/utils/category';
import { isHotelRecommendation } from '@/utils/attractions';
import { useTheme } from '@/components/ThemeProvider';
import { AccessibleExternalLink } from '@/components/ui/AccessibleExternalLink';
import { Icon } from '@/components/ui/Icon';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { MarkerClusterGroup } from 'leaflet.markercluster';

declare module 'react-leaflet' {
  interface MapContainerProps {
    role?: string;
    'aria-label'?: string;
  }
}

export interface VenueMapPin {
  name?: string | null;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface MapSelectionRequest {
  id: string;
  seq: number;
}

const DEFAULT_MAP_CENTER: [number, number] = [0.0, 0.0];
const TEMPERATE_FALLBACK_CENTER: [number, number] = [40.7128, -74.006];
const MAP_PAN_STEP_PX = 120;
const MOBILE_PAN_COLLAPSE_BREAKPOINT_PX = 640;

function escapeHtml(str: string) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function createMapMarkerIcon(title: string, options?: { isSelected?: boolean }) {
  const safeTitle = escapeHtml(title);
  const isSelected = Boolean(options?.isSelected);
  const ringMarkup = isSelected
    ? '<circle cx="16" cy="16" r="14" stroke="var(--map-marker-pin-color, var(--color-primary, #B91C1C))" stroke-width="2.5" stroke-opacity="0.35" fill="none"/>'
    : '';
  return L.divIcon({
    className: isSelected ? 'custom-map-pin custom-map-pin-selected' : 'custom-map-pin',
    html: `<div class="map-marker-wrapper" role="img" aria-label="${safeTitle}" style="width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; cursor: pointer;"><svg width="32" height="42" viewBox="0 0 32 42" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter: drop-shadow(0 2px 4px var(--map-marker-shadow-color, rgba(0, 0, 0, 0.3)));">${ringMarkup}<path d="M16 0C7.163 0 0 7.163 0 16c0 12 16 26 16 26s16-14 16-26C32 7.163 24.837 0 16 0z" fill="var(--map-marker-pin-color, var(--color-primary, #B91C1C))" stroke="var(--map-marker-border-color, #ffffff)" stroke-width="${isSelected ? '3' : '2'}"/><circle cx="16" cy="16" r="6" fill="var(--map-marker-border-color, #ffffff)"/></svg></div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 44],
    popupAnchor: [0, -42],
  });
}

export function createHotelMarkerIcon(title: string, options?: { isSelected?: boolean }) {
  const safeTitle = escapeHtml(title);
  const isSelected = Boolean(options?.isSelected);
  const ringStyle = isSelected
    ? 'box-shadow: 0 0 0 4px rgba(67, 56, 202, 0.35), 0 4px 12px rgba(31, 41, 55, 0.25);'
    : 'box-shadow: 0 4px 12px rgba(31, 41, 55, 0.22);';
  return L.divIcon({
    className: isSelected ? 'custom-hotel-map-pin custom-map-pin-selected' : 'custom-hotel-map-pin',
    html: `<div class="map-marker-wrapper" role="img" aria-label="${safeTitle}" style="width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; cursor: pointer;"><span style="width: 36px; height: 36px; border-radius: 9999px; background-color: #4338ca; color: #ffffff; border: 2.5px solid var(--map-marker-border-color, #ffffff); display: flex; align-items: center; justify-content: center; ${ringStyle}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 4v16"/><path d="M2 8h18a2 2 0 0 1 2 2v10"/><path d="M2 17h20"/><path d="M6 8v9"/></svg></span></div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
    popupAnchor: [0, -22],
  });
}

export function createVenueMarkerIcon(title: string) {
  const safeTitle = escapeHtml(title);
  return L.divIcon({
    className: 'custom-venue-map-pin',
    html: `<div class="map-marker-wrapper" role="img" aria-label="${safeTitle}" style="width: 44px; height: 44px; display: flex; align-items: center; justify-content: center; cursor: pointer;"><svg width="34" height="44" viewBox="0 0 34 44" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter: drop-shadow(0 2px 5px var(--map-marker-shadow-color, rgba(0, 0, 0, 0.35)));"><path d="M17 1C8.716 1 2 7.716 2 16c0 11.5 15 26 15 26s15-14.5 15-26C32 7.716 25.284 1 17 1z" fill="var(--color-secondary, #D97706)" stroke="var(--map-marker-border-color, #ffffff)" stroke-width="2.5"/><path d="M17 9.5l2.12 4.3 4.74.69-3.43 3.34.81 4.72L17 20.32l-4.24 2.23.81-4.72-3.43-3.34 4.74-.69L17 9.5z" fill="var(--map-marker-border-color, #ffffff)"/></svg></div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 44],
    popupAnchor: [0, -42],
  });
}

function focusElementSafely(element: HTMLElement | null | undefined): boolean {
  if (!element || !element.isConnected || typeof element.focus !== 'function') {
    return false;
  }
  try {
    element.focus({ preventScroll: true });
  } catch {
    element.focus();
  }
  return true;
}

export function formatClusterLabel(cluster: { getChildCount: () => number }): string {
  const count = cluster.getChildCount();
  return `${count} nearby ${count === 1 ? 'location' : 'locations'}, press Enter or Space to expand`;
}

export function createClusterMarkerIcon(cluster: { getChildCount: () => number }) {
  const count = cluster.getChildCount();
  return L.divIcon({
    className: 'custom-cluster-pin',
    html: `<div class="map-cluster-badge" aria-hidden="true" style="width: 40px; height: 40px; border-radius: 9999px; background-color: var(--color-primary, #9e1b32); color: #ffffff; border: 2.5px solid #ffffff; box-shadow: 0 4px 12px rgba(31, 41, 55, 0.25); display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 13px; cursor: pointer;">${count}</div>`,
    iconSize: [40, 40],
    iconAnchor: [20, 20],
  });
}

function getAttractionMarkerIcon(attraction: AttractionDTO, isSelected: boolean) {
  if (isHotelRecommendation(attraction)) {
    return createHotelMarkerIcon(attraction.name, { isSelected });
  }
  return createMapMarkerIcon(attraction.name, { isSelected });
}

/**
 * Calculates geographic bounds and centroid from valid non-zero attraction and venue coordinates.
 */
export function calculateBoundsAndCentroid(
  attractions: AttractionDTO[],
  defaultCenter: [number, number] = DEFAULT_MAP_CENTER,
  venue?: VenueMapPin | null
) {
  const validAttractions = attractions.filter((a) =>
    hasValidCoordinates(a.latitude, a.longitude)
  );

  const points: Array<[number, number]> = validAttractions.map((a) => [
    a.latitude,
    a.longitude,
  ]);

  if (venue && hasValidCoordinates(venue.latitude, venue.longitude)) {
    points.push([venue.latitude as number, venue.longitude as number]);
  }

  const safeFallbackCenter: [number, number] = hasValidCoordinates(
    defaultCenter?.[0],
    defaultCenter?.[1]
  )
    ? [defaultCenter[0], defaultCenter[1]]
    : TEMPERATE_FALLBACK_CENTER;

  if (points.length === 0) {
    return {
      bounds: null,
      centroid: safeFallbackCenter,
      count: 0,
      validAttractions,
    };
  }

  if (points.length === 1) {
    const point = points[0];
    return {
      bounds: [point, point] as [[number, number], [number, number]],
      centroid: point,
      count: 1,
      validAttractions,
    };
  }

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;

  for (const [lat, lng] of points) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }

  const bounds: [[number, number], [number, number]] = [
    [minLat, minLng],
    [maxLat, maxLng],
  ];
  const centroid: [number, number] = [(minLat + maxLat) / 2, (minLng + maxLng) / 2];

  return {
    bounds,
    centroid,
    count: points.length,
    validAttractions,
  };
}

interface AttractionPopupContentProps {
  attraction: AttractionDTO;
  venueCoords?: LatLonCoordinates | null;
  onViewCard?: (attractionId: string) => void;
}

const AttractionPopupContent = React.memo<AttractionPopupContentProps>(({
  attraction,
  venueCoords,
  onViewCard,
}) => {
  const directionsUrl = resolveDirectionsUrl(attraction);
  const categoryLabel = formatCategoryLabel(attraction.category);
  const distanceLabel = formatDistanceFromVenue(venueCoords, attraction);
  const isHotel = isHotelRecommendation(attraction);
  const roomRate = attraction.roomRate?.trim();

  return (
    <div className="min-w-[180px] space-y-1.5 text-left" data-testid={`map-popup-${attraction.id || attraction.name}`}>
      {categoryLabel && (
        <span
          className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
            isHotel
              ? 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/60 dark:text-indigo-200'
              : 'bg-rose-100 text-rose-900 dark:bg-rose-950/70 dark:text-rose-200'
          }`}
        >
          {categoryLabel}
        </span>
      )}
      <div className="text-sm font-bold leading-snug text-gray-900 dark:text-gray-100">
        {attraction.name}
      </div>
      {distanceLabel && (
        <div className="text-xs text-gray-600 dark:text-gray-300">{distanceLabel}</div>
      )}
      {roomRate && (
        <div className="text-xs font-medium text-indigo-700 dark:text-indigo-300">
          {roomRate}
        </div>
      )}
      {(onViewCard && attraction.id) || directionsUrl ? (
        <div className="mt-2 flex flex-wrap items-center gap-3 border-t border-gray-200 pt-2 dark:border-gray-700">
          {onViewCard && attraction.id && (
            <button
              type="button"
              onClick={() => onViewCard(attraction.id)}
              className="inline-flex min-h-7 items-center text-xs font-semibold text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,#B91C1C)] rounded"
            >
              View card
              <span className="sr-only"> for {attraction.name}</span>
            </button>
          )}
          {directionsUrl && (
            <AccessibleExternalLink
              href={directionsUrl}
              aria-label={`Directions to ${attraction.name}`}
              className="inline-flex min-h-7 items-center text-xs font-semibold text-primary hover:underline"
            >
              Directions
            </AccessibleExternalLink>
          )}
        </div>
      ) : null}
    </div>
  );
});
AttractionPopupContent.displayName = 'AttractionPopupContent';

interface VenuePopupContentProps {
  venueTitle: string;
  venueAddress?: string | null;
  venueDirectionsUrl?: string;
}

const VenuePopupContent = React.memo<VenuePopupContentProps>(({
  venueTitle,
  venueAddress,
  venueDirectionsUrl,
}) => (
  <div className="space-y-1 text-left">
    <div className="text-xs font-semibold uppercase tracking-wide text-secondary">
      Wedding Venue
    </div>
    <b className="block text-sm text-gray-900 dark:text-gray-100">{venueTitle}</b>
    {venueAddress && isNonPlaceholderVenueText(venueAddress) && (
      <div className="text-xs text-gray-600 dark:text-gray-300">{venueAddress}</div>
    )}
    {venueDirectionsUrl && (
      <div className="pt-1">
        <AccessibleExternalLink
          href={venueDirectionsUrl}
          srContext={`to ${venueTitle}`}
          className="inline-flex min-h-7 items-center text-xs font-semibold text-primary hover:underline"
        >
          Directions
        </AccessibleExternalLink>
      </div>
    )}
  </div>
));
VenuePopupContent.displayName = 'VenuePopupContent';

interface MapControllerProps {
  attractions: AttractionDTO[];
  defaultCenter: [number, number];
  venue?: VenueMapPin | null;
}

const MapController: React.FC<MapControllerProps> = ({ attractions, defaultCenter, venue }) => {
  const map = useMap();
  const defaultLat = defaultCenter[0];
  const defaultLng = defaultCenter[1];
  const venueLat = venue?.latitude;
  const venueLng = venue?.longitude;

  useEffect(() => {
    if (!map) return;
    const center: [number, number] = [defaultLat, defaultLng];
    const venuePin =
      hasValidCoordinates(venueLat, venueLng)
        ? { latitude: venueLat, longitude: venueLng }
        : null;
    const { bounds, centroid, count } = calculateBoundsAndCentroid(attractions, center, venuePin);

    if (count === 0) {
      map.setView(centroid, 13);
    } else if (count === 1 && centroid) {
      map.setView(centroid, 14);
    } else if (bounds) {
      const isSingleIdenticalLocation =
        bounds[0][0] === bounds[1][0] && bounds[0][1] === bounds[1][1];
      if (isSingleIdenticalLocation && centroid) {
        map.setView(centroid, 14);
      } else {
        map.fitBounds(bounds, { padding: [50, 50] });
      }
    }
  }, [map, attractions, defaultLat, defaultLng, venueLat, venueLng]);

  useEffect(() => {
    if (!map || typeof map.on !== 'function' || typeof map.off !== 'function') {
      return;
    }

    type PopupWithSource = L.Popup & {
      _source?: {
        getElement?: () => HTMLElement | null;
      };
    };

    let activePopupInstance: L.Popup | null = null;
    let activeOriginMarker: HTMLElement | null = null;
    let pendingCloseFocusFrame: number | null = null;
    let activePopupCleanups: Array<() => void> = [];

    const clearPopupListeners = () => {
      for (const cleanup of activePopupCleanups) {
        cleanup();
      }
      activePopupCleanups = [];
    };

    const focusPopupElement = (popup: L.Popup) => {
      const popupEl = popup.getElement?.() ?? null;
      if (!popupEl) return;

      const interactiveTarget = popupEl.querySelector<HTMLElement>(
        '.leaflet-popup-content a[href], .leaflet-popup-content button:not(:disabled), .leaflet-popup-content [tabindex]:not([tabindex="-1"]), .leaflet-popup-close-button'
      );
      if (interactiveTarget) {
        interactiveTarget.focus();
        return;
      }

      const contentWrapper =
        popupEl.querySelector<HTMLElement>('.leaflet-popup-content') ?? popupEl;
      if (!contentWrapper.hasAttribute('tabindex')) {
        contentWrapper.setAttribute('tabindex', '-1');
      }
      contentWrapper.focus();
    };

    const handlePopupOpen = (event: L.PopupEvent) => {
      if (event.popup === activePopupInstance) {
        return;
      }
      activePopupInstance = event.popup;

      if (pendingCloseFocusFrame !== null) {
        cancelAnimationFrame(pendingCloseFocusFrame);
        pendingCloseFocusFrame = null;
      }
      clearPopupListeners();

      const sourceMarker = (event.popup as PopupWithSource)?._source?.getElement?.() ?? null;
      const fallbackActiveMarker =
        document.activeElement instanceof HTMLElement &&
        document.activeElement.classList.contains('leaflet-marker-icon')
          ? document.activeElement
          : null;

      activeOriginMarker = sourceMarker ?? fallbackActiveMarker ?? activeOriginMarker;

      const popupEl = event.popup.getElement?.() ?? null;
      if (popupEl) {
        const handlePopupKeyDown = (e: KeyboardEvent) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            if (typeof map.closePopup === 'function') {
              map.closePopup(event.popup);
            }
          }
        };
        popupEl.addEventListener('keydown', handlePopupKeyDown);
        activePopupCleanups.push(() => {
          popupEl.removeEventListener('keydown', handlePopupKeyDown);
        });
      }

      const ensurePopupFocus = (preferPrimaryContentControl: boolean): boolean => {
        const currentPopupEl = event.popup.getElement?.() ?? null;
        if (!currentPopupEl || !currentPopupEl.isConnected) {
          return false;
        }

        const primaryContentControl = currentPopupEl.querySelector<HTMLElement>(
          '.leaflet-popup-content a[href], .leaflet-popup-content button:not(:disabled), .leaflet-popup-content [tabindex]:not([tabindex="-1"])'
        );
        if (preferPrimaryContentControl && primaryContentControl) {
          if (document.activeElement !== primaryContentControl) {
            primaryContentControl.focus();
          }
          return document.activeElement === primaryContentControl;
        }

        if (!currentPopupEl.contains(document.activeElement)) {
          focusPopupElement(event.popup);
        }
        return currentPopupEl.contains(document.activeElement);
      };

      const isFocusStillUnclaimed = () => {
        const activeEl = document.activeElement;
        return (
          !activeEl ||
          activeEl === document.body ||
          activeEl === document.documentElement ||
          activeEl === activeOriginMarker
        );
      };

      focusPopupElement(event.popup);

      let initialPortalUpgradeDone = false;
      if (popupEl && typeof MutationObserver !== 'undefined') {
        const observer = new MutationObserver(() => {
          if (!popupEl.isConnected) {
            return;
          }
          const activeEl = document.activeElement;
          const unclaimed = isFocusStillUnclaimed();

          if (!initialPortalUpgradeDone) {
            const hasPrimaryControl = Boolean(
              popupEl.querySelector(
                '.leaflet-popup-content a[href], .leaflet-popup-content button:not(:disabled)'
              )
            );
            if (hasPrimaryControl && (unclaimed || popupEl.contains(activeEl))) {
              if (ensurePopupFocus(true)) {
                initialPortalUpgradeDone = true;
              }
              return;
            }
          }

          if (unclaimed) {
            ensurePopupFocus(true);
          }
        });

        observer.observe(popupEl, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style'],
        });
        activePopupCleanups.push(() => observer.disconnect());
      }

      let rafId: number | null = null;
      let attempts = 0;
      const maxAttempts = 40;

      const pollUntilFocused = () => {
        rafId = null;
        const currentPopupEl = event.popup.getElement?.() ?? null;
        if (!currentPopupEl || !currentPopupEl.isConnected) {
          return;
        }

        const hasPrimaryControl = Boolean(
          currentPopupEl.querySelector(
            '.leaflet-popup-content a[href], .leaflet-popup-content button:not(:disabled)'
          )
        );

        if (isFocusStillUnclaimed() || (hasPrimaryControl && !initialPortalUpgradeDone && currentPopupEl.contains(document.activeElement))) {
          const focused = ensurePopupFocus(true);
          if (focused && (hasPrimaryControl || attempts >= 3)) {
            if (hasPrimaryControl) {
              initialPortalUpgradeDone = true;
            }
            return;
          }
        } else if (currentPopupEl.contains(document.activeElement)) {
          return;
        } else {
          // Focus explicitly moved elsewhere by user
          return;
        }

        attempts += 1;
        if (attempts < maxAttempts) {
          rafId = requestAnimationFrame(pollUntilFocused);
        }
      };

      rafId = requestAnimationFrame(pollUntilFocused);

      const handleMapSettle = () => {
        if (isFocusStillUnclaimed()) {
          ensurePopupFocus(true);
        }
      };
      map.on('zoomend', handleMapSettle);
      map.on('moveend', handleMapSettle);

      activePopupCleanups.push(() => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (typeof map.off === 'function') {
          map.off('zoomend', handleMapSettle);
          map.off('moveend', handleMapSettle);
        }
      });
    };

    const handlePopupClose = (event: L.PopupEvent) => {
      if (activePopupInstance === event.popup) {
        activePopupInstance = null;
      }
      clearPopupListeners();
      const closingPopupEl = event.popup.getElement?.() ?? null;
      const sourceMarker =
        (event.popup as PopupWithSource)?._source?.getElement?.() ?? activeOriginMarker;
      activeOriginMarker = null;

      if (!sourceMarker) return;

      const restoreFocusIfAppropriate = () => {
        if (!sourceMarker.isConnected) return;
        const activeEl = document.activeElement;
        const activePopupEl =
          activeEl instanceof HTMLElement ? activeEl.closest('.leaflet-popup') : null;
        const mapContainer =
          typeof map.getContainer === 'function' ? map.getContainer() : null;
        const movedToAnotherMarkerOrPopup =
          activeEl instanceof HTMLElement &&
          activeEl !== sourceMarker &&
          (activeEl.classList.contains('leaflet-marker-icon') ||
            Boolean(activePopupEl && activePopupEl !== closingPopupEl));
        const movedOutsideMap =
          activeEl instanceof HTMLElement &&
          activeEl !== document.body &&
          activeEl !== document.documentElement &&
          activeEl !== sourceMarker &&
          (!closingPopupEl || !closingPopupEl.contains(activeEl)) &&
          (!mapContainer || !mapContainer.contains(activeEl));
        if (!movedToAnotherMarkerOrPopup && !movedOutsideMap) {
          sourceMarker.focus();
        }
      };

      restoreFocusIfAppropriate();
      if (pendingCloseFocusFrame !== null) {
        cancelAnimationFrame(pendingCloseFocusFrame);
      }
      pendingCloseFocusFrame = requestAnimationFrame(() => {
        pendingCloseFocusFrame = null;
        restoreFocusIfAppropriate();
      });
    };

    map.on('popupopen', handlePopupOpen);
    map.on('popupclose', handlePopupClose);

    return () => {
      if (pendingCloseFocusFrame !== null) {
        cancelAnimationFrame(pendingCloseFocusFrame);
      }
      clearPopupListeners();
      if (typeof map.off === 'function') {
        map.off('popupopen', handlePopupOpen);
        map.off('popupclose', handlePopupClose);
      }
    };
  }, [map]);

  return null;
};

interface ClusteredMarkersProps {
  attractions: AttractionDTO[];
  hasValidVenue: boolean;
  venue?: VenueMapPin | null;
  venueTitle: string;
  venueDirectionsUrl?: string;
  venueCoords?: LatLonCoordinates | null;
  selectedAttractionId?: string | null;
  selectionRequest?: MapSelectionRequest | null;
  onSelectAttraction?: (attractionId: string | null) => void;
  onViewCard?: (attractionId: string) => void;
  onClusterAnnouncement?: (message: string) => void;
}

interface PortalPopupEntry {
  key: string;
  container: HTMLElement;
  attraction?: AttractionDTO;
  isVenue?: boolean;
}

interface FallbackAttractionMarkerProps {
  attraction: AttractionDTO;
  isSelected: boolean;
  venueCoords?: LatLonCoordinates | null;
  onViewCard?: (attractionId: string) => void;
}

const FallbackAttractionMarker = React.memo<FallbackAttractionMarkerProps>(({
  attraction,
  isSelected,
  venueCoords,
  onViewCard,
}) => {
  const map = useMap();
  const position = useMemo<[number, number]>(
    () => [attraction.latitude, attraction.longitude],
    [attraction.latitude, attraction.longitude]
  );
  const icon = useMemo(
    () => getAttractionMarkerIcon(attraction, isSelected),
    [attraction, isSelected]
  );
  const handleViewCard = useMemo(() => {
    if (!onViewCard) {
      return undefined;
    }
    return (attractionId: string) => {
      onViewCard(attractionId);
      if (typeof map?.closePopup === 'function') {
        map.closePopup();
      }
    };
  }, [map, onViewCard]);

  return (
    <Marker position={position} icon={icon}>
      <Popup>
        <AttractionPopupContent
          attraction={attraction}
          venueCoords={venueCoords}
          onViewCard={handleViewCard}
        />
      </Popup>
    </Marker>
  );
});
FallbackAttractionMarker.displayName = 'FallbackAttractionMarker';

const ClusteredMarkers = React.memo<ClusteredMarkersProps>(({
  attractions,
  hasValidVenue,
  venue,
  venueTitle,
  venueDirectionsUrl,
  venueCoords,
  selectedAttractionId,
  selectionRequest,
  onSelectAttraction,
  onViewCard,
  onClusterAnnouncement,
}) => {
  const map = useMap();
  const prefersReducedMotion = useReducedMotion();
  const clusterGroupRef = useRef<MarkerClusterGroup | null>(null);
  const markersByIdRef = useRef<Map<string, { marker: L.Marker; attraction: AttractionDTO }>>(
    new Map()
  );
  const markersByKeyRef = useRef<Map<string, L.Marker>>(new Map());
  const prevSelectedIdRef = useRef<string | null>(null);
  const activePopupRef = useRef<L.Popup | null>(null);
  const onSelectAttractionRef = useRef(onSelectAttraction);
  const onClusterAnnouncementRef = useRef(onClusterAnnouncement);

  useEffect(() => {
    onSelectAttractionRef.current = onSelectAttraction;
  }, [onSelectAttraction]);

  useEffect(() => {
    onClusterAnnouncementRef.current = onClusterAnnouncement;
  }, [onClusterAnnouncement]);

  const handleViewCardAndClose = useMemo(() => {
    if (!onViewCard) {
      return undefined;
    }
    return (attractionId: string) => {
      onViewCard(attractionId);
      if (typeof map?.closePopup === 'function') {
        map.closePopup();
      }
    };
  }, [map, onViewCard]);

  const canCluster = Boolean(
    map &&
      typeof map.addLayer === 'function' &&
      typeof map.removeLayer === 'function' &&
      typeof MarkerClusterGroup === 'function'
  );

  const venueLat = venue?.latitude;
  const venueLng = venue?.longitude;

  const portalEntries = useMemo<PortalPopupEntry[]>(() => {
    if (!canCluster || typeof document === 'undefined') {
      return [];
    }
    const entries: PortalPopupEntry[] = [];
    if (hasValidVenue && hasValidCoordinates(venueLat, venueLng)) {
      entries.push({
        key: '__wedding_venue_pin__',
        container: document.createElement('div'),
        isVenue: true,
      });
    }
    for (const attraction of attractions) {
      entries.push({
        key: attraction.id || attraction.name,
        container: document.createElement('div'),
        attraction,
      });
    }
    return entries;
  }, [canCluster, hasValidVenue, venueLat, venueLng, attractions]);

  const [activePopup, setActivePopup] = useState<{
    key: string;
    entries: PortalPopupEntry[];
  } | null>(null);

  const activePopupKey =
    activePopup && activePopup.entries === portalEntries ? activePopup.key : null;

  const activePortalEntry = useMemo(
    () =>
      activePopupKey
        ? portalEntries.find((entry) => entry.key === activePopupKey) ?? null
        : null,
    [activePopupKey, portalEntries]
  );

  useEffect(() => {
    if (!canCluster || !map) {
      return;
    }

    prevSelectedIdRef.current = null;
    activePopupRef.current = null;

    const clusterGroup = new MarkerClusterGroup({
      maxClusterRadius: 52,
      spiderfyOnMaxZoom: true,
      spiderfyDistanceMultiplier: 1.5,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      animate: !prefersReducedMotion,
      animateAddingMarkers: false,
      iconCreateFunction: createClusterMarkerIcon,
      clusterLabel: formatClusterLabel,
    });

    const nextMarkersById = new Map<string, { marker: L.Marker; attraction: AttractionDTO }>();
    const nextMarkersByKey = new Map<string, L.Marker>();

    const attachPopupLifecycleListeners = (marker: L.Marker, key: string) => {
      if (typeof marker.on !== 'function') {
        return;
      }
      marker.on('popupopen', (event: L.PopupEvent) => {
        activePopupRef.current = event?.popup ?? marker.getPopup?.() ?? null;
        setActivePopup({ key, entries: portalEntries });
      });
      marker.on('popupclose', (event: L.PopupEvent) => {
        const closingPopup = event?.popup ?? marker.getPopup?.() ?? null;
        if (closingPopup && activePopupRef.current === closingPopup) {
          activePopupRef.current = null;
        }
        setActivePopup((prev) =>
          prev && prev.key === key && prev.entries === portalEntries ? null : prev
        );
      });
    };

    for (const entry of portalEntries) {
      if (entry.isVenue && hasValidVenue && hasValidCoordinates(venueLat, venueLng)) {
        const venueMarker = L.marker([venueLat as number, venueLng as number], {
          icon: createVenueMarkerIcon(`Wedding Venue: ${venueTitle}`),
          title: `Wedding Venue: ${venueTitle}`,
        });
        venueMarker.bindPopup(entry.container, { maxWidth: 260, minWidth: 180 });
        attachPopupLifecycleListeners(venueMarker, entry.key);
        clusterGroup.addLayer(venueMarker);
        nextMarkersByKey.set(entry.key, venueMarker);
      } else if (entry.attraction) {
        const attraction = entry.attraction;
        const marker = L.marker([attraction.latitude, attraction.longitude], {
          icon: getAttractionMarkerIcon(attraction, false),
          title: attraction.name,
          zIndexOffset: 0,
        });

        marker.bindPopup(entry.container, { maxWidth: 260, minWidth: 200 });
        attachPopupLifecycleListeners(marker, entry.key);
        marker.on('click', () => {
          if (attraction.id) {
            onSelectAttractionRef.current?.(attraction.id);
          }
        });

        clusterGroup.addLayer(marker);
        nextMarkersByKey.set(entry.key, marker);
        if (attraction.id) {
          nextMarkersById.set(attraction.id, { marker, attraction });
        }
      }
    }

    // leaflet.markercluster v2 types target Leaflet 2's FeatureGroup class while runtime supports Leaflet 1.9
    const clusterLayer = clusterGroup as unknown as L.Layer;
    map.addLayer(clusterLayer);
    clusterGroupRef.current = clusterGroup;
    markersByIdRef.current = nextMarkersById;
    markersByKeyRef.current = nextMarkersByKey;

    type ClusterLayerLike = {
      getChildCount?: () => number;
      getAllChildMarkers?: () => L.Marker[];
      getElement?: () => HTMLElement | null;
      zoomToBounds?: () => void;
      spiderfy?: () => void;
      unspiderfy?: () => void;
    };

    type ClusterKeyEvent = {
      layer?: ClusterLayerLike;
      originalEvent?: KeyboardEvent;
    };

    type ClusterSpiderfyEvent = {
      cluster?: ClusterLayerLike;
      markers?: L.Marker[];
    };

    type ClusterEventEmitter = {
      on?: (event: string, handler: (ev: unknown) => void) => void;
      off?: (event: string, handler: (ev: unknown) => void) => void;
      getVisibleParent?: (marker: L.Marker) => ClusterLayerLike | L.Marker | null;
      _spiderfied?: unknown;
      _neverSplits?: (cluster: ClusterLayerLike) => boolean;
      _spiderfiesOnClick?: (cluster: ClusterLayerLike) => boolean;
      _inZoomAnimation?: number;
    };

    const clusterEmitter = clusterGroup as unknown as ClusterEventEmitter;
    let pendingClusterExpansion: {
      childMarkers: L.Marker[];
      childCount: number;
      sourceClusterEl: HTMLElement | null;
    } | null = null;

    const resolveExpandedFocusTarget = (
      childMarkers: L.Marker[],
      sourceClusterEl: HTMLElement | null
    ): { element: HTMLElement; label: string; isSubCluster: boolean } | null => {
      for (const marker of childMarkers) {
        const markerEl = marker.getElement?.() ?? null;
        if (
          markerEl &&
          markerEl.isConnected &&
          markerEl !== sourceClusterEl &&
          markerEl.style.opacity !== '0'
        ) {
          const label =
            marker.options?.title ||
            markerEl.getAttribute('aria-label') ||
            markerEl.getAttribute('title') ||
            'first location';
          return { element: markerEl, label, isSubCluster: false };
        }
      }

      if (typeof clusterEmitter.getVisibleParent === 'function') {
        for (const marker of childMarkers) {
          const visibleParent = clusterEmitter.getVisibleParent(marker);
          const parentEl = visibleParent?.getElement?.() ?? null;
          if (
            parentEl &&
            parentEl.isConnected &&
            parentEl !== sourceClusterEl &&
            parentEl.style.opacity !== '0'
          ) {
            const isSubCluster = visibleParent !== marker;
            const label =
              parentEl.getAttribute('aria-label') ||
              (isSubCluster ? 'nested cluster' : marker.options?.title || 'first location');
            return { element: parentEl, label, isSubCluster };
          }
        }
      }

      return null;
    };

    let zoomFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    const clearZoomFallbackTimer = () => {
      if (zoomFallbackTimer !== null) {
        clearTimeout(zoomFallbackTimer);
        zoomFallbackTimer = null;
      }
    };

    const completePendingExpansion = (revealedMarkers?: L.Marker[]) => {
      clearZoomFallbackTimer();
      const pending = pendingClusterExpansion;
      if (!pending) return;
      pendingClusterExpansion = null;

      const candidates =
        revealedMarkers && revealedMarkers.length > 0 ? revealedMarkers : pending.childMarkers;
      const target = resolveExpandedFocusTarget(candidates, pending.sourceClusterEl);
      const countLabel = `${pending.childCount} ${pending.childCount === 1 ? 'location' : 'locations'}`;

      if (target && focusElementSafely(target.element)) {
        onClusterAnnouncementRef.current?.(
          `Expanded cluster of ${countLabel}. Focus moved to ${target.label}.`
        );
        return;
      }

      const mapContainer = typeof map.getContainer === 'function' ? map.getContainer() : null;
      focusElementSafely(mapContainer);
      onClusterAnnouncementRef.current?.(`Expanded cluster of ${countLabel}.`);
    };

    const handleClusterKeyActivation = (rawEvent: unknown) => {
      const event = rawEvent as ClusterKeyEvent;
      const originalEvent = event?.originalEvent;
      const cluster = event?.layer;
      if (!originalEvent || !cluster || originalEvent.defaultPrevented) {
        return;
      }

      const isActivateKey =
        originalEvent.key === 'Enter' ||
        originalEvent.key === ' ' ||
        originalEvent.key === 'Spacebar' ||
        originalEvent.code === 'Space';
      if (!isActivateKey) {
        return;
      }

      originalEvent.preventDefault();
      originalEvent.stopPropagation();

      if (clusterEmitter._spiderfied === cluster) {
        cluster.unspiderfy?.();
        onClusterAnnouncementRef.current?.('Collapsed expanded cluster.');
        return;
      }

      const childMarkers =
        typeof cluster.getAllChildMarkers === 'function' ? cluster.getAllChildMarkers() : [];
      const childCount =
        typeof cluster.getChildCount === 'function'
          ? cluster.getChildCount()
          : childMarkers.length;
      const sourceClusterEl =
        typeof cluster.getElement === 'function' ? cluster.getElement() : null;

      clearZoomFallbackTimer();
      pendingClusterExpansion = { childMarkers, childCount, sourceClusterEl };

      const hasInternalClusterTree = Array.isArray(
        (cluster as { _childClusters?: unknown })._childClusters
      );
      const neverSplits =
        hasInternalClusterTree && typeof clusterEmitter._neverSplits === 'function'
          ? clusterEmitter._neverSplits(cluster)
          : false;
      const shouldSpiderfy =
        hasInternalClusterTree && typeof clusterEmitter._spiderfiesOnClick === 'function'
          ? clusterEmitter._spiderfiesOnClick(cluster)
          : typeof clusterEmitter._spiderfiesOnClick === 'function' && !hasInternalClusterTree
            ? (() => {
              try {
                return clusterEmitter._spiderfiesOnClick(cluster);
              } catch {
                return false;
              }
            })()
            : false;

      if (!neverSplits && typeof cluster.zoomToBounds === 'function') {
        cluster.zoomToBounds();
      }
      if (shouldSpiderfy && typeof cluster.spiderfy === 'function') {
        cluster.spiderfy();
      } else if (neverSplits && typeof cluster.spiderfy === 'function') {
        cluster.spiderfy();
      } else if (
        typeof cluster.zoomToBounds !== 'function' &&
        typeof cluster.spiderfy === 'function'
      ) {
        cluster.spiderfy();
      }
    };

    const handleSpiderfied = (rawEvent: unknown) => {
      const event = rawEvent as ClusterSpiderfyEvent;
      if (!pendingClusterExpansion) {
        const count =
          event?.markers?.length ??
          (typeof event?.cluster?.getChildCount === 'function'
            ? event.cluster.getChildCount()
            : 0);
        if (count > 0) {
          onClusterAnnouncementRef.current?.(
            `Expanded cluster of ${count} ${count === 1 ? 'location' : 'locations'}.`
          );
        }
        return;
      }
      completePendingExpansion(event?.markers);
    };

    const handleMapZoomEnd = () => {
      if (!pendingClusterExpansion) return;
      if (clusterEmitter._inZoomAnimation && clusterEmitter._inZoomAnimation > 0) {
        return;
      }
      const target = resolveExpandedFocusTarget(
        pendingClusterExpansion.childMarkers,
        pendingClusterExpansion.sourceClusterEl
      );
      if (target) {
        completePendingExpansion();
        return;
      }
      const sourceEl = pendingClusterExpansion.sourceClusterEl;
      if (sourceEl && sourceEl.isConnected) {
        // Cluster split animation or MarkerClusterGroup._zoomEnd has not finished yet
        clearZoomFallbackTimer();
        zoomFallbackTimer = setTimeout(() => {
          zoomFallbackTimer = null;
          completePendingExpansion();
        }, 450);
        return;
      }
      completePendingExpansion();
    };

    const handleClusterAnimationEnd = () => {
      if (!pendingClusterExpansion) return;
      if (clusterEmitter._spiderfied) {
        return;
      }
      completePendingExpansion();
    };

    clusterEmitter.on?.('clusterkeydown', handleClusterKeyActivation);
    clusterEmitter.on?.('clusterkeypress', handleClusterKeyActivation);
    clusterEmitter.on?.('spiderfied', handleSpiderfied);
    clusterEmitter.on?.('animationend', handleClusterAnimationEnd);
    let isDisposed = false;
    let zoomEndBound = false;
    const bindZoomEnd = () => {
      if (isDisposed || zoomEndBound || typeof map.on !== 'function') {
        return;
      }
      zoomEndBound = true;
      map.on('zoomend', handleMapZoomEnd);
    };
    if (typeof map.whenReady === 'function') {
      map.whenReady(bindZoomEnd);
    } else {
      bindZoomEnd();
    }

    return () => {
      isDisposed = true;
      clearZoomFallbackTimer();
      pendingClusterExpansion = null;
      clusterEmitter.off?.('clusterkeydown', handleClusterKeyActivation);
      clusterEmitter.off?.('clusterkeypress', handleClusterKeyActivation);
      clusterEmitter.off?.('spiderfied', handleSpiderfied);
      clusterEmitter.off?.('animationend', handleClusterAnimationEnd);
      if (zoomEndBound && typeof map.off === 'function') {
        map.off('zoomend', handleMapZoomEnd);
      }
      if (typeof map.removeLayer === 'function') {
        map.removeLayer(clusterLayer);
      }
      clusterGroup.clearLayers();
      clusterGroupRef.current = null;
      markersByIdRef.current.clear();
      markersByKeyRef.current.clear();
      prevSelectedIdRef.current = null;
      activePopupRef.current = null;
    };
  }, [
    canCluster,
    map,
    portalEntries,
    hasValidVenue,
    venueLat,
    venueLng,
    venueTitle,
    prefersReducedMotion,
  ]);

  // Update only previous and next marker icon highlight states without scanning every marker
  useEffect(() => {
    if (!canCluster) return;

    const prevId = prevSelectedIdRef.current;
    const nextId = selectedAttractionId ?? null;

    if (prevId === nextId) {
      return;
    }

    if (prevId) {
      const prevEntry = markersByIdRef.current.get(prevId);
      if (prevEntry) {
        if (typeof prevEntry.marker.setIcon === 'function') {
          prevEntry.marker.setIcon(getAttractionMarkerIcon(prevEntry.attraction, false));
        }
        if (typeof prevEntry.marker.setZIndexOffset === 'function') {
          prevEntry.marker.setZIndexOffset(0);
        }
      }
    }

    let nextEntry: { marker: L.Marker; attraction: AttractionDTO } | undefined;
    if (nextId) {
      nextEntry = markersByIdRef.current.get(nextId);
      if (nextEntry) {
        if (typeof nextEntry.marker.setIcon === 'function') {
          nextEntry.marker.setIcon(getAttractionMarkerIcon(nextEntry.attraction, true));
        }
        if (typeof nextEntry.marker.setZIndexOffset === 'function') {
          nextEntry.marker.setZIndexOffset(1000);
        }
      }
    }

    prevSelectedIdRef.current = nextEntry ? nextId : null;
  }, [
    canCluster,
    map,
    portalEntries,
    hasValidVenue,
    venueLat,
    venueLng,
    venueTitle,
    prefersReducedMotion,
    selectedAttractionId,
  ]);

  // Resize and pan Leaflet popup accurately once the lazily mounted portal commits
  useEffect(() => {
    if (!canCluster || !activePopupKey) return;
    const marker = markersByKeyRef.current.get(activePopupKey);
    const popup = activePopupRef.current ?? marker?.getPopup?.() ?? null;
    if (popup && typeof popup.update === 'function') {
      popup.update();
    }
  }, [canCluster, activePopupKey, portalEntries]);

  // Focus pin and expand any cluster when requested from a card's "Show on map" button
  useEffect(() => {
    if (!canCluster || !selectionRequest) return;
    const clusterGroup = clusterGroupRef.current;
    const entry = markersByIdRef.current.get(selectionRequest.id);
    if (!clusterGroup || !entry) return;

    if (typeof clusterGroup.zoomToShowLayer === 'function') {
      clusterGroup.zoomToShowLayer(entry.marker, () => {
        entry.marker.openPopup();
      });
    } else {
      entry.marker.openPopup();
    }
  }, [canCluster, selectionRequest]);

  if (!canCluster) {
    return (
      <>
        {hasValidVenue && (
          <Marker
            key="__wedding_venue_pin__"
            position={[venue!.latitude as number, venue!.longitude as number]}
            icon={createVenueMarkerIcon(`Wedding Venue: ${venueTitle}`)}
          >
            <Popup>
              <VenuePopupContent
                venueTitle={venueTitle}
                venueAddress={venue?.address}
                venueDirectionsUrl={venueDirectionsUrl}
              />
            </Popup>
          </Marker>
        )}
        {attractions.map((attraction) => (
          <FallbackAttractionMarker
            key={attraction.id || attraction.name}
            attraction={attraction}
            isSelected={Boolean(attraction.id && selectedAttractionId === attraction.id)}
            venueCoords={venueCoords}
            onViewCard={onViewCard}
          />
        ))}
      </>
    );
  }

  if (!activePortalEntry) {
    return null;
  }

  return (
    <>
      {createPortal(
        activePortalEntry.isVenue ? (
          <VenuePopupContent
            venueTitle={venueTitle}
            venueAddress={venue?.address}
            venueDirectionsUrl={venueDirectionsUrl}
          />
        ) : activePortalEntry.attraction ? (
          <AttractionPopupContent
            attraction={activePortalEntry.attraction}
            venueCoords={venueCoords}
            onViewCard={handleViewCardAndClose}
          />
        ) : null,
        activePortalEntry.container,
        activePortalEntry.key
      )}
    </>
  );
});
ClusteredMarkers.displayName = 'ClusteredMarkers';

const MapPanControls: React.FC = () => {
  const map = useMap();
  const prefersReducedMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [isNarrowViewport, setIsNarrowViewport] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerWidth < MOBILE_PAN_COLLAPSE_BREAKPOINT_PX;
  });
  const [isExpanded, setIsExpanded] = useState(false);

  useEffect(() => {
    const handleResize = () => {
      const narrow = window.innerWidth < MOBILE_PAN_COLLAPSE_BREAKPOINT_PX;
      setIsNarrowViewport(narrow);
      if (!narrow) {
        setIsExpanded(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !L.DomEvent) return;
    if (typeof L.DomEvent.disableClickPropagation === 'function') {
      L.DomEvent.disableClickPropagation(container);
    }
    if (typeof L.DomEvent.disableScrollPropagation === 'function') {
      L.DomEvent.disableScrollPropagation(container);
    }
  }, [isNarrowViewport, isExpanded]);

  const stopEventPropagation = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  const handlePan = (dx: number, dy: number) => (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (typeof map?.panBy === 'function') {
      map.panBy([dx, dy], { animate: !prefersReducedMotion });
    }
  };

  const buttonClassName =
    'pointer-events-auto flex h-11 w-11 items-center justify-center rounded-lg border border-gray-400 bg-white/95 text-gray-900 shadow-md transition-colors hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-focus-ring,#B91C1C)] focus-visible:ring-offset-1 dark:border-gray-500 dark:bg-gray-900/95 dark:text-gray-100 dark:hover:bg-gray-800';

  if (isNarrowViewport && !isExpanded) {
    return (
      <div
        ref={containerRef}
        className="pointer-events-none absolute top-3 right-3 z-[650]"
      >
        <button
          type="button"
          aria-label="Open map pan controls"
          aria-expanded={false}
          aria-controls="map-pan-controls-panel"
          className={`${buttonClassName} rounded-full`}
          onClick={(e) => {
            e.stopPropagation();
            setIsExpanded(true);
          }}
          onDoubleClick={stopEventPropagation}
          onPointerDown={stopEventPropagation}
          onMouseDown={stopEventPropagation}
        >
          <Icon name="Map" size={18} />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      id="map-pan-controls-panel"
      role="group"
      aria-label="Map pan controls"
      className="pointer-events-none absolute top-3 right-3 z-[650] grid grid-cols-3 gap-1"
    >
      <div aria-hidden="true" />
      <button
        type="button"
        aria-label="Pan map north"
        className={buttonClassName}
        onClick={handlePan(0, -MAP_PAN_STEP_PX)}
        onDoubleClick={stopEventPropagation}
        onPointerDown={stopEventPropagation}
        onMouseDown={stopEventPropagation}
      >
        <Icon name="ArrowUp" size={18} />
      </button>
      <div aria-hidden="true" />
      <button
        type="button"
        aria-label="Pan map west"
        className={buttonClassName}
        onClick={handlePan(-MAP_PAN_STEP_PX, 0)}
        onDoubleClick={stopEventPropagation}
        onPointerDown={stopEventPropagation}
        onMouseDown={stopEventPropagation}
      >
        <Icon name="ArrowLeft" size={18} />
      </button>
      {isNarrowViewport ? (
        <button
          type="button"
          aria-label="Close map pan controls"
          aria-expanded={true}
          aria-controls="map-pan-controls-panel"
          className={buttonClassName}
          onClick={(e) => {
            e.stopPropagation();
            setIsExpanded(false);
          }}
          onDoubleClick={stopEventPropagation}
          onPointerDown={stopEventPropagation}
          onMouseDown={stopEventPropagation}
        >
          <Icon name="X" size={18} />
        </button>
      ) : (
        <div aria-hidden="true" />
      )}
      <button
        type="button"
        aria-label="Pan map east"
        className={buttonClassName}
        onClick={handlePan(MAP_PAN_STEP_PX, 0)}
        onDoubleClick={stopEventPropagation}
        onPointerDown={stopEventPropagation}
        onMouseDown={stopEventPropagation}
      >
        <Icon name="ArrowRight" size={18} />
      </button>
      <div aria-hidden="true" />
      <button
        type="button"
        aria-label="Pan map south"
        className={buttonClassName}
        onClick={handlePan(0, MAP_PAN_STEP_PX)}
        onDoubleClick={stopEventPropagation}
        onPointerDown={stopEventPropagation}
        onMouseDown={stopEventPropagation}
      >
        <Icon name="ArrowDown" size={18} />
      </button>
      <div aria-hidden="true" />
    </div>
  );
};

/**
 * @interface ThingsToDoMapProps
 * @description Defines the props for the ThingsToDoMap component.
 * @property {AttractionDTO[]} attractions - An array of attraction objects to be displayed as markers on the map.
 * @property {[number, number]} [defaultCenter] - Default center coordinates [latitude, longitude] fallback.
 * @property {VenueMapPin | null} [venue] - Optional primary wedding venue marker details.
 * @property {string | null} [selectedAttractionId] - Currently selected attraction ID for pin highlighting.
 * @property {MapSelectionRequest | null} [selectionRequest] - Imperative request to focus and open a pin's popup.
 * @property {(attractionId: string | null) => void} [onSelectAttraction] - Callback when a marker is clicked on the map.
 * @property {(attractionId: string) => void} [onViewCard] - Callback when "View card" is clicked in an attraction popup.
 */
interface ThingsToDoMapProps {
  attractions: AttractionDTO[];
  defaultCenter?: [number, number];
  venue?: VenueMapPin | null;
  selectedAttractionId?: string | null;
  selectionRequest?: MapSelectionRequest | null;
  onSelectAttraction?: (attractionId: string | null) => void;
  onViewCard?: (attractionId: string) => void;
}

/**
 * @function ThingsToDoMap
 * @description A React component that displays a Leaflet map with clustered markers for the wedding venue and attractions.
 * Filters out invalid (0, 0) coordinates and renders an empty placeholder when no valid coordinates exist.
 */
const ThingsToDoMap: React.FC<ThingsToDoMapProps> = ({
  attractions,
  defaultCenter = DEFAULT_MAP_CENTER,
  venue,
  selectedAttractionId,
  selectionRequest,
  onSelectAttraction,
  onViewCard,
}) => {
  const { resolvedTheme } = useTheme();
  const [clusterStatusMessage, setClusterStatusMessage] = useState('');
  const handleClusterAnnouncement = useCallback((message: string) => {
    setClusterStatusMessage(message);
  }, []);

  const defaultLat = defaultCenter?.[0];
  const defaultLng = defaultCenter?.[1];
  const venueLat = venue?.latitude;
  const venueLng = venue?.longitude;
  const hasValidDefaultCenter = hasValidCoordinates(defaultLat, defaultLng);
  const hasValidVenue = Boolean(venue && hasValidCoordinates(venueLat, venueLng));
  const { validAttractions, centroid } = useMemo(
    () => calculateBoundsAndCentroid(attractions, defaultCenter, venue),
    [attractions, defaultCenter, venue]
  );
  const venueCoords = useMemo<LatLonCoordinates | null>(() => {
    if (hasValidVenue && hasValidCoordinates(venueLat, venueLng)) {
      return { latitude: venueLat as number, longitude: venueLng as number };
    }
    if (hasValidDefaultCenter && hasValidCoordinates(defaultLat, defaultLng)) {
      return { latitude: defaultLat as number, longitude: defaultLng as number };
    }
    return null;
  }, [hasValidVenue, venueLat, venueLng, hasValidDefaultCenter, defaultLat, defaultLng]);

  if (typeof window === 'undefined') {
    return null;
  }

  if (validAttractions.length === 0 && !hasValidVenue && !hasValidDefaultCenter) {
    return (
      <div
        role="region"
        aria-label="Things to do map"
        data-testid="map-empty-placeholder"
        className="h-full w-full min-h-[24rem] flex flex-col items-center justify-center p-6 text-center bg-gray-100 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700 rounded-lg"
      >
        <p className="text-base font-semibold text-gray-800 dark:text-gray-100">
          Map locations coming soon
        </p>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1 max-w-sm">
          Interactive pins will appear here once venue or local attraction coordinates are configured.
        </p>
      </div>
    );
  }

  const initialCenter: [number, number] = hasValidDefaultCenter
    ? [defaultCenter[0], defaultCenter[1]]
    : centroid;

  const isStaticDemo =
    typeof document !== 'undefined' && document.documentElement.dataset.staticDemo === 'true';

  const offlineLightTile =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="#F1F5F9"/><path d="M0 64H256M0 128H256M0 192H256M64 0V256M128 0V256M192 0V256" stroke="#CBD5E1" stroke-width="1"/><path d="M0 24L256 216M36 256L228 0" stroke="#E2E8F0" stroke-width="4"/></svg>'
    );
  const offlineDarkTile =
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" fill="#1E293B"/><path d="M0 64H256M0 128H256M0 192H256M64 0V256M128 0V256M192 0V256" stroke="#334155" stroke-width="1"/><path d="M0 24L256 216M36 256L228 0" stroke="#0F172A" stroke-width="4"/></svg>'
    );

  const tileUrl = isStaticDemo
    ? resolvedTheme === 'dark'
      ? offlineDarkTile
      : offlineLightTile
    : resolvedTheme === 'dark'
      ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
      : 'https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png';

  const tileAttribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>';

  const venueTitle =
    venue && isNonPlaceholderVenueText(venue.name) ? venue.name!.trim() : 'Wedding Venue';
  const venueDirectionsUrl = hasValidVenue
    ? resolveDirectionsUrl({
      latitude: venue!.latitude,
      longitude: venue!.longitude,
      directions: venue?.address || venueTitle,
    })
    : undefined;

  return (
    <>
      <LiveStatusRegion data-testid="map-cluster-status">
        {clusterStatusMessage}
      </LiveStatusRegion>
      <MapContainer
        center={initialCenter}
        zoom={13}
        style={{ height: '100%', width: '100%' }}
        role="region"
        aria-label="Things to do map"
      >
        <MapController attractions={attractions} defaultCenter={initialCenter} venue={venue} />
        <MapPanControls />
        <TileLayer
          url={tileUrl}
          attribution={tileAttribution}
        />
        <ClusteredMarkers
          attractions={validAttractions}
          hasValidVenue={hasValidVenue}
          venue={venue}
          venueTitle={venueTitle}
          venueDirectionsUrl={venueDirectionsUrl}
          venueCoords={venueCoords}
          selectedAttractionId={selectedAttractionId}
          selectionRequest={selectionRequest}
          onSelectAttraction={onSelectAttraction}
          onViewCard={onViewCard}
          onClusterAnnouncement={handleClusterAnnouncement}
        />
      </MapContainer>
    </>
  );
};

export default ThingsToDoMap;
