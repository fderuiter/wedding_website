import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { DEFAULT_CONFIRM_DISCARD_MESSAGE } from '@/components/ui/Dialog';
import AttractionsDashboardPage from '../AttractionsDashboardClient';

expect.extend(toHaveNoViolations);

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const mockConfirm = jest.fn().mockResolvedValue(true);
jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ confirm: mockConfirm, addToast: jest.fn() }),
}));

interface MockPreviewLayoutProps {
  children: React.ReactNode;
  draftData: unknown;
  entityId?: string;
  onRestore?: () => void;
}

let latestPreviewProps: Omit<MockPreviewLayoutProps, 'children'> = {
  draftData: [],
  entityId: undefined,
  onRestore: undefined,
};

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({ children, draftData, entityId, onRestore }: MockPreviewLayoutProps) => {
    latestPreviewProps = { draftData, entityId, onRestore };
    return <div>{children}</div>;
  },
}));

const mockFetchAttractions = jest.fn();
const mockCreateAttraction = jest.fn().mockResolvedValue({});
const mockUpdateAttraction = jest.fn().mockResolvedValue({});
const mockRemoveAttraction = jest.fn().mockResolvedValue({});
jest.mock('@/hooks/admin/useAdminAttractions', () => ({
  useAdminAttractions: () => ({
    data: [
      {
        id: 'attr-1',
        name: 'Bouchon Bakery',
        description: 'French bakery',
        category: 'dining',
        latitude: 38.4,
        longitude: -122.36,
        isVisible: true,
        image: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'attr-2',
        name: 'Oxbow Market',
        description: 'Local food hall',
        category: 'food',
        latitude: 38.3,
        longitude: -122.28,
        isVisible: true,
        image: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ],
    isLoading: false,
    error: null,
    fetchAll: mockFetchAttractions,
    create: mockCreateAttraction,
    update: mockUpdateAttraction,
    remove: mockRemoveAttraction,
  }),
}));

const mockFetchSettings = jest.fn();
const mockSaveSettings = jest.fn().mockResolvedValue({});
const mockUseAdminSettings = jest.fn();
jest.mock('@/hooks/admin/useAdminSettings', () => ({
  useAdminSettings: (...args: unknown[]) => mockUseAdminSettings(...args),
}));

const mockFetchContent = jest.fn();
const mockCreateContent = jest.fn().mockResolvedValue({});
const mockUpdateContent = jest.fn().mockResolvedValue({});
const mockRemoveContent = jest.fn().mockResolvedValue({});
const mockUseAdminContent = jest.fn();
jest.mock('@/hooks/admin/useAdminContent', () => ({
  useAdminContent: (...args: unknown[]) => mockUseAdminContent(...args),
}));

describe('AttractionsDashboardClient unified travel authoring', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.history.replaceState({}, '', '/admin/dashboard/attractions');
    mockUseAdminSettings.mockImplementation(
      (_profileId?: string, options?: { enabled?: boolean; includeProfiles?: boolean }) => ({
        config:
          options?.enabled === false
            ? undefined
            : {
              id: 'global',
              travelAdvice: 'Existing travel advice',
            },
        loading: false,
        saving: false,
        saveSettings: mockSaveSettings,
        fetchAll: mockFetchSettings,
      })
    );
    mockUseAdminContent.mockImplementation((options?: { enabled?: boolean; type?: string }) => ({
      data:
        options?.enabled === false
          ? []
          : [
            {
              id: 'log-1',
              type: 'Logistics',
              tags: ['Homepage', 'Logistics'],
              data: {
                title: 'Airport & Shuttles',
                description: 'Shuttles depart at 3:30 PM',
                category: 'Shuttle',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {
              id: 'log-2',
              type: 'Logistics',
              tags: ['Homepage', 'Logistics'],
              data: {
                title: 'Hotel Parking',
                description: 'Valet available',
                category: 'Parking',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {
              id: 'log-ceremony',
              type: 'Logistics',
              tags: ['Homepage', 'Logistics'],
              data: {
                ceremonyTitle: 'Garden Ceremony',
                title: 'Ceremony Logistics',
                description: 'Should remain excluded from travel cards',
              },
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
      isLoading: false,
      error: null,
      fetchAll: mockFetchContent,
      create: mockCreateContent,
      update: mockUpdateContent,
      remove: mockRemoveContent,
    }));
  });

  it('switches between Hotels & Attractions and Travel Advice & Logistics tabs and saves updates', async () => {
    render(<AttractionsDashboardPage />);

    expect(screen.getByRole('tab', { name: /Hotels & Attractions/i })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByText('Bouchon Bakery')).toBeInTheDocument();

    const travelTab = screen.getByRole('tab', { name: /Travel Advice & Logistics/i });
    fireEvent.click(travelTab);

    expect(travelTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Airport & Shuttles')).toBeInTheDocument();

    const adviceTextarea = screen.getByLabelText('Travel Advice');
    expect(adviceTextarea).toHaveValue('Existing travel advice');
    fireEvent.change(adviceTextarea, { target: { value: 'Updated shuttle and airport notes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Travel Advice' }));

    await waitFor(() => {
      expect(mockSaveSettings).toHaveBeenCalledWith({
        id: 'global',
        travelAdvice: 'Updated shuttle and airport notes',
      });
    });

    // Create a new Logistics card
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Logistics Card' })[0]);
    fireEvent.change(screen.getByLabelText('Card Title'), { target: { value: 'Venue Parking' } });
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Complimentary valet at the main gate' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Logistics Card' }));

    await waitFor(() => {
      expect(mockCreateContent).toHaveBeenCalledWith({
        type: 'Logistics',
        tags: ['Homepage', 'Logistics'],
        data: {
          title: 'Venue Parking',
          description: 'Complimentary valet at the main gate',
        },
      });
    });
  });

  it('supports arrow, Home, and End keyboard navigation with roving tabIndex, tabpanel linkage, and zero axe violations', async () => {
    const { container } = render(<AttractionsDashboardPage />);

    const tablist = screen.getByRole('tablist', { name: 'Attractions Studio sections' });
    expect(tablist).toBeInTheDocument();

    const placesTab = screen.getByRole('tab', { name: /Hotels & Attractions/i });
    const travelTab = screen.getByRole('tab', { name: /Travel Advice & Logistics/i });

    expect(placesTab).toHaveAttribute('id', 'attractions-tab-places');
    expect(placesTab).toHaveAttribute('aria-controls', 'attractions-panel-places');
    expect(placesTab).toHaveAttribute('aria-selected', 'true');
    expect(placesTab).toHaveAttribute('tabIndex', '0');

    expect(travelTab).toHaveAttribute('id', 'attractions-tab-travel');
    expect(travelTab).toHaveAttribute('aria-controls', 'attractions-panel-travel');
    expect(travelTab).toHaveAttribute('aria-selected', 'false');
    expect(travelTab).toHaveAttribute('tabIndex', '-1');

    const placesPanel = screen.getByRole('tabpanel');
    expect(placesPanel).toHaveAttribute('id', 'attractions-panel-places');
    expect(placesPanel).toHaveAttribute('aria-labelledby', 'attractions-tab-places');

    placesTab.focus();
    fireEvent.keyDown(placesTab, { key: 'ArrowRight' });
    expect(travelTab).toHaveFocus();
    expect(travelTab).toHaveAttribute('aria-selected', 'true');
    expect(travelTab).toHaveAttribute('tabIndex', '0');
    expect(placesTab).toHaveAttribute('tabIndex', '-1');

    const travelPanel = screen.getByRole('tabpanel');
    expect(travelPanel).toHaveAttribute('id', 'attractions-panel-travel');
    expect(travelPanel).toHaveAttribute('aria-labelledby', 'attractions-tab-travel');

    fireEvent.keyDown(travelTab, { key: 'ArrowLeft' });
    expect(placesTab).toHaveFocus();
    expect(placesTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(placesTab, { key: 'ArrowDown' });
    expect(travelTab).toHaveFocus();
    expect(travelTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(travelTab, { key: 'ArrowUp' });
    expect(placesTab).toHaveFocus();
    expect(placesTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(placesTab, { key: 'End' });
    expect(travelTab).toHaveFocus();
    expect(travelTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(travelTab, { key: 'Home' });
    expect(placesTab).toHaveFocus();
    expect(placesTab).toHaveAttribute('aria-selected', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('syncs live preview while editing and clears draft and entityId on confirmed cancel, save, and restore', async () => {
    render(<AttractionsDashboardPage />);

    const getPreviewNames = () =>
      (latestPreviewProps.draftData as Array<{ name: string }>).map((item) => item.name);

    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(getPreviewNames()).toEqual(['Bouchon Bakery', 'Oxbow Market']);

    // Open edit form for Bouchon Bakery and make it dirty
    fireEvent.click(screen.getByRole('button', { name: 'Edit attraction: Bouchon Bakery' }));
    expect(latestPreviewProps.entityId).toBe('attr-1');

    fireEvent.change(screen.getByDisplayValue('Bouchon Bakery'), {
      target: { value: 'Cancelled Draft Name' },
    });
    expect(getPreviewNames()).toEqual(['Cancelled Draft Name', 'Oxbow Market']);

    // Declining cancel keeps draft and form open
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Cancelled Draft Name')).toBeInTheDocument();
    expect(getPreviewNames()).toEqual(['Cancelled Draft Name', 'Oxbow Market']);

    // Confirming cancel closes form, clears entityId, and removes cancelled text from draftData
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByDisplayValue('Cancelled Draft Name')).not.toBeInTheDocument();
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(getPreviewNames()).toEqual(['Bouchon Bakery', 'Oxbow Market']);

    // Saving clears draft and entityId
    fireEvent.click(screen.getByRole('button', { name: 'Edit attraction: Bouchon Bakery' }));
    fireEvent.change(screen.getByDisplayValue('Bouchon Bakery'), {
      target: { value: 'Bouchon Saved' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(mockUpdateAttraction).toHaveBeenCalledWith(
        'attr-1',
        expect.objectContaining({ id: 'attr-1', name: 'Bouchon Saved' })
      );
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(getPreviewNames()).toEqual(['Bouchon Bakery', 'Oxbow Market']);

    // Restoring a version closes form, clears draft and entityId, and refetches all studio data
    fireEvent.click(screen.getByRole('button', { name: 'Edit attraction: Bouchon Bakery' }));
    fireEvent.change(screen.getByDisplayValue('Bouchon Bakery'), {
      target: { value: 'Before Restore' },
    });
    expect(latestPreviewProps.entityId).toBe('attr-1');

    act(() => {
      latestPreviewProps.onRestore?.();
    });

    expect(screen.queryByDisplayValue('Before Restore')).not.toBeInTheDocument();
    expect(latestPreviewProps.entityId).toBeUndefined();
    expect(getPreviewNames()).toEqual(['Bouchon Bakery', 'Oxbow Market']);
    expect(mockFetchAttractions).toHaveBeenCalledTimes(1);
    expect(mockFetchSettings).not.toHaveBeenCalled();
    expect(mockFetchContent).not.toHaveBeenCalled();

    // After activating the travel tab, restoring refetches settings and content too
    fireEvent.click(screen.getByRole('tab', { name: 'Travel Advice & Logistics' }));
    act(() => {
      latestPreviewProps.onRestore?.();
    });
    expect(mockFetchAttractions).toHaveBeenCalledTimes(2);
    expect(mockFetchSettings).toHaveBeenCalledTimes(1);
    expect(mockFetchContent).toHaveBeenCalledTimes(1);
  });

  it('prompts before discarding unsaved attraction edits on card switch, Add New, tab switch, and Back to Dashboard', async () => {
    render(<AttractionsDashboardPage />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit attraction: Bouchon Bakery' }));
    fireEvent.change(screen.getByDisplayValue('Bouchon Bakery'), {
      target: { value: 'Unsaved Bakery' },
    });

    // beforeunload is prevented while dirty
    const dirtyUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    // Declining Edit on another card keeps active draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Edit attraction: Oxbow Market' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(screen.getByDisplayValue('Unsaved Bakery')).toBeInTheDocument();

    // Declining Add New Attraction keeps active draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Add New Attraction' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByDisplayValue('Unsaved Bakery')).toBeInTheDocument();

    // Declining Back to Dashboard prevents navigation
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(3);
    });
    expect(mockPush).not.toHaveBeenCalled();

    // Confirming Back to Dashboard navigates away
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dashboard' }));
    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');
    });

    // Declining tab switch keeps active tab and draft
    mockConfirm.mockResolvedValueOnce(false);
    const travelTab = screen.getByRole('tab', { name: /Travel Advice & Logistics/i });
    fireEvent.click(travelTab);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(5);
    });
    expect(travelTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByDisplayValue('Unsaved Bakery')).toBeInTheDocument();

    // Confirming tab switch discards draft and switches tabs
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(travelTab);
    await waitFor(() => {
      expect(travelTab).toHaveAttribute('aria-selected', 'true');
    });
    expect(latestPreviewProps.entityId).toBeUndefined();
  });

  it('prompts before discarding dirty travel advice or logistics card edits', async () => {
    render(<AttractionsDashboardPage />);

    const placesTab = screen.getByRole('tab', { name: /Hotels & Attractions/i });
    const travelTab = screen.getByRole('tab', { name: /Travel Advice & Logistics/i });
    fireEvent.click(travelTab);

    // Dirty travel advice prompts on tab switch and Back to Dashboard
    const adviceTextarea = screen.getByLabelText('Travel Advice');
    fireEvent.change(adviceTextarea, { target: { value: 'Unsaved travel notes' } });

    const dirtyAdviceUnload = new Event('beforeunload', { cancelable: true }) as BeforeUnloadEvent;
    window.dispatchEvent(dirtyAdviceUnload);
    expect(dirtyAdviceUnload.defaultPrevented).toBe(true);

    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(placesTab);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledWith(DEFAULT_CONFIRM_DISCARD_MESSAGE);
    });
    expect(travelTab).toHaveAttribute('aria-selected', 'true');

    // Confirming tab switch resets travel advice override
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(placesTab);
    await waitFor(() => {
      expect(placesTab).toHaveAttribute('aria-selected', 'true');
    });

    // Switch back to Travel tab and test dirty logistics card transitions
    fireEvent.click(travelTab);
    expect(screen.getByLabelText('Travel Advice')).toHaveValue('Existing travel advice');

    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]);
    fireEvent.change(screen.getByLabelText('Card Title'), {
      target: { value: 'Modified Shuttle Card' },
    });

    // Declining Edit on second logistics card keeps first card draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(editButtons[1]);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(3);
    });
    expect(screen.getByLabelText('Card Title')).toHaveValue('Modified Shuttle Card');

    // Declining Add Logistics Card keeps draft
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add Logistics Card' })[0]);
    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(4);
    });
    expect(screen.getByLabelText('Card Title')).toHaveValue('Modified Shuttle Card');

    // Confirming Cancel closes logistics editor
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByLabelText('Card Title')).not.toBeInTheDocument();
    });
  });

  it('defers travel queries and omits count on the travel tab label until travel tab is activated, and supports ?tab=travel deep links', () => {
    render(<AttractionsDashboardPage />);

    expect(mockUseAdminSettings).toHaveBeenLastCalledWith('global', {
      enabled: false,
      includeProfiles: false,
    });
    expect(mockUseAdminContent).toHaveBeenLastCalledWith({
      type: 'Logistics',
      enabled: false,
    });

    const travelTab = screen.getByRole('tab', { name: 'Travel Advice & Logistics' });
    expect(travelTab).toHaveTextContent('Travel Advice & Logistics');
    expect(travelTab.textContent).not.toContain('(');

    fireEvent.click(travelTab);

    expect(mockUseAdminSettings).toHaveBeenLastCalledWith('global', {
      enabled: true,
      includeProfiles: false,
    });
    expect(mockUseAdminContent).toHaveBeenLastCalledWith({
      type: 'Logistics',
      enabled: true,
    });
    // Excludes ceremony-specific node (log-ceremony) so count is 2
    expect(travelTab).toHaveTextContent('Travel Advice & Logistics (2)');
    expect(screen.queryByText('Ceremony Logistics')).not.toBeInTheDocument();
  });

  it('enables travel queries immediately when deep-linked to ?tab=travel', () => {
    window.history.replaceState({}, '', '/admin/dashboard/attractions?tab=travel');
    render(<AttractionsDashboardPage />);

    expect(mockUseAdminSettings).toHaveBeenLastCalledWith('global', {
      enabled: true,
      includeProfiles: false,
    });
    expect(mockUseAdminContent).toHaveBeenLastCalledWith({
      type: 'Logistics',
      enabled: true,
    });
    expect(
      screen.getByRole('tab', { name: 'Travel Advice & Logistics (2)' })
    ).toHaveAttribute('aria-selected', 'true');
  });
});
