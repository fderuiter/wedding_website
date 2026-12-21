import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentScriptFile = fileURLToPath(import.meta.url);

export const DOCS_ONLY_PATH_PATTERN =
  /^(?:docs\/|docs-portal\/|.*\.md$|\.markdownlint.*|LICENSE|CHANGELOG.*)/;

export const PAGES_VERIFY_PATH_PATTERN = /^(?:docs-portal\/|docs\/assets\/)/;

export const DOCKER_OR_DEPS_EXACT_PATHS = new Set([
  'Dockerfile',
  '.dockerignore',
  'docker-entrypoint.sh',
  '.env.ci',
  'docker-compose.yml',
  'docker-compose.ci.yml',
  'docker-compose.ghcr.yml',
  'docker-compose.rollout.yml',
  'package.json',
  'package-lock.json',
  '.npmrc',
  '.nvmrc',
  'prisma.config.ts',
  'next.config.ts',
  'postcss.config.mjs',
  'tsconfig.json',
  'tsconfig.build.json',
  'scripts/classify-ci-changes.mjs',
  'scripts/generate-password-hash.mjs',
  'scripts/test-container.mjs',
  'scripts/smoke-runner.mjs',
  'scripts/persist-buildkit-mounts.sh',
  'src/lib/patch-standalone-server.js',
  'src/lib/postgres-url.js',
]);

export const DOCKER_OR_DEPS_PREFIXES = [
  'assets/',
  'docker/',
  'prisma/',
  '.github/workflows/',
  '.github/actions/',
];

/**
 * Normalizes a repository-relative file path to POSIX separators without a leading `./`.
 * @param {string} rawPath
 * @returns {string}
 */
