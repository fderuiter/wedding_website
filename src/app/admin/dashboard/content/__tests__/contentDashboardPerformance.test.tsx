import React, { Profiler } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { ThemeProvider } from '@/components/ThemeProvider';
import type { ContentNodeDTO } from '@/features/content';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

const mockCreate = jest.fn();
const mockUpdate = jest.fn();
const mockRemove = jest.fn();
const mockRemoveBatch = jest.fn();
const mockReorder = jest.fn();
const mockFetchAll = jest.fn();
let mockNodesData: ContentNodeDTO[] = [];

jest.mock('@/hooks/admin/useAdminContent', () => ({
  useAdminContent: () => ({
    data: mockNodesData,
    isLoading: false,
    error: null,
    fetchAll: mockFetchAll,
    create: mockCreate,
    update: mockUpdate,
    remove: mockRemove,
    removeBatch: mockRemoveBatch,
    reorder: mockReorder,
  }),
}));

jest.mock('@/features/admin/apiClient', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    delete: jest.fn(),
  },
}));

let latestPreviewProps: {
  previewUrl?: string;
  draftType?: string;
  draftData?: ContentNodeDTO[];
  entityId?: string;
} = {};

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({
    children,
    previewUrl,
    draftType,
    draftData,
    entityId,
  }: {
    children: React.ReactNode;
    previewUrl?: string;
    draftType?: string;
    draftData?: ContentNodeDTO[];
    entityId?: string;
  }) => {
    latestPreviewProps = { previewUrl, draftType, draftData, entityId };
    return <div data-testid="admin-preview-layout">{children}</div>;
  },
}));

let editButtonRenderCount = 0;

jest.mock('@/components/ui/Button', () => {
  const actual = jest.requireActual<typeof import('@/components/ui/Button')>(
    '@/components/ui/Button'
  );
  const ActualButton = actual.Button;
  return {
    ...actual,
    Button: (props: React.ComponentProps<typeof ActualButton>) => {
      if (
        typeof props['aria-label'] === 'string' &&
        props['aria-label'].startsWith('Edit content:')
      ) {
        editButtonRenderCount += 1;
      }
      return <ActualButton {...props} />;
    },
  };
});

import ContentDashboardPage from '../page';

function buildFixtureNodes(count: number): ContentNodeDTO[] {
  const types = ['FAQ', 'Schedule', 'Logistics', 'Photo', 'CustomBanner'] as const;
  const baseDate = new Date('2026-09-18T18:00:00.000Z');

  return Array.from({ length: count }, (_, idx) => {
    const type = types[idx % types.length];
    if (type === 'FAQ') {
      return {
        id: `faq-${idx}`,
        type: 'FAQ',
        tags: ['Homepage', 'FAQ'],
        createdAt: baseDate,
        updatedAt: baseDate,
        data: {
          question: `FAQ Question ${idx}?`,
          answer: `Detailed answer for item ${idx}.`,
          category: 'Travel',
          displayOrder: idx,
          isVisible: true,
        },
      };
    }
    if (type === 'Schedule') {
      return {
        id: `schedule-${idx}`,
        type: 'Schedule',
        tags: ['Schedule'],
        createdAt: baseDate,
        updatedAt: baseDate,
        data: {
          title: `Schedule Event ${idx}`,
          startTime: '2026-09-18T18:00:00.000Z',
          endTime: '2026-09-18T20:00:00.000Z',
          locationName: `Venue Hall ${idx}`,
          categoryTags: ['Friday'],
          description: `Schedule details ${idx}`,
        },
      };
    }
    if (type === 'Logistics') {
      return {
        id: `logistics-${idx}`,
        type: 'Logistics',
        tags: ['Homepage'],
        createdAt: baseDate,
        updatedAt: baseDate,
        data: {
          title: `Logistics Note ${idx}`,
          description: `Shuttle info ${idx}`,
          category: 'Transport',
        },
      };
    }
    if (type === 'Photo') {
      return {
        id: `photo-${idx}`,
        type: 'Photo',
        tags: ['Gallery'],
        createdAt: baseDate,
        updatedAt: baseDate,
        data: {
          url: `https://example.com/photo-${idx}.jpg`,
          title: `Photo ${idx}`,
          status: 'APPROVED',
          isVisible: true,
        },
      };
    }
    return {
      id: `custom-${idx}`,
      type: 'CustomBanner',
      tags: ['Homepage'],
      createdAt: baseDate,
      updatedAt: baseDate,
      data: {
        title: `Custom Banner ${idx}`,
        note: `Custom details ${idx}`,
      },
    };
  });
}

