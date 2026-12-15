import { execSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  DEFAULT_POOL_CONCURRENCY,
  resolvePoolConcurrency,
  runBoundedPool,
  spawnBufferedCommand,
  terminateChildTree,
} from './quality/parallel-pool.mjs';
import { ensurePrismaClientReady } from './quality/worktree-cache.mjs';

export interface Step {
  name: string;
  command: string;
  script?: string;
  remediation?: string;
}

export interface AsyncCommandOutput {
  stdout?: string;
  stderr?: string;
}

export interface QualityRunOptions {
  cwd?: string;
  stepsToRun?: Step[];
  staticOnly?: boolean;
  prePush?: boolean;
  skipDocSync?: boolean;
  skipActionPins?: boolean;
  concurrency?: number;
  signal?: AbortSignal;
  execCommand?: (command: string, cwd: string) => void;
  execAsyncCommand?: (
    command: string,
    cwd: string,
    signal: AbortSignal
  ) => Promise<AsyncCommandOutput | void>;
}

const HANDLED_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
type HandledSignal = (typeof HANDLED_SIGNALS)[number];

function resolveSignalExitCode(sig: HandledSignal | null): number {
  if (!sig) {
    return 1;
  }
  const signalNumber = os.constants.signals[sig];
  return typeof signalNumber === 'number' && signalNumber > 0 ? 128 + signalNumber : 1;
}

const SERIAL_HEAVY_STEP_TOKENS = [
  'docs:build',
  'build-storybook',
  'build:export',
  'test:cov',
] as const;

export const DEFAULT_QUALITY_CONCURRENCY = DEFAULT_POOL_CONCURRENCY;

export function isSerialHeavyStep(step: Step): boolean {
  return SERIAL_HEAVY_STEP_TOKENS.some(
    (token) => step.script === token || step.command.includes(token)
  );
}

