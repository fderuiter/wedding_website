import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ThemeCustomizationSection } from '../sections/ThemeAndModulesSection';
import { Scene3DCustomizationPanel } from '@/components/admin/Scene3DCustomizationPanel';

expect.extend(toHaveNoViolations);

describe('ThemeCustomizationSection with Scene3DCustomizationPanel', () => {
  const baseProps = {
    colorPrimary: '#B91C1C',
    colorSecondary: '#B45309',
    themePreset: 'classic',
    themeTokens: {} as Record<string, string>,
    themeOverrideRows: [],
    themeTokensError: '',
    interactive3DEnabled: true,
    onPreview3DScene: jest.fn(),
    onThemeConfigChange: jest.fn(),
    onAddThemeOverride: jest.fn(),
    onUpdateThemeOverride: jest.fn(),
    onRemoveThemeOverride: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders Scene Presets selectors, curated 3D look cards, bounded sliders, bevel toggle, and passes axe', async () => {
    const { container } = render(<ThemeCustomizationSection {...baseProps} />);

    expect(screen.getByRole('heading', { name: /Interactive 3D Scene/i })).toBeInTheDocument();
    expect(screen.getByTestId('scene-presets-section')).toBeInTheDocument();
    expect(screen.getByLabelText('Asset')).toHaveValue('extruded-heart');
    expect(screen.getByLabelText('Motion')).toHaveValue('classic-spin');
    expect(screen.getByLabelText('Lighting')).toHaveValue('candlelight-studio');
    expect(screen.getByLabelText('Backdrop')).toHaveValue('starlight-noir');

    expect(screen.getByRole('button', { name: /Classic Gold/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Soft Rose/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Crystal Minimal/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Warm Candlelight/i })).toBeInTheDocument();

    const metalnessSlider = screen.getByLabelText('Metalness');
    expect(metalnessSlider).toHaveAttribute('min', '0');
    expect(metalnessSlider).toHaveAttribute('max', '1');
    expect(metalnessSlider).toHaveAttribute('aria-valuetext', '100 percent');

    const bevelSwitch = screen.getByRole('switch', { name: /Bevel Edges/i });
    expect(bevelSwitch).toHaveAttribute('aria-checked', 'true');

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();
  });

  it('applies curated 3D presets via click and keyboard arrow navigation', () => {
    render(<ThemeCustomizationSection {...baseProps} />);

    const classicGoldBtn = screen.getByRole('button', { name: /Classic Gold/i });
    const softRoseBtn = screen.getByRole('button', { name: /Soft Rose/i });

    fireEvent.click(softRoseBtn);
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {},
      scene3dConfig: expect.objectContaining({
        schemaVersion: 1,
        material: expect.objectContaining({
          metalness: 0.35,
          roughness: 0.45,
        }),
      }),
    });

    baseProps.onThemeConfigChange.mockClear();
    classicGoldBtn.focus();
    fireEvent.keyDown(classicGoldBtn, { key: 'ArrowRight' });
    expect(softRoseBtn).toHaveFocus();
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {},
      scene3dConfig: expect.objectContaining({
        schemaVersion: 1,
        material: expect.objectContaining({
          metalness: 0.35,
        }),
      }),
    });
  });

  it('updates Scene Presets selectors and keeps scoped Reset Style and Reset Scene Presets independent', () => {
    const customTokens = {
      '--btn-radius': '0.5rem',
      '--3d-metalness': '0.6',
      '--3d-extrusion-bevel-enabled': 'false',
      '--3d-scene-asset': 'floral-crest',
      '--3d-scene-backdrop': 'blush-velvet',
    };

    render(
      <ThemeCustomizationSection
        {...baseProps}
        themeTokens={customTokens}
      />
    );

    // Scene Presets reflect saved 3D scene presets and link to /heart
    expect(screen.getByLabelText('Asset')).toHaveValue('floral-crest');
    expect(screen.getByLabelText('Motion')).toHaveValue('classic-spin');
    expect(screen.getByLabelText('Lighting')).toHaveValue('candlelight-studio');
    expect(screen.getByLabelText('Backdrop')).toHaveValue('blush-velvet');
    expect(screen.getByRole('link', { name: /Edit in 3D Studio/i })).toHaveAttribute(
      'href',
      '/heart',
    );

    // Changing a scene preset updates canonical scene3dConfig and strips --3d-* from themeTokens
    fireEvent.change(screen.getByLabelText('Motion'), { target: { value: 'gentle-float' } });
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'floral-crest',
        animation: 'gentle-float',
        backdrop: 'blush-velvet',
        material: {
          metalness: 0.6,
        },
        extrusion: {
          bevelEnabled: false,
        },
      },
    });

    // Slider update writes canonical scene3dConfig and strips --3d-* from themeTokens
    baseProps.onThemeConfigChange.mockClear();
    const ambientSlider = screen.getByLabelText('Ambient Light');
    fireEvent.change(ambientSlider, { target: { value: '1.4' } });
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: expect.objectContaining({
        schemaVersion: 1,
        asset: 'floral-crest',
        backdrop: 'blush-velvet',
        lighting: expect.objectContaining({
          ambientIntensity: 1.4,
        }),
      }),
    });

    // Bevel toggle
    baseProps.onThemeConfigChange.mockClear();
    const bevelSwitch = screen.getByRole('switch', { name: /Bevel Edges/i });
    expect(bevelSwitch).toBeEnabled();
    expect(bevelSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(bevelSwitch);
    // Turning bevel back to 'true' matches classic preset default so it is omitted sparsely
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'floral-crest',
        backdrop: 'blush-velvet',
        material: {
          metalness: 0.6,
        },
      },
    });

    // Preview 3D Scene button
    fireEvent.click(screen.getByRole('button', { name: /Preview 3D Scene/i }));
    expect(baseProps.onPreview3DScene).toHaveBeenCalledTimes(1);

    // Reset Style clears only appearance fields while preserving scene presets and non-3D tokens
    baseProps.onThemeConfigChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Reset Style/i }));
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'floral-crest',
        backdrop: 'blush-velvet',
      },
    });

    // Reset Scene Presets clears only scene preset fields while preserving custom style sliders
    baseProps.onThemeConfigChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Reset Scene Presets/i }));
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        material: {
          metalness: 0.6,
        },
        extrusion: {
          bevelEnabled: false,
        },
      },
    });
  });

  it.each([
    ['interlocked-rings', 'Interlocked Rings'],
    ['champagne-flutes', 'Champagne Flutes'],
  ] as const)(
    'disables Extrusion Depth and Bevel Edges with accessible explanations for %s',
    async (assetId, assetLabel) => {
      const { container } = render(
        <ThemeCustomizationSection
          {...baseProps}
          scene3dConfig={{
            schemaVersion: 1,
            asset: assetId,
            extrusion: {
              depth: 1.5,
              bevelEnabled: false,
            },
          }}
        />,
      );

      const depthSlider = screen.getByLabelText('Extrusion Depth');
      expect(depthSlider).toBeDisabled();
      expect(depthSlider).toHaveAttribute('aria-valuetext', '1.5 depth units');
      expect(depthSlider).toHaveAttribute('aria-describedby', 'scene3d-extrusion-depth-unsupported-note');
      expect(
        screen.getByText(new RegExp(`Not available for ${assetLabel}\\. Extrusion depth`, 'i')),
      ).toBeInTheDocument();

      const bevelSwitch = screen.getByRole('switch', { name: /Bevel Edges/i });
      expect(bevelSwitch).toBeDisabled();
      expect(bevelSwitch).toHaveAttribute('aria-checked', 'false');
      expect(bevelSwitch).toHaveAttribute(
        'aria-describedby',
        'scene3d-bevel-desc scene3d-bevel-unsupported-note',
      );
      expect(
        screen.getByText(new RegExp(`Not available for ${assetLabel}\\. Beveled edges`, 'i')),
      ).toBeInTheDocument();

      fireEvent.click(bevelSwitch);
      fireEvent.change(depthSlider, { target: { value: '2.0' } });
      expect(baseProps.onThemeConfigChange).not.toHaveBeenCalled();

      const axeResults = await axe(container);
      expect(axeResults).toHaveNoViolations();
    },
  );

  it.each(['extruded-heart', 'floral-crest', 'monogram-medallion'] as const)(
    'keeps Extrusion Depth and Bevel Edges enabled for extruded asset %s',
    (assetId) => {
      render(
        <ThemeCustomizationSection
          {...baseProps}
          scene3dConfig={{
            schemaVersion: 1,
            asset: assetId,
          }}
        />,
      );

      const depthSlider = screen.getByLabelText('Extrusion Depth');
      expect(depthSlider).toBeEnabled();
      expect(depthSlider).not.toHaveAttribute('aria-describedby');

      const bevelSwitch = screen.getByRole('switch', { name: /Bevel Edges/i });
      expect(bevelSwitch).toBeEnabled();
      expect(bevelSwitch).toHaveAttribute('aria-describedby', 'scene3d-bevel-desc');
    },
  );

  it('disables Reset Style when only scene presets are customized, and enables Reset Scene Presets', () => {
    render(
      <ThemeCustomizationSection
        {...baseProps}
        scene3dConfig={{
          schemaVersion: 1,
          asset: 'interlocked-rings',
          backdrop: 'blush-velvet',
        }}
      />
    );

    expect(screen.getByRole('button', { name: /Reset Style/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Reset Scene Presets/i })).toBeEnabled();
  });

  it('keeps compact Setup Wizard mode concise with Reset Style only and no Scene Presets strip', () => {
    const onChange = jest.fn();
    render(
      <Scene3DCustomizationPanel
        mode="compact"
        themePreset="classic"
        themeTokens={{
          '--3d-metalness': '0.5',
          '--3d-scene-asset': 'interlocked-rings',
        }}
        onChange={onChange}
      />
    );

    expect(screen.queryByTestId('scene-presets-section')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Reset Scene Presets/i })).not.toBeInTheDocument();
    const resetStyleBtn = screen.getByRole('button', { name: /Reset Style/i });
    expect(resetStyleBtn).toBeEnabled();

    fireEvent.click(resetStyleBtn);
    expect(onChange).toHaveBeenCalledWith({
      themeTokens: {},
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'interlocked-rings',
      },
    });
  });

  it('shows Preview in 3D Studio preview link and admin-preview amber notice when interactive3D module is disabled', () => {
    const onStudioLinkClick = jest.fn((e: React.MouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
    });
    render(
      <ThemeCustomizationSection
        {...baseProps}
        interactive3DEnabled={false}
        onStudioLinkClick={onStudioLinkClick}
      />
    );

    const previewLink = screen.getByRole('link', { name: /Preview in 3D Studio/i });
    expect(previewLink).toHaveAttribute('href', '/heart?preview=true');
    fireEvent.click(previewLink);
    expect(onStudioLinkClick).toHaveBeenCalledTimes(1);

    expect(
      screen.getByText(/Interactive 3D is currently turned off for guests/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/Guests cannot open/i)).toBeInTheDocument();
  });

  it.each([
    ['floral-crest', 'Floral Crest'],
    ['monogram-medallion', 'Monogram Medallion'],
  ] as const)(
    'disables Break Sensitivity with an aria-describedby note for non-breakable asset %s',
    (assetId, assetLabel) => {
      render(
        <ThemeCustomizationSection
          {...baseProps}
          scene3dConfig={{
            schemaVersion: 1,
            asset: assetId,
          }}
        />,
      );

      const breakSlider = screen.getByLabelText('Break Sensitivity');
      expect(breakSlider).toBeDisabled();
      expect(breakSlider).toHaveAttribute(
        'aria-describedby',
        'scene3d-break-sensitivity-unsupported-note',
      );
      expect(
        screen.getByText(new RegExp(`Not available for ${assetLabel}\\. Break sensitivity`, 'i')),
      ).toBeInTheDocument();

      fireEvent.change(breakSlider, { target: { value: '25' } });
      expect(baseProps.onThemeConfigChange).not.toHaveBeenCalled();
    },
  );

  it('disables Idle Spin and Pulse Speed for Still Monument and Pulse Speed only for Gentle Float and Waltz Orbit', async () => {
    const { container, rerender } = render(
      <ThemeCustomizationSection
        {...baseProps}
        scene3dConfig={{
          schemaVersion: 1,
          asset: 'floral-crest',
          animation: 'still-monument',
        }}
      />,
    );

    const idleSpinSlider = screen.getByLabelText('Idle Spin');
    const pulseSpeedSlider = screen.getByLabelText('Pulse Speed');
    const breakSlider = screen.getByLabelText('Break Sensitivity');

    expect(idleSpinSlider).toBeDisabled();
    expect(idleSpinSlider).toHaveAttribute(
      'aria-describedby',
      'scene3d-idle-spin-unsupported-note',
    );
    expect(
      screen.getByText(/Not available for Still Monument\. Idle spin applies only to animated motion presets\./i),
    ).toBeInTheDocument();

    expect(pulseSpeedSlider).toBeDisabled();
    expect(pulseSpeedSlider).toHaveAttribute(
      'aria-describedby',
      'scene3d-pulse-speed-unsupported-note',
    );
    expect(
      screen.getByText(/Not available for Still Monument\. Pulse speed applies to Classic Spin and Heartbeat Pulse\./i),
    ).toBeInTheDocument();

    expect(breakSlider).toBeDisabled();

    fireEvent.change(idleSpinSlider, { target: { value: '0.02' } });
    fireEvent.change(pulseSpeedSlider, { target: { value: '2.0' } });
    expect(baseProps.onThemeConfigChange).not.toHaveBeenCalled();

    const axeResults = await axe(container);
    expect(axeResults).toHaveNoViolations();

    for (const [animId, animLabel] of [
      ['gentle-float', 'Gentle Float'],
      ['waltz-orbit', 'Waltz Orbit'],
    ] as const) {
      rerender(
        <ThemeCustomizationSection
          {...baseProps}
          scene3dConfig={{
            schemaVersion: 1,
            asset: 'extruded-heart',
            animation: animId,
          }}
        />,
      );

      expect(screen.getByLabelText('Idle Spin')).toBeEnabled();
      expect(screen.getByLabelText('Idle Spin')).not.toHaveAttribute('aria-describedby');
      expect(screen.getByLabelText('Break Sensitivity')).toBeEnabled();
      expect(screen.getByLabelText('Pulse Speed')).toBeDisabled();
      expect(
        screen.getByText(new RegExp(`Not available for ${animLabel}\\. Pulse speed`, 'i')),
      ).toBeInTheDocument();
    }
  });
});
