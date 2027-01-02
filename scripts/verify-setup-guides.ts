import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import {
  extractFilePathFromLinkTarget,
  extractMarkdownHeadings,
  getTsPropertyKeyName,
  type MarkdownFenceState,
  parseTsSourceFile,
  scanLinksAndCodeInLine,
  scanMarkdownDocument,
  stepMarkdownFence,
  transformNonFencedMarkdownLines,
} from './doc-markdown-utils';
import { ARCHITECTURAL_DOCS, rewriteMarkdownLinks } from './generate-portal';

const COMMENTED_OPTIONAL_ENV_KEYS = [
  'POSTGRES_URL_NON_POOLING',
  'CONTAINER_DATABASE_URL',
  'CONTAINER_POSTGRES_URL_NON_POOLING',
  'CRON_SECRET',
  'S3_BUCKET',
  'S3_REGION',
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'S3_ENDPOINT',
  'S3_PUBLIC_URL',
  'STRIPE_SECRET_KEY',
  'NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY',
  'STRIPE_WEBHOOK_SECRET',
] as const;

export function parseEnvAssignments(content: string): {
  active: Map<string, string>;
  commented: Set<string>;
} {
  const active = new Map<string, string>();
  const commented = new Set<string>();

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const commentedMatch = trimmed.match(/^#\s*([A-Z][A-Z0-9_]*)\s*=(.*)$/);
    if (commentedMatch) {
      commented.add(commentedMatch[1]);
      continue;
    }

    if (trimmed.startsWith('#')) {
      continue;
    }

    const activeMatch = trimmed.match(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
    if (activeMatch) {
      const key = activeMatch[1];
      let val = activeMatch[2].trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith('\'') && val.endsWith('\''))
      ) {
        val = val.slice(1, -1);
      }
      active.set(key, val);
    }
  }

  return { active, commented };
}

function extractMarkdownSection(
  markdown: string,
  headingPattern: RegExp,
  stopHeadingPattern: RegExp
): string {
  const lines = markdown.split(/\r?\n/);
  const out: string[] = [];
  const fenceState: MarkdownFenceState = { inFence: false, fenceChar: '', fenceLen: 0 };
  let inSection = false;

  for (const line of lines) {
    const isOutsideFence = stepMarkdownFence(line, fenceState).kind === 'outside';
    if (isOutsideFence && !inSection && headingPattern.test(line)) {
      inSection = true;
      continue;
    }
    if (isOutsideFence && inSection && stopHeadingPattern.test(line)) {
      break;
    }
    if (inSection) {
      out.push(line);
    }
  }

  return out.join('\n');
}

const IGNORED_ROOT_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  '.pnp',
  '.yarn',
  'coverage',
  '.next',
  '.next-export',
  '.api-backup-export',
  '.swc',
  '.turbo',
  'out',
  'build',
  'dist',
  'storybook-static',
  'logs',
  '.vscode',
  '.idea',
  '.vercel',
  '.jules',
  '.Jules',
  'test-results',
  'playwright-report',
  '.cache',
  '.eslintcache',
  '.parcel-cache',
  '.tmp',
  'tmp',
]);

function extractReadmeTocAnchors(readmeContent: string): string[] {
  const tocSection = extractMarkdownSection(
    readmeContent,
    /^##\s+Table of Contents\b/,
    /^##\s+/
  );
  const anchors: string[] = [];
  scanMarkdownDocument(
    tocSection,
    (line, lineNum) => {
      for (const link of scanLinksAndCodeInLine(line, lineNum).links) {
        if (!link.isImage && link.rawTarget.startsWith('#') && link.rawTarget.length > 1) {
          anchors.push(link.rawTarget.slice(1).trim());
        }
      }
    },
    { htmlCommentMode: 'strip' }
  );
  return anchors;
}

function collectGitignoredRootDirs(repoRoot: string): Set<string> {
  const ignored = new Set<string>(IGNORED_ROOT_DIRECTORIES);
  const gitignorePath = path.join(repoRoot, '.gitignore');
  if (!fs.existsSync(gitignorePath)) {
    return ignored;
  }

  const lines = fs.readFileSync(gitignorePath, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) {
      continue;
    }
    const normalized = trimmed.replace(/^\/+/, '').replace(/\/+\*?$/, '');
    if (normalized && !normalized.includes('/') && !normalized.includes('*')) {
      ignored.add(normalized);
    }
  }

  return ignored;
}

function discoverTrackedRootDirectories(repoRoot: string): string[] {
  const ignoredRootDirs = collectGitignoredRootDirs(repoRoot);
  return fs
    .readdirSync(repoRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !ignoredRootDirs.has(entry.name))
    .map((entry) => entry.name)
    .sort();
}

