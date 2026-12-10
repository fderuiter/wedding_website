import { render, screen, act, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider, useTheme } from '@/components/ThemeProvider';
import { DemoContext, useOptionalDemo } from '@/components/demo/DemoContext';
import ActiveDemoProvider from '@/components/demo/ActiveDemoProvider';
import { installStaticDemoFetchRouter } from '@/lib/staticDemo/runtime';
import { SCENE_3D_TOKEN_KEYS } from '@/lib/theme/scene3d';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
  usePathname: () => '/heart',
}));

function ThemeInspector() {
  const { scene3d, metalness, themePreset } = useTheme();
  const demo = useOptionalDemo();
  return (
    <div>
      <span data-testid="theme-preset">{themePreset}</span>
      <span data-testid="scene-asset">{scene3d.asset}</span>
      <span data-testid="scene-backdrop">{scene3d.backdrop}</span>
      <span data-testid="scene-metalness">{String(metalness)}</span>
      <button type="button" onClick={() => demo?.resetDemo()}>
        Reset Demo
      </button>
    </div>
  );
}

describe('ActiveDemoProvider themeTokens persistence and reset', () => {
  beforeEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
  });

  afterEach(() => {
    window.__STATIC_DEMO_INSTALLED__?.uninstall();
    localStorage.clear();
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
});
