import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/ToastProvider';
import AdminSettingsClient from '../AdminSettingsClient';

const mockPush = jest.fn();
const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
  }),
}));

jest.mock('@/hooks/useMediaQuery', () => ({
  useMediaQuery: () => true,
}));

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <ToastProvider>
      <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>
    </ToastProvider>,
  );
}

const aliceConfig = {
  id: 'site-alice',
  subdomain: 'alice',
  multisiteEnabled: true,
  partner1Name: 'Alice',
  partner2Name: 'Taylor',
  brideName: 'Alice',
  groomName: 'Taylor',
  weddingDate: '2026-09-12',
  ceremonyTime: '16:00',
  timezone: 'America/Chicago',
  baseUrl: 'https://alice.wedding.example',
  venueName: 'Lakeview Conservatory',
  venueAddress: '100 Lake Shore Dr',
  venueCity: 'Chicago',
  venueState: 'IL',
  venueZip: '60611',
  latitude: 41.89,
  longitude: -87.62,
  storyText: 'Alice and Taylor story',
  venueDescription: 'Glass conservatory',
  travelAdvice: 'Fly into ORD',
  heroTitle: 'Alice & Taylor',
  heroSubtitle: 'September 12, 2026',
  seoTitle: 'Alice & Taylor Wedding',
  seoDescription: 'Join Alice and Taylor in Chicago',
  faviconUrl: '/assets/favicon.png',
  ogImageUrl: '/images/sunset-embrace.jpg',
  seoKeywords: 'Alice Taylor wedding',
  features: [],
};

describe('AdminSettingsClient multi-site tenant admin isolation', () => {
  const originalFetch = global.fetch;
  let mockFetch: jest.Mock;

  beforeEach(() => {
    mockFetch = jest.fn();
    (global.fetch as unknown) = mockFetch;
    (window.fetch as unknown) = mockFetch;
  });

  afterEach(() => {
    (global.fetch as unknown) = originalFetch;
    (window.fetch as unknown) = originalFetch;
    jest.clearAllMocks();
  });

  it('resolves tenant siteId from /api/admin/settings and loads Version History without requesting entityId=global', async () => {
    const requestedUrls: string[] = [];

    mockFetch.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url.includes('entityId=global') || url.includes('id=global')) {
        return Promise.resolve({
          ok: false,
          status: 403,
          json: async () => ({ error: 'Forbidden: Cannot access global profile' }),
        });
      }

      if (url === '/api/admin/settings?list=true') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [aliceConfig],
        });
      }

      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => aliceConfig,
        });
      }

      if (url === '/api/admin/settings?id=site-alice' && init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body || '{}')) as Record<string, unknown>;
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ...aliceConfig, ...parsed }),
        });
      }

      if (url === '/api/admin/versions?entityType=AppConfig&entityId=site-alice') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: 'ver-alice-1',
                entityType: 'AppConfig',
                entityId: 'site-alice',
                author: 'Alice Admin',
                summaryLabel: 'Updated Alice & Taylor settings',
                createdAt: '2026-08-01T12:00:00.000Z',
                data: { heroTitle: 'Alice & Taylor Original' },
              },
            ],
          }),
        });
      }

      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    renderWithProviders(<AdminSettingsClient />);

    await waitFor(() => {
      expect(screen.queryByText('Loading settings...')).not.toBeInTheDocument();
    });

    // Active profile select should resolve to the tenant's own profile ID
    const profileSelect = screen.getByLabelText(/Active Branding Profile/i) as HTMLSelectElement;
    expect(profileSelect.value).toBe('site-alice');

    // Open Version History in the real AdminPreviewLayout
    fireEvent.click(screen.getByRole('button', { name: /Version History/i }));

    await waitFor(() => {
      expect(screen.getByText('Updated Alice & Taylor settings')).toBeInTheDocument();
    });

    // Close history and save settings to confirm PUT targets site-alice
    fireEvent.click(screen.getByRole('button', { name: /Hide History/i }));
    fireEvent.click(screen.getByRole('button', { name: /Save Settings/i }));

    await waitFor(() => {
      expect(requestedUrls).toContain('/api/admin/settings?id=site-alice');
    });

    expect(requestedUrls).toContain('/api/admin/versions?entityType=AppConfig&entityId=site-alice');
    expect(requestedUrls.some((u) => u.includes('entityId=global'))).toBe(false);
    expect(requestedUrls.some((u) => u.includes('id=global'))).toBe(false);
  });

  it('falls back to profiles[0].id when config.id is omitted', async () => {
    const requestedUrls: string[] = [];
    const { id: _omittedId, ...configWithoutId } = aliceConfig;
    void _omittedId;

    mockFetch.mockImplementation((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      requestedUrls.push(url);

      if (url === '/api/admin/settings?list=true') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => [aliceConfig],
        });
      }

      if (url === '/api/admin/settings') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => configWithoutId,
        });
      }

      if (url === '/api/admin/versions?entityType=AppConfig&entityId=site-alice') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ items: [] }),
        });
      }

      return Promise.reject(new Error(`Unexpected request: ${url}`));
    });

    renderWithProviders(<AdminSettingsClient />);

    await waitFor(() => {
      expect(screen.queryByText('Loading settings...')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: /Version History/i }));

    await waitFor(() => {
      expect(requestedUrls).toContain('/api/admin/versions?entityType=AppConfig&entityId=site-alice');
    });

    expect(requestedUrls.some((u) => u.includes('entityId=global'))).toBe(false);
  });
});
