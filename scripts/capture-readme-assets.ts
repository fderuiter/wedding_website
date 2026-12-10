import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from '@playwright/test';
import sharp from 'sharp';
import { createStaticExportServer, normalizeStaticBasePath } from './serve-static-export.mjs';

type ColorTheme = 'light' | 'dark';

interface CaptureTarget {
  name: string;
  route: string;
  waitForSelector?: string;
}

const THEMES: readonly ColorTheme[] = ['light', 'dark'];

const CAPTURE_TARGETS: readonly CaptureTarget[] = [
  { name: 'preview-home', route: '/' },
  { name: 'preview-registry', route: '/registry/' },
  { name: 'preview-admin', route: '/admin/dashboard/' },
];

const VIEWPORT = { width: 1280, height: 800 } as const;
const REPO_ROOT = process.cwd();
const ASSETS_DIR = path.join(REPO_ROOT, 'docs', 'assets');
const DEFAULT_BASE_PATH = '/wedding_website/demo';

function resolveChromiumExecutable(): string | undefined {
  const explicitPath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (explicitPath && fs.existsSync(explicitPath)) {
    return explicitPath;
  }

  try {
    const defaultExecutable = chromium.executablePath();
    if (defaultExecutable && fs.existsSync(defaultExecutable)) {
      return undefined;
    }
  } catch {
    // Fall back to pre-installed Chromium binaries below
  }

  const msPlaywrightDir = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (fs.existsSync(msPlaywrightDir)) {
    const entries = fs
      .readdirSync(msPlaywrightDir)
      .filter((name) => name.startsWith('chromium-'))
      .sort()
      .reverse();
    for (const entry of entries) {
      const candidate = path.join(msPlaywrightDir, entry, 'chrome-linux64', 'chrome');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  if (fs.existsSync('/usr/bin/google-chrome')) {
    return '/usr/bin/google-chrome';
  }

  return undefined;
}

function ensureStaticExportBuilt(outDir: string, basePath: string, forceRebuild: boolean): void {
  const indexHtml = path.join(outDir, 'index.html');
  if (!forceRebuild && fs.existsSync(indexHtml)) {
    return;
  }
  console.log(`Building static showcase export into ${outDir} (basePath=${basePath || '/'})...`);
  const result = spawnSync('npm', ['run', 'build:export'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      NEXT_PUBLIC_BASE_PATH: basePath || DEFAULT_BASE_PATH,
    },
  });
  if (result.status !== 0) {
    throw new Error(`npm run build:export failed with exit code ${result.status ?? 1}`);
  }
}

async function startLocalStaticServer(
  outDir: string,
  basePath: string
): Promise<{ server: http.Server; origin: string }> {
  const server = createStaticExportServer({ outDir, basePath });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { server, origin: `http://127.0.0.1:${addr.port}` };
}

async function waitForPageSettled(page: Page, theme: ColorTheme): Promise<void> {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForLoadState('networkidle').catch(() => {
    // Allow static demo pages with background polls to settle cleanly
  });
  await page.evaluate(async (expectedTheme) => {
    window.localStorage.setItem('theme_mode', expectedTheme);
    document.cookie = `theme_mode=${expectedTheme}; path=/; SameSite=Lax`;
    document.documentElement.classList.toggle('dark', expectedTheme === 'dark');
    // Hide the floating interactive showcase bar so screenshots highlight the product UI cleanly
    const demoBar = document.querySelector('[aria-label="Interactive showcase controls"], [data-testid="demo-toolbar"]');
    if (demoBar instanceof HTMLElement) {
      demoBar.style.display = 'none';
    } else {
      for (const el of Array.from(document.querySelectorAll('div, aside, section, footer'))) {
        if (
          el instanceof HTMLElement &&
          el.textContent?.includes('INTERACTIVE SHOWCASE') &&
          window.getComputedStyle(el).position === 'fixed'
        ) {
          el.style.display = 'none';
        }
      }
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  }, theme);
  await page.waitForTimeout(450);
}

async function captureThemeScreenshots(
  browser: Browser,
  origin: string,
  basePath: string
): Promise<void> {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });

  for (const theme of THEMES) {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      colorScheme: theme,
      reducedMotion: 'reduce',
      deviceScaleFactor: 1,
    });

    await context.addCookies([
      {
        name: 'theme_mode',
        value: theme,
        url: origin,
        sameSite: 'Lax',
      },
    ]);

    await context.addInitScript((initialTheme: ColorTheme) => {
      window.localStorage.setItem('theme_mode', initialTheme);
      document.cookie = `theme_mode=${initialTheme}; path=/; SameSite=Lax`;
      document.documentElement.classList.toggle('dark', initialTheme === 'dark');
    }, theme);

    const page = await context.newPage();

    for (const target of CAPTURE_TARGETS) {
      const normalizedRoute = target.route.startsWith('/') ? target.route : `/${target.route}`;
      const targetUrl = `${origin}${basePath}${normalizedRoute}`;
      console.log(`Capturing [${theme}] ${targetUrl} -> ${target.name}-${theme}.png`);

      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await waitForPageSettled(page, theme);

      if (target.waitForSelector) {
        await page.waitForSelector(target.waitForSelector, { timeout: 15_000 });
      }

      const rawBuffer = await page.screenshot({
        type: 'png',
        fullPage: false,
        animations: 'disabled',
      });

      const outPath = path.join(ASSETS_DIR, `${target.name}-${theme}.png`);
      await sharp(rawBuffer)
        .png({ compressionLevel: 9, palette: true, quality: 90 })
        .toFile(outPath);

      const stat = fs.statSync(outPath);
      console.log(`  Saved ${path.relative(REPO_ROOT, outPath)} (${Math.round(stat.size / 1024)} KB)`);
    }

    await context.close();
  }
}

