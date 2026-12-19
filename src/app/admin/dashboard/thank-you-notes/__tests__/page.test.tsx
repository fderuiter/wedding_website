import type { ProfilerOnRenderCallback } from 'react';
import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react';
import { axe, toHaveNoViolations } from 'jest-axe';
import ThankYouNotesPage from '../page';
import ThankYouNotesClient from '../ThankYouNotesClient';
import { ToastProvider } from '@/components/ui/ToastProvider';
import { substituteThankYouTemplateTokens } from '@/features/registry';

expect.extend(toHaveNoViolations);

const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: mockPush,
  }),
}));

const mockData = {
  success: true,
  items: [
    {
      id: 'c1',
      name: 'Alice Johnson',
      email: 'alice@example.com',
      amount: 150,
      date: new Date().toISOString(),
      thankYouStatus: 'Unsent',
      thankYouSentAt: null,
      thankYouNote: 'Initial draft note',
      registryItem: {
        id: 'r1',
        name: 'Espresso Machine',
        category: 'Kitchen',
      },
    },
    {
      id: 'c2',
      name: 'Bob Smith',
      email: 'bob@example.com',
      amount: 75,
      date: new Date().toISOString(),
      thankYouStatus: 'Sent',
      thankYouSentAt: new Date().toISOString(),
      thankYouNote: 'Sent physical card',
      registryItem: {
        id: 'r2',
        name: 'Cookware Set',
        category: 'Kitchen',
      },
    },
  ],
  metrics: {
    total: 2,
    sent: 1,
    unsent: 1,
    notNeeded: 0,
    thanked: 1,
    completionPercentage: 50,
  },
};

