import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentScriptFile = fileURLToPath(import.meta.url);
const currentScriptDir = path.dirname(currentScriptFile);
const defaultRootDir = path.resolve(currentScriptDir, '..');

/**
 * Normalizes a GitHub Pages or VitePress base path so it always starts and ends with `/`.
 * Examples:
 * - undefined / '' / '/' -> '/'
 * - 'wedding_website' / '/wedding_website' / '/wedding_website/' -> '/wedding_website/'
 */
export function normalizePagesBasePath(rawBase) {
  const cleaned = String(rawBase ?? '')
    .trim()
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
  return cleaned ? `/${cleaned}/` : '/';
}

/**
 * Resolves the Next.js `NEXT_PUBLIC_BASE_PATH` (must start with `/` and have NO trailing slash)
 * for mounting the interactive Next.js static export under `<portalBase>demo`.
 * Examples:
 * - '/' -> '/demo'
 * - '/wedding_website/' -> '/wedding_website/demo'
 */
export function resolveDemoBasePath(rawBase) {
  const portalBase = normalizePagesBasePath(rawBase);
  return portalBase === '/' ? '/demo' : `${portalBase.slice(0, -1)}/demo`;
}

/**
 * Resolves the Storybook `NEXT_PUBLIC_BASE_PATH` (must start with `/` and have NO trailing slash)
 * for mounting the static Storybook showcase under `<portalBase>storybook`.
 * Examples:
 * - '/' -> '/storybook'
 * - '/wedding_website/' -> '/wedding_website/storybook'
 */
export function resolveStorybookBasePath(rawBase) {
  const portalBase = normalizePagesBasePath(rawBase);
  return portalBase === '/' ? '/storybook' : `${portalBase.slice(0, -1)}/storybook`;
}

/**
 * Computes aligned portal, demo, and Storybook base-path prefixes from a raw Pages base path.
 */
export function resolvePagesPrefixes(rawBase) {
  const portalBasePath = normalizePagesBasePath(rawBase);
  const demoBasePath = resolveDemoBasePath(portalBasePath);
  const storybookBasePath = resolveStorybookBasePath(portalBasePath);
  return {
    portalBasePath,
    demoBasePath,
    storybookBasePath,
  };
}

const CNAME_CANDIDATE_FILES = ['CNAME', 'public/CNAME', 'docs-portal/public/CNAME'];

function parseRepositoryOwnerAndName(rawRepo) {
  const trimmed = String(rawRepo ?? '').trim();
  if (!trimmed) {
    return { owner: '', repo: '' };
  }
  if (trimmed.includes('/')) {
    const slashIdx = trimmed.indexOf('/');
    return {
      owner: trimmed.slice(0, slashIdx).trim(),
      repo: trimmed.slice(slashIdx + 1).trim(),
    };
  }
  return { owner: '', repo: trimmed };
}

function readCnameDomain(rootDir) {
  for (const relPath of CNAME_CANDIDATE_FILES) {
    const candidatePath = path.join(rootDir, relPath);
    if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
      try {
        const lines = fs.readFileSync(candidatePath, 'utf8').split(/\r?\n/);
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed && !trimmed.startsWith('#')) {
            return trimmed;
          }
        }
      } catch {
        // Ignore unreadable CNAME files
      }
      return '';
    }
  }
  return null;
}

/**
 * Normalizes a custom domain, origin, or URL into an HTTP(S) origin without a trailing slash.
 * Examples:
 * - 'wedding.example.com' -> 'https://wedding.example.com'
 * - 'https://fderuiter.github.io/wedding_website/' -> 'https://fderuiter.github.io'
 */
export function normalizePagesOrigin(rawOrigin) {
  const trimmed = String(rawOrigin ?? '').trim();
  if (!trimmed) {
    return '';
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    return '';
  }
}

function normalizeSiteBaseUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return '';
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Resolves the normalized GitHub Pages portal base path (`'/'` or `'/<repo>/'`) from explicit
 * overrides, repository custom-domain `CNAME` files, `<owner>.github.io` naming, GitHub Pages API
 * metadata (`cname` / `html_url`), or the repository name fallback.
 */
export function resolveRepositoryPagesBasePath(options = {}) {
  const env = options.env ?? process.env;
  if (options.pagesBasePath !== undefined) {
    return normalizePagesBasePath(options.pagesBasePath);
  }
  if (options.vitepressBase !== undefined) {
    return normalizePagesBasePath(options.vitepressBase);
  }
  if (env.PAGES_BASE_PATH !== undefined) {
    return normalizePagesBasePath(env.PAGES_BASE_PATH);
  }
  if (env.VITEPRESS_BASE !== undefined) {
    return normalizePagesBasePath(env.VITEPRESS_BASE);
  }

  const rootDir = options.rootDir ? path.resolve(options.rootDir) : defaultRootDir;
  if (readCnameDomain(rootDir) !== null) {
    return '/';
  }

  const { owner, repo } = parseRepositoryOwnerAndName(
    options.repository ?? env.GH_REPO ?? env.GITHUB_REPOSITORY ?? ''
  );

  if (owner && repo && repo.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
    return '/';
  }

  let resolvedRawBase = repo ? `/${repo}` : '/';
  const pagesApiJson = String(options.pagesApiJson ?? env.PAGES_API_JSON ?? '').trim();
  if (pagesApiJson) {
    try {
      const parsed = JSON.parse(pagesApiJson);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.cname === 'string' && parsed.cname.trim().length > 0) {
          return '/';
        }
        if (typeof parsed.html_url === 'string' && parsed.html_url.trim().length > 0) {
          resolvedRawBase = new URL(parsed.html_url).pathname;
        }
      }
    } catch {
      // Ignore malformed Pages API responses and preserve repository fallback
    }
  }

  return normalizePagesBasePath(resolvedRawBase);
}

/**
 * Resolves the public GitHub Pages origin (`https://<host>`) using the same precedence as
 * base-path resolution: explicit `SITE_BASE_URL` / `PAGES_ORIGIN`, `CNAME` file domain,
 * GitHub Pages API `cname` / `html_url`, and `GH_REPO` / `GITHUB_REPOSITORY` fallback.
 */
export function resolveRepositoryPagesOrigin(options = {}) {
  const env = options.env ?? process.env;
  const explicitSiteBaseUrl = normalizeSiteBaseUrl(options.siteBaseUrl ?? env.SITE_BASE_URL);
  if (explicitSiteBaseUrl) {
    const originFromSiteBaseUrl = normalizePagesOrigin(explicitSiteBaseUrl);
    if (originFromSiteBaseUrl) {
      return originFromSiteBaseUrl;
    }
  }

  const explicitOrigin = normalizePagesOrigin(options.pagesOrigin ?? env.PAGES_ORIGIN);
  if (explicitOrigin) {
    return explicitOrigin;
  }

  const rootDir = options.rootDir ? path.resolve(options.rootDir) : defaultRootDir;
  const cnameDomain = readCnameDomain(rootDir);
  if (cnameDomain) {
    const cnameOrigin = normalizePagesOrigin(cnameDomain);
    if (cnameOrigin) {
      return cnameOrigin;
    }
  }

  const pagesApiJson = String(options.pagesApiJson ?? env.PAGES_API_JSON ?? '').trim();
  if (pagesApiJson) {
    try {
      const parsed = JSON.parse(pagesApiJson);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.cname === 'string' && parsed.cname.trim().length > 0) {
          const apiCnameOrigin = normalizePagesOrigin(parsed.cname);
          if (apiCnameOrigin) {
            return apiCnameOrigin;
          }
        }
        if (typeof parsed.html_url === 'string' && parsed.html_url.trim().length > 0) {
          const apiHtmlOrigin = normalizePagesOrigin(parsed.html_url);
          if (apiHtmlOrigin) {
            return apiHtmlOrigin;
          }
        }
      }
    } catch {
      // Ignore malformed Pages API responses and preserve repository fallback
    }
  }

  const { owner } = parseRepositoryOwnerAndName(
    options.repository ?? env.GH_REPO ?? env.GITHUB_REPOSITORY ?? ''
  );
  if (owner) {
    return `https://${owner.toLowerCase()}.github.io`;
  }

  return '';
}

