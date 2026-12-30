import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import {
  createGitHooksTestRepo,
  type GitHooksTestRepo,
  PACKAGE_JSON_PATH,
  PRE_COMMIT_PATH,
  REPO_ROOT,
  TSX_CLI_PATH,
} from '@/testing/gitHooksTestHarness';

describe('.githooks/pre-commit unified ESLint globs and CRLF auto-fix', () => {
  let repo: GitHooksTestRepo;

  beforeEach(() => {
    repo = createGitHooksTestRepo();
  });

  afterEach(() => {
    repo.cleanup();
  });

  it('runs ESLint once across root, nested, .storybook, and .githooks globs while preserving all .eslintcache entries, blocks deleted migrations/workflows and drifted configs/anchors, and merges CRLF auto-fixes cleanly', () => {
    const { tempDir, runHook } = repo;
    const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf-8')) as {
      packageManager?: string;
      engines?: Record<string, string>;
      devEngines?: Record<string, unknown>;
      devDependencies?: Record<string, string>;
      'lint-staged'?: Record<string, string>;
    };

    const eslintCounterLog = path.join(tempDir, '.eslint-invocations.log');
    const escapedCounterLog = eslintCounterLog.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

    const repoPkg = {
      name: 'temp-hardened-precommit',
      private: true,
      packageManager: pkg.packageManager,
      engines: pkg.engines,
      devEngines: pkg.devEngines,
      devDependencies: {
        '@types/node': pkg.devDependencies?.['@types/node'] ?? '^22.0.0',
      },
      scripts: {
        'check:action-pins': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-action-pins.ts')}`,
        'check:issue-templates': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-issue-templates.ts')}`,
        'lint:migrations': `${process.execPath} --experimental-strip-types ${path.join(REPO_ROOT, 'scripts', 'verify-migration-compatibility.ts')}`,
        'check:prisma': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-prisma-schema.ts')}`,
        'check:links': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-doc-links.ts')}`,
        'check:setup-guides': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-setup-guides.ts')}`,
        'check:runtime-eol': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'check-runtime-eol.ts')}`,
        'check:runbooks': `${process.execPath} ${TSX_CLI_PATH} ${path.join(REPO_ROOT, 'scripts', 'verify-deployment-runbooks.ts')}`,
      },
      'lint-staged': pkg['lint-staged'],
    };

    fs.writeFileSync(path.join(tempDir, '.gitattributes'), '* text=auto\n');
    fs.writeFileSync(path.join(tempDir, '.nvmrc'), '22\n');
    fs.writeFileSync(path.join(tempDir, '.node-version'), '22\n');
    fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=false\n');
    fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify(repoPkg, null, 2) + '\n');
    fs.copyFileSync(path.join(REPO_ROOT, 'next.config.ts'), path.join(tempDir, 'next.config.ts'));
    const baseEslintConfig = fs.readFileSync(path.join(REPO_ROOT, 'eslint.config.mjs'), 'utf-8');
    fs.writeFileSync(
      path.join(tempDir, 'eslint.config.mjs'),
      `import fs from 'fs';\n${baseEslintConfig}\nfs.appendFileSync('${escapedCounterLog}', 'run\\n');\n`
    );
    fs.cpSync(path.join(REPO_ROOT, 'eslint-rules'), path.join(tempDir, 'eslint-rules'), {
      recursive: true,
    });
    fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(tempDir, 'node_modules'));

    fs.mkdirSync(path.join(tempDir, 'src', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.storybook'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.githooks'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, '.github', 'workflows'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'docs', 'deployment'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'docs-portal', '.vitepress'), { recursive: true });
    fs.mkdirSync(
      path.join(tempDir, 'prisma', 'migrations', '20250419032914_init'),
      { recursive: true }
    );

    fs.writeFileSync(
      path.join(tempDir, 'src', 'lib', 'basePath.ts'),
      "export const BASE_PATH = '/';\n"
    );
    fs.writeFileSync(
      path.join(tempDir, '.storybook', 'main.ts'),
      "export const storybookFramework = 'nextjs';\n"
    );
    fs.copyFileSync(PRE_COMMIT_PATH, path.join(tempDir, '.githooks', 'pre-commit'));

    fs.writeFileSync(
      path.join(tempDir, 'prisma', 'schema.prisma'),
      [
        'datasource db {',
        '  provider = "postgresql"',
        '}',
        '',
        'model AppConfig {',
        '  id Int @id @default(1)',
        '}',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, 'prisma', 'migrations', '20250419032914_init', 'migration.sql'),
      'CREATE TABLE "AppConfig" ("id" INTEGER NOT NULL, CONSTRAINT "AppConfig_pkey" PRIMARY KEY ("id"));\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'src', 'lib', 'readinessManifest.ts'),
      [
        "export const REQUIRED_SCHEMA_TABLES = ['AppConfig'] as const;",
        "export const REQUIRED_MIGRATION_NAMES = ['20250419032914_init'] as const;",
        '',
      ].join('\n')
    );

    const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    fs.writeFileSync(
      path.join(tempDir, '.github', 'workflows', 'ci.yml'),
      [
        'name: CI',
        'on: [pull_request]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  storybook-build:',
        '    uses: ./.github/workflows/storybook.yml',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, '.github', 'workflows', 'storybook.yml'),
      [
        'name: Storybook',
        'on: [workflow_call]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '        with:',
        '          persist-credentials: false',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(tempDir, 'DEPLOYMENT.md'),
      '# Deployment\n\n## Health Checks\n\nAll good.\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'docs', 'deployment', 'vps.md'),
      '# VPS\n\nSee [Health](../../DEPLOYMENT.md#health-checks).\n'
    );
    fs.writeFileSync(
      path.join(tempDir, 'docs-portal', '.vitepress', 'config.mts'),
      [
        'export default {',
        '  themeConfig: {',
        '    sidebar: [',
        "      { text: 'Deployment', link: '/deployment/deployment#health-checks' },",
        '    ],',
        '  },',
        '};',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tempDir, '.gitignore'),
      '.test-bin/\n.executed-checks.log\n.executed-cwds.log\n.worktree-probe.json\n.lint-task.cjs\n.eslint-invocations.log\nnode_modules\n.eslintcache\n'
    );

    execSync('git add . && git commit -m "Baseline hardened repo"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // A. Staging root eslint.config.mjs, src/lib/basePath.ts, .storybook/main.ts, and .githooks/pre-commit runs ESLint ONCE and retains EVERY entry in .eslintcache
    fs.appendFileSync(path.join(tempDir, 'eslint.config.mjs'), '\n// root config touch\n');
    fs.writeFileSync(
      path.join(tempDir, 'src', 'lib', 'basePath.ts'),
      "export const BASE_PATH = '/wedding';\n"
    );
    fs.writeFileSync(
      path.join(tempDir, '.storybook', 'main.ts'),
      "export const storybookFramework = 'nextjs-vite';\n"
    );
    fs.appendFileSync(path.join(tempDir, '.githooks', 'pre-commit'), '\n// hook touch\n');
    execSync(
      'git add eslint.config.mjs src/lib/basePath.ts .storybook/main.ts .githooks/pre-commit',
      { cwd: tempDir, stdio: 'ignore' }
    );

    const unifiedRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(unifiedRes.status).toBe(0);

    const eslintRuns = fs
      .readFileSync(eslintCounterLog, 'utf-8')
      .trim()
      .split('\n')
      .filter(Boolean);
    expect(eslintRuns).toHaveLength(1);

    const cacheContent = fs.readFileSync(path.join(tempDir, '.eslintcache'), 'utf-8');
    for (const expectedRel of [
      'eslint.config.mjs',
      'src/lib/basePath.ts',
      '.storybook/main.ts',
      '.githooks/pre-commit',
    ]) {
      expect(cacheContent).toContain(path.join(tempDir, expectedRel));
    }
    execSync('git commit -m "Unified ESLint pass"', { cwd: tempDir, stdio: 'ignore' });

    // B. Staging git rm on a required migration or a called workflow (.github/workflows/storybook.yml) fails with exit 1
    execSync('git rm prisma/migrations/20250419032914_init/migration.sql', {
      cwd: tempDir,
      stdio: 'ignore',
    });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- prisma/migrations/20250419032914_init/migration.sql', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    execSync('git rm .github/workflows/storybook.yml', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- .github/workflows/storybook.yml', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // C. Renaming a linked heading in DEPLOYMENT.md, breaking nested docs/**/*.md links, or breaking docs-portal/.vitepress/config.mts fails pre-commit
    fs.writeFileSync(
      path.join(tempDir, 'DEPLOYMENT.md'),
      '# Deployment\n\n## Renamed Liveness Probes\n\nAll good.\n'
    );
    execSync('git add DEPLOYMENT.md', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- DEPLOYMENT.md', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(
      path.join(tempDir, 'docs', 'deployment', 'vps.md'),
      '# VPS\n\nBroken nested link: [Missing](./missing.md)\n'
    );
    execSync('git add docs/deployment/vps.md', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- docs/deployment/vps.md', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(
      path.join(tempDir, 'docs-portal', '.vitepress', 'config.mts'),
      "export default { themeConfig: { nav: [{ text: 'Dead', link: '/missing-route' }] } };\n"
    );
    execSync('git add docs-portal/.vitepress/config.mts', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- docs-portal/.vitepress/config.mts', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    // D. Staging unmapped models in prisma/schema.prisma or drifted edits in readinessManifest.ts, .nvmrc, .npmrc, or next.config.ts fails pre-commit
    const baseSchema = fs.readFileSync(path.join(tempDir, 'prisma', 'schema.prisma'), 'utf-8');
    fs.writeFileSync(
      path.join(tempDir, 'prisma', 'schema.prisma'),
      `${baseSchema}\nmodel UnmappedModel {\n  id Int @id\n}\n`
    );
    execSync('git add prisma/schema.prisma', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- prisma/schema.prisma', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(
      path.join(tempDir, 'src', 'lib', 'readinessManifest.ts'),
      [
        "export const REQUIRED_SCHEMA_TABLES = ['AppConfig', 'GhostTable'] as const;",
        "export const REQUIRED_MIGRATION_NAMES = ['20250419032914_init'] as const;",
        '',
      ].join('\n')
    );
    execSync('git add src/lib/readinessManifest.ts', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- src/lib/readinessManifest.ts', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    fs.writeFileSync(path.join(tempDir, '.nvmrc'), '20\n');
    execSync('git add .nvmrc', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- .nvmrc', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(path.join(tempDir, '.node-version'), '20\n');
    execSync('git add .node-version', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- .node-version', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(path.join(tempDir, '.npmrc'), 'engine-strict=true\n');
    execSync('git add .npmrc', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- .npmrc', { cwd: tempDir, stdio: 'ignore' });

    fs.writeFileSync(
      path.join(tempDir, 'next.config.ts'),
      "const nextConfig = { output: 'standalone' };\nexport default nextConfig;\n"
    );
    execSync('git add next.config.ts', { cwd: tempDir, stdio: 'ignore' });
    expect(runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' }).status).toBe(1);
    execSync('git checkout HEAD -- next.config.ts', { cwd: tempDir, stdio: 'ignore' });

    // E. Committing an auto-fixable CRLF TypeScript file updates HEAD and the CRLF working-tree file cleanly on full and partial stages
    const crlfFilePath = path.join(tempDir, 'src', 'lib', 'crlfFix.ts');
    fs.writeFileSync(
      crlfFilePath,
      'export const firstValue = "needs-single-quotes"\r\nexport const secondValue = 1;\r\n'
    );
    execSync('git add src/lib/crlfFix.ts', { cwd: tempDir, stdio: 'ignore' });

    const fullCrlfRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(fullCrlfRes.status).toBe(0);
    execSync('git commit -m "Commit full-stage CRLF auto-fixed file"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    expect(execSync('git show HEAD:src/lib/crlfFix.ts', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      "export const firstValue = 'needs-single-quotes';\nexport const secondValue = 1;\n"
    );
    expect(fs.readFileSync(crlfFilePath, 'utf-8')).toBe(
      "export const firstValue = 'needs-single-quotes';\r\nexport const secondValue = 1;\r\n"
    );
    expect(
      execSync('git status --porcelain -- src/lib/crlfFix.ts', {
        cwd: tempDir,
        encoding: 'utf-8',
      }).trim()
    ).toBe('');

    // Partial stage CRLF: stage auto-fixable edit on line 1, keep unstaged edit on line 2
    fs.writeFileSync(
      crlfFilePath,
      'export const firstValue = "updated-double-quotes"\r\nexport const secondValue = 1;\r\n'
    );
    execSync('git add src/lib/crlfFix.ts', { cwd: tempDir, stdio: 'ignore' });
    fs.writeFileSync(
      crlfFilePath,
      'export const firstValue = "updated-double-quotes"\r\nexport const secondValue = 42;\r\n'
    );

    const partialCrlfRes = runHook(PRE_COMMIT_PATH, { USE_REAL_LINT_STAGED: '1' });
    expect(partialCrlfRes.status).toBe(0);
    execSync('git commit -m "Commit partial-stage CRLF auto-fixed file"', {
      cwd: tempDir,
      stdio: 'ignore',
    });

    expect(execSync('git show HEAD:src/lib/crlfFix.ts', { cwd: tempDir, encoding: 'utf-8' })).toBe(
      "export const firstValue = 'updated-double-quotes';\nexport const secondValue = 1;\n"
    );
    expect(fs.readFileSync(crlfFilePath, 'utf-8')).toBe(
      "export const firstValue = 'updated-double-quotes';\r\nexport const secondValue = 42;\r\n"
    );
  }, 90000);
});
