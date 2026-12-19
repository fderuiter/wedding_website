'use client';
import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';

import type { AttractionDTO } from '@/features/attractions';
import type { ContentNodeDTO } from '@/features/content';
import { useAdminAttractions } from '@/hooks/admin/useAdminAttractions';
import { useAdminContent } from '@/hooks/admin/useAdminContent';
import { useAdminSettings } from '@/hooks/admin/useAdminSettings';
import { useStudioDraftLifecycle } from '@/hooks/admin/useStudioDraftLifecycle';

import AdminPreviewLayout from '@/components/admin/AdminPreviewLayout';
import { AdminEditorContainer } from '@/components/admin/AdminEditorContainer';
import { AdminViewState } from '@/components/admin/AdminViewState';
import { AttractionEditorForm, AttractionCard } from '@/components/admin/AttractionEditor';
import { Button } from '@/components/ui/Button';
import { FormGroup, Input, Label, Textarea } from '@/components/ui/forms';
import { SegmentedTabs, SegmentedTabPanel } from '@/components/ui/SegmentedTabs';
import { useToast } from '@/components/ui/ToastProvider';
import { useFocusSuccessor } from '@/hooks/useFocusSuccessor';

type StudioTab = 'places' | 'travel';

interface LogisticsDraft {
  id?: string;
  title: string;
  description: string;
  category: string;
  locationName: string;
  tags: string[];
  extraData: Record<string, unknown>;
}

const EMPTY_ATTRACTION_DRAFT: Partial<AttractionDTO> = {};

const NEW_ATTRACTION_DRAFT: Partial<AttractionDTO> = {
  name: '',
  description: '',
  imageUrl: '',
  category: 'food',
  website: '',
  directions: '',
  latitude: 0,
  longitude: 0,
  isVisible: true,
  promoCode: '',
  bookingUrl: '',
  roomRate: '',
  cutoffDate: '',
  shuttleInfo: '',
};

const EMPTY_LOGISTICS_DRAFT: LogisticsDraft = {
  title: '',
  description: '',
  category: '',
  locationName: '',
  tags: ['Homepage', 'Logistics'],
  extraData: {},
};

function toPreviewAttraction(draft: Partial<AttractionDTO>) {
  return {
    id: draft.id || 'draft',
    name: draft.name ?? '',
    description: draft.description ?? '',
    image: {
      url: draft.imageUrl ?? draft.image?.url ?? '',
      altText: draft.imageAlt ?? draft.image?.altText ?? '',
      isDecorative: draft.imageDecorative ?? draft.image?.isDecorative ?? false,
    },
    category: draft.category || 'food',
    website: draft.website ?? '',
    directions: draft.directions ?? '',
    latitude: draft.latitude ?? 0,
    longitude: draft.longitude ?? 0,
    isVisible: draft.isVisible !== false,
    promoCode: draft.promoCode || null,
    bookingUrl: draft.bookingUrl || null,
    roomRate: draft.roomRate || null,
    cutoffDate: draft.cutoffDate || null,
    shuttleInfo: draft.shuttleInfo || null,
  };
}

function buildLogisticsDraft(node: ContentNodeDTO): LogisticsDraft {
  const data = (node.data as Record<string, unknown>) || {};
  const { title, description, category, locationName, ...rest } = data;
  return {
    id: node.id,
    title: typeof title === 'string' ? title : '',
    description: typeof description === 'string' ? description : '',
    category: typeof category === 'string' ? category : '',
    locationName: typeof locationName === 'string' ? locationName : '',
    tags: Array.isArray(node.tags) && node.tags.length > 0 ? node.tags : ['Homepage', 'Logistics'],
    extraData: rest,
  };
}

interface AttractionsDashboardContentProps {
  attractions: AttractionDTO[];
  fetchAll: () => unknown;
  create: (_payload: Partial<AttractionDTO>) => Promise<AttractionDTO>;
  update: (_id: string, _payload: Partial<AttractionDTO>) => Promise<AttractionDTO>;
  remove: (_id: string) => Promise<unknown>;
}