export function normalizeRepoPath(rawPath) {
  return String(rawPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+/, '');
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isDocsOnlyPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) {
    return false;
  }
  return DOCS_ONLY_PATH_PATTERN.test(normalized);
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isPagesVerifyPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) {
    return false;
  }
  return PAGES_VERIFY_PATH_PATTERN.test(normalized);
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isDockerOrDepsPath(filePath) {
  const normalized = normalizeRepoPath(filePath);
  if (!normalized) {
    return false;
  }
  if (DOCKER_OR_DEPS_EXACT_PATHS.has(normalized)) {
    return true;
  }
  if (/^Dockerfile(?:\.[^/]+)?$/.test(normalized)) {
    return true;
  }
  return DOCKER_OR_DEPS_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Classifies a list of changed repository paths into CI path filter flags.
 * Empty lists fail closed to the full CI matrix.
 *
 * @param {readonly string[]} changedFiles
 * @param {{ hasContainerLabel?: boolean }} [options]
 * @returns {{ docs_only: boolean, app_or_tests: boolean, docker_or_deps: boolean, pages_verify: boolean }}
 */
export function classifyChangedPaths(changedFiles, options = {}) {
  const hasContainerLabel = Boolean(options.hasContainerLabel);
  const normalizedFiles = Array.isArray(changedFiles)
    ? changedFiles.map(normalizeRepoPath).filter(Boolean)
    : [];

  if (normalizedFiles.length === 0) {
    return {
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
    };
  }

  let allDocs = true;
  let dockerOrDeps = hasContainerLabel;
  let pagesVerify = false;

  for (const file of normalizedFiles) {
    if (!isDocsOnlyPath(file)) {
      allDocs = false;
    }
    if (isDockerOrDepsPath(file)) {
      dockerOrDeps = true;
    }
    if (isPagesVerifyPath(file)) {
      pagesVerify = true;
    }
  }

  if (allDocs && !hasContainerLabel) {
    return {
      docs_only: true,
      app_or_tests: false,
      docker_or_deps: false,
      pages_verify: pagesVerify,
    };
  }

  return {
    docs_only: false,
    app_or_tests: true,
    docker_or_deps: dockerOrDeps,
    pages_verify: true,
  };
}

/**
 * Resolves full CI path classification including event-type and git merge-base fail-closed fallbacks.
 *
 * @param {{
 *   eventName?: string,
 *   hasContainerLabel?: boolean,
 *   mergeBaseAvailable?: boolean,
 *   changedFiles?: readonly string[] | null,
 * }} [options]
 * @returns {{
 *   docs_only: boolean,
 *   app_or_tests: boolean,
 *   docker_or_deps: boolean,
 *   pages_verify: boolean,
 *   message: string,
 * }}
 */
export function resolveCiClassification(options = {}) {
  const eventName = String(options.eventName ?? '').trim();
  const hasContainerLabel = Boolean(options.hasContainerLabel);

  if (eventName !== 'pull_request') {
    return {
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
      message: `Non-PR event (${eventName || 'unknown'}): enabling full CI matrix.`,
    };
  }

  if (options.mergeBaseAvailable === false) {
    return {
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
      message: 'Unable to resolve PR merge base parent (HEAD^1): enabling full CI matrix.',
    };
  }

  const normalizedFiles = Array.isArray(options.changedFiles)
    ? options.changedFiles.map(normalizeRepoPath).filter(Boolean)
    : [];

  if (normalizedFiles.length === 0) {
    return {
      docs_only: false,
      app_or_tests: true,
      docker_or_deps: true,
      pages_verify: true,
      message: 'No changed files detected in diff: enabling full CI matrix.',
    };
  }

  const result = classifyChangedPaths(normalizedFiles, { hasContainerLabel });
  return {
    ...result,
    message: `Path filter results: docs_only=${result.docs_only}, app_or_tests=${result.app_or_tests}, docker_or_deps=${result.docker_or_deps}, pages_verify=${result.pages_verify}`,
  };
}

/**
 * Formats classification booleans as strict GitHub Actions step outputs (`true` or `false`).
 * @param {{ docs_only: boolean, app_or_tests: boolean, docker_or_deps: boolean, pages_verify: boolean }} result
 * @returns {string}
 */
export function formatGitHubOutputs(result) {
  return [
    `docs_only=${result.docs_only ? 'true' : 'false'}`,
    `app_or_tests=${result.app_or_tests ? 'true' : 'false'}`,
    `docker_or_deps=${result.docker_or_deps ? 'true' : 'false'}`,
    `pages_verify=${result.pages_verify ? 'true' : 'false'}`,
  ].join('\n') + '\n';
}

/**
 * Inspects the local git checkout for PR diff paths against `HEAD^1`.
 * @param {string} [cwd]
 * @returns {{ mergeBaseAvailable: boolean, changedFiles: string[] }}
 */
export function readGitPullRequestDiff(cwd = process.cwd()) {
  const mergeBaseCheck = spawnSync('git', ['rev-parse', '--verify', 'HEAD^1'], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  if (mergeBaseCheck.status !== 0) {
    return { mergeBaseAvailable: false, changedFiles: [] };
  }

  const diffResult = spawnSync(
    'git',
    ['-c', 'core.quotepath=false', 'diff', '--name-only', 'HEAD^1', 'HEAD'],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  if (diffResult.status !== 0) {
    return { mergeBaseAvailable: false, changedFiles: [] };
  }

  const changedFiles = String(diffResult.stdout ?? '')
    .split(/\r?\n/)
    .map(normalizeRepoPath)
    .filter(Boolean);

  return { mergeBaseAvailable: true, changedFiles };
}

/**
 * Parses CLI flags for `scripts/classify-ci-changes.mjs`.
 * @param {readonly string[]} argv
 */
export function parseCliArgs(argv) {
  const parsed = {
    mode: 'ci',
    files: /** @type {string[]} */ ([]),
    eventName: /** @type {string | undefined} */ (undefined),
    hasContainerLabel: /** @type {boolean | undefined} */ (undefined),
    json: false,
    cwd: process.cwd(),
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--classify-each-json') {
      parsed.mode = 'classify-each-json';
      continue;
    }
    if (arg === '--json') {
      parsed.json = true;
      continue;
    }
    if (arg === '--has-container-label') {
      parsed.hasContainerLabel = true;
      continue;
    }
    if (arg === '--event-name' && i + 1 < argv.length) {
      parsed.eventName = argv[++i];
      continue;
    }
    if (arg === '--cwd' && i + 1 < argv.length) {
      parsed.cwd = argv[++i];
      continue;
    }
    if (arg === '--files') {
      parsed.mode = 'files';
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        parsed.files.push(argv[++i]);
      }
      continue;
    }
    if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    parsed.files.push(arg);
  }

  return parsed;
}

/**
 * Main CLI entrypoint.
 * @param {readonly string[]} [argv]
 * @param {NodeJS.ProcessEnv} [env]
 */
export function runClassifierCli(argv = process.argv.slice(2), env = process.env) {
  const args = parseCliArgs(argv);

  if (args.mode === 'classify-each-json') {
    let rawPaths = args.files;
    if (rawPaths.length === 0) {
      const stdinText = fs.readFileSync(0, 'utf8').trim();
      const decoded = stdinText ? JSON.parse(stdinText) : [];
      if (!Array.isArray(decoded)) {
        throw new Error('--classify-each-json expects a JSON array of file paths on stdin.');
      }
      rawPaths = decoded.map((item) => String(item));
    }
    const results = {};
    for (const rawPath of rawPaths) {
      results[rawPath] = classifyChangedPaths([rawPath], {
        hasContainerLabel: Boolean(args.hasContainerLabel),
      });
    }
    process.stdout.write(`${JSON.stringify(results)}\n`);
    return results;
  }

  const eventName =
    args.eventName !== undefined
      ? args.eventName
      : args.mode === 'files'
        ? 'pull_request'
        : String(env.EVENT_NAME ?? '');
  const hasContainerLabel =
    args.hasContainerLabel !== undefined
      ? args.hasContainerLabel
      : args.mode === 'files'
        ? false
        : String(env.HAS_CONTAINER_LABEL ?? '') === 'true';

  let classification;
  if (args.mode === 'files') {
    classification = resolveCiClassification({
      eventName,
      hasContainerLabel,
      mergeBaseAvailable: true,
      changedFiles: args.files,
    });
  } else if (eventName !== 'pull_request') {
    classification = resolveCiClassification({
      eventName,
      hasContainerLabel,
    });
  } else {
    const gitDiff = readGitPullRequestDiff(args.cwd);
    classification = resolveCiClassification({
      eventName,
      hasContainerLabel,
      mergeBaseAvailable: gitDiff.mergeBaseAvailable,
      changedFiles: gitDiff.changedFiles,
    });
  }

  if (args.json) {
    process.stdout.write(
      `${JSON.stringify({
        docs_only: classification.docs_only,
        app_or_tests: classification.app_or_tests,
        docker_or_deps: classification.docker_or_deps,
        pages_verify: classification.pages_verify,
      })}\n`
    );
    return classification;
  }

  const formattedOutputs = formatGitHubOutputs(classification);
  const githubOutputPath = args.mode === 'ci' ? env.GITHUB_OUTPUT : '';
  if (githubOutputPath) {
    console.log(classification.message);
    fs.appendFileSync(githubOutputPath, formattedOutputs, 'utf8');
  } else {
    process.stdout.write(formattedOutputs);
  }

  return classification;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  path.resolve(process.argv[1]) === path.resolve(currentScriptFile);

if (isDirectExecution) {
  runClassifierCli();
}
