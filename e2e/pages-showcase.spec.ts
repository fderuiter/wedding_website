import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { a11yConfig } from '../src/a11y-config';
import { resolveShowcasePath, withBasePath } from '../src/lib/basePath';

const BUNDLE_DIR = path.resolve(
  process.cwd(),
  process.env.PAGES_BUNDLE_DIR || 'docs-portal/.vitepress/dist'
);

function normalizePortalBasePath(rawBase?: string | null): string {
  const cleaned = String(rawBase ?? '')
    .trim()
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return cleaned ? `/${cleaned}/` : '/';
}

function detectBuiltPortalBasePath(bundleDir: string): string {
  const indexHtmlPath = path.join(bundleDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    try {
      const html = fs.readFileSync(indexHtmlPath, 'utf8');
      const demoNavMatch = html.match(/href="([^"]*?)\/demo\/"/);
      if (demoNavMatch) {
        return normalizePortalBasePath(demoNavMatch[1]);
      }
    } catch {
      // Fall back to root '/' if unreadable
    }
  }
  return '/';
}

const PORTAL_BASE_PATH =
  process.env.PAGES_BASE_PATH !== undefined
    ? normalizePortalBasePath(process.env.PAGES_BASE_PATH)
    : process.env.VITEPRESS_BASE !== undefined
      ? normalizePortalBasePath(process.env.VITEPRESS_BASE)
      : detectBuiltPortalBasePath(BUNDLE_DIR);

const SUBPATH_PREFIX = PORTAL_BASE_PATH === '/' ? '' : PORTAL_BASE_PATH.slice(0, -1);
const DEMO_BASE_PATH = `${SUBPATH_PREFIX}/demo`;
const STORYBOOK_BASE_PATH = `${SUBPATH_PREFIX}/storybook`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.wasm': 'application/wasm',
};

function resolveBundleFile(bundleRoot: string, relativeUrlPath: string): string | null {
  const cleanRel = relativeUrlPath.replace(/^\/+/, '');
  const candidate = path.resolve(bundleRoot, cleanRel);
  if (!candidate.startsWith(bundleRoot)) {
    return null;
  }

  if (fs.existsSync(candidate)) {
    const stat = fs.statSync(candidate);
    if (stat.isFile()) {
      return candidate;
    }
    if (stat.isDirectory()) {
      const indexHtml = path.join(candidate, 'index.html');
      if (fs.existsSync(indexHtml) && fs.statSync(indexHtml).isFile()) {
        return indexHtml;
      }
    }
  }

  const htmlSibling = `${candidate}.html`;
  if (fs.existsSync(htmlSibling) && fs.statSync(htmlSibling).isFile()) {
    return htmlSibling;
  }

  const nestedIndex = path.join(candidate, 'index.html');
  if (fs.existsSync(nestedIndex) && fs.statSync(nestedIndex).isFile()) {
    return nestedIndex;
  }

  return null;
}

function attachStrictRuntimeMonitors(page: Page) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedResponses: string[] = [];

  page.on('pageerror', (err) => {
    pageErrors.push(`${page.url()} :: ${err.message}`);
  });

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(`${page.url()} :: ${msg.text()}`);
    }
  });

  page.on('response', (res) => {
    if (res.status() >= 400) {
      failedResponses.push(`${res.status()} ${res.request().method()} ${res.url()}`);
    }
  });

  return { pageErrors, consoleErrors, failedResponses };
}

async function expectZeroAxeViolations(page: Page, includeSelector?: string | string[]) {
  await page.waitForFunction(() => {
    const heroNav = document.querySelector('nav[aria-label="Primary navigation"]');
    return !heroNav || window.getComputedStyle(heroNav).opacity === '1';
  });
  const builder = new AxeBuilder({ page }).withTags(a11yConfig.runOnly.values);
  if (includeSelector) {
    builder.include(includeSelector);
  }
  if (a11yConfig.rules) {
    builder.options({ rules: a11yConfig.rules });
  }
  const results = await builder.analyze();
  expect(results.violations).toEqual([]);
}

async function waitForDemoHydration(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-static-demo', 'true', {
    timeout: 15000,
  });
  await expect(page.getByTestId('demo-toolbar')).toBeVisible({ timeout: 15000 });
}

const hasBuiltPagesBundle =
  fs.existsSync(path.join(BUNDLE_DIR, 'index.html')) &&
  fs.existsSync(path.join(BUNDLE_DIR, 'demo', 'index.html')) &&
  fs.existsSync(path.join(BUNDLE_DIR, 'storybook', 'index.html'));

async function stubExternalRequests(context: BrowserContext) {
  await context.route(/^https?:\/\/(?!127\.0\.0\.1(?::|\/|$)|localhost(?::|\/|$))/i, async (route) => {
    await route.fulfill({
      status: 204,
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: '',
    });
  });
}

