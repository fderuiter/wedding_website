import fs from 'fs';
import path from 'path';
import { compile } from 'tailwindcss';
import {
  generateDynamicStyles,
  generateThemeStylesheet,
  sanitizeTokenValue,
  optimizeContrast,
  hexToRgb,
  getContrastRatio,
  clearContrastCache,
} from '../stylesheet';
import { render } from '@testing-library/react';
import { ThemeProvider } from '@/components/ThemeProvider';

describe('Isomorphic Theme Stylesheet Generation', () => {
  beforeEach(() => {
    clearContrastCache();
  });

  const sampleConfig = {
    colorPrimary: '#B91C1C',
    colorSecondary: '#B45309',
    themePreset: 'classic',
    themeTokens: {
      '--btn-radius': '0.75rem',
    },
    layoutContainerMaxWidth: '72rem',
    layoutGridGap: '2rem',
    layoutCardPadding: '2.5rem',
    layoutBorderRadius: '1.25rem',
    fontHeading: 'Cinzel, serif',
    fontBody: 'Lora, serif',
    fontMono: 'Courier, monospace',
    typographyScale: {
      fontSizeDisplay: '3.5rem',
      fontSizeH1: '2.75rem',
    },
    spacingScale: {
      spacingHeader: '64px',
    },
    borderTreatment: {
      borderAccent: '2px solid #B91C1C',
    },
    brandDimensions: {
      brandLogoWidth: '150px',
      brandLogoHeight: '50px',
    },
  };

  it('generates complete token sets for :root, light mode, dark mode, and contextual container classes', () => {
    const css = generateThemeStylesheet(sampleConfig);

    // Root rules
    expect(css).toContain(':root {');
    expect(css).toContain('--color-primary: #B91C1C;');
    expect(css).toContain('--color-secondary: #B45309;');
    expect(css).toContain('--container-max-w: 72rem;');
    expect(css).toContain('--grid-gap: 2rem;');
    expect(css).toContain('--card-padding: 2.5rem;');
    expect(css).toContain('--radius-card: 1.25rem;');
    expect(css).toContain('--font-heading: Cinzel, serif;');
    expect(css).toContain('--font-body: Lora, serif;');
    expect(css).toContain('--font-mono: Courier, monospace;');
    expect(css).toContain('--btn-radius: 0.75rem;');
    expect(css).toContain('--font-size-display: 3.5rem;');
    expect(css).toContain('--font-size-h1: 2.75rem;');
    expect(css).toContain('--spacing-header: 64px;');
    expect(css).toContain('--border-accent: 2px solid #B91C1C;');
    expect(css).toContain('--brand-logo-width: 150px;');
    expect(css).toContain('--brand-logo-height: 50px;');

    // Light mode document context rules
    expect(css).toContain('html:not(.dark),');
    expect(css).toContain('html.light,');
    expect(css).toContain('[data-surface="light"]');

    // Light contextual container surfaces
    expect(css).toContain('.bg-white,');
    expect(css).toContain('.bg-gray-50,');
    expect(css).toContain('.bg-slate-100,');
    expect(css).toContain('.bg-zinc-200,');
    expect(css).toContain('.bg-stone-300,');
    expect(css).toContain('.bg-neutral-400');

    // Dark mode document context and container overrides
    expect(css).toContain('.dark {');
    expect(css).toContain('.dark .dark\\:bg-black,');
    expect(css).toContain('.dark .dark\\:bg-gray-900,');
    expect(css).toContain('.dark .dark\\:bg-slate-800,');
    expect(css).toContain('.bg-black,');
    expect(css).toContain('[data-surface="dark"]');
  });

  it('guarantees identical CSS token output between server rendering and client ThemeProvider', () => {
    // 1. Server generation (as called in src/app/layout.tsx)
    const serverCss = generateThemeStylesheet(sampleConfig);

    // 2. Client ThemeProvider hydration output
    let clientCss = '';
    const TestComp = () => {
      return <div data-testid="test-content">Hydrated Content</div>;
    };

    render(
      <ThemeProvider config={sampleConfig}>
        <TestComp />
      </ThemeProvider>
    );

    const styleEl = document.getElementById('dynamic-theme-style');
    clientCss = styleEl?.textContent || '';

    // Verify server and client outputs are completely identical
    expect(serverCss.trim()).toBe(clientCss.trim());
  });

  it('meets WCAG 2.2 AA contrast standards for all calibrated tokens (>= 4.5:1 text, >= 3.0:1 borders)', () => {
    const primary = '#B91C1C';
    const secondary = '#B45309';

    // Light background (#FFFFFF) contrast checks
    const primaryTextLight = optimizeContrast(primary, '#FFFFFF', 4.5);
    const secondaryTextLight = optimizeContrast(secondary, '#FFFFFF', 4.5);
    const errorTextLight = optimizeContrast('#DC2626', '#FFFFFF', 4.5);
    const mutedTextLight = optimizeContrast('#4B5563', '#FFFFFF', 4.5);
    const warningTextLight = optimizeContrast('#78350F', '#FFFFFF', 4.5);
    const focusRingLight = optimizeContrast(primary, '#FFFFFF', 3.0);
    const surfaceBorderLight = optimizeContrast('#6B7280', '#FFFFFF', 3.0);

    const whiteRgb = hexToRgb('#FFFFFF');
    expect(getContrastRatio(hexToRgb(primaryTextLight), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(secondaryTextLight), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(errorTextLight), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(mutedTextLight), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(warningTextLight), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(focusRingLight), whiteRgb)).toBeGreaterThanOrEqual(3.0);
    expect(getContrastRatio(hexToRgb(surfaceBorderLight), whiteRgb)).toBeGreaterThanOrEqual(3.0);

    // Dark surface tier (#111827, #1F2937, #374151, #4B5563) contrast checks
    const darkSurfaces = ['#111827', '#1F2937', '#374151', '#4B5563'] as const;
    const brandPalettes = [
      { primary: '#B91C1C', secondary: '#B45309' },
      { primary: '#7F1D1D', secondary: '#92400E' },
      { primary: '#1E3A8A', secondary: '#0F766E' },
      { primary: '#14532D', secondary: '#7E22CE' },
    ];

    for (const surfaceHex of darkSurfaces) {
      const surfaceRgb = hexToRgb(surfaceHex);
      const errorTextDark = optimizeContrast('#EF4444', surfaceHex, 4.5);
      const mutedTextDark = optimizeContrast('#9CA3AF', surfaceHex, 4.5);
      const warningTextDark = optimizeContrast('#FDE68A', surfaceHex, 4.5);
      const surfaceBorderDark = optimizeContrast('#9CA3AF', surfaceHex, 3.0);

      expect(getContrastRatio(hexToRgb(errorTextDark), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(mutedTextDark), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(warningTextDark), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(surfaceBorderDark), surfaceRgb)).toBeGreaterThanOrEqual(3.0);

      for (const palette of brandPalettes) {
        const primaryTextDark = optimizeContrast(palette.primary, surfaceHex, 4.5);
        const secondaryTextDark = optimizeContrast(palette.secondary, surfaceHex, 4.5);
        const focusRingDark = optimizeContrast(palette.primary, surfaceHex, 3.0);

        expect(getContrastRatio(hexToRgb(primaryTextDark), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(secondaryTextDark), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(focusRingDark), surfaceRgb)).toBeGreaterThanOrEqual(3.0);
      }
    }

    // Default solid bg-primary (#B91C1C) paired with white text retains >= 6.47:1 contrast,
    // and lighter custom brand palettes calibrate --color-primary to >= 4.5:1 against white text in .dark
    expect(getContrastRatio(hexToRgb('#B91C1C'), whiteRgb)).toBeGreaterThanOrEqual(6.47);
    const customLightBrandCss = generateDynamicStyles('#EF4444', '#F59E0B', 'classic');
    const customDarkSolidMatch = customLightBrandCss.match(/\.dark\s*\{[^}]+--color-primary:\s*(#[0-9a-fA-F]{6});/);
    const customDarkTextMatch = customLightBrandCss.match(
      /\.dark\s*\{[^}]+--color-primary-text:\s*(#[0-9a-fA-F]{6});/
    );
    expect(customDarkSolidMatch).toBeTruthy();
    expect(customDarkTextMatch).toBeTruthy();
    expect(getContrastRatio(hexToRgb(customDarkSolidMatch![1]), whiteRgb)).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(hexToRgb(customDarkTextMatch![1]), hexToRgb('#1F2937'))
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('calibrates default dark tokens against card surfaces (#1F2937 / Tailwind v4 800 or lighter preset --card-bg) and splits 700/600 dark tiers', () => {
    const css = generateThemeStylesheet(sampleConfig);
    const expectedCardPrimary = optimizeContrast('#B91C1C', '#1D293D', 4.5);
    const expected700Primary = optimizeContrast('#B91C1C', '#44403B', 4.5);
    const expected600Primary = optimizeContrast('#B91C1C', '#4B5563', 4.5);

    // .dark calibrates against #1D293D so text passes >= 4.5:1 on #111827, #1F2937, and Tailwind v4 gray-800/slate-800 (#1E2939/#1D293D)
    expect(css).toMatch(new RegExp('\\.dark\\s*\\{[^}]+--color-primary:\\s*#B91C1C;', 'i'));
    expect(css).toMatch(
      new RegExp(`\\.dark\\s*\\{[^}]+--color-primary-text:\\s*${expectedCardPrimary};`, 'i')
    );
    expect(getContrastRatio(hexToRgb(expectedCardPrimary), hexToRgb('#111827'))).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(expectedCardPrimary), hexToRgb('#1F2937'))).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(expectedCardPrimary), hexToRgb('#1E2939'))).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(expectedCardPrimary), hexToRgb('#1D293D'))).toBeGreaterThanOrEqual(4.5);

    // 700 and 600 dark surfaces receive dedicated calibrated tokens
    expect(css).toContain('.dark .dark\\:bg-gray-700');
    expect(css).toContain(`--color-primary-text: ${expected700Primary};`);
    expect(getContrastRatio(hexToRgb(expected700Primary), hexToRgb('#374151'))).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(hexToRgb(expected700Primary), hexToRgb('#44403B'))).toBeGreaterThanOrEqual(4.5);

    expect(css).toContain('.dark .dark\\:bg-gray-600');
    expect(css).toContain(`--color-primary-text: ${expected600Primary};`);
    expect(getContrastRatio(hexToRgb(expected600Primary), hexToRgb('#4B5563'))).toBeGreaterThanOrEqual(4.5);

    // Pre-merged default light preset tokens (e.g. --card-bg: #ffffff from getAppConfig) do not clobber .dark --card-bg
    const preMergedLightCss = generateDynamicStyles('#B91C1C', '#B45309', 'classic', {
      '--card-bg': '#ffffff',
    });
    expect(preMergedLightCss).toMatch(/\.dark\s*\{[\s\S]*?--card-bg:\s*#1f2937;/i);

    // Lighter custom dark --card-bg raises base dark calibration to stay >= 4.5:1
    const lighterCardCss = generateDynamicStyles('#B91C1C', '#B45309', 'classic', {
      '--card-bg': '#2d3748',
    });
    const expectedLighterCardPrimary = optimizeContrast('#B91C1C', '#2d3748', 4.5);
    expect(lighterCardCss).toMatch(
      new RegExp(`\\.dark\\s*\\{[^}]+--color-primary-text:\\s*${expectedLighterCardPrimary};`, 'i')
    );
    expect(
      getContrastRatio(hexToRgb(expectedLighterCardPrimary), hexToRgb('#2d3748'))
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('resolves calibrated dark --color-primary-text on opacity-modified dark containers without leaking light #B91C1C', () => {
    const css = generateThemeStylesheet(sampleConfig);
    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    const prevHtmlClass = document.documentElement.className;
    document.documentElement.className = 'dark';

    const host = document.createElement('div');
    host.innerHTML = `
      <div id="things-hotel-block" class="mb-4 p-4 rounded-lg bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700">
        <span id="things-tag" class="text-primary">Rate</span>
        <code id="things-promo" class="bg-gray-100 dark:bg-gray-700 text-primary">SAVE20</code>
      </div>
      <div id="timeline-batch" class="bg-gray-50 dark:bg-gray-800/80 border border-gray-200 dark:border-gray-700">
        <span id="timeline-label">Unsaved</span>
      </div>
      <div id="registry-stripe" class="bg-slate-50 dark:bg-slate-900/60 rounded-md">
        <span id="registry-icon" class="text-primary">Card</span>
      </div>
      <div id="faq-card" class="bg-white dark:bg-gray-800">
        <span id="faq-badge" class="bg-primary/10 text-primary">Travel</span>
      </div>
    `;
    document.body.appendChild(host);

    try {
      const expectedCardPrimary = optimizeContrast('#B91C1C', '#1D293D', 4.5);
      const expected700Primary = optimizeContrast('#B91C1C', '#44403B', 4.5);

      const hotelToken = getComputedStyle(document.getElementById('things-hotel-block')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      const promoToken = getComputedStyle(document.getElementById('things-promo')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      const timelineToken = getComputedStyle(document.getElementById('timeline-batch')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      const registryToken = getComputedStyle(document.getElementById('registry-stripe')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      const faqBadgeToken = getComputedStyle(document.getElementById('faq-badge')!)
        .getPropertyValue('--color-primary-text')
        .trim();

      expect(hotelToken.toLowerCase()).toBe(expectedCardPrimary.toLowerCase());
      expect(hotelToken.toLowerCase()).not.toBe('#b91c1c');
      expect(promoToken.toLowerCase()).toBe(expected700Primary.toLowerCase());
      expect(timelineToken.toLowerCase()).toBe(expectedCardPrimary.toLowerCase());
      expect(registryToken.toLowerCase()).toBe(expectedCardPrimary.toLowerCase());
      expect(faqBadgeToken.toLowerCase()).toBe(expected700Primary.toLowerCase());

      // Solid fill token remains raw #B91C1C
      const fillToken = getComputedStyle(document.getElementById('things-hotel-block')!)
        .getPropertyValue('--color-primary')
        .trim();
      expect(fillToken.toLowerCase()).toBe('#b91c1c');

      // Dual light/dark containers (e.g. bg-white dark:bg-gray-800) reset --color-foreground in dark mode
      const faqForeground = getComputedStyle(document.getElementById('faq-card')!)
        .getPropertyValue('--color-foreground')
        .trim();
      const faqLegacyForeground = getComputedStyle(document.getElementById('faq-card')!)
        .getPropertyValue('--foreground')
        .trim();
      expect(faqForeground.toLowerCase()).toBe('#f9fafb');
      expect(faqLegacyForeground.toLowerCase()).toBe('#f9fafb');

      document.documentElement.className = 'light';
      const lightRootForeground = getComputedStyle(document.documentElement)
        .getPropertyValue('--color-foreground')
        .trim();
      expect(lightRootForeground.toLowerCase()).toBe('#111827');
    } finally {
      host.remove();
      styleEl.remove();
      document.documentElement.className = prevHtmlClass;
    }
  });

  it('compiles globals.css @theme inline utilities, .btn-secondary border contrast, static .dark fallbacks, and @media print rules', async () => {
    const globalsPath = path.join(process.cwd(), 'src/app/globals.css');
    const globalsContent = fs.readFileSync(globalsPath, 'utf8');
    const twIndex = fs.readFileSync(
      path.join(process.cwd(), 'node_modules/tailwindcss/index.css'),
      'utf8'
    );

    const compilableCss = globalsContent
      .replace('@import "tailwindcss";', twIndex)
      .replace(/^@source\s+[^\n]+$/m, '');

    const compiler = await compile(compilableCss, {
      base: path.dirname(globalsPath),
    });

    const builtCss = compiler.build([
      'text-primary',
      'dark:text-primary',
      'dark:text-primary-text',
      'text-secondary',
      'dark:text-secondary-text',
      'text-muted-text',
      'border-primary-border',
      'ring-primary-border',
      'ring-primary-border/30',
      'accent-primary-border',
      'focus-visible:ring-primary-border',
      'focus-visible:outline-none',
      'focus-visible:ring-[var(--toast-action-bg,#ffffff)]',
      'border-[var(--input-border,var(--color-surface-border,#6b7280))]',
      'border-[var(--input-error-border,var(--color-error-text,#dc2626))]',
      'bg-primary',
      'from-primary',
      'btn-secondary',
    ]);

    // Foreground utilities bind to calibrated --color-primary-text / --color-secondary-text / --color-muted-text
    expect(builtCss).toMatch(/\.text-primary\s*\{[^}]*color:\s*var\(--color-primary-text\)/);
    expect(builtCss).toMatch(/\.dark\\:text-primary[^{]*\{[^}]*color:\s*var\(--color-primary-text\)/);
    expect(builtCss).toMatch(
      /\.dark\\:text-primary-text[^{]*\{[^}]*color:\s*var\(--color-primary-text\)/
    );
    expect(builtCss).toMatch(/\.text-secondary\s*\{[^}]*color:\s*var\(--color-secondary-text\)/);
    expect(builtCss).toMatch(
      /\.dark\\:text-secondary-text[^{]*\{[^}]*color:\s*var\(--color-secondary-text\)/
    );
    expect(builtCss).toMatch(/\.text-muted-text\s*\{[^}]*color:\s*var\(--color-muted-text\)/);

    // Non-text control boundary utilities bind to calibrated --color-primary-border
    expect(builtCss).toMatch(
      /\.border-primary-border\s*\{[^}]*border-color:\s*var\(--color-primary-border\)/
    );
    expect(builtCss).toMatch(
      /\.ring-primary-border\s*\{[^}]*--tw-ring-color:\s*var\(--color-primary-border\)/
    );
    expect(builtCss).toMatch(
      /\.accent-primary-border\s*\{[^}]*accent-color:\s*var\(--color-primary-border\)/
    );

    // Form and :focus-visible rules live inside @layer base while forms.tsx and ToastProvider utilities live in @layer utilities
    expect(builtCss).toMatch(
      /@layer base\s*\{[\s\S]*?input,\s*textarea,\s*select\s*\{[\s\S]*?border-color:\s*var\(--input-border/
    );
    expect(builtCss).toMatch(/@layer base\s*\{[\s\S]*?:focus-visible\s*\{[\s\S]*?outline:/);
    expect(builtCss).toMatch(
      /@layer utilities\s*\{[\s\S]*?outline-style:\s*none/
    );
    expect(builtCss).toMatch(
      /@layer utilities\s*\{[\s\S]*?border-color:\s*var\(--input-error-border/
    );
    expect(globalsContent).not.toMatch(/^:focus-visible\s*\{/m);
    expect(globalsContent).not.toMatch(/^input,\s*textarea,\s*select\s*\{/m);

    // Solid background and gradient utilities keep --color-primary
    expect(builtCss).toMatch(/\.bg-primary\s*\{[^}]*background-color:\s*var\(--color-primary\)/);
    expect(builtCss).toMatch(/\.from-primary\s*\{[^}]*--tw-gradient-from:\s*var\(--color-primary\)/);

    // .btn-secondary uses --color-primary-text for both label and border (>= 4.5:1 and >= 3.0:1)
    const btnSecondaryStart = builtCss.indexOf('.btn-secondary {');
    const btnSecondaryHoverStart = builtCss.indexOf('.btn-secondary:hover {');
    expect(btnSecondaryStart).toBeGreaterThan(-1);
    expect(btnSecondaryHoverStart).toBeGreaterThan(btnSecondaryStart);
    const btnSecondaryBlock = builtCss.slice(btnSecondaryStart, btnSecondaryHoverStart);
    expect(btnSecondaryBlock).toContain('color: var(--color-primary-text);');
    expect(btnSecondaryBlock).toContain('border-color: var(--color-primary-text);');

    // Static .dark fallback tokens in globals.css align with calibrated #1F2937 values
    const darkBlockMatch = globalsContent.match(/^\.dark\s*\{([^}]+)\}/m);
    expect(darkBlockMatch).toBeTruthy();
    const darkBlock = darkBlockMatch![1];
    const staticPrimaryMatch = darkBlock.match(/--color-primary-text:\s*(#[0-9a-fA-F]{6})/);
    const staticPrimaryBorderMatch = darkBlock.match(/--color-primary-border:\s*(#[0-9a-fA-F]{6})/);
    const staticSecondaryMatch = darkBlock.match(/--color-secondary-text:\s*(#[0-9a-fA-F]{6})/);
    const staticTableBorderMatch = darkBlock.match(/--floorplan-table-border:\s*(#[0-9a-fA-F]{6})/);
    const staticDimmedBorderMatch = darkBlock.match(
      /--floorplan-seat-dimmed-border:\s*(#[0-9a-fA-F]{6})/
    );
    expect(darkBlock).toContain('color-scheme: dark;');
    expect(staticPrimaryMatch).toBeTruthy();
    expect(staticPrimaryBorderMatch).toBeTruthy();
    expect(staticSecondaryMatch).toBeTruthy();
    expect(staticTableBorderMatch).toBeTruthy();
    expect(staticDimmedBorderMatch).toBeTruthy();
    expect(
      getContrastRatio(hexToRgb(staticPrimaryMatch![1]), hexToRgb('#1F2937'))
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(hexToRgb(staticPrimaryBorderMatch![1]), hexToRgb('#1F2937'))
    ).toBeGreaterThanOrEqual(3.0);
    expect(
      getContrastRatio(hexToRgb(staticSecondaryMatch![1]), hexToRgb('#1F2937'))
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      getContrastRatio(hexToRgb(staticTableBorderMatch![1]), hexToRgb('#1F2937'))
    ).toBeGreaterThanOrEqual(3.0);
    expect(
      getContrastRatio(hexToRgb(staticDimmedBorderMatch![1]), hexToRgb('#374151'))
    ).toBeGreaterThanOrEqual(3.0);

    // @media print overrides remain intact
    expect(globalsContent).toMatch(/@media print[\s\S]*--color-primary-text:\s*var\(--print-text\)\s*!important/);
    expect(globalsContent).toMatch(
      /@media print[\s\S]*--color-secondary-text:\s*var\(--print-text\)\s*!important/
    );
  });

  it('complies with size constraint by eliminating duplicate stylesheets on the document', () => {
    // When hasServerStylesheet is true, ThemeProvider suppresses duplicate inline stylesheet rendering
    const { container } = render(
      <ThemeProvider config={sampleConfig} hasServerStylesheet>
        <div>Content with server styles</div>
      </ThemeProvider>
    );

    // No duplicate style element injected in container
    const duplicateStyle = container.querySelector('#dynamic-theme-style');
    expect(duplicateStyle).toBeNull();
  });

  it('reconciles existing server stylesheet on client hydration without duplicate style elements', () => {
    // Simulate server-rendered stylesheet in document <head>
    const mockServerStyle = document.createElement('style');
    mockServerStyle.id = 'server-theme-styles';
    mockServerStyle.textContent = generateThemeStylesheet(sampleConfig);
    document.head.appendChild(mockServerStyle);

    expect(document.getElementById('server-theme-styles')).not.toBeNull();

    // Client hydration mounts ThemeProvider
    render(
      <ThemeProvider config={sampleConfig}>
        <div>Reconciled Content</div>
      </ThemeProvider>
    );

    // Existing server stylesheet should be reconciled (removed)
    expect(document.getElementById('server-theme-styles')).toBeNull();

    // Only dynamic-theme-style should be active
    const dynamicStyle = document.getElementById('dynamic-theme-style');
    expect(dynamicStyle).not.toBeNull();
    expect(dynamicStyle?.textContent).toContain('--color-primary: #B91C1C;');
  });

  it('synchronizes existing dynamic-theme-style element when hasServerStylesheet is true', () => {
    // Clean up any lingering style elements
    document.getElementById('dynamic-theme-style')?.remove();

    // Simulate server-rendered stylesheet with id dynamic-theme-style in head
    const headStyle = document.createElement('style');
    headStyle.id = 'dynamic-theme-style';
    headStyle.textContent = generateThemeStylesheet(sampleConfig);
    document.head.appendChild(headStyle);

    // Mount ThemeProvider with hasServerStylesheet
    const { rerender } = render(
      <ThemeProvider config={sampleConfig} hasServerStylesheet>
        <div>Test Page</div>
      </ThemeProvider>
    );

    // Stylesheet should remain exactly one
    expect(document.querySelectorAll('#dynamic-theme-style').length).toBe(1);

    // Update config dynamically
    const updatedConfig = { ...sampleConfig, colorPrimary: '#1E40AF' };
    rerender(
      <ThemeProvider config={updatedConfig} hasServerStylesheet>
        <div>Test Page</div>
      </ThemeProvider>
    );

    // Style element textContent should be updated with new color
    expect(headStyle.textContent).toContain('--color-primary: #1E40AF;');
  });

  it('handles empty or null configuration gracefully with fallbacks', () => {
    const defaultCss = generateThemeStylesheet(null);
    expect(defaultCss).toContain('--color-primary: #B91C1C;');
    expect(defaultCss).toContain('--color-secondary: #B45309;');
    expect(defaultCss).toContain('--container-max-w: 64rem;');
    expect(defaultCss).toContain('--grid-gap: 1.5rem;');
    expect(defaultCss).toContain('--card-padding: 2rem;');
    expect(defaultCss).toContain('--radius-card: 1rem;');
  });

  it('preserves dark preset Dialog contrast tokens when themeTokens contains uncustomized light preset defaults', () => {
    const css = generateThemeStylesheet({
      ...sampleConfig,
      themePreset: 'classic',
      themeTokens: {
        '--dialog-bg': '#ffffff',
        '--dialog-title-color': 'inherit',
        '--btn-radius': '0.75rem',
      },
    });

    const darkBlockMatch = css.match(/\.dark\s*\{([\s\S]*?)\}/);
    expect(darkBlockMatch).not.toBeNull();
    const darkBlock = darkBlockMatch?.[1] ?? '';
    expect(darkBlock).toContain('--dialog-bg: #1f2937;');
    expect(darkBlock).toContain('--dialog-title-color: #f9fafb;');
    expect(darkBlock).toContain('--btn-radius: 0.75rem;');
  });

  it('enforces >= 4.5:1 dark surface contrast across all 5 presets even when light surface or text tokens are customized', async () => {
    const { THEME_PRESET_KEYS } = await import('@/lib/theme/presets');

    const extractDarkVar = (darkCss: string, varName: string): string => {
      const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = darkCss.match(new RegExp(`${escaped}:\\s*([^;]+);`, 'i'));
      return m ? m[1].trim() : '';
    };

    for (const preset of THEME_PRESET_KEYS) {
      const css = generateThemeStylesheet({
        ...sampleConfig,
        themePreset: preset,
        themeTokens: {
          '--card-bg': '#f8fafc',
          '--dialog-bg': '#fffbeb',
          '--input-bg': '#f9fafb',
          '--container-bg': '#fff1f2',
          '--heading-color': '#1e293b',
          '--form-label-text': '#111827',
          '--dialog-title-color': '#0f172a',
        },
      });

      const darkBlockMatch = css.match(/\.dark\s*\{([\s\S]*?)\}/);
      expect(darkBlockMatch).not.toBeNull();
      const darkBlock = darkBlockMatch?.[1] ?? '';

      const darkCardBg = extractDarkVar(darkBlock, '--card-bg');
      const darkDialogBg = extractDarkVar(darkBlock, '--dialog-bg');
      const darkInputBg = extractDarkVar(darkBlock, '--input-bg');
      const darkHeading = extractDarkVar(darkBlock, '--heading-color');
      const darkFormLabel = extractDarkVar(darkBlock, '--form-label-text');
      const darkDialogTitle = extractDarkVar(darkBlock, '--dialog-title-color');
      const darkFormErr = extractDarkVar(darkBlock, '--form-error-text');

      expect(getContrastRatio(hexToRgb('#F9FAFB'), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb('#F9FAFB'), hexToRgb(darkDialogBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb('#F9FAFB'), hexToRgb(darkInputBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(darkHeading), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(darkFormLabel), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(darkFormLabel), hexToRgb(darkInputBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(darkDialogTitle), hexToRgb(darkDialogBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(darkFormErr), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('calibrates --toast-action-* and --badge-inverse-* tokens to >= 4.5:1 contrast across all 5 presets and custom brand palettes', async () => {
    const { THEME_PRESET_KEYS } = await import('@/lib/theme/presets');

    const extractVar = (blockCss: string, varName: string): string => {
      const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = blockCss.match(new RegExp(`${escaped}:\\s*([^;]+);`, 'i'));
      return m ? m[1].trim() : '';
    };

    const customPalettes = [
      { primary: '#B91C1C', secondary: '#B45309' },
      { primary: '#F59E0B', secondary: '#10B981' },
      { primary: '#0EA5E9', secondary: '#6366F1' },
    ];

    for (const preset of THEME_PRESET_KEYS) {
      for (const palette of customPalettes) {
        const css = generateDynamicStyles(palette.primary, palette.secondary, preset, {
          '--toast-action-bg': '#ffffff',
          '--toast-action-hover-bg': '#fef3c7',
          '--toast-action-text': '#f59e0b',
        });

        const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
        const darkBlock = css.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? '';

        for (const block of [rootBlock, darkBlock]) {
          const actionBg = extractVar(block, '--toast-action-bg');
          const actionHoverBg = extractVar(block, '--toast-action-hover-bg');
          const actionText = extractVar(block, '--toast-action-text');
          const badgeBg = extractVar(block, '--badge-inverse-bg');
          const badgeText = extractVar(block, '--badge-inverse-text');

          expect(getContrastRatio(hexToRgb(actionText), hexToRgb(actionBg))).toBeGreaterThanOrEqual(4.5);
          expect(getContrastRatio(hexToRgb(actionText), hexToRgb(actionHoverBg))).toBeGreaterThanOrEqual(4.5);
          expect(getContrastRatio(hexToRgb(badgeText), hexToRgb(badgeBg))).toBeGreaterThanOrEqual(4.5);

          const dimmedBg = extractVar(block, '--floorplan-seat-dimmed-bg');
          const dimmedText = extractVar(block, '--floorplan-seat-dimmed-text');
          expect(dimmedBg).toMatch(/^#[0-9a-fA-F]{6}$/);
          expect(dimmedText).toMatch(/^#[0-9a-fA-F]{6}$/);
          expect(getContrastRatio(hexToRgb(dimmedText), hexToRgb(dimmedBg))).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('calibrates dark ghost/outline hover surfaces and translucent bg-white/* containers to WCAG 2.2 AA', () => {
    const css = generateThemeStylesheet(sampleConfig);
    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    const prevHtmlClass = document.documentElement.className;
    document.documentElement.className = 'dark';

    const host = document.createElement('div');
    host.innerHTML = `
      <button id="dark-ghost-btn" class="hover:bg-[var(--btn-ghost-hover-bg,rgba(0,0,0,0.05))] text-primary">Nav Link</button>
      <div id="white-80-pill" class="bg-white/80 text-muted-text">Overlay Pill</div>
      <div id="white-70-pill" class="bg-white/70 text-muted-text">Translucent Pill</div>
      <div id="paired-dark-pill" class="bg-white/80 dark:bg-gray-900/80 text-muted-text">Paired Pill</div>
    `;
    document.body.appendChild(host);

    try {
      const ghostPrimary = getComputedStyle(document.getElementById('dark-ghost-btn')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      const ghostMuted = getComputedStyle(document.getElementById('dark-ghost-btn')!)
        .getPropertyValue('--color-muted-text')
        .trim();

      // Composite rgba(255,255,255,0.1) over #1F2937 (~#353E4B) and #111827 (~#292F3D)
      expect(getContrastRatio(hexToRgb(ghostPrimary), hexToRgb('#1F2937'))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(ghostPrimary), hexToRgb('#353E4B'))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(ghostMuted), hexToRgb('#353E4B'))).toBeGreaterThanOrEqual(4.5);

      // Unpaired .bg-white/80 composited over pure black (#000000 -> #CCCCCC) maintains >= 4.5:1 text & >= 3.0:1 border
      const pill80Style = getComputedStyle(document.getElementById('white-80-pill')!);
      const pill80Fg = pill80Style.getPropertyValue('--color-foreground').trim();
      const pill80Muted = pill80Style.getPropertyValue('--color-muted-text').trim();
      const pill80Primary = pill80Style.getPropertyValue('--color-primary-text').trim();
      const pill80Border = pill80Style.getPropertyValue('--color-surface-border').trim();

      for (const backdrop of ['#CCCCCC', '#FFFFFF']) {
        expect(getContrastRatio(hexToRgb(pill80Fg), hexToRgb(backdrop))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(pill80Muted), hexToRgb(backdrop))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(pill80Primary), hexToRgb(backdrop))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(pill80Border), hexToRgb(backdrop))).toBeGreaterThanOrEqual(3.0);
      }

      // Unpaired .bg-white/70 composited over pure black (#000000 -> #B3B3B3) maintains >= 4.5:1 text
      const pill70Muted = getComputedStyle(document.getElementById('white-70-pill')!)
        .getPropertyValue('--color-muted-text')
        .trim();
      expect(getContrastRatio(hexToRgb(pill70Muted), hexToRgb('#B3B3B3'))).toBeGreaterThanOrEqual(4.5);

      // Paired .bg-white/80.dark:bg-gray-900/80 still resolves dark surface calibration in dark mode
      const pairedMuted = getComputedStyle(document.getElementById('paired-dark-pill')!)
        .getPropertyValue('--color-muted-text')
        .trim();
      expect(getContrastRatio(hexToRgb(pairedMuted), hexToRgb('#111827'))).toBeGreaterThanOrEqual(4.5);
    } finally {
      host.remove();
      styleEl.remove();
      document.documentElement.className = prevHtmlClass;
    }
  });

  it('calibrates --btn-success-* and status tokens to >= 4.5:1 across presets and custom low-contrast overrides', () => {
    for (const preset of ['classic', 'modern', 'romantic', 'minimal', 'editorial']) {
      const css = generateDynamicStyles('#B91C1C', '#B45309', preset, {
        '--btn-success-bg': '#059669',
        '--btn-success-hover-bg': '#10b981',
      });

      const bgMatches = [...css.matchAll(/--btn-success-bg:\s*(#[0-9a-fA-F]{6});/g)];
      const hoverMatches = [...css.matchAll(/--btn-success-hover-bg:\s*(#[0-9a-fA-F]{6});/g)];
      const textMatches = [...css.matchAll(/--btn-success-text:\s*(#[0-9a-fA-F]{6});/g)];

      expect(bgMatches.length).toBeGreaterThanOrEqual(2);
      expect(hoverMatches.length).toBeGreaterThanOrEqual(2);
      expect(textMatches.length).toBeGreaterThanOrEqual(2);

      for (let i = 0; i < bgMatches.length; i += 1) {
        const bgHex = bgMatches[i][1];
        const hoverHex = hoverMatches[i][1];
        const textHex = textMatches[i][1];
        expect(getContrastRatio(hexToRgb(textHex), hexToRgb(bgHex))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(hexToRgb(textHex), hexToRgb(hoverHex))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('clears disallowed CSS functions and backslashes in sanitizeTokenValue and skips empty overrides in generateDynamicStyles', () => {
    expect(sanitizeTokenValue('url(https://evil.example/track.png)')).toBe('');
    expect(sanitizeTokenValue('URL ("https://evil.example/track.png")')).toBe('');
    expect(sanitizeTokenValue('@import "https://evil.example/evil.css"')).toBe('');
    expect(sanitizeTokenValue('expression(alert(1))')).toBe('');
    expect(sanitizeTokenValue('\\75\\72\\6c(https://evil.example)')).toBe('');
    expect(sanitizeTokenValue(';/*comment*/')).toBe('');
    expect(sanitizeTokenValue('0.875rem')).toBe('0.875rem');
    expect(sanitizeTokenValue('rgba(15, 23, 42, 0.72)')).toBe('rgba(15, 23, 42, 0.72)');

    const css = generateDynamicStyles(
      '#B91C1C',
      '#B45309',
      'classic',
      {
        '--btn-radius': 'url(https://evil.example/exfil.png)',
        '--card-bg': 'expression(alert(1))',
        '--custom-import': '@import "https://evil.example/a.css"',
        '--custom-escaped': '\\65\\78\\70\\72\\65\\73\\73\\69\\6f\\6e(alert(1))',
        '--custom-valid': '1.25rem',
      },
      undefined,
      undefined,
      {
        spacingHeader: 'url(https://evil.example/spacer.png)',
        spacingCustomSafe: '32px',
      }
    );

    expect(css).not.toContain('evil.example');
    expect(css).not.toContain('expression(');
    expect(css).not.toContain('@import');
    expect(css).not.toMatch(/--btn-radius:\s*;/);
    expect(css).not.toMatch(/--custom-import:\s*;/);
    expect(css).not.toMatch(/--spacing-header:\s*;/);
    // Preset default --btn-radius for classic preset remains intact because the cleared override was skipped
    expect(css).toMatch(/--btn-radius:\s*[^;\s][^;]*;/);
    expect(css).toContain('--custom-valid: 1.25rem;');
    expect(css).toContain('--spacing-custom-safe: 32px;');
  });

  it('calibrates light semantic tokens across all 5 presets, custom palettes, and tinted/hover/100 surfaces while keeping solid fills on #FFFFFF', async () => {
    const { THEME_PRESET_KEYS, getPresetTokens } = await import('@/lib/theme/presets');

    const palettes = [
      { primary: '#B91C1C', secondary: '#B45309' },
      { primary: '#EF4444', secondary: '#F59E0B' },
      { primary: '#F472B6', secondary: '#FACC15' }, // Blush & Gold
      { primary: '#0EA5E9', secondary: '#6366F1' },
      { primary: '#10B981', secondary: '#EC4899' },
      { primary: '#000000', secondary: '#000000' },
    ];

    const compositeRgbaOverHex = (raw: string, backdropHex: string): string => {
      if (/^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
        return raw.trim();
      }
      const m = raw
        .trim()
        .match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i);
      if (!m) {
        return backdropHex;
      }
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      const bg = hexToRgb(backdropHex);
      const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
      return `#${toHex(r * a + bg.r * (1 - a))}${toHex(g * a + bg.g * (1 - a))}${toHex(b * a + bg.b * (1 - a))}`;
    };

    const compositeAlphaHex = (fgHex: string, alpha: number, backdropHex: string): string => {
      const fg = hexToRgb(fgHex);
      const bg = hexToRgb(backdropHex);
      const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
      return `#${toHex(fg.r * alpha + bg.r * (1 - alpha))}${toHex(fg.g * alpha + bg.g * (1 - alpha))}${toHex(fg.b * alpha + bg.b * (1 - alpha))}`;
    };

    const extractVar = (blockCss: string, varName: string): string => {
      const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = blockCss.match(new RegExp(`${escaped}:\\s*([^;]+);`, 'i'));
      return m ? m[1].trim() : '';
    };

    let auditedPairs = 0;

    for (const preset of THEME_PRESET_KEYS) {
      const lightPreset = getPresetTokens(preset, 'light');
      const containerBg = compositeRgbaOverHex(lightPreset['--container-bg'], '#FFFFFF');
      const cardBg = compositeRgbaOverHex(lightPreset['--card-bg'], containerBg);
      const scheduleFilterBg = compositeRgbaOverHex(lightPreset['--schedule-filter-bg'], cardBg);
      const ghostHoverBg = compositeRgbaOverHex(lightPreset['--btn-ghost-hover-bg'], containerBg);
      const outlineHoverBg = compositeRgbaOverHex(lightPreset['--btn-outline-hover-bg'], cardBg);

      for (const palette of palettes) {
        const css = generateDynamicStyles(palette.primary, palette.secondary, preset);
        const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
        const lightDocMatch = css.match(/\[data-surface="light"\]\s*\{([\s\S]*?)\}/);
        expect(lightDocMatch).not.toBeNull();
        const lightBlock = lightDocMatch![1];

        // Solid fills (--color-primary, --color-secondary) stay calibrated against #FFFFFF
        const expectedSolidPrimary = optimizeContrast(palette.primary, '#FFFFFF', 4.5);
        const expectedSolidSecondary = optimizeContrast(palette.secondary, '#FFFFFF', 4.5);
        expect(extractVar(rootBlock, '--color-primary').toLowerCase()).toBe(
          expectedSolidPrimary.toLowerCase()
        );
        expect(extractVar(rootBlock, '--color-secondary').toLowerCase()).toBe(
          expectedSolidSecondary.toLowerCase()
        );

        // Light text tokens referencing brand variables use --color-primary-text rather than raw --color-primary
        const headingToken = extractVar(rootBlock, '--heading-color');
        const outlineTextToken = extractVar(rootBlock, '--btn-outline-text');
        expect(headingToken).not.toContain('var(--color-primary,');
        expect(outlineTextToken).not.toContain('var(--color-primary,');

        const primaryText = extractVar(lightBlock, '--color-primary-text');
        const secondaryText = extractVar(lightBlock, '--color-secondary-text');
        const errorText = extractVar(lightBlock, '--color-error-text');
        const mutedText = extractVar(lightBlock, '--color-muted-text');
        const focusRing = extractVar(lightBlock, '--color-focus-ring');
        const surfaceBorder = extractVar(lightBlock, '--color-surface-border');

        const primaryTintOnWhite = compositeAlphaHex(expectedSolidPrimary, 0.1, '#FFFFFF');
        const primaryTintOnCard = compositeAlphaHex(expectedSolidPrimary, 0.1, cardBg);

        const surfaces = [
          '#FFFFFF',
          cardBg,
          containerBg,
          scheduleFilterBg,
          ghostHoverBg,
          outlineHoverBg,
          primaryTintOnWhite,
          primaryTintOnCard,
          '#FEF2F2', // bg-red-50
          '#F3F4F6', // .bg-*-100
        ];

        for (const surfaceHex of surfaces) {
          const surfaceRgb = hexToRgb(surfaceHex);
          for (const fgHex of [primaryText, secondaryText, errorText, mutedText]) {
            expect(getContrastRatio(hexToRgb(fgHex), surfaceRgb)).toBeGreaterThanOrEqual(4.5);
            auditedPairs += 1;
          }
          expect(getContrastRatio(hexToRgb(focusRing), surfaceRgb)).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(surfaceBorder), surfaceRgb)).toBeGreaterThanOrEqual(3.0);
        }
      }
    }

    expect(auditedPairs).toBeGreaterThanOrEqual(600);
  });

  it('splits .bg-*-200, .bg-*-300, and .bg-*-400 across gray, slate, zinc, stone, and neutral into dedicated calibrated tiers', () => {
    const css = generateThemeStylesheet({
      ...sampleConfig,
      colorPrimary: '#F472B6',
      colorSecondary: '#FACC15',
      themePreset: 'romantic',
    });
    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    const prevHtmlClass = document.documentElement.className;
    document.documentElement.className = 'light';

    const families = ['gray', 'slate', 'zinc', 'stone', 'neutral'] as const;
    const shadeBackdrops: Record<'100' | '200' | '300' | '400', string[]> = {
      '100': ['#F3F4F6'],
      '200': ['#E4E4E7'],
      '300': ['#CBD5E1', '#D6D3D1'],
      '400': ['#94A3B8', '#90A1B9'],
    };

    const host = document.createElement('div');
    const nodesHtml: string[] = [];
    for (const family of families) {
      for (const shade of ['100', '200', '300', '400'] as const) {
        nodesHtml.push(`<div id="tier-${family}-${shade}" class="bg-${family}-${shade}"></div>`);
      }
    }
    nodesHtml.push(
      '<div id="paired-200-dark-700" class="bg-gray-200 dark:bg-gray-700"></div>'
    );
    host.innerHTML = nodesHtml.join('\n');
    document.body.appendChild(host);

    try {
      for (const family of families) {
        for (const shade of ['100', '200', '300', '400'] as const) {
          const computed = getComputedStyle(document.getElementById(`tier-${family}-${shade}`)!);
          const textVars = [
            '--color-primary-text',
            '--color-secondary-text',
            '--color-muted-text',
            '--color-error-text',
            '--color-warning-text',
            '--color-foreground',
          ];
          for (const backdropHex of shadeBackdrops[shade]) {
            const backdropRgb = hexToRgb(backdropHex);
            for (const varName of textVars) {
              const fgHex = computed.getPropertyValue(varName).trim();
              expect(getContrastRatio(hexToRgb(fgHex), backdropRgb)).toBeGreaterThanOrEqual(4.5);
            }
            const borderHex = computed.getPropertyValue('--color-surface-border').trim();
            const ringHex = computed.getPropertyValue('--color-focus-ring').trim();
            expect(getContrastRatio(hexToRgb(borderHex), backdropRgb)).toBeGreaterThanOrEqual(3.0);
            expect(getContrastRatio(hexToRgb(ringHex), backdropRgb)).toBeGreaterThanOrEqual(3.0);
          }
        }
      }

      // Switching to .dark ensures paired .bg-gray-200.dark:bg-gray-700 resolves dark-700 calibration instead of light-200
      document.documentElement.className = 'dark';
      const darkPairedPrimary = getComputedStyle(document.getElementById('paired-200-dark-700')!)
        .getPropertyValue('--color-primary-text')
        .trim();
      expect(getContrastRatio(hexToRgb(darkPairedPrimary), hexToRgb('#374151'))).toBeGreaterThanOrEqual(
        4.5
      );
    } finally {
      host.remove();
      styleEl.remove();
      document.documentElement.className = prevHtmlClass;
    }
  });

  it('calibrates romantic hovered primary buttons and custom --btn-primary-*/--btn-secondary-* overrides against paired labels (WCAG F24)', async () => {
    const { THEME_PRESET_KEYS } = await import('@/lib/theme/presets');

    const extractVar = (blockCss: string, varName: string): string => {
      const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = blockCss.match(new RegExp(`${escaped}:\\s*([^;]+);`, 'i'));
      return m ? m[1].trim() : '';
    };

    const evalColorMixSrgb = (expr: string, solidPrimaryHex: string, solidSecondaryHex: string): string => {
      const resolved = expr
        .replace(/var\(\s*--color-primary\s*(?:,\s*#[0-9a-fA-F]{6}\s*)?\)/gi, solidPrimaryHex)
        .replace(/var\(\s*--color-secondary\s*(?:,\s*#[0-9a-fA-F]{6}\s*)?\)/gi, solidSecondaryHex)
        .trim();
      if (/^#[0-9a-fA-F]{6}$/.test(resolved)) {
        return resolved;
      }
      const mixMatch = resolved.match(
        /^color-mix\(\s*in\s+srgb\s*,\s*(#[0-9a-fA-F]{6})\s+([\d.]+)%\s*,\s*(#[0-9a-fA-F]{6})(?:\s+([\d.]+)%)?\s*\)$/i
      );
      expect(mixMatch).not.toBeNull();
      const c1 = hexToRgb(mixMatch![1]);
      const p1 = Number(mixMatch![2]) / 100;
      const c2 = hexToRgb(mixMatch![3]);
      const p2 = mixMatch![4] !== undefined ? Number(mixMatch![4]) / 100 : 1 - p1;
      const total = p1 + p2;
      const w1 = p1 / total;
      const w2 = p2 / total;
      const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
      return `#${toHex(c1.r * w1 + c2.r * w2)}${toHex(c1.g * w1 + c2.g * w2)}${toHex(c1.b * w1 + c2.b * w2)}`;
    };

    // 1. Default presets (including romantic Blush & Gold) darken hover state and maintain >= 4.5:1 with #ffffff
    for (const preset of THEME_PRESET_KEYS) {
      for (const palette of [
        { primary: '#B91C1C', secondary: '#B45309' },
        { primary: '#F472B6', secondary: '#FACC15' },
        { primary: '#38BDF8', secondary: '#A3E635' },
      ]) {
        const css = generateDynamicStyles(palette.primary, palette.secondary, preset);
        const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
        const solidPrimary = extractVar(rootBlock, '--color-primary');
        const solidSecondary = extractVar(rootBlock, '--color-secondary');
        const primaryHoverRaw = extractVar(rootBlock, '--btn-primary-hover-bg');
        const primaryText = extractVar(rootBlock, '--btn-primary-text');

        expect(primaryHoverRaw.toLowerCase()).not.toContain('#ffffff');
        const hoverHex = evalColorMixSrgb(primaryHoverRaw, solidPrimary, solidSecondary);
        expect(getContrastRatio(hexToRgb(primaryText), hexToRgb(hoverHex))).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 2. Custom low-contrast button background/hover overrides calibrate against paired label tokens in :root and .dark
    const customF24Css = generateDynamicStyles('#F472B6', '#FACC15', 'romantic', {
      '--btn-primary-bg': '#fbcfe8',
      '--btn-primary-hover-bg': 'color-mix(in srgb, var(--color-primary, #F472B6) 88%, #ffffff)',
      '--btn-primary-text': '#ffffff',
      '--btn-secondary-bg': '#fef08a',
      '--btn-secondary-hover-bg': '#fde047',
      '--btn-secondary-text': '#ca8a04',
    });

    const rootCustom = customF24Css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    const darkCustom = customF24Css.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? '';

    for (const block of [rootCustom, darkCustom]) {
      const pBg = extractVar(block, '--btn-primary-bg');
      const pHover = extractVar(block, '--btn-primary-hover-bg');
      const pText = extractVar(block, '--btn-primary-text');
      const sBg = extractVar(block, '--btn-secondary-bg');
      const sHover = extractVar(block, '--btn-secondary-hover-bg');
      const sText = extractVar(block, '--btn-secondary-text');

      expect(pBg).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(pHover).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(sBg).toMatch(/^#[0-9a-fA-F]{6}$/);
      expect(sHover).toMatch(/^#[0-9a-fA-F]{6}$/);

      expect(getContrastRatio(hexToRgb(pText), hexToRgb(pBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(pText), hexToRgb(pHover))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(sText), hexToRgb(sBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(sText), hexToRgb(sHover))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('calibrates non-text tokens (input borders, --color-primary-border, floorplan borders, and --toast-action-bg) to strict >= 3.0:1 across all 5 presets and custom themeTokens overrides', async () => {
    const { THEME_PRESET_KEYS, getPresetTokens } = await import('@/lib/theme/presets');

    const extractVar = (blockCss: string, varName: string): string => {
      const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = blockCss.match(new RegExp(`${escaped}:\\s*([^;]+);`, 'i'));
      return m ? m[1].trim() : '';
    };

    const compositeRgbaOverHex = (raw: string, backdropHex: string): string => {
      const unwrapped = raw.replace(/^var\([^,]+,\s*([^)]+)\)$/, '$1').trim();
      if (/^#[0-9a-fA-F]{6}$/.test(unwrapped)) {
        return unwrapped;
      }
      const m = unwrapped.match(
        /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/i
      );
      if (!m) return backdropHex;
      const r = Number(m[1]);
      const g = Number(m[2]);
      const b = Number(m[3]);
      const a = m[4] !== undefined ? Number(m[4]) : 1;
      const bg = hexToRgb(backdropHex);
      const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
      return `#${toHex(r * a + bg.r * (1 - a))}${toHex(g * a + bg.g * (1 - a))}${toHex(b * a + bg.b * (1 - a))}`;
    };

    const compositeAlphaHex = (fgHex: string, alpha: number, backdropHex: string): string => {
      const fg = hexToRgb(fgHex);
      const bg = hexToRgb(backdropHex);
      const toHex = (n: number) => Math.round(n).toString(16).padStart(2, '0');
      return `#${toHex(fg.r * alpha + bg.r * (1 - alpha))}${toHex(fg.g * alpha + bg.g * (1 - alpha))}${toHex(fg.b * alpha + bg.b * (1 - alpha))}`;
    };

    const palettes = [
      { primary: '#B91C1C', secondary: '#B45309' },
      { primary: '#7F1D1D', secondary: '#92400E' },
      { primary: '#F472B6', secondary: '#FACC15' },
      { primary: '#1E3A8A', secondary: '#0F766E' },
    ];

    // 1. All 5 presets across light & dark modes (10 preset-mode pairs) x brand palettes
    for (const preset of THEME_PRESET_KEYS) {
      const lightPreset = getPresetTokens(preset, 'light');
      const lightContainerBg = compositeRgbaOverHex(lightPreset['--container-bg'], '#FFFFFF');
      const lightCardBg = compositeRgbaOverHex(lightPreset['--card-bg'], lightContainerBg);
      const lightInputBg = compositeRgbaOverHex(lightPreset['--input-bg'], lightCardBg);

      for (const palette of palettes) {
        const css = generateThemeStylesheet({
          colorPrimary: palette.primary,
          colorSecondary: palette.secondary,
          themePreset: preset,
        });

        const rootBlock = css.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
        const lightBlock = css.match(/\[data-surface="light"\]\s*\{([\s\S]*?)\}/)?.[1] ?? '';
        const darkBlock = css.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? '';

        // Keep --color-primary at solidPrimary (4.5:1 vs #FFFFFF)
        const expectedSolidPrimary = optimizeContrast(palette.primary, '#FFFFFF', 4.5);
        expect(extractVar(rootBlock, '--color-primary').toLowerCase()).toBe(
          expectedSolidPrimary.toLowerCase()
        );
        expect(extractVar(darkBlock, '--color-primary').toLowerCase()).toBe(
          expectedSolidPrimary.toLowerCase()
        );

        // Light input borders >= 3.0:1 against both --input-bg and --card-bg
        for (const borderVar of [
          '--input-border',
          '--input-error-border',
          '--input-success-border',
          '--input-warning-border',
        ]) {
          const lightBorderHex = extractVar(rootBlock, borderVar);
          expect(getContrastRatio(hexToRgb(lightBorderHex), hexToRgb(lightInputBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(lightBorderHex), hexToRgb(lightCardBg))).toBeGreaterThanOrEqual(3.0);
        }

        // Dark input borders >= 3.0:1 against both --input-bg and --card-bg
        const darkCardBg = extractVar(darkBlock, '--card-bg');
        const darkInputBg = extractVar(darkBlock, '--input-bg');
        for (const borderVar of [
          '--input-border',
          '--input-error-border',
          '--input-success-border',
          '--input-warning-border',
        ]) {
          const darkBorderHex = extractVar(darkBlock, borderVar);
          expect(getContrastRatio(hexToRgb(darkBorderHex), hexToRgb(darkInputBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(darkBorderHex), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(3.0);
        }

        // Light & dark floorplan borders >= 3.0:1 against --floorplan-table-bg and --canvas-bg
        for (const [block, label] of [
          [rootBlock, 'root'],
          [lightBlock, 'light'],
          [darkBlock, 'dark'],
        ] as const) {
          const canvasBg = extractVar(block, '--canvas-bg');
          const tableBg = extractVar(block, '--floorplan-table-bg');
          const tableBorder = extractVar(block, '--floorplan-table-border');
          const dimmedBg = extractVar(block, '--floorplan-seat-dimmed-bg');
          const dimmedBorder = extractVar(block, '--floorplan-seat-dimmed-border');

          expect(tableBorder).toMatch(/^#[0-9a-fA-F]{6}$/);
          expect(dimmedBorder).toMatch(/^#[0-9a-fA-F]{6}$/);
          expect({
            preset,
            label,
            ratio: getContrastRatio(hexToRgb(tableBorder), hexToRgb(tableBg)),
          }.ratio).toBeGreaterThanOrEqual(3.0);
          expect({
            preset,
            label,
            ratio: getContrastRatio(hexToRgb(tableBorder), hexToRgb(canvasBg)),
          }.ratio).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(dimmedBorder), hexToRgb(dimmedBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(dimmedBorder), hexToRgb(tableBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(dimmedBorder), hexToRgb(canvasBg))).toBeGreaterThanOrEqual(3.0);
        }

        // Toast action bg >= 3.0:1 against all 4 toast surface tokens in light & dark
        for (const block of [rootBlock, darkBlock]) {
          const actionBg = extractVar(block, '--toast-action-bg');
          for (const toastSurfaceVar of [
            '--toast-success-bg',
            '--toast-error-bg',
            '--toast-info-bg',
            '--toast-confirm-bg',
          ]) {
            const toastBg = extractVar(block, toastSurfaceVar);
            expect(getContrastRatio(hexToRgb(actionBg), hexToRgb(toastBg))).toBeGreaterThanOrEqual(3.0);
          }
        }

        // Contextual container --color-primary-border >= 3.0:1 on dark cards, bg-primary/10, and dark:bg-gray-700
        const styleEl = document.createElement('style');
        styleEl.textContent = css;
        document.head.appendChild(styleEl);
        const prevClass = document.documentElement.className;
        document.documentElement.className = 'dark';
        const host = document.createElement('div');
        host.innerHTML = `
          <div id="dark-card" class="bg-white dark:bg-gray-800">
            <div id="tint-card" class="bg-primary/10"></div>
            <button id="pill-700" class="bg-white dark:bg-gray-700"></button>
          </div>
        `;
        document.body.appendChild(host);
        try {
          const cardPrimaryBorder = getComputedStyle(document.getElementById('dark-card')!)
            .getPropertyValue('--color-primary-border')
            .trim();
          const tintPrimaryBorder = getComputedStyle(document.getElementById('tint-card')!)
            .getPropertyValue('--color-primary-border')
            .trim();
          const pillPrimaryBorder = getComputedStyle(document.getElementById('pill-700')!)
            .getPropertyValue('--color-primary-border')
            .trim();

          const blendedTintBg = compositeAlphaHex(expectedSolidPrimary, 0.1, darkCardBg);
          expect(getContrastRatio(hexToRgb(cardPrimaryBorder), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(cardPrimaryBorder), hexToRgb('#1F2937'))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(tintPrimaryBorder), hexToRgb(blendedTintBg))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(pillPrimaryBorder), hexToRgb('#374151'))).toBeGreaterThanOrEqual(3.0);
          expect(getContrastRatio(hexToRgb(pillPrimaryBorder), hexToRgb('#44403B'))).toBeGreaterThanOrEqual(3.0);
        } finally {
          host.remove();
          styleEl.remove();
          document.documentElement.className = prevClass;
        }
      }
    }

    // 2. Custom low-contrast themeTokens overrides are calibrated >= 3.0:1 across input, floorplan, and toast tokens
    const customOverrideCss = generateThemeStylesheet({
      colorPrimary: '#7F1D1D',
      colorSecondary: '#92400E',
      themePreset: 'classic',
      themeTokens: {
        '--input-bg': '#f8fafc',
        '--card-bg': '#ffffff',
        '--input-border': '#e2e8f0',
        '--input-error-border': '#fca5a5',
        '--input-success-border': '#86efac',
        '--input-warning-border': '#fde047',
        '--floorplan-table-bg': '#ffffff',
        '--canvas-bg': '#f1f5f9',
        '--floorplan-table-border': '#e2e8f0',
        '--floorplan-seat-dimmed-bg': '#e5e7eb',
        '--floorplan-seat-dimmed-border': '#d1d5db',
        '--toast-success-bg': '#dcfce7',
        '--toast-error-bg': '#fee2e2',
        '--toast-info-bg': '#dbeafe',
        '--toast-confirm-bg': '#f1f5f9',
        '--toast-action-bg': '#ffffff',
      },
    });

    const customRoot = customOverrideCss.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
    const customDark = customOverrideCss.match(/\.dark\s*\{([\s\S]*?)\}/)?.[1] ?? '';

    for (const borderVar of [
      '--input-border',
      '--input-error-border',
      '--input-success-border',
      '--input-warning-border',
    ]) {
      const rootBorder = extractVar(customRoot, borderVar);
      expect(getContrastRatio(hexToRgb(rootBorder), hexToRgb('#f8fafc'))).toBeGreaterThanOrEqual(3.0);
      expect(getContrastRatio(hexToRgb(rootBorder), hexToRgb('#ffffff'))).toBeGreaterThanOrEqual(3.0);

      const darkBorder = extractVar(customDark, borderVar);
      const darkInputBg = extractVar(customDark, '--input-bg');
      const darkCardBg = extractVar(customDark, '--card-bg');
      expect(getContrastRatio(hexToRgb(darkBorder), hexToRgb(darkInputBg))).toBeGreaterThanOrEqual(3.0);
      expect(getContrastRatio(hexToRgb(darkBorder), hexToRgb(darkCardBg))).toBeGreaterThanOrEqual(3.0);
    }

    const customRootTableBorder = extractVar(customRoot, '--floorplan-table-border');
    const customRootDimmedBorder = extractVar(customRoot, '--floorplan-seat-dimmed-border');
    expect(getContrastRatio(hexToRgb(customRootTableBorder), hexToRgb('#ffffff'))).toBeGreaterThanOrEqual(3.0);
    expect(getContrastRatio(hexToRgb(customRootTableBorder), hexToRgb('#f1f5f9'))).toBeGreaterThanOrEqual(3.0);
    expect(getContrastRatio(hexToRgb(customRootDimmedBorder), hexToRgb('#e5e7eb'))).toBeGreaterThanOrEqual(3.0);

    for (const block of [customRoot, customDark]) {
      const actionBg = extractVar(block, '--toast-action-bg');
      const actionHoverBg = extractVar(block, '--toast-action-hover-bg');
      const actionText = extractVar(block, '--toast-action-text');
      for (const toastSurfaceVar of [
        '--toast-success-bg',
        '--toast-error-bg',
        '--toast-info-bg',
        '--toast-confirm-bg',
      ]) {
        const toastBg = extractVar(block, toastSurfaceVar);
        expect(getContrastRatio(hexToRgb(actionBg), hexToRgb(toastBg))).toBeGreaterThanOrEqual(3.0);
      }
      expect(getContrastRatio(hexToRgb(actionText), hexToRgb(actionBg))).toBeGreaterThanOrEqual(4.5);
      expect(getContrastRatio(hexToRgb(actionText), hexToRgb(actionHoverBg))).toBeGreaterThanOrEqual(4.5);
    }
  });
});