function extractReadmeProjectStructurePaths(readmeContent: string): string[] {
  const section = extractMarkdownSection(readmeContent, /^##\s+Project Structure\b/, /^##\s+/);
  const paths: string[] = [];
  for (const line of section.split(/\r?\n/)) {
    const match = line.match(/^\s*[*-]\s+`([^`]+)`\s*:/);
    if (match) {
      paths.push(match[1].trim().replace(/^\.\/+/, '').replace(/\/+$/, ''));
    }
  }
  return paths;
}

function parseBackupDomainTables(backupPersistenceContent: string): string[] {
  const arrMatch = backupPersistenceContent.match(
    /export\s+const\s+BACKUP_DOMAIN_TABLES\s*(?::[^=]*)?=\s*\[([\s\S]*?)\]\s*(?:as\s+const)?\s*;/
  );
  if (!arrMatch) {
    return [];
  }
  const tables: string[] = [];
  const strRegex = /['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = strRegex.exec(arrMatch[1])) !== null) {
    tables.push(match[1]);
  }
  return tables;
}

function countPrismaModels(prismaSchemaContent: string): number {
  return (prismaSchemaContent.match(/^\s*model\s+[A-Za-z_][A-Za-z0-9_]*\s*\{/gm) ?? []).length;
}

function discoverFeatureBarrelModules(repoRoot: string): string[] {
  const featuresDir = path.join(repoRoot, 'src', 'features');
  if (!fs.existsSync(featuresDir)) {
    return [];
  }
  return fs
    .readdirSync(featuresDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && fs.existsSync(path.join(featuresDir, entry.name, 'index.ts'))
    )
    .map((entry) => entry.name)
    .sort();
}

function parseMajorVersion(versionSpecifier: string | undefined): number | null {
  if (!versionSpecifier) {
    return null;
  }
  const normalized = versionSpecifier.trim().replace(/^(?:\^|~|>=|<=|>|<|=|\s)+/, '');
  const majorMatch = normalized.match(/^(\d+)\b/);
  if (!majorMatch) {
    return null;
  }
  return Number.parseInt(majorMatch[1], 10);
}

function parseIssueTemplateFrontmatterName(content: string): string | null {
  const match =
    content.match(/^---\r?\n[\s\S]*?^name:\s*(.+?)\s*$/m) ??
    content.match(/^name:\s*(.+?)\s*$/m);
  if (!match) {
    return null;
  }
  let name = match[1].trim();
  if (
    (name.startsWith('"') && name.endsWith('"')) ||
    (name.startsWith('\'') && name.endsWith('\''))
  ) {
    name = name.slice(1, -1);
  }
  return name;
}

function parseHookScripts(hookContent: string): string[] {
  const scripts: string[] = [];
  const scriptRegex =
    /\{\s*name:\s*['"][^'"]+['"]\s*,\s*script:\s*['"]([^'"]+)['"](?:\s*,[^}]*)?\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = scriptRegex.exec(hookContent)) !== null) {
    scripts.push(match[1]);
  }
  return scripts;
}

function findForbiddenHookCommands(hookContent: string): string[] {
  const forbidden: string[] = [];
  if (/\bgit\s+stash\b/.test(hookContent) || /['"]stash['"]/.test(hookContent)) {
    forbidden.push('git stash');
  }
  if (/\bgit\s+reset\b/.test(hookContent) || /['"]reset['"]/.test(hookContent)) {
    forbidden.push('git reset');
  }
  if (
    /\bgit\s+checkout\s+--(?!\w)/.test(hookContent) ||
    /['"]checkout['"]\s*,\s*['"]--['"]/.test(hookContent)
  ) {
    forbidden.push('git checkout -- .');
  }
  if (/\bgit\s+restore\b/.test(hookContent) || /['"]restore['"]/.test(hookContent)) {
    forbidden.push('git restore');
  }
  if (
    /\blint-staged\b/.test(hookContent) &&
    (!hookContent.includes('--no-stash') || !hookContent.includes('--no-revert'))
  ) {
    forbidden.push('npx lint-staged (without --no-stash and --no-revert)');
  }
  return forbidden;
}

function parseStaticStepDetails(sourceContent: string): {
  scripts: string[];
  missingScriptNames: string[];
} {
  const staticBlockMatch = sourceContent.match(
    /export\s+const\s+staticSteps\s*(?::[^=]*)?=\s*\[([\s\S]*?)\];/
  );
  if (!staticBlockMatch) {
    return { scripts: [], missingScriptNames: [] };
  }
  const block = staticBlockMatch[1];
  const scripts = new Set<string>();
  const missingScriptNames: string[] = [];
  const entryRegex = /\{\s*name:\s*['"]([^'"]+)['"]([^}]*)\}/g;
  let entryMatch: RegExpExecArray | null;
  while ((entryMatch = entryRegex.exec(block)) !== null) {
    const [, stepName, rest] = entryMatch;
    const scriptMatch = rest.match(/\bscript:\s*['"]([a-zA-Z0-9:_-]+)['"]/);
    if (scriptMatch) {
      scripts.add(scriptMatch[1]);
    } else {
      missingScriptNames.push(stepName);
    }
  }
  const cmdRegex = /command:\s*['"]npm\s+run\s+([a-zA-Z0-9:_-]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = cmdRegex.exec(block)) !== null) {
    scripts.add(match[1]);
  }
  return { scripts: Array.from(scripts), missingScriptNames };
}

function parseDefaultDocFiles(verifyDocSyncContent: string): string[] {
  const arrMatch = verifyDocSyncContent.match(
    /DEFAULT_DOC_FILES\s*(?::[^=]*)?=\s*\[([\s\S]*?)\]/
  );
  if (!arrMatch) {
    return [];
  }
  const files: string[] = [];
  const strRegex = /['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = strRegex.exec(arrMatch[1])) !== null) {
    files.push(match[1]);
  }
  return files;
}

function extractDocSyncBulletLines(markdown: string): string {
  return markdown
    .split(/\r?\n/)
    .filter((line) => /^\s*-\s+`npm run check:doc-sync`/.test(line))
    .join('\n');
}

function parseQualityStepCommands(checkQualityContent: string): string[] {
  const commands: string[] = [];
  const stepsSection = checkQualityContent.split('export function main')[0] ?? checkQualityContent;
  const cmdRegex = /command:\s*['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = cmdRegex.exec(stepsSection)) !== null) {
    commands.push(match[1]);
  }
  return commands;
}

function parsePrePushStepDetails(checkQualityContent: string): {
  defined: boolean;
  includesStaticSpread: boolean;
  standaloneUsesStaticOnly: boolean;
  explicitScripts: string[];
  rawBlock: string;
} {
  const prePushMatch = checkQualityContent.match(
    /export\s+const\s+prePushSteps\s*(?::[^=]*)?=\s*\[([\s\S]*?)\n\];/
  );
  if (!prePushMatch) {
    return {
      defined: false,
      includesStaticSpread: false,
      standaloneUsesStaticOnly: false,
      explicitScripts: [],
      rawBlock: '',
    };
  }
  const rawBlock = prePushMatch[1];
  const includesStaticSpread = /\.\.\.staticSteps\b/.test(rawBlock);
  const standaloneUsesStaticOnly =
    /check:standalone[\s\S]*?--static-only/.test(rawBlock) &&
    !/command:\s*['"]npm\s+run\s+check:standalone['"]/.test(rawBlock);
  const scripts = new Set<string>();
  const scriptPropRegex = /\bscript:\s*['"]([a-zA-Z0-9:_-]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = scriptPropRegex.exec(rawBlock)) !== null) {
    scripts.add(match[1]);
  }
  const cmdRegex = /command:\s*['"]npm\s+run\s+([a-zA-Z0-9:_-]+)(?:\s|--|['"])/g;
  while ((match = cmdRegex.exec(rawBlock)) !== null) {
    scripts.add(match[1]);
  }
  return {
    defined: true,
    includesStaticSpread,
    standaloneUsesStaticOnly,
    explicitScripts: Array.from(scripts),
    rawBlock,
  };
}

function hasPortalCrossLink(
  summaryContent: string,
  summaryRelPath: string,
  canonicalRelPath: string,
  repoRoot: string
): boolean {
  const canonicalDoc = ARCHITECTURAL_DOCS.find((doc) => doc.src === canonicalRelPath);
  if (!canonicalDoc) {
    return false;
  }
  const expectedPortalRoute = '/' + canonicalDoc.dest.replace(/\.md$/, '');
  const rewritten = rewriteMarkdownLinks(summaryContent, summaryRelPath, repoRoot);

  let foundRewrittenTarget = false;
  transformNonFencedMarkdownLines(rewritten, (line, lineNumber) => {
    const { links } = scanLinksAndCodeInLine(line, lineNumber);
    for (const link of links) {
      const routePart = link.rawTarget.trim().split(/[?#]/)[0];
      if (routePart === expectedPortalRoute) {
        foundRewrittenTarget = true;
      }
    }
    return line;
  });

  if (!foundRewrittenTarget) {
    return false;
  }

  let hasRelativeSourceLink = false;
  const srcDir = path.dirname(path.join(repoRoot, summaryRelPath));
  transformNonFencedMarkdownLines(summaryContent, (line, lineNumber) => {
    const { links } = scanLinksAndCodeInLine(line, lineNumber);
    for (const link of links) {
      const trimmedTarget = link.rawTarget.trim();
      if (/^[a-z]+:/i.test(trimmedTarget)) {
        continue;
      }
      const resolvedFile = extractFilePathFromLinkTarget(trimmedTarget, srcDir, repoRoot);
      if (resolvedFile && path.relative(repoRoot, resolvedFile).replace(/\\/g, '/') === canonicalRelPath) {
        hasRelativeSourceLink = true;
      }
    }
    return line;
  });

  return hasRelativeSourceLink;
}

function parseDockerComposeDbDefaults(
  composeContent: string,
  ciComposeContent: string
): {
  dbUser: string;
  dbPassword: string;
  dbName: string;
  dbPort: string;
} {
  const userMatch = composeContent.match(/POSTGRES_USER:\s*\$\{DB_USER:-([^}]+)\}/);
  const passMatch = ciComposeContent.match(/POSTGRES_PASSWORD:\s*\$\{DB_PASSWORD:-([^}]+)\}/);
  const nameMatch = composeContent.match(/POSTGRES_DB:\s*\$\{DB_NAME:-([^}]+)\}/);
  const portMatch = composeContent.match(/127\.0\.0\.1:\$\{DB_PORT:-([^}]+)\}:5432/);

  return {
    dbUser: userMatch ? userMatch[1] : 'wedding',
    dbPassword: passMatch ? passMatch[1] : 'wedding123',
    dbName: nameMatch ? nameMatch[1] : 'wedding',
    dbPort: portMatch ? portMatch[1] : '5432',
  };
}

const UNIFIED_ESLINT_LINT_STAGED_KEY =
  '{*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},.githooks/*}';

type SetupPackageJson = {
  scripts?: Record<string, string>;
  engines?: { node?: string; npm?: string };
  devEngines?: {
    runtime?: { name?: string; version?: string; onFail?: string };
    packageManager?: { name?: string; version?: string; onFail?: string };
  };
  devDependencies?: Record<string, string>;
  'lint-staged'?: Record<string, string>;
};

function validateNodeNpmToolchainParity(
  nvmrcRaw: string,
  nodeVersionRaw: string,
  npmrcRaw: string,
  pkg: SetupPackageJson,
  errors: string[],
  docs: {
    readmeRaw?: string;
    devSetupRaw?: string;
    agentsRaw?: string;
    versioningRaw?: string;
  }
): string {
  const nvmrcTrimmed = nvmrcRaw.trim();
  const nvmrcMajorMatch = nvmrcTrimmed.match(/^v?(\d+)(?:\.\d+\.\d+)?$/);
  const expectedNodeMajor = nvmrcMajorMatch ? nvmrcMajorMatch[1] : '22';
  if (!nvmrcMajorMatch || expectedNodeMajor !== '22') {
    errors.push(`.nvmrc: Must pin Node.js 22 LTS major ("22"), found "${nvmrcTrimmed}"`);
  }
  if (nodeVersionRaw !== nvmrcRaw) {
    errors.push(
      `.node-version: Must match .nvmrc byte for byte (expected "${nvmrcTrimmed}", found "${nodeVersionRaw.trim()}")`
    );
  }
  if (!/^engine-strict\s*=\s*false\s*$/m.test(npmrcRaw)) {
    errors.push('.npmrc: Must set "engine-strict=false" at the repository root');
  }
  const parseMajorFromRange = (range?: string): string | null => {
    if (!range) return null;
    const match = range.trim().match(/^(?:[\^~>=<v\s]*)(\d+)(?:\.\d+|\.x|\b|$)/i);
    return match ? match[1] : null;
  };
  if (parseMajorFromRange(pkg.engines?.node) !== expectedNodeMajor) {
    errors.push(
      `package.json: "engines.node" ("${pkg.engines?.node ?? ''}") must target Node.js ${expectedNodeMajor} matching .nvmrc`
    );
  }
  if (parseMajorFromRange(pkg.engines?.npm) !== '10' || !pkg.engines?.npm?.includes('10.9')) {
    errors.push(
      `package.json: "engines.npm" ("${pkg.engines?.npm ?? ''}") must target npm ^10.9.0`
    );
  }
  if (
    pkg.devEngines?.runtime?.name !== 'node' ||
    parseMajorFromRange(pkg.devEngines?.runtime?.version) !== expectedNodeMajor ||
    pkg.devEngines?.runtime?.onFail !== 'warn'
  ) {
    errors.push(
      `package.json: "devEngines.runtime" must target Node.js ${expectedNodeMajor} with onFail: "warn"`
    );
  }
  if (
    pkg.devEngines?.packageManager?.name !== 'npm' ||
    parseMajorFromRange(pkg.devEngines?.packageManager?.version) !== '10' ||
    !pkg.devEngines?.packageManager?.version?.includes('10.9') ||
    pkg.devEngines?.packageManager?.onFail !== 'warn'
  ) {
    errors.push(
      'package.json: "devEngines.packageManager" must target npm ^10.9.0 with onFail: "warn"'
    );
  }
  if (parseMajorFromRange(pkg.devDependencies?.['@types/node']) !== expectedNodeMajor) {
    errors.push(
      `package.json: "@types/node" ("${pkg.devDependencies?.['@types/node'] ?? ''}") must target Node.js ${expectedNodeMajor} matching .nvmrc`
    );
  }

  for (const [docLabel, docText] of [
    ['README.md', docs.readmeRaw],
    ['docs/developer-setup.md', docs.devSetupRaw],
    ['AGENTS.md', docs.agentsRaw],
  ] as const) {
    if (docText === undefined) {
      continue;
    }
    if (!docText.includes('.nvmrc')) {
      errors.push(`${docLabel}: Must reference ".nvmrc" for Node.js ${expectedNodeMajor} LTS alignment`);
    }
    if (!docText.includes('.node-version')) {
      errors.push(
        `${docLabel}: Must reference ".node-version" for non-nvm Node.js ${expectedNodeMajor} LTS alignment`
      );
    }
    if (!docText.includes('10.9')) {
      errors.push(`${docLabel}: Must reference "npm@10.9.x" matching package.json devEngines`);
    }
    if (
      !/\bcorepack[ \t]+enable[ \t]+npm\b/.test(docText) ||
      /\bcorepack[ \t]+enable\b(?![ \t]+npm\b)/.test(docText)
    ) {
      errors.push(`${docLabel}: Must prescribe "corepack enable npm" rather than bare "corepack enable"`);
    }
    if (!/\bnpm\s+ci\b/.test(docText)) {
      errors.push(`${docLabel}: Must prescribe deterministic "npm ci" dependency installation`);
    }
    if (
      new RegExp(`\\bNode\\.js\\s+v?(?!${expectedNodeMajor}\\b)\\d+(?:\\.x)?(?:\\s+LTS|\\+)`).test(
        docText
      )
    ) {
      errors.push(
        `${docLabel}: Node.js major version does not match .nvmrc (expected Node.js ${expectedNodeMajor} LTS)`
      );
    }
  }

  if (docs.versioningRaw !== undefined) {
    if (
      !docs.versioningRaw.includes(`node:${expectedNodeMajor}-bookworm-slim`) ||
      /\bnode:\d+-alpine\b/.test(docs.versioningRaw) ||
      new RegExp(`\\bnode:(?!${expectedNodeMajor}-bookworm-slim\\b)\\d+-bookworm-slim\\b`).test(
        docs.versioningRaw
      )
    ) {
      errors.push(
        `docs/versioning.md: Must cite "node:${expectedNodeMajor}-bookworm-slim" (not stale alpine or mismatched Node.js major)`
      );
    }
  }

  return expectedNodeMajor;
}

function verifyScopedToolchainGuides(repoRoot: string): string[] {
  const errors: string[] = [];
  for (const relPath of ['.nvmrc', '.node-version', '.npmrc', 'package.json']) {
    const absPath = path.join(repoRoot, relPath);
    if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
      errors.push(`Required repository file not found: ${relPath}`);
    }
  }
  if (errors.length > 0) {
    return errors;
  }

  const nvmrcRaw = fs.readFileSync(path.join(repoRoot, '.nvmrc'), 'utf8');
  const nodeVersionRaw = fs.readFileSync(path.join(repoRoot, '.node-version'), 'utf8');
  const npmrcRaw = fs.readFileSync(path.join(repoRoot, '.npmrc'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as SetupPackageJson;
  const readOptional = (relPath: string): string | undefined => {
    const absPath = path.join(repoRoot, relPath);
    return fs.existsSync(absPath) && fs.statSync(absPath).isFile()
      ? fs.readFileSync(absPath, 'utf8')
      : undefined;
  };

  validateNodeNpmToolchainParity(nvmrcRaw, nodeVersionRaw, npmrcRaw, pkg, errors, {
    readmeRaw: readOptional('README.md'),
    devSetupRaw: readOptional('docs/developer-setup.md'),
    agentsRaw: readOptional('AGENTS.md'),
    versioningRaw: readOptional('docs/versioning.md'),
  });

  return errors;
}

export function verifySetupGuides(
  repoRoot: string = process.cwd(),
  targetFiles?: string[]
): string[] {
  if (targetFiles && targetFiles.length > 0) {
    const relTargets = targetFiles.map((raw) =>
      path.relative(repoRoot, path.resolve(repoRoot, raw)).replace(/\\/g, '/')
    );
    if (relTargets.every((rel) => rel === '.nvmrc' || rel === '.node-version' || rel === '.npmrc')) {
      return verifyScopedToolchainGuides(repoRoot);
    }
  }

  const errors: string[] = [];

  const requiredFiles = [
    '.nvmrc',
    '.node-version',
    '.npmrc',
    '.env.example',
    '.env.ci',
    '.env.test',
    'prisma.config.ts',
    'package.json',
    'tsconfig.json',
    'tsconfig.build.json',
    'docker-compose.yml',
    'docker-compose.ci.yml',
    'eslint.config.mjs',
    'playwright.config.ts',
    '.githooks/pre-commit',
    '.githooks/pre-push',
    'jest.setup.js',
    'scripts/install-git-hooks.js',
    'scripts/check-quality.ts',
    'scripts/quality/run-typecheck.mjs',
    'scripts/quality/worktree-cache.mjs',
    'scripts/pretest.mjs',
    'scripts/a11y-report.mjs',
    'scripts/seed.ts',
    'scripts/verify-doc-sync.ts',
    'scripts/build-export.mjs',
    'scripts/test-standalone.mjs',
    'scripts/test-container.mjs',
    'README.md',
    'docs/developer-setup.md',
    'docs/runtime-contract.md',
    'docs/versioning.md',
    'CONTRIBUTING.md',
    '.github/TESTING.md',
    'AGENTS.md',
    '.github/ISSUE_TEMPLATE/documentation.yml',
    'DEPLOYMENT.md',
    'docs-portal/.vitepress/config.mts',
    'docs-portal/index.md',
    'prisma/schema.prisma',
    'src/lib/backupPersistence.ts',
    'docs/assets/architecture.svg',
    'src/lib/basePath.ts',
    'src/components/demo/DemoToolbar.tsx',
    'src/app/project-info/ProjectInfoClient.tsx',
  ];

  for (const relPath of requiredFiles) {
    if (!fs.existsSync(path.join(repoRoot, relPath))) {
      errors.push(`Required repository file not found: ${relPath}`);
    }
  }
  if (errors.length > 0) {
    return errors;
  }

  const nvmrcRaw = fs.readFileSync(path.join(repoRoot, '.nvmrc'), 'utf8');
  const nodeVersionRaw = fs.readFileSync(path.join(repoRoot, '.node-version'), 'utf8');
  const npmrcRaw = fs.readFileSync(path.join(repoRoot, '.npmrc'), 'utf8');
  const envExampleRaw = fs.readFileSync(path.join(repoRoot, '.env.example'), 'utf8');
  const envCiRaw = fs.readFileSync(path.join(repoRoot, '.env.ci'), 'utf8');
  const envTestRaw = fs.readFileSync(path.join(repoRoot, '.env.test'), 'utf8');
  const prismaConfigRaw = fs.readFileSync(path.join(repoRoot, 'prisma.config.ts'), 'utf8');
  const packageJsonRaw = fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
  const tsconfigRaw = fs.readFileSync(path.join(repoRoot, 'tsconfig.json'), 'utf8');
  const tsconfigBuildRaw = fs.readFileSync(path.join(repoRoot, 'tsconfig.build.json'), 'utf8');
  const tsconfigScriptsPath = path.join(repoRoot, 'tsconfig.scripts.json');
  const tsconfigE2ePath = path.join(repoRoot, 'tsconfig.e2e.json');
  const tsconfigTestPath = path.join(repoRoot, 'tsconfig.test.json');
  for (const [extraTsLabel, extraTsPath] of [
    ['tsconfig.scripts.json', tsconfigScriptsPath],
    ['tsconfig.e2e.json', tsconfigE2ePath],
    ['tsconfig.test.json', tsconfigTestPath],
  ] as const) {
    if (!fs.existsSync(extraTsPath)) {
      errors.push(`Required repository file not found: ${extraTsLabel}`);
    }
  }
  if (errors.length > 0) {
    return errors;
  }
  const tsconfigScriptsRaw = fs.readFileSync(tsconfigScriptsPath, 'utf8');
  const tsconfigE2eRaw = fs.readFileSync(tsconfigE2ePath, 'utf8');
  const tsconfigTestRaw = fs.readFileSync(tsconfigTestPath, 'utf8');
  const runTypecheckRaw = fs.readFileSync(
    path.join(repoRoot, 'scripts/quality/run-typecheck.mjs'),
    'utf8'
  );
  const worktreeCacheRaw = fs.readFileSync(
    path.join(repoRoot, 'scripts/quality/worktree-cache.mjs'),
    'utf8'
  );
  const composeRaw = fs.readFileSync(path.join(repoRoot, 'docker-compose.yml'), 'utf8');
  const ciComposeRaw = fs.readFileSync(path.join(repoRoot, 'docker-compose.ci.yml'), 'utf8');
  const buildExportRaw = fs.readFileSync(path.join(repoRoot, 'scripts/build-export.mjs'), 'utf8');
  const testStandaloneRaw = fs.readFileSync(path.join(repoRoot, 'scripts/test-standalone.mjs'), 'utf8');
  const testContainerRaw = fs.readFileSync(path.join(repoRoot, 'scripts/test-container.mjs'), 'utf8');
  const playwrightConfigRaw = fs.readFileSync(path.join(repoRoot, 'playwright.config.ts'), 'utf8');
  const preCommitRaw = fs.readFileSync(path.join(repoRoot, '.githooks/pre-commit'), 'utf8');
  const prePushRaw = fs.readFileSync(path.join(repoRoot, '.githooks/pre-push'), 'utf8');
  const installHooksRaw = fs.readFileSync(
    path.join(repoRoot, 'scripts/install-git-hooks.js'),
    'utf8'
  );
  const checkQualityRaw = fs.readFileSync(path.join(repoRoot, 'scripts/check-quality.ts'), 'utf8');
  const qualityStepsPath = path.join(repoRoot, 'scripts/quality/quality-steps.mjs');
  const qualityStepsRaw = fs.existsSync(qualityStepsPath)
    ? fs.readFileSync(qualityStepsPath, 'utf8')
    : '';
  const jestSetupRaw = fs.readFileSync(path.join(repoRoot, 'jest.setup.js'), 'utf8');
  const pretestMjsRaw = fs.readFileSync(path.join(repoRoot, 'scripts/pretest.mjs'), 'utf8');
  const a11yReportRaw = fs.readFileSync(path.join(repoRoot, 'scripts/a11y-report.mjs'), 'utf8');
  const seedRaw = fs.readFileSync(path.join(repoRoot, 'scripts/seed.ts'), 'utf8');
  const verifyDocSyncRaw = fs.readFileSync(
    path.join(repoRoot, 'scripts/verify-doc-sync.ts'),
    'utf8'
  );
  const readmeRaw = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
  const devSetupRaw = fs.readFileSync(path.join(repoRoot, 'docs/developer-setup.md'), 'utf8');
  const runtimeContractRaw = fs.readFileSync(
    path.join(repoRoot, 'docs/runtime-contract.md'),
    'utf8'
  );
  const versioningRaw = fs.readFileSync(path.join(repoRoot, 'docs/versioning.md'), 'utf8');
  const contributingRaw = fs.readFileSync(path.join(repoRoot, 'CONTRIBUTING.md'), 'utf8');
  const testingRaw = fs.readFileSync(path.join(repoRoot, '.github/TESTING.md'), 'utf8');
  const agentsRaw = fs.readFileSync(path.join(repoRoot, 'AGENTS.md'), 'utf8');
  const docIssueTemplateRaw = fs.readFileSync(
    path.join(repoRoot, '.github/ISSUE_TEMPLATE/documentation.yml'),
    'utf8'
  );
  const deploymentRaw = fs.readFileSync(path.join(repoRoot, 'DEPLOYMENT.md'), 'utf8');
  const vitepressConfigRaw = fs.readFileSync(
    path.join(repoRoot, 'docs-portal/.vitepress/config.mts'),
    'utf8'
  );
  const portalIndexRaw = fs.readFileSync(path.join(repoRoot, 'docs-portal/index.md'), 'utf8');
  const prismaSchemaRaw = fs.readFileSync(path.join(repoRoot, 'prisma/schema.prisma'), 'utf8');
  const backupPersistenceRaw = fs.readFileSync(
    path.join(repoRoot, 'src/lib/backupPersistence.ts'),
    'utf8'
  );
  const architectureSvgRaw = fs.readFileSync(
    path.join(repoRoot, 'docs/assets/architecture.svg'),
    'utf8'
  );
  const basePathRaw = fs.readFileSync(path.join(repoRoot, 'src/lib/basePath.ts'), 'utf8');
  const demoToolbarRaw = fs.readFileSync(
    path.join(repoRoot, 'src/components/demo/DemoToolbar.tsx'),
    'utf8'
  );
  const projectInfoRaw = fs.readFileSync(
    path.join(repoRoot, 'src/app/project-info/ProjectInfoClient.tsx'),
    'utf8'
  );

  // 1. .env.example, prisma.config.ts, & package.json bootstrap checks
  const envExample = parseEnvAssignments(envExampleRaw);
  for (const optionalKey of COMMENTED_OPTIONAL_ENV_KEYS) {
    if (envExample.active.has(optionalKey)) {
      errors.push(
        `.env.example: Optional variable "${optionalKey}" must stay commented out by default so copying .env.example does not break local setup`
      );
    }
    if (!envExample.commented.has(optionalKey)) {
      errors.push(
        `.env.example: Commented placeholder "# ${optionalKey}=..." is missing`
      );
    }
  }

  if (envExampleRaw.includes('mydb_shadow')) {
    errors.push('.env.example: Must not reference broken "mydb_shadow" shadow database URL');
  }

  if (!envExampleRaw.includes('scripts/generate-password-hash.mjs')) {
    errors.push(
      '.env.example: Must cite "scripts/generate-password-hash.mjs" so ADMIN_PASSWORD satisfies the 64-byte scrypt key check in src/utils/password.ts'
    );
  }

  const composeDb = parseDockerComposeDbDefaults(composeRaw, ciComposeRaw);
  const expectedComposeDbPrefix = `postgresql://${composeDb.dbUser}:${composeDb.dbPassword}@localhost:${composeDb.dbPort}/${composeDb.dbName}`;
  const envExampleDbUrl = envExample.active.get('DATABASE_URL') ?? '';
  if (!envExampleDbUrl.startsWith(expectedComposeDbPrefix)) {
    errors.push(
      `.env.example: DATABASE_URL ("${envExampleDbUrl}") must default to "${expectedComposeDbPrefix}..." matching local setup guides and docker-compose.ci.yml`
    );
  }
  if (envExample.active.has('NODE_ENV')) {
    errors.push(
      '.env.example: Must omit active NODE_ENV assignment (keep "# NODE_ENV=development" commented) so host processes default to development in src/env.ts'
    );
  }
  if (!envExample.commented.has('NODE_ENV')) {
    errors.push('.env.example: Commented placeholder "# NODE_ENV=development" is missing');
  }
  if (envExample.active.get('DB_PASSWORD') !== composeDb.dbPassword) {
    errors.push(
      `.env.example: Must define active DB_PASSWORD="${composeDb.dbPassword}" so bare "docker compose up -d db" works after copying .env.example to .env`
    );
  }

  const envCi = parseEnvAssignments(envCiRaw);
  for (const requiredCiKey of [
    'DB_PASSWORD',
    'ADMIN_PASSWORD',
    'GUEST_PASSCODE',
    'GUEST_SESSION_SECRET',
    'E2E_TEST',
  ] as const) {
    if (!envCi.active.get(requiredCiKey)) {
      errors.push(`.env.ci: Must define active disposable "${requiredCiKey}" default for clean-checkout Compose runs`);
    }
  }

  // Validate hardened docker-compose.yml required-secret guards and isolated docker-compose.ci.yml overrides
  for (const requiredSecret of ['DB_PASSWORD', 'GUEST_PASSCODE', 'GUEST_SESSION_SECRET']) {
    if (!new RegExp(`\\$\\{${requiredSecret}:\\?`).test(composeRaw)) {
      errors.push(
        `docker-compose.yml: Must require explicit operator value via \${${requiredSecret}:?...}`
      );
    }
    if (new RegExp(`\\$\\{${requiredSecret}:-`).test(composeRaw)) {
      errors.push(
        `docker-compose.yml: Must not declare default fallback secret \${${requiredSecret}:-...}`
      );
    }
  }
  for (const adminAuthVar of ['ADMIN_PASSWORD', 'ADMIN_SETUP_TOKEN', 'ADMIN_SESSION_SECRET']) {
    if (
      !new RegExp(`^\\s*${adminAuthVar}:\\s*\\$\\{${adminAuthVar}:-\\}\\s*(?:#.*)?$`, 'm').test(
        composeRaw
      )
    ) {
      errors.push(
        `docker-compose.yml: Must forward ${adminAuthVar} with an empty default (\${${adminAuthVar}:-}) and no non-empty fallback value`
      );
    }
    if (new RegExp(`\\$\\{${adminAuthVar}:-[^}]+\\}`).test(composeRaw)) {
      errors.push(
        `docker-compose.yml: Must not declare non-empty default fallback secret \${${adminAuthVar}:-...}`
      );
    }
  }
  if (
    (composeRaw.match(/DATABASE_URL:\s*\$\{CONTAINER_DATABASE_URL:-/g) ?? []).length < 2 ||
    /DATABASE_URL:\s*\$\{DATABASE_URL:-/.test(composeRaw) ||
    (
      composeRaw.match(
        /POSTGRES_URL_NON_POOLING:\s*\$\{CONTAINER_POSTGRES_URL_NON_POOLING:-\}/g
      ) ?? []
    ).length < 2
  ) {
    errors.push(
      'docker-compose.yml: Must scope migration and app DATABASE_URL and POSTGRES_URL_NON_POOLING overrides via ${CONTAINER_DATABASE_URL:-...} and ${CONTAINER_POSTGRES_URL_NON_POOLING:-} so host @localhost URLs never leak into containers'
    );
  }
  if (!/^\s*NODE_ENV:\s*production\s*$/m.test(composeRaw)) {
    errors.push('docker-compose.yml: Must pin app container NODE_ENV to production');
  }
  if (!composeRaw.includes('127.0.0.1:${DB_PORT:-5432}:5432')) {
    errors.push('docker-compose.yml: Must bind PostgreSQL strictly to 127.0.0.1:${DB_PORT:-5432}:5432');
  }
  if (!/E2E_TEST:\s*\$\{E2E_TEST:-false\}/.test(composeRaw)) {
    errors.push('docker-compose.yml: Must set E2E_TEST: ${E2E_TEST:-false} by default');
  }
  if (
    !/POSTGRES_PASSWORD:\s*\$\{DB_PASSWORD:-wedding123\}/.test(ciComposeRaw) ||
    !/E2E_TEST:\s*\$\{E2E_TEST:-true\}/.test(ciComposeRaw) ||
    (ciComposeRaw.match(/DATABASE_URL:\s*\$\{CONTAINER_DATABASE_URL:-/g) ?? []).length < 2 ||
    (
      ciComposeRaw.match(
        /POSTGRES_URL_NON_POOLING:\s*\$\{CONTAINER_POSTGRES_URL_NON_POOLING:-\}/g
      ) ?? []
    ).length < 2
  ) {
    errors.push(
      'docker-compose.ci.yml: Must isolate disposable CI database credentials, ${CONTAINER_DATABASE_URL:-...} and ${CONTAINER_POSTGRES_URL_NON_POOLING:-} overrides, and E2E_TEST: ${E2E_TEST:-true}'
    );
  }
  for (const [scriptLabel, scriptRaw] of [
    ['scripts/pretest.mjs', pretestMjsRaw],
    ['scripts/test-standalone.mjs', testStandaloneRaw],
    ['scripts/test-container.mjs', testContainerRaw],
    ['playwright.config.ts', playwrightConfigRaw],
  ] as const) {
    if (!scriptRaw.includes('docker-compose.ci.yml') || !scriptRaw.includes('.env.ci')) {
      errors.push(`${scriptLabel}: Must pass "--env-file .env.ci" with isolated "docker-compose.ci.yml" override manifest`);
    }
  }
  for (const [scriptLabel, scriptRaw, expectedProject] of [
    ['scripts/test-standalone.mjs', testStandaloneRaw, 'wedding-smoke-standalone'],
    ['scripts/test-container.mjs', testContainerRaw, 'wedding-smoke-container'],
  ] as const) {
    if (!scriptRaw.includes("'-p'") || !scriptRaw.includes(expectedProject)) {
      errors.push(
        `${scriptLabel}: Must isolate Docker Compose project via "-p ${expectedProject}"`
      );
    }
  }
  if (/lsof\s+-ti:3000|kill\s+-9/.test(testContainerRaw)) {
    errors.push(
      'scripts/test-container.mjs: Must select a free loopback port instead of killing port 3000 processes'
    );
  }
  if (
    !buildExportRaw.includes('export-stage') ||
    /renameSync\s*\(\s*apiDir\s*,\s*backupDir\s*\)/.test(buildExportRaw)
  ) {
    errors.push(
      'scripts/build-export.mjs: Must stage static exports inside ".next/export-stage" instead of renaming src/app/api in place'
    );
  }
  if (
    !runtimeContractRaw.includes('.next/export-stage') ||
    /moves\s+`src\/app\/api`\s+to\s+`\.api-backup-export`/i.test(runtimeContractRaw)
  ) {
    errors.push(
      'docs/runtime-contract.md: Must document staged static exports inside ".next/export-stage" instead of moving src/app/api to .api-backup-export'
    );
  }
  if (!/NODE_ENV:\s*process\.env\.CI\s*\?\s*'production'\s*:\s*'development'/.test(playwrightConfigRaw)) {
    errors.push(
      'playwright.config.ts: Must set webServer.env.NODE_ENV to "development" locally and "production" in CI'
    );
  }
  for (const [label, rawText] of [
    ['.env.example', envExampleRaw],
    ['.env.ci', envCiRaw],
    ['.env.test', envTestRaw],
    ['docker-compose.yml', composeRaw],
    ['docker-compose.ci.yml', ciComposeRaw],
    ['scripts/test-standalone.mjs', testStandaloneRaw],
    ['scripts/test-container.mjs', testContainerRaw],
    ['README.md', readmeRaw],
    ['docs/developer-setup.md', devSetupRaw],
    ['.github/TESTING.md', testingRaw],
    ['AGENTS.md', agentsRaw],
  ] as const) {
    if (rawText.includes('scrypt:c2FsdA==:aGFzaA==')) {
      errors.push(`${label}: Must not contain invalid 4-byte placeholder hash "scrypt:c2FsdA==:aGFzaA=="`);
    }
  }

  if (/shadowDatabaseUrl\s*:.*(?:dummy_shadow|mydb_shadow)/.test(prismaConfigRaw)) {
    errors.push(
      'prisma.config.ts: shadowDatabaseUrl must not fall back to a dummy/mydb_shadow URL when POSTGRES_URL_NON_POOLING is unset'
    );
  }

  const pkg = JSON.parse(packageJsonRaw) as {
    scripts?: Record<string, string>;
    engines?: Record<string, string>;
    devEngines?: {
      runtime?: { name?: string; version?: string; onFail?: string };
      packageManager?: { name?: string; version?: string; onFail?: string };
    };
    devDependencies?: Record<string, string>;
    'lint-staged'?: Record<string, string>;
  };

  // Validate Node.js 22 LTS & npm@10.9.x toolchain parity across .nvmrc, .node-version, .npmrc, package.json, pretest.mjs, and setup/versioning docs
  validateNodeNpmToolchainParity(nvmrcRaw, nodeVersionRaw, npmrcRaw, pkg, errors, {
    readmeRaw,
    devSetupRaw,
    agentsRaw,
    versioningRaw,
  });
  if (pretestMjsRaw.includes('--legacy-peer-deps')) {
    errors.push('scripts/pretest.mjs: Must run "npm ci" without "--legacy-peer-deps" to match CI');
  }
  if (pretestMjsRaw.includes('generate-portal.ts')) {
    errors.push(
      'scripts/pretest.mjs: Must not unconditionally run "scripts/generate-portal.ts" during test preflight'
    );
  }
  if (pretestMjsRaw.includes('npm_lifecycle_event')) {
    errors.push(
      'scripts/pretest.mjs: Must not inspect "npm_lifecycle_event" or fall back to "npm run build"'
    );
  }
  if (!pretestMjsRaw.includes('TEST_DATABASE_URL')) {
    errors.push(
      'scripts/pretest.mjs: Must honor explicit "TEST_DATABASE_URL" overrides before falling back to local Docker defaults'
    );
  }
  if (!pretestMjsRaw.includes('.package-lock.json') || !pretestMjsRaw.includes('node:net')) {
    errors.push(
      'scripts/pretest.mjs: Must enforce CI-aware ".package-lock.json" alignment and TCP readiness probing ("node:net")'
    );
  }
  if (!jestSetupRaw.includes('TEST_DATABASE_URL') || !jestSetupRaw.includes('process.env.CI')) {
    errors.push(
      'jest.setup.js: Must preserve explicit DATABASE_URL when CI=true or TEST_DATABASE_URL is set'
    );
  }
  if (testingRaw.includes('--legacy-peer-deps')) {
    errors.push('.github/TESTING.md: Must not document "--legacy-peer-deps" for pretest/CI bootstrap');
  }
  if (agentsRaw.includes('--legacy-peer-deps')) {
    errors.push('AGENTS.md: Must not document "--legacy-peer-deps" for pretest/CI bootstrap');
  }
  const readmeSetupSection = extractMarkdownSection(
    readmeRaw,
    /^##\s+Setup & Installation\b/,
    /^##\s+/
  );
  if (!/\bnpm\s+ci\b/.test(readmeSetupSection) || /\bnpm\s+install\b/.test(readmeSetupSection)) {
    errors.push(
      'README.md: Installation section must prescribe "npm ci" rather than "npm install"'
    );
  }
  const devSetupInstallSection = extractMarkdownSection(
    devSetupRaw,
    /^##\s+2\.\s+Cloning the Repository & Installing Dependencies\b/,
    /^##\s+/
  );
  if (
    !/\bnpm\s+ci\b/.test(devSetupInstallSection) ||
    /\bnpm\s+install\b/.test(devSetupInstallSection)
  ) {
    errors.push(
      'docs/developer-setup.md: Cloning the Repository & Installing Dependencies section must prescribe "npm ci" rather than "npm install"'
    );
  }
  const scripts = pkg.scripts ?? {};
  const dbSeedCmd = scripts['db:seed'] ?? '';
  if (!/\bdotenv\s+-c\s+development\s+--\s+tsx\s+scripts\/seed\.ts\b/.test(dbSeedCmd)) {
    errors.push(
      `package.json: "db:seed" ("${dbSeedCmd}") must use "dotenv -c development -- tsx scripts/seed.ts"`
    );
  }

  if (!scripts['check:setup-guides']) {
    errors.push('package.json: Missing "check:setup-guides" script');
  }
  if (!scripts['check:prose']?.includes('scripts/check-doc-prose.py')) {
    errors.push('package.json: "check:prose" must invoke "python3 scripts/check-doc-prose.py"');
  }
  const lintMarkdownCmd = scripts['lint:markdown'] ?? '';
  if (
    !lintMarkdownCmd.includes('markdownlint-cli2') ||
    !lintMarkdownCmd.includes('README.md') ||
    !lintMarkdownCmd.includes('CONTRIBUTING.md') ||
    !lintMarkdownCmd.includes('SECURITY.md') ||
    !lintMarkdownCmd.includes('CODE_OF_CONDUCT.md')
  ) {
    errors.push(
      'package.json: "lint:markdown" must invoke "markdownlint-cli2" on README.md, CONTRIBUTING.md, SECURITY.md, and CODE_OF_CONDUCT.md'
    );
  }

  const qualityStepsSource = qualityStepsRaw || checkQualityRaw;
  if (!qualityStepsRaw) {
    errors.push(
      'scripts/quality/quality-steps.mjs: Missing shared pure-ESM quality profile module'
    );
  }
  if (
    !/import\s*\{[^}]*\bstaticSteps\b[^}]*\}\s*from\s*['"]\.\/quality\/quality-steps\.mjs['"]/.test(
      checkQualityRaw
    ) ||
    !/import\s*\{[^}]*\bprePushSteps\b[^}]*\}\s*from\s*['"]\.\/quality\/quality-steps\.mjs['"]/.test(
      checkQualityRaw
    ) ||
    !/export\s*\{[^}]*\bstaticSteps\b[^}]*\}/.test(checkQualityRaw) ||
    !/export\s*\{[^}]*\bprePushSteps\b[^}]*\}/.test(checkQualityRaw)
  ) {
    errors.push(
      'scripts/check-quality.ts: Must import and re-export "staticSteps" and "prePushSteps" from "./quality/quality-steps.mjs"'
    );
  }

  const checkStaticCmd = scripts['check:static'] ?? '';
  const staticStepDetails = parseStaticStepDetails(qualityStepsSource);
  const staticStepScripts = staticStepDetails.scripts;
  for (const missingName of staticStepDetails.missingScriptNames) {
    errors.push(
      `scripts/quality/quality-steps.mjs: staticSteps entry "${missingName}" must define an explicit "script" property`
    );
  }
  if (
    !checkStaticCmd.includes('scripts/check-quality.ts') ||
    !checkStaticCmd.includes('--static')
  ) {
    errors.push(
      'package.json: "check:static" must delegate to "scripts/check-quality.ts --static" so local static checks, npm run quality, and CI share one static check source'
    );
  }
  if (!staticStepScripts.includes('check:setup-guides')) {
    errors.push('scripts/check-quality.ts: staticSteps must include "npm run check:setup-guides"');
  }
  if (!staticStepScripts.includes('check:standalone')) {
    errors.push('scripts/check-quality.ts: staticSteps must include "npm run check:standalone"');
  }
  if (!staticStepScripts.includes('check:prose')) {
    errors.push('scripts/quality/quality-steps.mjs: staticSteps must include "check:prose"');
  }
  if (!staticStepScripts.includes('lint:markdown')) {
    errors.push('scripts/quality/quality-steps.mjs: staticSteps must include "lint:markdown"');
  }

  const checkPrePushCmd = scripts['check:pre-push'] ?? '';
  if (
    !checkPrePushCmd.includes('scripts/check-quality.ts') ||
    !checkPrePushCmd.includes('--pre-push')
  ) {
    errors.push(
      'package.json: "check:pre-push" must delegate to "scripts/check-quality.ts --pre-push" so .githooks/pre-push shares the unified quality profile'
    );
  }
  const prePushStepDetails = parsePrePushStepDetails(qualityStepsSource);
  const coveredPrePushScripts = new Set<string>([
    ...(prePushStepDetails.includesStaticSpread ? staticStepScripts : []),
    ...prePushStepDetails.explicitScripts,
  ]);
  if (!prePushStepDetails.defined || !checkQualityRaw.includes('\'--pre-push\'')) {
    errors.push(
      'scripts/check-quality.ts: Must export "prePushSteps" and support "--pre-push" CLI flag'
    );
  } else {
    if (!prePushStepDetails.standaloneUsesStaticOnly) {
      errors.push(
        'scripts/check-quality.ts: prePushSteps must invoke "check:standalone" with "--static-only" so pre-push runs without a prior .next build'
      );
    }
    for (const requiredPrePushScript of [
      ...staticStepScripts,
      'typecheck',
      'lint',
      'lint:unused',
      'check:audit',
    ]) {
      if (!coveredPrePushScripts.has(requiredPrePushScript)) {
        errors.push(
          `scripts/check-quality.ts: prePushSteps must include "${requiredPrePushScript}"`
        );
      }
    }
    for (const heavyScript of [
      'docs:build',
      'build-storybook',
      'build:export',
      'build',
      'test:cov',
    ]) {
      if (prePushStepDetails.explicitScripts.includes(heavyScript)) {
        errors.push(
          `scripts/check-quality.ts: prePushSteps must exclude heavy step "${heavyScript}"`
        );
      }
    }
  }

  const postinstallCmd = scripts['postinstall'] ?? '';
  if (
    !postinstallCmd.includes('scripts/pretest.mjs --record-install-state') &&
    !postinstallCmd.includes('.package-lock-hash')
  ) {
    errors.push(
      'package.json: "postinstall" must record lockfile state via "scripts/pretest.mjs --record-install-state" or ".package-lock-hash"'
    );
  }

  const pretestCmd = scripts['pretest'] ?? '';
  if (!pretestCmd.includes('scripts/pretest.mjs')) {
    errors.push('package.json: "pretest" must invoke "scripts/pretest.mjs"');
  }
  for (const [scriptName, scriptCmd] of Object.entries(scripts)) {
    if (scriptName.startsWith('test') && /\bjest\b/.test(scriptCmd)) {
      const expectedHook = `pre${scriptName}`;
      const hookCmd = scripts[expectedHook] ?? '';
      if (!/scripts\/pretest\.mjs|\bnpm\s+run\s+pretest\b/.test(hookCmd)) {
        errors.push(
          `package.json: Jest script "${scriptName}" requires lifecycle hook "${expectedHook}" invoking "scripts/pretest.mjs" or "npm run pretest"`
        );
      }
    }
  }
  const testingRunSection = extractMarkdownSection(
    testingRaw,
    /^##\s+How to Run Tests\b/,
    /^##\s+/
  );
  const prescribedTestCmdRegex = /\bnpm\s+run\s+(test:[a-zA-Z0-9:_-]+)/g;
  let prescribedMatch: RegExpExecArray | null;
  while ((prescribedMatch = prescribedTestCmdRegex.exec(testingRunSection)) !== null) {
    const testScriptName = prescribedMatch[1];
    if (!scripts[testScriptName]) {
      errors.push(`.github/TESTING.md: Prescribes missing package.json script "${testScriptName}"`);
    } else if (/\bjest\b/.test(scripts[testScriptName])) {
      const hookName = `pre${testScriptName}`;
      if (!/scripts\/pretest\.mjs|\bnpm\s+run\s+pretest\b/.test(scripts[hookName] ?? '')) {
        errors.push(
          `package.json: Missing "${hookName}" pretest hook for "${testScriptName}" prescribed in .github/TESTING.md`
        );
      }
    }
  }

  // 2. Hook, staticSteps parity, E2E runner, & check-quality.ts registration checks
  if (
    !installHooksRaw.includes('pre-commit') ||
    !installHooksRaw.includes('pre-push') ||
    !installHooksRaw.includes('0o755')
  ) {
    errors.push(
      'scripts/install-git-hooks.js: Must configure executable 0o755 permissions on both .githooks/pre-commit and .githooks/pre-push'
    );
  }
  if (
    !installHooksRaw.includes("'1'") ||
    !installHooksRaw.includes("'true'") ||
    !installHooksRaw.includes('process.exit(1)')
  ) {
    errors.push(
      'scripts/install-git-hooks.js: Must treat only "true"/"1" as CI skip flags and exit 1 on hook setup failures'
    );
  }

  if (!/\blint-staged\b/.test(preCommitRaw)) {
    errors.push('.githooks/pre-commit: Must run "npx lint-staged" on staged files');
  } else {
    if (
      !preCommitRaw.includes('--no-stash') ||
      !preCommitRaw.includes('--no-revert') ||
      !preCommitRaw.includes('--no-hide-partially-staged') ||
      !/--diff(?:=|\s*,\s*['"])["']?--staged/.test(preCommitRaw)
    ) {
      errors.push(
        '.githooks/pre-commit: Must invoke "npx lint-staged" with "--no-stash", "--no-revert", "--no-hide-partially-staged", and "--diff=--staged"'
      );
    }
    if (
      !preCommitRaw.includes('write-tree') ||
      !preCommitRaw.includes('hydrateWorktreeCaches') ||
      !preCommitRaw.includes('worktree-cache.mjs')
    ) {
      errors.push(
        '.githooks/pre-commit: Must materialize the staged Git index ("git write-tree") into an ephemeral snapshot hydrated via "scripts/quality/worktree-cache.mjs"'
      );
    }
  }
  const lintStagedConfig = pkg['lint-staged'] ?? {};
  const eslintLintStagedEntries = Object.entries(lintStagedConfig).filter(([, cmd]) =>
    /\beslint\b/.test(cmd)
  );
  const unifiedEslintCmd = lintStagedConfig[UNIFIED_ESLINT_LINT_STAGED_KEY] ?? '';
  if (!unifiedEslintCmd || eslintLintStagedEntries.length !== 1) {
    errors.push(
      `package.json: "lint-staged" must consolidate ESLint into a single "${UNIFIED_ESLINT_LINT_STAGED_KEY}" glob`
    );
  }
  const hasRequiredEslintStagedFlags = (cmd: string): boolean =>
    cmd.includes('--cache') &&
    cmd.includes('.eslintcache') &&
    cmd.includes('--cache-strategy content') &&
    cmd.includes('--no-warn-ignored') &&
    cmd.includes('--no-error-on-unmatched-pattern') &&
    cmd.includes('--fix') &&
    cmd.includes('--max-warnings=0');
  if (!hasRequiredEslintStagedFlags(unifiedEslintCmd)) {
    errors.push(
      'package.json: "lint-staged" must pass "--cache --cache-location .eslintcache --cache-strategy content --no-warn-ignored --fix --max-warnings=0"'
    );
  }
  const lintStagedValues = Object.values(lintStagedConfig);
  for (const requiredValidator of [
    'check:action-pins',
    'check:issue-templates',
    'lint:migrations',
    'check:prisma',
    'check:standalone',
    'check:links',
    'check:prose',
    'lint:markdown',
    'check:setup-guides',
    'check:runtime-eol',
    'check:runbooks',
  ]) {
    if (!lintStagedValues.some((cmd) => cmd.includes(requiredValidator))) {
      errors.push(`package.json: "lint-staged" must route staged files to "${requiredValidator}"`);
    }
  }
  const hasManifestStandaloneRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('package.json') &&
      pattern.includes('package-lock.json') &&
      cmd.includes('check:standalone') &&
      cmd.includes('--static-only')
  );
  if (!hasManifestStandaloneRouting) {
    errors.push(
      'package.json: "lint-staged" must route staged "package.json" and "package-lock.json" edits to "check:standalone -- --static-only"'
    );
  }
  const hasDevcontainerStandaloneRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('.devcontainer/**') &&
      cmd.includes('check:standalone') &&
      cmd.includes('--static-only')
  );
  if (!hasDevcontainerStandaloneRouting) {
    errors.push(
      'package.json: "lint-staged" must route staged ".devcontainer/**" edits to "check:standalone -- --static-only"'
    );
  }
  const hasPrismaSchemaRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('prisma/schema.prisma') &&
      pattern.includes('src/lib/readinessManifest.ts') &&
      cmd.includes('check:prisma') &&
      cmd.includes('--skip-generate')
  );
  if (!hasPrismaSchemaRouting) {
    errors.push(
      'package.json: "lint-staged" must route staged "prisma/schema.prisma" and "src/lib/readinessManifest.ts" edits to "check:prisma -- --skip-generate"'
    );
  }
  const hasPortalLinksRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('*.md') &&
      pattern.includes('**/*.md') &&
      pattern.includes('docs-portal/.vitepress/config.mts') &&
      cmd.includes('check:links')
  );
  if (!hasPortalLinksRouting) {
    errors.push(
      'package.json: "lint-staged" must route "{*.md,**/*.md,docs-portal/.vitepress/config.mts}" to "check:links"'
    );
  }
  const hasProseRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('README.md') &&
      pattern.includes('CONTRIBUTING.md') &&
      pattern.includes('SECURITY.md') &&
      pattern.includes('CODE_OF_CONDUCT.md') &&
      pattern.includes('docs/assets/*.svg') &&
      cmd.includes('check:prose')
  );
  if (!hasProseRouting) {
    errors.push(
      'package.json: "lint-staged" must route "{README.md,CONTRIBUTING.md,SECURITY.md,CODE_OF_CONDUCT.md,docs/assets/*.svg}" to "check:prose"'
    );
  }
  const hasMarkdownLintRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('README.md') &&
      pattern.includes('CONTRIBUTING.md') &&
      pattern.includes('SECURITY.md') &&
      pattern.includes('CODE_OF_CONDUCT.md') &&
      pattern.includes('.markdownlint-cli2.jsonc') &&
      cmd.includes('lint:markdown')
  );
  if (!hasMarkdownLintRouting) {
    errors.push(
      'package.json: "lint-staged" must route "{README.md,CONTRIBUTING.md,SECURITY.md,CODE_OF_CONDUCT.md,.markdownlint-cli2.jsonc}" to "lint:markdown"'
    );
  }
  const hasToolchainGuidesRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('.nvmrc') &&
      pattern.includes('.node-version') &&
      pattern.includes('.npmrc') &&
      cmd.includes('check:setup-guides')
  );
  if (!hasToolchainGuidesRouting) {
    errors.push(
      'package.json: "lint-staged" must route "{.nvmrc,.node-version,.npmrc}" to "check:setup-guides"'
    );
  }
  const hasRuntimeEolRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) =>
      pattern.includes('Dockerfile') &&
      pattern.includes('docker-compose.yml') &&
      pattern.includes('.nvmrc') &&
      pattern.includes('.node-version') &&
      pattern.includes('.devcontainer/Dockerfile') &&
      pattern.includes('.devcontainer/docker-compose.yml') &&
      pattern.includes('package.json') &&
      pattern.includes('scripts/check-runtime-eol.ts') &&
      cmd.includes('check:runtime-eol')
  );
  if (!hasRuntimeEolRouting) {
    errors.push(
      'package.json: "lint-staged" must route "{Dockerfile,docker-compose.yml,.nvmrc,.node-version,.devcontainer/Dockerfile,.devcontainer/docker-compose.yml,package.json,scripts/check-runtime-eol.ts}" to "check:runtime-eol"'
    );
  }
  const hasNextConfigRunbooksRouting = Object.entries(lintStagedConfig).some(
    ([pattern, cmd]) => pattern.includes('next.config.ts') && cmd.includes('check:runbooks')
  );
  if (!hasNextConfigRunbooksRouting) {
    errors.push(
      'package.json: "lint-staged" must route "next.config.ts" to "check:runbooks"'
    );
  }
  for (const [docLabel, docText] of [
    ['AGENTS.md', agentsRaw],
    ['CONTRIBUTING.md', contributingRaw],
  ] as const) {
    if (
      !docText.includes(UNIFIED_ESLINT_LINT_STAGED_KEY) ||
      !docText.includes('docs-portal/.vitepress/config.mts') ||
      !docText.includes('check:prose') ||
      !docText.includes('lint:markdown') ||
      !docText.includes('.markdownlint-cli2.jsonc') ||
      !docText.includes('.devcontainer/**') ||
      !docText.includes('check:setup-guides') ||
      !docText.includes('check:runtime-eol') ||
      !docText.includes('check:runbooks')
    ) {
      errors.push(
        `${docLabel}: Pre-commit hook documentation must cite unified "${UNIFIED_ESLINT_LINT_STAGED_KEY}" glob and expanded validator routes`
      );
    }
  }
  if (
    !scripts['docs:sync']?.includes('scripts/generate-openapi.ts') ||
    !scripts['docs:sync']?.includes('scripts/generate-docs.ts')
  ) {
    errors.push(
      'package.json: "docs:sync" must invoke "scripts/generate-openapi.ts" and "scripts/generate-docs.ts"'
    );
  }
  for (const legacyHelper of ['hasUnstagedChanges', 'pushStash', 'popStash']) {
    if (preCommitRaw.includes(legacyHelper)) {
      errors.push(`.githooks/pre-commit: Must remove legacy stash helper "${legacyHelper}"`);
    }
  }
  const preCommitScripts = parseHookScripts(preCommitRaw);
  if (preCommitScripts.length > 0) {
    errors.push(
      '.githooks/pre-commit: Must run only "npx lint-staged" without sequential workspace checks'
    );
  }

  for (const [hookLabel, hookRaw] of [
    ['.githooks/pre-commit', preCommitRaw],
    ['.githooks/pre-push', prePushRaw],
  ] as const) {
    for (const forbiddenCmd of findForbiddenHookCommands(hookRaw)) {
      errors.push(
        `${hookLabel}: Must not invoke destructive workspace command "${forbiddenCmd}"`
      );
    }
  }

  const prePushImportsSharedSteps =
    /import\s*\{[^}]*\bprePushSteps\b[^}]*\}\s*from\s*['"]\.\.\/scripts\/quality\/quality-steps\.mjs['"]/.test(
      prePushRaw
    );
  if (!prePushImportsSharedSteps) {
    errors.push(
      '.githooks/pre-push: Must import "prePushSteps" from "../scripts/quality/quality-steps.mjs" to share the unified quality profile'
    );
  }
  const inlinePrePushScripts = parseHookScripts(prePushRaw);
  const prePushScripts = Array.from(
    new Set([
      ...(prePushImportsSharedSteps ? Array.from(coveredPrePushScripts) : []),
      ...inlinePrePushScripts,
    ])
  );
  for (const heavyCommitScript of [
    'check:standalone',
    'docs:build',
    'build-storybook',
    'build:export',
    'build',
  ]) {
    if (preCommitScripts.includes(heavyCommitScript)) {
      errors.push(
        `.githooks/pre-commit: Must exclude heavy build step "${heavyCommitScript}" so local commits stay fast`
      );
    }
  }
  if (!prePushScripts.includes('type-check') && !prePushScripts.includes('typecheck')) {
    errors.push('.githooks/pre-push: Must run "type-check"');
  }
  if (!prePushScripts.includes('lint')) {
    errors.push('.githooks/pre-push: Must run "lint"');
  }
  if (!prePushScripts.includes('lint:unused')) {
    errors.push('.githooks/pre-push: Must run "lint:unused"');
  }
  if (!prePushScripts.includes('check:audit')) {
    errors.push('.githooks/pre-push: Must run "check:audit" when lockfiles change');
  }
  if (!prePushScripts.includes('check:setup-guides')) {
    errors.push('.githooks/pre-push: Must run "check:setup-guides"');
  }
  if (!/\bworktree\b/.test(prePushRaw)) {
    errors.push(
      '.githooks/pre-push: Must verify dirty pushes inside an ephemeral detached git worktree'
    );
  }
  if (
    !prePushRaw.includes("'package.json'") ||
    !prePushRaw.includes('package-lock.json') ||
    !prePushRaw.includes('docker/prisma-cli/package.json') ||
    !prePushRaw.includes('docker/prisma-cli/package-lock.json')
  ) {
    errors.push(
      '.githooks/pre-push: Must guard "check:audit" against "package.json", "package-lock.json", "docker/prisma-cli/package.json", and "docker/prisma-cli/package-lock.json"'
    );
  }
  for (const staticSubscript of staticStepScripts) {
    if (!prePushScripts.includes(staticSubscript)) {
      errors.push(`.githooks/pre-push: Must run "${staticSubscript}"`);
    }
  }
  for (const typecheckScriptName of ['typecheck', 'type-check'] as const) {
    const typecheckCmd = scripts[typecheckScriptName] ?? '';
    if (!typecheckCmd.includes('scripts/quality/run-typecheck.mjs')) {
      errors.push(
        `package.json: "${typecheckScriptName}" must invoke "scripts/quality/run-typecheck.mjs"`
      );
    }
    if (typecheckCmd.includes('utimesSync') || /\btsc\s+-b\b/.test(typecheckCmd)) {
      errors.push(
        `package.json: "${typecheckScriptName}" must not rely on "utimesSync" or timestamp-based "tsc -b"`
      );
    }
  }
  if (
    !runTypecheckRaw.includes('createIncrementalProgram') ||
    !runTypecheckRaw.includes('sha256') ||
    !runTypecheckRaw.includes('validator.ts') ||
    !runTypecheckRaw.includes('.route-manifest.json') ||
    runTypecheckRaw.includes('utimesSync')
  ) {
    errors.push(
      'scripts/quality/run-typecheck.mjs: Must run ts.createIncrementalProgram with SHA-256 file hashes and validate .next/types/validator.ts plus .next/types/.route-manifest.json without fs.utimesSync'
    );
  }
  for (const expectedTsconfig of [
    'tsconfig.build.json',
    'tsconfig.scripts.json',
    'tsconfig.e2e.json',
    'tsconfig.test.json',
    'tsconfig.json',
  ]) {
    if (!runTypecheckRaw.includes(expectedTsconfig)) {
      errors.push(
        `scripts/quality/run-typecheck.mjs: Must check TypeScript project "${expectedTsconfig}"`
      );
    }
  }

  if (
    !worktreeCacheRaw.includes('computeRouteTypesDigest') ||
    !worktreeCacheRaw.includes('shouldIsolateWorktreePrisma') ||
    !worktreeCacheRaw.includes('ensurePrismaClientReady')
  ) {
    errors.push(
      'scripts/quality/worktree-cache.mjs: Must gate .next/types hydration on computeRouteTypesDigest and isolate node_modules/.prisma via shouldIsolateWorktreePrisma / ensurePrismaClientReady'
    );
  }

  if (
    !prePushRaw.includes('--untracked-files=normal') ||
    /--untracked-files=no\b/.test(prePushRaw)
  ) {
    errors.push(
      '.githooks/pre-push: trackedFilesMatchCommit must use "--untracked-files=normal" (not "--untracked-files=no") so non-ignored untracked files force detached worktree verification'
    );
  }
  if (!prePushRaw.includes('ensurePrismaClientReady')) {
    errors.push(
      '.githooks/pre-push: Must prepare Prisma Client via "ensurePrismaClientReady" before starting parallel worker pool'
    );
  }
  const prePushPropagatesSkipGenerate = prePushImportsSharedSteps
    ? prePushRaw.includes('--skip-generate')
    : /script:\s*['"]check:prisma['"][^}]*--skip-generate/.test(prePushRaw);
  if (!prePushPropagatesSkipGenerate) {
    errors.push(
      '.githooks/pre-push: Must pass "--skip-generate" to "check:prisma" after pre-pool Prisma Client preparation'
    );
  }
  if (!checkQualityRaw.includes('ensurePrismaClientReady')) {
    errors.push(
      'scripts/check-quality.ts: Must prepare Prisma Client via "ensurePrismaClientReady" before starting parallel worker pool'
    );
  }
  if (
    !/check:prisma[\s\S]{0,160}--skip-generate|check-prisma-schema\.ts\s+--skip-generate/.test(
      qualityStepsSource
    )
  ) {
    errors.push(
      'scripts/check-quality.ts: staticSteps must pass "--skip-generate" to "scripts/check-prisma-schema.ts"'
    );
  }

  const prePushPropagatesStaticOnly = prePushImportsSharedSteps
    ? prePushRaw.includes('--static-only') && prePushStepDetails.standaloneUsesStaticOnly
    : /script:\s*['"]check:standalone['"][^}]*--static-only/.test(prePushRaw);
  if (!prePushPropagatesStaticOnly) {
    errors.push(
      '.githooks/pre-push: Must invoke "check:standalone" with "--static-only" so pre-push runs without a prior .next build'
    );
  }
  for (const heavyPushScript of ['docs:build', 'build-storybook', 'build:export', 'build']) {
    if (
      prePushScripts.includes(heavyPushScript) ||
      new RegExp(`['"]${heavyPushScript}['"]`).test(prePushRaw)
    ) {
      errors.push(
        `.githooks/pre-push: Must exclude heavy build step "${heavyPushScript}" so local pushes stay fast`
      );
    }
  }

  if (/\bupdate\s*:\s*\{\s*\}/.test(seedRaw)) {
    errors.push(
      'scripts/seed.ts: appConfig.upsert must populate update fields rather than using an empty "update: {}" object'
    );
  }

  if (!/node\s+scripts\/a11y-report\.mjs\s+--unit\b/.test(scripts['test:a11y:unit'] ?? '')) {
    errors.push(
      'package.json: "test:a11y:unit" must invoke "node scripts/a11y-report.mjs --unit"'
    );
  }
  if (!/\bplaywright\s+test\b/.test(scripts['test:e2e'] ?? '')) {
    errors.push('package.json: Missing "test:e2e" Playwright runner script');
  }
  if (!/\bplaywright\s+test\b.*--grep\s+@smoke\b/.test(scripts['test:e2e:smoke'] ?? '')) {
    errors.push('package.json: "test:e2e:smoke" must invoke "playwright test --grep @smoke"');
  }

  const runA11ySuiteBody = a11yReportRaw.split('export function runA11ySuite')[1] ?? '';
  const hasCoverageFalseUnitPass =
    a11yReportRaw.includes('\'--coverage=false\'') &&
    a11yReportRaw.includes('\'--runTestsByPath\'');
  const a11yJestIdx = runA11ySuiteBody.indexOf('runA11yUnit(');
  const a11ySeedIdx = runA11ySuiteBody.indexOf('scripts/seed.ts');
  const a11yPlaywrightIdx = runA11ySuiteBody.search(
    /['"]npx['"]\s*,\s*\[\s*['"]playwright['"]\s*,\s*['"]test['"]\s*,\s*['"]--grep['"]\s*,\s*['"]@a11y['"]\s*\]/
  );
  if (
    !hasCoverageFalseUnitPass ||
    a11yJestIdx === -1 ||
    a11ySeedIdx === -1 ||
    a11yPlaywrightIdx === -1 ||
    !(a11yJestIdx < a11ySeedIdx && a11ySeedIdx < a11yPlaywrightIdx)
  ) {
    errors.push(
      'scripts/a11y-report.mjs: runA11ySuite must reseed wedding_test via "scripts/seed.ts" after runA11yUnit and before "npx playwright test --grep @a11y"'
    );
  }

  if (
    /reuseExistingServer\s*:\s*true\b/.test(playwrightConfigRaw) ||
    /reuseExistingServer\s*:\s*!process\.env\.CI\s*[,}]/.test(playwrightConfigRaw) ||
    !playwrightConfigRaw.includes('PLAYWRIGHT_REUSE_SERVER')
  ) {
    errors.push(
      'playwright.config.ts: Must disable automatic server reuse by default and allow reuse only via explicit PLAYWRIGHT_REUSE_SERVER opt-in outside CI'
    );
  }
  if (
    !playwrightConfigRaw.includes('prisma db push') ||
    !playwrightConfigRaw.includes('scripts/seed.ts') ||
    !playwrightConfigRaw.includes('node .next/standalone/server.js') ||
    !playwrightConfigRaw.includes('TEST_CONTAINER')
  ) {
    errors.push(
      'playwright.config.ts: Must initialize and seed wedding_test before npm run dev when CI and TEST_CONTAINER are unset while preserving CI standalone execution'
    );
  }

  const staticStepsBlock =
    qualityStepsSource.match(/export\s+const\s+staticSteps\s*(?::[^=]*)?=\s*\[([\s\S]*?)\];/)?.[0] ??
    '';
  const qualityCommands = parseQualityStepCommands(`${staticStepsBlock}\n${checkQualityRaw}`);
  const setupGuidesQualityIdx = qualityCommands.findIndex((cmd) =>
    cmd.includes('check:setup-guides') || cmd.includes('verify-setup-guides.ts')
  );
  const docsBuildQualityIdx = qualityCommands.findIndex((cmd) => cmd.includes('docs:build'));
  if (setupGuidesQualityIdx === -1) {
    errors.push('scripts/check-quality.ts: Missing "check:setup-guides" step');
  } else if (docsBuildQualityIdx !== -1 && setupGuidesQualityIdx >= docsBuildQualityIdx) {
    errors.push('scripts/check-quality.ts: "check:setup-guides" must run before "npm run docs:build"');
  }
  if (!qualityCommands.includes('npm run test:cov')) {
    errors.push('scripts/check-quality.ts: Must run "npm run test:cov" to enforce global coverage thresholds');
  }

  // 3. README.md overview & docs/developer-setup.md canonical setup contract checks
  const backupDomainTables = parseBackupDomainTables(backupPersistenceRaw);
  const backupModelCount = backupDomainTables.length;
  const prismaModelCount = countPrismaModels(prismaSchemaRaw);
  const multisiteSharedTableCount = prismaModelCount - 1;
  const featureBarrelModules = discoverFeatureBarrelModules(repoRoot);
  const featureModuleCount = featureBarrelModules.length;
  const storybookMajor = parseMajorVersion(pkg.devDependencies?.storybook);

  if (backupModelCount === 0) {
    errors.push(
      'src/lib/backupPersistence.ts: Unable to derive BACKUP_DOMAIN_TABLES entries for README/SVG verification'
    );
  }
  if (prismaModelCount <= 1) {
    errors.push(
      'prisma/schema.prisma: Unable to derive Prisma model count for README multisite shared-table verification'
    );
  }
  if (featureModuleCount === 0) {
    errors.push(
      'src/features/: Unable to discover feature barrels (src/features/*/index.ts) for README/SVG verification'
    );
  }
  if (storybookMajor === null) {
    errors.push(
      'package.json: Unable to derive Storybook major version from devDependencies.storybook'
    );
  }

  if (/UNDER\s+MAINTAIN(?:AN|EN)CE/i.test(readmeRaw)) {
    errors.push('README.md: Must not contain outdated maintenance banner');
  }
  for (const capability of [
    'invitation codes',
    'event responses',
    'seating charts',
    'moderation',
    'broadcasts',
    ...(backupModelCount > 0 ? [`${backupModelCount}-model full-site backups`] : []),
  ]) {
    if (!new RegExp(capability.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(readmeRaw)) {
      errors.push(`README.md: Must list shipped capability "${capability}"`);
    }
  }
  if (backupModelCount > 0) {
    const expectedBackupTableSummary = `${backupModelCount}-model JSON/ZIP backups`;
    if (!readmeRaw.includes(expectedBackupTableSummary)) {
      errors.push(
        `README.md: Must cite "${expectedBackupTableSummary}" matching BACKUP_DOMAIN_TABLES (${backupModelCount}) in src/lib/backupPersistence.ts`
      );
    }
    const expectedBackupEntitiesSummary = `all ${backupModelCount} domain Prisma entities`;
    if (!readmeRaw.includes(expectedBackupEntitiesSummary)) {
      errors.push(
        `README.md: Must cite "${expectedBackupEntitiesSummary}" matching BACKUP_DOMAIN_TABLES (${backupModelCount}) in src/lib/backupPersistence.ts`
      );
    }
    const expectedSvgModelsLabel = `${backupModelCount} domain models, AuthLockout,`;
    if (!architectureSvgRaw.includes(expectedSvgModelsLabel)) {
      errors.push(
        `docs/assets/architecture.svg: Must label "${expectedSvgModelsLabel}" matching BACKUP_DOMAIN_TABLES (${backupModelCount}) in src/lib/backupPersistence.ts`
      );
    }
  }
  if (prismaModelCount > 1) {
    const expectedSharedTablesText = `the remaining ${multisiteSharedTableCount} tables`;
    if (!readmeRaw.includes(expectedSharedTablesText)) {
      errors.push(
        `README.md: Must cite "${expectedSharedTablesText}" matching prisma/schema.prisma models minus AppConfig (${prismaModelCount} - 1)`
      );
    }
  }
  if (featureModuleCount > 0) {
    const formattedFeatureList = featureBarrelModules.map((mod) => `\`${mod}\``).join(', ');
    const expectedAltFeatureCount = `${featureModuleCount} Feature Modules`;
    if (!readmeRaw.includes(expectedAltFeatureCount)) {
      errors.push(
        `README.md: Architecture image alt text must cite "${expectedAltFeatureCount}" matching src/features/*/index.ts`
      );
    }
    const expectedArchitectureBarrels = `${featureModuleCount} feature barrels under \`src/features/\` (${formattedFeatureList})`;
    if (!readmeRaw.includes(expectedArchitectureBarrels)) {
      errors.push(
        `README.md: Architecture section must list "${expectedArchitectureBarrels}" matching live src/features/*/index.ts barrels`
      );
    }
    const expectedProjectStructureModules = `${featureModuleCount} domain feature modules (\`src/features\`)`;
    if (!readmeRaw.includes(expectedProjectStructureModules)) {
      errors.push(
        `README.md: Project Structure must cite "${expectedProjectStructureModules}" matching live src/features/*/index.ts barrels`
      );
    }
    const expectedSvgFeatureTitle = `${featureModuleCount} Domain Feature Modules (src/features/*)`;
    if (!architectureSvgRaw.includes(expectedSvgFeatureTitle)) {
      errors.push(
        `docs/assets/architecture.svg: Must label "${expectedSvgFeatureTitle}" matching live src/features/*/index.ts barrels`
      );
    }
    for (const featureModule of featureBarrelModules) {
      const escapedModule = featureModule.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`<text\\b[^>]*>\\s*${escapedModule}\\s*</text>`).test(architectureSvgRaw)) {
        errors.push(
          `docs/assets/architecture.svg: Missing feature module pill label "${featureModule}" from src/features/${featureModule}/index.ts`
        );
      }
    }
  }
  if (storybookMajor !== null) {
    const expectedStorybookLabel = `Storybook ${storybookMajor}`;
    if (!readmeRaw.includes(expectedStorybookLabel)) {
      errors.push(
        `README.md: Must cite "${expectedStorybookLabel}" matching package.json devDependencies.storybook`
      );
    }
  }
  for (const requiredLink of ['docs/developer-setup.md', 'DEPLOYMENT.md']) {
    if (!readmeRaw.includes(requiredLink)) {
      errors.push(`README.md: Must link directly to canonical guide "${requiredLink}"`);
    }
  }

  const setupSectionMatch = readmeRaw.match(
    /^## Setup & Installation\r?\n([\s\S]*?)(?=^##\s+|(?![\s\S]))/m
  );
  const setupSectionBody = setupSectionMatch ? setupSectionMatch[1] : '';
  const visibleSetupSection = setupSectionBody.replace(/<details>[\s\S]*?<\/details>/gi, '');
  if (!/^### One-Click Cloud Deploy$/m.test(visibleSetupSection)) {
    errors.push(
      'README.md: Must include a visible "### One-Click Cloud Deploy" subsection under "## Setup & Installation" outside any <details> block'
    );
  }
  for (const [label, urlPrefix] of [
    ['Deploy to Render', 'https://render.com/deploy?repo='],
    ['Deploy with Vercel', 'https://vercel.com/new/clone?'],
  ] as const) {
    if (!visibleSetupSection.includes(label) || !visibleSetupSection.includes(urlPrefix)) {
      errors.push(
        `README.md: Must surface the "${label}" button visibly under "## Setup & Installation" outside any <details> block`
      );
    }
  }
  if (/https?:\/\/railway\.com\/new\?template=https?:\/\/github\.com\//i.test(visibleSetupSection)) {
    errors.push(
      'README.md: "Deploy on Railway" button must not link to a raw GitHub repository via "https://railway.com/new?template=https://github.com/..."'
    );
  }
  const hasGuidedRailwayLink = visibleSetupSection.includes(
    'docs/deployment/railway-render.md#railway-setup'
  );
  const hasPublishedRailwayTemplateLink =
    /https:\/\/railway\.com\/(?:template|deploy)\/[A-Za-z0-9_-]+/.test(visibleSetupSection);
  if (
    !visibleSetupSection.includes('Deploy on Railway') ||
    (!hasGuidedRailwayLink && !hasPublishedRailwayTemplateLink)
  ) {
    errors.push(
      'README.md: Must surface the "Deploy on Railway" button visibly under "## Setup & Installation" linking to "docs/deployment/railway-render.md#railway-setup" or a published Railway template'
    );
  }
  if (/DB_PASSWORD=\S+\s+docker\s+compose\s+up\s+-d(?:\s+--wait)?\s+db/.test(readmeRaw)) {
    errors.push(
      'README.md: Must prescribe bare "docker compose up -d db" without inline DB_PASSWORD prefix'
    );
  }

  const readmeHeadings = extractMarkdownHeadings(readmeRaw);
  const readmeH1Headings = readmeHeadings.filter((heading) => heading.level === 1);
  if (readmeH1Headings.length !== 1) {
    errors.push(
      `README.md: Must contain exactly one top-level "#" (h1) heading, found ${readmeH1Headings.length}`
    );
  }

  const readmeTocAnchors = extractReadmeTocAnchors(readmeRaw);
  if (readmeTocAnchors.length === 0) {
    errors.push('README.md: Missing "## Table of Contents" anchor entries');
  } else {
    const tocAnchorSet = new Set(readmeTocAnchors);
    const allHeadingSlugs = new Set(readmeHeadings.map((heading) => heading.githubSlug));
    const expectedTocHeadings = readmeHeadings.filter(
      (heading) =>
        (heading.level === 2 || heading.level === 3) && heading.githubSlug !== 'table-of-contents'
    );
    for (const heading of expectedTocHeadings) {
      if (!tocAnchorSet.has(heading.githubSlug)) {
        errors.push(
          `README.md: Table of Contents is missing entry for "${heading.rawText}" (#${heading.githubSlug})`
        );
      }
    }
    for (const anchor of readmeTocAnchors) {
      if (!allHeadingSlugs.has(anchor)) {
        errors.push(`README.md: Table of Contents links to nonexistent heading "#${anchor}"`);
      }
    }
  }

  const readmeStructurePaths = extractReadmeProjectStructurePaths(readmeRaw);
  if (readmeStructurePaths.length === 0) {
    errors.push('README.md: Missing directory entries under "## Project Structure"');
  }
  for (const relDir of readmeStructurePaths) {
    if (!fs.existsSync(path.join(repoRoot, relDir))) {
      errors.push(`README.md: Project Structure lists nonexistent path "${relDir}"`);
    }
  }
  const documentedRootDirs = new Set(
    readmeStructurePaths.map((relDir) => relDir.split('/')[0]).filter(Boolean)
  );
  for (const rootDirName of discoverTrackedRootDirectories(repoRoot)) {
    if (!documentedRootDirs.has(rootDirName)) {
      errors.push(`README.md: Project Structure is missing root directory "${rootDirName}"`);
    }
  }

  if (!devSetupRaw.includes(expectedComposeDbPrefix)) {
    errors.push(
      `docs/developer-setup.md: Must document local Docker Compose PostgreSQL URL "${expectedComposeDbPrefix}"`
    );
  }
  for (const requiredVar of [
    'ADMIN_PASSWORD',
    'DATABASE_URL',
    'DB_PASSWORD',
    'GUEST_PASSCODE',
    'GUEST_SESSION_SECRET',
    'ALLOWED_HOSTS',
  ]) {
    if (!devSetupRaw.includes(requiredVar)) {
      errors.push(`docs/developer-setup.md: Missing required environment variable "${requiredVar}"`);
    }
  }
  if (/DB_PASSWORD=\S+\s+docker\s+compose\s+up\s+-d(?:\s+--wait)?\s+db/.test(devSetupRaw)) {
    errors.push(
      'docs/developer-setup.md: Must prescribe bare "docker compose up -d db" without inline DB_PASSWORD prefix'
    );
  }
  if (!devSetupRaw.includes('scripts/generate-password-hash.mjs')) {
    errors.push('docs/developer-setup.md: Must reference "scripts/generate-password-hash.mjs"');
  }
  for (const stepNum of [1, 2, 3, 4, 5]) {
    if (!new RegExp(`\\bStep\\s+${stepNum}\\b`, 'i').test(devSetupRaw)) {
      errors.push(`docs/developer-setup.md: Must document Step ${stepNum} of SetupWizard`);
    }
  }
  if (!/Sample Data/i.test(devSetupRaw) || !/Guest List Import|CSV/i.test(devSetupRaw)) {
    errors.push(
      'docs/developer-setup.md: Must document SetupWizard sample data selection and guest list CSV import steps'
    );
  }
  if (
    !devSetupRaw.includes('isSiteInitialized') ||
    !devSetupRaw.includes('layout.tsx') ||
    !devSetupRaw.includes('proxy.ts') ||
    !devSetupRaw.includes('/guest/login')
  ) {
    errors.push(
      'docs/developer-setup.md: Must document that seeding AppConfig satisfies isSiteInitialized (src/lib/config.ts), skips SetupWizard (src/app/layout.tsx), and redirects / to /guest/login (src/proxy.ts)'
    );
  }
  for (const crossRef of ['TESTING.md', 'CONTRIBUTING.md']) {
    if (!devSetupRaw.includes(crossRef)) {
      errors.push(`docs/developer-setup.md: Must cross-reference "${crossRef}"`);
    }
  }

  // 4. CONTRIBUTING.md canonical contribution, scaffold, pre-commit & doc-sync checks
  const docTemplateName =
    parseIssueTemplateFrontmatterName(docIssueTemplateRaw) ?? 'Documentation Improvement';
  if (!contributingRaw.includes(docTemplateName)) {
    errors.push(
      `CONTRIBUTING.md: Must cite exact issue template name "${docTemplateName}" from .github/ISSUE_TEMPLATE/documentation.yml`
    );
  }
  if (/\bDocs Improvement\b/.test(contributingRaw)) {
    errors.push(
      `CONTRIBUTING.md: Contains stale issue template name "Docs Improvement" instead of "${docTemplateName}"`
    );
  }
  if (contributingRaw.includes('/app/src/')) {
    errors.push(
      'CONTRIBUTING.md: Must use repository-relative "src/utils/" instead of container path "/app/src/..."'
    );
  }
  if (/not super strict/i.test(contributingRaw) || /`npm run lint`\s+might help/i.test(contributingRaw)) {
    errors.push(
      'CONTRIBUTING.md: Must not describe npm run lint as non-strict or optional'
    );
  }
  for (const requiredRuleToken of [
    'eslint.config.mjs',
    'no-restricted-imports',
    'no-require-imports',
    'no-unused-imports',
    'npm run scaffold',
    '.githooks/pre-commit',
    '.githooks/pre-push',
    'lint-staged',
    'src/utils/',
    'developer-setup.md',
    'TESTING.md',
  ]) {
    if (!contributingRaw.includes(requiredRuleToken)) {
      errors.push(`CONTRIBUTING.md: Missing required contributor reference "${requiredRuleToken}"`);
    }
  }
  const contributingCommitSection =
    contributingRaw.split('7. **Commit Your Changes:**')[1]?.split('8. **Push to Your Fork:**')[0] ??
    contributingRaw;
  if (
    !contributingCommitSection.includes('.githooks/pre-commit') ||
    !contributingCommitSection.includes('lint-staged')
  ) {
    errors.push(
      'CONTRIBUTING.md: Commit Your Changes section must document ".githooks/pre-commit" running "npx lint-staged"'
    );
  }
  if (
    !contributingCommitSection.includes('write-tree') ||
    !contributingCommitSection.includes('worktree-cache.mjs') ||
    !contributingCommitSection.includes('package-lock.json')
  ) {
    errors.push(
      'CONTRIBUTING.md: Commit Your Changes section must document ephemeral staged snapshot ("git write-tree" / "scripts/quality/worktree-cache.mjs") and manifest routing ("package-lock.json")'
    );
  }
  if (/\bgit\s+stash\b/i.test(contributingCommitSection)) {
    errors.push(
      'CONTRIBUTING.md: Commit Your Changes section must not prescribe or document "git stash"'
    );
  }
  if (/\bsequential\s+workspace\s+checks\b/i.test(contributingCommitSection)) {
    errors.push(
      'CONTRIBUTING.md: Commit Your Changes section must not claim sequential workspace checks run during pre-commit'
    );
  }

  const contributingPushSection =
    contributingRaw.split('8. **Push to Your Fork:**')[1]?.split('9. **Open a Pull Request (PR):**')[0] ??
    contributingRaw;
  if (!contributingPushSection.includes('.githooks/pre-push')) {
    errors.push(
      'CONTRIBUTING.md: Push to Your Fork section must document ".githooks/pre-push"'
    );
  }
  if (
    !contributingPushSection.includes('--untracked-files=normal') ||
    !contributingPushSection.includes('.route-manifest.json') ||
    !contributingPushSection.includes('node_modules/.prisma')
  ) {
    errors.push(
      'CONTRIBUTING.md: Push to Your Fork section must document "--untracked-files=normal", ".route-manifest.json" route-digest hydration, and "node_modules/.prisma" schema isolation'
    );
  }
  if (
    !contributingPushSection.includes('check:pre-push') &&
    !contributingPushSection.includes('scripts/check-quality.ts')
  ) {
    errors.push(
      'CONTRIBUTING.md: Push to Your Fork section must reference shared pre-push profile ("npm run check:pre-push" / "scripts/check-quality.ts")'
    );
  }

  const defaultDocFiles = parseDefaultDocFiles(verifyDocSyncRaw);
  if (defaultDocFiles.length === 0) {
    errors.push('scripts/verify-doc-sync.ts: DEFAULT_DOC_FILES must not be empty');
  }
  const contributingDocSyncLines = extractDocSyncBulletLines(contributingRaw);
  if (!contributingDocSyncLines.includes('docs:sync')) {
    errors.push(
      'CONTRIBUTING.md: "npm run check:doc-sync" documentation must also reference "npm run docs:sync"'
    );
  }
  for (const docFile of defaultDocFiles) {
    if (!contributingDocSyncLines.includes(docFile)) {
      errors.push(
        `CONTRIBUTING.md: "npm run check:doc-sync" documentation is missing DEFAULT_DOC_FILES entry "${docFile}"`
      );
    }
  }

  // 5. .github/TESTING.md canonical test, Playwright E2E, a11y, & smoke-test contract checks
  if (
    !testingRaw.includes('PLAYWRIGHT_REUSE_SERVER') ||
    !testingRaw.includes('wedding_test') ||
    !testingRaw.includes('GUEST_SESSION_SECRET')
  ) {
    errors.push(
      '.github/TESTING.md: Must document PLAYWRIGHT_REUSE_SERVER opt-in, wedding_test isolation, and GUEST_SESSION_SECRET alignment for Playwright E2E workflows'
    );
  }
  const testingA11ySection = extractMarkdownSection(
    testingRaw,
    /^-\s+\*\*Accessibility \(A11y\) Audits:\*\*/,
    /^-\s+\*\*/
  );
  if (/\bdb:seed\b[\s\S]*\btest:a11y\b/.test(testingA11ySection)) {
    errors.push(
      '.github/TESTING.md: Accessibility section must not prescribe running "db:seed" before "test:a11y" (integration teardowns wipe AppConfig)'
    );
  }
  if (!testingRaw.includes('scripts/seed.ts') || !testingRaw.includes('SetupWizard')) {
    errors.push(
      '.github/TESTING.md: Accessibility section must document post-Jest reseeding via "scripts/seed.ts" to skip SetupWizard'
    );
  }

  const envTest = parseEnvAssignments(envTestRaw);
  const envTestGuestPasscode = envTest.active.get('GUEST_PASSCODE');
  const envTestSessionSecret = envTest.active.get('GUEST_SESSION_SECRET');

  for (const [docLabel, content] of [
    ['.github/TESTING.md', testingRaw],
    ['AGENTS.md', agentsRaw],
  ] as const) {
    if (!content.includes('.githooks/pre-commit') || !content.includes('.githooks/pre-push')) {
      errors.push(
        `${docLabel}: Must reference both ".githooks/pre-commit" and ".githooks/pre-push"`
      );
    }
    if (
      /(?:delet(?:es|ing)|wip(?:es|ing))\s+local\s+Docker\s+Compose\s+PostgreSQL\s+volumes\s*\(`db_data`\)/i.test(
        content
      )
    ) {
      errors.push(
        `${docLabel}: Stale warning claiming smoke scripts delete/wipe local Docker Compose PostgreSQL volumes ("db_data")`
      );
    }
  }

  if (envTestGuestPasscode && !testingRaw.includes(envTestGuestPasscode)) {
    errors.push(
      `.github/TESTING.md: Must report .env.test GUEST_PASSCODE value "${envTestGuestPasscode}"`
    );
  }
  if (envTestSessionSecret && !testingRaw.includes(envTestSessionSecret)) {
    errors.push(
      `.github/TESTING.md: Must report .env.test GUEST_SESSION_SECRET value "${envTestSessionSecret}"`
    );
  }
  if (/\.env\.test[^\n]*wedding2026/i.test(testingRaw)) {
    errors.push('.github/TESTING.md: Stale claim that .env.test sets GUEST_PASSCODE to wedding2026');
  }
  if (
    /\.env\.test[^\n]*align[^\n]*GUEST_PASSCODE\s*\(`playwright-e2e-guest-passcode`\)/i.test(
      testingRaw
    )
  ) {
    errors.push(
      '.github/TESTING.md: Stale claim that .env.test aligns on GUEST_PASSCODE "playwright-e2e-guest-passcode"'
    );
  }
  for (const pretestToken of [
    'jest-a11y-violations.json',
    '.package-lock.json',
    '.package-lock-hash',
    'TEST_DATABASE_URL',
    'test:cov',
  ]) {
    if (!testingRaw.includes(pretestToken)) {
      errors.push(
        `.github/TESTING.md: Missing scripts/pretest.mjs or coverage workflow reference "${pretestToken}"`
      );
    }
  }
  if (
    !testingRaw.includes('test-standalone.mjs') ||
    !testingRaw.includes('test-container.mjs') ||
    !testingRaw.includes('.env.ci') ||
    !testingRaw.includes('wedding-smoke-standalone') ||
    !testingRaw.includes('wedding-smoke-container') ||
    !/docker compose(?:\s+(?:-p|--env-file|-f)\s+\S+)*\s+down\s+-v/.test(testingRaw) ||
    !testingRaw.includes('npm run build')
  ) {
    errors.push(
      '.github/TESTING.md: Must document that scripts/test-standalone.mjs requires "npm run build" and joins scripts/test-container.mjs (.env.ci) in isolating Compose projects (-p wedding-smoke-standalone / -p wedding-smoke-container) before "docker compose ... down -v"'
    );
  }
  if (
    !testingRaw.includes('smoke-runner.mjs') ||
    !testingRaw.includes('Guest Sign-In | Wedding Website') ||
    !testingRaw.includes('143') ||
    !agentsRaw.includes('smoke-runner.mjs') ||
    !runtimeContractRaw.includes('readinessManifest.ts')
  ) {
    errors.push(
      'Setup guides (.github/TESTING.md, AGENTS.md, docs/runtime-contract.md): Must document shared scripts/smoke-runner.mjs authenticated SIGTERM exit-143 draining, unauthenticated "/guest/login" ("Guest Sign-In | Wedding Website") redaction, and src/lib/readinessManifest.ts readiness parity'
    );
  }

  // 6. AGENTS.md concise workflow & TypeScript configuration split checks
  const tsconfig = JSON.parse(tsconfigRaw) as {
    compilerOptions?: { incremental?: boolean; tsBuildInfoFile?: string };
    exclude?: string[];
  };
  const tsconfigExcludes = tsconfig.exclude ?? [];
  const tsconfigBuild = JSON.parse(tsconfigBuildRaw) as {
    compilerOptions?: { incremental?: boolean; tsBuildInfoFile?: string };
    exclude?: string[];
  };
  const tsconfigScripts = JSON.parse(tsconfigScriptsRaw) as {
    compilerOptions?: { incremental?: boolean; tsBuildInfoFile?: string };
  };
  const tsconfigE2e = JSON.parse(tsconfigE2eRaw) as {
    compilerOptions?: { incremental?: boolean; tsBuildInfoFile?: string };
  };
  const tsconfigTest = JSON.parse(tsconfigTestRaw) as {
    compilerOptions?: { incremental?: boolean; tsBuildInfoFile?: string };
  };
  const tsconfigBuildExcludes = tsconfigBuild.exclude ?? [];
  if (
    tsconfigBuild.compilerOptions?.incremental !== true ||
    tsconfigBuild.compilerOptions?.tsBuildInfoFile !== './tsconfig.build.tsbuildinfo'
  ) {
    errors.push(
      'tsconfig.build.json: Must enable "incremental": true with "tsBuildInfoFile": "./tsconfig.build.tsbuildinfo"'
    );
  }
  const resolvedBuildInfoPaths = new Set<string>();
  for (const [tsLabel, parsedTs, defaultBuildInfo] of [
    ['tsconfig.json', tsconfig, './tsconfig.tsbuildinfo'],
    ['tsconfig.build.json', tsconfigBuild, './tsconfig.build.tsbuildinfo'],
    ['tsconfig.scripts.json', tsconfigScripts, './tsconfig.scripts.tsbuildinfo'],
    ['tsconfig.e2e.json', tsconfigE2e, './tsconfig.e2e.tsbuildinfo'],
    ['tsconfig.test.json', tsconfigTest, './tsconfig.test.tsbuildinfo'],
  ] as const) {
    if (parsedTs.compilerOptions?.incremental !== true) {
      errors.push(`${tsLabel}: Must keep "incremental": true enabled`);
    }
    const buildInfoPath =
      parsedTs.compilerOptions?.tsBuildInfoFile ??
      (tsLabel === 'tsconfig.json' ? defaultBuildInfo : '');
    if (!buildInfoPath) {
      errors.push(`${tsLabel}: Must declare a distinct "tsBuildInfoFile" path`);
    } else if (resolvedBuildInfoPaths.has(buildInfoPath)) {
      errors.push(
        `${tsLabel}: Duplicate "tsBuildInfoFile" ("${buildInfoPath}") across tsconfig*.json projects`
      );
    } else {
      resolvedBuildInfoPaths.add(buildInfoPath);
    }
  }
  const agentsTsSection = extractMarkdownSection(
    agentsRaw,
    /^##\s+3\.\s+TypeScript Configuration Split\b/,
    /^##\s+/
  );
  if (
    !agentsTsSection.includes('scripts/quality/run-typecheck.mjs') ||
    !agentsTsSection.includes('.route-manifest.json') ||
    /\btsc\s+-b\s+--noEmit\b/.test(agentsTsSection)
  ) {
    errors.push(
      'AGENTS.md: TypeScript Configuration Split section must document content-hashed "scripts/quality/run-typecheck.mjs" and ".route-manifest.json" (not stale "tsc -b --noEmit")'
    );
  }
  if (
    !agentsTsSection.includes('tsconfig.build.tsbuildinfo') ||
    agentsTsSection.includes('incremental: false')
  ) {
    errors.push(
      'AGENTS.md: TypeScript Configuration Split section must document incremental tsconfig.build.json ("./tsconfig.build.tsbuildinfo")'
    );
  }
  for (const excludePattern of tsconfigExcludes) {
    if (!agentsTsSection.includes(`\`${excludePattern}\``)) {
      errors.push(
        `AGENTS.md: Missing tsconfig.json exclude entry "${excludePattern}" in TypeScript Configuration Split section`
      );
    }
  }
  for (const excludePattern of tsconfigBuildExcludes) {
    if (!agentsTsSection.includes(`\`${excludePattern}\``)) {
      errors.push(
        `AGENTS.md: Missing tsconfig.build.json exclude entry "${excludePattern}" in TypeScript Configuration Split section`
      );
    }
  }

  const testingPretestSection = extractMarkdownSection(
    testingRaw,
    /^###\s+Pretest Lifecycle\b/,
    /^##\s+/
  );
  if (
    testingPretestSection.includes('npx tsx scripts/generate-portal.ts') ||
    testingPretestSection.includes('npm_lifecycle_event')
  ) {
    errors.push(
      '.github/TESTING.md: Pretest Lifecycle section must not claim scripts/pretest.mjs runs "npx tsx scripts/generate-portal.ts" or inspects "npm_lifecycle_event"'
    );
  }

  const agentsQualitySection = extractMarkdownSection(
    agentsRaw,
    /^##\s+4\.\s+Verification & Quality Gates\b/,
    /^##\s+/
  );
  if (
    !agentsQualitySection.includes('npm run check:static') ||
    !agentsQualitySection.includes('npm run quality') ||
    !agentsQualitySection.includes('scripts/check-quality.ts')
  ) {
    errors.push(
      'AGENTS.md: Verification & Quality Gates section must prescribe "npm run check:static" and "npm run quality" delegating to "scripts/check-quality.ts"'
    );
  }
  if (
    !agentsQualitySection.includes('write-tree') ||
    !agentsQualitySection.includes('worktree-cache.mjs')
  ) {
    errors.push(
      'AGENTS.md: Verification & Quality Gates section must document ".githooks/pre-commit" ephemeral staged snapshot ("git write-tree" / "scripts/quality/worktree-cache.mjs")'
    );
  }
  for (const agentsCrossRef of [
    'e2e/helpers/auth.ts',
    'docs/developer-setup.md',
    '.github/TESTING.md',
    'CONTRIBUTING.md',
  ]) {
    if (!agentsRaw.includes(agentsCrossRef)) {
      errors.push(`AGENTS.md: Missing canonical cross-reference "${agentsCrossRef}"`);
    }
  }

  // 8. Showcase navigation, /project-info accuracy, build:export quality summary, & demo runtime guide checks
  verifyShowcasePortalLinks(vitepressConfigRaw, portalIndexRaw, errors);
  verifyShowcaseReturnLinksAndProjectInfo(
    basePathRaw,
    demoToolbarRaw,
    projectInfoRaw,
    pkg,
    deploymentRaw,
    errors
  );
  verifyContributingQualityAndDemoGuides(
    repoRoot,
    checkQualityRaw,
    contributingRaw,
    readmeRaw,
    devSetupRaw,
    agentsRaw,
    errors
  );

  return errors;
}

