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
        {visibleStores.map(({ store, safeHref }) => (
          <div
            key={store.id}
            data-testid={`external-store-card-${store.id}`}
            className="bg-surface rounded-2xl border border-stone-200 dark:border-stone-700 p-4 shadow-sm hover:shadow-md transition-shadow flex flex-col justify-between"
          >
            <div className="mb-4">
              <h3 className="font-semibold text-foreground text-sm md:text-base">
                {store.name}
              </h3>
              {store.note && (
                <p className="text-xs text-muted-text mt-1 leading-relaxed">
                  {store.note}
                </p>
              )}
            </div>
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
          </div>
        ))}
      </div>
    </section>
  );
}
