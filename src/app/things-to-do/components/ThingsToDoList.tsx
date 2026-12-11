'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { AccommodationsShowcase } from './AccommodationsShowcase';
import ThingsToDoCard from './ThingsToDoCard';
import type { MapSelectionRequest, VenueMapPin } from './ThingsToDoMap';
import type { AttractionDTO } from '@/features/attractions';
import { useFilter } from '@/hooks/useFilter';
import { useReducedMotion } from '@/hooks/useReducedMotion';
import { CategoryFilter } from '@/components/ui/CategoryFilter';
import { LiveStatusRegion } from '@/components/ui/LiveStatusRegion';
import EmptyState from '@/components/EmptyState';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { useStaticDemoPageOverrides } from '@/lib/staticDemo/runtime';
import { partitionAttractionsByHotel } from '@/utils/attractions';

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
        cardEl?.scrollIntoView?.({
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
          block: 'center',
        });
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

  useEffect(() => {
    if (typeof window !== 'undefined' && window !== window.parent) {
      const handleMessage = (event: MessageEvent) => {
        if (event.origin && event.origin !== window.location.origin) {
          return;
        }
        if (
          event.data?.type === 'DRAFT_UPDATE' &&
          event.data.draftType === 'attractions' &&
          Array.isArray(event.data.draftData)
        ) {
          setDraftAttractions(event.data.draftData);
        }
      };
      window.addEventListener('message', handleMessage);
      return () => window.removeEventListener('message', handleMessage);
    }
  }, []);

  let effectiveCenter = defaultCenter;
  let effectiveVenue = venue;
  if (demo?.isDemoMode) {
    const overrideLat = demo.configOverrides.latitude;
    const overrideLng = demo.configOverrides.longitude;
    if (
      typeof overrideLat === 'number' &&
      typeof overrideLng === 'number' &&
      Number.isFinite(overrideLat) &&
      Number.isFinite(overrideLng) &&
      (overrideLat !== 0 || overrideLng !== 0)
    ) {
      effectiveCenter = [overrideLat, overrideLng];
      effectiveVenue = {
        name: demo.configOverrides.venueName?.trim() || venue?.name || 'Wedding Venue',
        address: demo.configOverrides.venueAddress?.trim() || venue?.address || '',
        latitude: overrideLat,
        longitude: overrideLng,
      };
    } else if (demo.archetype === 'destination') {
      effectiveCenter = [25.7743, -80.1304];
      effectiveVenue = {
        name: 'Oceanview Palms Beachfront Pavilion',
        address: '450 Ocean Drive, Miami Beach, FL 33139',
        latitude: 25.7743,
        longitude: -80.1304,
      };
    } else if (demo.archetype === 'romantic') {
      effectiveCenter = [38.2975, -122.2869];
      effectiveVenue = {
        name: 'Willow Creek Botanical Arbor',
        address: '1120 Silverado Trail, Napa, CA 94558',
        latitude: 38.2975,
        longitude: -122.2869,
      };
    }
  } else if (
    demoOverrides?.config &&
    Number.isFinite(demoOverrides.config.latitude) &&
    Number.isFinite(demoOverrides.config.longitude) &&
    (demoOverrides.config.latitude !== 0 || demoOverrides.config.longitude !== 0)
  ) {
    effectiveCenter = [demoOverrides.config.latitude, demoOverrides.config.longitude];
    effectiveVenue = {
      name: demoOverrides.config.venueName?.trim() || venue?.name || 'Wedding Venue',
      address: demoOverrides.config.venueAddress?.trim() || venue?.address || '',
      latitude: demoOverrides.config.latitude,
      longitude: demoOverrides.config.longitude,
    };
  }

  const venueCoords = effectiveVenue
    ? { latitude: effectiveVenue.latitude, longitude: effectiveVenue.longitude }
    : effectiveCenter
      ? { latitude: effectiveCenter[0], longitude: effectiveCenter[1] }
      : undefined;

  const effectiveTimezone =
    (demo?.isDemoMode ? demo.configOverrides.timezone : demoOverrides?.config?.timezone) ??
    timezone;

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