const REQUIRED_SHOWCASE_ROUTES = ['/', '/api/', '/storybook/'] as const;

const REQUIRED_DEMO_RUNTIME_GUIDE_MODULES = [
  'src/components/layout/RootLayoutClient.tsx',
  'src/lib/staticDemo/store.ts',
  'src/lib/staticDemo/runtime.ts',
  'src/lib/sampleData/builder.ts',
  'src/features/registry/components/SimulatedCardCheckout.tsx',
  'src/app/admin/setup/page.tsx',
] as const;

function getObjectLiteralStringProps(obj: ts.ObjectLiteralExpression): Map<string, string> {
  const map = new Map<string, string>();
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = getTsPropertyKeyName(prop.name);
    if (!key) continue;
    if (
      ts.isStringLiteral(prop.initializer) ||
      ts.isNoSubstitutionTemplateLiteral(prop.initializer)
    ) {
      map.set(key, prop.initializer.text);
    }
  }
  return map;
}

function verifyShowcasePortalLinks(
  vitepressConfigRaw: string,
  portalIndexRaw: string,
  errors: string[]
): void {
  if (
    !vitepressConfigRaw.includes('ignoreDeadLinks') ||
    !/\\\/demo/.test(vitepressConfigRaw) ||
    !/\\\/storybook/.test(vitepressConfigRaw)
  ) {
    errors.push(
      'docs-portal/.vitepress/config.mts: Must preserve ignoreDeadLinks rules for /demo and /storybook'
    );
  }

  const configSf = parseTsSourceFile('docs-portal/.vitepress/config.mts', vitepressConfigRaw, true);

  const navItems: Array<Map<string, string>> = [];
  function visitConfig(node: ts.Node): void {
    if (
      ts.isPropertyAssignment(node) &&
      ((ts.isIdentifier(node.name) && node.name.text === 'nav') ||
        (ts.isStringLiteral(node.name) && node.name.text === 'nav')) &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const el of node.initializer.elements) {
        if (ts.isObjectLiteralExpression(el)) {
          navItems.push(getObjectLiteralStringProps(el));
        }
      }
    }
    ts.forEachChild(node, visitConfig);
  }
  visitConfig(configSf);

  const demoNav = navItems.find((item) => item.get('link') === '/demo/');
  if (!demoNav || demoNav.get('target') !== '_self') {
    errors.push(
      'docs-portal/.vitepress/config.mts: Nav link "/demo/" must retain target: \'_self\''
    );
  }

  const storybookNav = navItems.find((item) => item.get('link') === '/storybook/');
  if (
    !storybookNav ||
    storybookNav.get('target') !== '_blank' ||
    !/\bnoopener\b/.test(storybookNav.get('rel') ?? '') ||
    !/\bnoreferrer\b/.test(storybookNav.get('rel') ?? '')
  ) {
    errors.push(
      'docs-portal/.vitepress/config.mts: Nav link "/storybook/" must open in a new tab with target: \'_blank\' and rel: \'noopener noreferrer\''
    );
  }

  const storybookBlocks = portalIndexRaw.match(
    /-\s+(?:theme|title):[\s\S]*?link:\s*\/storybook\/[\s\S]*?(?=\n\s*-\s+(?:theme|title):|\nfeatures:|\n---)/g
  );
  if (!storybookBlocks || storybookBlocks.length < 1) {
    errors.push(
      'docs-portal/index.md: Must define "/storybook/" feature card entry'
    );
  } else {
    for (const block of storybookBlocks) {
      if (
        !/\btarget:\s*['"]?_blank['"]?\b/.test(block) ||
        !/\brel:\s*['"]?noopener\s+noreferrer['"]?\b/.test(block)
      ) {
        errors.push(
          'docs-portal/index.md: Every "/storybook/" action and feature card must set target: _blank and rel: noopener noreferrer'
        );
        break;
      }
    }
  }

  const demoBlocks = portalIndexRaw.match(
    /-\s+(?:theme|title):[\s\S]*?link:\s*\/demo\/[\s\S]*?(?=\n\s*-\s+(?:theme|title):|\nfeatures:|\n---)/g
  );
  if (!demoBlocks || demoBlocks.some((b) => !/\btarget:\s*['"]?_self['"]?\b/.test(b))) {
    errors.push('docs-portal/index.md: "/demo/" links must retain target: _self');
  }
}

function collectResolvedShowcaseRoutes(sf: ts.SourceFile): Set<string> {
  const routes = new Set<string>();
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'resolveShowcasePath' &&
      node.arguments.length >= 1
    ) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteral(firstArg) || ts.isNoSubstitutionTemplateLiteral(firstArg)) {
        routes.add(firstArg.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return routes;
}

function isInsideCollapsedGuard(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      ts.isPrefixUnaryExpression(current.left) &&
      current.left.operator === ts.SyntaxKind.ExclamationToken &&
      ts.isIdentifier(current.left.operand) &&
      current.left.operand.text === 'isToolbarCollapsed' &&
      node.pos >= current.right.pos &&
      node.end <= current.right.end
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function verifyShowcaseReturnLinksAndProjectInfo(
  basePathRaw: string,
  demoToolbarRaw: string,
  projectInfoRaw: string,
  pkg: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  },
  deploymentRaw: string,
  errors: string[]
): void {
  if (
    !/export\s+function\s+resolveShowcasePath\b/.test(basePathRaw) ||
    !basePathRaw.includes('NEXT_PUBLIC_BASE_PATH')
  ) {
    errors.push(
      'src/lib/basePath.ts: Must export resolveShowcasePath deriving sibling showcase URLs from NEXT_PUBLIC_BASE_PATH'
    );
  }

  const toolbarSf = parseTsSourceFile('src/components/demo/DemoToolbar.tsx', demoToolbarRaw, true);
  if (!/if\s*\(\s*!demo\?\.isDemoMode\s*\)\s*\{\s*return\s+null;/.test(demoToolbarRaw)) {
    errors.push(
      'src/components/demo/DemoToolbar.tsx: Must gate toolbar rendering on demo?.isDemoMode'
    );
  }

  const toolbarRoutes = collectResolvedShowcaseRoutes(toolbarSf);
  for (const route of REQUIRED_SHOWCASE_ROUTES) {
    if (!toolbarRoutes.has(route)) {
      errors.push(
        `src/components/demo/DemoToolbar.tsx: Must resolve subpath-safe showcase route "${route}" via resolveShowcasePath`
      );
    }
  }

  const persistentTestIds = new Set<string>();
  function visitToolbarJsx(node: ts.Node): void {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      let testId: string | null = null;
      let hasBypass = false;
      for (const attr of node.attributes.properties) {
        if (!ts.isJsxAttribute(attr) || !attr.initializer || !ts.isStringLiteral(attr.initializer)) {
          continue;
        }
        const attrName = attr.name.getText(toolbarSf);
        if (attrName === 'data-testid') {
          testId = attr.initializer.text;
        }
        if (attrName === 'data-static-demo-bypass' && attr.initializer.text === 'true') {
          hasBypass = true;
        }
      }
      if (
        testId &&
        ['demo-link-docs', 'demo-link-api', 'demo-link-storybook'].includes(testId) &&
        hasBypass &&
        !isInsideCollapsedGuard(node)
      ) {
        persistentTestIds.add(testId);
      }
    }
    ts.forEachChild(node, visitToolbarJsx);
  }
  visitToolbarJsx(toolbarSf);

  for (const requiredTestId of ['demo-link-docs', 'demo-link-api', 'demo-link-storybook']) {
    if (!persistentTestIds.has(requiredTestId)) {
      errors.push(
        `src/components/demo/DemoToolbar.tsx: Showcase link "${requiredTestId}" must render in both expanded and collapsed states with data-static-demo-bypass="true"`
      );
    }
  }

  // Verify ProjectInfoClient.tsx claims & demo-only showcase links
  const allInstalledPackages = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
  ]);
  if (!allInstalledPackages.has('fuse.js') && /\bfuse\.js\b/i.test(projectInfoRaw)) {
    errors.push(
      'src/app/project-info/ProjectInfoClient.tsx: Must not claim unshipped "Fuse.js" library absent from package.json'
    );
  }
  if (/\bnetlify\b/i.test(projectInfoRaw)) {
    errors.push(
      'src/app/project-info/ProjectInfoClient.tsx: Must not claim unsupported "Netlify" hosting absent from DEPLOYMENT.md Support Tier Matrix'
    );
  }
  const supportMatrixSection = extractMarkdownSection(
    deploymentRaw,
    /^##\s+Support Tier Matrix\b/,
    /^##\s+/
  );
  for (const supportedHost of [
    'Docker / VPS',
    'Google Cloud Run',
    'Vercel',
    'Railway & Render',
  ]) {
    if (supportMatrixSection.includes(supportedHost)) {
      const normalizedProjectInfo = projectInfoRaw.replace(/&amp;/g, '&');
      if (!normalizedProjectInfo.includes(supportedHost)) {
        errors.push(
          `src/app/project-info/ProjectInfoClient.tsx: Must list supported hosting target "${supportedHost}" from DEPLOYMENT.md Support Tier Matrix`
        );
      }
    }
  }
  if (/\bnpm\s+install\b/.test(projectInfoRaw) || !/\bnpm\s+ci\b/.test(projectInfoRaw)) {
    errors.push(
      'src/app/project-info/ProjectInfoClient.tsx: Must prescribe "npm ci" rather than "npm install"'
    );
  }
  if (
    !projectInfoRaw.includes('/blob/main/CONTRIBUTING.md') ||
    projectInfoRaw.includes('.github/CONTRIBUTING.md')
  ) {
    errors.push(
      'src/app/project-info/ProjectInfoClient.tsx: Must link CONTRIBUTING.md to root "CONTRIBUTING.md"'
    );
  }

  const projectInfoSf = parseTsSourceFile(
    'src/app/project-info/ProjectInfoClient.tsx',
    projectInfoRaw,
    true
  );
  const projectInfoRoutes = collectResolvedShowcaseRoutes(projectInfoSf);
  for (const route of REQUIRED_SHOWCASE_ROUTES) {
    if (!projectInfoRoutes.has(route)) {
      errors.push(
        `src/app/project-info/ProjectInfoClient.tsx: Must resolve subpath-safe showcase route "${route}" via resolveShowcasePath`
      );
    }
  }
  if (
    !projectInfoRaw.includes('useOptionalDemo') ||
    !/isDemoMode\s*&&/.test(projectInfoRaw)
  ) {
    errors.push(
      'src/app/project-info/ProjectInfoClient.tsx: Must gate showcase navigation links on useOptionalDemo()?.isDemoMode'
    );
  }
}

function verifyContributingQualityAndDemoGuides(
  repoRoot: string,
  checkQualityRaw: string,
  contributingRaw: string,
  readmeRaw: string,
  devSetupRaw: string,
  agentsRaw: string,
  errors: string[]
): void {
  if (checkQualityRaw.includes('npm run build:export')) {
    const qualitySectionMatch = contributingRaw.match(
      /-\s+\*\*Run All Quality Checks:\*\*[\s\S]*?(?=\n\s*-\s+\*\*Targeted Quality)/
    );
    const qualitySummary = qualitySectionMatch ? qualitySectionMatch[0] : '';
    if (!qualitySummary.includes('npm run build:export')) {
      errors.push(
        'CONTRIBUTING.md: "Run All Quality Checks" (npm run quality) summary must include "npm run build:export"'
      );
    }
  }

  // Canonical owner for interactive demo setup & runtime guide modules: docs/developer-setup.md
  if (!devSetupRaw.includes('npm run build:export')) {
    errors.push('docs/developer-setup.md: Must document static showcase export command "npm run build:export"');
  }
  if (!devSetupRaw.includes('wedding_static_demo_v2')) {
    errors.push(
      'docs/developer-setup.md: Must document persistent demo storage key "wedding_static_demo_v2"'
    );
  }
  for (const demoModulePath of REQUIRED_DEMO_RUNTIME_GUIDE_MODULES) {
    if (!devSetupRaw.includes(demoModulePath)) {
      errors.push(
        `docs/developer-setup.md: Missing interactive demo runtime module documentation for "${demoModulePath}"`
      );
    }
  }

  // Summary guides (README.md, AGENTS.md) must cite build:export and cross-link to docs/developer-setup.md
  // via rewriteMarkdownLinks without duplicating the full 6-module demo runtime inventory.
  for (const [docLabel, docText] of [
    ['README.md', readmeRaw],
    ['AGENTS.md', agentsRaw],
  ] as const) {
    if (!docText.includes('npm run build:export')) {
      errors.push(`${docLabel}: Must document static showcase export command "npm run build:export"`);
    }
    if (!hasPortalCrossLink(docText, docLabel, 'docs/developer-setup.md', repoRoot)) {
      errors.push(
        `${docLabel}: Must cross-link to canonical demo setup guide "docs/developer-setup.md" (verified via rewriteMarkdownLinks -> /development/developer-setup)`
      );
    }
    if (REQUIRED_DEMO_RUNTIME_GUIDE_MODULES.every((modPath) => docText.includes(modPath))) {
      errors.push(
        `${docLabel}: Duplicates full interactive demo runtime module inventory owned canonically by "docs/developer-setup.md"; keep a concise summary and cross-link instead`
      );
    }
  }
}

function main(): void {
  const cliArgs = process.argv.slice(2);
  const unknownFlags = cliArgs.filter((arg) => arg.startsWith('-'));
  if (unknownFlags.length > 0) {
    console.error(
      `❌ Unknown option(s) passed to verify-setup-guides.ts: ${unknownFlags.join(', ')}`
    );
    process.exit(1);
  }

  const errors = verifySetupGuides(
    process.cwd(),
    cliArgs.length > 0 ? cliArgs : undefined
  );
  if (errors.length > 0) {
    console.error('❌ Setup, contributor, and testing guide contract verification failed:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log('✅ All setup, contributor, and testing guides match live repository contracts.');
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  (path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
    process.argv[1].endsWith('verify-setup-guides.ts') ||
    process.argv[1].endsWith('verify-setup-guides.js'));

if (isDirectExecution) {
  main();
}
