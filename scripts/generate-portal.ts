import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  ARCHITECTURAL_DOCS,
  checkDocLinks,
  type DocMapping,
  findInlineCodeEnd,
  MarkdownHeading,
  resolveVitePressHeadingSlug,
  safeDecodeURIComponent,
  scanLinksAndCodeInLine,
  transformNonFencedMarkdownLines,
} from './check-doc-links';
import {
  generateApiRoutesSection,
  generateConfigTable,
  generateRoutesDiagram,
  updateArchitectureMd,
  updateFeatureModulesMd,
  generateOpenApiSpec,
} from './generate-docs';

export { ARCHITECTURAL_DOCS, type DocMapping };

const scriptDir = typeof __dirname !== 'undefined'
  ? __dirname
  : path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(scriptDir, '..');
const PORTAL_DIR = path.join(ROOT_DIR, 'docs-portal');

const PRESERVED_PORTAL_ENTRIES = new Set([
  '.vitepress',
  'api',
  'public',
  'index.md',
  'postcss.config.mjs',
]);

const DOC_LOOKUP = new Map<string, DocMapping>();
for (const doc of ARCHITECTURAL_DOCS) {
  DOC_LOOKUP.set(doc.src.replace(/\\/g, '/'), doc);
}

const headingsCache = new Map<string, MarkdownHeading[]>();

function resolvePortalLinkTarget(
  rawTarget: string,
  srcFileAbs: string,
  srcDir: string,
  rootDir: string
): string | null {
  const trimmedTarget = rawTarget.trim();
  const lowerTarget = trimmedTarget.toLowerCase();

  if (
    !trimmedTarget ||
    trimmedTarget.startsWith('//') ||
    lowerTarget.startsWith('http://') ||
    lowerTarget.startsWith('https://') ||
    lowerTarget.startsWith('mailto:') ||
    lowerTarget.startsWith('tel:') ||
    lowerTarget.startsWith('javascript:') ||
    lowerTarget.startsWith('data:') ||
    lowerTarget.startsWith('vbscript:')
  ) {
    return null;
  }

  if (trimmedTarget.startsWith('#')) {
    const intraHash = trimmedTarget.slice(1);
    if (intraHash && fs.existsSync(srcFileAbs)) {
      const mappedIntra = resolveVitePressHeadingSlug(
        srcFileAbs,
        intraHash,
        headingsCache
      );
      return `#${mappedIntra}`;
    }
    return null;
  }

  const hashIndex = trimmedTarget.indexOf('#');
  const beforeHash =
    hashIndex === -1 ? trimmedTarget : trimmedTarget.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : trimmedTarget.slice(hashIndex + 1);

  const queryIndex = beforeHash.indexOf('?');
  const rawPathPart =
    queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? '' : beforeHash.slice(queryIndex);

  if (!rawPathPart) {
    return null;
  }

  const decodedPathPart = safeDecodeURIComponent(rawPathPart);
  const resolvedFile = decodedPathPart.startsWith('/')
    ? path.resolve(rootDir, decodedPathPart.slice(1))
    : path.resolve(srcDir, decodedPathPart);
  const resolvedRel = path
    .relative(rootDir, resolvedFile)
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');

  if (DOC_LOOKUP.has(resolvedRel)) {
    const targetDoc = DOC_LOOKUP.get(resolvedRel)!;
    const vitepressRoute = '/' + targetDoc.dest.replace(/\.md$/, '');
    const mappedHash = hash
      ? resolveVitePressHeadingSlug(resolvedFile, hash, headingsCache)
      : '';
    return `${vitepressRoute}${queryPart}${mappedHash ? '#' + mappedHash : ''}`;
  }

  if (fs.existsSync(resolvedFile)) {
    const isDir = fs.statSync(resolvedFile).isDirectory();
    const refKind = isDir ? 'tree' : 'blob';
    return `https://github.com/fderuiter/wedding_website/${refKind}/main/${resolvedRel}${queryPart}${hash ? '#' + hash : ''}`;
  }

  return null;
}

