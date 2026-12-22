'use client';

import { useEffectiveDemoSiteConfig } from '@/components/demo/DemoContext';
import { formatVenueWeddingDate } from '@/utils/venueDateTime';

interface WeatherDateHeadingProps {
  weddingDate?: Date | string | null;
  timezone?: string | null;
}

export function WeatherDateHeading({
  weddingDate,
  timezone,
}: WeatherDateHeadingProps) {
  const effectiveConfig = useEffectiveDemoSiteConfig({
    weddingDate,
    timezone,
  });

  const formattedDate =
    formatVenueWeddingDate(
      effectiveConfig.weddingDate ?? undefined,
      effectiveConfig.timezone ?? undefined,
    ) || null;

  if (!formattedDate) {
    return null;
  }

  return (
    <p className="text-center text-lg sm:text-xl text-[var(--color-muted-text,#4b5563)] mb-10">
      {formattedDate}
    </p>
  );
}
