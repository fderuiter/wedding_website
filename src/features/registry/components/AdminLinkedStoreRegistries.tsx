'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Icon } from '@/components/ui/Icon';
import { useToast } from '@/components/ui/ToastProvider';
import {
  getExternalRegistryPreset,
  sanitizeExternalRegistryHref,
} from '@/utils/externalRegistryPresets';
import type { ExternalRegistry } from '../types';
import {
  ExternalRegistryForm,
  type ExternalRegistryFormValues,
} from './ExternalRegistryForm';

export interface AdminLinkedStoreRegistriesProps {
  stores?: readonly ExternalRegistry[];
  onCreateStore?: (_values: ExternalRegistryFormValues) => Promise<unknown>;
  onUpdateStore?: (
    _id: string,
    _values: Partial<ExternalRegistryFormValues>,
  ) => Promise<unknown>;
  onDeleteStore?: (_id: string) => Promise<unknown>;
  onReorderStores?: (_orderedIds: string[]) => Promise<unknown>;
  onAnnounce?: (_message: string) => void;
}

export function AdminLinkedStoreRegistries({
  stores = [],
  onCreateStore,
  onUpdateStore,
  onDeleteStore,
  onReorderStores,
  onAnnounce,
}: AdminLinkedStoreRegistriesProps) {
  const { addToast, confirm } = useToast();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingStore, setEditingStore] = useState<ExternalRegistry | null>(null);
  const [isCreateDirty, setIsCreateDirty] = useState(false);
  const [isEditDirty, setIsEditDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [busyStoreId, setBusyStoreId] = useState<string | null>(null);

  const handleCreate = async (values: ExternalRegistryFormValues) => {
    if (!onCreateStore) return;
    setIsSaving(true);
    try {
      await onCreateStore(values);
      const message = `Linked ${values.name}.`;
      onAnnounce?.(message);
      addToast(message, 'success');
      setIsCreateDirty(false);
      setIsCreateOpen(false);
    } catch (error) {
      addToast(
        `Failed to link store registry: ${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleUpdate = async (values: ExternalRegistryFormValues) => {
    if (!editingStore || !onUpdateStore) return;
    setIsSaving(true);
    try {
      await onUpdateStore(editingStore.id, values);
      const message = `Updated ${values.name}.`;
      onAnnounce?.(message);
      addToast(message, 'success');
      setIsEditDirty(false);
      setEditingStore(null);
    } catch (error) {
      addToast(
        `Failed to update store registry: ${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleVisibility = async (store: ExternalRegistry) => {
    if (!onUpdateStore) return;
    const nextVisible = store.isVisible === false;
    setBusyStoreId(store.id);
    try {
      await onUpdateStore(store.id, { isVisible: nextVisible });
      const message = nextVisible
        ? `Showing ${store.name} on public registry.`
        : `Hid ${store.name} from public registry.`;
      onAnnounce?.(message);
      addToast(message, 'success');
    } catch (error) {
      addToast(
        `Failed to update visibility: ${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    } finally {
      setBusyStoreId(null);
    }
  };

  const handleMoveStore = async (index: number, direction: 'up' | 'down') => {
    if (!onReorderStores) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= stores.length) return;

    const nextOrder = [...stores];
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(targetIndex, 0, moved);
    const orderedIds = nextOrder.map((entry) => entry.id);

    onAnnounce?.(`Moved ${moved.name} to position ${targetIndex + 1} of ${nextOrder.length}.`);
    try {
      await onReorderStores(orderedIds);
    } catch {
      // Error toast and rollback are handled by useAdminRegistry
    }
  };

  const handleDelete = async (store: ExternalRegistry) => {
    if (!onDeleteStore) return;
    const confirmed = await confirm(
      `Are you sure you want to remove "${store.name}" from your linked store registries?`,
    );
    if (!confirmed) return;

    setBusyStoreId(store.id);
    try {
      await onDeleteStore(store.id);
      const message = `Removed ${store.name}.`;
      onAnnounce?.(message);
      addToast(message, 'success');
    } catch (error) {
      addToast(
        `Failed to remove store registry: ${error instanceof Error ? error.message : String(error)}`,
        'error',
      );
    } finally {
      setBusyStoreId(null);
    }
  };

  return (
    <section
      aria-labelledby="admin-linked-stores-heading"
      data-testid="admin-linked-store-registries"
      className="mb-8 rounded-xl shadow-lg bg-surface border border-stone-200 dark:border-stone-700 p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div>
          <h2
            id="admin-linked-stores-heading"
            className="text-xl font-bold text-foreground"
          >
            Linked Store Registries
          </h2>
          <p className="text-xs text-muted-text mt-0.5">
            Partner retailer links shown in the &ldquo;Shop Our Store Registries&rdquo; directory above individual gifts.
          </p>
        </div>
        {onCreateStore && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="h-9 min-h-9"
            onClick={() => setIsCreateOpen(true)}
          >
            Link Store Registry
          </Button>
        )}
      </div>

      {stores.length === 0 ? (
        <p className="text-sm text-muted-text py-3">
          No partner store registries linked yet. Link Amazon, Target, Crate &amp; Barrel, Williams Sonoma, or any custom retailer registry without scraping individual items.
        </p>
      ) : (
        <ul className="divide-y divide-stone-200 dark:divide-stone-700">
          {stores.map((store, index) => {
            const preset = getExternalRegistryPreset(store.provider);
            const isVisible = store.isVisible !== false;
            const safeHref = sanitizeExternalRegistryHref(store.url);
            const isRowBusy = busyStoreId === store.id;

            return (
              <li
                key={store.id}
                data-testid={`admin-store-row-${store.id}`}
                className="py-3.5 first:pt-1 last:pb-1 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <div className="flex items-center gap-1 shrink-0 pt-0.5">
                    <button
                      type="button"
                      disabled={index === 0 || isRowBusy}
                      aria-label={`Move ${store.name} up`}
                      onClick={() => void handleMoveStore(index, 'up')}
                      className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-stone-300 dark:border-stone-600 bg-surface text-foreground hover:border-primary hover:text-primary disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon name="ArrowUp" className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={index === stores.length - 1 || isRowBusy}
                      aria-label={`Move ${store.name} down`}
                      onClick={() => void handleMoveStore(index, 'down')}
                      className="inline-flex items-center justify-center min-h-9 min-w-9 rounded-lg border border-stone-300 dark:border-stone-600 bg-surface text-foreground hover:border-primary hover:text-primary disabled:opacity-40 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Icon name="ArrowDown" className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">
                        {store.name}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-stone-100 text-stone-800 dark:bg-stone-800 dark:text-stone-200 border border-stone-300 dark:border-stone-600">
                        {preset.label}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                          isVisible
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200 border border-emerald-300 dark:border-emerald-700'
                            : 'bg-stone-200 text-stone-800 dark:bg-stone-700 dark:text-stone-200 border border-stone-300 dark:border-stone-600'
                        }`}
                      >
                        {isVisible ? 'Visible' : 'Hidden'}
                      </span>
                      {store.isSample && (
                        <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200 border border-amber-300 dark:border-amber-700">
                          Sample
                        </span>
                      )}
                    </div>
                    {store.note && (
                      <p className="text-xs text-muted-text mt-1">
                        {store.note}
                      </p>
                    )}
                    {safeHref && (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 min-h-9 text-xs font-semibold text-primary hover:underline mt-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
                      >
                        <span>Preview Store Link</span>
                        <span aria-hidden="true">↗</span>
                        <span className="sr-only">
                          {' '}
                          — {store.name} (opens in a new tab)
                        </span>
                      </a>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {onUpdateStore && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-9"
                      disabled={isRowBusy}
                      aria-label={
                        isVisible
                          ? `Hide store registry: ${store.name}`
                          : `Show store registry: ${store.name}`
                      }
                      onClick={() => void handleToggleVisibility(store)}
                    >
                      {isVisible ? 'Hide' : 'Show'}
                    </Button>
                  )}
                  {onUpdateStore && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      className="min-h-9"
                      disabled={isRowBusy}
                      aria-label={`Edit store registry: ${store.name}`}
                      onClick={() => setEditingStore(store)}
                    >
                      Edit
                    </Button>
                  )}
                  {onDeleteStore && (
                    <Button
                      type="button"
                      variant="danger"
                      size="sm"
                      className="min-h-9"
                      disabled={isRowBusy}
                      aria-label={`Delete store registry: ${store.name}`}
                      onClick={() => void handleDelete(store)}
                    >
                      Delete
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <Dialog
        isOpen={isCreateOpen}
        isDirty={isCreateDirty}
        onClose={() => {
          if (!isSaving) {
            setIsCreateDirty(false);
            setIsCreateOpen(false);
          }
        }}
        title="Link Store Registry"
        className="max-w-lg w-full"
      >
        <ExternalRegistryForm
          onSubmit={handleCreate}
          onCancel={() => {
            setIsCreateDirty(false);
            setIsCreateOpen(false);
          }}
          onDirtyChange={setIsCreateDirty}
          isSubmitting={isSaving}
          submitLabel="Link Store Registry"
          idPrefix="admin-create-store"
        />
      </Dialog>

      <Dialog
        isOpen={Boolean(editingStore)}
        isDirty={isEditDirty}
        onClose={() => {
          if (!isSaving) {
            setIsEditDirty(false);
            setEditingStore(null);
          }
        }}
        title="Edit Store Registry"
        className="max-w-lg w-full"
      >
        {editingStore && (
          <ExternalRegistryForm
            key={editingStore.id}
            initialValues={editingStore}
            onSubmit={handleUpdate}
            onCancel={() => {
              setIsEditDirty(false);
              setEditingStore(null);
            }}
            onDirtyChange={setIsEditDirty}
            isSubmitting={isSaving}
            submitLabel="Save Changes"
            idPrefix="admin-edit-store"
          />
        )}
      </Dialog>
    </section>
  );
}