test.describe(`Unified GitHub Pages Showcase (${PORTAL_BASE_PATH})`, () => {
  test.skip(
    !hasBuiltPagesBundle,
    'Unified GitHub Pages bundle not present in docs-portal/.vitepress/dist; run npm run pages:build first.'
  );

  let server: http.Server | null = null;
  let origin = '';

  test.beforeAll(async () => {
    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = decodeURIComponent(reqUrl.pathname);

      if (pathname === '/favicon.ico') {
        const favicon = resolveBundleFile(BUNDLE_DIR, 'demo/assets/favicon.png');
        if (favicon) {
          res.writeHead(200, { 'Content-Type': 'image/png' });
          res.end(fs.readFileSync(favicon));
          return;
        }
      }

      if (SUBPATH_PREFIX && pathname === SUBPATH_PREFIX) {
        res.writeHead(301, { Location: `${SUBPATH_PREFIX}/` });
        res.end();
        return;
      }

      if (SUBPATH_PREFIX && !pathname.startsWith(`${SUBPATH_PREFIX}/`)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Not Found Outside Subpath: ${pathname}`);
        return;
      }

      const subRelPath = pathname.slice(PORTAL_BASE_PATH.length);
      const resolvedFile = resolveBundleFile(BUNDLE_DIR, subRelPath);
      if (!resolvedFile) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Asset Not Found: ${pathname}`);
        return;
      }

      const ext = path.extname(resolvedFile).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';
      const isImmutableAsset = pathname.includes('/_next/static/') || pathname.includes('/assets/');
      res.writeHead(200, {
        'Content-Type': contentType,
        'Cache-Control': isImmutableAsset ? 'public, max-age=3600' : 'no-cache',
      });
      res.end(fs.readFileSync(resolvedFile));
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => {
        server!.close(() => resolve());
      });
      server = null;
    }
  });

  test(`serves VitePress Documentation Portal and Storybook Component Showcase under ${PORTAL_BASE_PATH}`, async ({
    context,
    page,
  }) => {
    test.setTimeout(60_000);
    await stubExternalRequests(context);
    const monitors = attachStrictRuntimeMonitors(page);

    if (SUBPATH_PREFIX) {
      const escapedResponse = await page.request.get(`${origin}/demo/`);
      expect(escapedResponse.status()).toBe(404);
    }

    // Verify crawler metadata endpoints (sitemap.xml and robots.txt)
    const sitemapResponse = await page.request.get(`${origin}${PORTAL_BASE_PATH}sitemap.xml`);
    expect(sitemapResponse.status()).toBe(200);
    const sitemapBody = await sitemapResponse.text();
    expect(sitemapBody).toContain('<urlset');
    expect(sitemapBody).toContain('</urlset>');
    expect(sitemapBody).toContain(`${PORTAL_BASE_PATH}architecture/architecture.html`);
    expect(sitemapBody).toContain(`${PORTAL_BASE_PATH}demo/</loc>`);
    expect(sitemapBody).toContain(`${PORTAL_BASE_PATH}demo/registry/</loc>`);
    expect(sitemapBody).toContain(`${PORTAL_BASE_PATH}demo/heart/</loc>`);
    expect(sitemapBody).toContain(`${PORTAL_BASE_PATH}storybook/</loc>`);
    expect(sitemapBody).not.toContain(`${PORTAL_BASE_PATH}demo/admin/`);

    const robotsResponse = await page.request.get(`${origin}${PORTAL_BASE_PATH}robots.txt`);
    expect(robotsResponse.status()).toBe(200);
    const robotsBody = await robotsResponse.text();
    expect(robotsBody).toContain('User-agent: *');
    expect(robotsBody).toContain('Allow: /');
    expect(robotsBody).toMatch(
      new RegExp(`Sitemap:\\s+https?://[^\\s]+${escapeRegExp(PORTAL_BASE_PATH)}sitemap\\.xml`)
    );

    const llmsResponse = await page.request.get(`${origin}${PORTAL_BASE_PATH}llms.txt`);
    expect(llmsResponse.status()).toBe(200);
    const llmsBody = await llmsResponse.text();
    expect(llmsBody).toContain('# Wedding Platform');
    expect(llmsBody).toMatch(
      new RegExp(`\\[Live Demo\\]\\(https?://[^)]+${escapeRegExp(PORTAL_BASE_PATH)}demo/\\)`)
    );
    expect(llmsBody).toMatch(
      new RegExp(`\\[Storybook\\]\\(https?://[^)]+${escapeRegExp(PORTAL_BASE_PATH)}storybook/\\)`)
    );
    expect(llmsBody).toMatch(
      new RegExp(`\\[API Explorer\\]\\(https?://[^)]+${escapeRegExp(PORTAL_BASE_PATH)}api/\\)`)
    );
    expect(llmsBody).toContain('https://github.com/fderuiter/wedding_website');
    expect(llmsBody).toMatch(
      new RegExp(`https?://[^)\\s]+${escapeRegExp(PORTAL_BASE_PATH)}architecture/architecture\\.html`)
    );

    const llmsFullResponse = await page.request.get(`${origin}${PORTAL_BASE_PATH}llms-full.txt`);
    expect(llmsFullResponse.status()).toBe(200);
    const llmsFullBody = await llmsFullResponse.text();
    expect(llmsFullBody).toContain('# Wedding Platform');
    expect(llmsFullBody).toContain('## System Architecture');
    expect(llmsFullBody).toMatch(
      new RegExp(
        `Canonical URL:\\s+https?://[^\\s]+${escapeRegExp(PORTAL_BASE_PATH)}architecture/architecture\\.html`
      )
    );
    expect(llmsFullBody).not.toContain('AUTO-GENERATED FILE:');

    await page.goto(`${origin}${PORTAL_BASE_PATH}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('link', { name: 'Live Demo' }).first()).toHaveAttribute(
      'href',
      `${DEMO_BASE_PATH}/`
    );
    await expect(page.getByRole('link', { name: 'Storybook' }).first()).toHaveAttribute(
      'href',
      `${STORYBOOK_BASE_PATH}/`
    );

    // Verify condensed top navigation bar (<= 6 top-level items) with Docs dropdown and Star on GitHub
    const topNavItems = page.locator('.VPNavBarMenu > .VPNavBarMenuLink, .VPNavBarMenu > .VPNavBarMenuGroup');
    const topNavCount = await topNavItems.count();
    expect(topNavCount).toBeGreaterThan(0);
    expect(topNavCount).toBeLessThanOrEqual(6);
    await expect(page.locator('.VPNavBarMenu').getByRole('button', { name: 'Docs' })).toBeVisible();
    const navStarLink = page.locator('.VPNavBarMenu').getByRole('link', { name: 'Star on GitHub' });
    await expect(navStarLink).toBeVisible();
    await expect(navStarLink).toHaveAttribute('href', 'https://github.com/fderuiter/wedding_website');

    // Verify three hero actions: Live Demo (1st), Star on GitHub (2nd), Quick Start (3rd)
    const heroActions = page.locator('.VPHero .actions .action a');
    await expect(heroActions).toHaveCount(3);
    await expect(heroActions.nth(0)).toHaveText('Live Demo');
    await expect(heroActions.nth(0)).toHaveAttribute('href', `${DEMO_BASE_PATH}/`);
    await expect(heroActions.nth(1)).toHaveText('Star on GitHub');
    await expect(heroActions.nth(1)).toHaveAttribute(
      'href',
      'https://github.com/fderuiter/wedding_website'
    );
    await expect(heroActions.nth(2)).toHaveText('Quick Start');

    await expect(page.locator('footer a[href="https://github.com/fderuiter/wedding_website"]')).toBeVisible();
    await expect(
      page.locator('footer a[href="https://github.com/fderuiter/wedding_website/blob/main/LICENSE"]')
    ).toBeVisible();

    const homeTitle = await page.title();
    const homeMetaDescription = await page
      .locator('meta[name="description"]')
      .first()
      .getAttribute('content');
    const homeCanonical = await page.locator('link[rel="canonical"]').first().getAttribute('href');
    const homeOgTitle = await page.locator('meta[property="og:title"]').first().getAttribute('content');
    const homeOgDescription = await page
      .locator('meta[property="og:description"]')
      .first()
      .getAttribute('content');
    const homeOgUrl = await page.locator('meta[property="og:url"]').first().getAttribute('content');
    const homeOgImage = await page.locator('meta[property="og:image"]').first().getAttribute('content');
    const homeTwitterCard = await page
      .locator('meta[name="twitter:card"]')
      .first()
      .getAttribute('content');
    const homeTwitterTitle = await page
      .locator('meta[name="twitter:title"]')
      .first()
      .getAttribute('content');
    const homeTwitterDescription = await page
      .locator('meta[name="twitter:description"]')
      .first()
      .getAttribute('content');
    const homeTwitterImage = await page
      .locator('meta[name="twitter:image"]')
      .first()
      .getAttribute('content');

    expect(homeCanonical).toMatch(new RegExp(`^https?://.+${escapeRegExp(PORTAL_BASE_PATH)}$`));
    for (const titleValue of [homeTitle, homeOgTitle, homeTwitterTitle]) {
      expect(titleValue).toMatch(/self-hosted wedding website/i);
      expect(titleValue).toMatch(/gift registry/i);
    }
    for (const descValue of [homeMetaDescription, homeOgDescription, homeTwitterDescription]) {
      expect(descValue).toMatch(/self-hosted wedding website/i);
      expect(descValue).toMatch(/0% fees/i);
      expect(descValue).toMatch(/multi-event rsvp/i);
      expect(descValue).toMatch(/seating chart/i);
      expect(descValue).toMatch(/gift registry/i);
      expect(descValue).toMatch(/next\.js/i);
      expect(descValue).toMatch(/postgresql/i);
    }
    expect(homeOgUrl).toBe(homeCanonical);
    expect(homeOgImage).toMatch(
      new RegExp(`^https?://.+${escapeRegExp(PORTAL_BASE_PATH)}docs/assets/social-preview\\.png$`)
    );
    expect(homeTwitterCard).toBe('summary_large_image');
    expect(homeTwitterImage).toBe(homeOgImage);

    // Verify root SoftwareApplication JSON-LD block on /
    const rootJsonLdScripts = page.locator('script[type="application/ld+json"]');
    await expect(rootJsonLdScripts).toHaveCount(1);
    const rootJsonLd = JSON.parse((await rootJsonLdScripts.first().textContent()) || '{}') as {
      '@context'?: string;
      '@type'?: string;
      name?: string;
      applicationCategory?: string;
      operatingSystem?: string;
      description?: string;
      url?: string;
      image?: string;
      license?: string;
      codeRepository?: string;
      offers?: { '@type'?: string; price?: string; priceCurrency?: string };
    };
    expect(rootJsonLd['@context']).toBe('https://schema.org');
    expect(rootJsonLd['@type']).toBe('SoftwareApplication');
    expect(rootJsonLd.name).toBe('Wedding Website & Custom Registry');
    expect(rootJsonLd.applicationCategory).toBe('WebApplication');
    expect(rootJsonLd.operatingSystem).toBe('Web, Docker, Node.js');
    expect(rootJsonLd.description).toBe(homeMetaDescription);
    expect(rootJsonLd.url).toBe(homeCanonical);
    expect(rootJsonLd.image).toBe(homeOgImage);
    expect(rootJsonLd.license).toBe('https://www.gnu.org/licenses/agpl-3.0.html');
    expect(rootJsonLd.codeRepository).toBe('https://github.com/fderuiter/wedding_website');
    expect(rootJsonLd.offers).toEqual({
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'USD',
    });

    // Verify hero + 5 gallery preview images render cleanly in light mode with descriptive alt text
    const expectedPreviews = [
      'preview-home',
      'preview-registry',
      'preview-admin',
      'preview-seating',
      'preview-3d-scene',
      'preview-rsvp',
    ];
    for (const previewName of expectedPreviews) {
      const lightImg = page.locator(`img[src*="${previewName}-light.png"]`).first();
      await lightImg.scrollIntoViewIfNeeded();
      await expect(lightImg).toBeVisible();
      const alt = await lightImg.getAttribute('alt');
      expect(alt && alt.trim().length).toBeGreaterThan(10);
      await expect
        .poll(async () =>
          lightImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)
        )
        .toBe(true);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectZeroAxeViolations(page, '.landing-showcase');
    const lightPortalAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .exclude('.DocSearch-Button')
      .analyze();
    expect(lightPortalAxe.violations).toEqual([]);
    await page.screenshot({ path: '/tmp/pages-portal.png', fullPage: true, animations: 'disabled' });

    // Toggle VitePress appearance switch to dark mode and verify dark preview swap + zero Axe violations
    const themeSwitch = page.locator('.VPNavBarAppearance .VPSwitchAppearance').first();
    await expect(themeSwitch).toBeVisible();
    await themeSwitch.click();
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    for (const previewName of expectedPreviews) {
      const darkImg = page.locator(`img[src*="${previewName}-dark.png"]`).first();
      const lightImg = page.locator(`img[src*="${previewName}-light.png"]`).first();
      await darkImg.scrollIntoViewIfNeeded();
      await expect(darkImg).toBeVisible();
      await expect(lightImg).toBeHidden();
      const alt = await darkImg.getAttribute('alt');
      expect(alt && alt.trim().length).toBeGreaterThan(10);
      await expect
        .poll(async () =>
          darkImg.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)
        )
        .toBe(true);
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await expectZeroAxeViolations(page, '.landing-showcase');
    const darkPortalAxe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .exclude('.DocSearch-Button')
      .analyze();
    expect(darkPortalAxe.violations).toEqual([]);
    await page.screenshot({
      path: '/tmp/pages-portal-dark.png',
      fullPage: true,
      animations: 'disabled',
    });
    // Restore light mode for subsequent checks
    await themeSwitch.click();
    await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

    // Verify per-page SEO metadata and reverse-mapped GitHub editLink on a staged architecture doc
    await page.goto(`${origin}${PORTAL_BASE_PATH}architecture/architecture`, {
      waitUntil: 'domcontentloaded',
    });
    const archCanonical = await page.locator('link[rel="canonical"]').first().getAttribute('href');
    const archOgTitle = await page.locator('meta[property="og:title"]').first().getAttribute('content');
    const archOgUrl = await page.locator('meta[property="og:url"]').first().getAttribute('content');
    expect(archCanonical).toMatch(
      new RegExp(`^https?://.+${escapeRegExp(PORTAL_BASE_PATH)}architecture/architecture\\.html$`)
    );
    expect(archOgUrl).toBe(archCanonical);
    expect(archOgTitle).toBeTruthy();
    expect(archOgTitle).not.toBe(homeOgTitle);
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Edit this page on GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/fderuiter/wedding_website/edit/main/ARCHITECTURE.md'
    );

    await page.goto(`${origin}${PORTAL_BASE_PATH}development/readme.html`, {
      waitUntil: 'domcontentloaded',
    });
    const testingDocLinks = page.locator('main a', { hasText: '.github/TESTING.md' });
    const testingLinkCount = await testingDocLinks.count();
    expect(testingLinkCount).toBeGreaterThan(0);
    for (let i = 0; i < testingLinkCount; i += 1) {
      const href = await testingDocLinks.nth(i).getAttribute('href');
      expect(href).toBeTruthy();
      expect(href).not.toContain('.github/TESTING.md');
      expect(href).toMatch(
        new RegExp(`^${escapeRegExp(PORTAL_BASE_PATH)}development/testing(?:\\.html)?$`)
      );
      const linkedRes = await page.request.get(`${origin}${href}`);
      expect(linkedRes.status()).toBe(200);
    }

    await page.goto(`${origin}${PORTAL_BASE_PATH}api/`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toContainText('API');

    const storybookHtmlResponse = await page.request.get(`${origin}${STORYBOOK_BASE_PATH}/`);
    expect(storybookHtmlResponse.status()).toBe(200);
    const storybookHtml = await storybookHtmlResponse.text();
    const storybookTitles = storybookHtml.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi) ?? [];
    expect(storybookTitles).toEqual(['<title>Wedding Platform Storybook</title>']);
    expect(storybookHtml).not.toContain('storybook - Storybook');
    expect(storybookHtml).toContain('property="og:title"');
    expect(storybookHtml).toContain('docs/assets/social-preview.png');
    expect(storybookHtml).toMatch(
      new RegExp(
        `<link[^>]+rel="canonical"[^>]+href="https?://[^"]+${escapeRegExp(STORYBOOK_BASE_PATH)}/"`
      )
    );
    expect(storybookHtml).toContain(`href="${PORTAL_BASE_PATH}"`);
    expect(storybookHtml).toContain(`href="${DEMO_BASE_PATH}/"`);
    expect(storybookHtml).toContain(`href="${PORTAL_BASE_PATH}api/"`);

    await page.goto(`${origin}${STORYBOOK_BASE_PATH}/`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#root')).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(/Wedding Platform Storybook/i);
    await expect(page.locator('nav[aria-label="Showcase navigation"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.locator(`nav[aria-label="Showcase navigation"] a[href="${PORTAL_BASE_PATH}"]`)
    ).toBeVisible();
    await expect(
      page.locator(`nav[aria-label="Showcase navigation"] a[href="${DEMO_BASE_PATH}/"]`)
    ).toBeVisible();
    await expect(
      page.locator(`nav[aria-label="Showcase navigation"] a[href="${PORTAL_BASE_PATH}api/"]`)
    ).toBeVisible();
    await expect(
      page.locator('a[href="https://github.com/fderuiter/wedding_website"]').first()
    ).toBeVisible({ timeout: 15_000 });
    const storybookStarLink = page.getByRole('link', { name: 'Star on GitHub' });
    await expect(storybookStarLink).toBeVisible({ timeout: 15_000 });
    await expect(storybookStarLink).toHaveAttribute(
      'href',
      'https://github.com/fderuiter/wedding_website'
    );
    await expect(storybookStarLink).toHaveAttribute('target', '_blank');
    await expect(storybookStarLink).toHaveAttribute('rel', 'noopener noreferrer');
    const firstStoryItem = page
      .locator(
        '#storybook-explorer-tree [data-nodetype="story"] a, #storybook-explorer-tree [data-nodetype="story"], #storybook-explorer-tree a[href*="/story/"]'
      )
      .first();
    await expect(firstStoryItem).toBeVisible({ timeout: 15_000 });
    await firstStoryItem.click();

    const storybookPreviewFrame = page.frameLocator('iframe#storybook-preview-iframe');
    await expect(storybookPreviewFrame.locator('#storybook-root')).toBeVisible({ timeout: 15_000 });
    await expect(storybookPreviewFrame.locator('#storybook-root > *').first()).toBeAttached({
      timeout: 15_000,
    });
    expect(await storybookPreviewFrame.locator('#storybook-root > *').count()).toBeGreaterThan(0);
    await expectZeroAxeViolations(page, ['#storybook-preview-iframe', '#storybook-root']);
    await page.screenshot({ path: '/tmp/pages-storybook.png', animations: 'disabled' });

    expect(monitors.pageErrors).toEqual([]);
    expect(monitors.failedResponses).toEqual([]);
    expect(monitors.consoleErrors).toEqual([]);
  });

  test('serves Guest Demo, archetype & theme switching, registry persistence, and Setup Wizard with zero Axe violations', async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000);
    await stubExternalRequests(context);
    const monitors = attachStrictRuntimeMonitors(page);

    await page.goto(`${origin}${DEMO_BASE_PATH}/`, { waitUntil: 'domcontentloaded' });
    await waitForDemoHydration(page);

    // Verify exported demo HTML metadata uses open-source showcase branding, social-preview.png, and valid JSON-LD
    const demoIndexHtml = fs.readFileSync(path.join(BUNDLE_DIR, 'demo', 'index.html'), 'utf8');
    const canonicalHref = await page.locator('link[rel="canonical"]').first().getAttribute('href');
    const demoTitle = await page.title();
    const ogTitle = await page.locator('meta[property="og:title"]').first().getAttribute('content');
    const ogDescription = await page
      .locator('meta[property="og:description"]')
      .first()
      .getAttribute('content');
    const ogUrl = await page.locator('meta[property="og:url"]').first().getAttribute('content');
    const ogImage = await page.locator('meta[property="og:image"]').first().getAttribute('content');
    const twitterImage = await page
      .locator('meta[name="twitter:image"]')
      .first()
      .getAttribute('content');
    for (const metaValue of [canonicalHref, ogUrl, ogImage, twitterImage]) {
      expect(metaValue).toBeTruthy();
      expect(metaValue).not.toContain('example.com');
      expect(metaValue).not.toContain(`${DEMO_BASE_PATH}${DEMO_BASE_PATH}`);
    }
    expect(demoTitle).toContain('Wedding Website & Custom Registry');
    expect(demoTitle).not.toContain('Alex & Taylor');
    expect(ogTitle).toContain('Wedding Website & Custom Registry');
    expect(ogTitle).not.toContain('Alex & Taylor');
    expect(ogDescription).toMatch(/open-source/i);
    expect(canonicalHref).toMatch(new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/?$`));
    expect(ogUrl).toMatch(new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/?$`));
    expect(ogImage).toMatch(
      new RegExp(`^https?://.+${escapeRegExp(PORTAL_BASE_PATH)}docs/assets/social-preview\\.png$`)
    );
    expect(twitterImage).toBe(ogImage);
    expect(demoIndexHtml).not.toMatch(/href="https?:\/\/example\.com\b/i);

    await expect(page.locator('meta[name="application/ld+json"]')).toHaveCount(0);
    const jsonLdScripts = page.locator('script[type="application/ld+json"]');
    await expect(jsonLdScripts).toHaveCount(1);
    const parsedJsonLd = JSON.parse((await jsonLdScripts.first().textContent()) || '{}') as {
      '@context'?: string;
      '@type'?: string;
      name?: string;
      image?: string;
    };
    expect(parsedJsonLd['@context']).toBe('https://schema.org');
    expect(parsedJsonLd['@type']).toBe('SoftwareApplication');
    expect(parsedJsonLd.name).toBe('Wedding Website & Custom Registry');
    expect(parsedJsonLd.image).toBe(ogImage);

    // Verify public demo subroutes inherit open-source platform title template & social-preview.png
    for (const subroute of ['registry', 'heart', 'guest']) {
      const subrouteHtmlPath = path.join(BUNDLE_DIR, 'demo', subroute, 'index.html');
      expect(fs.existsSync(subrouteHtmlPath)).toBe(true);
      const subrouteHtml = fs.readFileSync(subrouteHtmlPath, 'utf8');
      expect(subrouteHtml).toContain('Wedding Website &amp; Custom Registry');
      expect(subrouteHtml).toContain(`${PORTAL_BASE_PATH}docs/assets/social-preview.png`);
      expect(subrouteHtml).not.toMatch(/<title>[^<]*Alex &amp; Taylor/i);
    }

    const projectInfoHtmlPath = path.join(BUNDLE_DIR, 'demo', 'project-info', 'index.html');
    if (fs.existsSync(projectInfoHtmlPath)) {
      const projectInfoHtml = fs.readFileSync(projectInfoHtmlPath, 'utf8');
      expect(projectInfoHtml).not.toMatch(
        /<(?:link[^>]+rel="canonical"|meta[^>]+(?:property="og:(?:url|image)"|name="twitter:image"))[^>]*example\.com/i
      );
      expect(projectInfoHtml).toContain(`${DEMO_BASE_PATH}/project-info`);
      expect(projectInfoHtml).not.toContain(`${DEMO_BASE_PATH}${DEMO_BASE_PATH}`);
    }

    await expect(page.locator('a[href*="example.com"]')).toHaveCount(0);
    await expect(page.getByTestId('demo-portal-link')).toHaveCount(0);
    await expect(page.getByTestId('demo-link-docs')).toHaveAttribute(
      'href',
      resolveShowcasePath('/', DEMO_BASE_PATH)
    );
    await expect(page.getByTestId('demo-link-api')).toHaveAttribute(
      'href',
      resolveShowcasePath('/api/', DEMO_BASE_PATH)
    );
    await expect(page.getByTestId('demo-link-storybook')).toHaveAttribute(
      'href',
      resolveShowcasePath('/storybook/', DEMO_BASE_PATH)
    );
    const githubLink = page.getByTestId('demo-link-github');
    await expect(githubLink).toBeVisible();
    await expect(githubLink).toHaveAttribute(
      'href',
      'https://github.com/fderuiter/wedding_website'
    );
    await expect(githubLink).toHaveAttribute('target', '_blank');
    await expect(githubLink).toHaveAttribute('rel', 'noopener noreferrer');

    // Verify Star on GitHub remains visible when toolbar is collapsed
    await page.getByTestId('demo-toolbar-toggle').click();
    await expect(page.getByTestId('demo-toolbar-toggle')).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    await expect(githubLink).toBeVisible();
    await page.getByTestId('demo-toolbar-toggle').click();
    await expect(page.getByTestId('demo-toolbar-toggle')).toHaveAttribute(
      'aria-expanded',
      'true'
    );

    // Verify Explore flagship quick links
    await expect(page.getByTestId('demo-explore-heart')).toHaveAttribute(
      'href',
      new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/heart/?$`)
    );
    await expect(page.getByTestId('demo-explore-registry')).toHaveAttribute(
      'href',
      new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/registry/?$`)
    );
    await expect(page.getByTestId('demo-explore-seating')).toHaveAttribute(
      'href',
      new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/admin/dashboard/seating-chart/?$`)
    );

    await expect(page.locator('main#main-content')).toBeVisible();
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('The wedding day is here!');
    await expectZeroAxeViolations(page);

    // Switch archetypes & theme presets live via DemoToolbar and verify live countdowns
    await page.getByTestId('demo-archetype-select').selectOption('destination');
    await expect(page.getByTestId('demo-sample-code-button')).toContainText('RODRIGUEZ2026');
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('The wedding day is here!');
    await page.getByTestId('demo-theme-preset-select').selectOption('romantic');
    await expectZeroAxeViolations(page);
    await page.getByTestId('demo-archetype-select').selectOption('romantic');
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('The wedding day is here!');
    await page.getByTestId('demo-theme-preset-select').selectOption('classic');
    await page.getByTestId('demo-archetype-select').selectOption('classic');
    await expect(page.getByRole('timer')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('The wedding day is here!');
    await page.screenshot({ path: '/tmp/pages-demo-guest.png', animations: 'disabled' });

    // Gift Registry Interactive Contribution + Storage Persistence + Reset Demo
    await page.goto(`${origin}${DEMO_BASE_PATH}/registry/`, { waitUntil: 'domcontentloaded' });
    await waitForDemoHydration(page);
    await expect(page.locator('body')).toContainText('KitchenAid Stand Mixer');
    await expect(page.locator('a[href*="example.com"]')).toHaveCount(0);
    await expect(
      page.locator('[data-testid="external-store-registries-section"] a[href]')
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid^="external-store-locked-"]').first()
    ).toBeVisible();
    await expectZeroAxeViolations(page);

    const contributeEndpoint = withBasePath('/api/registry/contribute', DEMO_BASE_PATH);
    const targetItemId = 'reg-classic-3';
    const itemEndpoint = withBasePath(`/api/registry/items/${targetItemId}`, DEMO_BASE_PATH);

    const initialAmount = await page.evaluate(async (endpoint) => {
      const res = await window.fetch(endpoint);
      const json = (await res.json()) as {
        amountContributed?: number;
        data?: { amountContributed?: number };
      };
      return json.data?.amountContributed ?? json.amountContributed ?? -1;
    }, itemEndpoint);
    expect(initialAmount).toBeGreaterThanOrEqual(0);

    const contributedAmount = await page.evaluate(
      async ({ endpoint, itemId }) => {
        const res = await window.fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            itemId,
            purchaserName: 'Playwright Showcase Guest',
            email: 'showcase@example.com',
            amount: 125,
            message: 'Excited for your espresso mornings!',
          }),
        });
        const json = (await res.json()) as {
          amountContributed?: number;
          data?: { amountContributed?: number };
        };
        return json.data?.amountContributed ?? json.amountContributed ?? -1;
      },
      { endpoint: contributeEndpoint, itemId: targetItemId }
    );
    expect(contributedAmount).toBe(initialAmount + 125);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitForDemoHydration(page);
    const persistedAmount = await page.evaluate(async (endpoint) => {
      const res = await window.fetch(endpoint);
      const json = (await res.json()) as {
        amountContributed?: number;
        data?: { amountContributed?: number };
      };
      return json.data?.amountContributed ?? json.amountContributed ?? -1;
    }, itemEndpoint);
    expect(persistedAmount).toBe(initialAmount + 125);
    await page.screenshot({ path: '/tmp/pages-demo-registry.png', animations: 'disabled' });

    await page.getByTestId('demo-reset-button').click();
    const resetAmount = await page.evaluate(async (endpoint) => {
      const res = await window.fetch(endpoint);
      const json = (await res.json()) as {
        amountContributed?: number;
        data?: { amountContributed?: number };
      };
      return json.data?.amountContributed ?? json.amountContributed ?? -1;
    }, itemEndpoint);
    expect(resetAmount).toBe(initialAmount);

    // Things to Do & Hotel Blocks: zero example.com links and zero expired cutoff banners across all archetypes
    await page.goto(`${origin}${DEMO_BASE_PATH}/things-to-do/`, { waitUntil: 'domcontentloaded' });
    await waitForDemoHydration(page);
    for (const archetype of ['classic', 'destination', 'romantic'] as const) {
      await page.getByTestId('demo-archetype-select').selectOption(archetype);
      await expect(page.locator('a[href*="example.com"]')).toHaveCount(0);
      await expect(page.getByTestId('hotel-cutoff-expired-banner')).toHaveCount(0);
    }
    await page.getByTestId('demo-archetype-select').selectOption('classic');
    await expectZeroAxeViolations(page);
    await page.screenshot({ path: '/tmp/pages-demo-things-to-do.png', animations: 'disabled' });

    // First-Run Setup Wizard Persona & Accessibility
    await page.getByTestId('demo-persona-setup').click();
    await expect(page.locator('main#main-content')).toHaveCount(1);
    await expectZeroAxeViolations(page);
    await page.screenshot({ path: '/tmp/pages-demo-wizard.png', animations: 'disabled' });
    await page.getByTestId('demo-persona-guest').click();

    expect(monitors.pageErrors).toEqual([]);
    expect(monitors.failedResponses).toEqual([]);
    expect(monitors.consoleErrors).toEqual([]);
  });

  test(`serves Guest sub-routes and 3D Heart physics cleanly under ${DEMO_BASE_PATH}`, async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000);
    await stubExternalRequests(context);
    const monitors = attachStrictRuntimeMonitors(page);

    for (const guestRoute of [
      '/wedding-party',
      '/things-to-do',
      '/photos',
      '/weather',
      '/guest/collect',
      '/photos/slideshow',
    ]) {
      const routePage = guestRoute === '/photos' ? await context.newPage() : page;
      const routeMonitors =
        routePage === page ? null : attachStrictRuntimeMonitors(routePage);
      await routePage.goto(`${origin}${DEMO_BASE_PATH}${guestRoute}`, {
        waitUntil: 'domcontentloaded',
      });
      await waitForDemoHydration(routePage);
      if (routeMonitors && routePage !== page) {
        expect(routeMonitors.pageErrors).toEqual([]);
        expect(routeMonitors.failedResponses).toEqual([]);
        expect(routeMonitors.consoleErrors).toEqual([]);
        await routePage.close();
      }
    }

    const heartPage = await context.newPage();
    const heartMonitors = attachStrictRuntimeMonitors(heartPage);
    await heartPage.goto(`${origin}${DEMO_BASE_PATH}/heart`, {
      waitUntil: 'domcontentloaded',
    });
    await waitForDemoHydration(heartPage);
    expect(heartMonitors.pageErrors).toEqual([]);
    expect(heartMonitors.failedResponses).toEqual([]);
    expect(heartMonitors.consoleErrors).toEqual([]);
    await heartPage.close();

    expect(monitors.pageErrors).toEqual([]);
    expect(monitors.failedResponses).toEqual([]);
    expect(monitors.consoleErrors).toEqual([]);
  });

  test(`serves Admin Control Panel and all 14 dashboard modules cleanly under ${PORTAL_BASE_PATH}`, async ({
    context,
    page,
  }) => {
    test.setTimeout(120_000);
    await stubExternalRequests(context);
    const monitors = attachStrictRuntimeMonitors(page);

    await page.goto(`${origin}${DEMO_BASE_PATH}/`, { waitUntil: 'load' });
    await waitForDemoHydration(page);
    // Clicking Seating Chart quick link activates Couple Admin persona and navigates directly
    await page.getByTestId('demo-explore-seating').click();
    await expect(page).toHaveURL(
      new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/admin/dashboard/seating-chart/?$`)
    );
    await waitForDemoHydration(page);
    await expect(page.getByTestId('demo-persona-admin')).toHaveAttribute('aria-pressed', 'true');

    // Switching back to guest returns to homepage, then selecting Couple Admin opens /admin/dashboard
    await page.getByTestId('demo-persona-guest').click();
    await expect(page).toHaveURL(new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/?$`));
    await waitForDemoHydration(page);
    await page.getByTestId('demo-persona-admin').click();
    await expect(page).toHaveURL(
      new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}/admin/dashboard/?$`)
    );
    await waitForDemoHydration(page);
    await expect(page.locator('body')).toContainText('Dashboard');
    await page.screenshot({ path: '/tmp/pages-demo-admin.png', animations: 'disabled' });

    const adminSubRoutes = [
      '/admin/dashboard/registry',
      '/admin/dashboard/thank-you-notes',
      '/admin/dashboard/invitation-codes',
      '/admin/dashboard/sub-events',
      '/admin/dashboard/seating-chart',
      '/admin/dashboard/site-manager',
      '/admin/dashboard/wedding-party',
      '/admin/dashboard/media',
      '/admin/dashboard/attractions',
      '/admin/dashboard/content',
      '/admin/dashboard/settings',
      '/admin/dashboard/history',
      '/admin/dashboard/maintenance',
    ];

    const adminNav = page.getByRole('navigation', { name: 'Admin Navigation' });
    for (const adminRoute of adminSubRoutes) {
      await test.step(`Admin route ${adminRoute}`, async () => {
        const navLink = adminNav
          .locator(
            `a[href="${DEMO_BASE_PATH}${adminRoute}/"], a[href="${DEMO_BASE_PATH}${adminRoute}"]`,
          )
          .first();
        await expect(navLink).toBeVisible();
        await navLink.click();
        await expect(page).toHaveURL(
          new RegExp(`${escapeRegExp(DEMO_BASE_PATH)}${escapeRegExp(adminRoute)}/?$`)
        );
        await expect(navLink).toHaveAttribute('aria-current', 'page');
        await waitForDemoHydration(page);
      });
    }

    await page.reload({ waitUntil: 'load' });
    await waitForDemoHydration(page);

    expect(monitors.pageErrors).toEqual([]);
    expect(monitors.failedResponses).toEqual([]);
    expect(monitors.consoleErrors).toEqual([]);
  });

  test('starts DemoToolbar collapsed on 390px mobile viewport with empty localStorage and keeps Star on GitHub visible', async ({
    browser,
  }) => {
    const mobileContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    await stubExternalRequests(mobileContext);
    const mobilePage = await mobileContext.newPage();
    const monitors = attachStrictRuntimeMonitors(mobilePage);

    try {
      await mobilePage.goto(`${origin}${DEMO_BASE_PATH}/`, { waitUntil: 'domcontentloaded' });
      await waitForDemoHydration(mobilePage);

      const toggleBtn = mobilePage.getByTestId('demo-toolbar-toggle');
      await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
      await expect(mobilePage.getByTestId('demo-link-github')).toBeVisible();
      await expect(mobilePage.getByTestId('demo-link-github')).toHaveAttribute(
        'href',
        'https://github.com/fderuiter/wedding_website'
      );
      await expectZeroAxeViolations(mobilePage);
      await mobilePage.screenshot({
        path: '/tmp/pages-demo-mobile-collapsed.png',
        animations: 'disabled',
      });

      expect(monitors.pageErrors).toEqual([]);
      expect(monitors.failedResponses).toEqual([]);
      expect(monitors.consoleErrors).toEqual([]);
    } finally {
      await mobileContext.close();
    }
  });
});
