'use client';

import { useEffect } from 'react';

const GLOBAL_ERROR_TITLE = 'Critical Application Error';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    document.title = GLOBAL_ERROR_TITLE;
    // Log the error to an error reporting service
    console.error('Global error caught:', error);
  }, [error]);

  return (
    <html lang="en">
      <head>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{GLOBAL_ERROR_TITLE}</title>
      </head>
      <body style={{ backgroundColor: 'var(--color-background, #111827)', color: 'var(--color-foreground, #F9FAFB)', margin: 0, fontFamily: 'var(--font-sans, sans-serif)' }}>
        <main
          id="main-content"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '100vh', padding: '1rem', boxSizing: 'border-box' }}
        >
          <div
            role="alert"
            aria-live="assertive"
            style={{ padding: '2rem', maxWidth: '400px', width: '100%', textAlign: 'center', backgroundColor: 'color-mix(in srgb, var(--color-foreground, #F9FAFB) 5%, var(--color-background, #111827))', borderRadius: '0.75rem', border: '1px solid var(--color-border, #4B5563)' }}
          >
            <h1 style={{ fontSize: '1.5rem', fontWeight: 'bold', marginBottom: '1rem', color: 'var(--color-primary-text, #FCA5A5)' }}>
              {GLOBAL_ERROR_TITLE}
            </h1>
            <p style={{ color: 'var(--color-foreground, #F9FAFB)', opacity: 0.8, marginBottom: '1.5rem' }}>
              A critical error occurred while rendering the application shell.
            </p>
            <button
              type="button"
              onClick={() => reset()}
              style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: '0.375rem', fontSize: '0.875rem', fontWeight: 500, backgroundColor: 'var(--color-primary, #B91C1C)', color: 'var(--color-text-on-primary, #FFFFFF)', height: '2.5rem', padding: '0 1rem', width: '100%', border: 'none', cursor: 'pointer' }}
            >
              Try Again
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