export function cleanupPortalTempDirs(cwd: string = process.cwd()): void {
  const tempDir = path.join(cwd, 'docs-portal', '.vitepress', '.temp');
  if (fs.existsSync(tempDir)) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function cleanupStorybookStaticDir(cwd: string = process.cwd()): void {
  const staticDir = path.join(cwd, 'storybook-static');
  if (fs.existsSync(staticDir)) {
    try {
      fs.rmSync(staticDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function cleanupStaticExportOutDir(cwd: string = process.cwd()): void {
  const outDir = path.join(cwd, 'out');
  if (fs.existsSync(outDir)) {
    try {
      fs.rmSync(outDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  }
}

export const staticSteps: Step[] = [
  {
    name: 'Verify Environment Documentation',
    script: 'check:env-docs',
    command: 'npx tsx scripts/verify-env-docs.ts',
  },
  {
    name: 'Verify Deployment Runbooks',
    script: 'check:runbooks',
    command: 'npx tsx scripts/verify-deployment-runbooks.ts',
    remediation:
      'Deployment runbook, upgrade guide, or release changelog contract drift detected.\nRun "npm run check:runbooks" locally and reconcile "DEPLOYMENT.md", "docs/deployment/*.md", "docs/runtime-contract.md", "docs/upgrading.md", and "CHANGELOG.md" with live migrations, "src/env.ts", "src/lib/modules.ts", "Dockerfile", and "docker-compose.yml".',
  },
  {
    name: 'Verify Setup & Contributor Guides Contract',
    script: 'check:setup-guides',
    command: 'npm run check:setup-guides',
    remediation:
      'Setup, contributor, or testing guide contract drift detected.\nRun "npm run check:setup-guides" locally and reconcile ".env.example", "README.md", "docs/developer-setup.md", "CONTRIBUTING.md", ".github/TESTING.md", and "AGENTS.md" with live repository configurations.',
  },
  {
    name: 'Check Personal/Template Identifier Isolation',
    script: 'check:identifiers',
    command: 'npx tsx scripts/check-personal-identifiers.ts',
  },
  {
    name: 'Check Third-Party Action Pin Commit SHAs',
    script: 'check:action-pins',
    command: 'npm run check:action-pins',
  },
  {
    name: 'Validate GitHub Issue Templates & Labels',
    script: 'check:issue-templates',
    command: 'npm run check:issue-templates',
    remediation:
      'GitHub Issue Form schema or label contract drift detected.\nRun "npm run check:issue-templates" locally and ensure ".github/ISSUE_TEMPLATE/*.yml", ".github/ISSUE_TEMPLATE/config.yml", and ".github/labels.json" are valid with zero legacy Markdown templates or undeclared labels.',
  },
  {
    name: 'Check Container Digest Pins & Standalone Portability',
    script: 'check:standalone',
    command: 'npm run check:standalone',
    remediation:
      'Container digest, npm lockfile SHA-512 integrity, Prisma engine SHA-256 digest, or standalone portability violation detected.\nRun "npm run check:standalone -- --static-only" locally and ensure all external entries in "package-lock.json" and "docker/prisma-cli/package-lock.json" include "https://" resolved URLs and "sha512-" integrity digests, "Dockerfile" runs "npm ci --ignore-scripts" and "sha256sum -c" in "prisma-cli", and "docker/prisma-cli/engine-digests.json" matches "@prisma/engines-version" for "linux/amd64" and "linux/arm64".',
  },
  {
    name: 'Check Documentation Relative Links',
    script: 'check:links',
    command: 'npx tsx scripts/check-doc-links.ts',
  },
  {
    name: 'Check Documentation Prose Quality',
    command: 'python3 scripts/check-doc-prose.py',
    remediation:
      'Documentation prose or SVG label quality violation detected.\nRun "python3 scripts/check-doc-prose.py" locally and remove any em dashes, en dashes, prose double hyphens, or banned buzzwords in "README.md", "CONTRIBUTING.md", "SECURITY.md", "CODE_OF_CONDUCT.md", and "docs/assets/*.svg".',
  },
  {
    name: 'Verify Specification Route & Symbol Contracts',
    script: 'check:spec-contracts',
    command: 'npm run check:spec-contracts',
    remediation:
      'Specification route, method, ENTITY_KEY, or symbol contract drift detected.\nRun "npm run check:spec-contracts" locally and reconcile cited "/api/*" endpoints, HTTP methods, dynamic admin entity keys, and TypeScript symbols in architectural Markdown files with live source files.',
  },
  {
    name: 'Validate Prisma Schema',
    script: 'check:prisma',
    command: 'npx tsx scripts/check-prisma-schema.ts --skip-generate',
  },
  {
    name: 'Verify Migration Compatibility',
    script: 'lint:migrations',
    command: 'npm run lint:migrations',
  },
  {
    name: 'Verify Release Version Parity',
    script: 'check:version-parity',
    command: 'npm run check:version-parity',
    remediation:
      'Version parity drift detected between package.json, package-lock.json, and CHANGELOG.md.\nRun "npm run check:version-parity" locally (or "npx tsx scripts/prepare-release.ts <X.Y.Z>" when cutting a release) so package.json, package-lock.json, and the latest versioned heading in CHANGELOG.md share the same three-part SemVer version.',
  },
  {
    name: 'Verify Documentation Synchronization',
    script: 'check:doc-sync',
    command: 'npm run check:doc-sync',
    remediation:
      'Documentation drift detected or generation failed.\nRun "npx tsx scripts/generate-openapi.ts" and "npx tsx scripts/generate-docs.ts" to regenerate documentation, then commit changes to "public/openapi.json", "ARCHITECTURE.md", and "FEATURE_MODULES.md".',
  },
];

export const prePushSteps: Step[] = [
  ...staticSteps.map((step) =>
    step.script === 'check:standalone'
      ? {
        ...step,
        command: 'npm run check:standalone -- --static-only',
      }
      : step
  ),
  { name: 'TypeScript Typecheck', script: 'typecheck', command: 'npm run typecheck' },
  { name: 'ESLint Code Linting', script: 'lint', command: 'npm run lint' },
  { name: 'Knip Unused Export Analysis', script: 'lint:unused', command: 'npm run lint:unused' },
  {
    name: 'Security Dependency Audit',
    script: 'check:audit',
    command: 'npm run check:audit',
    remediation:
      'Moderate, high, or critical npm security advisories were detected in package-lock.json or docker/prisma-cli/package-lock.json.\nRun "npm run check:audit" locally (and inspect "npm audit --json" and "npm --prefix docker/prisma-cli audit --json") to upgrade or apply scoped range overrides for affected packages.',
  },
];

export const steps: Step[] = [
  ...staticSteps,
  { name: 'TypeScript Typecheck', script: 'typecheck', command: 'npm run typecheck' },
  { name: 'ESLint Code Linting', script: 'lint', command: 'npm run lint' },
  { name: 'Knip Unused Export Analysis', script: 'lint:unused', command: 'npm run lint:unused' },
  {
    name: 'Security Dependency Audit',
    script: 'check:audit',
    command: 'npm run check:audit',
    remediation:
      'Moderate, high, or critical npm security advisories were detected in package-lock.json or docker/prisma-cli/package-lock.json.\nRun "npm run check:audit" locally (and inspect "npm audit --json" and "npm --prefix docker/prisma-cli audit --json") to upgrade or apply scoped range overrides for affected packages.',
  },
  {
    name: 'Build Static Documentation Portal',
    command: 'npm run docs:build',
    remediation:
      'VitePress documentation portal compilation failed.\nRun "npm run docs:build" (or "npm run docs:dev") locally to inspect VitePress build errors, check for markdown/vue syntax issues, or broken documentation links.',
  },
  {
    name: 'Build Static Storybook Showcase',
    command: 'npm run build-storybook',
    remediation:
      'Storybook static showcase compilation failed.\nRun "npm run build-storybook" (or "npm run storybook") locally to inspect Webpack build errors, broken story imports in "src/**/*.stories.tsx", or mock handler mismatches in ".storybook/preview.tsx" and "src/mocks/handlers.ts".',
  },
  {
    name: 'Build Static HTML Showcase',
    command: 'npm run build:export',
    remediation: 'Static HTML showcase export failed.\nRun "npm run build:export" locally to inspect Next.js static prerender errors. Ensure public/showcase routes do not import "@/app/api/*", guard dynamic server APIs ("cookies()", "headers()") and Prisma queries when "STATIC_EXPORT" is enabled, and define "generateStaticParams()" on dynamic App Router segments.',
  },
  { name: 'Unit & Integration Tests', command: 'npm run test:cov' },
];

export function resolveQualitySteps(options: QualityRunOptions = {}): Step[] {
  const baseSteps =
    options.stepsToRun ||
    (options.staticOnly ? staticSteps : options.prePush ? prePushSteps : steps);
  return baseSteps.filter((step) => {
    if (
      options.skipDocSync &&
      (step.script === 'check:doc-sync' || step.command === 'npm run check:doc-sync')
    ) {
      return false;
    }
    if (
      options.skipActionPins &&
      (step.script === 'check:action-pins' || step.command === 'npm run check:action-pins')
    ) {
      return false;
    }
    return true;
  });
}

export function main(options: QualityRunOptions = {}): void {
  if (!options.execCommand) {
    void runQualityChecks(options);
    return;
  }

  const cwd = options.cwd || process.cwd();
  const activeSteps = resolveQualitySteps(options);
  const runCmd =
    options.execCommand ||
    ((command: string, workDir: string) => {
      execSync(command, { cwd: workDir, stdio: 'inherit' });
    });

  const suiteLabel = options.staticOnly
    ? 'static verification'
    : options.prePush
      ? 'pre-push quality'
      : 'local quality';
  console.log(`🚀 Running all ${suiteLabel} checks...\n`);

  let passed = 0;
  const total = activeSteps.length;

  for (let i = 0; i < activeSteps.length; i++) {
    const step = activeSteps[i];
    console.log(`[${i + 1}/${total}] ⏳ ${step.name}...`);
    try {
      runCmd(step.command, cwd);
      console.log(`[${i + 1}/${total}] ✅ ${step.name} passed!\n`);
      passed++;
    } catch {
      cleanupStepArtifactsOnFailure(step, cwd);
      reportStepFailure(step, i, total);
      process.exit(1);
    }
  }

  console.log(`\n🎉 All ${passed}/${total} quality check gates passed successfully!`);
  process.exit(0);
}

function cleanupStepArtifactsOnFailure(step: Step, cwd: string): void {
  if (step.command.includes('docs:build')) {
    cleanupPortalTempDirs(cwd);
  }
  if (step.command.includes('build-storybook')) {
    cleanupStorybookStaticDir(cwd);
  }
  if (step.command.includes('build:export')) {
    cleanupStaticExportOutDir(cwd);
  }
}

function reportStepFailure(step: Step, index: number, total: number): void {
  console.error(`\n❌ [${index + 1}/${total}] ${step.name} FAILED!`);
  console.error(`\nCommand: "${step.command}"\n`);
  const remediationText = step.remediation
    ? `The quality check step "${step.name}" failed.\n\n${step.remediation}\n\nAlternatively, run '${step.command}' locally to view full details.`
    : `The quality check step "${step.name}" failed.\nRun '${step.command}' locally to view full details and fix any issues before pushing.`;
  console.error(`
================================================================================
ACTIONABLE REMEDIATION:
--------------------------------------------------------------------------------
${remediationText}
================================================================================
`);
}

function spawnInheritedSerialCommand(
  command: string,
  cwd: string,
  signal: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    let settled = false;
    const child = spawn(command, {
      cwd,
      shell: true,
      env: process.env,
      detached: process.platform !== 'win32',
      stdio: 'inherit',
    });

    const onAbort = () => {
      terminateChildTree(child);
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (settled) {
        return;
      }
      settled = true;
      if (signal.aborted || code === 0) {
        resolve();
      } else {
        reject(new Error(`Command exited with code ${code ?? 1}`));
      }
    });
  });
}

function flushBufferedOutput(output?: AsyncCommandOutput | void): void {
  if (!output) {
    return;
  }
  if (output.stdout?.trim()) {
    console.log(output.stdout.trimEnd());
  }
  if (output.stderr?.trim()) {
    console.error(output.stderr.trimEnd());
  }
}

async function runDefaultParallelStep(
  command: string,
  cwd: string,
  signal: AbortSignal
): Promise<AsyncCommandOutput> {
  const result = await spawnBufferedCommand({ command, cwd, signal });
  if (!result.aborted && result.status !== 0) {
    throw Object.assign(new Error(`Command exited with code ${result.status}`), {
      stdout: result.stdout,
      stderr: result.stderr,
    });
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

export async function runQualityChecks(options: QualityRunOptions = {}): Promise<void> {
  const cwd = options.cwd || process.cwd();
  const activeSteps = resolveQualitySteps(options);
  const suiteLabel = options.staticOnly
    ? 'static verification'
    : options.prePush
      ? 'pre-push quality'
      : 'local quality';
  console.log(`🚀 Running all ${suiteLabel} checks...\n`);

  const runAbortController = new AbortController();
  const runSignal = runAbortController.signal;
  const externalSignal = options.signal;
  const onExternalAbort = () => {
    runAbortController.abort();
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      runAbortController.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let handlingSignal = false;
  let receivedSignal: HandledSignal | null = null;
  const signalListeners = new Map<HandledSignal, () => void>();
  for (const sig of HANDLED_SIGNALS) {
    const listener = () => {
      if (handlingSignal) {
        return;
      }
      handlingSignal = true;
      receivedSignal = sig;
      runAbortController.abort();
    };
    signalListeners.set(sig, listener);
    process.on(sig, listener);
  }

  let exitCode = 0;

  try {
    if (runSignal.aborted) {
      exitCode = resolveSignalExitCode(receivedSignal);
    } else {
      const total = activeSteps.length;
      let passed = 0;

      const indexedPrerequisiteSteps: Array<{ step: Step; index: number }> = [];
      const indexedParallelSteps: Array<{ step: Step; index: number }> = [];
      const indexedSerialSteps: Array<{ step: Step; index: number }> = [];

      for (let i = 0; i < activeSteps.length; i++) {
        const step = activeSteps[i];
        if (isSerialHeavyStep(step)) {
          indexedSerialSteps.push({ step, index: i });
        } else if (
          step.script === 'check:prisma' ||
          step.command.includes('check-prisma-schema.ts')
        ) {
          indexedPrerequisiteSteps.push({ step, index: i });
        } else {
          indexedParallelSteps.push({ step, index: i });
        }
      }

      const runStep = options.execAsyncCommand ?? runDefaultParallelStep;
      let abortedOrFailed = false;

      for (const { step, index } of indexedPrerequisiteSteps) {
        if (runSignal.aborted) {
          exitCode = resolveSignalExitCode(receivedSignal);
          abortedOrFailed = true;
          break;
        }
        console.log(`[${index + 1}/${total}] ⏳ ${step.name}...`);
        try {
          const result = await runStep(step.command, cwd, runSignal);
          if (runSignal.aborted) {
            exitCode = resolveSignalExitCode(receivedSignal);
            abortedOrFailed = true;
            break;
          }
          flushBufferedOutput(result);
          console.log(`[${index + 1}/${total}] ✅ ${step.name} passed!\n`);
          passed++;
        } catch (err: unknown) {
          if (runSignal.aborted) {
            exitCode = resolveSignalExitCode(receivedSignal);
            abortedOrFailed = true;
            break;
          }
          const errWithIo = err as { stdout?: string; stderr?: string } | undefined;
          flushBufferedOutput({ stdout: errWithIo?.stdout, stderr: errWithIo?.stderr });
          cleanupStepArtifactsOnFailure(step, cwd);
          reportStepFailure(step, index, total);
          exitCode = 1;
          abortedOrFailed = true;
          break;
        }
      }

      if (!abortedOrFailed && !options.stepsToRun && indexedParallelSteps.length > 1) {
        const priorityScripts = new Set([
          'check:doc-sync',
          'typecheck',
          'lint',
          'lint:unused',
        ]);
        indexedParallelSteps.sort((a, b) => {
          const aPriority = a.step.script && priorityScripts.has(a.step.script) ? 0 : 1;
          const bPriority = b.step.script && priorityScripts.has(b.step.script) ? 0 : 1;
          return aPriority !== bPriority ? aPriority - bPriority : a.index - b.index;
        });
      }

      if (!abortedOrFailed && indexedParallelSteps.length > 0) {
        if (runSignal.aborted) {
          exitCode = resolveSignalExitCode(receivedSignal);
          abortedOrFailed = true;
        } else {
          const needsPrismaPrep =
            !options.execAsyncCommand &&
            !options.execCommand &&
            activeSteps.some(
              (step) =>
                step.script === 'check:prisma' ||
                step.script === 'typecheck' ||
                step.script === 'lint' ||
                step.script === 'lint:unused' ||
                step.script === 'check:doc-sync'
            );
          if (needsPrismaPrep) {
            const prismaPrep = await ensurePrismaClientReady(cwd, { env: process.env });
            if (runSignal.aborted) {
              exitCode = resolveSignalExitCode(receivedSignal);
              abortedOrFailed = true;
            } else if (!prismaPrep.ok) {
              flushBufferedOutput({ stdout: prismaPrep.stdout, stderr: prismaPrep.stderr });
              console.error('\n❌ Prisma Client pre-generation failed before parallel quality checks.');
              exitCode = prismaPrep.status || 1;
              abortedOrFailed = true;
            }
          }
        }

        if (!abortedOrFailed) {
          const concurrency = resolvePoolConcurrency({
            explicitConcurrency: options.concurrency,
            envValue: process.env.QUALITY_CONCURRENCY,
            taskCount: indexedParallelSteps.length,
            defaultConcurrency: DEFAULT_QUALITY_CONCURRENCY,
          });

          const { failed } = await runBoundedPool({
            items: indexedParallelSteps,
            concurrency,
            signal: runSignal,
            runItem: async ({ step, index }, _queueIdx, signal) => {
              console.log(`[${index + 1}/${total}] ⏳ ${step.name}...`);
              return runStep(step.command, cwd, signal);
            },
            onSuccess: ({ step, index }, result) => {
              flushBufferedOutput(result);
              console.log(`[${index + 1}/${total}] ✅ ${step.name} passed!\n`);
              passed++;
            },
          });

          if (runSignal.aborted) {
            exitCode = resolveSignalExitCode(receivedSignal);
            abortedOrFailed = true;
          } else if (failed !== null) {
            const errWithIo = failed.error as { stdout?: string; stderr?: string } | undefined;
            flushBufferedOutput({ stdout: errWithIo?.stdout, stderr: errWithIo?.stderr });
            cleanupStepArtifactsOnFailure(failed.item.step, cwd);
            reportStepFailure(failed.item.step, failed.item.index, total);
            exitCode = 1;
            abortedOrFailed = true;
          }
        }
      }

      if (!abortedOrFailed) {
        for (const { step, index } of indexedSerialSteps) {
          if (runSignal.aborted) {
            exitCode = resolveSignalExitCode(receivedSignal);
            abortedOrFailed = true;
            break;
          }
          console.log(`[${index + 1}/${total}] ⏳ ${step.name}...`);
          try {
            if (options.execAsyncCommand) {
              const result = await options.execAsyncCommand(step.command, cwd, runSignal);
              if (runSignal.aborted) {
                exitCode = resolveSignalExitCode(receivedSignal);
                abortedOrFailed = true;
                break;
              }
              flushBufferedOutput(result);
            } else {
              await spawnInheritedSerialCommand(step.command, cwd, runSignal);
              if (runSignal.aborted) {
                exitCode = resolveSignalExitCode(receivedSignal);
                abortedOrFailed = true;
                break;
              }
            }
            console.log(`[${index + 1}/${total}] ✅ ${step.name} passed!\n`);
            passed++;
          } catch (err: unknown) {
            if (runSignal.aborted) {
              exitCode = resolveSignalExitCode(receivedSignal);
              abortedOrFailed = true;
              break;
            }
            const errWithIo = err as { stdout?: string; stderr?: string } | undefined;
            flushBufferedOutput({ stdout: errWithIo?.stdout, stderr: errWithIo?.stderr });
            cleanupStepArtifactsOnFailure(step, cwd);
            reportStepFailure(step, index, total);
            exitCode = 1;
            abortedOrFailed = true;
            break;
          }
        }
      }

      if (!abortedOrFailed) {
        console.log(`\n🎉 All ${passed}/${total} quality check gates passed successfully!`);
        exitCode = 0;
      }
    }
  } finally {
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
    for (const [sig, listener] of signalListeners) {
      process.off(sig, listener);
    }
  }

  process.exit(exitCode);
}

const isDirectCall =
  typeof process.argv[1] === 'string' &&
  (path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
    process.argv[1].endsWith('check-quality.ts') ||
    process.argv[1].endsWith('check-quality.js'));

if (isDirectCall) {
  const cliArgs = process.argv.slice(2);
  void runQualityChecks({
    staticOnly: cliArgs.includes('--static'),
    prePush: cliArgs.includes('--pre-push'),
    skipDocSync: cliArgs.includes('--skip-doc-sync'),
    skipActionPins: cliArgs.includes('--skip-action-pins'),
  });
}
