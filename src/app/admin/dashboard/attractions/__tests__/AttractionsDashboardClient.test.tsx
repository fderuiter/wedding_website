import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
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

jest.mock('@/components/admin/AdminPreviewLayout', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const mockCreateAttraction = jest.fn();
const mockUpdateAttraction = jest.fn();
const mockRemoveAttraction = jest.fn();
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
    ],
    isLoading: false,
    error: null,
    fetchAll: jest.fn(),
    create: mockCreateAttraction,
    update: mockUpdateAttraction,
    remove: mockRemoveAttraction,
  }),
}));

const mockSaveSettings = jest.fn().mockResolvedValue({});
jest.mock('@/hooks/admin/useAdminSettings', () => ({
  useAdminSettings: () => ({
    config: {
      id: 'global',
      travelAdvice: 'Existing travel advice',
    },
    loading: false,
    saving: false,
    saveSettings: mockSaveSettings,
    fetchAll: jest.fn(),
  }),
}));

const mockCreateContent = jest.fn().mockResolvedValue({});
const mockUpdateContent = jest.fn().mockResolvedValue({});
const mockRemoveContent = jest.fn().mockResolvedValue({});
jest.mock('@/hooks/admin/useAdminContent', () => ({
  useAdminContent: () => ({
    data: [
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
    ],
    isLoading: false,
    error: null,
    fetchAll: jest.fn(),
    create: mockCreateContent,
    update: mockUpdateContent,
    remove: mockRemoveContent,
  }),
}));

describe('AttractionsDashboardClient unified travel authoring', () => {
  beforeEach(() => {
    jest.clearAllMocks();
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
});
