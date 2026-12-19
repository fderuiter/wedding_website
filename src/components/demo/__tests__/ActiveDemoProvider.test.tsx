import { render, screen, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from '@/components/ThemeProvider';
import { DemoContext, useOptionalDemo } from '@/components/demo/DemoContext';
import ActiveDemoProvider from '@/components/demo/ActiveDemoProvider';
import { installStaticDemoFetchRouter } from '@/lib/staticDemo/runtime';
import { SCENE_3D_TOKEN_KEYS } from '@/lib/theme/scene3d';

const mockPush = jest.fn();
let mockPathname = '/heart';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn() }),
  usePathname: () => mockPathname,
}));

function ThemeInspector() {
  const { scene3d, metalness, themePreset } = useTheme();
  const demo = useOptionalDemo();
  return (
    <div>
      <span data-testid="theme-preset">{themePreset}</span>
      <span data-testid="persona">{demo?.persona ?? 'none'}</span>
      <span data-testid="scene-asset">{scene3d.asset}</span>
      <span data-testid="scene-backdrop">{scene3d.backdrop}</span>
      <span data-testid="scene-metalness">{String(metalness)}</span>
      <button type="button" onClick={() => demo?.setPersona('guest')}>
        Switch to Guest
      </button>
      <button type="button" onClick={() => demo?.resetDemo()}>
        Reset Demo
      </button>
    </div>
  );
}

describe('ActiveDemoProvider themeTokens persistence and reset', () => {
  beforeEach(() => {
    mockPush.mockReset();
    mockPathname = '/heart';
    window.history.pushState({}, '', '/heart');
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
  });

  afterEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
    window.history.pushState({}, '', '/');
  });

  it('forwards persisted configOverrides.themeTokens into ThemeProvider across remount and clears on resetDemo', async () => {
    installStaticDemoFetchRouter()?.updateConfigOverrides({
      themeTokens: {
        [SCENE_3D_TOKEN_KEYS.asset]: 'interlocked-rings',
        [SCENE_3D_TOKEN_KEYS.backdrop]: 'blush-velvet',
        '--3d-metalness': '0.45',
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('interlocked-rings');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('blush-velvet');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('0.45');
    });

    // Simulate full page reload by unmounting and remounting fresh providers
    unmount();

    const freshQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={freshQueryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('interlocked-rings');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('blush-velvet');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('0.45');
    });

    // Calling resetDemo clears saved themeTokens back to Classic defaults
    act(() => {
      screen.getByRole('button', { name: 'Reset Demo' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('theme-preset')).toHaveTextContent('classic');
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('extruded-heart');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('starlight-noir');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('1');
    });
  });

  it('forwards persisted configOverrides.scene3dConfig into ThemeProvider across remount and clears on resetDemo', async () => {
    installStaticDemoFetchRouter()?.updateConfigOverrides({
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'floral-crest',
        backdrop: 'midnight-petals',
        material: { metalness: 0.35 },
      },
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('floral-crest');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('midnight-petals');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('0.35');
    });

    unmount();

    const freshQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={freshQueryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('floral-crest');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('midnight-petals');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('0.35');
    });

    act(() => {
      screen.getByRole('button', { name: 'Reset Demo' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('theme-preset')).toHaveTextContent('classic');
      expect(screen.getByTestId('scene-asset')).toHaveTextContent('extruded-heart');
      expect(screen.getByTestId('scene-backdrop')).toHaveTextContent('starlight-noir');
      expect(screen.getByTestId('scene-metalness')).toHaveTextContent('1');
    });
  });

  it('promotes guest store to admin on entering /admin/dashboard, invalidates admin-registry queries, and allows switching back to guest without a promotion loop', async () => {
    // Start with a guest store installed on a public route
    const store = installStaticDemoFetchRouter();
    expect(store?.getSnapshot().persona).toBe('guest');

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const invalidateSpy = jest.spyOn(queryClient, 'invalidateQueries');

    mockPathname = '/admin/dashboard';

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('admin');
      expect(store?.getSnapshot().isAdminAuthenticated).toBe(true);
    });

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['admin-registry'] });

    // Switching back to Invited Guest navigates to '/' and stays guest (no admin promotion loop)
    act(() => {
      screen.getByRole('button', { name: 'Switch to Guest' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('guest');
      expect(store?.getSnapshot().isAdminAuthenticated).toBe(false);
    });
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('resets persona back to guest when Reset Demo is clicked after cold-loading /admin/dashboard', async () => {
    mockPathname = '/admin/dashboard';
    window.history.pushState({}, '', '/admin/dashboard');

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('admin');
    });

    act(() => {
      screen.getByRole('button', { name: 'Reset Demo' }).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('guest');
    });
    expect(mockPush).toHaveBeenCalledWith('/');
  });

  it('exits setup mode to guest without calling router.push when pathname changes', async () => {
    const store = installStaticDemoFetchRouter();
    store?.setPersona('setup');
    mockPathname = '/heart';

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    // Initial mount on /heart keeps setup persona active
    expect(screen.getByTestId('persona')).toHaveTextContent('setup');
    expect(mockPush).not.toHaveBeenCalled();

    // Navigating to a different route clears setup mode to guest without router.push
    mockPathname = '/registry';
    rerender(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('guest');
    });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('preserves setup mode on initial mount and same-URL reload when pathname does not change', async () => {
    const store = installStaticDemoFetchRouter();
    store?.setPersona('setup');
    mockPathname = '/registry';

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    expect(screen.getByTestId('persona')).toHaveTextContent('setup');

    // Simulate reloading on the same URL
    unmount();

    const freshQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={freshQueryClient}>
        <ThemeProvider config={{ themePreset: 'classic', themeTokens: {} }}>
          <ActiveDemoProvider context={DemoContext}>
            <ThemeInspector />
          </ActiveDemoProvider>
        </ThemeProvider>
      </QueryClientProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('persona')).toHaveTextContent('setup');
    });
    expect(mockPush).not.toHaveBeenCalled();
  });
});
