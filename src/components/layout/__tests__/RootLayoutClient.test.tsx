import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import RootLayoutClient from '../RootLayoutClient';

let mockPathname = '/';

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: jest.fn(),
  }),
}));

jest.mock('../Navbar', () => {
  return function MockNavbar({
    isPreview,
    headerRef,
    initialGuestSessionStatus,
  }: {
    isPreview?: boolean;
    headerRef?: React.Ref<HTMLElement>;
    initialGuestSessionStatus?: string;
  }) {
    return isPreview ? (
      <div
        ref={headerRef as React.Ref<HTMLDivElement>}
        data-testid="navbar-preview"
        data-initial-guest-session-status={initialGuestSessionStatus ?? ''}
      >
        Navbar Preview
      </div>
    ) : (
      <header
        ref={headerRef}
        aria-label="Site header"
        data-testid="navbar"
        data-initial-guest-session-status={initialGuestSessionStatus ?? ''}
      >
        Navbar
      </header>
    );
  };
});

jest.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({
    addToast: jest.fn(),
  }),
  useOptionalToast: () => ({
    addToast: jest.fn(),
  }),
}));

jest.mock('@/components/ui/GlobalRadialGlow', () => ({
  GlobalRadialGlow: () => <div data-testid="global-glow" />,
}));

const mockConfig: any = {
  id: 'global',
  partner1Name: 'Alice',
  partner2Name: 'Bob',
  venueState: 'IL',
  baseUrl: 'https://wedding.example.com',
  modules: { gallery: true, interactive3D: true },
};