/**
 * Resolves the public `SITE_BASE_URL` for the static-exported Next.js demo (`<origin><demoBasePath>`),
 * honoring an explicit `SITE_BASE_URL` override when provided.
 */
export function resolveDemoSiteBaseUrl(options = {}) {
  const env = options.env ?? process.env;
  const explicitSiteBaseUrl = normalizeSiteBaseUrl(options.siteBaseUrl ?? env.SITE_BASE_URL);
  if (explicitSiteBaseUrl) {
    return explicitSiteBaseUrl;
  }

  const origin = resolveRepositoryPagesOrigin(options);
  if (!origin) {
    return '';
  }

  const demoBasePath =
    options.demoBasePath ??
    resolveDemoBasePath(
      options.portalBasePath !== undefined
        ? options.portalBasePath
        : resolveRepositoryPagesBasePath(options)
    );
  return `${origin}${demoBasePath}`;
}

/**
 * Formats resolved Pages base paths for `$GITHUB_OUTPUT` (`github`) or JSON (`json`).
 */
export function formatPagesBasePathsOutput(prefixes, format = 'github') {
  const demoSiteBaseUrl = prefixes.demoSiteBaseUrl ?? '';
  if (format === 'json') {
    return `${JSON.stringify(
      {
        portal_base_path: prefixes.portalBasePath,
        demo_base_path: prefixes.demoBasePath,
        storybook_base_path: prefixes.storybookBasePath,
        demo_site_base_url: demoSiteBaseUrl,
      },
      null,
      2
    )}\n`;
  }
  return [
    `portal_base_path=${prefixes.portalBasePath}`,
    `demo_base_path=${prefixes.demoBasePath}`,
    `storybook_base_path=${prefixes.storybookBasePath}`,
    `demo_site_base_url=${demoSiteBaseUrl}`,
    '',
  ].join('\n');
}

/**
 * Resolves all filesystem directories and normalized URL prefixes for the unified Pages bundle.
 */
export function resolvePagesBundleConfig(options = {}) {
  const rootDir = options.rootDir ? path.resolve(options.rootDir) : defaultRootDir;
  const rawBase = options.pagesBasePath ?? options.vitepressBase ?? '/';
  const portalBasePath = normalizePagesBasePath(rawBase);
  const demoBasePath = resolveDemoBasePath(portalBasePath);
  const storybookBasePath = portalBasePath === '/' ? '/storybook/' : `${portalBasePath}storybook/`;
  const pagesOrigin = resolveRepositoryPagesOrigin({
    ...options,
    rootDir,
  });
  const demoSiteBaseUrl = resolveDemoSiteBaseUrl({
    ...options,
    rootDir,
    portalBasePath,
    demoBasePath,
  });

  const distDir = path.join(rootDir, 'docs-portal', '.vitepress', 'dist');
  const nextOutDir = path.join(rootDir, 'out');
  const storybookOutDir = path.join(rootDir, 'storybook-static');
  const demoDestDir = path.join(distDir, 'demo');
  const storybookDestDir = path.join(distDir, 'storybook');
  const noJekyllFile = path.join(distDir, '.nojekyll');

  return {
    rootDir,
    portalBasePath,
    demoBasePath,
    storybookBasePath,
    pagesOrigin,
    demoSiteBaseUrl,
    distDir,
    nextOutDir,
    storybookOutDir,
    demoDestDir,
    storybookDestDir,
    noJekyllFile,
  };
}

