'use client';

import { RouteErrorFallback } from '@/components/ui/RouteErrorFallback';

export default function GuestClaimError({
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
      title="Gift Reservation Error"
      message="An unexpected error occurred while verifying your gift reservation. Please try again or return home."
      resetLabel="Try Again"
      secondaryAction={{
        label: 'Return Home',
        href: '/',
      }}
    />
  );
}
