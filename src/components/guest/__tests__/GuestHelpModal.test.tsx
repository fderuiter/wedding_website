import fs from 'node:fs';
import path from 'node:path';
import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe } from 'jest-axe';
import { tokenizeSafeLinks } from '@/utils/linkifyText';

jest.mock('@/utils/linkifyText', () => {
  const actual = jest.requireActual('@/utils/linkifyText');
  return {
    ...actual,
    tokenizeSafeLinks: jest.fn(actual.tokenizeSafeLinks),
  };
});
import {
  GuestHelpProvider,
  GuestHelpTrigger,
  getSafeHostEmailLink,
  getSafeHostPhoneLink,
  resolveHelpCategoryForPath,
  useGuestHelp,
  type GuestHelpCategory,
  type GuestHelpConfig,
  type GuestHelpProviderProps,
  type GuestHelpTriggerProps,
} from '../GuestHelpModal';

async function renderOpenHelpDialog(
  config?: GuestHelpConfig | null,
  initialCategory: GuestHelpCategory = 'passcode'
) {
  const buildTree = (
    nextConfig?: GuestHelpConfig | null,
    nextCategory: GuestHelpCategory = initialCategory
  ) => (
    <GuestHelpProvider config={nextConfig}>
      <GuestHelpTrigger defaultCategory={nextCategory} label="Open Guest Help" />
    </GuestHelpProvider>
  );

  const utils = render(buildTree(config, initialCategory));
  fireEvent.click(screen.getByRole('button', { name: /Open Guest Help/i }));
  await screen.findByRole('dialog');

  return {
    container: utils.container,
    rerenderConfig: (
      nextConfig?: GuestHelpConfig | null,
      nextCategory: GuestHelpCategory = initialCategory
    ) => {
      utils.rerender(buildTree(nextConfig, nextCategory));
      if (nextCategory !== initialCategory) {
        fireEvent.click(screen.getByRole('button', { name: /Open Guest Help/i }));
      }
    },
  };
}

