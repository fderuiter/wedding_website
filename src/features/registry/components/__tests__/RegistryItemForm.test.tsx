import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import RegistryItemForm from '../RegistryItemForm';
import { createMockContributor } from '@/testing/factories/registryFactory';

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.clearAllMocks();
});

describe('RegistryItemForm', () => {
  it('shows required field message when submitting empty form', async () => {
    const onSubmit = jest.fn();
    render(<RegistryItemForm mode="add" onSubmit={onSubmit} />);

    fireEvent.submit(screen.getByTestId('form'));

    expect(await screen.findByText('Item name is required and must be under 255 characters.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits normalized numeric values', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    render(<RegistryItemForm mode="add" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Toaster' } });
    fireEvent.change(screen.getByLabelText(/Description/i), { target: { value: 'Toast bread' } });
    fireEvent.change(screen.getByLabelText(/Price/), { target: { value: '12.34' } });
    fireEvent.change(screen.getByLabelText(/Quantity/), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/Category/), { target: { value: 'Kitchen' } });
    fireEvent.change(screen.getByLabelText(/Image URL/), { target: { value: 'http://example.com/img.jpg' } });
    fireEvent.change(screen.getByLabelText(/Vendor\/Product URL/), { target: { value: 'http://vendor.com/item' } });
    fireEvent.click(screen.getByLabelText(/Allow Group Gifting/));

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({
      itemType: 'PHYSICAL',
      name: 'Toaster',
      description: 'Toast bread',
      price: 12.34,
      quantity: 2,
      category: 'Kitchen',
      imageUrl: 'http://example.com/img.jpg',
      vendorUrl: 'http://vendor.com/item',
      isGroupGift: true,
      isMostWanted: false,
      displayOrder: 0,
      paymentHandleType: undefined,
      paymentHandle: undefined,
    });
  });

  it('preloads and submits updated values in edit mode', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const initialValues = {
      name: 'Mixer',
      price: 99.99,
      quantity: 2,
      category: 'Kitchen',
    };

    render(<RegistryItemForm mode="edit" onSubmit={onSubmit} initialValues={initialValues} />);

    expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Mixer');
    expect(screen.getByLabelText(/Price/)).toHaveValue(99.99);
    expect(screen.getByLabelText(/Quantity/)).toHaveValue(2);
    expect(screen.getByLabelText(/Category/)).toHaveValue('Kitchen');

    fireEvent.change(screen.getByLabelText(/Price/), { target: { value: '120.5' } });

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({
      itemType: 'PHYSICAL',
      name: 'Mixer',
      description: '',
      price: 120.5,
      quantity: 2,
      category: 'Kitchen',
      imageUrl: '',
      vendorUrl: '',
      isGroupGift: false,
      isMostWanted: false,
      displayOrder: 0,
      paymentHandleType: undefined,
      paymentHandle: undefined,
    });
  });

  it('supports creating a cash fund with target goal amount and payment handle', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    render(<RegistryItemForm mode="add" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/Item Type/i), { target: { value: 'CASH_FUND' } });

    expect(screen.queryByLabelText(/Import from Product URL/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Quantity/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/Target Goal Amount/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Honeymoon Fund' } });
    fireEvent.change(screen.getByLabelText(/Target Goal Amount/i), { target: { value: '2500' } });
    fireEvent.change(screen.getByLabelText(/Payment Service/i), { target: { value: 'Venmo' } });
    fireEvent.change(screen.getByLabelText(/Payment Handle/i), { target: { value: '@our-honeymoon' } });

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith({
      itemType: 'CASH_FUND',
      name: 'Honeymoon Fund',
      category: 'Cash Fund',
      price: 2500,
      quantity: 1,
      isGroupGift: true,
      isMostWanted: false,
      displayOrder: 0,
      paymentHandleType: 'Venmo',
      paymentHandle: '@our-honeymoon',
      description: '',
      imageUrl: '',
      vendorUrl: undefined,
    });
  });

  it('exposes payment handle fields and site default fallback hint on physical group gifts', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    render(
      <RegistryItemForm
        mode="add"
        onSubmit={onSubmit}
        cardCheckoutEnabled={false}
        defaultPaymentHandleType="Venmo"
        defaultPaymentHandle="@site-default-venmo"
      />
    );

    expect(screen.queryByLabelText(/Payment Service/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Allow Group Gifting/i));

    expect(screen.getByLabelText(/Payment Service/i)).toBeInTheDocument();
    expect(screen.getByTestId('default-payment-handle-hint')).toHaveTextContent('@site-default-venmo');

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Stand Mixer' } });
    fireEvent.change(screen.getByLabelText(/Price/), { target: { value: '400' } });
    fireEvent.change(screen.getByLabelText(/Category/), { target: { value: 'Kitchen' } });
    fireEvent.change(screen.getByLabelText(/Payment Service/i), { target: { value: 'PayPal' } });
    fireEvent.change(screen.getByLabelText(/Payment Handle/i), { target: { value: 'https://paypal.me/couple' } });

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        itemType: 'PHYSICAL',
        name: 'Stand Mixer',
        isGroupGift: true,
        paymentHandleType: 'PayPal',
        paymentHandle: 'https://paypal.me/couple',
      })
    );
  });

  it('supports toggling Mark as Most Wanted and setting Display Position / Order', async () => {
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    render(<RegistryItemForm mode="add" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText(/Item Name/i), { target: { value: 'Espresso Machine' } });
    fireEvent.change(screen.getByLabelText(/Price/), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText(/Category/), { target: { value: 'Kitchen' } });
    fireEvent.click(screen.getByLabelText(/Mark as Most Wanted/i));
    fireEvent.change(screen.getByLabelText(/Display Position \/ Order/i), { target: { value: '3' } });

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Espresso Machine',
      isMostWanted: true,
      displayOrder: 3,
    }));
  });

  it('populates fields with scraped data on success', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ name: 'Scraped Item', price: 50, category: 'Home' }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), { target: { value: 'http://example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    await waitFor(() => expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Scraped Item'));
    expect(screen.getByLabelText(/Price/)).toHaveValue(50);
    expect(screen.getByLabelText(/Category/)).toHaveValue('Home');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('shows error message when scraping fails', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        json: () => Promise.resolve({ error: 'Scrape failed' }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), { target: { value: 'bad url' } });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    expect(await screen.findByText('Scrape failed')).toBeInTheDocument();
  });

  it('displays contextual site advice when scraper encounters BLOCKED_BY_VENDOR error for Costco and focuses Item Name', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 422,
        json: () => Promise.resolve({
          error: 'BLOCKED_BY_VENDOR: Access to this retailer website was blocked.',
          details: { errorDomain: 'BLOCKED_BY_VENDOR' }
        }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), { target: { value: 'https://www.costco.com/sample-item' } });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    expect(await screen.findByText('Costco blocks automated product imports. Please enter item details manually below.')).toBeInTheDocument();
    
    await waitFor(() => {
      expect(screen.getByLabelText(/Item Name/i)).toHaveFocus();
    });
  });

  it('notifies about missing image and allows applying default placeholder image or site favicon', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          name: 'Item without image',
          imageUrl: '',
          faviconUrl: 'https://www.example.com/favicon.ico',
        }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), { target: { value: 'https://www.example.com/no-image' } });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    await waitFor(() => expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Item without image'));
    expect(screen.getByTestId('scrape-warning-banner')).toBeInTheDocument();

    // Click Use Default Image button in warning banner
    fireEvent.click(screen.getByTestId('btn-apply-placeholder-image'));
    expect(screen.getByLabelText(/Image URL/i)).toHaveValue('/images/placeholder.png');
  });

  it('allows applying site favicon image fallback', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          name: 'Item with Favicon',
          imageUrl: '',
          faviconUrl: 'https://www.example.com/favicon.ico',
        }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), { target: { value: 'https://www.example.com/no-image' } });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    await waitFor(() => expect(screen.getByTestId('btn-apply-favicon-image')).toBeInTheDocument());

    fireEvent.click(screen.getByTestId('btn-apply-favicon-image'));
    expect(screen.getByLabelText(/Image URL/i)).toHaveValue('https://www.example.com/favicon.ico');
  });

  it('persists draft attributes and scrapeUrl to sessionStorage and restores on remount', async () => {
    window.sessionStorage.clear();

    const { unmount } = render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    fireEvent.change(screen.getByLabelText(/Import from Product URL/i), {
      target: { value: 'https://example.com/draft-product' },
    });
    fireEvent.change(screen.getByLabelText(/Item Name/i), {
      target: { value: 'Espresso Machine' },
    });
    fireEvent.change(screen.getByLabelText(/Price/i), {
      target: { value: '299.99' },
    });

    // Check sessionStorage
    const saved = window.sessionStorage.getItem('registry_item_form_add');
    expect(saved).not.toBeNull();
    const parsed = JSON.parse(saved!);
    expect(parsed.scrapeUrl).toBe('https://example.com/draft-product');
    expect(parsed.values.name).toBe('Espresso Machine');
    expect(parsed.values.price).toBe('299.99');

    // Unmount and remount
    unmount();

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    expect(screen.getByLabelText(/Import from Product URL/i)).toHaveValue('https://example.com/draft-product');
    expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Espresso Machine');
    expect(screen.getByLabelText(/Price/i)).toHaveValue(299.99);
  });

  it('populates vendorUrl with scrapeUrl when scraping fails and vendorUrl is empty', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 422,
        json: () =>
          Promise.resolve({
            error: 'BLOCKED_BY_VENDOR: Access blocked.',
            details: { errorDomain: 'BLOCKED_BY_VENDOR' },
          }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    const scrapeUrlInput = screen.getByLabelText(/Import from Product URL/i);
    const vendorUrlInput = screen.getByLabelText(/Vendor\/Product URL/i);

    expect(vendorUrlInput).toHaveValue('');

    fireEvent.change(scrapeUrlInput, {
      target: { value: 'https://www.target.com/p/sample-item' },
    });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    await waitFor(() => {
      expect(vendorUrlInput).toHaveValue('https://www.target.com/p/sample-item');
    });
    expect(scrapeUrlInput).toHaveValue('https://www.target.com/p/sample-item');
    expect(
      screen.getByText('Target blocks automated product imports. Please enter item details manually below.')
    ).toBeInTheDocument();
  });

  it('does not overwrite vendorUrl when scraping fails if vendorUrl was already entered by user', async () => {
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 404,
        json: () =>
          Promise.resolve({
            error: 'URL_NOT_FOUND: Product page not found',
            details: { errorDomain: 'URL_NOT_FOUND' },
          }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} />);

    const scrapeUrlInput = screen.getByLabelText(/Import from Product URL/i);
    const vendorUrlInput = screen.getByLabelText(/Vendor\/Product URL/i);

    fireEvent.change(vendorUrlInput, {
      target: { value: 'https://custom-vendor.com/already-typed' },
    });
    fireEvent.change(scrapeUrlInput, {
      target: { value: 'https://example.com/bad-link' },
    });
    fireEvent.click(screen.getByRole('button', { name: /import/i }));

    await waitFor(() => {
      expect(screen.getByText(/product page could not be found/i)).toBeInTheDocument();
    });
    expect(vendorUrlInput).toHaveValue('https://custom-vendor.com/already-typed');
  });

  it('clears persisted sessionStorage draft and restores baseline values when Reset Draft is clicked', () => {
    window.sessionStorage.clear();
    render(
      <RegistryItemForm
        mode="edit"
        initialValues={{ id: 'item-42', name: 'Original Kettle', price: 85, quantity: 1, category: 'Kitchen' }}
        onSubmit={jest.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText(/Item Name/i), {
      target: { value: 'Accidental Draft Name' },
    });
    expect(window.sessionStorage.getItem('registry_item_form_edit_item-42')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reset Draft' }));

    expect(window.sessionStorage.getItem('registry_item_form_edit_item-42')).toBeNull();
    expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Original Kettle');
  });

  it('clears persisted sessionStorage draft and invokes onCancel when Cancel is clicked', () => {
    window.sessionStorage.clear();
    const onCancel = jest.fn();
    render(<RegistryItemForm mode="add" onSubmit={jest.fn()} onCancel={onCancel} />);

    fireEvent.change(screen.getByLabelText(/Item Name/i), {
      target: { value: 'Temporary Draft' },
    });
    expect(window.sessionStorage.getItem('registry_item_form_add')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(window.sessionStorage.getItem('registry_item_form_add')).toBeNull();
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('enables Import from Product URL in edit mode with an overwrite confirmation prompt before replacing populated fields', async () => {
    window.sessionStorage.clear();
    const confirmSpy = jest.spyOn(window, 'confirm');
    const mockFetch = jest
      .fn()
      .mockResolvedValue({
        ok: true,
        json: () =>
          Promise.resolve({
            name: 'Updated Cast Iron Dutch Oven',
            price: 380,
            category: 'Kitchen',
            imageUrl: 'https://retailer.com/dutch-oven.jpg',
          }),
      } as Response) as jest.Mock;
    global.fetch = mockFetch as unknown as typeof fetch;

    render(
      <RegistryItemForm
        mode="edit"
        initialValues={{
          id: 'item-edit-scrape',
          name: 'Old Dutch Oven',
          price: 320,
          quantity: 1,
          category: 'Kitchen',
        }}
        onSubmit={jest.fn()}
      />
    );

    const scrapeInput = screen.getByLabelText(/Import from Product URL/i);
    expect(scrapeInput).toBeInTheDocument();

    fireEvent.change(scrapeInput, {
      target: { value: 'https://retailer.com/new-dutch-oven' },
    });

    // First attempt: user cancels overwrite confirmation
    confirmSpy.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }));
    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('overwrite existing item details')
    );
    expect(mockFetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Old Dutch Oven');

    // Second attempt: user confirms overwrite
    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /^Import$/i }));

    await waitFor(() => {
      expect(screen.getByLabelText(/Item Name/i)).toHaveValue('Updated Cast Iron Dutch Oven');
    });
    expect(screen.getByLabelText(/Price/i)).toHaveValue(380);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    confirmSpy.mockRestore();
  });

  it('blocks disabling group gifting on a physical item with fractional active contributions and renders inline recovery guidance', async () => {
    window.sessionStorage.clear();
    const onSubmit = jest.fn();

    render(
      <RegistryItemForm
        mode="edit"
        initialValues={{
          id: 'item-partial-group',
          itemType: 'PHYSICAL',
          name: 'Stand Mixer',
          price: 400,
          quantity: 1,
          category: 'Kitchen',
          isGroupGift: true,
          amountContributed: 100,
          contributors: [
            createMockContributor({
              id: 'c-1',
              name: 'Jordan Guest',
              amount: 100,
              status: 'CONFIRMED',
              date: '2026-06-01T00:00:00.000Z',
            }),
          ],
        }}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByTestId('group-gift-lock-hint')).toHaveTextContent(
      /Group mode is required while partial contributions \(\$100\.00\) do not divide evenly into \$400\.00 units/i
    );

    fireEvent.click(screen.getByLabelText(/Allow Group Gifting/i));

    const guardrailAlert = screen.getByTestId('group-gift-guardrail-error');
    expect(guardrailAlert).toHaveAttribute('role', 'alert');
    expect(guardrailAlert).toHaveTextContent(
      /Cannot disable group gifting while partial contributions \(\$100\.00\) do not match whole item units \(\$400\.00 each\)/i
    );

    fireEvent.submit(screen.getByTestId('form'));

    await waitFor(() => {
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });

  it('links quantity input to quantity-floor-error FormMessage via aria-describedby', () => {
    window.sessionStorage.clear();

    render(
      <RegistryItemForm
        mode="edit"
        initialValues={{
          id: 'item-quantity-floor',
          itemType: 'PHYSICAL',
          name: 'Wine Glasses',
          price: 50,
          quantity: 4,
          category: 'Kitchen',
          isGroupGift: false,
          amountContributed: 100,
          contributors: [
            createMockContributor({
              id: 'c-floor-1',
              name: 'Jordan Guest',
              amount: 100,
              unitCount: 2,
              status: 'CONFIRMED',
              date: '2026-06-01T00:00:00.000Z',
            }),
          ],
        }}
        onSubmit={jest.fn()}
      />
    );

    const quantityInput = screen.getByLabelText(/Quantity/i);
    fireEvent.change(quantityInput, { target: { value: '1' } });

    const floorError = screen.getByTestId('quantity-floor-error');
    expect(floorError).toHaveAttribute('role', 'alert');
    expect(floorError.id).toBeTruthy();
    expect(quantityInput).toHaveAttribute('aria-invalid', 'true');
    expect(quantityInput.getAttribute('aria-describedby')?.split(/\s+/)).toContain(floorError.id);
  });
});