const STORYBOOK_BRAND_TITLE = 'Wedding Platform Storybook';
const REPO_URL = 'https://github.com/fderuiter/wedding_website';
const EXCLUDED_DEMO_SITEMAP_DIRS = new Set(['_next', '404', '_not-found', 'admin']);

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function hasNoIndexRobotsMeta(html) {
  return (
    /<meta\b[^>]*\bname=["']robots["'][^>]*\bcontent=["'][^"']*\bnoindex\b[^"']*["'][^>]*>/i.test(
      html
    ) ||
    /<meta\b[^>]*\bcontent=["'][^"']*\bnoindex\b[^"']*["'][^>]*\bname=["']robots["'][^>]*>/i.test(
      html
    )
  );
}

/**
 * Normalizes Storybook's built index.html so it contains a single branded <title>,
 * resolved canonical and Open Graph URLs for the active base path, and static <noscript>
 * sibling showcase links outside the React hydration root.
 */
export function normalizeStorybookHtml(html, options = {}) {
  const portalBasePath = normalizePagesBasePath(options.portalBasePath ?? '/');
  const origin = normalizePagesOrigin(options.origin ?? '');
  const storybookPath = portalBasePath === '/' ? '/storybook/' : `${portalBasePath}storybook/`;
  const demoPath = portalBasePath === '/' ? '/demo/' : `${portalBasePath}demo/`;
  const apiPath = portalBasePath === '/' ? '/api/' : `${portalBasePath}api/`;

  const canonicalUrl = origin ? `${origin}${storybookPath}` : storybookPath;
  const socialPreviewUrl = origin
    ? `${origin}${portalBasePath}docs/assets/social-preview.png`
    : `${portalBasePath}docs/assets/social-preview.png`;

  // Strip all existing <title> tags (including Storybook's default `<title>storybook - Storybook</title>`)
  let updated = html.replace(/[ \t]*<title\b[^>]*>[\s\S]*?<\/title>[ \t]*\r?\n?/gi, '');

  // Insert a single branded <title> right after <head> (or before </head>)
  if (/<head\b[^>]*>/i.test(updated)) {
    updated = updated.replace(
      /(<head\b[^>]*>)(\r?\n)?/i,
      (_match, openTag, newline) =>
        `${openTag}\n    <title>${STORYBOOK_BRAND_TITLE}</title>${newline ?? '\n'}`
    );
  } else if (/<\/head>/i.test(updated)) {
    updated = updated.replace(/<\/head>/i, `  <title>${STORYBOOK_BRAND_TITLE}</title>\n</head>`);
  }

  // Update or insert <link rel="canonical">
  const canonicalTag = `<link rel="canonical" href="${escapeHtmlAttr(canonicalUrl)}" />`;
  if (/<link\b[^>]*\brel=["']canonical["'][^>]*>/i.test(updated)) {
    updated = updated.replace(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi, canonicalTag);
  } else if (/<\/head>/i.test(updated)) {
    updated = updated.replace(/<\/head>/i, `  ${canonicalTag}\n</head>`);
  }

  // Update og:url, og:image, and twitter:image for the active base path and origin
  updated = updated.replace(
    /(<meta\b[^>]*\bproperty=["']og:url["'][^>]*\bcontent=)(?:"[^"]*"|'[^']*')/gi,
    `$1"${escapeHtmlAttr(canonicalUrl)}"`
  );
  updated = updated.replace(
    /(<meta\b[^>]*\bproperty=["']og:image["'][^>]*\bcontent=)(?:"[^"]*"|'[^']*')/gi,
    `$1"${escapeHtmlAttr(socialPreviewUrl)}"`
  );
  updated = updated.replace(
    /(<meta\b[^>]*\bname=["']twitter:image["'][^>]*\bcontent=)(?:"[^"]*"|'[^']*')/gi,
    `$1"${escapeHtmlAttr(socialPreviewUrl)}"`
  );

  // Add or replace static <noscript> sibling showcase fallback links outside #root
  const noscriptBlock = [
    '<noscript data-showcase-links="true">',
    '  <nav aria-label="Showcase navigation">',
    `    <a href="${escapeHtmlAttr(portalBasePath)}">Documentation Portal</a>`,
    `    <a href="${escapeHtmlAttr(demoPath)}">Interactive Live Demo</a>`,
    `    <a href="${escapeHtmlAttr(apiPath)}">API Explorer</a>`,
    `    <a href="${REPO_URL}">GitHub Repository</a>`,
    '  </nav>',
    '</noscript>',
  ].join('\n');

  if (/<noscript\b[^>]*data-showcase-links=["']true["'][^>]*>[\s\S]*?<\/noscript>/i.test(updated)) {
    updated = updated.replace(
      /<noscript\b[^>]*data-showcase-links=["']true["'][^>]*>[\s\S]*?<\/noscript>/i,
      noscriptBlock
    );
  } else if (/<\/body>/i.test(updated)) {
    updated = updated.replace(/<\/body>/i, `${noscriptBlock}\n</body>`);
  }

  return updated;
}

/**
 * Post-processes the copied Storybook index.html inside the unified Pages bundle.
 */
export function finalizeStorybookBundle(distDir, options = {}) {
  const storybookIndexPath = path.join(distDir, 'storybook', 'index.html');
  if (!fs.existsSync(storybookIndexPath)) {
    return false;
  }
  const original = fs.readFileSync(storybookIndexPath, 'utf8');
  const normalized = normalizeStorybookHtml(original, options);
  if (normalized !== original) {
    fs.writeFileSync(storybookIndexPath, normalized, 'utf8');
    return true;
  }
  return false;
}

function collectPublicDemoRoutes(demoDir, currentDir = demoDir, routes = []) {
  if (!fs.existsSync(currentDir)) {
    return routes;
  }
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith('_') || EXCLUDED_DEMO_SITEMAP_DIRS.has(entry.name)) {
        continue;
      }
      collectPublicDemoRoutes(demoDir, path.join(currentDir, entry.name), routes);
    } else if (entry.isFile() && entry.name === 'index.html') {
      const htmlPath = path.join(currentDir, entry.name);
      const html = fs.readFileSync(htmlPath, 'utf8');
      if (hasNoIndexRobotsMeta(html)) {
        continue;
      }
      const relDir = path.relative(demoDir, currentDir).split(path.sep).filter(Boolean).join('/');
      routes.push(relDir ? `${relDir}/` : '');
    }
  }
  return routes;
}

/**
 * Merges public /demo/ routes and /storybook/ into VitePress's generated sitemap.xml,
 * skipping any private/admin routes carrying noindex metadata and deduplicating existing <loc> URLs.
 */
export function mergeShowcaseSitemap(distDir, options = {}) {
  const sitemapPath = path.join(distDir, 'sitemap.xml');
  if (!fs.existsSync(sitemapPath)) {
    return { added: 0, urls: [] };
  }

  const sitemapXml = fs.readFileSync(sitemapPath, 'utf8');
  const closingTagMatch = sitemapXml.match(/<\/urlset\s*>/i);
  if (!closingTagMatch || closingTagMatch.index === undefined) {
    return { added: 0, urls: [] };
  }

  const existingUrls = new Set();
  let inferredOrigin = '';
  const locRegex = /<loc>([\s\S]*?)<\/loc>/gi;
  let match;
  while ((match = locRegex.exec(sitemapXml)) !== null) {
    const loc = match[1].trim();
    if (loc) {
      existingUrls.add(loc);
      if (!inferredOrigin) {
        inferredOrigin = normalizePagesOrigin(loc);
      }
    }
  }

  const portalBasePath = normalizePagesBasePath(options.portalBasePath ?? '/');
  const origin = normalizePagesOrigin(options.origin ?? '') || inferredOrigin;
  if (!origin) {
    return { added: 0, urls: [] };
  }

  const candidateUrls = [];
  const demoDir = path.join(distDir, 'demo');
  if (fs.existsSync(demoDir)) {
    const demoRoutes = collectPublicDemoRoutes(demoDir).sort((a, b) => a.localeCompare(b));
    for (const relRoute of demoRoutes) {
      candidateUrls.push(`${origin}${portalBasePath}demo/${relRoute}`);
    }
  }

  if (fs.existsSync(path.join(distDir, 'storybook', 'index.html'))) {
    candidateUrls.push(`${origin}${portalBasePath}storybook/`);
  }

  const newUrls = [];
  for (const url of candidateUrls) {
    if (!existingUrls.has(url)) {
      existingUrls.add(url);
      newUrls.push(url);
    }
  }

  if (newUrls.length === 0) {
    return { added: 0, urls: [] };
  }

  const insertedEntries = newUrls.map((url) => `<url><loc>${escapeXml(url)}</loc></url>`).join('');
  const nextXml =
    sitemapXml.slice(0, closingTagMatch.index) +
    insertedEntries +
    sitemapXml.slice(closingTagMatch.index);

  fs.writeFileSync(sitemapPath, nextXml, 'utf8');
  return { added: newUrls.length, urls: newUrls };
}

/**
 * Runs post-copy finalization steps on an assembled unified Pages bundle:
 * normalizes Storybook HTML head/fallback links, merges showcase routes into sitemap.xml,
 * and writes .nojekyll.
 */
export function finalizePagesBundle(config) {
  const origin = config.pagesOrigin || normalizePagesOrigin(config.demoSiteBaseUrl ?? '');
  finalizeStorybookBundle(config.distDir, {
    portalBasePath: config.portalBasePath,
    origin,
  });
  mergeShowcaseSitemap(config.distDir, {
    portalBasePath: config.portalBasePath,
    origin,
  });
  fs.writeFileSync(config.noJekyllFile, '', 'utf8');
}

function runStep(label, command, args, cwd, envOverrides = {}) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, args, {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...envOverrides,
    },
  });

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? 1}`);
  }
}

export function buildPagesBundle(options = {}) {
  const env = options.env ?? process.env;
  const config = resolvePagesBundleConfig({
    rootDir: options.rootDir,
    pagesBasePath: options.pagesBasePath ?? env.PAGES_BASE_PATH,
    vitepressBase: options.vitepressBase ?? env.VITEPRESS_BASE,
    repository: options.repository,
    pagesApiJson: options.pagesApiJson,
    pagesOrigin: options.pagesOrigin,
    siteBaseUrl: options.siteBaseUrl,
    env,
  });

  const keepStageDirs = options.keepStageDirs ?? env.KEEP_STAGE_DIRS === 'true';
  const runner = options.runCommand ?? runStep;

  console.log(
    'Building unified GitHub Pages showcase:\n' +
      `  Portal base:    ${config.portalBasePath}\n` +
      `  Demo base:      ${config.demoBasePath}\n` +
      (config.demoSiteBaseUrl ? `  Demo site URL:  ${config.demoSiteBaseUrl}\n` : '') +
      `  Storybook base: ${config.storybookBasePath}\n` +
      `  Output bundle:  ${config.distDir}`
  );

  // Clean stale staging and dev type artifacts before building
  const nextDevDir = path.join(config.rootDir, '.next', 'dev');
  for (const target of [config.distDir, config.nextOutDir, config.storybookOutDir, nextDevDir]) {
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }

  try {
    // 1. Build VitePress Documentation & OpenAPI Portal -> docs-portal/.vitepress/dist
    runner('Building VitePress documentation portal', 'npm', ['run', 'docs:build'], config.rootDir, {
      VITEPRESS_BASE: config.portalBasePath,
    });

    if (!fs.existsSync(path.join(config.distDir, 'index.html'))) {
      throw new Error(`VitePress build did not produce index.html at ${config.distDir}`);
    }

    // 2. Build Next.js Static Export -> out/, then copy into docs-portal/.vitepress/dist/demo
    runner(
      'Building Next.js static export demo',
      'npm',
      ['run', 'build:export'],
      config.rootDir,
      {
        STATIC_EXPORT: 'true',
        NEXT_PUBLIC_BASE_PATH: config.demoBasePath,
        NEXT_PUBLIC_SHOWCASE_PORTALS: 'true',
        ...(config.demoSiteBaseUrl ? { SITE_BASE_URL: config.demoSiteBaseUrl } : {}),
      }
    );

    if (!fs.existsSync(path.join(config.nextOutDir, 'index.html'))) {
      throw new Error(`Next.js static export did not produce index.html at ${config.nextOutDir}`);
    }
    fs.rmSync(config.demoDestDir, { recursive: true, force: true });
    fs.cpSync(config.nextOutDir, config.demoDestDir, { recursive: true });

    // 3. Build Storybook Component Showcase -> storybook-static/, then copy into dist/storybook
    runner(
      'Building Storybook component showcase',
      'npm',
      ['run', 'build-storybook'],
      config.rootDir,
      {
        NEXT_PUBLIC_BASE_PATH: resolveStorybookBasePath(config.portalBasePath),
      }
    );

    if (!fs.existsSync(path.join(config.storybookOutDir, 'index.html'))) {
      throw new Error(`Storybook build did not produce index.html at ${config.storybookOutDir}`);
    }
    fs.rmSync(config.storybookDestDir, { recursive: true, force: true });
    fs.cpSync(config.storybookOutDir, config.storybookDestDir, { recursive: true });

    // 4. Finalize Storybook HTML metadata, merge showcase routes into sitemap.xml, and write .nojekyll
    finalizePagesBundle(config);

    console.log(`\nUnified GitHub Pages bundle ready at ${config.distDir}`);
    return config;
  } finally {
    if (!keepStageDirs) {
      for (const tempDir of [config.nextOutDir, config.storybookOutDir]) {
        if (fs.existsSync(tempDir)) {
          fs.rmSync(tempDir, { recursive: true, force: true });
        }
      }
    }
  }
}

export function parseCliArgs(argv = []) {
  const parsed = {
    resolveOnly: false,
    finalizeOnly: false,
    format: 'github',
    pagesBasePath: undefined,
    repository: undefined,
    pagesApiJson: undefined,
    pagesOrigin: undefined,
    siteBaseUrl: undefined,
    rootDir: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--resolve-base-paths' || arg === '--print-base-paths') {
      parsed.resolveOnly = true;
    } else if (arg === '--finalize-bundle') {
      parsed.finalizeOnly = true;
    } else if (arg === '--json') {
      parsed.format = 'json';
    } else if (arg === '--format' && i + 1 < argv.length) {
      parsed.format = argv[++i];
    } else if (arg.startsWith('--format=')) {
      parsed.format = arg.slice('--format='.length);
    } else if (arg === '--base-path' && i + 1 < argv.length) {
      parsed.pagesBasePath = argv[++i];
    } else if (arg.startsWith('--base-path=')) {
      parsed.pagesBasePath = arg.slice('--base-path='.length);
    } else if (arg === '--repo' && i + 1 < argv.length) {
      parsed.repository = argv[++i];
    } else if (arg.startsWith('--repo=')) {
      parsed.repository = arg.slice('--repo='.length);
    } else if (arg === '--pages-json' && i + 1 < argv.length) {
      parsed.pagesApiJson = argv[++i];
    } else if (arg.startsWith('--pages-json=')) {
      parsed.pagesApiJson = arg.slice('--pages-json='.length);
    } else if ((arg === '--origin' || arg === '--pages-origin') && i + 1 < argv.length) {
      parsed.pagesOrigin = argv[++i];
    } else if (arg.startsWith('--origin=')) {
      parsed.pagesOrigin = arg.slice('--origin='.length);
    } else if (arg.startsWith('--pages-origin=')) {
      parsed.pagesOrigin = arg.slice('--pages-origin='.length);
    } else if (arg === '--site-base-url' && i + 1 < argv.length) {
      parsed.siteBaseUrl = argv[++i];
    } else if (arg.startsWith('--site-base-url=')) {
      parsed.siteBaseUrl = arg.slice('--site-base-url='.length);
    } else if (arg === '--root-dir' && i + 1 < argv.length) {
      parsed.rootDir = argv[++i];
    } else if (arg.startsWith('--root-dir=')) {
      parsed.rootDir = arg.slice('--root-dir='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (parsed.format !== 'github' && parsed.format !== 'json') {
    throw new Error(`Unsupported --format "${parsed.format}" (expected "github" or "json")`);
  }

  return parsed;
}

export function runPagesCli(argv = process.argv.slice(2), options = {}) {
  const cli = parseCliArgs(argv);
  const env = options.env ?? process.env;
  const writeStdout = options.writeStdout ?? ((chunk) => process.stdout.write(chunk));

  if (cli.resolveOnly) {
    const resolveOptions = {
      rootDir: cli.rootDir ?? options.rootDir,
      pagesBasePath: cli.pagesBasePath,
      repository: cli.repository,
      pagesApiJson: cli.pagesApiJson,
      pagesOrigin: cli.pagesOrigin,
      siteBaseUrl: cli.siteBaseUrl,
      env,
    };
    const portalBase = resolveRepositoryPagesBasePath(resolveOptions);
    const prefixes = resolvePagesPrefixes(portalBase);
    const demoSiteBaseUrl = resolveDemoSiteBaseUrl({
      ...resolveOptions,
      portalBasePath: prefixes.portalBasePath,
      demoBasePath: prefixes.demoBasePath,
    });
    const resolved = {
      ...prefixes,
      demoSiteBaseUrl,
    };
    const output = formatPagesBasePathsOutput(resolved, cli.format);
    writeStdout(output);
    return resolved;
  }

  if (cli.finalizeOnly) {
    const config = resolvePagesBundleConfig({
      rootDir: cli.rootDir ?? options.rootDir,
      pagesBasePath: cli.pagesBasePath ?? env.PAGES_BASE_PATH,
      vitepressBase: env.VITEPRESS_BASE,
      repository: cli.repository,
      pagesApiJson: cli.pagesApiJson,
      pagesOrigin: cli.pagesOrigin,
      siteBaseUrl: cli.siteBaseUrl,
      env,
    });
    finalizePagesBundle(config);
    return config;
  }

  return buildPagesBundle({
    ...options,
    rootDir: cli.rootDir ?? options.rootDir,
    ...(cli.pagesBasePath !== undefined ? { pagesBasePath: cli.pagesBasePath } : {}),
    ...(cli.repository !== undefined ? { repository: cli.repository } : {}),
    ...(cli.pagesApiJson !== undefined ? { pagesApiJson: cli.pagesApiJson } : {}),
    ...(cli.pagesOrigin !== undefined ? { pagesOrigin: cli.pagesOrigin } : {}),
    ...(cli.siteBaseUrl !== undefined ? { siteBaseUrl: cli.siteBaseUrl } : {}),
    env,
  });
}

const isMain =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(currentScriptFile);

if (isMain) {
  try {
    runPagesCli();
  } catch (error) {
    console.error('Unified GitHub Pages bundle build failed:', error);
    process.exit(1);
  }
}
