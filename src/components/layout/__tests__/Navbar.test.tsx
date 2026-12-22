import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import Navbar from '../Navbar';
import { ThemeProvider } from '@/components/ThemeProvider';
import { notifyGuestSessionChanged } from '@/utils/guestSessionEvents';
import React from 'react';

let currentPathname = '/';

jest.mock('next/navigation', () => ({
  usePathname: () => currentPathname,
}));

jest.mock('../../ui/ThemeSelector', () => ({
  ThemeSelector: () => <div data-testid="theme-selector">ThemeSelector</div>,
}));

const mockConfig = {
  id: 'global',
  brideName: 'Alice',
  groomName: 'Bob',
  partner1Name: 'Alice',
  partner2Name: 'Bob',
  weddingDate: '2026-06-20',
  baseUrl: 'http://localhost:3000',
  modules: {},
  features: [
    { id: 'story', type: 'story', title: 'Our Story', visible: true },
    { id: 'details', type: 'details', title: 'Wedding Day Details', visible: true },
    { id: 'accommodations', type: 'accommodations', title: 'Accommodations', visible: true },
    { id: 'venue', type: 'venue', title: 'About Our Venue', visible: true },
    { id: 'travel', type: 'travel', title: 'Travel & Things to Do', visible: true },
  ],
} as any;

describe('Navbar Component Brand Rendering', () => {
  const baseConfig: any = {
    id: 'global',
    partner1Name: 'Alice',
    partner2Name: 'Bob',
    baseUrl: 'https://example.com',
    modules: {},
    features: [],
  };

  const defaultProps = {
    isAdmin: false,
    handleLogout: jest.fn(),
    headerRef: React.createRef<HTMLElement>(),
  };

  it('renders computed monogram derived from partner names when no custom logo is set', () => {
    render(<Navbar {...defaultProps} config={{ ...baseConfig, partner1Name: 'Alice', partner2Name: 'Bob' }} />);

    expect(screen.getByText('A & B')).toBeInTheDocument();
  });

  it('renders explicit brandMonogram when provided', () => {
    render(<Navbar {...defaultProps} config={{ ...baseConfig, brandMonogram: 'C & D' }} />);

    expect(screen.getByText('C & D')).toBeInTheDocument();
  });

  it('renders custom brand logo image when brandLogoUrl is provided', () => {
    render(
      <Navbar
        {...defaultProps}
        config={{
          ...baseConfig,
          brandLogoUrl: '/images/tenant-logo.png',
          brandLogoAlt: 'Custom Brand Logo',
        }}
      />
    );

    const logoImg = screen.getByRole('img', { name: 'Custom Brand Logo' });
    expect(logoImg).toBeInTheDocument();
    expect(logoImg).toHaveAttribute('src', '/images/tenant-logo.png');
    expect(screen.queryByText('A & B')).not.toBeInTheDocument();
  });

  it('renders neutral Wedding Website label without fallback monogram when partner names and brandMonogram are redacted', () => {
    render(
      <Navbar
        {...defaultProps}
        config={{
          ...baseConfig,
          partner1Name: '',
          partner2Name: '',
          brideName: '',
          groomName: '',
          brandMonogram: '',
        }}
      />
    );

    expect(screen.getByText('Wedding Website')).toBeInTheDocument();
    expect(screen.queryByText('A & F')).not.toBeInTheDocument();
  });
});

