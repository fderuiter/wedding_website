// src/app/add-item/page.tsx

'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import RegistryItemForm from '../components/RegistryItemForm';
import {
  ExternalRegistryForm,
  type ExternalRegistryFormValues,
} from '../components/ExternalRegistryForm';
import { BatchUrlScraper } from '../components/BatchUrlScraper';
import { CsvRegistryImport } from '../components/CsvRegistryImport';
import { RegistryItem } from '../types';
import { apiClient } from '@/lib/apiClient';
import { useAdminRegistry } from '@/hooks/admin/useAdminRegistry';
import { AdminEditorContainer } from '@/components/admin/AdminEditorContainer';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import { useToast } from '@/components/ui/ToastProvider';
import type { ExternalRegistryProvider } from '@/utils/externalRegistryPresets';

export type AddItemTab = 'single' | 'store-link' | 'batch' | 'csv';

const ADD_ITEM_TABS = [
  {
    value: 'single' as const,
    label: 'Single Item',
    id: 'tab-single',
    panelId: 'panel-single',
  },
  {
    value: 'store-link' as const,
    label: 'Store Link',
    id: 'tab-store-link',
    panelId: 'panel-store-link',
  },
  {
    value: 'batch' as const,
    label: 'Batch URLs',
    id: 'tab-batch',
    panelId: 'panel-batch',
  },
  {
    value: 'csv' as const,
    label: 'CSV Import',
    id: 'tab-csv',
    panelId: 'panel-csv',
  },
];

/**
 * @page AddRegistryItemPage
 * @description A page for administrators to add gifts or external store registry links.
 * Offers tabs for:
 * 1. Single Item: Manual entry or individual URL scraper.
 * 2. Store Link: Direct external retailer registry directory link (Amazon, Target, Crate & Barrel, Williams Sonoma, or Custom Store) saved without product scraping.
 * 3. Batch URLs: Ingest up to 20 retail URLs in parallel with concurrency limit of 5.
 * 4. CSV Import: Upload and parse spreadsheet export from external registries (Zola, Joy, etc.).
 *
 * @returns {JSX.Element} The rendered "Add Registry Item" page.
 */
export default function AddRegistryItemPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<AddItemTab>('single');
  const [storeLinkPrefill, setStoreLinkPrefill] = useState<{
    url: string;
    provider: ExternalRegistryProvider;
    name: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isSubmittingStore, setIsSubmittingStore] = useState(false);
  const { create, createStoreRegistry } = useAdminRegistry({ enabled: false });
  const { addToast } = useToast();

  const handleSwitchToStoreLink = (prefill: {
    url: string;
    provider: ExternalRegistryProvider;
    name: string;
  }) => {
    setStoreLinkPrefill(prefill);
    setActiveTab('store-link');
  };

  const handleAddSingle = async (values: Partial<RegistryItem>) => {
    setIsSubmitting(true);
    try {
      await create(values);
      addToast('Item added successfully!', 'success');
      router.push('/admin/dashboard/registry');
    } catch (error) {
      addToast(`Failed to add item: ${error instanceof Error ? error.message : String(error)}`, 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleAddStoreRegistry = async (values: ExternalRegistryFormValues) => {
    setIsSubmittingStore(true);
    try {
      if (createStoreRegistry) {
        await createStoreRegistry(values);
      } else {
        await apiClient.post('/api/registry/stores', values);
      }
      addToast('Store registry linked successfully!', 'success');
      router.push('/admin/dashboard/registry');
    } catch (error) {
      addToast(
        `Failed to link store registry: ${error instanceof Error ? error.message : String(error)}`,
        'error'
      );
    } finally {
      setIsSubmittingStore(false);
    }
  };

  return (
    <AdminEditorContainer title="Add Registry Items" headingLevel="h1">
      {/* Tab Navigation */}
      <div className="mb-6">
        <SegmentedTabs
          aria-label="Add Registry Item Modes"
          value={activeTab}
          onChange={setActiveTab}
          tabs={ADD_ITEM_TABS}
        />
      </div>

      {/* Tab Panels */}
      {activeTab === 'single' && (
        <SegmentedTabPanel id="panel-single" tabId="tab-single">
          <RegistryItemForm
            mode="add"
            onSubmit={handleAddSingle}
            onCancel={() => router.push('/admin/dashboard/registry')}
            onSwitchToStoreLink={handleSwitchToStoreLink}
            isSubmitting={isSubmitting}
            submitLabel="Add Item"
          />
        </SegmentedTabPanel>
      )}

      {activeTab === 'store-link' && (
        <SegmentedTabPanel id="panel-store-link" tabId="tab-store-link">
          <div className="mb-5 rounded-xl border border-stone-200 dark:border-stone-700 bg-surface p-4">
            <h2 className="text-base font-semibold text-foreground">
              Link a Partner Store Registry
            </h2>
            <p className="text-xs text-muted-text mt-1 leading-relaxed">
              Add a direct link to your Amazon, Target, Crate &amp; Barrel, Williams Sonoma, or custom retailer registry. Linked stores appear in the &ldquo;Shop Our Store Registries&rdquo; directory above your individual gifts and save immediately without scraping product pages.
            </p>
          </div>
          <ExternalRegistryForm
            initialValues={storeLinkPrefill ?? undefined}
            persistKey="registry_external_store_add_draft"
            onSubmit={handleAddStoreRegistry}
            onCancel={() => router.push('/admin/dashboard/registry')}
            isSubmitting={isSubmittingStore}
            submitLabel="Link Store Registry"
            idPrefix="add-store-link"
          />
        </SegmentedTabPanel>
      )}

      {activeTab === 'batch' && (
        <SegmentedTabPanel id="panel-batch" tabId="tab-batch">
          <BatchUrlScraper
            onSuccess={() => router.push('/admin/dashboard/registry')}
            onSwitchToStoreLink={handleSwitchToStoreLink}
          />
        </SegmentedTabPanel>
      )}

      {activeTab === 'csv' && (
        <SegmentedTabPanel id="panel-csv" tabId="tab-csv">
          <CsvRegistryImport onSuccess={() => router.push('/admin/dashboard/registry')} />
        </SegmentedTabPanel>
      )}
    </AdminEditorContainer>
  );
}
