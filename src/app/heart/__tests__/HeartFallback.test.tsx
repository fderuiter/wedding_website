import { render, screen, fireEvent } from '@testing-library/react';
import { ThemeProvider } from '@/components/ThemeProvider';
import HeartClient from '../HeartClient';

describe('HeartClient Theme-Aware 2D WebGL Fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport = false;
  });

  afterEach(() => {
    delete (window as Window & { __mockWebGLSupport?: boolean }).__mockWebGLSupport;
  });

  it('renders a theme-and-lighting-aware 2D fallback with keyboard movement, pointer drag, pause/reduced-motion classes, and empty partner name handling', () => {
    const { rerender } = render(
      <ThemeProvider
        config={{
          themePreset: 'romantic',
          colorPrimary: '#9D174D',
          colorSecondary: '#DB2777',
          themeTokens: {
            '--3d-light-ambient-intensity': '1.1',
            '--3d-light-directional-intensity': '2.1',
            '--3d-metalness': '0.85',
            '--3d-roughness': '0.25',
          },
        }}
      >
        <HeartClient partner1Name="Abbi" partner2Name="Fred" />
      </ThemeProvider>,
    );

    const scene = screen.getByTestId('webgl-fallback-scene');
    expect(scene).toHaveAttribute('data-theme-preset', 'romantic');
    expect(scene).toHaveAttribute('data-ambient-intensity', '1.1');
    expect(scene).toHaveAttribute('data-directional-intensity', '2.1');
    expect(scene).toHaveAttribute('data-metalness', '0.85');
    expect(scene).toHaveAttribute('data-roughness', '0.25');
    expect(scene).not.toHaveClass('bg-black');
    expect(scene.style.background).toContain('radial-gradient');

    const sparkles = screen.getAllByTestId('heart-ambient-sparkle');
    expect(sparkles.length).toBeGreaterThanOrEqual(4);
    for (const sparkle of sparkles) {
      expect(sparkle).toHaveClass('motion-reduce:animate-none');
    }

    const fallbackHeart = screen.getByTestId('webgl-fallback-heart');
    const fallbackSvg = fallbackHeart.querySelector('svg');
    expect(fallbackSvg).toHaveClass('animate-pulse');
    expect(fallbackSvg).toHaveClass('motion-reduce:animate-none');
    expect(fallbackSvg?.querySelectorAll('linearGradient')).toHaveLength(3);

    // Keyboard movement updates transform and live status announcement
    fireEvent.keyDown(fallbackHeart, { key: 'ArrowRight' });
    expect(fallbackHeart.style.transform).toBe('translate(20px, 0px)');
    expect(screen.getByRole('status')).toHaveTextContent('Moved right');

    fireEvent.keyDown(fallbackHeart, { key: 'ArrowUp' });
    expect(fallbackHeart.style.transform).toBe('translate(20px, -20px)');
    expect(screen.getByRole('status')).toHaveTextContent('Moved up');

    // Pointer drag updates transform smoothly
    fireEvent(
      fallbackHeart,
      Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 }), {
        pointerId: 1,
      }),
    );
    fireEvent(
      fallbackHeart,
      Object.assign(new MouseEvent('pointermove', { bubbles: true, clientX: 145, clientY: 130 }), {
        pointerId: 1,
      }),
    );
    fireEvent(
      fallbackHeart,
      Object.assign(new MouseEvent('pointerup', { bubbles: true, clientX: 145, clientY: 130 }), {
        pointerId: 1,
      }),
    );
    expect(fallbackHeart.style.transform).toBe('translate(65px, 10px)');

    // Pause halts both heart pulse and ambient sparkle animations
    fireEvent.click(screen.getByRole('button', { name: 'Pause Animation' }));
    expect(fallbackSvg).toHaveClass('animate-none');
    expect(fallbackSvg).not.toHaveClass('animate-pulse');
    for (const sparkle of screen.getAllByTestId('heart-ambient-sparkle')) {
      expect(sparkle).toHaveClass('animate-none');
    }

    // Empty partner names and missing custom tokens fall back cleanly without a stray ampersand
    rerender(
      <ThemeProvider>
        <HeartClient partner1Name="" partner2Name="" />
      </ThemeProvider>,
    );

    const defaultScene = screen.getByTestId('webgl-fallback-scene');
    expect(defaultScene).toHaveAttribute('data-theme-preset', 'classic');
    const unnamedHeart = screen.getByTestId('webgl-fallback-heart');
    expect(unnamedHeart).toHaveAttribute(
      'aria-label',
      'Interactive 2D Heart. Use arrow keys to move, or drag with mouse/touch.',
    );
    expect(unnamedHeart).not.toHaveTextContent('&');
  });

  it('prefers canonical scene3dConfig over legacy --3d-* tokens while falling back to valid --3d-* tokens for omitted fields in the 2D fallback', () => {
    render(
      <ThemeProvider
        config={{
          themePreset: 'classic',
          themeTokens: {
            '--3d-light-ambient-intensity': 'Infinity',
            '--3d-metalness': '0.2',
            '--3d-roughness': '0.45',
          },
          scene3dConfig: {
            schemaVersion: 1,
            lighting: {
              ambientIntensity: 1.4,
              directionalIntensity: 2.3,
            },
            material: {
              metalness: 0.72,
            },
          },
        }}
      >
        <HeartClient partner1Name="Abbi" partner2Name="Fred" />
      </ThemeProvider>,
    );

    const scene = screen.getByTestId('webgl-fallback-scene');
    // Canonical scene3dConfig wins over --3d-* tokens when present
    expect(scene).toHaveAttribute('data-ambient-intensity', '1.4');
    expect(scene).toHaveAttribute('data-directional-intensity', '2.3');
    expect(scene).toHaveAttribute('data-metalness', '0.72');
    // Omitted scene3dConfig fields fall back to valid legacy --3d-* tokens
    expect(scene).toHaveAttribute('data-roughness', '0.45');
  });
});
