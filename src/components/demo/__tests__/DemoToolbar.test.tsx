import { useEffect, useLayoutEffect, useState } from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from '@/components/ThemeProvider';
import { getServerExportTokens, THEME_PRESET_KEYS } from '@/lib/theme/presets';
import { ToastProvider } from '@/components/ui/ToastProvider';
import RootLayoutClient from '@/components/layout/RootLayoutClient';
import { useOptionalDemo } from '@/components/demo/DemoContext';
import { checkAdminClient } from '@/core/auth/auth.client';
import { isStaticDemoRuntimeActive } from '@/lib/staticDemo/runtime';
import { APP_DEFAULTS } from '@/lib/config';
import { PublicAppConfigSchema } from '@/features/content';

expect.extend(toHaveNoViolations);

let mockPathname = '/';
const mockPush = jest.fn();

jest.mock('next/navigation', () => ({
  usePathname: () => mockPathname,
  useRouter: () => ({
    push: mockPush,
    replace: jest.fn(),
    refresh: jest.fn(),
  }),
}));

jest.mock('@/components/ui/GlobalRadialGlow', () => ({
  GlobalRadialGlow: () => <div data-testid="global-glow" />,
}));

const baseConfig = PublicAppConfigSchema.strip().parse({
  ...APP_DEFAULTS,
  latitude: 0,
  longitude: 0,
  partner1Name: 'Alex',
  partner2Name: 'Taylor',
  weddingDate: new Date('2026-10-18T16:00:00Z'),
  venueName: 'The Grand Conservatory',
  venueCity: 'Chicago',
  venueState: 'IL',
  timezone: 'America/Chicago',
  baseUrl: 'https://alexandtaylor2026.wedding',
  contactEmail: 'hello@alexandtaylor2026.wedding',
  colorPrimary: '#9f1239',
  colorSecondary: '#fff1f2',
  themePreset: 'classic',
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
});

function DemoConsumerProbe() {
  const demo = useOptionalDemo();
  const { themePreset, themePrimary } = useTheme();
  return (
    <div data-testid="demo-probe">
      <span data-testid="probe-persona">{demo?.persona ?? 'none'}</span>
      <span data-testid="probe-archetype">{demo?.archetype ?? 'none'}</span>
      <span data-testid="probe-theme">{themePreset}</span>
      <span data-testid="probe-primary">{themePrimary}</span>
      <span data-testid="probe-first-item">
        {demo?.activeDataset.registryItems[0]?.name ?? 'none'}
      </span>
      <span data-testid="probe-first-party">
        {demo?.activeDataset.weddingParty[0]?.name ?? 'none'}
      </span>
      <span data-testid="probe-first-attraction">
        {demo?.activeDataset.attractions[0]?.name ?? 'none'}
      </span>
      <span data-testid="probe-first-table">
        {demo?.activeDataset.seatingTables[0]?.name ?? 'none'}
      </span>
      <span data-testid="probe-first-code">
        {demo?.activeDataset.guests[0]?.code ?? 'none'}
      </span>
    </div>
  );
}