export function rewriteMarkdownLinks(
  content: string,
  srcRelPath: string,
  rootDir: string = ROOT_DIR
): string {
  const srcFileAbs = path.join(rootDir, srcRelPath);
  const srcDir = path.dirname(srcFileAbs);

  return transformNonFencedMarkdownLines(content, (line, lineNumber) => {
    const { links } = scanLinksAndCodeInLine(line, lineNumber);
    if (links.length === 0) {
      return line;
    }

    let rebuilt = '';
    let cursor = 0;

    for (const link of links) {
      rebuilt += line.slice(cursor, link.startIndex);
      const fullMatch = line.slice(link.startIndex, link.endIndex);
      const rewrittenTarget = resolvePortalLinkTarget(
        link.rawTarget,
        srcFileAbs,
        srcDir,
        rootDir
      );

      rebuilt += rewrittenTarget !== null ? `[${link.linkText}](${rewrittenTarget})` : fullMatch;
      cursor = link.endIndex;
    }

    rebuilt += line.slice(cursor);
    return rebuilt;
  });
}

function applyPortalBaseToHtmlHref(
  rewrittenTarget: string,
  portalBasePath: string
): string {
  if (portalBasePath === '/' || !rewrittenTarget.startsWith('/')) {
    return rewrittenTarget;
  }
  const hashIndex = rewrittenTarget.indexOf('#');
  const beforeHash = hashIndex === -1 ? rewrittenTarget : rewrittenTarget.slice(0, hashIndex);
  const hashPart = hashIndex === -1 ? '' : rewrittenTarget.slice(hashIndex);
  const queryIndex = beforeHash.indexOf('?');
  const pathPart = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
  const queryPart = queryIndex === -1 ? '' : beforeHash.slice(queryIndex);

  const normalizedPath = pathPart.replace(/^\/+/, '');
  const withHtmlExt =
    normalizedPath && !normalizedPath.endsWith('/') && !/\.[a-z0-9]+$/i.test(normalizedPath)
      ? `${normalizedPath}.html`
      : normalizedPath;
  return `${portalBasePath}${withHtmlExt}${queryPart}${hashPart}`;
}

function rewriteAnchorHrefsInSegment(
  segment: string,
  srcFileAbs: string,
  srcDir: string,
  rootDir: string,
  portalBasePath: string
): string {
  return segment.replace(
    /(<a\b[^>]*?\bhref\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (fullMatch, prefix: string, doubleQuoted?: string, singleQuoted?: string) => {
      const quote = doubleQuoted !== undefined ? '"' : "'";
      const rawHref = doubleQuoted ?? singleQuoted ?? '';
      const rewrittenTarget = resolvePortalLinkTarget(rawHref, srcFileAbs, srcDir, rootDir);
      if (rewrittenTarget === null) {
        return fullMatch;
      }
      const finalHref = applyPortalBaseToHtmlHref(rewrittenTarget, portalBasePath);
      return `${prefix}${quote}${finalHref}${quote}`;
    }
  );
}

export function rewriteHtmlAnchorLinks(
  content: string,
  srcRelPath: string,
  rootDir: string = ROOT_DIR,
  env: Record<string, string | undefined> = process.env
): string {
  const srcFileAbs = path.join(rootDir, srcRelPath);
  const srcDir = path.dirname(srcFileAbs);
  const portalBasePath = normalizePortalBasePath(env.VITEPRESS_BASE);

  return transformNonFencedMarkdownLines(content, line => {
    if (!/<a\b/i.test(line)) {
      return line;
    }

    let out = '';
    let plainStart = 0;
    let i = 0;

    while (i < line.length) {
      if (line[i] === '`') {
        const { tickLen, closeEnd } = findInlineCodeEnd(line, i);
        if (closeEnd !== null) {
          if (i > plainStart) {
            out += rewriteAnchorHrefsInSegment(
              line.slice(plainStart, i),
              srcFileAbs,
              srcDir,
              rootDir,
              portalBasePath
            );
          }
          out += line.slice(i, closeEnd);
          i = closeEnd;
          plainStart = i;
          continue;
        }
        i += tickLen;
        continue;
      }
      i++;
    }

    if (plainStart < line.length) {
      out += rewriteAnchorHrefsInSegment(
        line.slice(plainStart),
        srcFileAbs,
        srcDir,
        rootDir,
        portalBasePath
      );
    }

    return out;
  });
}

export function escapeVueMustache(content: string): string {
  return transformNonFencedMarkdownLines(content, line => {
    let out = '';
    let i = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        const { tickLen, closeEnd } = findInlineCodeEnd(line, i);
        if (closeEnd !== null) {
          out += line.slice(i, closeEnd);
          i = closeEnd;
          continue;
        }
        out += line.slice(i, i + tickLen);
        i += tickLen;
        continue;
      }

      if (line[i] === '{' && line[i + 1] === '{') {
        out += '&#123;&#123;';
        i += 2;
        continue;
      }

      if (line[i] === '}' && line[i + 1] === '}') {
        out += '&#125;&#125;';
        i += 2;
        continue;
      }

      out += line[i];
      i++;
    }

    return out;
  });
}

