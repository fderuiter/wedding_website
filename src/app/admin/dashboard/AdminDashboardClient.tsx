'use client';

import { useContext, useEffect, useState } from 'react';
import Link from 'next/link';
import { QueryClientContext } from '@tanstack/react-query';
import { OnboardingChecklist } from '@/components/admin/OnboardingChecklist';
import { Icon, type IconName } from '@/components/ui/Icon';
import { FeatureId, isFeatureEnabled } from '@/lib/modules';
import { withBasePath } from '@/lib/basePath';
import { formatCurrency } from '@/utils/intl';
import {
  ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
  ADMIN_OVERVIEW_SUMMARY_QUERY_KEY,
  ADMIN_SAMPLE_DATA_QUERY_KEY,
  ADMIN_SETTINGS_QUERY_KEY,
  subscribeToAdminCacheSync,
} from '@/lib/adminCacheSync';

interface OverviewSummaryData {
  registryEnabled: boolean;
  rsvp: {
    totalInvitations: number;
    attendingHouseholds: number;
    declinedHouseholds: number;
    pendingHouseholds: number;
    attendingHeadcount: number;
    declinedHeadcount: number;
    pendingHeadcount: number;
  };
  registry: {
    totalItems: number;
    claimedItems: number;
    mostWantedCount: number;
    totalFundedAmount: number;
    pendingHoldsCount: number;
  } | null;
  thankYou: {
    total: number;
    sent: number;
    unsent: number;
    notNeeded: number;
    thanked: number;
    completionPercentage: number;
  } | null;
}

interface OverviewWorkflowCard {
  id: string;
  title: string;
  description: string;
  href: string;
  icon: IconName;
  actionLabel: string;
  featureId?: FeatureId;
}

const OVERVIEW_WORKFLOWS: OverviewWorkflowCard[] = [
  {
    id: 'invitations',
    title: 'Guest Invitations & Broadcasts',
    description:
      'Import guest lists via CSV, manage RSVP invitation codes, print QR labels, and send email broadcasts.',
    href: '/admin/dashboard/invitation-codes',
    icon: 'Mail',
    actionLabel: 'Manage Invitations',
  },
  {
    id: 'registry',
    title: 'Gift Registry',
    description:
      'Add physical gifts or cash funds, highlight Most Wanted items, and track guest contributions.',
    href: '/admin/dashboard/registry',
    icon: 'Gift',
    actionLabel: 'Manage Registry',
    featureId: 'registry',
  },
  {
    id: 'thank-you-notes',
    title: 'Thank-You Notes',
    description:
      'Track gift gratitude status, record offline gifts, print mailing labels, and send thank-you emails.',
    href: '/admin/dashboard/thank-you-notes',
    icon: 'Check',
    actionLabel: 'Manage Thank-You Notes',
    featureId: 'registry',
  },
  {
    id: 'seating',
    title: 'Seating Chart',
    description:
      'Arrange reception tables, assign confirmed guests, and export printable seating layouts.',
    href: '/admin/dashboard/seating-chart',
    icon: 'Users',
    actionLabel: 'Open Seating Chart',
  },
  {
    id: 'sub-events',
    title: 'Sub-Events Matrix',
    description:
      'Coordinate welcome drinks, rehearsal dinners, and farewell brunches across guest groups.',
    href: '/admin/dashboard/sub-events',
    icon: 'Calendar',
    actionLabel: 'Manage Sub-Events',
  },
  {
    id: 'content',
    title: 'Content Hub & Wedding Q&A',
    description:
      'Publish guest FAQs, organize day-of logistics, and customize homepage Q&A display order.',
    href: '/admin/dashboard/content',
    icon: 'HelpCircle',
    actionLabel: 'Manage FAQs & Content',
  },
  {
    id: 'media',
    title: 'Media Library',
    description:
      'Curate wedding albums, moderate guest photo uploads, and launch the live reception slideshow.',
    href: '/admin/dashboard/media',
    icon: 'Camera',
    actionLabel: 'Open Media Library',
    featureId: 'gallery',
  },
  {
    id: 'settings',
    title: 'Website Settings & Modules',
    description:
      'Configure partner names, venue details, visual theme presets, and optional feature modules.',
    href: '/admin/dashboard/settings',
    icon: 'Globe',
    actionLabel: 'Configure Settings',
  },
];