function ChildMountFetchProbe() {
  const [cardEnabled, setCardEnabled] = useState<string>('pending');

  useEffect(() => {
    let active = true;
    void fetch('/api/registry/capabilities')
      .then((res) => res.json())
      .then((payload: { cardCheckoutEnabled?: boolean }) => {
        if (active) {
          setCardEnabled(String(Boolean(payload.cardCheckoutEnabled)));
        }
      })
      .catch(() => {
        if (active) {
          setCardEnabled('error');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return <div data-testid="child-mount-caps">{cardEnabled}</div>;
}

function ColdStartWeatherChild() {
  const [forecastCount, setForecastCount] = useState<string>('pending');

  useLayoutEffect(() => {
    let active = true;
    void fetch('/api/weather')
      .then((res) => res.json())
      .then((payload: { daily?: { time?: string[] } }) => {
        if (active) {
          setForecastCount(String(payload.daily?.time?.length ?? 0));
        }
      })
      .catch(() => {
        if (active) {
          setForecastCount('error');
        }
      });
    return () => {
      active = false;
    };
  }, []);

  return <div data-testid="cold-start-weather-days">{forecastCount}</div>;
}

function renderDemoShell(isStaticExport = true, extraChild?: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ToastProvider>
          <RootLayoutClient config={baseConfig} isStaticExport={isStaticExport}>
            <DemoConsumerProbe />
            {extraChild}
          </RootLayoutClient>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe('DemoToolbar & DemoProvider', () => {
  const originalBasePath = process.env.NEXT_PUBLIC_BASE_PATH;
  const originalShowcasePortals = process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;

  beforeEach(() => {
    mockPathname = '/';
    mockPush.mockReset();
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    window.localStorage.clear();
    delete process.env.NEXT_PUBLIC_BASE_PATH;
    delete process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
  });

  afterEach(() => {
    if (originalBasePath === undefined) {
      delete process.env.NEXT_PUBLIC_BASE_PATH;
    } else {
      process.env.NEXT_PUBLIC_BASE_PATH = originalBasePath;
    }
    if (originalShowcasePortals === undefined) {
      delete process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
    } else {
      process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = originalShowcasePortals;
    }
  });

  it('does not render DemoToolbar or activate demo runtime when isStaticExport is false (standalone server mode)', async () => {
    renderDemoShell(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByTestId('demo-toolbar')).not.toBeInTheDocument();
    expect(screen.queryByTestId('demo-showcase-links')).not.toBeInTheDocument();
    expect(screen.queryByTestId('demo-link-project-info')).not.toBeInTheDocument();
    expect(screen.getByTestId('probe-persona')).toHaveTextContent('none');
    expect(isStaticDemoRuntimeActive()).toBe(false);
  });

  it('installs the demo fetch interceptor before child useEffect hooks call /api/* when isStaticExport is true', async () => {
    const originalFetch = window.fetch;
    const uninterceptedCapabilitiesCalls: string[] = [];
    window.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/registry/capabilities')) {
        uninterceptedCapabilitiesCalls.push(url);
      }
      return new Response(JSON.stringify({ cardCheckoutEnabled: false }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof window.fetch;

    try {
      renderDemoShell(true, <ChildMountFetchProbe />);
      await waitFor(() => {
        expect(screen.getByTestId('child-mount-caps')).toHaveTextContent('true');
      });
      expect(uninterceptedCapabilitiesCalls).toHaveLength(0);
    } finally {
      window.fetch = originalFetch;
    }
  });

  it('intercepts child useLayoutEffect /api/weather requests synchronously on cold start before ActiveDemoProvider effects run', async () => {
    const originalFetch = window.fetch;
    const leakedNetworkCalls: string[] = [];
    window.fetch = jest.fn(async (input: RequestInfo | URL) => {
      leakedNetworkCalls.push(String(input));
      return new Response(JSON.stringify({ error: 'network leaked' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof window.fetch;

    try {
      renderDemoShell(true, <ColdStartWeatherChild />);
      await waitFor(() => {
        expect(screen.getByTestId('cold-start-weather-days')).toHaveTextContent('1');
      });
      expect(leakedNetworkCalls).toHaveLength(0);
    } finally {
      window.fetch = originalFetch;
    }
  });

  it('renders subpath-safe showcase links only when NEXT_PUBLIC_SHOWCASE_PORTALS is true while keeping Project Info and Star on GitHub persistent', async () => {
    process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';

    // Standalone static export without sibling portals mounted
    const standaloneDemo = renderDemoShell(true);
    const standaloneToggle = await screen.findByTestId('demo-toolbar-toggle');
    expect(screen.getByTestId('demo-showcase-links')).toBeInTheDocument();
    expect(screen.queryByTestId('demo-link-docs')).not.toBeInTheDocument();
    expect(screen.queryByTestId('demo-link-api')).not.toBeInTheDocument();
    expect(screen.queryByTestId('demo-link-storybook')).not.toBeInTheDocument();
    expect(screen.getByTestId('demo-link-project-info')).toHaveAttribute('href', '/project-info');
    expect(screen.getByTestId('demo-link-project-info')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('demo-link-github')).toHaveAttribute(
      'href',
      'https://github.com/fderuiter/wedding_website'
    );

    // Collapsed standalone demo still keeps Project Info and Star on GitHub visible
    fireEvent.click(standaloneToggle);
    expect(standaloneToggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('demo-link-project-info')).toBeVisible();
    expect(screen.getByTestId('demo-link-project-info')).toHaveAttribute('href', '/project-info');
    expect(screen.getByTestId('demo-link-github')).toBeVisible();
    fireEvent.click(standaloneToggle);
    standaloneDemo.unmount();

    // Unified GitHub Pages bundle with sibling portals mounted
    process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = 'true';
    const { unmount } = renderDemoShell(true);

    const assertShowcaseLinks = (expectedPrefix: string) => {
      const docsLink = screen.getByTestId('demo-link-docs');
      const apiLink = screen.getByTestId('demo-link-api');
      const storybookLink = screen.getByTestId('demo-link-storybook');
      const projectInfoLink = screen.getByTestId('demo-link-project-info');
      const githubLink = screen.getByTestId('demo-link-github');

      expect(screen.queryByTestId('demo-portal-link')).not.toBeInTheDocument();
      expect(screen.getAllByRole('link', { name: /Docs Portal/i })).toHaveLength(1);

      expect(docsLink).toHaveAttribute('href', `${expectedPrefix}/`);
      expect(docsLink).toHaveAttribute('data-static-demo-bypass', 'true');
      expect(apiLink).toHaveAttribute('href', `${expectedPrefix}/api/`);
      expect(apiLink).toHaveAttribute('data-static-demo-bypass', 'true');
      expect(storybookLink).toHaveAttribute('href', `${expectedPrefix}/storybook/`);
      expect(storybookLink).toHaveAttribute('data-static-demo-bypass', 'true');
      expect(storybookLink).toHaveAttribute('target', '_blank');
      expect(storybookLink).toHaveAttribute('rel', 'noopener noreferrer');

      expect(projectInfoLink).toHaveAttribute('href', '/project-info');
      expect(projectInfoLink).toHaveTextContent(/Project Info/i);

      expect(githubLink).toHaveAttribute('href', 'https://github.com/fderuiter/wedding_website');
      expect(githubLink).toHaveAttribute('data-static-demo-bypass', 'true');
      expect(githubLink).toHaveAttribute('target', '_blank');
      expect(githubLink).toHaveAttribute('rel', 'noopener noreferrer');
      expect(githubLink).toHaveTextContent(/Star on GitHub.*\(opens in a new tab\)/i);
    };

    // Expanded state on repository subpath
    const toggleBtn = await screen.findByTestId('demo-toolbar-toggle');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    assertShowcaseLinks('/wedding_website');

    // Collapsed state on repository subpath
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    assertShowcaseLinks('/wedding_website');

    unmount();
    delete process.env.NEXT_PUBLIC_BASE_PATH;
    renderDemoShell(true);
    await screen.findByTestId('demo-toolbar-toggle');
    assertShowcaseLinks('');
  });

  it('renders DemoToolbar with Invited Guest active by default and persists visitor selections across remounts', async () => {
    const { unmount } = renderDemoShell(true);

    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'false');

    // Switch archetype and collapse toolbar
    fireEvent.change(screen.getByTestId('demo-archetype-select'), {
      target: { value: 'destination' },
    });
    const toggleBtn = screen.getByTestId('demo-toolbar-toggle');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

    unmount();

    // Remount on another route and confirm persistence
    mockPathname = '/registry';
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    expect(screen.getByTestId('probe-archetype')).toHaveTextContent('destination');

    // Expand toolbar again
    fireEvent.click(screen.getByTestId('demo-toolbar-toggle'));
    expect(screen.getByTestId('demo-archetype-select')).toHaveValue('destination');
  });

  it('switches to Couple Admin to unlock Dashboard links and checkAdminClient(), and returns to Invited Guest on Navbar Logout', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    expect(await checkAdminClient()).toBe(false);
    expect(screen.queryByRole('link', { name: /^Dashboard$/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('demo-persona-admin'));

    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');
    expect(await checkAdminClient()).toBe(true);
    expect(screen.getAllByRole('link', { name: /^Dashboard$/i })[0]).toHaveAttribute(
      'href',
      '/admin/dashboard'
    );

    const logoutButtons = screen.getAllByRole('button', { name: /Logout/i });
    fireEvent.click(logoutButtons[0]);

    await waitFor(async () => {
      expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
      expect(await checkAdminClient()).toBe(false);
    });
  });

  it('switches to First-Run Setup and walks through all 5 SetupWizard steps locally without server requests', async () => {
    const fetchSpy = jest.spyOn(window, 'fetch');
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');

    // Step 1: Unlock wizard (DemoSetupSlot renders LazySetupWizard on demand)
    const passwordInput = await screen.findByLabelText(/Admin Password/i);
    expect(passwordInput).toBeInTheDocument();
    fireEvent.change(passwordInput, {
      target: { value: 'demo-showcase-pass' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Continue$/i }));

    // Step 2: The Essentials
    expect(await screen.findByText(/Step 2: The Essentials/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Partner 1$/i), {
      target: { value: 'Jordan' },
    });
    fireEvent.change(screen.getByLabelText(/^Partner 2$/i), {
      target: { value: 'Casey' },
    });
    fireEvent.change(screen.getByLabelText(/Site URL/i), {
      target: { value: 'https://jordanandcasey2026.wedding' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^Next Step$/i }));

    // Step 3: Sample Data Selection
    expect(await screen.findByText(/Step 3: Sample Data Selection/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Populate Sample Data & Continue/i }));

    // Step 4: Guest List Import
    expect(await screen.findByText(/Step 4: Guest List Import/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Skip for Now/i }));

    // Step 5: Review & Finish Setup
    expect(await screen.findByText(/Step 5: Review & Finish Setup/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Finish Setup & Go to Dashboard/i }));

    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard');

    // Confirm zero calls to /api/admin/setup were sent
    const setupCalls = fetchSpy.mock.calls.filter(([input]) =>
      String(input).includes('/api/admin/setup')
    );
    expect(setupCalls).toHaveLength(0);
    fetchSpy.mockRestore();
  });

  it('switches live across all 3 wedding archetypes and all 5 visual theme presets', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    // Classic defaults
    expect(screen.getByTestId('probe-first-item')).toHaveTextContent('KitchenAid Stand Mixer');
    expect(screen.getByTestId('probe-first-code')).toHaveTextContent('SMITH2026');

    // Destination archetype
    fireEvent.change(screen.getByTestId('demo-archetype-select'), {
      target: { value: 'destination' },
    });
    expect(screen.getByTestId('probe-first-item')).toHaveTextContent('Hardside Spinner Luggage Set');
    expect(screen.getByTestId('probe-first-party')).toHaveTextContent('Jordan Lee');
    expect(screen.getByTestId('probe-first-attraction')).toHaveTextContent(
      'Oceanview Palms Resort & Spa'
    );
    expect(screen.getByTestId('probe-first-table')).toHaveTextContent('Sunset Terrace Cabana');
    expect(screen.getByTestId('probe-first-code')).toHaveTextContent('RODRIGUEZ2026');

    // Romantic archetype
    fireEvent.change(screen.getByTestId('demo-archetype-select'), {
      target: { value: 'romantic' },
    });
    expect(screen.getByTestId('probe-first-item')).toHaveTextContent('Handcrafted Oak Serving Board');
    expect(screen.getByTestId('probe-first-code')).toHaveTextContent('GRANDPARENTS2026');

    // Switch through all 5 theme presets
    for (const preset of THEME_PRESET_KEYS) {
      const expectedPrimary = getServerExportTokens(preset).colorPrimary;
      fireEvent.change(screen.getByTestId('demo-theme-preset-select'), {
        target: { value: preset },
      });
      expect(screen.getByTestId('probe-theme')).toHaveTextContent(preset);
      expect(screen.getByTestId('probe-primary')).toHaveTextContent(expectedPrimary);
    }
  });

  it('resets local overrides, persona, archetype, and theme preset when clicking Reset Demo', async () => {
    window.localStorage.setItem('setup_wizard_draft', JSON.stringify({ step: 4 }));
    window.localStorage.setItem('isAdminLoggedIn', 'true');

    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('demo-persona-admin'));
    fireEvent.change(screen.getByTestId('demo-archetype-select'), {
      target: { value: 'romantic' },
    });
    fireEvent.change(screen.getByTestId('demo-theme-preset-select'), {
      target: { value: 'editorial' },
    });

    fireEvent.click(screen.getByTestId('demo-reset-button'));

    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('probe-archetype')).toHaveTextContent('classic');
    expect(screen.getByTestId('probe-theme')).toHaveTextContent('classic');
    expect(window.localStorage.getItem('setup_wizard_draft')).toBeNull();
    expect(window.localStorage.getItem('isAdminLoggedIn')).toBeNull();
  });

  it('renders nothing when demo mode is disabled and announces copied sample invite code via pre-mounted LiveStatusRegion without moving focus', async () => {
    const writeTextMock = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const disabledView = renderDemoShell(false);
    expect(screen.queryByTestId('demo-toolbar')).not.toBeInTheDocument();
    disabledView.unmount();

    const { unmount } = renderDemoShell(true);
    const copyButton = await screen.findByTestId('demo-sample-code-button');
    const liveStatus = screen.getByTestId('demo-copy-code-status');
    expect(liveStatus).toHaveAttribute('role', 'status');
    expect(liveStatus).toHaveAttribute('aria-live', 'polite');
    expect(liveStatus).toHaveAttribute('aria-atomic', 'true');
    expect(liveStatus).toHaveClass('sr-only');
    expect(liveStatus).toHaveTextContent('');

    copyButton.focus();
    fireEvent.click(copyButton);
    expect(writeTextMock).toHaveBeenCalledWith('SMITH2026');

    await waitFor(() => {
      expect(liveStatus).toHaveTextContent('Invite code SMITH2026 copied to clipboard.');
    });
    expect(copyButton).toHaveFocus();

    const clearTimeoutSpy = jest.spyOn(global, 'clearTimeout');
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();
    clearTimeoutSpy.mockRestore();
  });

  it('has zero axe accessibility violations in light and dark modes', async () => {
    const { container } = renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();
    const lightResults = await axe(container);
    expect(lightResults).toHaveNoViolations();

    document.documentElement.classList.add('dark');
    const darkResults = await axe(container);
    expect(darkResults).toHaveNoViolations();
    document.documentElement.classList.remove('dark');
  });

  it('renders flagship Explore quick links and activates admin persona before navigating to Seating Chart', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    const exploreNav = screen.getByTestId('demo-explore-links');
    expect(exploreNav).toBeInTheDocument();
    expect(screen.getByTestId('demo-explore-heart')).toHaveAttribute('href', '/heart');
    expect(screen.getByTestId('demo-explore-registry')).toHaveAttribute('href', '/registry');
    const seatingLink = screen.getByTestId('demo-explore-seating');
    expect(seatingLink).toHaveAttribute('href', '/admin/dashboard/seating-chart');

    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(seatingLink);

    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    expect(await checkAdminClient()).toBe(true);
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/admin/dashboard/seating-chart');
  });

  it('exits setup mode to guest and navigates when clicking Interactive 3D or Gift Registry', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    // Switch to setup mode and click Interactive 3D
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('demo-explore-heart'));
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/heart');

    // Switch back to setup mode and click Gift Registry
    mockPush.mockClear();
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('demo-explore-registry'));
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/registry');
  });

  it('exits setup mode and hides aria-current while in setup mode when already on /heart or /registry', async () => {
    mockPathname = '/heart';
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    const heartLink = screen.getByTestId('demo-explore-heart');
    expect(heartLink).toHaveAttribute('aria-current', 'page');

    // Entering setup mode clears aria-current on Explore links
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');
    expect(heartLink).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('demo-explore-registry')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('demo-explore-seating')).not.toHaveAttribute('aria-current');

    // Clicking the same route Explore link still exits setup mode and restores aria-current
    fireEvent.click(heartLink);
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledWith('/heart');
    expect(heartLink).toHaveAttribute('aria-current', 'page');
  });

  it('exits setup mode without router.push on modifier or middle clicks of non-admin Explore links', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    // Modifier click (Cmd/Meta) in setup mode
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('demo-explore-heart'), { metaKey: true });
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).not.toHaveBeenCalled();

    // Middle click (button: 1) in setup mode
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(screen.getByTestId('demo-persona-setup')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('demo-explore-registry'), { button: 1 });
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps admin persona when clicking Interactive 3D or Gift Registry in admin mode', async () => {
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('demo-persona-admin'));
    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    mockPush.mockClear();

    fireEvent.click(screen.getByTestId('demo-explore-heart'));
    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('demo-explore-registry'));
    expect(screen.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('navigates back to / when switching to Invited Guest from an /admin route and stays on /admin when already there', async () => {
    mockPathname = '/admin/dashboard/seating-chart';
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    // Selecting admin while already on /admin should not trigger redundant redirect
    fireEvent.click(screen.getByTestId('demo-persona-admin'));
    expect(mockPush).not.toHaveBeenCalled();

    // Selecting guest from /admin redirects to /
    fireEvent.click(screen.getByTestId('demo-persona-guest'));
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('defaults DemoToolbar to collapsed on mobile viewports (< 768px) with empty localStorage while keeping Star on GitHub visible', async () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });

    try {
      renderDemoShell(true);
      const toggleBtn = await screen.findByTestId('demo-toolbar-toggle');
      expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByTestId('demo-explore-links')).not.toBeInTheDocument();
      expect(screen.getByTestId('demo-link-project-info')).toBeVisible();
      expect(screen.getByTestId('demo-link-project-info')).toHaveAttribute('href', '/project-info');
      expect(screen.getByTestId('demo-link-github')).toBeVisible();
      expect(screen.getByTestId('demo-link-github')).toHaveAttribute(
        'href',
        'https://github.com/fderuiter/wedding_website'
      );
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalInnerWidth,
      });
    }
  });

  it('resolves the single Docs Portal link across GitHub Pages subpath base paths and sets staticDemo document attribute', async () => {
    const prevBase = process.env.NEXT_PUBLIC_BASE_PATH;
    const prevShowcasePortals = process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
    try {
      process.env.NEXT_PUBLIC_BASE_PATH = '/wedding_website/demo';
      process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = 'true';
      const { unmount } = renderDemoShell(true);
      expect(await screen.findByTestId('demo-link-docs')).toHaveAttribute(
        'href',
        '/wedding_website/'
      );
      expect(screen.queryByTestId('demo-portal-link')).not.toBeInTheDocument();
      expect(document.documentElement.dataset.staticDemo).toBe('true');
      unmount();
      expect(document.documentElement.dataset.staticDemo).toBeUndefined();
    } finally {
      if (prevBase === undefined) {
        delete process.env.NEXT_PUBLIC_BASE_PATH;
      } else {
        process.env.NEXT_PUBLIC_BASE_PATH = prevBase;
      }
      if (prevShowcasePortals === undefined) {
        delete process.env.NEXT_PUBLIC_SHOWCASE_PORTALS;
      } else {
        process.env.NEXT_PUBLIC_SHOWCASE_PORTALS = prevShowcasePortals;
      }
    }
  });

  it('marks demo-link-project-info with aria-current="page" on /project-info and exits setup mode when clicked', async () => {
    mockPathname = '/project-info/';
    renderDemoShell(true);
    expect(await screen.findByTestId('demo-toolbar')).toBeInTheDocument();

    const projectInfoLink = screen.getByTestId('demo-link-project-info');
    expect(projectInfoLink).toHaveAttribute('href', '/project-info');
    expect(projectInfoLink).toHaveAttribute('aria-current', 'page');

    // Entering setup mode clears aria-current; clicking exits setup mode and navigates to /project-info
    fireEvent.click(screen.getByTestId('demo-persona-setup'));
    expect(projectInfoLink).not.toHaveAttribute('aria-current');

    fireEvent.click(projectInfoLink);
    expect(screen.getByTestId('demo-persona-guest')).toHaveAttribute('aria-pressed', 'true');
    expect(mockPush).toHaveBeenCalledWith('/project-info');
    expect(projectInfoLink).toHaveAttribute('aria-current', 'page');
  });
});