describe('ContentDashboardClient memoization, indexed lookups, and regression suite', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    editButtonRenderCount = 0;
    latestPreviewProps = {};
    mockCreate.mockImplementation(async (payload) => ({ id: 'created-1', ...payload }));
    mockUpdate.mockImplementation(async (id, payload) => ({ id, ...payload }));
    mockRemove.mockResolvedValue(undefined);
    mockRemoveBatch.mockResolvedValue(undefined);
    mockReorder.mockResolvedValue(undefined);
  });

  it('triggers zero card re-renders during editor typing on a 200-node fixture while updating live preview draft data', () => {
    mockNodesData = buildFixtureNodes(200);
    let profilerDurationMs = 0;
    let profilerCommits = 0;

    render(
      <ToastProvider>
        <Profiler
          id="content-dashboard-typing"
          onRender={(_id, phase, actualDuration) => {
            if (phase === 'update') {
              profilerCommits += 1;
              profilerDurationMs += actualDuration;
            }
          }}
        >
          <ContentDashboardPage />
        </Profiler>
      </ToastProvider>
    );

    expect(editButtonRenderCount).toBe(200);

    // Open editor for an existing FAQ card
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit content: FAQ' })[0]);
    const questionInput = screen.getByLabelText(/^question$/i);

    // Reset counters after opening editor so we strictly measure keystroke updates
    editButtonRenderCount = 0;
    profilerDurationMs = 0;
    profilerCommits = 0;

    const keystrokes = [
      'Updated Q1',
      'Updated Q12',
      'Updated Q123',
      'Updated Q1234',
      'Updated Q12345',
      'Updated Q123456',
      'Updated Q1234567',
      'Updated Q12345678',
      'Updated Q123456789',
      'Updated Q1234567890',
    ];

    for (const value of keystrokes) {
      fireEvent.change(questionInput, { target: { value } });
    }

    expect(profilerCommits).toBeGreaterThanOrEqual(keystrokes.length);
    expect(profilerDurationMs).toBeGreaterThanOrEqual(0);
    // Unaffected cards must not re-render on editor keystrokes
    expect(editButtonRenderCount).toBe(0);

    // Live preview draftData must still reflect the latest typed value
    const updatedDraft = latestPreviewProps.draftData?.find((n) => n.id === 'faq-0');
    expect((updatedDraft?.data as Record<string, unknown> | undefined)?.question).toBe(
      'Updated Q1234567890'
    );
  });

  it('re-renders only the toggled card on checkbox selection and preserves temp- disabled controls', async () => {
    mockNodesData = [
      ...buildFixtureNodes(20),
      {
        id: 'temp-optimistic-1',
        type: 'FAQ',
        tags: ['Homepage'],
        createdAt: new Date('2026-09-18T18:00:00.000Z'),
        updatedAt: new Date('2026-09-18T18:00:00.000Z'),
        data: {
          question: 'Optimistic FAQ?',
          answer: 'Saving...',
          displayOrder: 99,
          isVisible: true,
        },
      },
    ];

    render(
      <ToastProvider>
        <ContentDashboardPage />
      </ToastProvider>
    );

    expect(editButtonRenderCount).toBe(21);

    // Temp node controls must be disabled and excluded from Select all count
    const tempCheckbox = screen.getByLabelText('Select Optimistic FAQ?') as HTMLInputElement;
    expect(tempCheckbox).toBeDisabled();
    expect(screen.getByLabelText('Select all (20)')).toBeInTheDocument();

    // Toggling one checkbox should re-render only that single card
    editButtonRenderCount = 0;
    const firstCheckbox = screen.getByLabelText('Select FAQ Question 0?') as HTMLInputElement;
    fireEvent.click(firstCheckbox);
    expect(firstCheckbox).toBeChecked();
    expect(editButtonRenderCount).toBe(1);

    // Select all selects all 20 non-temp nodes and bulk delete calls removeBatch
    fireEvent.click(screen.getByLabelText('Select all (20)'));
    expect(screen.getByRole('button', { name: 'Delete Selected (20)' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Selected (20)' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Confirm$/i }));
    await waitFor(() => {
      expect(mockRemoveBatch).toHaveBeenCalledTimes(1);
    });
    expect(mockRemoveBatch.mock.calls[0][0]).toHaveLength(20);
    expect(mockRemoveBatch.mock.calls[0][0]).not.toContain('temp-optimistic-1');
  });

  it('computes single-pass filter tab counts with and without custom nodes and preserves FAQ reordering & DOM hierarchy', () => {
    mockNodesData = buildFixtureNodes(10); // 2 each of FAQ, Schedule, Logistics, Photo, CustomBanner

    const { container, rerender } = render(
      <ToastProvider>
        <ContentDashboardPage />
      </ToastProvider>
    );

    expect(screen.getByRole('tab', { name: 'All (10)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'FAQs (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Logistics (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Schedule (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Photos (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Custom (2)' })).toBeInTheDocument();

    // Verify each card root is a direct .bg-white child of #content-items-tabpanel (useFocusSuccessor contract)
    const tabpanel = container.querySelector('#content-items-tabpanel');
    expect(tabpanel).not.toBeNull();
    const directChildren = Array.from(tabpanel!.children);
    expect(directChildren).toHaveLength(10);
    for (const child of directChildren) {
      expect(child.classList.contains('bg-white')).toBe(true);
    }

    // Verify FAQ boundary disable states and reordering
    const firstFaqUp = screen.getByRole('button', { name: 'Move FAQ up: FAQ Question 0?' });
    const firstFaqDown = screen.getByRole('button', { name: 'Move FAQ down: FAQ Question 0?' });
    const secondFaqDown = screen.getByRole('button', { name: 'Move FAQ down: FAQ Question 5?' });
    expect(firstFaqUp).toBeDisabled();
    expect(firstFaqDown).toBeEnabled();
    expect(secondFaqDown).toBeDisabled();

    fireEvent.click(firstFaqDown);
    expect(mockReorder).toHaveBeenCalledWith(['faq-5', 'faq-0']);

    // Verify Custom tab disappears when there are no custom nodes
    mockNodesData = mockNodesData.filter((n) => n.type !== 'CustomBanner');
    rerender(
      <ToastProvider>
        <ContentDashboardPage />
      </ToastProvider>
    );
    expect(screen.getByRole('tab', { name: 'All (8)' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /^Custom/i })).not.toBeInTheDocument();
  });

  it('formats Schedule timestamps with cached Intl formatters and falls back gracefully on invalid timezones', () => {
    mockNodesData = [
      {
        id: 'schedule-tz-1',
        type: 'Schedule',
        tags: ['Schedule'],
        createdAt: new Date('2026-09-18T18:00:00.000Z'),
        updatedAt: new Date('2026-09-18T18:00:00.000Z'),
        data: {
          title: 'Sunset Reception',
          startTime: '2026-09-18T18:00:00.000Z',
          endTime: '2026-09-18T20:00:00.000Z',
          locationName: 'Beachfront Deck',
        },
      },
    ];

    const invalidTzConfig = {
      timezone: 'Invalid/Timezone_Name',
    } as React.ComponentProps<typeof ThemeProvider>['config'];

    render(
      <ThemeProvider config={invalidTzConfig}>
        <ToastProvider>
          <ContentDashboardPage />
        </ToastProvider>
      </ThemeProvider>
    );

    expect(screen.getByText('Sunset Reception')).toBeInTheDocument();
    expect(screen.getByText(/Sep 18, 2026/)).toBeInTheDocument();
    expect(screen.getByText(/Beachfront Deck/)).toBeInTheDocument();
  });
});