export function cleanStagedPortalDocs(portalDir: string = PORTAL_DIR): number {
  if (!fs.existsSync(portalDir)) {
    return 0;
  }

  let removedCount = 0;

  function cleanSubdir(dirPath: string) {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        cleanSubdir(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        fs.unlinkSync(fullPath);
        removedCount++;
      }
    }
    if (fs.readdirSync(dirPath).length === 0) {
      fs.rmdirSync(dirPath);
    }
  }

  const topEntries = fs.readdirSync(portalDir, { withFileTypes: true });
  for (const entry of topEntries) {
    if (PRESERVED_PORTAL_ENTRIES.has(entry.name)) {
      continue;
    }
    const fullPath = path.join(portalDir, entry.name);
    if (entry.isDirectory()) {
      cleanSubdir(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      fs.unlinkSync(fullPath);
      removedCount++;
    }
  }

  return removedCount;
}

export async function generatePortal(options: GeneratePortalOptions = {}) {
  const rootDir = options.rootDir ?? ROOT_DIR;
  const portalDir = options.portalDir ?? PORTAL_DIR;
  console.log('--- Step 1: Validating documentation cross-links ---');
  const linkCheckResult = await checkDocLinks(rootDir);
  if (!linkCheckResult.passed) {
    console.error(`❌ Link validation failed with ${linkCheckResult.errors.length} broken links!`);
    linkCheckResult.errors.forEach(err => {
      console.error(`  - ${err.sourceFile}:${err.line} -> ${err.targetPath}`);
    });
    process.exit(1);
  }
  console.log(`✅ Pre-compilation link check passed (${linkCheckResult.count} Markdown files verified).`);

  if (shouldSkipPortalDocSync(options, rootDir)) {
    console.log('\n--- Step 2: Reusing pre-generated architecture & OpenAPI specifications ---');
  } else {
    console.log('\n--- Step 2: Synchronizing architecture & OpenAPI specifications ---');
    const configTable = generateConfigTable();
    const routesDiagram = generateRoutesDiagram();
    const apiRoutesSection = generateApiRoutesSection();
    if (!configTable || !routesDiagram || !apiRoutesSection) {
      throw new Error('Failed to generate configuration table, route diagram, or API routes inventory');
    }
    updateArchitectureMd();
    updateFeatureModulesMd();
    await generateOpenApiSpec();
  }

  console.log(`\n--- Step 3: Staging ${(options.docs ?? ARCHITECTURAL_DOCS).length} architectural specifications into docs-portal ---`);
  const removedStale = cleanStagedPortalDocs(portalDir);
  if (removedStale > 0) {
    console.log(`🧹 Cleaned ${removedStale} previously staged Markdown file(s).`);
  }
  let stagedCount = 0;
  for (const doc of options.docs ?? ARCHITECTURAL_DOCS) {
    stagePortalDoc(doc, rootDir, portalDir, false);
    stagedCount++;
  }
  console.log(`✅ Successfully staged all ${stagedCount} architectural specifications into VitePress folders.`);

  console.log('\n--- Step 4: Staging OpenAPI schema and docs visual assets into portal assets ---');
  const docsToStage = options.docs ?? ARCHITECTURAL_DOCS;
  stageOpenApiAsset(rootDir, portalDir, true);
  stageDocsAssets(rootDir, portalDir, true);
  stageRobotsTxt(portalDir, true);
  stageLlmsTxt(portalDir, true, process.env, docsToStage);
  stageLlmsFullTxt(portalDir, true, process.env, docsToStage);
  console.log('\n✅ Portal generation and staging complete!');
}

