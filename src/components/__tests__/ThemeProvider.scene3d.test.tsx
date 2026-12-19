import { render, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider, useTheme } from '../ThemeProvider';

describe('ThemeProvider 3D Physics and Canvas Material Token Parsing', () => {
  function ThreeDTestComponent() {
    const { physics, extrusion, lighting, glowFilter } = useTheme();
    return (
      <div
        data-testid="3d-theme-data"
        data-break-threshold={physics.breakForceThreshold}
        data-return-force={physics.returnForceMultiplier}
        data-extrusion-depth={extrusion.depth}
        data-bevel-enabled={String(extrusion.bevelEnabled)}
        data-ambient-intensity={lighting.ambientIntensity}
        data-glow-filter={glowFilter}
      />
    );
  }

  it('exposes default 3D tokens for classic preset', () => {
    const { getByTestId } = render(
      <ThemeProvider config={{ themePreset: 'classic' }}>
        <ThreeDTestComponent />
      </ThemeProvider>
    );
    const el = getByTestId('3d-theme-data');
    expect(el.getAttribute('data-break-threshold')).toBe('200');
    expect(el.getAttribute('data-return-force')).toBe('15');
    expect(el.getAttribute('data-extrusion-depth')).toBe('1.3');
    expect(el.getAttribute('data-bevel-enabled')).toBe('true');
    expect(el.getAttribute('data-ambient-intensity')).toBe('0.8');
    expect(el.getAttribute('data-glow-filter')).toContain('drop-shadow');
  });

  it('parses custom themeTokens overrides for physics and extrusion parameters', () => {
    const { getByTestId } = render(
      <ThemeProvider
        config={{
          themePreset: 'modern',
          themeTokens: {
            '--3d-physics-break-force-threshold': '350',
            '--3d-physics-return-force-multiplier': '25',
            '--3d-extrusion-depth': '2.0',
            '--3d-extrusion-bevel-enabled': 'false',
            '--3d-light-ambient-intensity': '1.5',
            '--glow-filter': 'drop-shadow(0 0 20px #ff0055)',
          },
        }}
      >
        <ThreeDTestComponent />
      </ThemeProvider>
    );
    const el = getByTestId('3d-theme-data');
    expect(el.getAttribute('data-break-threshold')).toBe('350');
    expect(el.getAttribute('data-return-force')).toBe('25');
    expect(el.getAttribute('data-extrusion-depth')).toBe('2');
    expect(el.getAttribute('data-bevel-enabled')).toBe('false');
    expect(el.getAttribute('data-ambient-intensity')).toBe('1.5');
    expect(el.getAttribute('data-glow-filter')).toBe('drop-shadow(0 0 20px #ff0055)');
  });

  it('clamps extreme and non-finite legacy --3d-* tokens to safe finite budgets', () => {
    function Full3DProbe() {
      const { metalness, roughness, envMapIntensity, extrusion, lighting, physics } = useTheme();
      return (
        <div
          data-testid="clamped-3d-probe"
          data-metalness={metalness}
          data-roughness={roughness}
          data-env-map={envMapIntensity}
          data-depth={extrusion.depth}
          data-bevel-segments={extrusion.bevelSegments}
          data-ambient={lighting.ambientIntensity}
          data-directional={lighting.directionalIntensity}
          data-break-threshold={physics.breakForceThreshold}
        />
      );
    }

    const { getByTestId } = render(
      <ThemeProvider
        config={{
          themePreset: 'classic',
          themeTokens: {
            '--3d-metalness': '999',
            '--3d-roughness': '-5',
            '--3d-env-map-intensity': 'Infinity',
            '--3d-extrusion-depth': 'NaN',
            '--3d-extrusion-bevel-segments': '5000',
            '--3d-light-ambient-intensity': '-10',
            '--3d-light-directional-intensity': '1e9',
            '--3d-physics-break-force-threshold': '999999',
          },
        }}
      >
        <Full3DProbe />
      </ThemeProvider>
    );

    const el = getByTestId('clamped-3d-probe');
    expect(el.getAttribute('data-metalness')).toBe('1');
    expect(el.getAttribute('data-roughness')).toBe('0');
    expect(el.getAttribute('data-env-map')).toBe('1.2');
    expect(el.getAttribute('data-depth')).toBe('1.3');
    expect(el.getAttribute('data-bevel-segments')).toBe('8');
    expect(el.getAttribute('data-ambient')).toBe('0');
    expect(el.getAttribute('data-directional')).toBe('3');
    expect(el.getAttribute('data-break-threshold')).toBe('500');
  });

  it('prefers canonical scene3dConfig over legacy --3d-* tokens while falling back to --3d-* tokens for absent fields', () => {
    function PrecedenceProbe() {
      const { metalness, roughness, extrusion, lighting, scene3d, scene3dConfig } = useTheme();
      return (
        <div
          data-testid="scene3d-precedence-probe"
          data-canonical-asset={scene3dConfig.asset ?? ''}
          data-scene-asset={scene3d.asset}
          data-scene-animation={scene3d.animation}
          data-scene-lighting={scene3d.lighting}
          data-scene-backdrop={scene3d.backdrop}
          data-metalness={metalness}
          data-roughness={roughness}
          data-bevel-segments={extrusion.bevelSegments}
          data-depth={extrusion.depth}
          data-ambient={lighting.ambientIntensity}
        />
      );
    }

    const { getByTestId } = render(
      <ThemeProvider
        config={{
          themePreset: 'classic',
          themeTokens: {
            '--3d-metalness': '0.3',
            '--3d-roughness': '0.4',
            '--3d-extrusion-depth': '2.2',
            '--3d-extrusion-bevel-segments': '2',
            '--3d-scene-backdrop': 'midnight-petals',
          },
          scene3dConfig: {
            schemaVersion: 1,
            asset: 'interlocked-rings',
            animation: 'heartbeat-pulse',
            lightingPreset: 'golden-hour-garden',
            material: { metalness: 0.75, envMapIntensity: 2.1 },
            extrusion: { bevelSegments: 7 },
            lighting: { ambientIntensity: 1.25 },
          },
        }}
      >
        <PrecedenceProbe />
      </ThemeProvider>
    );

    const el = getByTestId('scene3d-precedence-probe');
    expect(el.getAttribute('data-canonical-asset')).toBe('interlocked-rings');
    // Canonical scene3dConfig wins over legacy --3d-* tokens when both are present
    expect(el.getAttribute('data-metalness')).toBe('0.75');
    expect(el.getAttribute('data-bevel-segments')).toBe('7');
    expect(el.getAttribute('data-ambient')).toBe('1.25');
    expect(el.getAttribute('data-scene-asset')).toBe('interlocked-rings');
    expect(el.getAttribute('data-scene-animation')).toBe('heartbeat-pulse');
    expect(el.getAttribute('data-scene-lighting')).toBe('golden-hour-garden');
    // Legacy --3d-* tokens still fill absent fields in scene3dConfig
    expect(el.getAttribute('data-roughness')).toBe('0.4');
    expect(el.getAttribute('data-depth')).toBe('2.2');
    expect(el.getAttribute('data-scene-backdrop')).toBe('midnight-petals');
  });

  it('updates 3D tokens in real time via DRAFT_UPDATE messages and restores defaults when cleared', () => {
    const originalParent = window.parent;
    Object.defineProperty(window, 'parent', { writable: true, value: {} });

    try {
      const { getByTestId } = render(
        <ThemeProvider config={{ themePreset: 'classic' }}>
          <ThreeDTestComponent />
        </ThemeProvider>
      );

      const el = getByTestId('3d-theme-data');
      expect(el.getAttribute('data-extrusion-depth')).toBe('1.3');
      expect(el.getAttribute('data-bevel-enabled')).toBe('true');
      expect(el.getAttribute('data-ambient-intensity')).toBe('0.8');

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: 'https://evil.example.com',
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                themePreset: 'classic',
                themeTokens: {
                  '--3d-extrusion-depth': '2.8',
                },
              },
            },
          })
        );
      });

      expect(el.getAttribute('data-extrusion-depth')).toBe('1.3');

      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                themePreset: 'classic',
                themeTokens: {
                  '--3d-extrusion-depth': '2.2',
                  '--3d-extrusion-bevel-enabled': 'false',
                  '--3d-light-ambient-intensity': '1.4',
                  '--3d-physics-break-force-threshold': '320',
                },
              },
            },
          })
        );
      });

      expect(el.getAttribute('data-extrusion-depth')).toBe('2.2');
      expect(el.getAttribute('data-bevel-enabled')).toBe('false');
      expect(el.getAttribute('data-ambient-intensity')).toBe('1.4');
      expect(el.getAttribute('data-break-threshold')).toBe('320');

      // Reset to theme defaults (empty themeTokens)
      act(() => {
        window.dispatchEvent(
          new MessageEvent('message', {
            origin: window.location.origin,
            data: {
              type: 'DRAFT_UPDATE',
              draftType: 'config',
              draftData: {
                themePreset: 'classic',
                themeTokens: {},
              },
            },
          })
        );
      });

      expect(el.getAttribute('data-extrusion-depth')).toBe('1.3');
      expect(el.getAttribute('data-bevel-enabled')).toBe('true');
      expect(el.getAttribute('data-ambient-intensity')).toBe('0.8');
      expect(el.getAttribute('data-break-threshold')).toBe('200');
    } finally {
      Object.defineProperty(window, 'parent', { writable: true, value: originalParent });
    }
  });
});