describe('RootLayoutClient Standalone Presentation Suppression & Landmark Delegation', () => {
  beforeEach(() => {
    mockPathname = '/';
    window.history.replaceState({}, '', '/');
  });

  it('renders Navbar, focusable MainLandmark, and top-level SiteFooter outside main on /', () => {
    mockPathname = '/';
    render(
      <RootLayoutClient config={mockConfig}>
        <div>Main content child</div>
      </RootLayoutClient>
    );

    expect(screen.getByTestId('navbar')).toBeInTheDocument();
    const main = screen.getByRole('main', { name: 'Application Content' });
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');

    const footer = screen.getByRole('contentinfo');
    expect(footer).toBeInTheDocument();
    expect(main.contains(footer)).toBe(false);
    expect(screen.getByRole('link', { name: /Admin Login/i })).toHaveAttribute('href', '/admin/login');
    expect(screen.getByRole('link', { name: /Play with the Heart/i })).toHaveAttribute('href', '/heart');
  });

  it('suppresses Navbar, delegates MainLandmark, and zeroes top padding on /photos/slideshow', () => {
    mockPathname = '/photos/slideshow';
    render(
      <RootLayoutClient config={mockConfig}>
        <div data-testid="slideshow-child">Slideshow route child</div>
      </RootLayoutClient>
    );

    expect(screen.queryByTestId('navbar')).not.toBeInTheDocument();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    const wrapper = screen.getByTestId('slideshow-child').parentElement;
    expect(wrapper).toHaveStyle({ paddingTop: '0px' });
  });

  it('delegates MainLandmark on /admin/dashboard routes while keeping Navbar', () => {
    mockPathname = '/admin/dashboard/settings';
    render(
      <RootLayoutClient config={mockConfig}>
        <div data-testid="admin-child">Admin route child</div>
      </RootLayoutClient>
    );

    expect(screen.getByTestId('navbar')).toBeInTheDocument();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.getByTestId('admin-child')).toBeInTheDocument();
  });

  it('suppresses duplicate main, banner, and contentinfo landmarks when ?preview=true is active', () => {
    mockPathname = '/';
    window.history.replaceState({}, '', '/?preview=true');

    render(
      <RootLayoutClient config={mockConfig}>
        <div>Preview homepage content</div>
      </RootLayoutClient>
    );

    expect(screen.getByTestId('navbar-preview')).toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
    expect(screen.queryByRole('main')).not.toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();

    const previewRegion = screen.getByRole('region', { name: 'Live Preview' });
    expect(previewRegion).toHaveAttribute('id', 'main-content');
    expect(previewRegion).toHaveAttribute('tabindex', '-1');
    expect(previewRegion).toHaveTextContent('Preview homepage content');
    expect(previewRegion).toHaveTextContent('We look forward to celebrating with you!');
  });

  it('suppresses Navbar on /heart while keeping focusable MainLandmark', () => {
    mockPathname = '/heart';
    render(
      <RootLayoutClient config={mockConfig}>
        <div>Heart route child</div>
      </RootLayoutClient>
    );

    expect(screen.queryByTestId('navbar')).not.toBeInTheDocument();
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveAttribute('tabindex', '-1');
  });

  it('renders a compact SiteFooter on secondary public routes (/registry, /guest) with About this site and Admin Login links', () => {
    for (const route of ['/registry', '/guest']) {
      mockPathname = route;
      const { unmount } = render(
        <RootLayoutClient config={mockConfig}>
          <div>Secondary route content</div>
        </RootLayoutClient>
      );

      const main = screen.getByRole('main', { name: 'Application Content' });
      const footer = screen.getByRole('contentinfo');
      expect(footer).toBeInTheDocument();
      expect(main.contains(footer)).toBe(false);
      expect(footer).toHaveTextContent(/Alice & Bob/);
      expect(footer).not.toHaveTextContent('We look forward to celebrating with you!');
      expect(screen.getByRole('link', { name: /About this site/i })).toHaveAttribute(
        'href',
        '/project-info'
      );
      expect(screen.getByRole('link', { name: /Admin Login/i })).toHaveAttribute(
        'href',
        '/admin/login'
      );
      expect(screen.queryByRole('link', { name: /Play with the Heart/i })).not.toBeInTheDocument();
      unmount();
    }
  });

  it('suppresses SiteFooter on /project-info and /admin/* routes', () => {
    for (const route of ['/project-info', '/admin/login', '/admin/setup', '/admin/dashboard/settings']) {
      mockPathname = route;
      const { unmount } = render(
        <RootLayoutClient config={mockConfig}>
          <div>Suppressed footer route content</div>
        </RootLayoutClient>
      );

      expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
      unmount();
    }
  });

  it('restores Navbar on /heart when RouteErrorFallback is mounted and hides it again when cleared', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { RouteErrorFallback } = jest.requireActual('@/components/ui/RouteErrorFallback');
    mockPathname = '/heart';

    try {
      const { rerender } = render(
        <RootLayoutClient config={mockConfig}>
          <RouteErrorFallback
            error={new Error('Heart page failed')}
            reset={jest.fn()}
            title="Interactive Heart Error"
          />
        </RootLayoutClient>
      );

      expect(screen.getByTestId('navbar')).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { level: 1, name: 'Interactive Heart Error' })
      ).toBeInTheDocument();

      rerender(
        <RootLayoutClient config={mockConfig}>
          <div>Recovered heart route child</div>
        </RootLayoutClient>
      );

      expect(screen.queryByTestId('navbar')).not.toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('keeps Navbar hidden on /admin/setup even when RouteErrorFallback is mounted', () => {
    const consoleSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const { RouteErrorFallback } = jest.requireActual('@/components/ui/RouteErrorFallback');
    mockPathname = '/admin/setup';

    try {
      render(
        <RootLayoutClient config={mockConfig}>
          <RouteErrorFallback
            error={new Error('Setup route failed')}
            reset={jest.fn()}
            title="Setup Error"
          />
        </RootLayoutClient>
      );

      expect(screen.queryByTestId('navbar')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 1, name: 'Setup Error' })).toBeInTheDocument();
    } finally {
      consoleSpy.mockRestore();
    }
  });

  it('provides GuestHelpProvider so child route triggers open the shared modal with config contactEmail', async () => {
    mockPathname = '/guest';
    const { GuestHelpTrigger } = jest.requireActual('@/components/guest/GuestHelpModal');
    const { fireEvent } = jest.requireActual('@testing-library/react');

    render(
      <RootLayoutClient config={{ ...mockConfig, contactEmail: 'couple@example.com' }}>
        <GuestHelpTrigger label="Need Help?" defaultCategory="passcode" />
      </RootLayoutClient>
    );

    fireEvent.click(screen.getByRole('button', { name: /Need Help\?/i }));
    expect(await screen.findByRole('dialog', { name: /Guest Help & Support/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /couple@example\.com/i })).toBeInTheDocument();
  });

  it('provides a single focusable MainLandmark around Container child pages on /guest/claim and /guest/collect', () => {
    for (const guestRoute of ['/guest/claim', '/guest/collect']) {
      mockPathname = guestRoute;
      const { unmount } = render(
        <RootLayoutClient config={mockConfig}>
          <div>Guest container content</div>
        </RootLayoutClient>
      );

      const mains = screen.getAllByRole('main');
      expect(mains).toHaveLength(1);
      expect(mains[0]).toHaveAttribute('id', 'main-content');
      expect(mains[0]).toHaveAttribute('tabindex', '-1');
      unmount();
    }
  });

  it('retains MainLandmark on /photos/slideshow when gallery module is disabled so fallback content stays inside main', () => {
    mockPathname = '/photos/slideshow';
    render(
      <RootLayoutClient config={{ ...mockConfig, modules: { gallery: false, interactive3D: false } }}>
        <div>Gallery disabled fallback</div>
      </RootLayoutClient>
    );

    const main = screen.getByRole('main', { name: 'Application Content' });
    expect(main).toHaveAttribute('id', 'main-content');
    expect(main).toHaveTextContent('Gallery disabled fallback');
  });

  it('applies same-origin DRAFT_UPDATE config messages to HomeFooterContent in preview mode and omits TBD venue state', () => {
    mockPathname = '/';
    window.history.replaceState({}, '', '/?preview=true');

    render(
      <RootLayoutClient
        config={{
          id: 'global',
          brideName: 'Clara',
          groomName: 'David',
          venueState: 'TBD',
          baseUrl: 'https://wedding.example.com',
          modules: { gallery: true, interactive3D: false },
        } as any}
      >
        <div>Preview body</div>
      </RootLayoutClient>
    );

    const previewRegion = screen.getByRole('region', { name: 'Live Preview' });
    expect(previewRegion).toHaveTextContent('Clara & David');
    expect(previewRegion).not.toHaveTextContent('Designed with');
    expect(screen.queryByRole('link', { name: /Play with the Heart/i })).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://evil.example.com',
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'config',
            draftData: { partner1Name: 'Ignored' },
          },
        })
      );
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: window.location.origin,
          data: {
            type: 'DRAFT_UPDATE',
            draftType: 'config',
            draftData: {
              partner1Name: 'Evelyn',
              partner2Name: 'Frank',
              venueState: '   ',
            },
          },
        })
      );
    });

    expect(previewRegion).toHaveTextContent('Evelyn & Frank');
    expect(previewRegion).not.toHaveTextContent('Ignored');
    expect(previewRegion).not.toHaveTextContent('Designed with');
  });

  it('syncs measured Navbar height into --header-h and scopes inline isPreview renders locally', () => {
    let resizeCallbacks: ResizeObserverCallback[] = [];
    const originalResizeObserver = global.ResizeObserver;
    global.ResizeObserver = jest.fn().mockImplementation((cb: ResizeObserverCallback) => {
      resizeCallbacks.push(cb);
      return {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect: jest.fn(),
      };
    });

    try {
      mockPathname = '/';
      window.history.replaceState({}, '', '/');
      document.documentElement.removeAttribute('style');

      const { unmount } = render(
        <RootLayoutClient config={mockConfig}>
          <div>Host content</div>
        </RootLayoutClient>
      );

      const hostHeader = screen.getByTestId('navbar');
      Object.defineProperty(hostHeader, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 768,
          bottom: 225,
          width: 768,
          height: 225,
          toJSON: () => ({}),
        }),
      });

      act(() => {
        resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
      });

      expect(document.documentElement.style.getPropertyValue('--header-h')).toBe('225px');

      // Render an inline preview alongside the host layout and verify it keeps local --header-h without clobbering 225px
      const inlinePreview = render(
        <RootLayoutClient config={mockConfig} isPreview>
          <div>Inline preview content</div>
        </RootLayoutClient>
      );

      const previewHeader = screen.getByTestId('navbar-preview');
      Object.defineProperty(previewHeader, 'getBoundingClientRect', {
        configurable: true,
        value: () => ({
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 375,
          bottom: 65,
          width: 375,
          height: 65,
          toJSON: () => ({}),
        }),
      });

      act(() => {
        resizeCallbacks.forEach((cb) => cb([], {} as ResizeObserver));
      });

      const previewRegion = screen.getByRole('region', { name: 'Live Preview' });
      expect(previewRegion).toHaveAttribute('data-scroll-region', '');
      expect(previewRegion.style.getPropertyValue('--header-h')).toBe('65px');
      expect(document.documentElement.style.getPropertyValue('--header-h')).toBe('225px');

      inlinePreview.unmount();
      unmount();
      expect(document.documentElement.style.getPropertyValue('--header-h')).toBe('');
    } finally {
      resizeCallbacks = [];
      document.documentElement.removeAttribute('style');
      global.ResizeObserver = originalResizeObserver;
    }
  });

  it('applies dynamic CSS variable bottom clearance to SiteFooter on footer routes and MainLandmark on non-footer routes when !isPreview', () => {
    mockPathname = '/project-info';
    const { unmount } = render(
      <RootLayoutClient config={mockConfig}>
        <div>Project info content</div>
      </RootLayoutClient>
    );

    const projectInfoMain = screen.getByRole('main', { name: 'Application Content' });
    expect(projectInfoMain).toHaveClass(
      'pb-[calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px))]'
    );
    expect(projectInfoMain).not.toHaveClass('pb-16', 'pb-28');
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    unmount();

    mockPathname = '/things-to-do';
    const secondaryRender = render(
      <RootLayoutClient config={mockConfig}>
        <div>Things to do content</div>
      </RootLayoutClient>
    );
    const secondaryMain = screen.getByRole('main', { name: 'Application Content' });
    expect(secondaryMain).not.toHaveClass(
      'pb-[calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px))]'
    );
    const secondaryFooter = screen.getByRole('contentinfo');
    expect(secondaryFooter).toHaveClass(
      'pb-[max(2.5rem,calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px)))]'
    );
    expect(secondaryFooter).not.toHaveClass('pb-16', 'pb-28');
    secondaryRender.unmount();

    mockPathname = '/';
    const homeRender = render(
      <RootLayoutClient config={mockConfig}>
        <div>Home content</div>
      </RootLayoutClient>
    );
    const footer = screen.getByRole('contentinfo');
    expect(footer).toHaveClass(
      'pb-[max(2.5rem,calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px)))]'
    );
    expect(footer).not.toHaveClass('pb-16', 'pb-28');
    homeRender.unmount();

    mockPathname = '/things-to-do';
    const previewRender = render(
      <RootLayoutClient config={mockConfig} isPreview>
        <div>Preview content</div>
      </RootLayoutClient>
    );
    const previewRegion = screen.getByRole('region', { name: 'Live Preview' });
    expect(previewRegion).not.toHaveClass(
      'pb-[calc(var(--sticky-bottom-extra,0px)+var(--focus-scroll-clearance,8px))]'
    );
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    previewRender.unmount();
  });

  it('forwards initialGuestSessionStatus to Navbar during dynamic SSR and omits it when isStaticExport is true', () => {
    mockPathname = '/';
    const { rerender } = render(
      <RootLayoutClient config={mockConfig} initialGuestSessionStatus="invitation">
        <div>Home content</div>
      </RootLayoutClient>
    );

    expect(screen.getByTestId('navbar')).toHaveAttribute(
      'data-initial-guest-session-status',
      'invitation'
    );

    rerender(
      <RootLayoutClient
        config={mockConfig}
        isStaticExport
        initialGuestSessionStatus="invitation"
      >
        <div>Static demo content</div>
      </RootLayoutClient>
    );

    expect(screen.getByTestId('navbar')).toHaveAttribute(
      'data-initial-guest-session-status',
      ''
    );
  });
});