export function prependGeneratedPortalComment(content: string, srcRelPath: string): string {
  const normalizedSrc = srcRelPath.replace(/\\/g, '/');
  const comment = `<!-- AUTO-GENERATED FILE: Staged from ${normalizedSrc} by scripts/generate-portal.ts. Edit the source file instead. -->`;
  if (content.startsWith(comment)) {
    return content;
  }
  const frontmatterMatch = content.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  if (frontmatterMatch) {
    const frontmatter = frontmatterMatch[0];
    if (content.slice(frontmatter.length).startsWith(comment)) {
      return content;
    }
    return `${frontmatter}${comment}\n\n${content.slice(frontmatter.length)}`;
  }
  return `${comment}\n\n${content}`;
}

export function stagePortalDoc(
  doc: DocMapping,
  rootDir: string = ROOT_DIR,
  portalDir: string = PORTAL_DIR,
  allowMissing: boolean = false
): boolean {
  const srcPath = path.join(rootDir, doc.src);
  const destPath = path.join(portalDir, doc.dest);

  if (!fs.existsSync(srcPath)) {
    if (allowMissing) {
      return false;
    }
    throw new Error(`Required architectural document missing at: ${srcPath}`);
  }

  headingsCache.delete(srcPath);
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  let content = fs.readFileSync(srcPath, 'utf8');
  content = rewriteMarkdownLinks(content, doc.src, rootDir);
  content = rewriteHtmlAnchorLinks(content, doc.src, rootDir);
  content = rewriteHtmlDocAssetPaths(content);
  content = escapeVueMustache(content);
  content = prependGeneratedPortalComment(prependPortalFrontmatterTitle(content, doc.title), doc.src);

  if (fs.existsSync(destPath)) {
    const existing = fs.readFileSync(destPath, 'utf8');
    if (existing === content) {
      return false;
    }
  }

  fs.writeFileSync(destPath, content, 'utf8');
  return true;
}