async function renderSocialPreviewPng(): Promise<void> {
  const svgPath = path.join(ASSETS_DIR, 'social-preview.svg');
  const pngPath = path.join(ASSETS_DIR, 'social-preview.png');
  if (!fs.existsSync(svgPath)) {
    return;
  }
  await sharp(svgPath)
    .resize(1280, 640)
    .png({ compressionLevel: 9, palette: true, quality: 92 })
    .toFile(pngPath);
  const stat = fs.statSync(pngPath);
  console.log(`  Rendered ${path.relative(REPO_ROOT, pngPath)} (${Math.round(stat.size / 1024)} KB)`);
}

async function main(): Promise<void> {
  const forceRebuild = process.argv.includes('--rebuild');
  const explicitBaseUrl = process.env.CAPTURE_BASE_URL?.trim();
  const basePath = normalizeStaticBasePath(
    process.env.NEXT_PUBLIC_BASE_PATH ?? DEFAULT_BASE_PATH
  );
  const outDir = path.resolve(process.env.STATIC_EXPORT_DIR || path.join(REPO_ROOT, 'out'));

  let server: http.Server | undefined;
  let origin: string;
  let effectiveBasePath = basePath;

  if (explicitBaseUrl) {
    const parsed = new URL(explicitBaseUrl);
    origin = parsed.origin;
    effectiveBasePath = normalizeStaticBasePath(parsed.pathname);
  } else {
    ensureStaticExportBuilt(outDir, basePath, forceRebuild);
    const started = await startLocalStaticServer(outDir, basePath);
    server = started.server;
    origin = started.origin;
  }

  const executablePath = resolveChromiumExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-gpu',
      '--disable-dev-shm-usage',
      '--disk-cache-size=1',
    ],
  });

  try {
    await captureThemeScreenshots(browser, origin, effectiveBasePath);
    await renderSocialPreviewPng();
    console.log('README visual assets capture complete.');
  } finally {
    await browser.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
}

main().catch((err: unknown) => {
  console.error('Failed to capture README assets:', err);
  process.exit(1);
});
