'use client';

import { RouteErrorFallback } from '@/components/ui/RouteErrorFallback';

export default function ProjectInfoError({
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
      title="About This Project Error"
      message="An unexpected error occurred while loading the project overview and architecture details. Please try again or return home."
      resetLabel="Try Again"
      secondaryAction={{
        label: 'Return Home',
        href: '/',
      }}
    />
  );
}
