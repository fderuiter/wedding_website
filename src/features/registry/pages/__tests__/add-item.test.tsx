import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import AddRegistryItemPage from '../add-item';
import { apiClient } from '@/lib/apiClient';

expect.extend(toHaveNoViolations);

jest.mock('@/lib/apiClient', () => ({
  ...jest.requireActual('@/lib/apiClient'),
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
  },
}));

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    addToast: jest.fn(),
  }),
}));

const mockCreate = jest.fn();
const mockCreateStoreRegistry = jest.fn();
const mockUseAdminRegistry = jest.fn((_options?: { enabled?: boolean }) => ({
  create: mockCreate,
  createStoreRegistry: mockCreateStoreRegistry,
}));

jest.mock('@/hooks/admin/useAdminRegistry', () => ({
  useAdminRegistry: (options?: { enabled?: boolean }) => mockUseAdminRegistry(options),
}));

describe('AddRegistryItemPage Tabbed Navigation', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    jest.clearAllMocks();
  });

  it('renders all four tabs: Single Item, Store Link, Batch URLs, and CSV Import', () => {
    render(<AddRegistryItemPage />);

    const singleTab = screen.getByRole('tab', { name: /Single Item/i });
    const storeLinkTab = screen.getByRole('tab', { name: /Store Link/i });
    const batchTab = screen.getByRole('tab', { name: /Batch URLs/i });
    const csvTab = screen.getByRole('tab', { name: /CSV Import/i });

    expect(singleTab).toBeInTheDocument();
    expect(storeLinkTab).toBeInTheDocument();
    expect(batchTab).toBeInTheDocument();
    expect(csvTab).toBeInTheDocument();

    // Single item is selected by default
    expect(singleTab).toHaveAttribute('aria-selected', 'true');
    expect(storeLinkTab).toHaveAttribute('aria-selected', 'false');
    expect(batchTab).toHaveAttribute('aria-selected', 'false');
    expect(csvTab).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByTestId('form')).toBeInTheDocument();
  });

  it('switches to Batch URLs tab when clicked', () => {
    render(<AddRegistryItemPage />);

    const batchTab = screen.getByRole('tab', { name: /Batch URLs/i });
    fireEvent.click(batchTab);

    expect(batchTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('batch-url-scraper')).toBeInTheDocument();
    expect(screen.queryByTestId('form')).not.toBeInTheDocument();
  });

  it('switches to CSV Import tab when clicked', () => {
    render(<AddRegistryItemPage />);

    const csvTab = screen.getByRole('tab', { name: /CSV Import/i });
    fireEvent.click(csvTab);

    expect(csvTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('csv-registry-import')).toBeInTheDocument();
    expect(screen.queryByTestId('form')).not.toBeInTheDocument();
  });

  it('supports arrow, Home, and End keyboard navigation across tabs with DOM focus updates and passes jest-axe', async () => {
    const { container } = render(<AddRegistryItemPage />);

    const singleTab = screen.getByRole('tab', { name: /Single Item/i });
    const storeLinkTab = screen.getByRole('tab', { name: /Store Link/i });
    const batchTab = screen.getByRole('tab', { name: /Batch URLs/i });
    const csvTab = screen.getByRole('tab', { name: /CSV Import/i });

    expect(singleTab).toHaveAttribute('id', 'tab-single');
    expect(singleTab).toHaveAttribute('aria-controls', 'panel-single');
    expect(singleTab).toHaveAttribute('tabIndex', '0');
    expect(storeLinkTab).toHaveAttribute('id', 'tab-store-link');
    expect(storeLinkTab).toHaveAttribute('aria-controls', 'panel-store-link');
    expect(storeLinkTab).toHaveAttribute('tabIndex', '-1');
    expect(batchTab).toHaveAttribute('id', 'tab-batch');
    expect(batchTab).toHaveAttribute('aria-controls', 'panel-batch');
    expect(batchTab).toHaveAttribute('tabIndex', '-1');
    expect(csvTab).toHaveAttribute('id', 'tab-csv');
    expect(csvTab).toHaveAttribute('aria-controls', 'panel-csv');
    expect(csvTab).toHaveAttribute('tabIndex', '-1');

    const singlePanel = screen.getByRole('tabpanel');
    expect(singlePanel).toHaveAttribute('id', 'panel-single');
    expect(singlePanel).toHaveAttribute('aria-labelledby', 'tab-single');

    singleTab.focus();
    expect(document.activeElement).toBe(singleTab);

    // Pressing ArrowRight moves across #tab-store-link, #tab-batch, and #tab-csv
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(storeLinkTab);
    expect(storeLinkTab).toHaveAttribute('aria-selected', 'true');
    expect(storeLinkTab).toHaveAttribute('tabIndex', '0');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-store-link');

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(batchTab);
    expect(batchTab).toHaveAttribute('aria-selected', 'true');
    expect(batchTab).toHaveAttribute('tabIndex', '0');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-batch');
    expect(screen.getByTestId('batch-url-scraper')).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(csvTab);
    expect(csvTab).toHaveAttribute('aria-selected', 'true');
    expect(csvTab).toHaveAttribute('tabIndex', '0');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-csv');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', 'tab-csv');
    expect(screen.getByTestId('csv-registry-import')).toBeInTheDocument();

    // Home moves focus and selection back to #tab-single
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement).toBe(singleTab);
    expect(singleTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-single');

    // End moves focus and selection to #tab-csv
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(csvTab);
    expect(csvTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-csv');

    // ArrowLeft moves focus and selection to #tab-batch
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(batchTab);
    expect(batchTab).toHaveAttribute('aria-selected', 'true');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('preserves batch URL and CSV preview drafts across mouse and keyboard tab switches and clears after import', async () => {
    const mockPost = apiClient.post as jest.Mock;
    mockPost
      .mockResolvedValueOnce({
        success: true,
        results: [
          {
            url: 'https://retailer.com/dutch-oven',
            success: true,
            data: {
              name: 'Enameled Dutch Oven',
              price: 320,
              imageUrl: 'https://retailer.com/oven.jpg',
              description: '6 qt cast iron',
              vendorUrl: 'https://retailer.com/dutch-oven',
              quantity: 1,
            },
          },
        ],
      })
      .mockResolvedValueOnce({ success: true, count: 1, items: [] });

    render(<AddRegistryItemPage />);

    // 1. Switch to Batch URLs tab, scrape URL, and edit row
    const batchTab = screen.getByRole('tab', { name: /Batch URLs/i });
    fireEvent.click(batchTab);

    fireEvent.change(screen.getByLabelText(/Product URLs textarea/i), {
      target: { value: 'https://retailer.com/dutch-oven' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Scrape Product URLs/i }));
    expect(await screen.findByText('Enameled Dutch Oven')).toBeInTheDocument();

    // 2. Switch to CSV Import tab via ArrowRight and upload CSV
    fireEvent.keyDown(batchTab, { key: 'ArrowRight' });
    const csvTab = screen.getByRole('tab', { name: /CSV Import/i });
    expect(csvTab).toHaveAttribute('aria-selected', 'true');

    const csvFile = new File(
      ['Product Name,Price,Category\nCrystal Carafe,65.00,Barware'],
      'barware.csv',
      { type: 'text/csv' }
    );
    fireEvent.drop(
      screen.getByRole('button', {
        name: /Click to upload or drag and drop your CSV file here/i,
      }),
      {
        dataTransfer: { files: [csvFile] },
      }
    );
    expect(await screen.findByText('Crystal Carafe')).toBeInTheDocument();
    expect(screen.getByText('barware.csv')).toBeInTheDocument();

    // 3. Switch back to Single Item tab, then back to Batch URLs and CSV Import to verify drafts remain intact
    fireEvent.click(screen.getByRole('tab', { name: /Single Item/i }));
    fireEvent.click(batchTab);
    expect(screen.getByLabelText(/Product URLs textarea/i)).toHaveValue(
      'https://retailer.com/dutch-oven'
    );
    expect(screen.getByText('Enameled Dutch Oven')).toBeInTheDocument();

    fireEvent.click(csvTab);
    expect(screen.getByText('barware.csv')).toBeInTheDocument();
    expect(screen.getByText('Crystal Carafe')).toBeInTheDocument();

    // 4. Import batch items and confirm sessionStorage is cleared
    fireEvent.click(batchTab);
    fireEvent.click(screen.getByRole('button', { name: /Save All to Registry \(1\)/i }));
    await waitFor(() => {
      expect(window.sessionStorage.getItem('registry_batch_url_draft')).toBeNull();
      expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/registry');
    });
  });

  it('clears persisted draft state and navigates to /admin/dashboard/registry when Cancel is clicked', () => {
    render(<AddRegistryItemPage />);

    fireEvent.change(screen.getByLabelText(/Item Name/i), {
      target: { value: 'Abandoned Gift Draft' },
    });
    expect(window.sessionStorage.getItem('registry_item_form_add')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(window.sessionStorage.getItem('registry_item_form_add')).toBeNull();
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/registry');
  });

  it('passes { enabled: false } to useAdminRegistry so unused catalog list queries are skipped on mount', () => {
    render(<AddRegistryItemPage />);
    expect(mockUseAdminRegistry).toHaveBeenCalledWith({ enabled: false });
  });
});
