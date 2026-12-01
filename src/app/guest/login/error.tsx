'use client';

import { RouteErrorFallback } from '@/components/ui/RouteErrorFallback';

export default function GuestLoginError({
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
      title="Guest Sign-In Error"
      message="An unexpected error occurred while loading guest sign-in. Please try again or return home."
      resetLabel="Try Again"
      secondaryAction={{
        label: 'Return Home',
        href: '/',
      }}
    />
  );
}