describe('ThankYouNotesPage', () => {
  beforeEach(() => {
    global.fetch = jest.fn().mockImplementation((url: string) => {
      if (url.includes('/api/admin/thank-you-notes/export-labels')) {
        return Promise.resolve(
          new Response('%PDF-1.4 mock', {
            status: 200,
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': 'attachment; filename="thank-you-labels.pdf"',
            },
          })
        );
      }
      if (url.includes('/api/admin/thank-you-notes/export')) {
        return Promise.resolve(
          new Response('Contributor Name,Email\nAlice Johnson,alice@example.com\n', {
            status: 200,
            headers: {
              'Content-Type': 'text/csv',
              'Content-Disposition': 'attachment; filename="thank-you-notes.csv"',
            },
          })
        );
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(mockData),
        });
      }
      return Promise.reject(new Error('Unknown endpoint'));
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('renders title, progress summary metrics, and contributor list', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    expect(screen.getByText('Thank-You Note Manager')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      expect(screen.getByText('Bob Smith')).toBeInTheDocument();
      expect(screen.getByText('Espresso Machine')).toBeInTheDocument();
      expect(screen.getByText('50%')).toBeInTheDocument();
    });

    expect(
      screen.getByRole('table', { name: 'Gift contributors and thank-you notes' })
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Scrollable table' })).not.toBeInTheDocument();
  });

  it('allows filtering by status and searching', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const tablist = screen.getByRole('tablist', { name: 'Filter contributors by thank-you status' });
    expect(tablist).toBeInTheDocument();

    const allTab = screen.getByRole('tab', { name: 'All' });
    const unsentTab = screen.getByRole('tab', { name: 'Unsent' });
    const sentTab = screen.getByRole('tab', { name: 'Sent' });
    const notNeededTab = screen.getByRole('tab', { name: 'Not Needed' });

    expect(allTab).toHaveAttribute('aria-selected', 'true');
    expect(allTab).toHaveAttribute('tabIndex', '0');
    expect(allTab).toHaveAttribute('aria-controls', 'thank-you-notes-panel');
    expect(unsentTab).toHaveAttribute('aria-selected', 'false');
    expect(unsentTab).toHaveAttribute('tabIndex', '-1');
    expect(unsentTab).toHaveAttribute('aria-controls', 'thank-you-notes-panel');
    expect(sentTab).toHaveAttribute('aria-selected', 'false');
    expect(sentTab).toHaveAttribute('tabIndex', '-1');
    expect(notNeededTab).toHaveAttribute('aria-selected', 'false');
    expect(notNeededTab).toHaveAttribute('tabIndex', '-1');

    const tabpanel = screen.getByRole('tabpanel');
    expect(tabpanel).toHaveAttribute('id', 'thank-you-notes-panel');
    expect(tabpanel).toHaveAttribute('aria-labelledby', allTab.getAttribute('id'));

    // Keyboard navigation across filter tabs (ArrowRight, End, Home, ArrowLeft)
    allTab.focus();
    fireEvent.keyDown(allTab, { key: 'ArrowRight' });
    expect(unsentTab).toHaveFocus();
    expect(unsentTab).toHaveAttribute('aria-selected', 'true');
    expect(unsentTab).toHaveAttribute('tabIndex', '0');
    expect(tabpanel).toHaveAttribute('aria-labelledby', unsentTab.getAttribute('id'));

    fireEvent.keyDown(unsentTab, { key: 'End' });
    expect(notNeededTab).toHaveFocus();
    expect(notNeededTab).toHaveAttribute('aria-selected', 'true');
    expect(tabpanel).toHaveAttribute('aria-labelledby', notNeededTab.getAttribute('id'));

    fireEvent.keyDown(notNeededTab, { key: 'ArrowLeft' });
    expect(sentTab).toHaveFocus();
    expect(sentTab).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(sentTab, { key: 'Home' });
    expect(allTab).toHaveFocus();
    expect(allTab).toHaveAttribute('aria-selected', 'true');

    const searchInput = screen.getByPlaceholderText('Search contributor name or gift item...');
    fireEvent.change(searchInput, { target: { value: 'Alice' } });

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('search=Alice'),
        { signal: expect.any(AbortSignal) }
      );
    });

    fireEvent.click(unsentTab);

    expect(allTab).toHaveAttribute('aria-selected', 'false');
    expect(unsentTab).toHaveAttribute('aria-selected', 'true');

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('status=Unsent'),
        { signal: expect.any(AbortSignal) }
      );
    });
  });

  it('supports selecting items for batch update', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const checkbox = screen.getByLabelText('Select contributor Alice Johnson');
    fireEvent.click(checkbox);

    expect(screen.getByText('1 contributor record(s) selected')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Mark Selected as Sent' })).toBeInTheDocument();
  });

  it('triggers fetch-backed blob download when Export CSV button is clicked with active filter options', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const exportBtn = screen.getByRole('button', { name: 'Export CSV' });
    expect(exportBtn).toBeInTheDocument();

    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const appendChildSpy = jest.spyOn(document.body, 'appendChild');
    const removeChildSpy = jest.spyOn(document.body, 'removeChild');

    fireEvent.click(exportBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/thank-you-notes/export')
      );
      expect(appendChildSpy).toHaveBeenCalled();
      expect(removeChildSpy).toHaveBeenCalled();
      expect(screen.getByText('Thank-you notes exported to CSV.')).toBeInTheDocument();
    });

    clickSpy.mockRestore();
    appendChildSpy.mockRestore();
    removeChildSpy.mockRestore();
  });

  it('triggers fetch-backed blob download when Export Address Labels dropdown options are clicked', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const exportDropdownBtn = screen.getByRole('button', { name: /Export Address Labels/i });
    expect(exportDropdownBtn).toBeInTheDocument();

    fireEvent.click(exportDropdownBtn);

    const avery5160Option = screen.getByText('Avery 5160 PDF');
    expect(avery5160Option).toBeInTheDocument();

    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const appendChildSpy = jest.spyOn(document.body, 'appendChild');
    const removeChildSpy = jest.spyOn(document.body, 'removeChild');

    fireEvent.click(avery5160Option);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/thank-you-notes/export-labels?template=avery_5160')
      );
      expect(appendChildSpy).toHaveBeenCalled();
      expect(removeChildSpy).toHaveBeenCalled();
      expect(
        screen.getByText('Mailing labels PDF exported successfully.')
      ).toBeInTheDocument();
    });

    clickSpy.mockRestore();
    appendChildSpy.mockRestore();
    removeChildSpy.mockRestore();
  });

  it('has accessible ARIA attributes and roles for export address labels dropdown', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    expect(trigger).toHaveAttribute('aria-haspopup', 'true');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).not.toHaveAttribute('aria-controls');
    const triggerId = trigger.getAttribute('id');
    expect(triggerId).toBeTruthy();

    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(trigger).toHaveAttribute('aria-controls', 'export-labels-menu');
    const menu = screen.getByRole('menu');
    expect(menu).toBeInTheDocument();
    expect(menu).toHaveAttribute('id', 'export-labels-menu');
    expect(menu).toHaveAttribute('aria-labelledby', triggerId);

    const menuItems = within(menu).getAllByRole('menuitem');
    expect(menuItems).toHaveLength(2);
    expect(menuItems[0]).toHaveTextContent(/Avery 5160 PDF/);
    expect(menuItems[1]).toHaveTextContent(/Avery 5163 PDF/);

    fireEvent.keyDown(menuItems[0], { key: 'Tab' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).not.toHaveAttribute('aria-controls');
  });

  it('closes export address labels dropdown on Escape and returns focus to trigger', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes export address labels dropdown on outside click and returns focus to trigger', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes export address labels dropdown cleanly when clicking the open trigger button', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.mouseDown(trigger);
    fireEvent.mouseUp(trigger);
    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens export address labels dropdown with ArrowDown or ArrowUp on trigger button', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('menu')).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('supports arrow key and Home/End navigation between menu items', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);

    const menu = screen.getByRole('menu');
    const menuItems = within(menu).getAllByRole('menuitem');
    const firstItem = menuItems[0];
    const secondItem = menuItems[1];

    firstItem.focus();
    expect(document.activeElement).toBe(firstItem);

    // ArrowDown moves from first to second
    fireEvent.keyDown(firstItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(secondItem);

    // ArrowDown wraps from second to first
    fireEvent.keyDown(secondItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(firstItem);

    // ArrowUp wraps from first to second
    fireEvent.keyDown(firstItem, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(secondItem);

    // ArrowUp moves from second to first
    fireEvent.keyDown(secondItem, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(firstItem);

    // End key moves to last item
    fireEvent.keyDown(firstItem, { key: 'End' });
    expect(document.activeElement).toBe(secondItem);

    // Home key moves to first item
    fireEvent.keyDown(secondItem, { key: 'Home' });
    expect(document.activeElement).toBe(firstItem);
  });

  it('restores focus to trigger button when an export option is selected', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);

    const averyOption = screen.getByRole('menuitem', { name: /Avery 5160 PDF/i });
    const appendChildSpy = jest.spyOn(document.body, 'appendChild');
    const removeChildSpy = jest.spyOn(document.body, 'removeChild');

    fireEvent.click(averyOption);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);

    appendChildSpy.mockRestore();
    removeChildSpy.mockRestore();
  });

  it('renders pagination controls and triggers page navigation when clicked', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              ...mockData,
              pagination: {
                page: 1,
                pageSize: 1,
                totalItems: 2,
                totalPages: 2,
              },
            }),
        });
      }
      return Promise.reject(new Error('Unknown endpoint'));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Page 1 of 2')).toBeInTheDocument();
    });

    const nextBtn = screen.getByRole('button', { name: 'Next page' });
    expect(nextBtn).toBeEnabled();

    fireEvent.click(nextBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('page=2'),
        { signal: expect.any(AbortSignal) }
      );
    });
  });

  it('renders template dropdown and replaces tokens with contributor details', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const editBtn = screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' });
    fireEvent.click(editBtn);

    const templateSelect = screen.getByLabelText('Select thank-you note template for Alice Johnson');
    expect(templateSelect).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Choose a starter template...' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Physical Gift' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Monetary Contribution' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'General Appreciation' })).toBeInTheDocument();

    const textarea = screen.getByLabelText('Thank-you note message for Alice Johnson');
    // Clear textarea to avoid overwrite prompt
    fireEvent.change(textarea, { target: { value: '' } });

    // Select physical gift template
    fireEvent.change(templateSelect, { target: { value: 'physical-gift' } });

    expect(textarea).toHaveValue(
      'Dear Alice Johnson, thank you so much for the wonderful Espresso Machine! We are so grateful for your thoughtfulness and love.'
    );
  });

  it('populates monetary contribution template with formatted amount and item name', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const editBtn = screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' });
    fireEvent.click(editBtn);

    const textarea = screen.getByLabelText('Thank-you note message for Alice Johnson');
    fireEvent.change(textarea, { target: { value: '' } });

    const templateSelect = screen.getByLabelText('Select thank-you note template for Alice Johnson');
    fireEvent.change(templateSelect, { target: { value: 'monetary-contribution' } });

    expect(textarea).toHaveValue(
      'Dear Alice Johnson, thank you so much for your generous gift of $150.00 towards our Espresso Machine! Your support means the world to us.'
    );
  });

  it('falls back to "wedding gift" when registry item name is missing', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              ...mockData,
              items: [
                {
                  id: 'c3',
                  name: 'Charlie Davis',
                  email: 'charlie@example.com',
                  amount: 50,
                  date: new Date().toISOString(),
                  thankYouStatus: 'Unsent',
                  thankYouSentAt: null,
                  thankYouNote: null,
                  registryItem: null,
                },
              ],
            }),
        });
      }
      return Promise.reject(new Error('Unknown endpoint'));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Charlie Davis')).toBeInTheDocument();
    });

    const editBtn = screen.getByRole('button', { name: 'Edit thank-you note for Charlie Davis' });
    fireEvent.click(editBtn);

    const templateSelect = screen.getByLabelText('Select thank-you note template for Charlie Davis');
    fireEvent.change(templateSelect, { target: { value: 'general-appreciation' } });

    const textarea = screen.getByLabelText('Thank-you note message for Charlie Davis');
    expect(textarea).toHaveValue(
      'Dear Charlie Davis, thank you so much for celebrating with us and for your generous wedding gift! We are so blessed to have you in our lives.'
    );
  });

  it('prompts confirmation when replacing note with existing text, respecting cancel and confirm', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const editBtn = screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' });
    fireEvent.click(editBtn);

    const textarea = screen.getByLabelText('Thank-you note message for Alice Johnson');
    // Alice Johnson already has 'Initial draft note'
    expect(textarea).toHaveValue('Initial draft note');

    const templateSelect = screen.getByLabelText('Select thank-you note template for Alice Johnson');

    // Trigger template selection with existing note text
    fireEvent.change(templateSelect, { target: { value: 'physical-gift' } });

    // Confirmation dialog should appear
    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Replacing the note with a template will overwrite your existing text. Are you sure you want to proceed?'
        )
      ).toBeInTheDocument();
    });

    // Click Cancel in dialog
    const cancelConfirmBtn = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' });
    fireEvent.click(cancelConfirmBtn);

    // Note should remain unchanged
    expect(textarea).toHaveValue('Initial draft note');

    // Now trigger again and click Confirm
    fireEvent.change(templateSelect, { target: { value: 'physical-gift' } });

    await waitFor(() => {
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    });

    const confirmBtn = within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmBtn);

    // Note should now be replaced with substituted template
    await waitFor(() => {
      expect(textarea).toHaveValue(
        'Dear Alice Johnson, thank you so much for the wonderful Espresso Machine! We are so grateful for your thoughtfulness and love.'
      );
    });
  });

  it('substituteThankYouTemplateTokens handles custom tokens, whitespace, and defaults', () => {
    const res1 = substituteThankYouTemplateTokens('Hi {{guestName}}, thanks for {{giftName}} ({{amount}})!', {
      guestName: 'Jane',
      giftName: 'Blender',
      amount: 100,
    });
    expect(res1).toBe('Hi Jane, thanks for Blender ($100.00)!');

    const res2 = substituteThankYouTemplateTokens('Hi {{ guestName }}, thanks for {{ giftName }} ({{ amount }})!', {
      guestName: null,
      giftName: null,
      amount: null,
    });
    expect(res2).toBe('Hi Friend, thanks for wedding gift ($0.00)!');
  });

  it('renders status metric card labels with semantic status text tokens without opacity slashing and passes axe audit', async () => {
    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const totalLabel = screen.getByText('Total Contributions');
    expect(totalLabel.className).toContain('var(--color-muted-text');
    expect(totalLabel.className).not.toMatch(/\/80/);

    const unsentLabel = screen.getByText('Pending / Unsent');
    expect(unsentLabel.className).toContain('var(--color-status-warning-text');
    expect(unsentLabel.className).not.toMatch(/\/80/);

    const sentLabel = screen.getByText('Thank-You Sent');
    expect(sentLabel.className).toContain('var(--color-status-success-text');
    expect(sentLabel.className).not.toMatch(/\/80/);

    const notNeededLabels = screen.getAllByText('Not Needed');
    const notNeededLabel = notNeededLabels.find((el) => el.className.includes('text-xs'))!;
    expect(notNeededLabel).toBeDefined();
    expect(notNeededLabel.className).toContain('var(--color-status-info-text');
    expect(notNeededLabel.className).not.toMatch(/\/80/);

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('displays submitted retailer order number, carrier, and tracking number alongside gift items and passes axe', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        items: [
          {
            id: 'contrib-order-1',
            name: 'Taylor Shipper',
            email: 'taylor@example.com',
            amount: 180,
            date: '2026-06-05T12:00:00.000Z',
            thankYouStatus: 'Unsent',
            retailerOrderNumber: 'WS-998877',
            carrier: 'FedEx',
            trackingNumber: '771234567890',
            registryItem: {
              id: 'item-1',
              name: 'Dutch Oven',
              category: 'Kitchen',
            },
          },
        ],
        metrics: {
          total: 1,
          sent: 0,
          unsent: 1,
          notNeeded: 0,
          thanked: 0,
          completionPercentage: 0,
        },
        pagination: {
          page: 1,
          pageSize: 50,
          totalItems: 1,
          totalPages: 1,
        },
      }),
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Taylor Shipper')).toBeInTheDocument();
    });

    const trackingSummary = screen.getByTestId('order-tracking-summary-contrib-order-1');
    expect(trackingSummary).toHaveTextContent('WS-998877');
    expect(trackingSummary).toHaveTextContent('FedEx • 771234567890');

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('displays contributor lifecycle badges and handles Confirm, Polite Reminder, and Void actions without deleting history', async () => {
    const lifecycleItems = [
      {
        id: 'c-reserved',
        name: 'Jordan Reserved',
        email: 'jordan@example.com',
        amount: 120,
        refundedAmount: 0,
        status: 'RESERVED',
        date: '2026-06-05T12:00:00.000Z',
        thankYouStatus: 'Unsent',
        registryItem: { id: 'r1', name: 'Stand Mixer', category: 'Kitchen' },
      },
      {
        id: 'c-confirmed',
        name: 'Sam Confirmed',
        email: 'sam@example.com',
        amount: 200,
        refundedAmount: 40,
        status: 'CONFIRMED',
        date: '2026-06-06T12:00:00.000Z',
        thankYouStatus: 'Sent',
        registryItem: { id: 'r2', name: 'Honeymoon Fund', category: 'Travel' },
      },
      {
        id: 'c-cancelled',
        name: 'Morgan Cancelled',
        email: 'morgan@example.com',
        amount: 80,
        refundedAmount: 0,
        status: 'CANCELLED',
        date: '2026-06-07T12:00:00.000Z',
        thankYouStatus: 'Not Needed',
        registryItem: { id: 'r3', name: 'Linen Set', category: 'Home' },
      },
    ];

    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            items: lifecycleItems,
            metrics: {
              total: 3,
              sent: 1,
              unsent: 1,
              notNeeded: 1,
              thanked: 2,
              completionPercentage: 67,
            },
            pagination: {
              page: 1,
              pageSize: 50,
              totalItems: 3,
              totalPages: 1,
            },
          }),
        });
      }
      if (url.startsWith('/api/admin/contributors/') && options?.method === 'POST') {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: { action: JSON.parse(String(options.body)).action },
          }),
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Jordan Reserved')).toBeInTheDocument();
    });

    expect(screen.getByText('Reserved')).toBeInTheDocument();
    expect(screen.getByText('Confirmed')).toBeInTheDocument();
    expect(screen.getByText('Partial Refund (-$40.00)')).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();

    // Cancelled contributor does not expose Void button, preserving history safely
    expect(
      screen.queryByRole('button', { name: 'Void contribution from Morgan Cancelled' })
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Send polite reminder to Jordan Reserved' }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-reserved/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'remind' }),
        })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Confirm contribution from Jordan Reserved' }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-reserved/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'confirm' }),
        })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Void contribution from Sam Confirmed' }));
    const confirmDialogBtn = await screen.findByRole('button', { name: 'Confirm' });
    fireEvent.click(confirmDialogBtn);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/contributors/c-confirmed/action',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ action: 'void' }),
        })
      );
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('routes Back to Registry to /admin/dashboard/registry, records offline gifts, and links household addresses', async () => {
    mockPush.mockClear();
    const invitations = [
      {
        id: 'inv-clara',
        code: 'CLARA2026',
        guestName: 'Aunt Clara',
        householdName: 'Clara & Bob Household',
        addressLine1: '742 Evergreen Terrace',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62704',
      },
    ];

    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.startsWith('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: invitations } }),
        });
      }
      if (url.startsWith('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: { items: [{ id: 'r1', name: 'Espresso Machine', category: 'Kitchen' }] },
          }),
        });
      }
      if (url === '/api/admin/thank-you-notes' && options?.method === 'POST') {
        const body = JSON.parse(String(options.body));
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            item: {
              id: 'c-offline-new',
              name: body.name,
              amount: body.amount,
              date: new Date().toISOString(),
              thankYouStatus: 'Unsent',
              invitationCodeId: body.invitationCodeId,
              invitationCode: invitations[0],
            },
          }),
        });
      }
      if (url === '/api/admin/thank-you-notes/c1' && options?.method === 'PATCH') {
        const body = JSON.parse(String(options.body));
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...mockData.items[0],
            invitationCodeId: body.invitationCodeId,
            invitationCode: invitations[0],
          }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    // 1. Back to Registry navigates directly to /admin/dashboard/registry
    fireEvent.click(screen.getByRole('button', { name: 'Back to Registry' }));
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/registry');

    // 2. Record Offline Gift form submission
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
    const householdSelect = await screen.findByLabelText('Household Mailing Address (Optional)');
    await waitFor(() => {
      expect(within(householdSelect).getByText(/Clara & Bob Household/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('Contributor Name'), {
      target: { value: 'Aunt Clara' },
    });
    fireEvent.change(screen.getByLabelText('Gift Value ($)'), {
      target: { value: '250' },
    });
    fireEvent.change(householdSelect, {
      target: { value: 'inv-clara' },
    });
    fireEvent.change(screen.getByLabelText('Gift Description / Card Message (Optional)'), {
      target: { value: 'Wedding check in card box' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Offline Gift' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/thank-you-notes',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"invitationCodeId":"inv-clara"'),
        })
      );
    });

    // 3. Link household address on an existing unlinked contributor
    fireEvent.click(screen.getByRole('button', { name: 'Link Address for Alice Johnson' }));
    const rowHouseholdSelect = await screen.findByLabelText('Household address for Alice Johnson');
    fireEvent.change(rowHouseholdSelect, { target: { value: 'inv-clara' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/thank-you-notes/c1',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"invitationCodeId":"inv-clara"'),
        })
      );
    });

    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it('supports searching and linking/unlinking a guest household and editing contributor postal address with zero axe violations', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              items: [
                {
                  id: 'inv-house-99',
                  code: 'JOHNSON99',
                  guestName: 'Alice & Mark Johnson',
                  addressLine1: '900 Garden Way',
                  city: 'Austin',
                  state: 'TX',
                  zipCode: '78704',
                  country: 'USA',
                },
              ],
            },
          }),
        });
      }
      if (url.startsWith('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: [] } }),
        });
      }
      if (url.endsWith('/api/admin/thank-you-notes/c1') && options?.method === 'PATCH') {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));

    const householdInput = screen.getByLabelText('Search guest household for Alice Johnson');
    fireEvent.change(householdInput, { target: { value: 'Johnson' } });

    const optionButton = await screen.findByRole('button', { name: /Alice & Mark Johnson/i });
    fireEvent.click(optionButton);

    // Selecting household prefills blank contributor postal fields
    expect(screen.getByLabelText('Address Line 1 for Alice Johnson')).toHaveValue('900 Garden Way');
    expect(screen.getByLabelText('City for Alice Johnson')).toHaveValue('Austin');

    // Override street address and enable sync to guest household
    fireEvent.change(screen.getByLabelText('Address Line 1 for Alice Johnson'), {
      target: { value: '905 Updated Way' },
    });
    fireEvent.click(screen.getByLabelText('Sync address to linked guest household'));

    const editResults = await axe(container);
    expect(editResults).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/thank-you-notes/c1',
        expect.objectContaining({
          method: 'PATCH',
          body: expect.stringContaining('"invitationCodeId":"inv-house-99"'),
        })
      );
    });

    const patchCall = (global.fetch as jest.Mock).mock.calls.find(
      (call) => call[0] === '/api/admin/thank-you-notes/c1' && call[1]?.method === 'PATCH'
    );
    const parsedPatch = JSON.parse(patchCall[1].body);
    expect(parsedPatch).toMatchObject({
      invitationCodeId: 'inv-house-99',
      addressLine1: '905 Updated Way',
      city: 'Austin',
      state: 'TX',
      zipCode: '78704',
      country: 'USA',
      syncAddressToGuest: true,
    });
  });

  it('opens Compose Thank-You Email modal, previews, sends test email, dispatches final email, and passes axe', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.endsWith('/api/admin/thank-you-notes/c1/send-email') && options?.method === 'POST') {
        const body = JSON.parse(String(options.body));
        if (body.mode === 'preview') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              data: {
                mode: 'preview',
                to: 'alice@example.com',
                testRecipient: 'couple@wedding.test',
                subject: body.subject || 'Thank you!',
                textBody: 'Dear Alice Johnson, thank you so much for the wonderful Espresso Machine!',
                htmlBody: '<p>Dear Alice Johnson, thank you so much for the wonderful Espresso Machine!</p>',
              },
            }),
          });
        }
        if (body.mode === 'test') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              mode: 'test',
              to: 'couple@wedding.test',
              subject: '[TEST] Thank you!',
              textBody: 'Dear Alice Johnson, thank you!',
              htmlBody: '<p>Dear Alice Johnson, thank you!</p>',
            }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            mode: 'send',
            to: 'alice@example.com',
            subject: body.subject || 'Thank you!',
            textBody: body.body,
            htmlBody: `<p>${body.body}</p>`,
          }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    expect(
      await axe(container, { rules: { 'label-content-name-mismatch': { enabled: true } } })
    ).toHaveNoViolations();

    fireEvent.click(screen.getByRole('button', { name: 'Send Email for Alice Johnson' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/Compose Thank-You Email — Alice Johnson/)).toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText('Starter Template'), {
      target: { value: 'physical-gift' },
    });
    expect(within(dialog).getByLabelText('Message Body')).toHaveValue(
      'Dear Alice Johnson, thank you so much for the wonderful Espresso Machine! We are so grateful for your thoughtfulness and love.'
    );

    // Preview Email
    fireEvent.click(within(dialog).getByRole('button', { name: 'Preview Email' }));
    expect(await within(dialog).findByTestId('thank-you-email-preview')).toBeInTheDocument();

    const axeModalResults = await axe(container);
    expect(axeModalResults).toHaveNoViolations();

    // Send Test Email
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Test Email' }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/thank-you-notes/c1/send-email',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"mode":"test"'),
        })
      );
      expect(within(dialog).getByRole('button', { name: 'Send Thank-You Email' })).not.toBeDisabled();
    });

    // Send Thank-You Email
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send Thank-You Email' }));
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        '/api/admin/thank-you-notes/c1/send-email',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"mode":"send"'),
        })
      );
    });
  });

  it('renders accessible error alert with calibrated contrast and zero axe violations when loading fails', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: false,
          status: 500,
          json: () => Promise.resolve({ error: 'Database unavailable' }),
        });
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert).toHaveTextContent(/Failed to fetch thank-you notes/i);
    expect(errorAlert).toHaveClass('text-red-700', 'dark:text-red-400');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('prefixes NEXT_PUBLIC_BASE_PATH when searching guest households under a subpath deployment', async () => {
    const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    try {
      (global.fetch as jest.Mock).mockImplementation((url: string) => {
        if (url.startsWith('/wedding_website/demo/api/admin/invitation-codes/catalog')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: {
                items: [
                  {
                    id: 'inv-subpath-1',
                    code: 'SUB2026',
                    guestName: 'Taylor Household',
                    householdName: 'The Taylors',
                    addressLine1: '100 Subpath Way',
                    city: 'Chicago',
                    state: 'IL',
                    zipCode: '60601',
                    country: 'USA',
                  },
                ],
              },
            }),
          });
        }
        if (url.startsWith('/wedding_website/demo/api/registry/items')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: [] } }),
          });
        }
        if (url.includes('/api/admin/thank-you-notes')) {
          return Promise.resolve({
            ok: true,
            json: async () => mockData,
          });
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      });

      render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(
        screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' })
      );
      fireEvent.change(
        screen.getByLabelText('Search guest household for Alice Johnson'),
        { target: { value: 'Taylor' } }
      );

      expect(await screen.findByRole('button', { name: /Taylor Household/i })).toBeInTheDocument();
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/wedding_website/demo/api/admin/invitation-codes/catalog?'),
        { signal: expect.any(AbortSignal) }
      );
    } finally {
      process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath;
    }
  });

  it('defaults Skip unaddressed labels to checked, toggles Confirmed gifts only lifecycle filter, submits inline offline gift mailing addresses, and merges matched address-collection households', async () => {
    let catalogItems = [
      {
        id: 'inv-jenkins',
        code: 'JENKINS26',
        guestName: 'Sarah Jenkins',
        householdName: 'The Jenkins Family',
        email: 'sarah@example.com',
        partyTags: ['Bride'],
      },
      {
        id: 'addr-jenkins',
        code: 'ADDR9001',
        guestName: 'Sarah Jenkins',
        email: 'sarah@example.com',
        addressLine1: '742 Evergreen Terrace',
        city: 'Springfield',
        state: 'IL',
        zipCode: '62704',
        country: 'USA',
        partyTags: ['address-collection'],
      },
    ];

    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: catalogItems } }),
        });
      }
      if (url.includes('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: { items: [{ id: 'r1', name: 'Espresso Machine', category: 'Kitchen' }] },
          }),
        });
      }
      if (url.includes('/api/admin/invitation-codes/merge') && options?.method === 'POST') {
        catalogItems = [
          {
            ...catalogItems[0],
            addressLine1: '742 Evergreen Terrace',
            city: 'Springfield',
            state: 'IL',
            zipCode: '62704',
            country: 'USA',
          } as (typeof catalogItems)[number],
        ];
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: catalogItems[0] }),
        });
      }
      if (url.endsWith('/api/admin/thank-you-notes') && options?.method === 'POST') {
        const body = JSON.parse(String(options.body));
        return Promise.resolve({
          ok: true,
          status: 201,
          json: async () => ({
            success: true,
            item: {
              id: 'c-offline-inline',
              name: body.name,
              amount: body.amount,
              date: new Date().toISOString(),
              thankYouStatus: 'Unsent',
              addressLine1: body.addressLine1,
              city: body.city,
              state: body.state,
              zipCode: body.zipCode,
              country: body.country,
            },
          }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    // 1. Skip unaddressed labels is checked by default
    const skipCheckbox = screen.getByLabelText('Skip unaddressed labels') as HTMLInputElement;
    expect(skipCheckbox.checked).toBe(true);

    // 2. Invitation catalog is eagerly loaded on mount, so matched address-collection banner renders immediately and merges cleanly
    const banner = await screen.findByTestId('matched-households-banner');
    expect(banner).toHaveTextContent('1 guest address submission matched invited households');
    fireEvent.click(
      within(banner).getByRole('button', { name: /Review & Merge into Households/i })
    );

    const mergeDialog = await screen.findByRole('dialog');
    expect(await axe(mergeDialog)).toHaveNoViolations();
    fireEvent.click(within(mergeDialog).getByTestId('thank-you-merge-match-addr-jenkins'));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/invitation-codes/merge'),
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            primaryId: 'inv-jenkins',
            secondaryIds: ['addr-jenkins'],
          }),
        })
      );
    });

    // 3. Confirmed gifts only switch toggles lifecycle filter and forwards contributorStatus
    const confirmedSwitch = screen.getByRole('switch', { name: 'Confirmed gifts only' });
    expect(confirmedSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(confirmedSwitch);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('contributorStatus=ALL'),
        { signal: expect.any(AbortSignal) }
      );
    });

    const lifecycleSelect = await screen.findByLabelText('Filter by gift lifecycle status');
    fireEvent.change(lifecycleSelect, { target: { value: 'RESERVED' } });
    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('contributorStatus=RESERVED'),
        { signal: expect.any(AbortSignal) }
      );
    });

    // 4. Record Offline Gift submits inline mailing address without requiring household selection
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
    fireEvent.change(await screen.findByLabelText('Contributor Name'), {
      target: { value: 'Uncle George' },
    });
    fireEvent.change(screen.getByLabelText('Gift Value ($)'), {
      target: { value: '200' },
    });
    fireEvent.change(screen.getByLabelText('Address Line 1'), {
      target: { value: '550 Madison Ave' },
    });
    fireEvent.change(screen.getByLabelText('City'), {
      target: { value: 'New York' },
    });
    fireEvent.change(screen.getByLabelText('State'), {
      target: { value: 'NY' },
    });
    fireEvent.change(screen.getByLabelText('ZIP Code'), {
      target: { value: '10022' },
    });
    fireEvent.change(screen.getByLabelText('Country'), {
      target: { value: 'USA' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save Offline Gift' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/thank-you-notes'),
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('"addressLine1":"550 Madison Ave"'),
        })
      );
    });

    expect(await axe(container)).toHaveNoViolations();
  });

  it('renders address label export menu items with focus-visible ring and forced-colors outline classes without focus:outline-none', async () => {
    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
    fireEvent.click(trigger);

    const avery5160 = screen.getByRole('menuitem', { name: /Avery 5160 PDF/i });
    const avery5163 = screen.getByRole('menuitem', { name: /Avery 5163 PDF/i });

    for (const item of [avery5160, avery5163]) {
      expect(item).not.toHaveClass('focus:outline-none');
      expect(item).toHaveClass(
        'focus-visible:outline-none',
        'focus-visible:ring-2',
        'focus-visible:ring-inset',
        'focus-visible:ring-[var(--color-focus-ring,var(--color-primary,#B91C1C))]',
        'focus-visible:forced-colors:outline',
        'focus-visible:forced-colors:outline-2',
        'focus-visible:forced-colors:-outline-offset-2'
      );
    }
  });

  it('exposes polite role="status" on loading and zero-result filter states and passes jest-axe', async () => {
    let resolvePending: (_value: unknown) => void = () => {};
    (global.fetch as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolvePending = resolve;
        })
    );

    const { container } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    const loadingStatus = screen.getByRole('status');
    expect(loadingStatus).toHaveTextContent('Loading contributor records...');
    expect(loadingStatus).toHaveAttribute('aria-live', 'polite');
    expect(loadingStatus).toHaveAttribute('aria-atomic', 'true');
    expect(loadingStatus).not.toHaveClass('sr-only');
    expect(await axe(container)).toHaveNoViolations();

    resolvePending({
      ok: true,
      json: () =>
        Promise.resolve({
          success: true,
          items: [],
          metrics: {
            total: 0,
            sent: 0,
            unsent: 0,
            notNeeded: 0,
            thanked: 0,
            completionPercentage: 0,
          },
        }),
    });

    await waitFor(() => {
      expect(
        screen.getByText('No contributor records found matching your current filter criteria.')
      ).toBeInTheDocument();
    });

    const emptyStatus = screen.getByRole('status');
    expect(emptyStatus).toHaveTextContent(
      'No contributor records found matching your current filter criteria.'
    );
    expect(emptyStatus).toHaveAttribute('aria-live', 'polite');
    expect(emptyStatus).toHaveAttribute('aria-atomic', 'true');
    expect(emptyStatus).not.toHaveClass('sr-only');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('debounces main search by 250ms and aborts stale in-flight requests on rapid typing', async () => {
    jest.useFakeTimers();
    try {
      const searchSignals: AbortSignal[] = [];
      let rejectFirstSearch: ((reason?: unknown) => void) | null = null;
      let resolveSecondSearch: ((value: unknown) => void) | null = null;

      (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
        if (url.includes('/api/admin/thank-you-notes')) {
          if (url.includes('search=Alice')) {
            if (options?.signal) {
              searchSignals.push(options.signal);
            }
            return new Promise((_resolve, reject) => {
              rejectFirstSearch = reject;
            });
          }
          if (url.includes('search=Bob')) {
            if (options?.signal) {
              searchSignals.push(options.signal);
            }
            return new Promise((resolve) => {
              resolveSecondSearch = resolve;
            });
          }
          return Promise.resolve({
            ok: true,
            json: async () => mockData,
          });
        }
        return Promise.reject(new Error(`Unknown endpoint: ${url}`));
      });

      render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      const searchInput = screen.getByPlaceholderText('Search contributor name or gift item...');

      // Type 5 keystrokes rapidly within the 250ms debounce window
      for (const partial of ['A', 'Al', 'Ali', 'Alic', 'Alice']) {
        fireEvent.change(searchInput, { target: { value: partial } });
      }

      act(() => {
        jest.advanceTimersByTime(249);
      });

      const searchCallsBeforeDebounce = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        String(url).includes('search=')
      );
      expect(searchCallsBeforeDebounce).toHaveLength(0);

      // Crossing 250ms fires exactly 1 request instead of 5
      act(() => {
        jest.advanceTimersByTime(1);
      });

      await waitFor(() => {
        const searchCallsAfterDebounce = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
          String(url).includes('search=')
        );
        expect(searchCallsAfterDebounce).toHaveLength(1);
        expect(searchCallsAfterDebounce[0][0]).toContain('search=Alice');
        expect(searchCallsAfterDebounce[0][1]).toEqual({ signal: expect.any(AbortSignal) });
      });

      expect(searchSignals[0]?.aborted).toBe(false);

      // Type a new query while "Alice" is still in flight
      fireEvent.change(searchInput, { target: { value: 'Bob' } });
      act(() => {
        jest.advanceTimersByTime(250);
      });

      await waitFor(() => {
        expect(searchSignals).toHaveLength(2);
      });

      // The superseded "Alice" request is aborted
      expect(searchSignals[0]?.aborted).toBe(true);
      expect(searchSignals[1]?.aborted).toBe(false);

      // Rejecting the aborted request must not show an error alert or clear loading state
      await act(async () => {
        rejectFirstSearch?.(new DOMException('The operation was aborted.', 'AbortError'));
        await Promise.resolve();
      });

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Loading contributor records...');

      // Resolving the active "Bob" request renders the updated list
      await act(async () => {
        resolveSecondSearch?.({
          ok: true,
          json: async () => ({
            ...mockData,
            items: [mockData.items[1]],
          }),
        });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByText('Bob Smith')).toBeInTheDocument();
        expect(screen.queryByText('Alice Johnson')).not.toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('debounces household search by 250ms, aborts superseded requests, ignores out-of-order responses, and clears immediately on blank input', async () => {
    jest.useFakeTimers();
    try {
      const householdSignals: AbortSignal[] = [];
      let resolveStaleRequest: ((value: unknown) => void) | null = null;
      let resolveFreshRequest: ((value: unknown) => void) | null = null;

      (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
        if (url.includes('/api/admin/invitation-codes/catalog?limit=500')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: [] } }),
          });
        }
        if (url.includes('/api/admin/invitation-codes/catalog?search=')) {
          if (options?.signal) {
            householdSignals.push(options.signal);
          }
          if (url.includes('search=Tay&')) {
            return new Promise((resolve) => {
              resolveStaleRequest = resolve;
            });
          }
          if (url.includes('search=Taylor&')) {
            return new Promise((resolve) => {
              resolveFreshRequest = resolve;
            });
          }
        }
        if (url.includes('/api/registry/items')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: [] } }),
          });
        }
        if (url.includes('/api/admin/thank-you-notes')) {
          return Promise.resolve({
            ok: true,
            json: async () => mockData,
          });
        }
        return Promise.reject(new Error(`Unknown endpoint: ${url}`));
      });

      render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));
      const householdInput = screen.getByLabelText('Search guest household for Alice Johnson');

      // Rapid keystrokes fire 0 requests before 250ms
      for (const partial of ['T', 'Ta', 'Tay']) {
        fireEvent.change(householdInput, { target: { value: partial } });
      }

      act(() => {
        jest.advanceTimersByTime(249);
      });

      const householdCallsBeforeDebounce = (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        String(url).includes('/api/admin/invitation-codes/catalog?search=')
      );
      expect(householdCallsBeforeDebounce).toHaveLength(0);

      // Crossing 250ms fires 1 request for "Tay"
      act(() => {
        jest.advanceTimersByTime(1);
      });

      await waitFor(() => {
        expect(householdSignals).toHaveLength(1);
      });
      expect(householdSignals[0]?.aborted).toBe(false);

      // Type "Taylor" before "Tay" resolves -> aborts "Tay" and schedules "Taylor"
      fireEvent.change(householdInput, { target: { value: 'Taylor' } });
      expect(householdSignals[0]?.aborted).toBe(true);

      act(() => {
        jest.advanceTimersByTime(250);
      });

      await waitFor(() => {
        expect(householdSignals).toHaveLength(2);
      });
      expect(householdSignals[1]?.aborted).toBe(false);

      // Newer "Taylor" response resolves first
      await act(async () => {
        resolveFreshRequest?.({
          ok: true,
          json: async () => ({
            data: {
              items: [
                {
                  id: 'inv-taylor',
                  code: 'TAYLOR26',
                  guestName: 'Taylor Household',
                },
              ],
            },
          }),
        });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Taylor Household/i })).toBeInTheDocument();
      });

      // Stale "Tay" response resolves out of order afterwards and must NOT overwrite newer results
      await act(async () => {
        resolveStaleRequest?.({
          ok: true,
          json: async () => ({
            data: {
              items: [
                {
                  id: 'inv-stale',
                  code: 'STALE26',
                  guestName: 'Stale Tay Household',
                },
              ],
            },
          }),
        });
        await Promise.resolve();
      });

      expect(screen.getByRole('button', { name: /Taylor Household/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Stale Tay Household/i })).not.toBeInTheDocument();

      // Clearing the input clears results immediately without waiting for the debounce timer
      fireEvent.change(householdInput, { target: { value: '' } });
      expect(screen.queryByRole('button', { name: /Taylor Household/i })).not.toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('fetches the 500-row invitation catalog eagerly on mount and deduplicates catalog fetches across repeated linking workflows', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/invitation-codes/catalog?limit=500')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              items: [
                {
                  id: 'inv-1',
                  code: 'CLARA26',
                  guestName: 'Aunt Clara',
                  householdName: 'Clara Household',
                  partyTags: ['Bride'],
                },
              ],
            },
          }),
        });
      }
      if (url.includes('/api/registry/items')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: [] } }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    const getCatalogCalls = () =>
      (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        String(url).includes('/api/admin/invitation-codes/catalog?limit=500')
      );
    const getRegistryCalls = () =>
      (global.fetch as jest.Mock).mock.calls.filter(([url]) =>
        String(url).includes('/api/registry/items')
      );

    // 1 eager catalog fetch on mount (with AbortSignal), 0 registry fetches until offline form opens
    await waitFor(() => {
      expect(getCatalogCalls()).toHaveLength(1);
    });
    expect(getCatalogCalls()[0][1]).toEqual({ signal: expect.any(AbortSignal) });
    expect(getRegistryCalls()).toHaveLength(0);

    // Opening linking workflows deduplicates the catalog fetch and triggers 0 registry fetches
    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));
    expect(getCatalogCalls()).toHaveLength(1);
    expect(getRegistryCalls()).toHaveLength(0);

    // Cancel and open edit on another row -> still 1 catalog fetch and 0 registry fetches
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Bob Smith' }));
    expect(getCatalogCalls()).toHaveLength(1);
    expect(getRegistryCalls()).toHaveLength(0);

    // Opening offline gift form triggers 1 lookup-mode registry fetch while reusing catalog
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));

    await screen.findByLabelText('Contributor Name');
    expect(getCatalogCalls()).toHaveLength(1);
    await waitFor(() => {
      expect(getRegistryCalls()).toHaveLength(1);
    });
    expect(String(getRegistryCalls()[0][0])).toMatch(
      /\/api\/registry\/items\?limit=500&mode=lookup$/
    );
  });

  it('resets registry lookup guard on non-OK or network errors so reopening the offline gift form retries', async () => {
    let registryAttempt = 0;

    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: [] } }),
        });
      }
      if (url.includes('/api/registry/items')) {
        registryAttempt += 1;
        if (registryAttempt === 1) {
          return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
        }
        if (registryAttempt === 2) {
          return Promise.reject(new Error('Network failure'));
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            success: true,
            data: {
              items: [{ id: 'reg-retry-1', name: 'Stand Mixer', category: 'Kitchen' }],
            },
          }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    // Attempt 1: non-OK response
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
    await waitFor(() => {
      expect(registryAttempt).toBe(1);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Attempt 2: network error
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
    await waitFor(() => {
      expect(registryAttempt).toBe(2);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    // Attempt 3: succeeds and populates registry select options
    fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
    await waitFor(() => {
      expect(registryAttempt).toBe(3);
    });
    expect(await screen.findByRole('option', { name: 'Stand Mixer (Kitchen)' })).toBeInTheDocument();
  });

  it('prevents unaffected row re-renders across 50 rows during search typing, offline gift typing, email composer typing, inline row editing, and single-row checkbox toggles', async () => {
    jest.useFakeTimers();
    try {
      const fiftyItems = Array.from({ length: 50 }, (_, index) => ({
        id: `c-${index}`,
        name: `Contributor ${index}`,
        email: `contributor${index}@example.com`,
        amount: 100 + index,
        date: '2026-06-05T12:00:00.000Z',
        thankYouStatus: index % 2 === 0 ? 'Unsent' : 'Sent',
        thankYouSentAt: index % 2 === 0 ? null : '2026-06-10T12:00:00.000Z',
        thankYouNote: `Draft note ${index}`,
        addressLine1: `${100 + index} Main St`,
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        registryItem: {
          id: `r-${index}`,
          name: `Gift Item ${index}`,
          category: 'Kitchen',
        },
      }));

      const catalogInvitations = Array.from({ length: 10 }, (_, index) => ({
        id: `inv-${index}`,
        code: `CODE${index}`,
        guestName: `Household Guest ${index}`,
        householdName: `Household ${index}`,
        addressLine1: `${200 + index} Oak Ave`,
        city: 'Austin',
        state: 'TX',
        zipCode: '78702',
      }));

      const householdAbortSignals: AbortSignal[] = [];

      (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
        if (url.includes('/api/admin/invitation-codes/catalog?search=')) {
          if (options?.signal) {
            householdAbortSignals.push(options.signal);
          }
          return new Promise(() => {});
        }
        if (url.includes('/api/admin/invitation-codes/catalog?limit=500')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: catalogInvitations } }),
          });
        }
        if (url.includes('/api/registry/items')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              data: { items: [{ id: 'r-0', name: 'Gift Item 0', category: 'Kitchen' }] },
            }),
          });
        }
        if (url.includes('/api/admin/thank-you-notes')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              items: fiftyItems,
              metrics: {
                total: 50,
                sent: 25,
                unsent: 25,
                notNeeded: 0,
                thanked: 25,
                completionPercentage: 50,
              },
              pagination: {
                page: 1,
                pageSize: 50,
                totalItems: 50,
                totalPages: 1,
              },
            }),
          });
        }
        return Promise.reject(new Error(`Unknown endpoint: ${url}`));
      });

      const renderedIds: string[] = [];
      const handleProfilerRender: ProfilerOnRenderCallback = (id) => {
        renderedIds.push(id);
      };

      render(
        <ToastProvider>
          <ThankYouNotesClient onProfilerRender={handleProfilerRender} />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Contributor 0')).toBeInTheDocument();
        expect(screen.getByText('Contributor 49')).toBeInTheDocument();
      });

      // Confirm initial mount profiled all 50 rows
      const initialRowRenders = renderedIds.filter((id) => id.startsWith('thank-you-row-'));
      expect(initialRowRenders.length).toBeGreaterThanOrEqual(50);

      // 1. Search typing (within debounce window) -> 0 row renders
      renderedIds.length = 0;
      const searchInput = screen.getByPlaceholderText('Search contributor name or gift item...');
      for (const partial of ['C', 'Co', 'Con', 'Cont']) {
        fireEvent.change(searchInput, { target: { value: partial } });
      }
      expect(renderedIds).toEqual([]);

      // Reset search back to empty before debounce fires so no refetch occurs
      fireEvent.change(searchInput, { target: { value: '' } });
      expect(renderedIds).toEqual([]);

      // 2. Offline gift form opening & typing -> 0 row renders
      renderedIds.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Record Offline Gift' }));
      await waitFor(() => {
        expect(screen.getByLabelText('Contributor Name')).toBeInTheDocument();
      });
      fireEvent.change(screen.getByLabelText('Contributor Name'), {
        target: { value: 'Uncle Bob' },
      });
      fireEvent.change(screen.getByLabelText('Gift Value ($)'), {
        target: { value: '150' },
      });
      fireEvent.change(screen.getByLabelText('Address Line 1'), {
        target: { value: '123 Maple Rd' },
      });
      fireEvent.change(screen.getByLabelText('Thank-You Note Draft (Optional)'), {
        target: { value: 'Thank you so much!' },
      });
      expect(renderedIds).toEqual([]);

      // Close offline gift form
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(renderedIds).toEqual([]);

      // 3. Email composer opening & typing -> 0 row renders; switching composerItem resets draft
      renderedIds.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Send Email for Contributor 0' }));
      const dialog0 = await screen.findByRole('dialog');
      fireEvent.change(within(dialog0).getByLabelText('Recipient Email'), {
        target: { value: 'custom0@example.com' },
      });
      fireEvent.change(within(dialog0).getByLabelText('Email Subject'), {
        target: { value: 'Custom Subject 0' },
      });
      fireEvent.change(within(dialog0).getByLabelText('Message Body'), {
        target: { value: 'Custom Body 0' },
      });
      expect(renderedIds).toEqual([]);

      fireEvent.click(within(dialog0).getByRole('button', { name: 'Cancel' }));
      const discardEmailDialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(discardEmailDialog).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Send Email for Contributor 1' }));
      const dialog1 = await screen.findByRole('dialog');
      expect(within(dialog1).getByLabelText('Recipient Email')).toHaveValue(
        'contributor1@example.com'
      );
      expect(within(dialog1).getByLabelText('Email Subject')).toHaveValue(
        'Thank you for your generous gift!'
      );
      expect(within(dialog1).getByLabelText('Message Body')).toHaveValue('Draft note 1');
      expect(renderedIds).toEqual([]);

      fireEvent.click(within(dialog1).getByRole('button', { name: 'Cancel' }));

      // 4. Inline row editing on row 0 -> 0 unaffected row renders (rows 1..49)
      renderedIds.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Contributor 0' }));
      await waitFor(() => {
        expect(screen.getByLabelText('Thank-you note message for Contributor 0')).toBeInTheDocument();
      });
      fireEvent.change(screen.getByLabelText('Thank-you note message for Contributor 0'), {
        target: { value: 'Updated draft note 0' },
      });
      fireEvent.change(screen.getByLabelText('Address Line 1 for Contributor 0'), {
        target: { value: '999 Updated St' },
      });
      fireEvent.change(screen.getByLabelText('Search guest household for Contributor 0'), {
        target: { value: 'Household' },
      });
      act(() => {
        jest.advanceTimersByTime(250);
      });

      const unaffectedDuringEdit = renderedIds.filter((id) => id !== 'thank-you-row-c-0');
      expect(unaffectedDuringEdit).toEqual([]);
      expect(renderedIds.filter((id) => id === 'thank-you-row-c-0').length).toBeGreaterThanOrEqual(
        1
      );
      expect(householdAbortSignals).toHaveLength(1);
      expect(householdAbortSignals[0]?.aborted).toBe(false);

      // Switching edit to row 1 prompts discard confirmation; confirming aborts row 0's active household search and does not re-render rows 2..49
      renderedIds.length = 0;
      fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Contributor 1' }));
      const discardRowDialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(discardRowDialog).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => {
        expect(householdAbortSignals[0]?.aborted).toBe(true);
      });
      const unaffectedDuringSwitch = renderedIds.filter(
        (id) => id !== 'thank-you-row-c-0' && id !== 'thank-you-row-c-1'
      );
      expect(unaffectedDuringSwitch).toEqual([]);

      // Cancel row 1 edit
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      // 5. Single-row checkbox toggle -> only row 0 renders, 0 unaffected row renders
      renderedIds.length = 0;
      fireEvent.click(screen.getByLabelText('Select contributor Contributor 0'));
      expect(renderedIds).toEqual(['thank-you-row-c-0']);

      renderedIds.length = 0;
      fireEvent.click(screen.getByLabelText('Select contributor Contributor 0'));
      expect(renderedIds).toEqual(['thank-you-row-c-0']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('aborts in-flight eager invitation catalog request on unmount', async () => {
    let catalogSignal: AbortSignal | undefined;

    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        catalogSignal = options?.signal ?? undefined;
        return new Promise(() => {});
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const { unmount } = render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(catalogSignal).toBeDefined();
    });
    expect(catalogSignal?.aborted).toBe(false);

    unmount();
    expect(catalogSignal?.aborted).toBe(true);
  });

  it('warns before Avery PDF export when skipUnaddressedLabels is checked and unmerged address matches exist', async () => {
    const matchedCatalog = [
      {
        id: 'inv-chen',
        code: 'CHEN2026',
        guestName: 'David Chen',
        householdName: 'The Chen Family',
        email: 'david@example.com',
        partyTags: ['Groom'],
      },
      {
        id: 'addr-chen',
        code: 'ADDR1001',
        guestName: 'David Chen',
        email: 'david@example.com',
        addressLine1: '100 Main St',
        city: 'Austin',
        state: 'TX',
        zipCode: '78701',
        partyTags: ['address-collection'],
      },
      {
        id: 'inv-rivera',
        code: 'RIVERA26',
        guestName: 'Elena Rivera',
        householdName: 'Elena Rivera',
        email: 'elena@example.com',
        partyTags: ['Bride'],
      },
      {
        id: 'addr-rivera',
        code: 'ADDR1002',
        guestName: 'Elena Rivera',
        email: 'elena@example.com',
        addressLine1: '200 Oak Ave',
        city: 'Austin',
        state: 'TX',
        zipCode: '78702',
        partyTags: ['address-collection'],
      },
    ];

    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: matchedCatalog } }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes/export-labels')) {
        return Promise.resolve(
          new Response('%PDF-1.4 mock', {
            status: 200,
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': 'attachment; filename="thank-you-labels.pdf"',
            },
          })
        );
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => mockData,
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    try {
      render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      // Banner renders on initial mount without opening an editor
      const banner = await screen.findByTestId('matched-households-banner');
      expect(banner).toHaveTextContent('2 guest address submissions matched invited households');

      const trigger = screen.getByRole('button', { name: /Export Address Labels/i });
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: /Avery 5160 PDF/i }));

      // Confirmation warning appears stating unmerged count
      const warningDialog = await screen.findByRole('alertdialog');
      expect(warningDialog).toHaveTextContent(
        /2 matched guest address submissions have not been merged/i
      );

      // Cancel aborts PDF download
      fireEvent.click(within(warningDialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(global.fetch).not.toHaveBeenCalledWith(
        expect.stringContaining('/api/admin/thank-you-notes/export-labels')
      );

      // Trigger again (Avery 5163) and Confirm proceeds with PDF download
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: /Avery 5163 PDF/i }));
      const confirmDialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Confirm' }));

      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining('/api/admin/thank-you-notes/export-labels?template=avery_5163')
        );
      });

      // Unchecking "Skip unaddressed labels" exports without prompting
      fireEvent.click(screen.getByLabelText('Skip unaddressed labels'));
      fireEvent.click(trigger);
      fireEvent.click(screen.getByRole('menuitem', { name: /Avery 5160 PDF/i }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          expect.stringContaining(
            '/api/admin/thank-you-notes/export-labels?template=avery_5160&skipUnaddressed=false'
          )
        );
      });
    } finally {
      clickSpy.mockRestore();
    }
  });

  it('guards dirty ThankYouRowEditor drafts across Cancel, row switch, status tabs, lifecycle toggle, search input, and pagination', async () => {
    (global.fetch as jest.Mock).mockImplementation((url: string) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: [] } }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...mockData,
            pagination: {
              page: 1,
              pageSize: 2,
              totalItems: 4,
              totalPages: 2,
            },
          }),
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    // Open Alice Johnson editor and make it dirty
    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));
    const noteTextarea = screen.getByLabelText('Thank-you note message for Alice Johnson');
    fireEvent.change(noteTextarea, { target: { value: 'Unsaved heartfelt draft' } });

    // 1. Clicking Cancel prompts; cancelling keeps editor mounted and draft intact
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    let alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    // 2. Switching to Bob Smith prompts; cancelling preserves Alice's draft
    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Bob Smith' }));
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    // 3. Clicking status tab prompts; cancelling preserves draft and stays on All
    fireEvent.click(screen.getByRole('tab', { name: 'Sent' }));
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    // 4. Toggling Confirmed gifts only switch prompts; cancelling preserves draft
    fireEvent.click(screen.getByRole('switch', { name: 'Confirmed gifts only' }));
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByRole('switch', { name: 'Confirmed gifts only' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    // 5. Typing in main search prompts before debounced reload; cancelling preserves draft & search value
    const searchInput = screen.getByPlaceholderText('Search contributor name or gift item...');
    fireEvent.change(searchInput, { target: { value: 'Bob' } });
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(searchInput).toHaveValue('');
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    // 6. Clicking pagination Next prompts; cancelling preserves draft; confirming discards and navigates
    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Thank-you note message for Alice Johnson')).toHaveValue(
      'Unsaved heartfelt draft'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
    alertDialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(alertDialog).getByRole('button', { name: 'Confirm' }));

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('page=2'),
        { signal: expect.any(AbortSignal) }
      );
    });
    expect(
      screen.queryByLabelText('Thank-you note message for Alice Johnson')
    ).not.toBeInTheDocument();
  });

  it('guards dirty drafts in ThankYouEmailComposerModal on Escape, backdrop, and Cancel, and prefixes send-email with NEXT_PUBLIC_BASE_PATH', async () => {
    const prevBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    try {
      (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
        if (url.includes('/api/admin/invitation-codes/catalog')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: [] } }),
          });
        }
        if (
          url === '/wedding_website/demo/api/admin/thank-you-notes/c1/send-email' &&
          options?.method === 'POST'
        ) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              success: true,
              data: {
                mode: 'send',
                to: 'alice@example.com',
              },
            }),
          });
        }
        if (url.includes('/api/admin/thank-you-notes')) {
          return Promise.resolve({
            ok: true,
            json: async () => mockData,
          });
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      });

      render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Send Email for Alice Johnson' }));
      const dialog = await screen.findByRole('dialog');

      // Make email subject dirty
      fireEvent.change(within(dialog).getByLabelText('Email Subject'), {
        target: { value: 'Custom Subject Line' },
      });

      // 1. Pressing Escape prompts dirty-close confirmation; cancelling keeps modal open
      fireEvent.keyDown(document, { key: 'Escape' });
      let confirmDialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(within(screen.getByRole('dialog')).getByLabelText('Email Subject')).toHaveValue(
        'Custom Subject Line'
      );

      // 2. Clicking Cancel button invokes Dialog dirty-close guard; cancelling preserves draft
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
      confirmDialog = await screen.findByRole('alertdialog');
      fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => {
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      });
      expect(within(screen.getByRole('dialog')).getByLabelText('Email Subject')).toHaveValue(
        'Custom Subject Line'
      );

      // 3. Sending email calls withBasePath URL and closes cleanly without dirty prompt
      fireEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Send Thank-You Email' })
      );
      await waitFor(() => {
        expect(global.fetch).toHaveBeenCalledWith(
          '/wedding_website/demo/api/admin/thank-you-notes/c1/send-email',
          expect.objectContaining({ method: 'POST' })
        );
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    } finally {
      if (prevBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = prevBasePath;
      }
    }
  });

  it('hands off keyboard focus deterministically between ThankYouContributorRow and ThankYouRowEditor on Link Address, Edit, Cancel, and Save', async () => {
    let aliceAddressLine1: string | null = null;

    (global.fetch as jest.Mock).mockImplementation((url: string, options?: RequestInit) => {
      if (url.includes('/api/admin/invitation-codes/catalog')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true, data: { items: [] } }),
        });
      }
      if (url.endsWith('/api/admin/thank-you-notes/c1') && options?.method === 'PATCH') {
        const parsed = JSON.parse(String(options.body));
        aliceAddressLine1 = parsed.addressLine1 ?? null;
        return Promise.resolve({
          ok: true,
          json: async () => ({ success: true }),
        });
      }
      if (url.includes('/api/admin/thank-you-notes')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ...mockData,
            items: [
              {
                ...mockData.items[0],
                addressLine1: aliceAddressLine1,
              },
              mockData.items[1],
            ],
          }),
        });
      }
      return Promise.reject(new Error(`Unknown endpoint: ${url}`));
    });

    render(
      <ToastProvider>
        <ThankYouNotesPage />
      </ToastProvider>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
    });

    // 1. Link Address focuses #edit-household-c1, Cancel restores focus to Link Address button
    fireEvent.click(screen.getByRole('button', { name: 'Link Address for Alice Johnson' }));
    const householdSelect = screen.getByLabelText('Household address for Alice Johnson');
    expect(householdSelect).toHaveAttribute('id', 'edit-household-c1');
    expect(document.activeElement).toBe(householdSelect);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Link Address for Alice Johnson' })
    );

    // 2. Edit focuses note textarea, Cancel restores focus to Edit button
    fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));
    const noteTextarea = screen.getByLabelText('Thank-you note message for Alice Johnson');
    expect(document.activeElement).toBe(noteTextarea);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' })
    );

    // 3. Link Address -> add street address -> Save -> Link Address button disappears, focus falls back to Edit button (never document.body)
    fireEvent.click(screen.getByRole('button', { name: 'Link Address for Alice Johnson' }));
    fireEvent.change(screen.getByLabelText('Address Line 1 for Alice Johnson'), {
      target: { value: '123 Maple St' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(screen.getByTestId('resolved-address-c1')).toHaveTextContent('123 Maple St');
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' })
      );
    });
  });

  it('announces household search loading, match counts, and visible zero-match empty state via a permanently mounted LiveStatusRegion with zero axe violations', async () => {
    jest.useFakeTimers();
    try {
      (global.fetch as jest.Mock).mockImplementation((url: string) => {
        if (url.includes('/api/admin/invitation-codes/catalog?search=Chen')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: {
                items: [
                  { id: 'inv-1', code: 'CHEN1', guestName: 'David Chen' },
                  { id: 'inv-2', code: 'CHEN2', guestName: 'Maya Chen' },
                ],
              },
            }),
          });
        }
        if (url.includes('/api/admin/invitation-codes/catalog?search=Chne')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              data: {
                items: [],
              },
            }),
          });
        }
        if (url.includes('/api/admin/invitation-codes/catalog')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ success: true, data: { items: [] } }),
          });
        }
        if (url.includes('/api/admin/thank-you-notes')) {
          return Promise.resolve({
            ok: true,
            json: async () => mockData,
          });
        }
        return Promise.reject(new Error(`Unknown endpoint: ${url}`));
      });

      const { container } = render(
        <ToastProvider>
          <ThankYouNotesPage />
        </ToastProvider>
      );

      await waitFor(() => {
        expect(screen.getByText('Alice Johnson')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: 'Edit thank-you note for Alice Johnson' }));

      // LiveStatusRegion is permanently mounted before any search query is entered
      const liveRegion = screen.getByTestId('household-search-status-c1');
      expect(liveRegion).toHaveAttribute('role', 'status');
      expect(liveRegion).toHaveAttribute('aria-live', 'polite');
      expect(liveRegion).toHaveAttribute('aria-atomic', 'true');
      expect(liveRegion).toHaveClass('sr-only');
      expect(liveRegion).toHaveTextContent('');

      // Typing shows visible "Searching households..." in the mounted live region
      const searchInput = screen.getByLabelText('Search guest household for Alice Johnson');
      fireEvent.change(searchInput, { target: { value: 'Chen' } });
      expect(liveRegion).toHaveTextContent('Searching households...');
      expect(liveRegion).not.toHaveClass('sr-only');

      // Resolving with 2 matches announces "2 matching households found"
      await act(async () => {
        jest.advanceTimersByTime(250);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent('2 matching households found');
      });
      expect(liveRegion).toHaveClass('sr-only');

      // Resolving with 0 matches visibly shows "No matching households found"
      fireEvent.change(searchInput, { target: { value: 'Chne' } });
      expect(liveRegion).toHaveTextContent('Searching households...');
      await act(async () => {
        jest.advanceTimersByTime(250);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(liveRegion).toHaveTextContent('No matching households found');
      });
      expect(liveRegion).not.toHaveClass('sr-only');

      jest.useRealTimers();
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      jest.useRealTimers();
    }
  });
});
