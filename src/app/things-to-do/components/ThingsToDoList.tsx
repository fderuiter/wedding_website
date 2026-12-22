'use client';

import React, { useState, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { AccommodationsShowcase } from './AccommodationsShowcase';
import ThingsToDoCard from './ThingsToDoCard';
import type { MapSelectionRequest, VenueMapPin } from './ThingsToDoMap';
import type { AttractionDTO } from '@/features/attractions';
import { useFilter } from '@/hooks/useFilter';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { useDraftPreviewListener } from '@/hooks/useDraftPreviewListener';
import { CategoryFilter } from '@/components/ui/CategoryFilter';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import EmptyState from '@/components/EmptyState';
import { useEffectiveDemoSiteConfig, useOptionalDemo } from '@/components/demo/DemoContext';
import { useStaticDemoPageOverrides } from '@/lib/staticDemo/runtime';
import { partitionAttractionsByHotel } from '@/utils/attractions';
import {
  formatVenueStreetAddress,
  hasValidCoordinates,
  isNonPlaceholderVenueText,
} from '@/utils/maps';

interface ThingsToDoListProps {
  attractions: AttractionDTO[];
  defaultCenter?: [number, number];
  venue?: VenueMapPin | null;
  timezone?: string | null;
}

const ThingsToDoMap = dynamic(() => import('./ThingsToDoMap'), {
  ssr: false,
  loading: () => <div className="bg-gray-200 dark:bg-gray-800 animate-pulse w-full h-full" />,
});

const ThingsToDoList: React.FC<ThingsToDoListProps> = ({
  attractions: initialAttractions,
  defaultCenter,
  venue,
  timezone,
}) => {
  const demo = useOptionalDemo();
  const demoOverrides = useStaticDemoPageOverrides();
  const prefersReducedMotion = useReducedMotion();
  const [draftAttractions, setDraftAttractions] = useState<AttractionDTO[] | null>(null);
  const [selectedAttractionId, setSelectedAttractionId] = useState<string | null>(null);
  const [mapSelectionRequest, setMapSelectionRequest] = useState<MapSelectionRequest | null>(null);
  const selectionSeqRef = useRef(0);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);

  const handleShowOnMap = useCallback(
    (attractionId: string) => {
      selectionSeqRef.current += 1;
      setSelectedAttractionId(attractionId);
      setMapSelectionRequest({ id: attractionId, seq: selectionSeqRef.current });
      mapContainerRef.current?.scrollIntoView?.({
        behavior: prefersReducedMotion ? 'auto' : 'smooth',
        block: 'nearest',
      });
    },
    [prefersReducedMotion]
  );

  const handleViewCard = useCallback(
    (attractionId: string) => {
      setSelectedAttractionId(attractionId);
      if (typeof document !== 'undefined') {
        const cardEl = document.getElementById(`attraction-card-${attractionId}`);
        if (!cardEl) {
          return;
        }
        cardEl.scrollIntoView?.({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'center',
        });
        if (typeof cardEl.focus === 'function') {
          try {
            cardEl.focus({ preventScroll: true });
          } catch {
            cardEl.focus();
          }
        }
      }
    },
    [prefersReducedMotion]
  );
  const rawAttractions =
    draftAttractions ??
    (demo?.isDemoMode
      ? demo.activeDataset.attractions
      : (demoOverrides?.attractions ?? initialAttractions));
  const attractions = useMemo(
    () => (Array.isArray(rawAttractions) ? rawAttractions : []),
    [rawAttractions]
  );

  const { hotels: hotelAttractions, localAttractions } = useMemo(
    () => partitionAttractionsByHotel(attractions),
    [attractions]
  );

  const {
    categories,
    selectedCategories,
    setSelectedCategories,
    filteredItems: filteredLocalAttractions,
  } = useFilter(localAttractions, useCallback((attraction: AttractionDTO) => attraction.category, []));

  const mapAttractions = useMemo(
    () => [...hotelAttractions, ...filteredLocalAttractions],
    [hotelAttractions, filteredLocalAttractions]
  );

  useDraftPreviewListener('attractions', (draftData) => {
    if (Array.isArray(draftData)) {
      setDraftAttractions(draftData as AttractionDTO[]);
    }
  });

  const defaultCenterLat = defaultCenter?.[0];
  const defaultCenterLng = defaultCenter?.[1];
  const hasDefaultCenter = Array.isArray(defaultCenter);
  const venueName = venue?.name;
  const venueAddress = venue?.address;
  const venueLat = venue?.latitude;
  const venueLng = venue?.longitude;
  const hasVenueProp = Boolean(venue);
  const isVenueNull = venue === null;

  const hasDemoConfig = Boolean(demo?.isDemoMode || demoOverrides?.config);
  const effectiveConfig = useEffectiveDemoSiteConfig({
    venueName: venue?.name,
    venueAddress: venue?.address,
    latitude: venue?.latitude ?? defaultCenter?.[0],
    longitude: venue?.longitude ?? defaultCenter?.[1],
    timezone,
  });

  const effectiveConfigLat = effectiveConfig.latitude;
  const effectiveConfigLng = effectiveConfig.longitude;
  const hasValidDemoCoords =
    hasDemoConfig && hasValidCoordinates(effectiveConfigLat, effectiveConfigLng);
  const effectiveConfigVenueName = isNonPlaceholderVenueText(effectiveConfig.venueName)
    ? effectiveConfig.venueName.trim()
    : venueName || 'Wedding Venue';
  const effectiveConfigVenueAddress =
    formatVenueStreetAddress(effectiveConfig) || venueAddress || '';

  const effectiveCenter = useMemo<[number, number] | undefined>(() => {
    if (
      hasValidDemoCoords &&
      typeof effectiveConfigLat === 'number' &&
      typeof effectiveConfigLng === 'number'
    ) {
      return [effectiveConfigLat, effectiveConfigLng];
    }

    if (hasDefaultCenter && typeof defaultCenterLat === 'number' && typeof defaultCenterLng === 'number') {
      return [defaultCenterLat, defaultCenterLng];
    }

    return undefined;
  }, [
    hasValidDemoCoords,
    effectiveConfigLat,
    effectiveConfigLng,
    hasDefaultCenter,
    defaultCenterLat,
    defaultCenterLng,
  ]);

  const effectiveVenue = useMemo<VenueMapPin | null | undefined>(() => {
    if (
      hasValidDemoCoords &&
      typeof effectiveConfigLat === 'number' &&
      typeof effectiveConfigLng === 'number'
    ) {
      return {
        name: effectiveConfigVenueName,
        address: effectiveConfigVenueAddress,
        latitude: effectiveConfigLat,
        longitude: effectiveConfigLng,
      };
    }

    if (!hasVenueProp) {
      return isVenueNull ? null : undefined;
    }

    return {
      name: venueName,
      address: venueAddress,
      latitude: venueLat,
      longitude: venueLng,
    };
  }, [
    hasValidDemoCoords,
    effectiveConfigLat,
    effectiveConfigLng,
    effectiveConfigVenueName,
    effectiveConfigVenueAddress,
    hasVenueProp,
    isVenueNull,
    venueName,
    venueAddress,
    venueLat,
    venueLng,
  ]);

  const effectiveVenueLat = effectiveVenue?.latitude;
  const effectiveVenueLng = effectiveVenue?.longitude;
  const hasEffectiveVenue = Boolean(effectiveVenue);
  const effectiveCenterLat = effectiveCenter?.[0];
  const effectiveCenterLng = effectiveCenter?.[1];
  const hasEffectiveCenter = Boolean(effectiveCenter);

  const venueCoords = useMemo(() => {
    if (hasEffectiveVenue) {
      return { latitude: effectiveVenueLat, longitude: effectiveVenueLng };
    }
    if (hasEffectiveCenter) {
      return { latitude: effectiveCenterLat, longitude: effectiveCenterLng };
    }
    return undefined;
  }, [
    hasEffectiveVenue,
    effectiveVenueLat,
    effectiveVenueLng,
    hasEffectiveCenter,
    effectiveCenterLat,
    effectiveCenterLng,
  ]);

  const effectiveTimezone = effectiveConfig.timezone ?? timezone;

  const filterStatusMessage =
    selectedCategories.length > 0
      ? `Showing ${filteredLocalAttractions.length} ${
        filteredLocalAttractions.length === 1 ? 'attraction' : 'attractions'
      } for ${selectedCategories.join(', ')}.`
      : `Showing all ${filteredLocalAttractions.length} ${
        filteredLocalAttractions.length === 1 ? 'attraction' : 'attractions'
      }.`;

  return (
    <div className="space-y-14">
      <AccommodationsShowcase
        hotels={hotelAttractions}
        venueCoords={venueCoords}
        timezone={effectiveTimezone}
        selectedAttractionId={selectedAttractionId}
        onShowOnMap={handleShowOnMap}
      />

      <section aria-labelledby="local-attractions-heading" className="space-y-6">
        <div className="border-b border-gray-200 dark:border-gray-700 pb-3">
          <h2
            id="local-attractions-heading"
            className="text-2xl sm:text-3xl font-bold text-primary dark:text-primary"
          >
            Local Attractions &amp; Dining
          </h2>
        </div>

        <LiveStatusRegion data-testid="things-to-do-filter-status">
          {filterStatusMessage}
        </LiveStatusRegion>

        <div className="flex justify-center gap-2 flex-wrap print:hidden">
          <CategoryFilter
            categories={categories}
            selected={selectedCategories}
            onChange={setSelectedCategories}
            label="Filter attractions by category"
            className="justify-center mb-2"
          />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
          <div
            ref={mapContainerRef}
            className="relative h-96 lg:h-[520px] lg:sticky lg:top-24 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden shadow-lg scroll-mt-24 print:hidden"
          >
            <ThingsToDoMap
              attractions={mapAttractions}
              defaultCenter={effectiveCenter}
              venue={effectiveVenue}
              selectedAttractionId={selectedAttractionId}
              selectionRequest={mapSelectionRequest}
              onSelectAttraction={setSelectedAttractionId}
              onViewCard={handleViewCard}
            />
          </div>
          <div
            data-testid="local-attractions-list"
            className="grid grid-cols-1 gap-6 print:grid-cols-2 print:overflow-visible"
          >
            {filteredLocalAttractions.length === 0 ? (
              <div className="col-span-full">
                <EmptyState
                  message={
                    selectedCategories.length > 0
                      ? 'No attractions match the selected categories.'
                      : 'No attractions have been added yet. Please check back later!'
                  }
                  onAction={selectedCategories.length > 0 ? () => setSelectedCategories([]) : undefined}
                  actionLabel={selectedCategories.length > 0 ? 'Clear filters' : undefined}
                />
              </div>
            ) : (
              filteredLocalAttractions.map((attraction) => (
                <ThingsToDoCard
                  key={attraction.id || attraction.name}
                  attraction={attraction}
                  venueCoords={venueCoords}
                  headingLevel="h3"
                  layout="horizontal"
                  timezone={effectiveTimezone}
                  isSelected={Boolean(attraction.id && selectedAttractionId === attraction.id)}
                  onShowOnMap={handleShowOnMap}
                />
              ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

export default ThingsToDoList;