describe('GuestHelpModal sanitization helpers', () => {
  it('strips HTML tags, angle brackets, URI schemes, and control characters from config strings rendered in the dialog', async () => {
    await renderOpenHelpDialog({
      partner1Name: '  <script>alert("xss")</script>Alex\r\n  ',
      partner2Name: 'Taylor <img src=x onerror=alert(1)>',
      faqs: [
        {
          id: 'faq-sanitize',
          question: 'javascript:alert(1)',
          answer: 'Plain answer',
          isVisible: true,
        },
      ],
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog.innerHTML).not.toContain('<script>');
    expect(dialog.innerHTML).not.toContain('<img');
    expect(within(dialog).getByText(/alert\("xss"\)Alex & Taylor's celebration/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Wedding Q&A/i }));
    expect(within(dialog).getByText('alert(1)')).toBeInTheDocument();
  });

  it('iteratively strips nested HTML tags and angle brackets from config strings without leaving partial tag remnants', async () => {
    await renderOpenHelpDialog({
      partner1Name: '<scr<script>ipt>Alex',
      partner2Name: '<<script>alert(1)</script>Taylor',
      faqs: [
        {
          id: 'faq-nested-sanitize',
          question: '<sc<script>ript>java<b>script:Need help?</script>',
          answer: 'Plain answer',
          isVisible: true,
        },
      ],
    });

    const dialog = screen.getByRole('dialog');
    expect(dialog.innerHTML).not.toContain('<script');
    expect(within(dialog).getByText(/Alex & alert\(1\)Taylor's celebration/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Wedding Q&A/i }));
    expect(within(dialog).getByText('Need help?')).toBeInTheDocument();
  });

  it('validates and builds safe mailto links while rejecting XSS payloads', () => {
    const valid = getSafeHostEmailLink('  hosts@example.com  ');
    expect(valid).toEqual({
      email: 'hosts@example.com',
      href: 'mailto:hosts@example.com?subject=Wedding%20Guest%20Question',
    });

    expect(getSafeHostEmailLink('javascript:alert(1)')).toBeNull();
    expect(getSafeHostEmailLink('bad"onclick="alert(1)@example.com')).toBeNull();
    expect(getSafeHostEmailLink('<script>@example.com')).toBeNull();
    expect(getSafeHostEmailLink('')).toBeNull();
  });

  it('validates and builds safe tel links while rejecting unsafe strings', () => {
    const valid = getSafeHostPhoneLink('+1 (555) 234-5678');
    expect(valid).toEqual({
      displayPhone: '+1 (555) 234-5678',
      href: 'tel:+15552345678',
    });

    expect(getSafeHostPhoneLink('javascript:alert(1)')).toBeNull();
    expect(getSafeHostPhoneLink('123')).toBeNull();
    expect(getSafeHostPhoneLink('<svg onload=alert(1)>5551234567')).toBeNull();
  });

  it('resolves contextual help categories from route pathnames', () => {
    const categories: GuestHelpCategory[] = [
      resolveHelpCategoryForPath('/guest'),
      resolveHelpCategoryForPath('/guest/collect'),
      resolveHelpCategoryForPath('/registry'),
      resolveHelpCategoryForPath('/'),
      resolveHelpCategoryForPath(undefined),
    ];
    expect(categories).toEqual(['passcode', 'passcode', 'registry', 'dietary', 'passcode']);
  });
});

describe('GuestHelpModal component & WAI-ARIA compliance', () => {
  const sampleConfig: GuestHelpConfig = {
    partner1Name: 'Alex',
    partner2Name: 'Taylor',
    contactEmail: 'couple@example.com',
    twilioFromNumber: '+1 (555) 867-5309',
  };

  it('opens on trigger click, moves focus to first interactive element, traps Tab focus, and returns focus on Escape', async () => {
    const providerProps: GuestHelpProviderProps = {
      config: sampleConfig,
      pathname: '/guest',
      children: null,
    };
    const triggerProps: GuestHelpTriggerProps = {
      label: 'Need Help?',
      defaultCategory: 'passcode',
    };

    render(
      <GuestHelpProvider {...providerProps}>
        <GuestHelpTrigger {...triggerProps} />
      </GuestHelpProvider>
    );

    const trigger = screen.getByRole('button', { name: /Need Help\?/i });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);

    const dialog = await screen.findByRole('dialog', { name: /Guest Help & Support/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');

    // Focus moves immediately to the first interactive element inside the dialog
    const closeIconBtn = within(dialog).getByRole('button', { name: /Close guest help/i });
    expect(document.activeElement).toBe(closeIconBtn);

    // Verify Shift+Tab from first focusable wraps to last focusable button
    const footerCloseBtn = within(dialog).getByRole('button', { name: /^Close$/i });
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(footerCloseBtn);

    // Verify forward Tab from last focusable wraps back to first focusable
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: false });
    expect(document.activeElement).toBe(closeIconBtn);

    // Pressing Escape closes the modal and returns focus to the initiating trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('renders passcode, dietary, and registry tabs with keyboard roving navigation', async () => {
    await renderOpenHelpDialog(sampleConfig, 'passcode');

    const passcodeTab = screen.getByRole('tab', { name: /Invitation Code/i });
    const dietaryTab = screen.getByRole('tab', { name: /RSVP & Dietary/i });
    const registryTab = screen.getByRole('tab', { name: /Registry & Gifts/i });

    expect(passcodeTab).toHaveAttribute('aria-selected', 'true');
    expect(passcodeTab).toHaveAttribute('tabindex', '0');
    expect(dietaryTab).toHaveAttribute('tabindex', '-1');

    // Passcode guidance covers physical envelopes and digital announcements
    expect(screen.getByText(/Physical envelopes & paper mailers/i)).toBeInTheDocument();
    expect(screen.getByText(/Digital announcements & emails/i)).toBeInTheDocument();

    // ArrowRight moves to RSVP & Dietary tab
    fireEvent.keyDown(passcodeTab, { key: 'ArrowRight' });
    expect(dietaryTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(dietaryTab);
    expect(screen.getByText(/Event RSVPs & Severe Allergy Notes/i)).toBeInTheDocument();
    expect(screen.getByText(/Dietary Requirements \/ Notes/i)).toBeInTheDocument();

    // End moves to Registry & Gifts tab
    fireEvent.keyDown(dietaryTab, { key: 'End' });
    expect(registryTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(registryTab);
    expect(screen.getByText(/Wedding Registry & Gift Questions/i)).toBeInTheDocument();

    // Home returns to Invitation Code tab
    fireEvent.keyDown(registryTab, { key: 'Home' });
    expect(passcodeTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(passcodeTab);
  });

  it('renders host email and telephone links from configuration and fallback when absent', async () => {
    const { rerenderConfig } = await renderOpenHelpDialog(sampleConfig);

    const emailLink = screen.getByRole('link', { name: /couple@example\.com/i });
    expect(emailLink).toHaveAttribute(
      'href',
      'mailto:couple@example.com?subject=Wedding%20Guest%20Question'
    );

    const phoneLink = screen.getByRole('link', { name: /\+1 \(555\) 867-5309/i });
    expect(phoneLink).toHaveAttribute('href', 'tel:+15558675309');

    rerenderConfig({});
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(
      screen.getByText(/contact the couple directly using the email address or phone number/i)
    ).toBeInTheDocument();
  });

  it('sanitizes malicious configuration strings and supports programmatic useGuestHelp hook', async () => {
    function CustomConsumer() {
      const { openHelp } = useGuestHelp();
      return (
        <button type="button" onClick={() => openHelp('dietary')}>
          Open Dietary Help
        </button>
      );
    }

    render(
      <GuestHelpProvider
        config={{
          partner1Name: '<img src=x onerror=alert(1)>Jordan',
          partner2Name: '<script>evil()</script>Casey',
          contactEmail: 'javascript:alert(1)',
          twilioFromNumber: 'javascript:alert(2)',
        }}
      >
        <CustomConsumer />
      </GuestHelpProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Open Dietary Help/i }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.innerHTML).not.toContain('<script>');
    expect(dialog.innerHTML).not.toContain('<img');
    expect(within(dialog).getByText(/Jordan & evil\(\)Casey's celebration/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
  });

  it('passes automated jest-axe WCAG 2.1 AA accessibility checks across tabs', async () => {
    const { container } = await renderOpenHelpDialog(sampleConfig);

    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('tab', { name: /RSVP & Dietary/i }));
    expect(await axe(container)).toHaveNoViolations();

    fireEvent.click(screen.getByRole('tab', { name: /Registry & Gifts/i }));
    expect(await axe(container)).toHaveNoViolations();
  });

  it('displays the formatted active RSVP deadline while open and shows closed guidance linking to host contacts once RSVPs close', async () => {
    const { container, rerenderConfig } = await renderOpenHelpDialog(
      {
        ...sampleConfig,
        rsvpOpen: true,
        isRsvpOpen: true,
        rsvpDeadlineDate: '2026-08-15',
        timezone: 'America/Chicago',
      },
      'dietary'
    );

    expect(screen.getByText(/RSVP deadline & updating responses/i)).toBeInTheDocument();
    expect(
      screen.getByText(/August 15, 2026 \(midnight in Central Time \(CT\)\)/i)
    ).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerenderConfig(
      {
        ...sampleConfig,
        rsvpOpen: false,
        isRsvpOpen: false,
        rsvpClosedMessage: '<script>xss()</script>RSVPs are now closed — reach out to us directly!',
        timezone: 'America/Chicago',
      },
      'dietary'
    );

    expect(
      screen.getByText(/Online RSVPs Are Closed — Host Contact Guidance/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/xss\(\)RSVPs are now closed — reach out to us directly!/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Need to update a closed RSVP\? Contact the hosts/i)
    ).toBeInTheDocument();

    const jumpLink = screen.getByRole('link', { name: /Contact the hosts below/i });
    expect(jumpLink.getAttribute('href')).toMatch(/^#help-contacts-/);
    expect(screen.getByRole('link', { name: /couple@example\.com/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /\+1 \(555\) 867-5309/i })).toBeInTheDocument();

    expect(await axe(container)).toHaveNoViolations();
  });

  it('explains companion full names, structured entrée menus, custom prompts, and severe allergies in both open and closed RSVP states', async () => {
    const { rerenderConfig } = await renderOpenHelpDialog(
      { ...sampleConfig, rsvpOpen: true, isRsvpOpen: true },
      'dietary'
    );

    // Open RSVP state guidance
    expect(screen.getByText(/Companion full names & entrée menus/i)).toBeInTheDocument();
    expect(screen.getByText(/Kids Meal option for each guest/i)).toBeInTheDocument();
    expect(screen.getByText(/Custom RSVP prompts & updating responses/i)).toBeInTheDocument();
    expect(screen.getByText(/Allergy & cross-contamination notes/i)).toBeInTheDocument();

    // Closed RSVP state guidance
    rerenderConfig(
      { ...sampleConfig, rsvpOpen: false, isRsvpOpen: false },
      'dietary'
    );

    expect(screen.getByText(/plus-one companion full names/i)).toBeInTheDocument();
    expect(screen.getByText(/structured entrée or Kids Meal selections/i)).toBeInTheDocument();
    expect(screen.getByText(/custom prompt answers/i)).toBeInTheDocument();
    expect(
      screen.getByText(/severe allergy and cross-contamination updates/i)
    ).toBeInTheDocument();
  });

  it('propagates live RSVP closed config overrides from GuestHelpTrigger to GuestHelpProvider', async () => {
    render(
      <GuestHelpProvider
        pathname="/guest"
        config={{ ...sampleConfig, rsvpOpen: true, isRsvpOpen: true }}
      >
        <GuestHelpTrigger
          defaultCategory="dietary"
          label="Host Contact Details & Help"
          config={{
            rsvpOpen: false,
            isRsvpOpen: false,
            rsvpClosedMessage: 'Online RSVPs closed at midnight.',
            timezone: 'America/Chicago',
          }}
        />
      </GuestHelpProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Host Contact Details & Help/i }));

    expect(await screen.findByTestId('help-modal-rsvp-closed')).toBeInTheDocument();
    expect(screen.getByText('Online RSVPs closed at midnight.')).toBeInTheDocument();
  });

  it('hides Wedding Q&A tab when no visible FAQs exist and renders it with sanitized links, roving tab order, and zero axe violations when couple FAQs exist', async () => {
    const { container, rerenderConfig } = await renderOpenHelpDialog({ ...sampleConfig, faqs: [] });

    expect(screen.queryByRole('tab', { name: /Wedding Q&A/i })).not.toBeInTheDocument();

    const coupleFaqs = [
      {
        id: 'couple-faq-1',
        question: 'Where should we book hotel rooms?',
        answer:
          'Reserve via https://hotels.example.com/block, browse [Local Guide](/things-to-do), email concierge@example.com, or call +1 (555) 333-4444. <script>alert(1)</script> [Bad](javascript:alert(2))',
        category: 'Travel',
        isVisible: true,
      },
      {
        id: 'couple-faq-hidden',
        question: 'Draft hidden question?',
        answer: 'Should not render when hidden.',
        category: 'General',
        isVisible: false,
      },
    ];

    rerenderConfig({ ...sampleConfig, faqs: coupleFaqs }, 'registry');

    const registryTab = screen.getByRole('tab', { name: /Registry & Gifts/i });
    const faqTab = screen.getByRole('tab', { name: /Wedding Q&A/i });
    expect(faqTab).toBeInTheDocument();

    // ArrowRight from Registry & Gifts moves focus and selection to Wedding Q&A
    fireEvent.keyDown(registryTab, { key: 'ArrowRight' });
    expect(faqTab).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(faqTab);

    expect(screen.getByText('Where should we book hotel rooms?')).toBeInTheDocument();
    expect(screen.queryByText('Draft hidden question?')).not.toBeInTheDocument();

    const hotelLink = screen.getByRole('link', { name: 'https://hotels.example.com/block' });
    expect(hotelLink).toHaveAttribute('href', 'https://hotels.example.com/block');
    expect(hotelLink).toHaveAttribute('target', '_blank');
    expect(hotelLink).toHaveAttribute('rel', 'noopener noreferrer');

    const guideLink = screen.getByRole('link', { name: 'Local Guide' });
    expect(guideLink).toHaveAttribute('href', '/things-to-do');

    const mailLink = screen.getByRole('link', { name: 'concierge@example.com' });
    expect(mailLink).toHaveAttribute('href', 'mailto:concierge@example.com');

    const phoneLink = screen.getByRole('link', { name: '+1 (555) 333-4444' });
    expect(phoneLink).toHaveAttribute('href', 'tel:+15553334444');

    expect(container.innerHTML).not.toContain('<script>');
    expect(container.innerHTML).not.toContain('javascript:');

    expect(await axe(container)).toHaveNoViolations();
  });

  it('preserves global couple FAQs in GuestHelpProvider when GuestHelpTrigger supplies page config without faqs', async () => {
    render(
      <GuestHelpProvider
        pathname="/guest"
        config={{
          ...sampleConfig,
          faqs: [
            {
              id: 'global-faq-1',
              question: 'Are children invited?',
              answer: 'Please refer to the named guests on your household invitation.',
              category: 'Guests',
              isVisible: true,
            },
          ],
        }}
      >
        <GuestHelpTrigger
          defaultCategory="passcode"
          label="Need Passcode Help?"
          config={{
            rsvpOpen: true,
            isRsvpOpen: true,
          }}
        />
      </GuestHelpProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Need Passcode Help\?/i }));
    const faqTab = await screen.findByRole('tab', { name: /Wedding Q&A/i });
    fireEvent.click(faqTab);
    expect(screen.getByText('Are children invited?')).toBeInTheDocument();
  });

  it('renders self-service sign-in link recovery on the Invitation Code tab when isMessagingActive is true and hides it when false', async () => {
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        message:
          "If your details match an invited household with saved contact information, we've sent a personal one-click sign-in link.",
      }),
    }) as unknown as typeof fetch;

    try {
      const { container, rerenderConfig } = await renderOpenHelpDialog(
        { ...sampleConfig, isMessagingActive: false },
        'passcode'
      );

      expect(screen.queryByTestId('guest-signin-link-recovery')).not.toBeInTheDocument();

      rerenderConfig({ ...sampleConfig, isMessagingActive: true }, 'passcode');

      expect(
        screen.getByRole('heading', { level: 4, name: /Email or Text Me My Sign-In Link/i })
      ).toBeInTheDocument();

      // Verify single scroll surface inside Dialog [data-scroll-region] with zero nested overflow-y-auto panes
      const dialog = screen.getByRole('dialog');
      const scrollRegions = dialog.querySelectorAll('[data-scroll-region]');
      expect(scrollRegions).toHaveLength(1);
      const nestedOverflowY = Array.from(
        scrollRegions[0].querySelectorAll<HTMLElement>('*')
      ).filter((el) => el.classList.contains('overflow-y-auto'));
      expect(nestedOverflowY).toHaveLength(0);

      expect(await axe(container)).toHaveNoViolations();

      // Default mode is Email Address (type="email", autoComplete="email")
      const emailInput = screen.getByLabelText('Email Address');
      expect(emailInput).toHaveAttribute('type', 'email');
      expect(emailInput).toHaveAttribute('autocomplete', 'email');

      // Switch to Full Guest Name mode (type="text", autoComplete="name")
      fireEvent.click(screen.getByRole('button', { name: 'Full Guest Name' }));
      const nameInput = screen.getByLabelText('Full Guest Name');
      expect(nameInput).toHaveAttribute('type', 'text');
      expect(nameInput).toHaveAttribute('autocomplete', 'name');

      fireEvent.change(nameInput, {
        target: { value: 'Alex Taylor' },
      });
      const sendBtn = screen.getByRole('button', { name: /Send Sign-In Link/i });
      sendBtn.focus();
      fireEvent.click(sendBtn);

      expect(await screen.findByTestId('guest-recovery-confirmation')).toHaveTextContent(
        /personal one-click sign-in link/i
      );
      const resetBtn = screen.getByRole('button', { name: /Try another email or guest name/i });
      expect(document.activeElement).toBe(resetBtn);
      expect(await axe(container)).toHaveNoViolations();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('skips FAQ link tokenization and network requests while closed, and parses each FAQ in a single pass when opened', async () => {
    const tokenizeMock = jest.mocked(tokenizeSafeLinks);
    tokenizeMock.mockClear();
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={queryClient}>
          <GuestHelpProvider
            pathname="/guest"
            config={{
              ...sampleConfig,
              faqs: [
                {
                  id: 'lazy-faq-1',
                  question: 'Where is parking?',
                  answer: 'Valet is at the main gate.',
                  category: 'Logistics',
                  isVisible: true,
                  displayOrder: 0,
                },
                {
                  id: 'lazy-faq-2',
                  question: 'What is the dress code?',
                  answer: 'Cocktail attire.',
                  category: 'Attire',
                  isVisible: true,
                  displayOrder: 1,
                },
              ],
            }}
          >
            <GuestHelpTrigger label="Open Help" defaultCategory="passcode" />
          </GuestHelpProvider>
        </QueryClientProvider>
      );

      // Closed modal executes zero FAQ parsing and zero network calls
      expect(tokenizeMock).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();

      // Opening modal parses each FAQ item exactly once (single pass)
      fireEvent.click(screen.getByRole('button', { name: /Open Help/i }));
      await screen.findByRole('dialog');
      expect(tokenizeMock).toHaveBeenCalledTimes(2);
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('fetches GET /api/faqs on demand once when opened without inline FAQs and reuses the React Query cache across re-opens', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [
          {
            id: 'api-faq-1',
            question: 'Is there a shuttle from the hotel?',
            answer: 'Yes, shuttles depart every 20 minutes.',
            category: 'Travel',
            isVisible: true,
            displayOrder: 0,
          },
        ],
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={queryClient}>
          <GuestHelpProvider pathname="/registry" config={sampleConfig}>
            <GuestHelpTrigger label="Open Help" defaultCategory="registry" />
          </GuestHelpProvider>
        </QueryClientProvider>
      );

      // Closed modal makes zero requests
      expect(fetchMock).not.toHaveBeenCalled();

      // First open triggers a single GET /api/faqs request
      fireEvent.click(screen.getByRole('button', { name: /Open Help/i }));
      const faqTab = await screen.findByRole('tab', { name: /Wedding Q&A/i });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('/api/faqs');

      fireEvent.click(faqTab);
      expect(screen.getByText('Is there a shuttle from the hotel?')).toBeInTheDocument();

      // Close and reopen — should reuse React Query cache without a second fetch
      fireEvent.click(screen.getByRole('button', { name: /^Close$/i }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /Open Help/i }));
      expect(await screen.findByRole('tab', { name: /Wedding Q&A/i })).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('uses FAQs synced via syncLiveConfig on the homepage without issuing a GET /api/faqs request', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    function HomepageLiveSyncStub() {
      const { syncLiveConfig } = useGuestHelp();
      useEffect(() => {
        syncLiveConfig({
          faqs: [
            {
              id: 'home-faq-1',
              question: 'Are kids invited?',
              answer: 'Adults-only celebration.',
              category: 'General',
              isVisible: true,
              displayOrder: 0,
            },
          ],
        });
      }, [syncLiveConfig]);
      return null;
    }

    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });

      render(
        <QueryClientProvider client={queryClient}>
          <GuestHelpProvider pathname="/" config={sampleConfig}>
            <HomepageLiveSyncStub />
            <GuestHelpTrigger label="Open Help" defaultCategory="dietary" />
          </GuestHelpProvider>
        </QueryClientProvider>
      );

      fireEvent.click(screen.getByRole('button', { name: /Open Help/i }));
      const faqTab = await screen.findByRole('tab', { name: /Wedding Q&A/i });
      fireEvent.click(faqTab);

      expect(screen.getByText('Are kids invited?')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('links every tab aria-controls to a mounted shared SegmentedTabPanel across 3-tab and 4-tab FAQ modes with zero axe violations', async () => {
    const { container } = await renderOpenHelpDialog(
      {
        ...sampleConfig,
        faqs: [
          {
            id: 'faq-a11y-1',
            question: 'Is parking available?',
            answer: 'Complimentary valet parking is included.',
            isVisible: true,
          },
        ],
      },
      'passcode'
    );

    const panel = screen.getByRole('tabpanel');
    const panelId = panel.getAttribute('id');
    expect(panelId).toBeTruthy();
    expect(panelId).toMatch(/-panel$/);
    expect(panel).toHaveAttribute('tabIndex', '0');

    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) {
      const controlsId = tab.getAttribute('aria-controls');
      expect(controlsId).toBe(panelId);
      expect(document.getElementById(controlsId!)).toBe(panel);
    }

    const faqTab = screen.getByRole('tab', { name: /Wedding Q&A/i });
    fireEvent.click(faqTab);
    expect(panel).toHaveAttribute('aria-labelledby', faqTab.getAttribute('id'));

    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('GuestHelpModal dynamic split, intent preload, and triggerRef focus restoration', () => {
  it('registers GuestHelpDialog behind next/dynamic with ssr: false, loading: () => null, and zero heavy static runtime imports', () => {
    const shellSource = fs.readFileSync(
      path.join(process.cwd(), 'src/components/guest/GuestHelpModal.tsx'),
      'utf8'
    );

    expect(shellSource).toContain("import dynamic from 'next/dynamic'");
    expect(shellSource).toContain("import('./GuestHelpDialog').then((mod) => mod.GuestHelpDialog)");
    expect(shellSource).toMatch(/ssr:\s*false/);
    expect(shellSource).toMatch(/loading:\s*\(\)\s*=>\s*null/);

    const staticRuntimeImportSpecifiers = Array.from(
      shellSource.matchAll(/^\s*import\s+(?!type\b)[\s\S]*?\sfrom\s+['"]([^'"]+)['"]/gm),
      (match) => match[1]
    );

    const forbiddenSpecifiers = [
      '@tanstack/react-query',
      'Dialog',
      'Button',
      'SegmentedTabs',
      'ThemeProvider',
      'rsvpDeadline',
      'dateTime',
      'linkifyText',
      'basePath',
      'GuestSignInLinkRecovery',
      'GuestHelpDialog',
      'zod',
    ];
    for (const specifier of staticRuntimeImportSpecifiers) {
      for (const forbidden of forbiddenSpecifiers) {
        expect(specifier).not.toContain(forbidden);
      }
    }

    expect(shellSource).toContain('function preloadGuestHelpDialog()');
    expect(shellSource).toMatch(
      /\.catch\(\(\)\s*=>\s*\{[\s\S]*?hasPrefetchedGuestHelpDialog\s*=\s*false;[\s\S]*?guestHelpDialogPrefetchPromise\s*=\s*null;[\s\S]*?\}\)/
    );
  });

  it('idempotently caches preloadGuestHelpDialog and resets its guard flag after a transient import failure', async () => {
    let importAttempts = 0;
    let dynamicOptions: { ssr?: boolean; loading?: () => React.ReactNode } | undefined;

    await jest.isolateModulesAsync(async () => {
      jest.doMock('next/dynamic', () => ({
        __esModule: true,
        default: (
          _loader: () => Promise<unknown>,
          options?: { ssr?: boolean; loading?: () => React.ReactNode }
        ) => {
          dynamicOptions = options;
          return function MockDynamicGuestHelpDialog() {
            return null;
          };
        },
      }));

      jest.doMock('../GuestHelpDialog', () => {
        importAttempts += 1;
        if (importAttempts === 1) {
          throw new Error('Transient chunk load error');
        }
        return {
          __esModule: true,
          GuestHelpDialog: () => null,
        };
      });

      const { GuestHelpTrigger: IsolatedTrigger } = await import('../GuestHelpModal');
      const onPointerEnter = jest.fn();
      const onMouseEnter = jest.fn();
      const onFocus = jest.fn();

      render(
        <IsolatedTrigger
          label="Prefetch Help"
          onPointerEnter={onPointerEnter}
          onMouseEnter={onMouseEnter}
          onFocus={onFocus}
        />
      );

      const trigger = screen.getByRole('button', { name: /Prefetch Help/i });

      // First hover triggers import attempt #1 which fails; .catch() resets the guard flag
      fireEvent.pointerEnter(trigger);
      await waitFor(() => {
        expect(importAttempts).toBe(1);
      });
      expect(onPointerEnter).toHaveBeenCalledTimes(1);

      // Second hover retries because the failed attempt reset the guard flag
      fireEvent.mouseEnter(trigger);
      await waitFor(() => {
        expect(importAttempts).toBe(2);
      });
      expect(onMouseEnter).toHaveBeenCalledTimes(1);

      // Subsequent focus reuses the cached promise without a third import attempt
      fireEvent.focus(trigger);
      await waitFor(() => {
        expect(onFocus).toHaveBeenCalledTimes(1);
      });
      expect(importAttempts).toBe(2);
    });

    expect(dynamicOptions?.ssr).toBe(false);
    expect(dynamicOptions?.loading?.()).toBeNull();
  });

  it('restores focus via triggerRef for standalone GuestHelpTrigger and when onTrigger blurs focus before async mount', async () => {
    // 1. Standalone GuestHelpTrigger without GuestHelpProvider
    const { unmount } = render(
      <GuestHelpTrigger
        label="Standalone Help"
        defaultCategory="passcode"
        config={{ contactEmail: 'standalone@example.com' }}
      />
    );

    const standaloneTrigger = screen.getByRole('button', { name: /Standalone Help/i });
    standaloneTrigger.focus();
    fireEvent.click(standaloneTrigger);

    await screen.findByRole('dialog', { name: /Guest Help & Support/i });
    expect(screen.getByRole('link', { name: /standalone@example\.com/i })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(standaloneTrigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    unmount();

    // 2. Provider trigger whose onTrigger blurs activeElement before dialog mounts
    render(
      <GuestHelpProvider config={{ contactEmail: 'drawer@example.com' }} pathname="/guest">
        <GuestHelpTrigger
          label="Drawer Help"
          variant="mobileNav"
          onTrigger={() => {
            if (document.activeElement instanceof HTMLElement) {
              document.activeElement.blur();
            }
          }}
        />
      </GuestHelpProvider>
    );

    const drawerTrigger = screen.getByRole('button', { name: /Drawer Help/i });
    drawerTrigger.focus();
    expect(document.activeElement).toBe(drawerTrigger);

    fireEvent.click(drawerTrigger);
    await screen.findByRole('dialog', { name: /Guest Help & Support/i });

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(drawerTrigger);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