function isOverviewSummaryPayload(value: unknown): value is OverviewSummaryData {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.registryEnabled === 'boolean' &&
    Boolean(candidate.rsvp) &&
    typeof candidate.rsvp === 'object'
  );
}

/**
 * @page AdminDashboardPage
 * @description Decoupled administrative overview displaying live planning KPIs,
 * setup progress (`OnboardingChecklist`), and module-aware quick navigation to active workflows.
 */
export default function AdminDashboardPage() {
  const queryClient = useContext(QueryClientContext);
  const [moduleConfig, setModuleConfig] = useState<unknown>(undefined);
  const [setupIncomplete, setSetupIncomplete] = useState(false);
  const [overviewSummary, setOverviewSummary] = useState<OverviewSummaryData | null>(null);
  const [checklistRefreshTick, setChecklistRefreshTick] = useState(0);

  useEffect(() => {
    let cancelled = false;

    async function loadSettingsState() {
      try {
        const res = await fetch(withBasePath('/api/admin/settings'));
        if (!res || !res.ok || typeof res.json !== 'function' || cancelled) return;
        const raw = await res.json();
        if (cancelled) return;
        const payload =
          raw && typeof raw === 'object' && 'data' in raw && raw.data ? raw.data : raw;
        if (payload && typeof payload === 'object') {
          if ('modules' in payload) {
            setModuleConfig((payload as { modules?: unknown }).modules);
          }
          if ('setupCompleted' in payload) {
            setSetupIncomplete((payload as { setupCompleted?: boolean }).setupCompleted === false);
          }
        }
      } catch {
        // Gracefully ignore network or mock errors so overview remains available
      }
    }

    async function loadOverviewSummary() {
      try {
        const res = await fetch(withBasePath('/api/admin/overview-summary'));
        if (!res || !res.ok || typeof res.json !== 'function' || cancelled) return;
        const raw = await res.json();
        if (cancelled) return;
        const payload =
          raw && typeof raw === 'object' && 'data' in raw && raw.data ? raw.data : raw;
        if (isOverviewSummaryPayload(payload)) {
          setOverviewSummary(payload);
        }
      } catch {
        // Gracefully ignore network or mock errors so overview remains available
      }
    }

    void loadSettingsState();
    void loadOverviewSummary();

    const unsubscribe = subscribeToAdminCacheSync(
      queryClient,
      ['settings', 'sample-data', 'milestones'],
      [
        ADMIN_SETTINGS_QUERY_KEY,
        ADMIN_SAMPLE_DATA_QUERY_KEY,
        ADMIN_ONBOARDING_MILESTONES_QUERY_KEY,
        ADMIN_OVERVIEW_SUMMARY_QUERY_KEY,
        ['admin-registry'],
        ['admin-invitation-codes'],
        ['admin-rsvp-summary'],
      ],
      () => {
        setChecklistRefreshTick((prev) => prev + 1);
        void loadSettingsState();
        void loadOverviewSummary();
      }
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [queryClient]);

  const registryEnabled = isFeatureEnabled('registry', moduleConfig);
  const showRegistryKpis =
    registryEnabled &&
    Boolean(overviewSummary?.registryEnabled) &&
    Boolean(overviewSummary?.registry) &&
    Boolean(overviewSummary?.thankYou);

  const visibleWorkflows = OVERVIEW_WORKFLOWS.filter((workflow) => {
    if (!workflow.featureId) return true;
    return isFeatureEnabled(workflow.featureId, moduleConfig);
  });

  const getWorkflowBadge = (
    workflowId: string
  ): { label: string; tone: 'neutral' | 'warning' } | null => {
    if (!overviewSummary) return null;

    if (workflowId === 'invitations') {
      const { attendingHeadcount, pendingHouseholds } = overviewSummary.rsvp;
      return {
        label:
          pendingHouseholds > 0
            ? `${attendingHeadcount} attending · ${pendingHouseholds} pending`
            : `${attendingHeadcount} attending`,
        tone: 'neutral',
      };
    }

    if (workflowId === 'registry' && showRegistryKpis && overviewSummary.registry) {
      const { pendingHoldsCount, totalFundedAmount } = overviewSummary.registry;
      if (pendingHoldsCount > 0) {
        return {
          label: `${pendingHoldsCount} pending ${pendingHoldsCount === 1 ? 'hold' : 'holds'}`,
          tone: 'warning',
        };
      }
      return {
        label: `${formatCurrency(totalFundedAmount)} funded`,
        tone: 'neutral',
      };
    }

    if (workflowId === 'thank-you-notes' && showRegistryKpis && overviewSummary.thankYou) {
      const { unsent, sent, total } = overviewSummary.thankYou;
      if (unsent > 0) {
        return {
          label: `${unsent} unsent`,
          tone: 'warning',
        };
      }
      return {
        label: total > 0 ? `${sent} of ${total} sent` : '0 recorded',
        tone: 'neutral',
      };
    }

    return null;
  };

  return (
    <div className="py-10">
      <div className="max-w-5xl mx-auto">
        <div className="flex flex-wrap justify-between items-center gap-4 mb-8">
          <div>
            <h1 className="text-4xl font-extrabold text-primary tracking-tight drop-shadow-lg">
              Admin Overview
            </h1>
            <p className="text-sm text-gray-600 dark:text-gray-300 mt-1">
              Review live planning metrics, setup milestones, and jump directly to your active wedding tools.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {setupIncomplete && (
              <Link
                href="/admin/setup"
                data-testid="resume-setup-wizard-link"
                className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                <span>Resume Setup Wizard</span>
                <Icon name="ChevronRight" className="w-4 h-4" />
              </Link>
            )}
            <Link
              href="/"
              data-testid="admin-overview-view-live-site"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 text-gray-900 dark:text-gray-100 shadow-sm hover:border-primary hover:text-primary dark:hover:border-primary transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
            >
              <Icon name="Globe" className="w-4 h-4 text-primary" />
              <span>View Live Site</span>
              <Icon name="ExternalLink" className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {overviewSummary && (
          <section
            aria-label="Planning Summary"
            data-testid="admin-overview-kpi-strip"
            className="mb-8 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm overflow-hidden"
          >
            <div
              className={`grid divide-y md:divide-y-0 md:divide-x divide-gray-200 dark:divide-gray-700 ${
                showRegistryKpis ? 'grid-cols-2 md:grid-cols-4' : 'grid-cols-1'
              }`}
            >
              <Link
                href="/admin/dashboard/invitation-codes"
                data-testid="overview-kpi-rsvp"
                aria-label={`RSVPs Attending: ${overviewSummary.rsvp.attendingHeadcount} guests across ${overviewSummary.rsvp.attendingHouseholds} of ${overviewSummary.rsvp.totalInvitations} households`}
                className="group px-5 py-4 flex flex-col justify-center hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
              >
                <span className="text-2xl font-bold text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors">
                  {overviewSummary.rsvp.attendingHeadcount}
                </span>
                <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 mt-0.5">
                  RSVPs Attending
                </span>
                <span className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                  {overviewSummary.rsvp.attendingHouseholds} of {overviewSummary.rsvp.totalInvitations}{' '}
                  households · {overviewSummary.rsvp.pendingHouseholds} pending
                </span>
              </Link>

              {showRegistryKpis && overviewSummary.registry && overviewSummary.thankYou && (
                <>
                  <Link
                    href="/admin/dashboard/registry"
                    data-testid="overview-kpi-gift-funding"
                    aria-label={`Gift Funding: ${formatCurrency(overviewSummary.registry.totalFundedAmount)} funded, ${overviewSummary.registry.claimedItems} of ${overviewSummary.registry.totalItems} gifts claimed`}
                    className="group px-5 py-4 flex flex-col justify-center hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  >
                    <span className="text-2xl font-bold text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors">
                      {formatCurrency(overviewSummary.registry.totalFundedAmount)}
                    </span>
                    <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 mt-0.5">
                      Gift Funding
                    </span>
                    <span className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                      {overviewSummary.registry.claimedItems} of {overviewSummary.registry.totalItems}{' '}
                      gifts claimed
                    </span>
                  </Link>

                  <Link
                    href="/admin/dashboard/registry?filter=pending-holds"
                    data-testid="overview-kpi-pending-holds"
                    aria-label={`Pending Holds: ${overviewSummary.registry.pendingHoldsCount} reserved contributions awaiting confirmation`}
                    className={`group px-5 py-4 flex flex-col justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                      overviewSummary.registry.pendingHoldsCount > 0
                        ? 'bg-amber-50/60 dark:bg-amber-950/30 hover:bg-amber-50 dark:hover:bg-amber-950/50'
                        : 'hover:bg-gray-50 dark:hover:bg-gray-700/50'
                    }`}
                  >
                    <span
                      className={`text-2xl font-bold transition-colors ${
                        overviewSummary.registry.pendingHoldsCount > 0
                          ? 'text-amber-800 dark:text-amber-300'
                          : 'text-gray-900 dark:text-gray-100 group-hover:text-primary'
                      }`}
                    >
                      {overviewSummary.registry.pendingHoldsCount}
                    </span>
                    <span
                      className={`text-xs font-semibold mt-0.5 ${
                        overviewSummary.registry.pendingHoldsCount > 0
                          ? 'text-amber-900 dark:text-amber-200'
                          : 'text-gray-700 dark:text-gray-200'
                      }`}
                    >
                      Pending Holds
                    </span>
                    <span className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                      {overviewSummary.registry.pendingHoldsCount > 0
                        ? 'Review & confirm reservations'
                        : 'No pending reservations'}
                    </span>
                  </Link>

                  <Link
                    href="/admin/dashboard/thank-you-notes"
                    data-testid="overview-kpi-thank-you"
                    aria-label={`Thank-You Notes: ${overviewSummary.thankYou.unsent} unsent, ${overviewSummary.thankYou.sent} of ${overviewSummary.thankYou.total} sent`}
                    className="group px-5 py-4 flex flex-col justify-center hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
                  >
                    <span className="text-2xl font-bold text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors">
                      {overviewSummary.thankYou.unsent}
                    </span>
                    <span className="text-xs font-semibold text-gray-700 dark:text-gray-200 mt-0.5">
                      Unsent Thank-You Notes
                    </span>
                    <span className="text-xs text-gray-600 dark:text-gray-300 mt-0.5">
                      {overviewSummary.thankYou.sent} of {overviewSummary.thankYou.total} sent (
                      {overviewSummary.thankYou.completionPercentage}%)
                    </span>
                  </Link>
                </>
              )}
            </div>
          </section>
        )}

        <OnboardingChecklist refreshTrigger={checklistRefreshTick} />

        <section aria-labelledby="admin-workflows-heading" data-testid="admin-overview-workflows">
          <h2
            id="admin-workflows-heading"
            className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-gray-100 mb-4"
          >
            Planning Workflows
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {visibleWorkflows.map((workflow) => {
              const badge = getWorkflowBadge(workflow.id);
              return (
                <Link
                  key={workflow.id}
                  href={workflow.href}
                  data-testid={`overview-card-${workflow.id}`}
                  className="group flex flex-col justify-between rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 p-5 shadow-md hover:shadow-lg hover:border-primary dark:hover:border-primary transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-stone-100 dark:bg-gray-700 text-primary shrink-0">
                        <Icon name={workflow.icon} className="w-5 h-5" />
                      </div>
                      {badge && (
                        <span
                          data-testid={`overview-card-badge-${workflow.id}`}
                          className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                            badge.tone === 'warning'
                              ? 'bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-700'
                              : 'bg-gray-100 text-gray-800 border-gray-200 dark:bg-gray-700 dark:text-gray-100 dark:border-gray-600'
                          }`}
                        >
                          {badge.label}
                        </span>
                      )}
                    </div>
                    <h3 className="text-lg font-bold text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors">
                      {workflow.title}
                    </h3>
                    <p className="mt-1.5 text-sm text-gray-600 dark:text-gray-300 leading-relaxed">
                      {workflow.description}
                    </p>
                  </div>
                  <span className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary">
                    <span>{workflow.actionLabel}</span>
                    <Icon
                      name="ChevronRight"
                      className="w-4 h-4 transition-transform group-hover:translate-x-0.5"
                    />
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