describe('Navbar Component - Active aria-current Accessibility & Theme Tokens', () => {
  let headerRef: React.RefObject<HTMLElement | null>;

  beforeEach(() => {
    currentPathname = '/';
    window.location.hash = '';
    headerRef = React.createRef();
  });

  it('renders brand logo and nav links using dynamic CSS variable tokens', () => {
    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const brandLink = screen.getByText('A & B');
    expect(brandLink.closest('a')).toHaveClass('text-[var(--color-primary-text)]');
    expect(brandLink.closest('a')).toHaveClass('min-h-[24px]');
    expect(brandLink.closest('a')).toHaveClass('min-w-[24px]');
    expect(brandLink).toHaveClass('min-h-[24px]');
    expect(brandLink).toHaveClass('min-w-[24px]');
    expect(brandLink.closest('a')).not.toHaveClass('text-gray-800');
    expect(brandLink.closest('a')).not.toHaveClass('dark:text-white');
  });

  it('renders admin mode controls without hardcoded text-white and text-gray-700 classes', () => {
    render(
      <Navbar
        isAdmin={true}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const adminSpan = screen.getByText('Admin Mode');
    expect(adminSpan).toHaveClass('text-[var(--color-primary-text)]');
    expect(adminSpan).not.toHaveClass('text-gray-700');

    const logoutBtn = screen.getByRole('button', { name: /logout/i });
    expect(logoutBtn).toHaveClass('text-[var(--btn-primary-text,var(--color-primary-text,#ffffff))]');
    expect(logoutBtn).toHaveClass('min-h-[24px]');
    expect(logoutBtn).toHaveClass('min-w-[24px]');
    expect(logoutBtn).not.toHaveClass('text-white');
  });

  it('sets aria-current="page" on Home link when at root pathname without hash', () => {
    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const homeLink = screen.getByRole('link', { name: 'Home' });
    fireEvent.click(screen.getByRole('button', { name: /event guide/i }));
    const detailsLink = screen.getByRole('menuitem', { name: 'Wedding Day Details' });

    expect(homeLink).toHaveAttribute('aria-current', 'page');
    expect(detailsLink).not.toHaveAttribute('aria-current');
  });

  it('sets aria-current="location" on section link when hash matches section id and passes axe', async () => {
    window.location.hash = '#details';

    const { container } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const homeLink = screen.getByRole('link', { name: 'Home' });
    fireEvent.click(screen.getByRole('button', { name: /event guide/i }));
    const detailsLink = screen.getByRole('menuitem', { name: 'Wedding Day Details' });

    expect(homeLink).not.toHaveAttribute('aria-current');
    expect(detailsLink).toHaveAttribute('aria-current', 'location');
    expect(await axe(container)).toHaveNoViolations();
  });

  it('updates aria-current="location" on section link when clicked', () => {
    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const homeLink = screen.getByRole('link', { name: 'Home' });
    const guideTrigger = screen.getByRole('button', { name: /event guide/i });
    fireEvent.click(guideTrigger);
    const detailsLink = screen.getByRole('menuitem', { name: 'Wedding Day Details' });

    expect(homeLink).toHaveAttribute('aria-current', 'page');
    expect(detailsLink).not.toHaveAttribute('aria-current');

    act(() => {
      fireEvent.click(detailsLink);
    });

    expect(homeLink).not.toHaveAttribute('aria-current');

    // Re-open menu to verify updated aria-current on section item
    fireEvent.click(guideTrigger);
    expect(screen.getByRole('menuitem', { name: 'Wedding Day Details' })).toHaveAttribute(
      'aria-current',
      'location'
    );
  });

  it('sets aria-current="page" on matching route link on non-home pages', () => {
    currentPathname = '/registry';

    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const registryLink = screen.getByRole('link', { name: 'Registry' });
    const homeLink = screen.getByRole('link', { name: 'Home' });

    expect(registryLink).toHaveAttribute('aria-current', 'page');
    expect(homeLink).not.toHaveAttribute('aria-current');
  });

  it('keeps top-level links consistent across / and subpages, closes menu on route transitions, and omits /archive and /admin/login', () => {
    currentPathname = '/';
    const { rerender } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Global Navigation' });
    const homeTopLevelLabels = within(desktopNav)
      .getAllByRole('link')
      .map((el) => el.textContent);
    expect(homeTopLevelLabels).toEqual([
      'Home',
      'Guest Portal',
      'Registry',
      'Photos',
      'Travel & Stay',
      'Heart 3D',
    ]);
    expect(within(desktopNav).getByRole('link', { name: 'Travel & Stay' })).toHaveAttribute(
      'href',
      '/things-to-do'
    );
    expect(within(desktopNav).getByRole('button', { name: /event guide/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /archive/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();

    // Open Event Guide and simulate a pathname transition
    fireEvent.click(within(desktopNav).getByRole('button', { name: /event guide/i }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    currentPathname = '/photos';
    rerender(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    const subpageTopLevelLabels = within(desktopNav)
      .getAllByRole('link')
      .map((el) => el.textContent);
    expect(subpageTopLevelLabels).toEqual([
      'Home',
      'Guest Portal',
      'Registry',
      'Photos',
      'Travel & Stay',
      'Heart 3D',
    ]);

    // Event Guide still provides homepage section links and remaining guide pages on subpages
    fireEvent.click(within(desktopNav).getByRole('button', { name: /event guide/i }));
    expect(screen.getByRole('menuitem', { name: 'Wedding Day Details' })).toHaveAttribute(
      'href',
      '/#details'
    );
    expect(screen.getByRole('menuitem', { name: 'Accommodations' })).toHaveAttribute(
      'href',
      '/#accommodations'
    );
    expect(screen.queryByRole('menuitem', { name: 'Travel & Stay' })).not.toBeInTheDocument();
  });

  it('deduplicates /#travel when /things-to-do is enabled and falls back to /#travel when attractions is disabled', () => {
    const { unmount } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    expect(screen.getByRole('link', { name: 'Travel & Stay' })).toHaveAttribute(
      'href',
      '/things-to-do'
    );
    fireEvent.click(screen.getByRole('button', { name: /event guide/i }));
    expect(screen.getByRole('menuitem', { name: 'Accommodations' })).toHaveAttribute(
      'href',
      '/#accommodations'
    );
    expect(screen.queryByRole('menuitem', { name: 'Travel & Things to Do' })).not.toBeInTheDocument();

    unmount();

    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={{
          ...mockConfig,
          modules: { attractions: false },
          features: [
            ...mockConfig.features,
            { id: 'travel', type: 'travel', title: 'Duplicate Travel', visible: true },
          ],
        }}
      />
    );

    expect(screen.queryByRole('link', { name: 'Travel & Stay' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /event guide/i }));
    const travelItems = screen.getAllByRole('menuitem', { name: /travel/i });
    expect(travelItems).toHaveLength(1);
    expect(travelItems[0]).toHaveAttribute('href', '/#travel');
  });

  it('supports keyboard navigation (ArrowDown, ArrowUp, Home, End) and Escape focus restoration on the grouped Event Guide menu and passes axe', async () => {
    const { container } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const guideTrigger = screen.getByRole('button', { name: /event guide/i });
    guideTrigger.focus();

    fireEvent.keyDown(guideTrigger, { key: 'ArrowDown' });
    const menuItems = screen.getAllByRole('menuitem');
    expect(menuItems.length).toBeGreaterThan(2);
    expect(menuItems[0]).toHaveFocus();

    fireEvent.keyDown(menuItems[0], { key: 'ArrowDown' });
    expect(menuItems[1]).toHaveFocus();

    fireEvent.keyDown(menuItems[1], { key: 'End' });
    expect(menuItems[menuItems.length - 1]).toHaveFocus();

    fireEvent.keyDown(menuItems[menuItems.length - 1], { key: 'Home' });
    expect(menuItems[0]).toHaveFocus();

    fireEvent.keyDown(menuItems[0], { key: 'ArrowUp' });
    expect(menuItems[menuItems.length - 1]).toHaveFocus();

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(guideTrigger).toHaveFocus();

    // Pressing ArrowUp on the closed trigger opens the menu and focuses the last menuitem
    fireEvent.keyDown(guideTrigger, { key: 'ArrowUp' });
    const reopenedItems = screen.getAllByRole('menuitem');
    expect(reopenedItems[reopenedItems.length - 1]).toHaveFocus();
  });

  it('renders #mobile-menu over the full viewport (inset-0 z-50) with a unified header, single working close button, aria-current="location" on hash links, and focus restoration', async () => {
    window.location.hash = '#accommodations';

    const { container } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const toggleButton = screen.getByRole('button', { name: /open main menu/i });
    toggleButton.focus();
    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
    expect(toggleButton).toHaveAttribute('aria-controls', 'mobile-menu');
    expect(toggleButton).toHaveAccessibleName('Open main menu');

    const mobileOverlay = document.getElementById('mobile-menu')!;
    expect(mobileOverlay).toHaveClass('fixed', 'inset-0', 'z-50');
    expect(mobileOverlay).not.toHaveClass('top-16');
    expect(mobileOverlay).not.toHaveClass('z-40');
    expect(mobileOverlay).toHaveAttribute('role', 'dialog');
    expect(mobileOverlay).toHaveAttribute('aria-modal', 'true');
    expect(mobileOverlay).toHaveAttribute('aria-label', 'Mobile navigation menu');

    // Unified drawer header displays the brand monogram and a single working close button
    expect(within(mobileOverlay).getByText('A & B')).toBeInTheDocument();
    const closeButtons = screen.getAllByRole('button', { name: /close.*menu/i });
    expect(closeButtons).toHaveLength(1);
    const internalCloseButton = within(mobileOverlay).getByRole('button', {
      name: 'Close navigation menu',
    });
    expect(internalCloseButton).toHaveFocus();

    const mobileNav = screen.getByRole('navigation', { name: 'Mobile Navigation' });
    const mobilePanel = mobileNav.parentElement;
    expect(mobilePanel).toHaveClass('overflow-y-auto');
    expect(mobilePanel).toHaveClass('max-h-full');
    expect(mobilePanel).toHaveClass('overscroll-contain');
    const accommodationsMobileLink = within(mobileNav).getByRole('link', {
      name: 'Accommodations',
    });
    expect(accommodationsMobileLink).toHaveAttribute('aria-current', 'location');

    expect(await axe(container)).toHaveNoViolations();

    // Clicking the single close button closes the dialog and restores focus to toggleButton
    fireEvent.click(internalCloseButton);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
    expect(toggleButton).toHaveFocus();

    // Reopening focuses the close button again and Escape restores focus to toggleButton
    fireEvent.click(toggleButton);
    expect(toggleButton).toHaveAttribute('aria-expanded', 'true');
    const reopenedOverlay = screen.getByRole('dialog', { name: 'Mobile navigation menu' });
    const reopenedCloseButton = within(reopenedOverlay).getByRole('button', {
      name: 'Close navigation menu',
    });
    expect(reopenedCloseButton).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(toggleButton).toHaveAttribute('aria-expanded', 'false');
    expect(toggleButton).toHaveFocus();
  });

  it('renders persistent Help button in navigation bar, opens contextual dietary help on schedule view, and restores focus on Escape', async () => {
    render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={{ ...mockConfig, contactEmail: 'hosts@example.com' }}
      />
    );

    const helpButton = screen.getByRole('button', { name: /^Help$/i });
    helpButton.focus();
    fireEvent.click(helpButton);

    const dialog = await screen.findByRole('dialog', { name: /Guest Help & Support/i });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText(/Event RSVPs & Severe Allergy Notes/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /hosts@example\.com/i })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(document.activeElement).toBe(helpButton);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('displays Switch Household action when /api/guest/session reports invitation status and calls DELETE on click', async () => {
    const originalFetch = global.fetch;
    let deleted = false;
    global.fetch = jest.fn().mockImplementation(async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input?.url || '';
      if (url.includes('/api/guest/session') && init?.method === 'DELETE') {
        deleted = true;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: { status: 'passcode', isVerified: false, hasPasscodeSession: true },
          }),
        };
      }
      if (url.includes('/api/guest/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: deleted
              ? { status: 'passcode', isVerified: false, hasPasscodeSession: true }
              : {
                status: 'invitation',
                isVerified: true,
                code: 'DARCY26',
                guestName: 'Fitzwilliam Darcy',
                hasPasscodeSession: true,
              },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as any;

    try {
      render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
        />
      );

      const switchBtn = await screen.findByTestId('navbar-switch-household-button');
      expect(switchBtn).toHaveTextContent('Switch Household');

      fireEvent.click(switchBtn);

      await waitFor(() => {
        expect(deleted).toBe(true);
        expect(screen.queryByTestId('navbar-switch-household-button')).not.toBeInTheDocument();
      });
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('prefixes /api/guest/session GET and DELETE requests with NEXT_PUBLIC_BASE_PATH when configured', async () => {
    const originalFetch = global.fetch;
    const previousBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
    const requestedUrls: Array<{ url: string; method: string }> = [];

    global.fetch = jest.fn().mockImplementation(async (input: unknown, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input && typeof input === 'object' && 'url' in input && typeof input.url === 'string'
            ? input.url
            : '';
      const method = init?.method || 'GET';
      requestedUrls.push({ url, method });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data:
            method === 'DELETE'
              ? { status: 'passcode', isVerified: false, hasPasscodeSession: true }
              : {
                status: 'invitation',
                isVerified: true,
                code: 'DARCY26',
                guestName: 'Fitzwilliam Darcy',
                hasPasscodeSession: true,
              },
        }),
      };
    }) as unknown as typeof fetch;

    try {
      render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
        />
      );

      const switchBtn = await screen.findByTestId('navbar-switch-household-button');
      expect(requestedUrls[0]).toEqual({
        url: '/wedding_website/demo/api/guest/session',
        method: 'GET',
      });

      fireEvent.click(switchBtn);

      await waitFor(() => {
        expect(requestedUrls).toContainEqual({
          url: '/wedding_website/demo/api/guest/session',
          method: 'DELETE',
        });
      });
    } finally {
      global.fetch = originalFetch;
      if (previousBasePath === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = previousBasePath;
      }
    }
  });

  it('labels header landmark with aria-label="Site header" per ARIA14, uses theme background surface token, and suppresses header/nav landmarks in preview mode', async () => {
    const { container, rerender } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const banner = screen.getByRole('banner', { name: 'Site header' });
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveClass('bg-[var(--color-background,#ffffff)]');
    expect(headerRef.current).toBe(banner);
    expect(screen.getByRole('navigation', { name: 'Global Navigation' })).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    rerender(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
        isPreview
      />
    );

    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(headerRef.current).toBeInstanceOf(HTMLDivElement);
    expect(screen.getByText('A & B')).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();

    // Opening mobile menu in preview mode continues to suppress banner and nav landmarks
    fireEvent.click(screen.getByRole('button', { name: /open main menu/i }));
    const previewMobileOverlay = screen.getByRole('dialog', { name: 'Mobile navigation menu' });
    expect(previewMobileOverlay).toHaveClass('inset-0', 'z-50');
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
  });

  it('switches to scoped QR mode when /api/guest/session returns status: photo_qr, hiding gated links and passing axe', async () => {
    const originalFetch = global.fetch;
    currentPathname = '/photos';

    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: {
          status: 'photo_qr',
          isVerified: false,
          invitationCode: null,
          code: null,
          guestName: null,
          hasPasscodeSession: false,
        },
      }),
    }) as unknown as typeof fetch;

    try {
      const { container } = render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={{
            ...mockConfig,
            modules: {
              gallery: true,
              rsvp: true,
              schedule: true,
              registry: true,
              guestbook: true,
              bridalParty: true,
              faq: true,
              meal: true,
            },
          }}
        />
      );

      const inviteCodeLinks = await screen.findAllByRole('link', { name: 'Enter Invite Code' });
      expect(inviteCodeLinks.length).toBeGreaterThan(0);
      expect(inviteCodeLinks[0]).toHaveAttribute('href', '/guest/login');

      // Monogram brand link points to /photos in QR mode
      const brandLink = screen.getByText('A & B').closest('a');
      expect(brandLink).toHaveAttribute('href', '/photos');

      // Only Photos, Live Slideshow, and Enter Invite Code links appear
      const photosLink = screen.getByRole('link', { name: 'Photos' });
      expect(photosLink).toHaveAttribute('href', '/photos');
      expect(photosLink).toHaveAttribute('aria-current', 'page');

      const slideshowLink = screen.getByRole('link', { name: 'Live Slideshow' });
      expect(slideshowLink).toHaveAttribute('href', '/photos/slideshow');

      // Gated routes and Event Guide dropdown are hidden
      expect(screen.queryByRole('link', { name: 'Home' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /event guide/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Schedule' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'RSVP' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Registry' })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Guestbook' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /more/i })).not.toBeInTheDocument();

      // Open mobile drawer and verify mobile links are also scoped to QR mode
      const mobileToggle = screen.getByRole('button', { name: /open main menu/i });
      fireEvent.click(mobileToggle);
      const mobileMenu = screen.getByRole('navigation', { name: /mobile navigation/i });
      expect(within(mobileMenu).getByRole('link', { name: 'Photos' })).toHaveAttribute('href', '/photos');
      expect(within(mobileMenu).getByRole('link', { name: 'Live Slideshow' })).toHaveAttribute(
        'href',
        '/photos/slideshow'
      );
      expect(within(mobileMenu).getByRole('link', { name: 'Enter Invite Code' })).toHaveAttribute(
        'href',
        '/guest/login'
      );
      expect(within(mobileMenu).queryByRole('link', { name: 'RSVP' })).not.toBeInTheDocument();

      expect(await axe(container)).toHaveNoViolations();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('omits closed aria-controls, closes Event Guide on Tab advancing focus sequentially, and marks header inert while #mobile-menu is open', async () => {
    render(
      <Navbar
        isAdmin={true}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={mockConfig}
      />
    );

    const guideTrigger = screen.getByRole('button', { name: /event guide/i });
    const mobileToggle = screen.getByRole('button', { name: /open main menu/i });
    const headerEl = screen.getByRole('banner', { name: /site header/i });

    expect(guideTrigger).not.toHaveAttribute('aria-controls');
    expect(mobileToggle).not.toHaveAttribute('aria-controls');
    expect(headerEl).not.toHaveAttribute('inert');

    // Open Event Guide and press Tab -> closes menu and moves focus sequentially to next nav link
    fireEvent.click(guideTrigger);
    expect(guideTrigger).toHaveAttribute('aria-controls', 'desktop-guide-menu');
    const menu = screen.getByRole('menu');
    const firstMenuItem = within(menu).getAllByRole('menuitem')[0];
    expect(firstMenuItem).toHaveFocus();

    fireEvent.keyDown(firstMenuItem, { key: 'Tab' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(guideTrigger).not.toHaveAttribute('aria-controls');
    expect(document.activeElement).not.toBe(guideTrigger);
    expect(headerEl.contains(document.activeElement)).toBe(true);

    // Open mobile menu -> sets aria-controls on toggle and marks header inert
    fireEvent.click(mobileToggle);
    expect(mobileToggle).toHaveAttribute('aria-controls', 'mobile-menu');
    expect(headerEl).toHaveAttribute('inert');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Mobile navigation menu' })).not.toBeInTheDocument();
    });
    expect(headerEl).not.toHaveAttribute('inert');
    expect(mobileToggle).not.toHaveAttribute('aria-controls');
  });

  it('announces household exit politely and moves focus to Guest Portal link or #guest-invitation-code on Switch Household', async () => {
    const originalFetch = global.fetch;
    currentPathname = '/schedule';

    let sessionStatus: 'invitation' | 'none' = 'invitation';
    global.fetch = jest.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        sessionStatus = 'none';
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: { status: 'none' } }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () =>
          sessionStatus === 'invitation'
            ? {
              success: true,
              data: { status: 'invitation', isVerified: true, code: 'FAM123' },
            }
            : {
              success: true,
              data: { status: 'none', isVerified: false },
            },
      };
    }) as unknown as typeof fetch;

    try {
      const { unmount } = render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={{
            ...mockConfig,
            modules: { ...mockConfig.modules, schedule: true, rsvp: true },
          }}
        />
      );

      const switchBtn = await screen.findByTestId('navbar-switch-household-button');
      switchBtn.focus();
      fireEvent.click(switchBtn);

      await waitFor(() => {
        expect(screen.queryByTestId('navbar-switch-household-button')).not.toBeInTheDocument();
      });

      const statusRegion = screen.getByTestId('navbar-live-status');
      expect(statusRegion).toHaveAttribute('role', 'status');
      expect(statusRegion).toHaveTextContent(/Switched out of household invitation/i);
      expect(document.activeElement).not.toBe(document.body);
      expect(headerRef.current?.contains(document.activeElement)).toBe(true);
      unmount();

      // On /guest route, focus moves to #guest-invitation-code when mounted
      sessionStatus = 'invitation';
      currentPathname = '/guest';
      render(
        <div>
          <Navbar
            isAdmin={false}
            handleLogout={jest.fn()}
            headerRef={headerRef}
            config={mockConfig}
          />
          <input id="guest-invitation-code" aria-label="Invitation Code" />
        </div>
      );

      const guestSwitchBtn = await screen.findByTestId('navbar-switch-household-button');
      guestSwitchBtn.focus();
      fireEvent.click(guestSwitchBtn);

      await waitFor(() => {
        expect(document.getElementById('guest-invitation-code')).toHaveFocus();
      });
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('shows Heart 3D in desktop and mobile navigation when interactive3D is enabled and hides it when disabled', () => {
    const { rerender } = render(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={{ ...mockConfig, modules: { interactive3D: true } }}
      />
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Global Navigation' });
    const desktopHeartLink = within(desktopNav).getByRole('link', { name: 'Heart 3D' });
    expect(desktopHeartLink).toHaveAttribute('href', '/heart');

    fireEvent.click(screen.getByRole('button', { name: /open main menu/i }));
    const mobileNav = screen.getByRole('navigation', { name: 'Mobile Navigation' });
    expect(within(mobileNav).getByRole('link', { name: 'Heart 3D' })).toHaveAttribute(
      'href',
      '/heart'
    );

    rerender(
      <Navbar
        isAdmin={false}
        handleLogout={jest.fn()}
        headerRef={headerRef}
        config={{ ...mockConfig, modules: { interactive3D: false } }}
      />
    );

    expect(within(desktopNav).queryByRole('link', { name: 'Heart 3D' })).not.toBeInTheDocument();
    expect(within(mobileNav).queryByRole('link', { name: 'Heart 3D' })).not.toBeInTheDocument();
  });

  it('derives the /heart nav link label from the active ThemeProvider 3D asset preset', () => {
    const { rerender } = render(
      <ThemeProvider config={{ themePreset: 'romantic' }}>
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={{ ...mockConfig, modules: { interactive3D: true } }}
        />
      </ThemeProvider>
    );

    const desktopNav = screen.getByRole('navigation', { name: 'Global Navigation' });
    expect(within(desktopNav).getByRole('link', { name: 'Floral Crest 3D' })).toHaveAttribute(
      'href',
      '/heart'
    );
    expect(within(desktopNav).queryByRole('link', { name: 'Heart 3D' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /open main menu/i }));
    const mobileNav = screen.getByRole('navigation', { name: 'Mobile Navigation' });
    expect(within(mobileNav).getByRole('link', { name: 'Floral Crest 3D' })).toHaveAttribute(
      'href',
      '/heart'
    );

    rerender(
      <ThemeProvider
        config={{
          themePreset: 'classic',
          themeTokens: { '--3d-scene-asset': 'champagne-flutes' },
        }}
      >
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={{ ...mockConfig, modules: { interactive3D: true } }}
        />
      </ThemeProvider>
    );

    expect(within(desktopNav).getByRole('link', { name: 'Flutes 3D' })).toHaveAttribute(
      'href',
      '/heart'
    );
  });

  it('hydrates Switch Household immediately from initialGuestSessionStatus="invitation" with 0 /api/guest/session calls on mount or across route navigations', () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      currentPathname = '/';
      const { rerender } = render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
          initialGuestSessionStatus="invitation"
        />
      );

      expect(screen.getByTestId('navbar-switch-household-button')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();

      for (const nextPath of ['/photos', '/registry', '/things-to-do', '/']) {
        currentPathname = nextPath;
        rerender(
          <Navbar
            isAdmin={false}
            handleLogout={jest.fn()}
            headerRef={headerRef}
            config={mockConfig}
            initialGuestSessionStatus="invitation"
          />
        );
      }

      expect(screen.getByTestId('navbar-switch-household-button')).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('hydrates scoped photo QR navigation immediately from initialGuestSessionStatus="photo_qr" with 0 fetches and synchronizes when prop updates after router.refresh()', () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      currentPathname = '/photos';
      const { rerender } = render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
          initialGuestSessionStatus="photo_qr"
        />
      );

      expect(screen.getByRole('link', { name: 'Enter Invite Code' })).toBeInTheDocument();
      expect(screen.queryByTestId('navbar-switch-household-button')).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();

      // Simulate router.refresh() updating SSR prop after guest signs in with invitation code
      rerender(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
          initialGuestSessionStatus="invitation"
        />
      );

      expect(screen.getByTestId('navbar-switch-household-button')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Enter Invite Code' })).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('refreshes guest session when notifyGuestSessionChanged fires externally while keeping 0 mount fetches when initialGuestSessionStatus is provided', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'invitation', isVerified: true, code: 'LIVE2026' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      currentPathname = '/';
      render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
          initialGuestSessionStatus="none"
        />
      );

      expect(screen.queryByTestId('navbar-switch-household-button')).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();

      act(() => {
        notifyGuestSessionChanged();
      });

      expect(await screen.findByTestId('navbar-switch-household-button')).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith('/api/guest/session', undefined);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it('fetches /api/guest/session once on mount when initialGuestSessionStatus is omitted (static export / demo fallback) and does not refetch on route navigation', async () => {
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ status: 'invitation', isVerified: true, code: 'DEMO2026' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    try {
      currentPathname = '/';
      const { rerender } = render(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
        />
      );

      expect(await screen.findByTestId('navbar-switch-household-button')).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);

      currentPathname = '/registry';
      rerender(
        <Navbar
          isAdmin={false}
          handleLogout={jest.fn()}
          headerRef={headerRef}
          config={mockConfig}
        />
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
