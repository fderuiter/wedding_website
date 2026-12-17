import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPagesBundle,
  formatPagesBasePathsOutput,
  mergeShowcaseSitemap,
  normalizePagesBasePath,
  normalizePagesOrigin,
  normalizeStorybookHtml,
  parseCliArgs,
  resolveDemoBasePath,
  resolveDemoSiteBaseUrl,
  resolvePagesBundleConfig,
  resolvePagesPrefixes,
  resolveRepositoryPagesBasePath,
  resolveRepositoryPagesOrigin,
  resolveStorybookBasePath,
  runPagesCli,
} from './build-pages-bundle.mjs';

describe('build-pages-bundle', () => {
  it('normalizes PAGES_BASE_PATH and VITEPRESS_BASE values consistently', () => {
    expect(normalizePagesBasePath('')).toBe('/');
    expect(normalizePagesBasePath('/')).toBe('/');
    expect(normalizePagesBasePath('wedding_website')).toBe('/wedding_website/');
    expect(normalizePagesBasePath('/wedding_website')).toBe('/wedding_website/');
    expect(normalizePagesBasePath('/wedding_website///')).toBe('/wedding_website/');
  });

  it('resolves demo base path without trailing slash for Next.js basePath', () => {
    expect(resolveDemoBasePath('/')).toBe('/demo');
    expect(resolveDemoBasePath('/wedding_website/')).toBe('/wedding_website/demo');
    expect(resolveDemoBasePath('custom-preview')).toBe('/custom-preview/demo');
  });

  it('resolves Storybook base path without trailing slash for NEXT_PUBLIC_BASE_PATH', () => {
    expect(resolveStorybookBasePath('/')).toBe('/storybook');
    expect(resolveStorybookBasePath('/wedding_website/')).toBe('/wedding_website/storybook');
    expect(resolveStorybookBasePath('smith-wedding')).toBe('/smith-wedding/storybook');
  });

  it('resolves aligned portal, demo, and Storybook prefixes across topologies', () => {
    expect(resolvePagesPrefixes('/')).toEqual({
      portalBasePath: '/',
      demoBasePath: '/demo',
      storybookBasePath: '/storybook',
    });
    expect(resolvePagesPrefixes('/wedding_website/')).toEqual({
      portalBasePath: '/wedding_website/',
      demoBasePath: '/wedding_website/demo',
      storybookBasePath: '/wedding_website/storybook',
    });
    expect(resolvePagesPrefixes('smith-wedding')).toEqual({
      portalBasePath: '/smith-wedding/',
      demoBasePath: '/smith-wedding/demo',
      storybookBasePath: '/smith-wedding/storybook',
    });
  });

  it('resolves repository Pages base paths across default repo, forks, user sites, CNAME files, and Pages API metadata', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-repo-resolve-'));
    try {
      // 1. Default template repository
      expect(
        resolveRepositoryPagesBasePath({
          rootDir: tmpRoot,
          repository: 'fderuiter/wedding_website',
          env: {},
        })
      ).toBe('/wedding_website/');

      // 2. Renamed fork without Pages enabled yet (404 / empty API JSON)
      expect(
        resolveRepositoryPagesBasePath({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: '',
          env: {},
        })
      ).toBe('/smith-wedding/');

      // 3. Renamed fork with Pages API html_url
      expect(
        resolveRepositoryPagesBasePath({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: JSON.stringify({
            cname: null,
            html_url: 'https://smiths.github.io/smith-wedding/',
          }),
          env: {},
        })
      ).toBe('/smith-wedding/');

      // 4. User/organization site (<owner>.github.io, case-insensitive)
      expect(
        resolveRepositoryPagesBasePath({
          rootDir: tmpRoot,
          repository: 'Smiths/smiths.github.io',
          env: {},
        })
      ).toBe('/');

      // 5. Pages API custom domain cname
      expect(
        resolveRepositoryPagesBasePath({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: JSON.stringify({
            cname: 'wedding.example.com',
            html_url: 'https://wedding.example.com/',
          }),
          env: {},
        })
      ).toBe('/');

      // 6. CNAME files (CNAME, public/CNAME, docs-portal/public/CNAME)
      for (const cnameRel of ['CNAME', 'public/CNAME', 'docs-portal/public/CNAME']) {
        const fullCname = path.join(tmpRoot, cnameRel);
        fs.mkdirSync(path.dirname(fullCname), { recursive: true });
        fs.writeFileSync(fullCname, 'wedding.example.com\n', 'utf8');
        expect(
          resolveRepositoryPagesBasePath({
            rootDir: tmpRoot,
            repository: 'smiths/smith-wedding',
            env: {},
          })
        ).toBe('/');
        fs.rmSync(fullCname, { force: true });
      }
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('runs CLI resolver mode for $GITHUB_OUTPUT and JSON without executing sub-builds', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-cli-test-'));
    try {
      let stdout = '';
      const prefixes = runPagesCli(
        ['--resolve-base-paths', '--repo', 'smiths/smith-wedding'],
        {
          rootDir: tmpRoot,
          env: {},
          writeStdout: (chunk: string) => {
            stdout += chunk;
          },
        }
      );

      expect(prefixes).toEqual({
        portalBasePath: '/smith-wedding/',
        demoBasePath: '/smith-wedding/demo',
        storybookBasePath: '/smith-wedding/storybook',
        demoSiteBaseUrl: 'https://smiths.github.io/smith-wedding/demo',
      });
      expect(stdout).toBe(
        [
          'portal_base_path=/smith-wedding/',
          'demo_base_path=/smith-wedding/demo',
          'storybook_base_path=/smith-wedding/storybook',
          'demo_site_base_url=https://smiths.github.io/smith-wedding/demo',
          '',
        ].join('\n')
      );

      // Explicit empty --base-path="" (as emitted by actions/configure-pages on custom domains)
      let rootOut = '';
      runPagesCli(['--print-base-paths', '--base-path', '', '--json'], {
        rootDir: tmpRoot,
        env: { GH_REPO: 'fderuiter/wedding_website' },
        writeStdout: (chunk: string) => {
          rootOut += chunk;
        },
      });
      expect(JSON.parse(rootOut)).toEqual({
        portal_base_path: '/',
        demo_base_path: '/demo',
        storybook_base_path: '/storybook',
        demo_site_base_url: 'https://fderuiter.github.io/demo',
      });

      expect(parseCliArgs(['--resolve-base-paths', '--base-path=/custom', '--format=json'])).toMatchObject({
        resolveOnly: true,
        pagesBasePath: '/custom',
        format: 'json',
      });
      expect(
        formatPagesBasePathsOutput({
          portalBasePath: '/',
          demoBasePath: '/demo',
          storybookBasePath: '/storybook',
          demoSiteBaseUrl: 'https://custom.example.org/demo',
        })
      ).toContain(
        'portal_base_path=/\ndemo_base_path=/demo\nstorybook_base_path=/storybook\ndemo_site_base_url=https://custom.example.org/demo\n'
      );
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('resolves public Pages origin and demo_site_base_url with expected precedence', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-origin-resolve-'));
    try {
      expect(normalizePagesOrigin('wedding.example.org')).toBe('https://wedding.example.org');
      expect(normalizePagesOrigin('https://smiths.github.io/smith-wedding/')).toBe(
        'https://smiths.github.io'
      );
      expect(normalizePagesOrigin('')).toBe('');

      // 1. Repository fallback (GH_REPO / GITHUB_REPOSITORY)
      expect(
        resolveRepositoryPagesOrigin({
          rootDir: tmpRoot,
          env: { GITHUB_REPOSITORY: 'Smiths/smith-wedding' },
        })
      ).toBe('https://smiths.github.io');
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'fderuiter/wedding_website',
          env: {},
        })
      ).toBe('https://fderuiter.github.io/wedding_website/demo');

      // 2. Pages API html_url and cname override repo fallback
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: JSON.stringify({
            cname: null,
            html_url: 'https://smiths.github.io/smith-wedding/',
          }),
          env: {},
        })
      ).toBe('https://smiths.github.io/smith-wedding/demo');
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: JSON.stringify({
            cname: 'wedding.example.org',
            html_url: 'https://wedding.example.org/',
          }),
          env: {},
        })
      ).toBe('https://wedding.example.org/demo');

      // 3. CNAME file overrides Pages API and repo fallback
      const cnamePath = path.join(tmpRoot, 'CNAME');
      fs.writeFileSync(cnamePath, 'custom-cname.example.org\n', 'utf8');
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          pagesApiJson: JSON.stringify({
            cname: 'api-cname.example.org',
            html_url: 'https://api-cname.example.org/',
          }),
          env: {},
        })
      ).toBe('https://custom-cname.example.org/demo');

      // 4. Explicit PAGES_ORIGIN overrides CNAME file
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          env: { PAGES_ORIGIN: 'https://override-origin.example.org/' },
        })
      ).toBe('https://override-origin.example.org/demo');

      // 5. Explicit SITE_BASE_URL overrides everything
      expect(
        resolveDemoSiteBaseUrl({
          rootDir: tmpRoot,
          repository: 'smiths/smith-wedding',
          env: {
            PAGES_ORIGIN: 'https://override-origin.example.org',
            SITE_BASE_URL: 'https://explicit.example.org/custom/demo/',
          },
        })
      ).toBe('https://explicit.example.org/custom/demo');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('resolves bundle config from options', () => {
    const cfg = resolvePagesBundleConfig({
      pagesBasePath: '/wedding_website',
    });

    expect(cfg.portalBasePath).toBe('/wedding_website/');
    expect(cfg.demoBasePath).toBe('/wedding_website/demo');
    expect(cfg.storybookBasePath).toBe('/wedding_website/storybook/');
  });

  it('orchestrates VitePress, Next.js static export, and Storybook into docs-portal/.vitepress/dist', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-bundle-test-'));
    const recordedCalls: Array<{
      label: string;
      command: string;
      args: string[];
      env: Record<string, string | undefined>;
    }> = [];

    try {
      const mockRunner = (
        label: string,
        command: string,
        args: string[],
        _cwd: string,
        envOverrides: Record<string, string | undefined> = {}
      ) => {
        recordedCalls.push({
          label,
          command,
          args,
          env: envOverrides,
        });

        const joined = `${command} ${args.join(' ')}`;
        if (joined.includes('docs:build')) {
          const distDir = path.join(tmpRoot, 'docs-portal', '.vitepress', 'dist', 'api');
          fs.mkdirSync(distDir, { recursive: true });
          fs.writeFileSync(
            path.join(tmpRoot, 'docs-portal', '.vitepress', 'dist', 'index.html'),
            '<html><body>Portal</body></html>'
          );
          fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>OpenAPI</body></html>');
        } else if (joined.includes('build:export')) {
          const outDir = path.join(tmpRoot, 'out', 'registry');
          fs.mkdirSync(outDir, { recursive: true });
          fs.writeFileSync(path.join(tmpRoot, 'out', 'index.html'), '<html><body>Demo</body></html>');
          fs.writeFileSync(path.join(outDir, 'index.html'), '<html><body>Registry</body></html>');
        } else if (joined.includes('build-storybook')) {
          const sbDir = path.join(tmpRoot, 'storybook-static');
          fs.mkdirSync(sbDir, { recursive: true });
          fs.writeFileSync(path.join(sbDir, 'index.html'), '<html><body>Storybook</body></html>');
          fs.writeFileSync(path.join(sbDir, 'iframe.html'), '<html><body>Iframe</body></html>');
        }
      };

      const result = buildPagesBundle({
        rootDir: tmpRoot,
        env: {
          PAGES_BASE_PATH: '/wedding_website/',
          GH_REPO: 'fderuiter/wedding_website',
        },
        runCommand: mockRunner,
      });

      expect(recordedCalls).toHaveLength(3);
      expect(recordedCalls[0].env.VITEPRESS_BASE).toBe('/wedding_website/');
      expect(recordedCalls[1].env.STATIC_EXPORT).toBe('true');
      expect(recordedCalls[1].env.NEXT_PUBLIC_BASE_PATH).toBe('/wedding_website/demo');
      expect(recordedCalls[1].env.NEXT_PUBLIC_SHOWCASE_PORTALS).toBe('true');
      expect(recordedCalls[1].env.SITE_BASE_URL).toBe(
        'https://fderuiter.github.io/wedding_website/demo'
      );
      expect(recordedCalls[2].env.NEXT_PUBLIC_BASE_PATH).toBe('/wedding_website/storybook');

      expect(fs.existsSync(path.join(result.distDir, 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(result.distDir, 'api', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(result.distDir, 'demo', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(result.distDir, 'demo', 'registry', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(result.distDir, 'storybook', 'index.html'))).toBe(true);
      expect(fs.existsSync(path.join(result.distDir, '.nojekyll'))).toBe(true);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('throws a clear error if a sub-build fails to emit index.html', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-bundle-missing-'));
    try {
      expect(() =>
        buildPagesBundle({
          rootDir: tmpRoot,
          env: { PAGES_BASE_PATH: '/' },
          runCommand: () => {
            // Intentionally emit nothing
          },
        })
      ).toThrow(/VitePress build did not produce index\.html/);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('normalizes Storybook HTML head tags, canonical/OG URLs, and idempotent noscript fallback links', () => {
    const rawHtml = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <meta charset="utf-8" />',
      '  <title>storybook - Storybook</title>',
      '  <link rel="canonical" href="https://fderuiter.github.io/wedding_website/storybook/" />',
      '  <meta property="og:url" content="https://fderuiter.github.io/wedding_website/storybook/" />',
      '  <meta property="og:image" content="https://fderuiter.github.io/wedding_website/docs/assets/social-preview.png" />',
      '  <meta name="twitter:image" content="https://fderuiter.github.io/wedding_website/docs/assets/social-preview.png" />',
      '  <title>Wedding Platform Storybook</title>',
      '</head>',
      '<body>',
      '  <div id="root"></div>',
      '</body>',
      '</html>',
    ].join('\n');

    const normalized = normalizeStorybookHtml(rawHtml, {
      portalBasePath: '/custom-repo/',
      origin: 'https://example.org',
    });

    expect(normalized.match(/<title\b[^>]*>[\s\S]*?<\/title>/gi)).toEqual([
      '<title>Wedding Platform Storybook</title>',
    ]);
    expect(normalized).not.toContain('storybook - Storybook');
    expect(normalized).toContain(
      '<link rel="canonical" href="https://example.org/custom-repo/storybook/" />'
    );
    expect(normalized).toContain(
      'property="og:url" content="https://example.org/custom-repo/storybook/"'
    );
    expect(normalized).toContain(
      'property="og:image" content="https://example.org/custom-repo/docs/assets/social-preview.png"'
    );
    expect(normalized).toContain(
      'name="twitter:image" content="https://example.org/custom-repo/docs/assets/social-preview.png"'
    );
    expect(normalized).toContain('<a href="/custom-repo/">Documentation Portal</a>');
    expect(normalized).toContain('<a href="/custom-repo/demo/">Interactive Live Demo</a>');
    expect(normalized).toContain('<a href="/custom-repo/api/">API Explorer</a>');
    expect(normalized).toContain('<div id="root"></div>');

    // Idempotent on second pass
    expect(
      normalizeStorybookHtml(normalized, {
        portalBasePath: '/custom-repo/',
        origin: 'https://example.org',
      })
    ).toBe(normalized);
  });

  it('merges public /demo/ routes and /storybook/ into sitemap.xml while excluding noindex and admin routes', () => {
    const tmpDist = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-sitemap-test-'));
    try {
      const initialSitemap =
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
        '<url><loc>https://fderuiter.github.io/wedding_website/</loc></url>' +
        '<url><loc>https://fderuiter.github.io/wedding_website/architecture/architecture.html</loc></url>' +
        '</urlset>';
      fs.writeFileSync(path.join(tmpDist, 'sitemap.xml'), initialSitemap, 'utf8');

      // Public demo routes
      for (const rel of ['demo/index.html', 'demo/registry/index.html', 'demo/heart/index.html']) {
        const target = path.join(tmpDist, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, '<html><head><title>Public</title></head><body></body></html>');
      }
      // Private/noindex demo routes
      for (const rel of [
        'demo/admin/dashboard/index.html',
        'demo/guest/login/index.html',
        'demo/404/index.html',
      ]) {
        const target = path.join(tmpDist, rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(
          target,
          '<html><head><meta name="robots" content="noindex, nofollow" /></head><body></body></html>'
        );
      }
      // Storybook
      fs.mkdirSync(path.join(tmpDist, 'storybook'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDist, 'storybook', 'index.html'),
        '<html><head><title>storybook - Storybook</title></head><body><div id="root"></div></body></html>'
      );

      const firstPass = mergeShowcaseSitemap(tmpDist, {
        portalBasePath: '/wedding_website/',
        origin: 'https://fderuiter.github.io',
      });
      expect(firstPass.added).toBe(4);
      expect(firstPass.urls).toEqual([
        'https://fderuiter.github.io/wedding_website/demo/',
        'https://fderuiter.github.io/wedding_website/demo/heart/',
        'https://fderuiter.github.io/wedding_website/demo/registry/',
        'https://fderuiter.github.io/wedding_website/storybook/',
      ]);

      const mergedXml = fs.readFileSync(path.join(tmpDist, 'sitemap.xml'), 'utf8');
      expect(mergedXml).toContain('<loc>https://fderuiter.github.io/wedding_website/demo/</loc>');
      expect(mergedXml).toContain(
        '<loc>https://fderuiter.github.io/wedding_website/demo/registry/</loc>'
      );
      expect(mergedXml).toContain(
        '<loc>https://fderuiter.github.io/wedding_website/storybook/</loc>'
      );
      expect(mergedXml).not.toContain('/demo/admin/');
      expect(mergedXml).not.toContain('/demo/guest/login/');
      expect(mergedXml).not.toContain('/demo/404/');

      // Second pass deduplicates cleanly
      const secondPass = mergeShowcaseSitemap(tmpDist, {
        portalBasePath: '/wedding_website/',
        origin: 'https://fderuiter.github.io',
      });
      expect(secondPass.added).toBe(0);
    } finally {
      fs.rmSync(tmpDist, { recursive: true, force: true });
    }
  });
});