function AttractionsDashboardContent({
  attractions,
  fetchAll,
  create,
  update,
  remove,
}: AttractionsDashboardContentProps) {
  const router = useRouter();
  const { confirm } = useToast();
  const { containerRef, captureFocusTarget } = useFocusSuccessor<HTMLDivElement>();

  const [activeTab, setActiveTab] = useState<StudioTab>(() => {
    if (typeof window === 'undefined') return 'places';
    const params = new URLSearchParams(window.location.search);
    return params.get('tab') === 'travel' ? 'travel' : 'places';
  });
  const [hasActivatedTravelTab, setHasActivatedTravelTab] = useState<boolean>(
    () => activeTab === 'travel'
  );

  // Travel Advice & Logistics state backed by existing config & content-nodes endpoints
  const {
    config,
    loading: settingsLoading,
    saving: savingTravelAdvice,
    saveSettings,
    fetchAll: refetchSettings,
  } = useAdminSettings('global', {
    enabled: hasActivatedTravelTab,
    includeProfiles: false,
  });
  const {
    data: contentNodes,
    isLoading: contentLoading,
    error: contentError,
    fetchAll: refetchContent,
    create: createContentNode,
    update: updateContentNode,
    remove: removeContentNode,
  } = useAdminContent({
    type: 'Logistics',
    enabled: hasActivatedTravelTab,
  });

  const [travelAdviceOverride, setTravelAdviceOverride] = useState<string | null>(null);
  const savedTravelAdvice = typeof config?.travelAdvice === 'string' ? config.travelAdvice : '';
  const travelAdviceDraft = travelAdviceOverride ?? savedTravelAdvice;
  const isTravelAdviceDirty =
    travelAdviceOverride !== null && travelAdviceOverride !== savedTravelAdvice;

  const {
    isEditing: isEditingLogistics,
    draft: logisticsDraft,
    isDirty: isLogisticsDirty,
    startEditing: startEditingLogistics,
    setDraft: setLogisticsDraft,
    resetDraft: resetLogisticsDraft,
    confirmDiscardAndRun: confirmDiscardLogistics,
  } = useStudioDraftLifecycle<LogisticsDraft>({
    initialDraft: EMPTY_LOGISTICS_DRAFT,
    protectBeforeUnload: false,
  });
  const [logisticsFormError, setLogisticsFormError] = useState('');

  const {
    isEditing,
    draft: currentAttraction,
    isDirty: isAttractionDirty,
    entityId: attractionEntityId,
    startEditing: startEditingAttraction,
    patchDraft: patchAttractionDraft,
    resetDraft: resetAttractionDraft,
    mergePreview: mergeAttractionPreview,
    confirmDiscardAndRun: confirmDiscardAttraction,
  } = useStudioDraftLifecycle<Partial<AttractionDTO>, ReturnType<typeof toPreviewAttraction>>({
    initialDraft: EMPTY_ATTRACTION_DRAFT,
    normalizeDraft: toPreviewAttraction,
    externalDirty: isLogisticsDirty || isTravelAdviceDirty,
    protectBeforeUnload: true,
  });

  const hasAnyUnsavedChanges = isAttractionDirty || isLogisticsDirty || isTravelAdviceDirty;

  const logisticsNodes = useMemo(
    () =>
      (Array.isArray(contentNodes) ? contentNodes : []).filter((node) => {
        if (node.type !== 'Logistics') return false;
        const data = node.data as Record<string, unknown> | null | undefined;
        return !data?.ceremonyTitle;
      }),
    [contentNodes]
  );

  const handleSave = async () => {
    try {
      if (currentAttraction.id) {
        await update(currentAttraction.id, currentAttraction);
      } else {
        await create(currentAttraction);
      }
      resetAttractionDraft();
    } catch {
      // Error is handled by global MutationCache
    }
  };

  const handleDelete = async (id: string, e: React.MouseEvent<HTMLButtonElement>) => {
    const card = e.currentTarget.closest('.bg-white');
    const isConfirmed = await confirm('Are you sure you want to delete this attraction?');
    if (!isConfirmed) return;
    if (card) {
      captureFocusTarget(card as HTMLElement);
    }
    try {
      await remove(id);
    } catch {
      // Error is handled by global MutationCache
    }
  };

  const handleSaveTravelAdvice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;
    try {
      await saveSettings({
        ...config,
        travelAdvice: travelAdviceDraft,
      });
      setTravelAdviceOverride(null);
    } catch {
      // Error is handled by global MutationCache
    }
  };

  const handleOpenCreateLogistics = () => {
    void confirmDiscardLogistics(() => {
      setLogisticsFormError('');
      startEditingLogistics(EMPTY_LOGISTICS_DRAFT);
    });
  };

  const handleOpenEditLogistics = (node: ContentNodeDTO) => {
    void confirmDiscardLogistics(() => {
      setLogisticsFormError('');
      startEditingLogistics(buildLogisticsDraft(node));
    });
  };

  const handleCancelLogistics = () => {
    void confirmDiscardLogistics(() => {
      resetLogisticsDraft();
      setLogisticsFormError('');
    });
  };

  const handleOpenCreateAttraction = () => {
    void confirmDiscardAttraction(() => {
      startEditingAttraction(NEW_ATTRACTION_DRAFT);
    });
  };

  const handleOpenEditAttraction = (item: AttractionDTO) => {
    void confirmDiscardAttraction(() => {
      startEditingAttraction(item);
    });
  };

  const handleCancelAttraction = () => {
    void confirmDiscardAttraction(() => {
      resetAttractionDraft();
    });
  };

  const handleTabChange = (nextTab: StudioTab) => {
    if (nextTab === activeTab) return;
    void confirmDiscardAttraction(
      () => {
        resetAttractionDraft();
        resetLogisticsDraft();
        setLogisticsFormError('');
        setTravelAdviceOverride(null);
        if (nextTab === 'travel') {
          setHasActivatedTravelTab(true);
        }
        setActiveTab(nextTab);
      },
      { isDirty: hasAnyUnsavedChanges }
    );
  };

  const handleBackToDashboard = () => {
    void confirmDiscardAttraction(
      () => {
        router.push('/admin/dashboard');
      },
      { isDirty: hasAnyUnsavedChanges }
    );
  };

  const handleSaveLogisticsCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = logisticsDraft.title.trim();
    const trimmedDescription = logisticsDraft.description.trim();
    if (!trimmedTitle && !trimmedDescription) {
      setLogisticsFormError('Enter a card title or description before saving.');
      return;
    }

    const payload: Partial<ContentNodeDTO> = {
      type: 'Logistics',
      tags: logisticsDraft.tags.length > 0 ? logisticsDraft.tags : ['Homepage', 'Logistics'],
      data: {
        ...logisticsDraft.extraData,
        title: trimmedTitle,
        description: trimmedDescription,
        ...(logisticsDraft.category.trim() ? { category: logisticsDraft.category.trim() } : {}),
        ...(logisticsDraft.locationName.trim()
          ? { locationName: logisticsDraft.locationName.trim() }
          : {}),
      },
    };

    try {
      if (logisticsDraft.id) {
        await updateContentNode(logisticsDraft.id, payload);
      } else {
        await createContentNode(payload);
      }
      resetLogisticsDraft();
      setLogisticsFormError('');
    } catch {
      // Error is handled by global MutationCache
    }
  };

  const handleDeleteLogisticsCard = async (id: string) => {
    const isConfirmed = await confirm('Are you sure you want to delete this logistics card?');
    if (!isConfirmed) return;
    try {
      await removeContentNode(id);
    } catch {
      // Error is handled by global MutationCache
    }
  };

  const currentAttractionsWithDraft = useMemo(
    () => mergeAttractionPreview(attractions, toPreviewAttraction),
    [mergeAttractionPreview, attractions]
  );

  return (
    <AdminPreviewLayout
      previewUrl="/things-to-do"
      draftType="attractions"
      draftData={currentAttractionsWithDraft}
      entityId={attractionEntityId}
      onRestore={() => {
        resetAttractionDraft();
        resetLogisticsDraft();
        setLogisticsFormError('');
        setTravelAdviceOverride(null);
        fetchAll();
        if (hasActivatedTravelTab) {
          refetchSettings();
          refetchContent();
        }
      }}
    >
      <div className="py-10 px-4 sm:px-6 max-w-5xl mx-auto">
        <div className="flex flex-wrap justify-between items-center gap-4 mb-6">
          <h1 className="text-3xl font-extrabold text-primary">Attractions Studio</h1>
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="ghost" onClick={handleBackToDashboard}>Back to Dashboard</Button>
            {activeTab === 'places' ? (
              <Button onClick={handleOpenCreateAttraction}>Add New Attraction</Button>
            ) : (
              <Button onClick={handleOpenCreateLogistics}>Add Logistics Card</Button>
            )}
          </div>
        </div>

        <SegmentedTabs<StudioTab>
          aria-label="Attractions Studio sections"
          variant="outline"
          value={activeTab}
          onChange={handleTabChange}
          className="mb-8"
          tabs={[
            {
              value: 'places',
              id: 'attractions-tab-places',
              panelId: 'attractions-panel-places',
              label: `Hotels & Attractions (${attractions.length})`,
            },
            {
              value: 'travel',
              id: 'attractions-tab-travel',
              panelId: 'attractions-panel-travel',
              label:
                hasActivatedTravelTab && !contentLoading && !contentError
                  ? `Travel Advice & Logistics (${logisticsNodes.length})`
                  : 'Travel Advice & Logistics',
            },
          ]}
        />

        {activeTab === 'places' && (
          <SegmentedTabPanel
            id="attractions-panel-places"
            tabId="attractions-tab-places"
          >
            {isEditing && (
              <AdminEditorContainer title={`${currentAttraction.id ? 'Edit' : 'Create'} Attraction`}>
                <AttractionEditorForm
                  values={currentAttraction}
                  onChange={patchAttractionDraft}
                  onSubmit={handleSave}
                  onCancel={handleCancelAttraction}
                  submitLabel="Save"
                  cancelVariant="secondary"
                />
              </AdminEditorContainer>
            )}

            <div className="grid gap-4 pb-10" ref={containerRef}>
              {attractions.map((attraction) => (
                <AttractionCard
                  key={attraction.id}
                  attraction={attraction}
                  showSampleBadge
                  unnamedAriaFallback
                  className="dark:bg-gray-800 rounded-xl shadow border-primary dark:border-primary"
                  onEdit={handleOpenEditAttraction}
                  onDelete={handleDelete}
                />
              ))}
              {attractions.length === 0 && <p className="text-gray-500 dark:text-gray-400">No attractions found.</p>}
            </div>
          </SegmentedTabPanel>
        )}

        {activeTab === 'travel' && (
          <SegmentedTabPanel
            id="attractions-panel-travel"
            tabId="attractions-tab-travel"
            className="space-y-8 pb-10"
          >
            <section
              aria-labelledby="studio-travel-advice-heading"
              className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-6 shadow-sm space-y-4"
            >
              <div>
                <h2
                  id="studio-travel-advice-heading"
                  className="text-xl font-bold text-gray-900 dark:text-gray-100"
                >
                  Travel Advice Overview
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
                  Displayed in the Getting Here &amp; Travel Advice section on both the homepage and Things to Do.
                </p>
              </div>
              <form onSubmit={handleSaveTravelAdvice} className="space-y-4">
                <FormGroup>
                  <Label htmlFor="studio-travel-advice-textarea">Travel Advice</Label>
                  <Textarea
                    id="studio-travel-advice-textarea"
                    name="travelAdvice"
                    rows={4}
                    disabled={settingsLoading || !config}
                    placeholder="Share airport recommendations, driving tips, and arrival advice..."
                    value={travelAdviceDraft}
                    onChange={(e) => {
                      setTravelAdviceOverride(e.target.value);
                    }}
                  />
                </FormGroup>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={settingsLoading || savingTravelAdvice || !config}
                  >
                    {savingTravelAdvice ? 'Saving...' : 'Save Travel Advice'}
                  </Button>
                </div>
              </form>
            </section>

            <section
              aria-labelledby="studio-logistics-cards-heading"
              className="space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2
                    id="studio-logistics-cards-heading"
                    className="text-xl font-bold text-gray-900 dark:text-gray-100"
                  >
                    Logistics Cards (Airports, Shuttles &amp; Parking)
                  </h2>
                  <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
                    Shared across the homepage Travel section and the Things to Do page.
                  </p>
                </div>
                <Button variant="secondary" onClick={handleOpenCreateLogistics}>
                  Add Logistics Card
                </Button>
              </div>

              {isEditingLogistics && (
                <AdminEditorContainer
                  title={logisticsDraft.id ? 'Edit Logistics Card' : 'Create Logistics Card'}
                >
                  <form onSubmit={handleSaveLogisticsCard} className="space-y-4">
                    <div className="grid sm:grid-cols-2 gap-4">
                      <FormGroup>
                        <Label htmlFor="studio-logistics-title">Card Title</Label>
                        <Input
                          id="studio-logistics-title"
                          type="text"
                          placeholder="e.g. Airport & Shuttles"
                          value={logisticsDraft.title}
                          onChange={(e) =>
                            setLogisticsDraft((prev) => ({ ...prev, title: e.target.value }))
                          }
                        />
                      </FormGroup>
                      <FormGroup>
                        <Label htmlFor="studio-logistics-category">Category (optional)</Label>
                        <Input
                          id="studio-logistics-category"
                          type="text"
                          placeholder="e.g. Shuttle, Parking"
                          value={logisticsDraft.category}
                          onChange={(e) =>
                            setLogisticsDraft((prev) => ({ ...prev, category: e.target.value }))
                          }
                        />
                      </FormGroup>
                    </div>
                    <FormGroup>
                      <Label htmlFor="studio-logistics-location">Location Name (optional)</Label>
                      <Input
                        id="studio-logistics-location"
                        type="text"
                        placeholder="e.g. Main Gate Valet"
                        value={logisticsDraft.locationName}
                        onChange={(e) =>
                          setLogisticsDraft((prev) => ({ ...prev, locationName: e.target.value }))
                        }
                      />
                    </FormGroup>
                    <FormGroup>
                      <Label htmlFor="studio-logistics-description">Description</Label>
                      <Textarea
                        id="studio-logistics-description"
                        rows={3}
                        placeholder="Shuttles depart downtown hotels at 3:30 PM..."
                        value={logisticsDraft.description}
                        onChange={(e) =>
                          setLogisticsDraft((prev) => ({ ...prev, description: e.target.value }))
                        }
                      />
                    </FormGroup>
                    {logisticsFormError && (
                      <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                        {logisticsFormError}
                      </p>
                    )}
                    <div className="flex gap-3">
                      <Button type="submit">Save Logistics Card</Button>
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={handleCancelLogistics}
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                </AdminEditorContainer>
              )}

              {contentLoading ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">Loading logistics cards...</p>
              ) : logisticsNodes.length === 0 ? (
                <p className="text-sm text-gray-500 dark:text-gray-400">
                  No logistics cards yet. Add airport, shuttle, or parking details for your guests.
                </p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {logisticsNodes.map((node) => {
                    const data = (node.data as Record<string, unknown>) || {};
                    const title = typeof data.title === 'string' && data.title.trim()
                      ? data.title.trim()
                      : 'Untitled Logistics Card';
                    const description = typeof data.description === 'string' ? data.description : '';
                    const category = typeof data.category === 'string' ? data.category : '';

                    return (
                      <article
                        key={node.id}
                        className="rounded-xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-5 shadow-sm flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-1.5">
                          {category && (
                            <span className="inline-block rounded-full bg-gray-100 dark:bg-gray-700 px-2.5 py-0.5 text-xs font-medium text-gray-700 dark:text-gray-200">
                              {category}
                            </span>
                          )}
                          <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100">
                            {title}
                          </h3>
                          {description && (
                            <p className="text-sm text-gray-600 dark:text-gray-300 whitespace-pre-line">
                              {description}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-2 pt-3 border-t border-gray-100 dark:border-gray-700">
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={() => handleOpenEditLogistics(node)}
                          >
                            Edit
                          </Button>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            onClick={() => handleDeleteLogisticsCard(node.id)}
                          >
                            Delete
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </SegmentedTabPanel>
        )}
      </div>
    </AdminPreviewLayout>
  );
}

/**
 * Renders the Attractions admin page: an authenticated CRUD interface for creating, editing, previewing, and deleting attractions,
 * as well as managing shared Travel Advice and Logistics cards in one unified workspace.
 *
 * @returns The React element for the Attractions admin dashboard page.
 */
export default function AttractionsDashboardPage() {
  const {
    data: attractions,
    isLoading,
    error,
    fetchAll,
    create,
    update,
    remove
  } = useAdminAttractions();

  return (
    <AdminViewState
      isLoading={isLoading}
      error={error}
      onRetry={fetchAll}
      loadingMessage="Loading attractions..."
    >
      <AttractionsDashboardContent
        attractions={attractions}
        fetchAll={fetchAll}
        create={create}
        update={update}
        remove={remove}
      />
    </AdminViewState>
  );
}
