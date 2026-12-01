'use client';

import { RouteErrorFallback } from '@/components/ui/RouteErrorFallback';

export default function ArchiveError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <RouteErrorFallback
      error={error}
      reset={reset}
      title="Website Archive Error"
      message="An unexpected error occurred while loading the website archive. Please try again or return home."
      resetLabel="Try Again"
      secondaryAction={{
        label: 'Return Home',
        href: '/',
      }}
    />
  );
}
