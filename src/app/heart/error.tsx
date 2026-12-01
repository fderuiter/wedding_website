'use client';

import { RouteErrorFallback } from '@/components/ui/RouteErrorFallback';

export default function HeartError({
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
      title="Interactive Heart Error"
      message="An unexpected error occurred while loading the interactive heart experience. Please try again or return home."
      resetLabel="Try Again"
      secondaryAction={{
        label: 'Return Home',
        href: '/',
      }}
    />
  );
}
