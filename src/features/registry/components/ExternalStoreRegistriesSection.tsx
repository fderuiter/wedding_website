'use client';

import { useMemo } from 'react';
import { sanitizeExternalRegistryHref } from '@/utils/externalRegistryPresets';
import type { ExternalRegistry } from '../types';

export interface ExternalStoreRegistriesSectionProps {
  stores?: readonly ExternalRegistry[];
}

interface SanitizedStoreCard {
  store: ExternalRegistry;
  safeHref: string;
}

export function ExternalStoreRegistriesSection({
  stores = [],
}: ExternalStoreRegistriesSectionProps) {
  const visibleStores = useMemo<SanitizedStoreCard[]>(() => {
    if (!Array.isArray(stores) || stores.length === 0) {
      return [];
    }
    const items: SanitizedStoreCard[] = [];
    const sorted = [...stores].sort(
      (a, b) => (a.displayOrder ?? 0) - (b.displayOrder ?? 0),
    );
    for (const store of sorted) {
      if (store.isVisible === false) {
        continue;
      }
      const safeHref = sanitizeExternalRegistryHref(store.url);
      if (!safeHref) {
        continue;
      }
      items.push({ store, safeHref });
    }
    return items;
  }, [stores]);

  if (visibleStores.length === 0) {
    return null;
  }

  const gridClassName =
    visibleStores.length === 1
      ? 'grid grid-cols-1 max-w-md mx-auto gap-4'
      : visibleStores.length === 2
        ? 'grid grid-cols-1 sm:grid-cols-2 max-w-2xl mx-auto gap-4'
        : 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4';

  return (
    <section
      aria-labelledby="external-store-registries-heading"
      data-testid="external-store-registries-section"
      className="max-w-4xl mx-auto px-2 sm:px-4 mb-8"
    >
      <div className="text-center mb-4">
        <h2
          id="external-store-registries-heading"
          className="text-xl md:text-2xl font-serif font-bold text-foreground"
        >
          Shop Our Store Registries
        </h2>
        <p className="text-sm text-muted-text mt-1">
          Purchases on our partner store registries update automatically at checkout.
        </p>
      </div>
      <div className={gridClassName}>
        {visibleStores.map(({ store, safeHref }) => {
          const isSampleStore = Boolean(store.isSample);
          return (
            <div
              key={store.id}
              data-testid={`external-store-card-${store.id}`}
              className="bg-surface rounded-2xl border border-stone-200 dark:border-stone-700 p-5 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between"
            >
              <div className="mb-4">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-serif font-bold text-foreground text-base md:text-lg">
                    {store.name}
                  </h3>
                  {isSampleStore && (
                    <span
                      data-testid="sample-store-badge"
                      className="inline-flex items-center shrink-0 bg-badge text-badge-text border border-card-border text-xs font-bold px-2.5 py-0.5 rounded-full shadow-[var(--shadow-xs)]"
                    >
                      Sample
                    </span>
                  )}
                </div>
                {store.note && (
                  <p className="text-xs sm:text-sm text-muted-text mt-1 leading-relaxed">
                    {store.note}
                  </p>
                )}
              </div>
              {isSampleStore ? (
                <div className="space-y-1.5">
                  <button
                    type="button"
                    disabled
                    aria-disabled="true"
                    data-testid={`external-store-locked-${store.id}`}
                    className="inline-flex items-center justify-center min-h-9 border border-stone-300 dark:border-stone-600 bg-stone-100 dark:bg-stone-800 text-muted-text rounded-lg px-3 py-1.5 text-xs font-semibold w-full text-center cursor-not-allowed opacity-80"
                  >
                    <span>Sample Link Disabled</span>
                  </button>
                  <p className="text-[11px] text-amber-800 dark:text-amber-200 text-center">
                    Demo preview only — outbound navigation is disabled on sample stores.
                  </p>
                </div>
              ) : (
                <a
                  href={safeHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center min-h-9 border border-primary text-primary hover:bg-primary hover:text-[var(--color-text-on-primary,#ffffff)] rounded-lg px-3 py-1.5 text-xs font-semibold w-full text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span>Shop Registry</span>
                  <span aria-hidden="true" className="ml-1">
                    ↗
                  </span>
                  <span className="sr-only">
                    {' '}
                    — {store.name} (opens in a new tab)
                  </span>
                </a>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
