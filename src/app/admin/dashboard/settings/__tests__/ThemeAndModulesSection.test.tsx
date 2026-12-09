import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { axe, toHaveNoViolations } from 'jest-axe';
import { ThemeCustomizationSection } from '../sections/ThemeAndModulesSection';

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

  it('renders curated 3D look cards, bounded sliders, bevel toggle, and passes axe', async () => {
    const { container } = render(<ThemeCustomizationSection {...baseProps} />);

    expect(screen.getByRole('heading', { name: /Interactive 3D Scene/i })).toBeInTheDocument();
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

  it('updates individual 3D sliders, toggles bevel edges, previews 3D scene, and resets only look defaults', () => {
    const customTokens = {
      '--btn-radius': '0.5rem',
      '--3d-metalness': '0.6',
      '--3d-extrusion-bevel-enabled': 'false',
      '--3d-scene-asset': 'interlocked-rings',
      '--3d-scene-backdrop': 'blush-velvet',
    };

    render(
      <ThemeCustomizationSection
        {...baseProps}
        themeTokens={customTokens}
      />
    );

    // Active Heart Scene summary strip reflects saved 3D scene presets and links to /heart
    const summaryStrip = screen.getByTestId('active-heart-scene-summary');
    expect(summaryStrip).toHaveTextContent('Active Heart Scene');
    expect(summaryStrip).toHaveTextContent('Interlocked Rings');
    expect(summaryStrip).toHaveTextContent('Blush Velvet');
    expect(screen.getByRole('link', { name: /Edit in 3D Studio/i })).toHaveAttribute(
      'href',
      '/heart',
    );
    expect(
      screen.getByText(
        /Resets finish, lighting, shape, and motion only\. Saved heart scene presets stay intact\./i,
      ),
    ).toBeInTheDocument();

    // Slider update writes canonical scene3dConfig and strips --3d-* from themeTokens
    const ambientSlider = screen.getByLabelText('Ambient Light');
    fireEvent.change(ambientSlider, { target: { value: '1.4' } });
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: expect.objectContaining({
        schemaVersion: 1,
        asset: 'interlocked-rings',
        backdrop: 'blush-velvet',
        lighting: expect.objectContaining({
          ambientIntensity: 1.4,
        }),
      }),
    });

    // Bevel toggle
    baseProps.onThemeConfigChange.mockClear();
    const bevelSwitch = screen.getByRole('switch', { name: /Bevel Edges/i });
    expect(bevelSwitch).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(bevelSwitch);
    // Turning bevel back to 'true' matches classic preset default so it is omitted sparsely
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'interlocked-rings',
        backdrop: 'blush-velvet',
        material: {
          metalness: 0.6,
        },
      },
    });

    // Preview 3D Scene button
    fireEvent.click(screen.getByRole('button', { name: /Preview 3D Scene/i }));
    expect(baseProps.onPreview3DScene).toHaveBeenCalledTimes(1);

    // Reset Look Defaults clears only appearance fields while preserving scene presets and non-3D tokens
    baseProps.onThemeConfigChange.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Reset Look Defaults/i }));
    expect(baseProps.onThemeConfigChange).toHaveBeenCalledWith({
      themeTokens: {
        '--btn-radius': '0.5rem',
      },
      scene3dConfig: {
        schemaVersion: 1,
        asset: 'interlocked-rings',
        backdrop: 'blush-velvet',
      },
    });
  });

  it('keeps Reset Look Defaults disabled when only scene presets are customized', () => {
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

    expect(screen.getByRole('button', { name: /Reset Look Defaults/i })).toBeDisabled();
  });

  it('shows an informative note when interactive3D module is disabled', () => {
    render(
      <ThemeCustomizationSection
        {...baseProps}
        interactive3DEnabled={false}
      />
    );

    expect(
      screen.getByText(/Interactive 3D is currently turned off/i)
    ).toBeInTheDocument();
  });
});