export function prependPortalFrontmatterTitle(content: string, title: string): string {
  const trimmedTitle = title.trim();
  if (!trimmedTitle || /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.test(content)) {
    return content;
  }
  const yamlTitle = /[:#[\]{}&*!|>'"%@`]|^\s|\s$|\r|\n/.test(trimmedTitle)
    ? JSON.stringify(trimmedTitle)
    : trimmedTitle;
  return `---\ntitle: ${yamlTitle}\n---\n${content}`;
}

function stageOpenApiAsset(
  rootDir: string = ROOT_DIR,
  portalDir: string = PORTAL_DIR,
  verbose: boolean = false
): boolean {
  const openApiSrc = path.join(rootDir, 'public', 'openapi.json');
  const openApiDestDir = path.join(portalDir, 'public');
  fs.mkdirSync(openApiDestDir, { recursive: true });
  const openApiDest = path.join(openApiDestDir, 'openapi.json');

  if (!fs.existsSync(openApiSrc)) {
    if (verbose) {
      console.warn(`⚠️ Warning: ${openApiSrc} does not exist yet.`);
    }
    return false;
  }

  const nextContent = fs.readFileSync(openApiSrc, 'utf8');
  if (fs.existsSync(openApiDest) && fs.readFileSync(openApiDest, 'utf8') === nextContent) {
    if (verbose) {
      console.log(`✅ Copied openapi.json to ${openApiDest}`);
    }
    return false;
  }

  fs.writeFileSync(openApiDest, nextContent, 'utf8');
  if (verbose) {
    console.log(`✅ Copied openapi.json to ${openApiDest}`);
  }
  return true;
}

function rewriteHtmlDocAssetPaths(content: string): string {
  return transformNonFencedMarkdownLines(content, line =>
    line.replace(
      /\b(src|srcset)=("|\')\.?\/?docs\/assets\/([^"\']+)\2/g,
      '$1=$2/docs/assets/$3$2'
    )
  );
}

function stageDocsAssets(
  rootDir: string = ROOT_DIR,
  portalDir: string = PORTAL_DIR,
  verbose: boolean = false
): number {
  const srcAssetsDir = path.join(rootDir, 'docs', 'assets');
  if (!fs.existsSync(srcAssetsDir)) {
    return 0;
  }
  const destAssetsDir = path.join(portalDir, 'public', 'docs', 'assets');
  fs.mkdirSync(destAssetsDir, { recursive: true });
  let copied = 0;
  for (const entry of fs.readdirSync(srcAssetsDir, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue;
    }
    const srcFile = path.join(srcAssetsDir, entry.name);
    const destFile = path.join(destAssetsDir, entry.name);
    const srcBuf = fs.readFileSync(srcFile);
    if (fs.existsSync(destFile) && fs.readFileSync(destFile).equals(srcBuf)) {
      continue;
    }
    fs.writeFileSync(destFile, srcBuf);
    copied++;
  }
  if (verbose) {
    console.log(`✅ Staged docs/assets into ${destAssetsDir} (${copied} updated).`);
  }
  return copied;
}

const DEFAULT_PORTAL_SITE_ORIGIN = 'https://fderuiter.github.io';

function normalizePortalBasePath(rawBase?: string): string {
  const normalized = (rawBase ?? '').trim().replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  return normalized ? `/${normalized}/` : '/';
}

function normalizePortalOrigin(rawOrigin?: string): string {
  const trimmed = (rawOrigin ?? '').trim();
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

export function resolvePortalSiteUrl(
  env: Record<string, string | undefined> = process.env
): string {
  let origin =
    normalizePortalOrigin(env.DOCS_SITE_URL) || normalizePortalOrigin(env.PAGES_ORIGIN);

  if (!origin) {
    const rawRepo = (env.GITHUB_REPOSITORY ?? env.GH_REPO ?? '').trim();
    if (rawRepo.includes('/')) {
      const owner = rawRepo.slice(0, rawRepo.indexOf('/')).trim();
      if (owner) {
        origin = `https://${owner.toLowerCase()}.github.io`;
      }
    }
  }

  if (!origin) {
    origin = DEFAULT_PORTAL_SITE_ORIGIN;
  }

  const basePath = normalizePortalBasePath(env.VITEPRESS_BASE);
  return `${origin}${basePath}`;
}

export function stageRobotsTxt(
  portalDir: string = PORTAL_DIR,
  verbose: boolean = false,
  env: Record<string, string | undefined> = process.env
): boolean {
  const publicDir = path.join(portalDir, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const robotsPath = path.join(publicDir, 'robots.txt');
  const sitemapUrl = `${resolvePortalSiteUrl(env)}sitemap.xml`;
  const nextContent = `User-agent: *\nAllow: /\n\nSitemap: ${sitemapUrl}\n`;

  if (fs.existsSync(robotsPath) && fs.readFileSync(robotsPath, 'utf8') === nextContent) {
    if (verbose) {
      console.log(`✅ Verified robots.txt at ${robotsPath} (${sitemapUrl})`);
    }
    return false;
  }

  fs.writeFileSync(robotsPath, nextContent, 'utf8');
  if (verbose) {
    console.log(`✅ Generated robots.txt at ${robotsPath} (${sitemapUrl})`);
  }
  return true;
}

const PORTAL_REPO_URL = 'https://github.com/fderuiter/wedding_website';
const PORTAL_PROJECT_TITLE = 'Wedding Platform — Self-Hosted Wedding Website & Custom Gift Registry';
const PORTAL_PROJECT_SUMMARY =
  'Open-source, self-hosted wedding website and custom gift registry with 0% fees, multi-event RSVPs, interactive seating charts, and photo moderation built with Next.js and PostgreSQL.';
const LLMS_CATEGORY_ORDER: readonly DocMapping['category'][] = [
  'Architecture',
  'Deployment',
  'Development',
  'Features',
  'Security',
  'Guides',
];

function resolvePortalDocUrl(siteUrl: string, dest: string): string {
  const normalizedRelPath = dest
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .replace(/(^|\/)index\.md$/, '$1')
    .replace(/\.md$/, '.html');
  return `${siteUrl}${normalizedRelPath}`;
}

function stripPortalMetadataForLlms(content: string): string {
  const withoutFrontmatter = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const autoCommentLineRe =
    /^[ \t]*<!--\s*(?:AUTO-GENERATED\b|BEGIN\s+AUTOGENERATED\b|END\s+AUTOGENERATED\b)[\s\S]*?-->[ \t]*$/i;
  const cleaned = transformNonFencedMarkdownLines(withoutFrontmatter, line =>
    autoCommentLineRe.test(line) ? '' : line
  );
  return cleaned
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function stageLlmsTxt(
  portalDir: string = PORTAL_DIR,
  verbose: boolean = false,
  env: Record<string, string | undefined> = process.env,
  docs: readonly DocMapping[] = ARCHITECTURAL_DOCS
): boolean {
  const publicDir = path.join(portalDir, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const llmsPath = path.join(publicDir, 'llms.txt');
  const siteUrl = resolvePortalSiteUrl(env);

  const grouped = new Map<string, DocMapping[]>();
  for (const category of LLMS_CATEGORY_ORDER) {
    grouped.set(category, []);
  }
  for (const doc of docs) {
    const bucket = grouped.get(doc.category);
    if (bucket) {
      bucket.push(doc);
    } else {
      grouped.set(doc.category, [doc]);
    }
  }

  const lines: string[] = [
    `# ${PORTAL_PROJECT_TITLE}`,
    '',
    `> ${PORTAL_PROJECT_SUMMARY}`,
    '',
    'This documentation portal covers the architecture, self-hosting deployment recipes, local development setup, feature modules, security model, and upgrade guides for Wedding Platform.',
    '',
    '## Interactive Showcase & Repository',
    '',
    `- [Live Demo](${siteUrl}demo/): Interactive database-free browser showcase covering guest RSVPs, 3D scenes, gift registry, and admin modules.`,
    `- [Storybook](${siteUrl}storybook/): Isolated interactive UI component catalog with theme variants and accessibility states.`,
    `- [API Explorer](${siteUrl}api/): Interactive Swagger UI for the OpenAPI 3.0 specification.`,
    `- [OpenAPI Specification](${siteUrl}openapi.json): Machine-readable OpenAPI JSON schema.`,
    `- [Full Documentation (llms-full.txt)](${siteUrl}llms-full.txt): Combined Markdown of all architectural documentation.`,
    `- [GitHub Repository](${PORTAL_REPO_URL}): Source code, issue tracker, and AGPL-3.0 license.`,
  ];

  for (const [category, categoryDocs] of grouped.entries()) {
    if (categoryDocs.length === 0) {
      continue;
    }
    lines.push('', `## ${category}`, '');
    for (const doc of categoryDocs) {
      const docUrl = resolvePortalDocUrl(siteUrl, doc.dest);
      lines.push(`- [${doc.title}](${docUrl}): Source \`${doc.src}\``);
    }
  }

  const nextContent = `${lines.join('\n')}\n`;

  if (fs.existsSync(llmsPath) && fs.readFileSync(llmsPath, 'utf8') === nextContent) {
    if (verbose) {
      console.log(`✅ Verified llms.txt at ${llmsPath} (${siteUrl})`);
    }
    return false;
  }

  fs.writeFileSync(llmsPath, nextContent, 'utf8');
  if (verbose) {
    console.log(`✅ Generated llms.txt at ${llmsPath} (${siteUrl})`);
  }
  return true;
}

export function stageLlmsFullTxt(
  portalDir: string = PORTAL_DIR,
  verbose: boolean = false,
  env: Record<string, string | undefined> = process.env,
  docs: readonly DocMapping[] = ARCHITECTURAL_DOCS
): boolean {
  const publicDir = path.join(portalDir, 'public');
  fs.mkdirSync(publicDir, { recursive: true });
  const llmsFullPath = path.join(publicDir, 'llms-full.txt');
  const siteUrl = resolvePortalSiteUrl(env);

  const sections: string[] = [
    [
      `# ${PORTAL_PROJECT_TITLE}`,
      '',
      `> ${PORTAL_PROJECT_SUMMARY}`,
      '',
      `- Portal: ${siteUrl}`,
      `- Index: ${siteUrl}llms.txt`,
      `- Live Demo: ${siteUrl}demo/`,
      `- Storybook: ${siteUrl}storybook/`,
      `- API Explorer: ${siteUrl}api/`,
      `- GitHub Repository: ${PORTAL_REPO_URL}`,
    ].join('\n'),
  ];

  for (const doc of docs) {
    const stagedPath = path.join(portalDir, doc.dest);
    if (!fs.existsSync(stagedPath)) {
      continue;
    }
    const rawStaged = fs.readFileSync(stagedPath, 'utf8');
    const cleanBody = stripPortalMetadataForLlms(rawStaged);
    const canonicalUrl = resolvePortalDocUrl(siteUrl, doc.dest);
    sections.push(
      [
        `## ${doc.title}`,
        '',
        `- Category: ${doc.category}`,
        `- Source: \`${doc.src}\``,
        `- Canonical URL: ${canonicalUrl}`,
        '',
        cleanBody,
      ].join('\n')
    );
  }

  const nextContent = `${sections.join('\n\n---\n\n')}\n`;

  if (fs.existsSync(llmsFullPath) && fs.readFileSync(llmsFullPath, 'utf8') === nextContent) {
    if (verbose) {
      console.log(`✅ Verified llms-full.txt at ${llmsFullPath} (${siteUrl})`);
    }
    return false;
  }

  fs.writeFileSync(llmsFullPath, nextContent, 'utf8');
  if (verbose) {
    console.log(`✅ Generated llms-full.txt at ${llmsFullPath} (${siteUrl})`);
  }
  return true;
}

export interface GeneratePortalOptions {
  stageOnly?: boolean;
  skipDocSync?: boolean;
  rootDir?: string;
  portalDir?: string;
  docs?: readonly DocMapping[];
}

const PRE_GENERATED_PORTAL_ARTIFACTS = [
  'ARCHITECTURE.md',
  'FEATURE_MODULES.md',
  'public/openapi.json',
] as const;

function shouldSkipPortalDocSync(
  options: GeneratePortalOptions,
  rootDir: string = ROOT_DIR
): boolean {
  if (!options.stageOnly && !options.skipDocSync && process.env.SKIP_DOC_SYNC !== 'true') {
    return false;
  }
  return PRE_GENERATED_PORTAL_ARTIFACTS.every(relPath =>
    fs.existsSync(path.join(rootDir, relPath))
  );
}

export interface WatchPortalOptions {
  rootDir?: string;
  portalDir?: string;
  docs?: readonly DocMapping[];
  debounceMs?: number;
  onStage?: (_doc: DocMapping) => void;
}

export function watchPortalDocs(options: WatchPortalOptions = {}): { close: () => void } {
  const rootDir = options.rootDir ?? ROOT_DIR;
  const portalDir = options.portalDir ?? PORTAL_DIR;
  const docs = options.docs ?? ARCHITECTURAL_DOCS;
  const debounceMs = options.debounceMs ?? 60;

  const watchedFilesByDir = new Map<string, Map<string, DocMapping | 'openapi'>>();

  const registerTarget = (absFilePath: string, target: DocMapping | 'openapi') => {
    const dir = path.dirname(absFilePath);
    const base = path.basename(absFilePath);
    if (!fs.existsSync(dir)) {
      return;
    }
    let dirEntries = watchedFilesByDir.get(dir);
    if (!dirEntries) {
      dirEntries = new Map();
      watchedFilesByDir.set(dir, dirEntries);
    }
    dirEntries.set(base, target);
  };

  for (const doc of docs) {
    registerTarget(path.resolve(rootDir, doc.src), doc);
  }
  registerTarget(path.resolve(rootDir, 'public', 'openapi.json'), 'openapi');

  const watchers: fs.FSWatcher[] = [];
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let closed = false;

  const scheduleUpdate = (key: string, target: DocMapping | 'openapi') => {
    if (closed) {
      return;
    }
    const existingTimer = timers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      timers.delete(key);
      if (closed) {
        return;
      }
      try {
        if (target === 'openapi') {
          if (stageOpenApiAsset(rootDir, portalDir, false)) {
            console.log('🔄 Re-staged public/openapi.json -> docs-portal/public/openapi.json');
          }
        } else if (stagePortalDoc(target, rootDir, portalDir, true)) {
          console.log(`🔄 Re-staged ${target.src} -> docs-portal/${target.dest}`);
          options.onStage?.(target);
        }
      } catch (err) {
        console.error('⚠️ Failed to re-stage edited portal file:', err);
      }
    }, debounceMs);
    timers.set(key, timer);
  };

  for (const [dirPath, targetsByBase] of watchedFilesByDir.entries()) {
    const watcher = fs.watch(dirPath, (_eventType, filename) => {
      if (closed) {
        return;
      }
      if (filename) {
        const name = String(filename);
        const matched = targetsByBase.get(name);
        if (matched) {
          scheduleUpdate(path.join(dirPath, name), matched);
        }
        return;
      }
      for (const [name, target] of targetsByBase.entries()) {
        scheduleUpdate(path.join(dirPath, name), target);
      }
    });
    watchers.push(watcher);
  }

  return {
    close() {
      closed = true;
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      for (const watcher of watchers) {
        watcher.close();
      }
      watchers.length = 0;
    },
  };
}

function stagePortalAssetsOnly(): void {
  console.log(`--- Staging ${ARCHITECTURAL_DOCS.length} architectural specifications into docs-portal ---`);
  const removedStale = cleanStagedPortalDocs(PORTAL_DIR);
  if (removedStale > 0) {
    console.log(`🧹 Cleaned ${removedStale} previously staged Markdown file(s).`);
  }
  let stagedCount = 0;
  for (const doc of ARCHITECTURAL_DOCS) {
    stagePortalDoc(doc, ROOT_DIR, PORTAL_DIR, false);
    stagedCount++;
  }
  console.log(`✅ Successfully staged all ${stagedCount} architectural specifications into VitePress folders.`);
  stageOpenApiAsset(ROOT_DIR, PORTAL_DIR, true);
  stageDocsAssets(ROOT_DIR, PORTAL_DIR, true);
  stageRobotsTxt(PORTAL_DIR, true);
  stageLlmsTxt(PORTAL_DIR, true);
  stageLlmsFullTxt(PORTAL_DIR, true);
  console.log('\n✅ Portal staging complete!');
}

async function runCli(rawArgs: string[]): Promise<void> {
  const watchMode = rawArgs.includes('--watch');
  const serveMode = rawArgs.includes('--serve');
  const skipSync = rawArgs.includes('--skip-sync') || process.env.SKIP_DOC_SYNC === 'true';
  const stageOnly = rawArgs.includes('--stage-only') || rawArgs.includes('--skip-doc-sync');
  const vitepressArgs = rawArgs.filter(
    arg =>
      arg !== '--watch' &&
      arg !== '--serve' &&
      arg !== '--stage-only' &&
      arg !== '--skip-doc-sync' &&
      arg !== '--skip-sync'
  );

  if (skipSync) {
    stagePortalAssetsOnly();
  } else {
    await generatePortal({ stageOnly });
  }

  if (!watchMode && !serveMode) {
    return;
  }

  const watcher = watchPortalDocs();
  console.log(`\n👀 Watching ${ARCHITECTURAL_DOCS.length} source Markdown files for live portal staging...`);

  if (!serveMode) {
    const shutdown = () => {
      watcher.close();
      process.exit(0);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  const vitepressBin = path.join(
    ROOT_DIR,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vitepress.cmd' : 'vitepress'
  );
  const child = spawn(vitepressBin, ['dev', 'docs-portal', ...vitepressArgs], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });

  const forwardSignal = (signal: NodeJS.Signals) => {
    watcher.close();
    if (!child.killed) {
      child.kill(signal);
    }
  };

  process.once('SIGINT', () => forwardSignal('SIGINT'));
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));

  await new Promise<void>((resolve, reject) => {
    child.on('error', err => {
      watcher.close();
      reject(err);
    });
    child.on('close', code => {
      watcher.close();
      if (code && code !== 0 && code !== 130 && code !== 143) {
        process.exitCode = code;
      }
      resolve();
    });
  });
}

const isMain = typeof process.argv[1] === 'string' &&
               path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  runCli(process.argv.slice(2)).catch(err => {
    console.error('Portal generation error:', err);
    process.exit(1);
  });
}
