import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AttractionsDashboardPage from '../AttractionsDashboardClient';
import { apiClient } from '@/features/admin';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn() }),
}));

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ confirm: jest.fn().mockResolvedValue(true), addToast: jest.fn() }),
}));

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

jest.mock('@/features/admin/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

const mockApiClient = apiClient as jest.Mocked<typeof apiClient>;

function renderWithQueryClient() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AttractionsDashboardPage />
    </QueryClientProvider>
  );
}

describe('AttractionsDashboardClient query orchestration integration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/admin/dashboard/attractions');

    mockApiClient.get.mockImplementation(async (url: string) => {
      if (url === '/api/admin/attractions') {
        return [
          {
            id: 'attr-1',
            name: 'Bouchon Bakery',
            description: 'French bakery',
            category: 'dining',
            latitude: 38.4,
            longitude: -122.36,
            isVisible: true,
            image: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ];
      }
      if (url === '/api/admin/settings') {
        return {
          id: 'global',
          travelAdvice: 'Fly into SFO or OAK.',
        };
      }
      if (url === '/api/admin/content-nodes?type=Logistics') {
        return [
          {
            id: 'log-1',
            type: 'Logistics',
            tags: ['Homepage', 'Logistics'],
            data: { title: 'Airport Shuttle', description: 'Departs at 3:30 PM' },
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ];
      }
      throw new Error(`Unexpected GET request: ${url}`);
    });
  });

  it('issues only GET /api/admin/attractions on the default places tab and lazily loads settings + Logistics nodes on tab switch', async () => {
    renderWithQueryClient();

    await waitFor(() => {
      expect(screen.getByText('Bouchon Bakery')).toBeInTheDocument();
    });

    expect(mockApiClient.get).toHaveBeenCalledTimes(1);
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/attractions');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/settings');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/settings?list=true');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/content-nodes');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/content-nodes?type=Logistics');

    const travelTab = screen.getByRole('tab', { name: 'Travel Advice & Logistics' });
    fireEvent.click(travelTab);

    await waitFor(() => {
      expect(screen.getByText('Airport Shuttle')).toBeInTheDocument();
    });

    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/settings');
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/content-nodes?type=Logistics');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/settings?list=true');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/content-nodes');
    expect(travelTab).toHaveTextContent('Travel Advice & Logistics (1)');
  });

  it('fetches attractions, active settings (without list=true), and Logistics nodes on mount when deep-linked to ?tab=travel', async () => {
    window.history.replaceState({}, '', '/admin/dashboard/attractions?tab=travel');
    renderWithQueryClient();

    await waitFor(() => {
      expect(screen.getByText('Airport Shuttle')).toBeInTheDocument();
    });

    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/attractions');
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/settings');
    expect(mockApiClient.get).toHaveBeenCalledWith('/api/admin/content-nodes?type=Logistics');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/settings?list=true');
    expect(mockApiClient.get).not.toHaveBeenCalledWith('/api/admin/content-nodes');
  });
});
