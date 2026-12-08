import { act, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe } from 'jest-axe';
import AdminDashboardPage from '../page';
import { invalidateSampleDataCaches } from '@/lib/adminCacheSync';

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));

const mockFetch = jest.fn();

const DEFAULT_OVERVIEW_SUMMARY = {
  success: true,
  registryEnabled: true,
  rsvp: {
    totalInvitations: 30,
    attendingHouseholds: 18,
    declinedHouseholds: 2,
    pendingHouseholds: 10,
    attendingHeadcount: 34,
    declinedHeadcount: 3,
    pendingHeadcount: 15,
  },
  registry: {
    totalItems: 5,
    claimedItems: 3,
    mostWantedCount: 2,
    totalFundedAmount: 1450,
    pendingHoldsCount: 2,
  },
  thankYou: {
    total: 5,
    sent: 3,
    unsent: 2,
    notNeeded: 0,
    thanked: 3,
    completionPercentage: 60,
  },
};

beforeEach(() => {
  (global.fetch as unknown) = mockFetch as unknown as typeof fetch;
  (window.fetch as unknown) = mockFetch as unknown as typeof fetch;
  window.localStorage.clear();
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('AdminDashboardPage (Decoupled Overview)', () => {
  it('renders the Admin Overview, live KPI summary strip, OnboardingChecklist, and workflow cards in one overview-summary request', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            modules: { registry: true, gallery: true },
          }),
        });
      }
      if (url === '/api/admin/overview-summary') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: DEFAULT_OVERVIEW_SUMMARY,
          }),
        });
      }
      if (url === '/api/admin/onboarding-milestones') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            completedCount: 2,
            pendingCount: 2,
            totalCount: 4,
            allComplete: false,
            milestones: [
              {
                id: 'wedding-details',
                title: 'Wedding Details',
                description: 'Verify partner names and your public website URL.',
                completed: true,
                href: '/admin/dashboard/settings',
                actionLabel: 'Edit Wedding Details',
              },
              {
                id: 'guest-list',
                title: 'Guest List',
                description: 'Import or add guest invitations so guests can RSVP.',
                completed: true,
                href: '/admin/dashboard/invitation-codes',
                actionLabel: 'Manage Guest List',
              },
              {
                id: 'registry',
                title: 'Gift Registry',
                description: 'Add gifts or cash funds to your wedding registry.',
                completed: false,
                href: '/registry/add-item',
                actionLabel: 'Add Registry Gifts',
              },
              {
                id: 'seating-layout',
                title: 'Seating Layout',
                description: 'Create reception tables and organize your seating chart.',
                completed: false,
                href: '/admin/dashboard/seating-chart',
                actionLabel: 'Create Seating Layout',
              },
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    const { container } = render(
      <main>
        <AdminDashboardPage />
      </main>
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Admin Overview' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view live site/i })).toHaveAttribute('href', '/');
    expect(await screen.findByTestId('admin-overview-kpi-strip')).toBeInTheDocument();
    expect(await screen.findByTestId('onboarding-checklist')).toBeInTheDocument();

    // Verify single GET /api/admin/overview-summary call
    const summaryCalls = mockFetch.mock.calls.filter(
      (call) => call[0] === '/api/admin/overview-summary'
    );
    expect(summaryCalls).toHaveLength(1);

    // Verify live summary strip links, values, and label-first accessible names (WCAG 2.5.3)
    const rsvpKpi = screen.getByTestId('overview-kpi-rsvp');
    expect(rsvpKpi).toHaveAttribute('href', '/admin/dashboard/invitation-codes');
    expect(rsvpKpi).not.toHaveAttribute('aria-label');
    expect(rsvpKpi).toHaveTextContent('34');
    expect(
      screen.getByRole('link', {
        name: /^RSVPs Attending\s+34\s+18 of 30 households · 10 pending$/,
      })
    ).toBe(rsvpKpi);

    const giftFundingKpi = screen.getByTestId('overview-kpi-gift-funding');
    expect(giftFundingKpi).toHaveAttribute('href', '/admin/dashboard/registry');
    expect(giftFundingKpi).not.toHaveAttribute('aria-label');
    expect(giftFundingKpi).toHaveTextContent('$1,450.00');
    expect(
      screen.getByRole('link', {
        name: /^Gift Funding\s+\$1,450\.00\s+3 of 5 gifts claimed$/,
      })
    ).toBe(giftFundingKpi);

    const pendingHoldsKpi = screen.getByTestId('overview-kpi-pending-holds');
    expect(pendingHoldsKpi).toHaveAttribute('href', '/admin/dashboard/registry?filter=pending-holds');
    expect(pendingHoldsKpi).not.toHaveAttribute('aria-label');
    expect(pendingHoldsKpi).toHaveTextContent('2');
    expect(
      screen.getByRole('link', {
        name: /^Pending Holds\s+2\s+Review & confirm reservations$/,
      })
    ).toBe(pendingHoldsKpi);

    const thankYouKpi = screen.getByTestId('overview-kpi-thank-you');
    expect(thankYouKpi).toHaveAttribute('href', '/admin/dashboard/thank-you-notes');
    expect(thankYouKpi).not.toHaveAttribute('aria-label');
    expect(thankYouKpi).toHaveTextContent('2');
    expect(
      screen.getByRole('link', {
        name: /^Unsent Thank-You Notes\s+2\s+3 of 5 sent \(60%\)$/,
      })
    ).toBe(thankYouKpi);

    // Verify workflow cards including Thank-You Notes and live badges
    expect(screen.getByTestId('overview-card-invitations')).toHaveAttribute(
      'href',
      '/admin/dashboard/invitation-codes'
    );
    expect(screen.getByTestId('overview-card-badge-invitations')).toHaveTextContent(
      '34 attending · 10 pending'
    );
    expect(screen.getByTestId('overview-card-registry')).toHaveAttribute(
      'href',
      '/admin/dashboard/registry'
    );
    expect(screen.getByTestId('overview-card-badge-registry')).toHaveTextContent('2 pending holds');
    expect(screen.getByTestId('overview-card-thank-you-notes')).toHaveAttribute(
      'href',
      '/admin/dashboard/thank-you-notes'
    );
    expect(screen.getByTestId('overview-card-badge-thank-you-notes')).toHaveTextContent('2 unsent');
    expect(screen.getByTestId('overview-card-seating')).toHaveAttribute(
      'href',
      '/admin/dashboard/seating-chart'
    );
    expect(screen.getByTestId('overview-card-content')).toHaveAttribute(
      'href',
      '/admin/dashboard/content'
    );
    expect(screen.getByTestId('overview-card-media')).toHaveAttribute(
      'href',
      '/admin/dashboard/media'
    );
    expect(mockFetch).not.toHaveBeenCalledWith(expect.stringContaining('/api/registry/items'));

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('hides Gift Registry, Thank-You Notes, and Media Library cards and registry KPIs when their modules are disabled', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            modules: { registry: false, gallery: false },
          }),
        });
      }
      if (url === '/api/admin/overview-summary') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              registryEnabled: false,
              rsvp: DEFAULT_OVERVIEW_SUMMARY.rsvp,
              registry: null,
              thankYou: null,
            },
          }),
        });
      }
      if (url === '/api/admin/onboarding-milestones') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            completedCount: 1,
            pendingCount: 2,
            totalCount: 3,
            allComplete: false,
            milestones: [
              {
                id: 'wedding-details',
                title: 'Wedding Details',
                description: 'Verify partner names and your public website URL.',
                completed: true,
                href: '/admin/dashboard/settings',
                actionLabel: 'Edit Wedding Details',
              },
              {
                id: 'guest-list',
                title: 'Guest List',
                description: 'Import or add guest invitations so guests can RSVP.',
                completed: false,
                href: '/admin/dashboard/invitation-codes',
                actionLabel: 'Add Guest List',
              },
              {
                id: 'seating-layout',
                title: 'Seating Layout',
                description: 'Create reception tables and organize your seating chart.',
                completed: false,
                href: '/admin/dashboard/seating-chart',
                actionLabel: 'Create Seating Layout',
              },
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<AdminDashboardPage />);

    expect(await screen.findByText('1 of 3 milestones completed (2 pending)')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.queryByTestId('overview-card-registry')).not.toBeInTheDocument();
      expect(screen.queryByTestId('overview-card-thank-you-notes')).not.toBeInTheDocument();
      expect(screen.queryByTestId('overview-card-media')).not.toBeInTheDocument();
      expect(screen.queryByTestId('overview-kpi-gift-funding')).not.toBeInTheDocument();
      expect(screen.queryByTestId('overview-kpi-pending-holds')).not.toBeInTheDocument();
      expect(screen.queryByTestId('overview-kpi-thank-you')).not.toBeInTheDocument();
    });

    expect(screen.getByTestId('overview-kpi-rsvp')).toBeInTheDocument();
    expect(screen.getByTestId('overview-card-invitations')).toBeInTheDocument();
    expect(screen.getByTestId('overview-card-seating')).toBeInTheDocument();
    expect(screen.getByTestId('overview-card-settings')).toBeInTheDocument();
  });

  it('refreshes overview KPIs when sample data cache sync fires', async () => {
    let summaryCallCount = 0;
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            modules: { registry: true, gallery: true },
          }),
        });
      }
      if (url === '/api/admin/overview-summary') {
        summaryCallCount += 1;
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              ...DEFAULT_OVERVIEW_SUMMARY,
              registry: {
                ...DEFAULT_OVERVIEW_SUMMARY.registry,
                pendingHoldsCount: summaryCallCount === 1 ? 2 : 0,
              },
            },
          }),
        });
      }
      if (url === '/api/admin/onboarding-milestones') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            completedCount: 1,
            pendingCount: 0,
            totalCount: 1,
            allComplete: true,
            milestones: [
              {
                id: 'wedding-details',
                title: 'Wedding Details',
                description: 'Configured.',
                completed: true,
                href: '/admin/dashboard/settings',
                actionLabel: 'Edit Wedding Details',
              },
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<AdminDashboardPage />);

    expect(await screen.findByTestId('overview-card-badge-registry')).toHaveTextContent(
      '2 pending holds'
    );

    await act(async () => {
      await invalidateSampleDataCaches();
    });

    await waitFor(() => {
      expect(screen.getByTestId('overview-kpi-pending-holds')).toHaveTextContent('0');
      expect(screen.getByTestId('overview-card-badge-registry')).toHaveTextContent('$1,450.00 funded');
    });
  });

  it('renders Resume Setup Wizard link pointing to /admin/setup when setupCompleted is false', async () => {
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            setupCompleted: false,
            modules: { registry: true, gallery: true },
          }),
        });
      }
      if (url === '/api/admin/overview-summary') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: DEFAULT_OVERVIEW_SUMMARY,
          }),
        });
      }
      if (url === '/api/admin/onboarding-milestones') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            completedCount: 0,
            pendingCount: 1,
            totalCount: 1,
            allComplete: false,
            milestones: [
              {
                id: 'wedding-details',
                title: 'Wedding Details',
                description: 'Verify partner names, wedding date, venue name, and your public website URL.',
                completed: false,
                href: '/admin/dashboard/settings',
                actionLabel: 'Add Wedding Details',
              },
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    render(<AdminDashboardPage />);

    const resumeLink = await screen.findByTestId('resume-setup-wizard-link');
    expect(resumeLink).toHaveAttribute('href', '/admin/setup');
    expect(resumeLink).toHaveTextContent('Resume Setup Wizard');
  });
});
