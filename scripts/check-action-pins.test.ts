/**
 * @jest-environment node
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { http as mswHttp, HttpResponse } from 'msw';
import { parseDocument, isMap, isPair, isScalar, isSeq } from 'yaml';
import { server as mswServer } from '../src/mocks/server';
import {
  evaluateConditionForTrigger,
  groupIsolatesTriggerByRunId,
} from './action-pins/condition-parser';
import { checkActionPins, verifyUpstreamActionPins } from './check-action-pins';

const REPO_ROOT = process.cwd();
const LIVE_WORKFLOWS_DIR = path.join(REPO_ROOT, '.github', 'workflows');
const CHECK_SCRIPT_PATH = path.join(REPO_ROOT, 'scripts', 'check-action-pins.ts');
const TSX_CLI_PATH = path.join(REPO_ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

describe('check-action-pins', () => {
  let tempDir: string;
  let workflowsDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-action-pins-test-'));
    workflowsDir = path.join(tempDir, '.github', 'workflows');
    fs.mkdirSync(workflowsDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('passes with zero violations on all live repository workflows', () => {
    const { workflowFiles, violations } = checkActionPins(LIVE_WORKFLOWS_DIR);
    expect(workflowFiles.length).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it('rejects an unquoted leading ! conditional as a YAML 1.2 tag warning', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'broken-tag.yml'),
      [
        'name: Broken Conditional',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '        with:',
        '          persist-credentials: false',
        '      - name: Verify Artifact Provenance Attestation',
        '        id: provenance',
        "        if: !(inputs.dry_run && inputs.image_digest == '' && inputs.image_tag == 'latest')",
        '        run: echo "verifying"',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      filePath: '.github/workflows/broken-tag.yml',
      lineNumber: 16,
      actionRef: 'TAG_RESOLVE_FAILED',
    });
    expect(violations[0].reason).toContain('TAG_RESOLVE_FAILED');

    const cliResult = spawnSync(process.execPath, [TSX_CLI_PATH, CHECK_SCRIPT_PATH], {
      cwd: tempDir,
      encoding: 'utf8',
    });
    expect(cliResult.status).toBe(1);
    expect(cliResult.stderr).toContain('TAG_RESOLVE_FAILED');
  });

  it('accepts quoted leading ! conditionals and rejects malformed YAML 1.2 or unpinned actions', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'local.yml'),
      [
        'name: Local Reusable Workflow',
        'on:',
        '  workflow_call:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  noop:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 5',
        '    steps:',
        '      - run: echo "local"',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'valid.yml'),
      [
        'name: Valid Conditional',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '        with:',
        '          persist-credentials: false',
        '      - uses: ./.github/workflows/local.yml',
        '      - name: Verify Artifact Provenance Attestation',
        '        id: provenance',
        '        if: "!(inputs.dry_run && inputs.image_digest == \'\' && inputs.image_tag == \'latest\')"',
        '        run: echo "ok"',
        '',
      ].join('\n')
    );

    expect(checkActionPins(workflowsDir).violations).toEqual([]);

    fs.writeFileSync(
      path.join(workflowsDir, 'invalid.yml'),
      [
        'name: Invalid Workflow',
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '      - name: Bad indent',
        '      bad_key: [unclosed',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations.some((v) => v.reason.includes('YAML 1.2 parse error'))).toBe(true);
    expect(violations.some((v) => v.reason.includes('is not a 40-character commit SHA'))).toBe(true);
  });

  it('rejects third-party action pins missing an inline # v... version comment locally', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'missing-version-comment.yml'),
      [
        'name: Missing Version Comment',
        'on:',
        '  push:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
        '        with:',
        '          persist-credentials: false',
        '      - uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # pinned without semver tag',
        '      - uses: github/codeql-action/upload-sarif@33d7b85da1a04171e211befe2c739303b9a4c066 # v4.39.3',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({
      filePath: '.github/workflows/missing-version-comment.yml',
      lineNumber: 11,
      actionRef: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    });
    expect(violations[0].reason).toContain('Missing inline "# v..." version comment');
    expect(violations[1]).toMatchObject({
      filePath: '.github/workflows/missing-version-comment.yml',
      lineNumber: 14,
      actionRef: 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1',
    });
    expect(violations[1].reason).toContain('Missing inline "# v..." version comment');
  });

  it('verifies upstream commit SHAs with --verify-upstream and GITHUB_TOKEN and rejects nonexistent SHAs', async () => {
    const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    const validCodeqlSha = '33d7b85da1a04171e211befe2c739303b9a4c066';
    const brokenAttestSha = 'c0744595e72338575084a4bf85ed76e1eb521ddf';

    const requestedPaths: string[] = [];
    const authHeaders: Array<string | null> = [];
    const inProcessApiBase = 'https://mock-github-api.local';

    const routeBaselineUpstreamApi = (
      pathname: string
    ): { status: number; body: Record<string, unknown> } => {
      if (pathname === `/repos/actions/checkout/commits/${validCheckoutSha}`) {
        return { status: 200, body: { sha: validCheckoutSha } };
      }
      if (pathname === '/repos/actions/checkout/git/ref/tags/v7.0.1') {
        return {
          status: 200,
          body: {
            ref: 'refs/tags/v7.0.1',
            object: { type: 'commit', sha: validCheckoutSha },
          },
        };
      }
      if (pathname === `/repos/github/codeql-action/commits/${validCodeqlSha}`) {
        return { status: 200, body: { sha: validCodeqlSha } };
      }
      if (pathname === '/repos/github/codeql-action/git/ref/tags/v4.39.3') {
        return {
          status: 200,
          body: {
            ref: 'refs/tags/v4.39.3',
            object: { type: 'commit', sha: validCodeqlSha },
          },
        };
      }
      if (pathname === `/repos/actions/attest-build-provenance/commits/${brokenAttestSha}`) {
        return {
          status: 422,
          body: { message: `No commit found for SHA: ${brokenAttestSha}` },
        };
      }
      return { status: 404, body: { message: 'Not Found' } };
    };

    mswServer.use(
      mswHttp.get(`${inProcessApiBase}/*`, ({ request }) => {
        const pathname = new URL(request.url).pathname;
        requestedPaths.push(pathname);
        authHeaders.push(request.headers.get('authorization'));
        const mocked = routeBaselineUpstreamApi(pathname);
        return HttpResponse.json(mocked.body, { status: mocked.status });
      })
    );

    const server = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const mocked = routeBaselineUpstreamApi(pathname);
      res.writeHead(mocked.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(mocked.body));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const cliApiBaseUrl = `http://127.0.0.1:${port}`;

    try {
      fs.writeFileSync(
        path.join(workflowsDir, 'upstream-check.yml'),
        [
          'name: Upstream Verification',
          'on:',
          '  push:',
          'permissions:',
          '  contents: read',
          'jobs:',
          '  publish:',
          '    runs-on: ubuntu-latest',
          '    timeout-minutes: 10',
          '    steps:',
          `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
          '        with:',
          '          persist-credentials: false',
          `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
          '        with:',
          '          persist-credentials: false',
          `      - uses: github/codeql-action/upload-sarif@${validCodeqlSha} # v4.39.3`,
          `      - uses: actions/attest-build-provenance@${brokenAttestSha} # v2.2.3`,
          '',
        ].join('\n')
      );

      // Default offline check passes syntactically valid 40-char SHA + # v... comment without HTTP calls
      expect(checkActionPins(workflowsDir).violations).toEqual([]);
      expect(requestedPaths).toEqual([]);

      // Programmatic --verify-upstream deduplicates pins, forwards Bearer token, and flags HTTP 422 SHA
      const upstreamRes = await verifyUpstreamActionPins(workflowsDir, {
        apiBaseUrl: inProcessApiBase,
        token: 'ghs_mock_ci_token',
      });
      expect(upstreamRes.verifiedPins).toBe(3);
      expect(requestedPaths).toEqual([
        `/repos/actions/checkout/commits/${validCheckoutSha}`,
        '/repos/actions/checkout/git/ref/tags/v7.0.1',
        `/repos/github/codeql-action/commits/${validCodeqlSha}`,
        '/repos/github/codeql-action/git/ref/tags/v4.39.3',
        `/repos/actions/attest-build-provenance/commits/${brokenAttestSha}`,
      ]);
      expect(authHeaders.every((header) => header === 'Bearer ghs_mock_ci_token')).toBe(true);
      expect(upstreamRes.violations).toHaveLength(1);
      expect(upstreamRes.violations[0]).toMatchObject({
        filePath: '.github/workflows/upstream-check.yml',
        lineNumber: 18,
        actionRef: `actions/attest-build-provenance@${brokenAttestSha}`,
      });
      expect(upstreamRes.violations[0].reason).toContain(
        `Upstream commit "${brokenAttestSha}" does not exist in "actions/attest-build-provenance" (HTTP 422)`
      );

      // CLI --verify-upstream exits non-zero and prints remediation on nonexistent upstream SHA
      const cliFail = await new Promise<{ status: number | null; stderr: string }>((resolve, reject) => {
        let stderr = '';
        const child = spawn(
          process.execPath,
          [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--verify-upstream'],
          {
            cwd: tempDir,
            env: {
              ...process.env,
              GITHUB_API_URL: cliApiBaseUrl,
              GITHUB_TOKEN: 'ghs_mock_ci_token',
            },
          }
        );
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.on('error', reject);
        child.on('close', (code) => resolve({ status: code, stderr }));
      });
      expect(cliFail.status).toBe(1);
      expect(cliFail.stderr).toContain('does not exist in "actions/attest-build-provenance" (HTTP 422)');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces AST policies for persist-credentials, PR runtime/write tokens, || bypasses, write-scoped PR checkouts, rollback_environment, shared release caches, and curl --location webhooks', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'ci.yml'),
      [
        'name: Insecure CI',
        'on:',
        '  pull_request:',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    permissions:',
        '      contents: read',
        '      pull-requests: write',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '      - run: npm ci',
        '      - uses: crazy-max/ghaction-github-runtime@04d248b84655b509d8c44dc1d6f990c879747487 # v4.0.0',
        '  checkout-only-write:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        "    if: github.event_name != 'pull_request' || github.ref == 'refs/heads/main'",
        '    permissions:',
        '      contents: read',
        '      issues: write',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '        with:',
        '          persist-credentials: false',
        '      - run: tar --no-same-owner --no-same-permissions -xf /ctx/deps.tar -C /',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'deploy-provider.yml'),
      [
        'name: Insecure Deploy Provider',
        'on:',
        '  workflow_dispatch:',
        '    inputs:',
        '      rollback_environment:',
        '        type: string',
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        "    environment: ${{ inputs.rollback_environment || inputs.environment || 'production' }}",
        '    steps:',
        '      - env:',
        '          DEPLOY_WEBHOOK_URL: ${{ secrets.DEPLOY_WEBHOOK_URL }}',
        '        run: |',
        '          curl --silent --show-error --location --fail-with-body \\',
        '            -X POST "$DEPLOY_WEBHOOK_URL" -d "$PAYLOAD"',
        '      - env:',
        '          DEPLOY_WEBHOOK_URL: ${{ secrets.DEPLOY_WEBHOOK_URL }}',
        '        run: |',
        '          curl -fsSL -X POST "$DEPLOY_WEBHOOK_URL" -H "X-Deploy-Signature-256: sha256=abc"',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'publish-artifact.yml'),
      [
        'name: Insecure Publish Artifact',
        'on:',
        '  workflow_dispatch:',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 20',
        '    steps:',
        '      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0',
        '        with:',
        '          path: /tmp/buildkit-mounts/deps',
        "          key: buildkit-deps-amd64-${{ hashFiles('package-lock.json') }}",
        '          restore-keys: |',
        '            buildkit-deps-amd64-',
        '      - uses: docker/build-push-action@c3c9e263c25d99ce0380d002d59b67737d91b0dc # v7.4.0',
        '        with:',
        '          context: .',
        '          cache-from: type=gha,scope=app-amd64',
        '          cache-to: type=gha,scope=app-amd64,mode=max',
        '      - env:',
        '          GHA_CACHE_SCOPE: app-amd64',
        '        run: node scripts/test-container.mjs',
        '      - run: tar -xf /ctx/deps.tar -C /',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    const reasons = violations.map((v) => v.reason);
    expect(reasons.some((r) => r.includes('with.persist-credentials: false'))).toBe(true);
    expect(reasons.some((r) => r.includes('crazy-max/ghaction-github-runtime must be guarded'))).toBe(true);
    expect(reasons.some((r) => r.includes('executes npm install/ci on pull_request while holding write permissions'))).toBe(true);
    expect(
      reasons.some((r) =>
        r.includes('Job "checkout-only-write" executes actions/checkout on pull_request while holding write permissions')
      )
    ).toBe(true);
    expect(
      reasons.some((r) =>
        r.includes('BuildKit cache archive extraction in ci.yml must run "validate_cache_archive"')
      )
    ).toBe(true);
    expect(reasons.some((r) => r.includes('"rollback_environment" must not be exposed on workflow_dispatch'))).toBe(true);
    expect(reasons.some((r) => r.includes('references rollback_environment without guarding on "github.event_name == \'workflow_call\'"'))).toBe(true);
    expect(
      reasons.filter((r) => r.includes('invokes curl with "--location" / "-L" redirect following')).length
    ).toBe(2);
    expect(reasons.some((r) => r.includes('"release-" namespaced cache key'))).toBe(true);
    expect(reasons.some((r) => r.includes('omit prefix "restore-keys"'))).toBe(true);
    expect(
      reasons.some((r) =>
        r.includes('docker/build-push-action "cache-from" in publish-artifact.yml must isolate BuildKit GitHub Actions caches under a "scope=release-..."')
      )
    ).toBe(true);
    expect(
      reasons.some((r) =>
        r.includes('docker/build-push-action "cache-to" in publish-artifact.yml must isolate BuildKit GitHub Actions caches under a "scope=release-..."')
      )
    ).toBe(true);
    expect(
      reasons.some((r) =>
        r.includes('GHA_CACHE_SCOPE in publish-artifact.yml must use a "release-" namespaced cache scope')
      )
    ).toBe(true);
    expect(reasons.some((r) => r.includes('--no-same-owner --no-same-permissions'))).toBe(true);
  });

  it('rejects unsupported concurrency.queue keys and actions/deploy-pages jobs without github-pages concurrency', () => {
    const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    const validDeployPagesSha = '368f82528645a54fb793d4d04e342629a3f51346';

    fs.writeFileSync(
      path.join(workflowsDir, 'invalid-queues.yml'),
      [
        'name: Unsupported Queue Policies',
        'on:',
        '  push:',
        '    branches: [ main ]',
        'permissions:',
        '  contents: read',
        'concurrency:',
        '  group: ${{ github.workflow }}-${{ github.ref }}',
        '  cancel-in-progress: false',
        '  queue: max',
        'jobs:',
        '  job-with-queue:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    concurrency:',
        '      group: custom-job-lock',
        '      cancel-in-progress: false',
        '      queue: single',
        '    steps:',
        '      - run: echo "bad"',
        '  deploy-docs:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    concurrency:',
        '      group: wrong-pages-group',
        '      cancel-in-progress: false',
        '    steps:',
        `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '        with:',
        '          persist-credentials: false',
        `      - uses: actions/deploy-pages@${validDeployPagesSha} # v5.0.1`,
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/workflows/invalid-queues.yml',
          actionRef: 'concurrency',
          reason: expect.stringContaining('Unsupported concurrency.queue key'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/invalid-queues.yml',
          actionRef: 'jobs.job-with-queue.concurrency',
          reason: expect.stringContaining('Unsupported jobs.job-with-queue.concurrency.queue key'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/invalid-queues.yml',
          actionRef: `actions/deploy-pages@${validDeployPagesSha}`,
          reason: expect.stringContaining(
            'Job "deploy-docs" uses actions/deploy-pages without "github-pages" concurrency'
          ),
        }),
      ])
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'cancelling-pages.yml'),
      [
        'name: Cancelling Pages Job',
        'on:',
        '  pull_request:',
        'permissions:',
        '  contents: read',
        'concurrency:',
        '  group: pr-${{ github.ref }}',
        '  cancel-in-progress: true',
        'jobs:',
        '  deploy-docs:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    concurrency:',
        '      group: github-pages',
        '      cancel-in-progress: true',
        '    steps:',
        `      - uses: actions/deploy-pages@${validDeployPagesSha} # v5.0.1`,
        '',
      ].join('\n')
    );

    const cancellingRes = checkActionPins(workflowsDir);
    const cancellingFileViolations = cancellingRes.violations.filter(
      (v) => v.filePath === '.github/workflows/cancelling-pages.yml'
    );
    expect(cancellingFileViolations).toHaveLength(1);
    expect(cancellingFileViolations[0]).toMatchObject({
      actionRef: `actions/deploy-pages@${validDeployPagesSha}`,
      reason: expect.stringContaining(
        'Job "deploy-docs" uses actions/deploy-pages without "github-pages" concurrency'
      ),
    });

    fs.rmSync(path.join(workflowsDir, 'invalid-queues.yml'));
    fs.rmSync(path.join(workflowsDir, 'cancelling-pages.yml'));

    fs.writeFileSync(
      path.join(workflowsDir, 'compliant-queues.yml'),
      [
        'name: Compliant Concurrency & Pages Workflow',
        'on:',
        '  push:',
        '    branches: [ main ]',
        '  pull_request:',
        'permissions:',
        '  contents: read',
        'concurrency:',
        "  group: ${{ github.event_name == 'pull_request' && format('CI-{0}', github.ref) || format('CI-{0}-{1}-{2}', github.ref, github.run_id, github.run_attempt) }}",
        "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}",
        'jobs:',
        '  pr-lint:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    concurrency:',
        '      group: pr-lint-${{ github.ref }}',
        '      cancel-in-progress: true',
        '    steps:',
        '      - run: echo "ok"',
        '  isolated-run:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    concurrency:',
        '      group: isolated-${{ github.ref }}-${{ github.run_id }}',
        '      cancel-in-progress: false',
        '    steps:',
        '      - run: echo "ok"',
        '  deploy-docs:',
        '    if: github.ref == \'refs/heads/main\' && github.event_name == \'push\'',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 15',
        '    concurrency:',
        '      group: github-pages',
        '      cancel-in-progress: false',
        '    steps:',
        `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '        with:',
        '          persist-credentials: false',
        `      - uses: actions/deploy-pages@${validDeployPagesSha} # v5.0.1`,
        '',
      ].join('\n')
    );

    expect(checkActionPins(workflowsDir).violations).toEqual([]);

    const cliPositionalPass = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, path.join(workflowsDir, 'compliant-queues.yml')],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(cliPositionalPass.status).toBe(0);

    const cliUnknownFlag = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '--unknown-flag'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(cliUnknownFlag.status).toBe(1);
  });

  it('evaluates quoted format() and event_name expressions in linear time without ReDoS backtracking', () => {
    const repeatedEscapes = '\\!'.repeat(5000);
    const start = performance.now();

    expect(
      groupIsolatesTriggerByRunId(
        `\${{ (github.event_name == "pull_request" && format("${repeatedEscapes}\\"{0}", github.run_id)) || format("CI-{0}-{1}", github.ref, github.run_id) }}`,
        'pull_request'
      )
    ).toBe(true);
    expect(
      groupIsolatesTriggerByRunId(
        `\${{ (inputs.flag && format("${repeatedEscapes}\n")) || github.run_id }}`,
        'push'
      )
    ).toBe(false);
    expect(
      groupIsolatesTriggerByRunId(
        `\${{ format("${repeatedEscapes}\\") || format(" || github.run_id }}`,
        'push'
      )
    ).toBe(false);
    expect(
      groupIsolatesTriggerByRunId(
        "${{ (inputs.flag && format('CI-{0}') == format('other')) || format('CI-{0}-{1}', github.ref, github.run_id) }}",
        'workflow_dispatch'
      )
    ).toBe(false);
    expect(
      evaluateConditionForTrigger(
        `\${{ github.event_name == "${repeatedEscapes}" }}`,
        'pull_request'
      )
    ).toBe('false');
    expect(
      evaluateConditionForTrigger(
        `\${{ "${repeatedEscapes}" != github.event_name }}`,
        'pull_request'
      )
    ).toBe('true');

    expect(performance.now() - start).toBeLessThan(200);
  });

  it('rejects runs-on jobs with missing, non-integer, zero, negative, or over-60 timeout-minutes and invalid step timeouts', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'invalid-timeouts.yml'),
      [
        'name: Invalid Timeouts',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  missing-timeout:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: echo "missing"',
        '  float-timeout:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 12.5',
        '    steps:',
        '      - run: echo "float"',
        '  string-timeout:',
        '    runs-on: ubuntu-latest',
        "    timeout-minutes: '10'",
        '    steps:',
        '      - run: echo "string"',
        '  null-timeout:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes:',
        '    steps:',
        '      - run: echo "null"',
        '  zero-timeout:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 0',
        '    steps:',
        '      - run: echo "zero"',
        '  negative-timeout:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: -5',
        '    steps:',
        '      - run: echo "negative"',
        '  over-max-timeout:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 61',
        '    steps:',
        '      - run: echo "over-60"',
        '  step-budget-overflow:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - name: Equal to job timeout',
        '        timeout-minutes: 10',
        '        run: echo "equal"',
        '      - name: Exceeds job timeout',
        '        timeout-minutes: 15',
        '        run: echo "exceeds"',
        '      - name: Zero step timeout',
        '        timeout-minutes: 0',
        '        run: echo "zero-step"',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toEqual([
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 7,
        actionRef: 'jobs.missing-timeout.timeout-minutes',
        reason: expect.stringContaining(
          'Job "missing-timeout" with runs-on must set an explicit integer "timeout-minutes" between 1 and 60'
        ),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 13,
        actionRef: 'jobs.float-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got 12.5)'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 18,
        actionRef: 'jobs.string-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got "10")'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 23,
        actionRef: 'jobs.null-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got null)'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 28,
        actionRef: 'jobs.zero-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got 0)'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 33,
        actionRef: 'jobs.negative-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got -5)'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 38,
        actionRef: 'jobs.over-max-timeout.timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got 61)'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 46,
        actionRef: 'jobs.step-budget-overflow.steps[0].timeout-minutes',
        reason: expect.stringContaining('strictly less than enclosing job "timeout-minutes: 10"'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 49,
        actionRef: 'jobs.step-budget-overflow.steps[1].timeout-minutes',
        reason: expect.stringContaining('strictly less than enclosing job "timeout-minutes: 10"'),
      }),
      expect.objectContaining({
        filePath: '.github/workflows/invalid-timeouts.yml',
        lineNumber: 52,
        actionRef: 'jobs.step-budget-overflow.steps[2].timeout-minutes',
        reason: expect.stringContaining('integer between 1 and 60 (got 0)'),
      }),
    ]);

    const cliResult = spawnSync(process.execPath, [TSX_CLI_PATH, CHECK_SCRIPT_PATH], {
      cwd: tempDir,
      encoding: 'utf8',
    });
    expect(cliResult.status).toBe(1);
    expect(cliResult.stderr).toContain('.github/workflows/invalid-timeouts.yml:7');
    expect(cliResult.stderr).toContain(
      'Job "missing-timeout" with runs-on must set an explicit integer "timeout-minutes" between 1 and 60'
    );
    expect(cliResult.stderr).toContain(
      'Every runs-on job must declare an integer "timeout-minutes" between 1 and 60'
    );
  });

  it('accepts reusable workflow caller jobs without runs-on or timeout-minutes and verifies live workflow timeout budgets', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'db-migrate.yml'),
      [
        'name: DB Migrate',
        'on: [workflow_call]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  migrate:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - run: echo "migrate"',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(workflowsDir, 'deploy-provider.yml'),
      [
        'name: Deploy Provider',
        'on: [workflow_call]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - run: echo "deploy"',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'reusable-caller.yml'),
      [
        'name: Reusable Caller Workflow',
        'on:',
        '  workflow_call:',
        '    secrets:',
        '      DATABASE_URL:',
        '        required: true',
        '      GCP_PROJECT_ID:',
        '        required: false',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  database-migration:',
        '    uses: ./.github/workflows/db-migrate.yml',
        '    with:',
        '      environment: staging',
        '    secrets:',
        '      DATABASE_URL: ${{ secrets.DATABASE_URL }}',
        '  deploy-provider:',
        '    needs: [database-migration]',
        '    uses: ./.github/workflows/deploy-provider.yml',
        '    with:',
        '      environment: staging',
        '    secrets:',
        '      GCP_PROJECT_ID: ${{ secrets.GCP_PROJECT_ID }}',
        '  min-bound:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 1',
        '    steps:',
        '      - run: echo "min"',
        '  max-bound:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 60',
        '    steps:',
        '      - name: Bounded step',
        '        timeout-minutes: 59',
        '        run: echo "max"',
        '',
      ].join('\n')
    );

    expect(checkActionPins(workflowsDir).violations).toEqual([]);

    // Verify all live runner jobs (including ci-complete), 5-minute rollback cap, and step < job timeout invariant
    const liveWorkflowNames = fs
      .readdirSync(LIVE_WORKFLOWS_DIR)
      .filter((name) => name.endsWith('.yml') || name.endsWith('.yaml'))
      .sort();

    let runnerJobCount = 0;
    let reusableCallerJobCount = 0;
    let configuredStepTimeoutCount = 0;

    for (const fileName of liveWorkflowNames) {
      const content = fs.readFileSync(path.join(LIVE_WORKFLOWS_DIR, fileName), 'utf8');
      const doc = parseDocument(content, { version: '1.2', strict: true });
      expect(doc.errors).toEqual([]);
      expect(isMap(doc.contents)).toBe(true);
      if (!isMap(doc.contents)) continue;

      const jobsNode: unknown = doc.contents.get('jobs', true);
      if (!isMap(jobsNode)) continue;

      for (const jobPair of jobsNode.items) {
        if (!isPair(jobPair) || !isScalar(jobPair.key) || !isMap(jobPair.value)) continue;
        const jobMap = jobPair.value;

        if (!jobMap.has('runs-on')) {
          expect(jobMap.has('uses')).toBe(true);
          reusableCallerJobCount += 1;
          continue;
        }

        runnerJobCount += 1;
        const jobTimeoutNode: unknown = jobMap.get('timeout-minutes', true);
        expect(isScalar(jobTimeoutNode)).toBe(true);
        if (!isScalar(jobTimeoutNode)) continue;

        const jobTimeout = jobTimeoutNode.value;
        expect(typeof jobTimeout).toBe('number');
        expect(Number.isInteger(jobTimeout)).toBe(true);
        expect(jobTimeout).toBeGreaterThanOrEqual(1);
        expect(jobTimeout).toBeLessThanOrEqual(60);

        if (fileName === 'rollback.yml') {
          expect(jobTimeout).toBeLessThanOrEqual(5);
        }

        const stepsNode: unknown = jobMap.get('steps', true);
        if (!isSeq(stepsNode)) continue;
        for (const stepNode of stepsNode.items) {
          if (!isMap(stepNode) || !stepNode.has('timeout-minutes')) continue;
          configuredStepTimeoutCount += 1;
          const stepTimeoutNode: unknown = stepNode.get('timeout-minutes', true);
          expect(isScalar(stepTimeoutNode)).toBe(true);
          if (!isScalar(stepTimeoutNode)) continue;
          expect(typeof stepTimeoutNode.value).toBe('number');
          expect(Number.isInteger(stepTimeoutNode.value)).toBe(true);
          expect(stepTimeoutNode.value).toBeGreaterThanOrEqual(1);
          expect(stepTimeoutNode.value).toBeLessThan(jobTimeout as number);
        }
      }
    }

    expect(runnerJobCount).toBeGreaterThanOrEqual(24);
    expect(reusableCallerJobCount).toBeGreaterThan(0);
    expect(configuredStepTimeoutCount).toBeGreaterThan(0);
  });

  it('scopes workflow scans to passed CLI .yml/.yaml paths while preserving full directory scanning with zero file arguments', () => {
    const cleanPath = path.join(workflowsDir, 'clean.yml');
    const brokenDraftPath = path.join(workflowsDir, 'broken-draft.yml');

    fs.writeFileSync(
      cleanPath,
      [
        'name: Clean Workflow',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '        with:',
        '          persist-credentials: false',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      brokenDraftPath,
      [
        'name: Broken Draft Workflow',
        'on: [push]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  bad:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '',
      ].join('\n')
    );

    // Scoped CLI call on clean.yml ignores broken-draft.yml
    const scopedPass = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/clean.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedPass.status).toBe(0);
    expect(scopedPass.stdout).toContain('All 1 workflow file(s) parse cleanly');

    // Scoped CLI call on a deleted workflow path falls back to full scan (catching broken-draft.yml)
    const deletedWithBrokenPeer = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/deleted-workflow.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(deletedWithBrokenPeer.status).toBe(1);
    expect(deletedWithBrokenPeer.stderr).toContain('.github/workflows/broken-draft.yml');

    // Scoped CLI call on broken-draft.yml fails
    const scopedFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, brokenDraftPath],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedFail.status).toBe(1);
    expect(scopedFail.stderr).toContain('.github/workflows/broken-draft.yml');

    // Zero file arguments preserves full-repository workflow scan
    const fullScanFail = spawnSync(process.execPath, [TSX_CLI_PATH, CHECK_SCRIPT_PATH], {
      cwd: tempDir,
      encoding: 'utf8',
    });
    expect(fullScanFail.status).toBe(1);
    expect(fullScanFail.stderr).toContain('.github/workflows/broken-draft.yml');

    // Removing broken-draft.yml: deleting a workflow referenced by a caller fails full scan, while unreferenced deletion passes
    fs.rmSync(brokenDraftPath);
    const danglingCallerPath = path.join(workflowsDir, 'dangling-caller.yml');
    fs.writeFileSync(
      danglingCallerPath,
      [
        'name: Dangling Caller',
        'on: [push]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  call-deleted:',
        '    uses: ./.github/workflows/deleted-workflow.yml',
        '',
      ].join('\n')
    );
    const deletedCalledFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/deleted-workflow.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(deletedCalledFail.status).toBe(1);
    expect(deletedCalledFail.stderr).toContain('./.github/workflows/deleted-workflow.yml');

    fs.rmSync(danglingCallerPath);
    const deletedUnreferencedPass = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/deleted-workflow.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(deletedUnreferencedPass.status).toBe(0);
    expect(deletedUnreferencedPass.stdout).toContain('All 1 workflow file(s) parse cleanly');

    // Scoped CLI call propagates workflow_run across local workflow_call peers in both directions
    const callerPath = path.join(workflowsDir, 'scoped-caller.yml');
    const calleePath = path.join(workflowsDir, 'scoped-callee.yml');
    fs.writeFileSync(
      callerPath,
      [
        'name: Scoped Untrusted Caller',
        'on:',
        '  workflow_run:',
        '    workflows: [CI]',
        '    types: [completed]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  invoke:',
        '    permissions:',
        '      contents: read',
        '      packages: write',
        '    uses: ./.github/workflows/scoped-callee.yml',
        '',
      ].join('\n')
    );
    fs.writeFileSync(
      calleePath,
      [
        'name: Scoped Reusable Callee',
        'on:',
        '  workflow_call:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  unsafe-write:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    permissions:',
        '      contents: read',
        '      packages: write',
        '    steps:',
        '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
        '        with:',
        '          persist-credentials: false',
        '',
      ].join('\n')
    );

    const scopedCalleeFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/scoped-callee.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedCalleeFail.status).toBe(1);
    expect(scopedCalleeFail.stderr).toContain(
      'workflow_run (via workflow_call from scoped-caller.yml)'
    );

    const scopedCallerFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/scoped-caller.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedCallerFail.status).toBe(1);
    expect(scopedCallerFail.stderr).toContain(
      'workflow_run (via workflow_call from scoped-caller.yml)'
    );
  });

  it('dispatches scoped composite actions to composite evaluation, supports mixed arguments, preserves deleted-target fallback, and collects pins for --verify-upstream', async () => {
    const cleanActionDir = path.join(tempDir, '.github', 'actions', 'clean-action');
    const brokenActionDir = path.join(tempDir, '.github', 'actions', 'broken-action');
    const malformedActionDir = path.join(tempDir, '.github', 'actions', 'malformed-action');
    fs.mkdirSync(cleanActionDir, { recursive: true });
    fs.mkdirSync(brokenActionDir, { recursive: true });
    fs.mkdirSync(malformedActionDir, { recursive: true });

    const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    const brokenCacheSha = '1111111111111111111111111111111111111111';

    const cleanActionPath = path.join(cleanActionDir, 'action.yml');
    fs.writeFileSync(
      cleanActionPath,
      [
        'name: Clean Composite Action',
        'description: Clean test action',
        'inputs:',
        '  greeting:',
        '    required: false',
        '    default: hello',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '      with:',
        '        persist-credentials: false',
        '    - name: Safe echo',
        '      shell: bash',
        '      env:',
        '        GREETING: ${{ inputs.greeting }}',
        '      run: echo "$GREETING"',
        '',
      ].join('\n')
    );

    const brokenActionPath = path.join(brokenActionDir, 'action.yml');
    fs.writeFileSync(
      brokenActionPath,
      [
        'name: Broken Composite Action',
        'description: Violates SHA pin, persist-credentials, and run interpolation rules',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: actions/setup-node@v4',
        `    - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '    - name: Unsafe interpolation',
        '      shell: bash',
        '      run: echo "${{ inputs.greeting }}"',
        '',
      ].join('\n')
    );

    const malformedActionPath = path.join(malformedActionDir, 'action.yml');
    fs.writeFileSync(malformedActionPath, 'name: [unterminated\n');

    const cleanWorkflowPath = path.join(workflowsDir, 'clean-workflow.yml');
    fs.writeFileSync(
      cleanWorkflowPath,
      [
        'name: Clean Workflow',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        `      - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '        with:',
        '          persist-credentials: false',
        '',
      ].join('\n')
    );

    const brokenWorkflowPath = path.join(workflowsDir, 'broken-workflow.yml');
    fs.writeFileSync(
      brokenWorkflowPath,
      [
        'name: Broken Workflow',
        'on: [push]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  bad:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '',
      ].join('\n')
    );

    // 1. Scoped clean composite action passes even while broken workflow & broken action exist
    const scopedCleanPass = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/clean-action/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedCleanPass.status).toBe(0);
    expect(scopedCleanPass.stdout).toContain('All 1 workflow file(s) parse cleanly');

    // 2. Scoped broken composite action fails and reports SHA, persist-credentials, and run interpolation violations
    const scopedBrokenFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/broken-action/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedBrokenFail.status).toBe(1);
    expect(scopedBrokenFail.stderr).toContain('.github/actions/broken-action/action.yml');
    expect(scopedBrokenFail.stderr).toContain('actions/setup-node@v4');
    expect(scopedBrokenFail.stderr).toContain('persist-credentials: false');
    expect(scopedBrokenFail.stderr).toContain('interpolates "${{ ... }}" directly inside a "run" script');

    // 3. Scoped composite action with YAML syntax error reports parse error via evaluateCompositeActionRecord
    const scopedMalformedFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/malformed-action/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedMalformedFail.status).toBe(1);
    expect(scopedMalformedFail.stderr).toContain('.github/actions/malformed-action/action.yml');
    expect(scopedMalformedFail.stderr).toContain('YAML 1.2 parse error');

    // 4. Mixed workflow + composite action arguments evaluate both
    const mixedCleanPass = spawnSync(
      process.execPath,
      [
        TSX_CLI_PATH,
        CHECK_SCRIPT_PATH,
        '.github/workflows/clean-workflow.yml',
        '.github/actions/clean-action/action.yml',
      ],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(mixedCleanPass.status).toBe(0);
    expect(mixedCleanPass.stdout).toContain('All 2 workflow file(s) parse cleanly');

    const mixedBrokenCompositeFail = spawnSync(
      process.execPath,
      [
        TSX_CLI_PATH,
        CHECK_SCRIPT_PATH,
        '.github/workflows/clean-workflow.yml',
        '.github/actions/broken-action/action.yml',
      ],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(mixedBrokenCompositeFail.status).toBe(1);
    expect(mixedBrokenCompositeFail.stderr).toContain('.github/actions/broken-action/action.yml');

    const mixedBrokenWorkflowFail = spawnSync(
      process.execPath,
      [
        TSX_CLI_PATH,
        CHECK_SCRIPT_PATH,
        '.github/workflows/broken-workflow.yml',
        '.github/actions/clean-action/action.yml',
      ],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(mixedBrokenWorkflowFail.status).toBe(1);
    expect(mixedBrokenWorkflowFail.stderr).toContain('.github/workflows/broken-workflow.yml');

    // 5. Deleted composite action triggers full-scan fallback to catch dangling workflow references
    fs.rmSync(brokenWorkflowPath);
    fs.rmSync(brokenActionDir, { recursive: true, force: true });
    fs.rmSync(malformedActionDir, { recursive: true, force: true });
    const danglingCompositeCallerPath = path.join(workflowsDir, 'dangling-composite-caller.yml');
    fs.writeFileSync(
      danglingCompositeCallerPath,
      [
        'name: Dangling Composite Caller',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  verify:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/deleted-action',
        '',
      ].join('\n')
    );
    const deletedCompositeFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/deleted-action/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(deletedCompositeFail.status).toBe(1);
    expect(deletedCompositeFail.stderr).toContain('./.github/actions/deleted-action');

    // 6. Scoped --verify-upstream collects and verifies pinned actions from composite actions
    const upstreamActionDir = path.join(tempDir, '.github', 'actions', 'upstream-action');
    fs.mkdirSync(upstreamActionDir, { recursive: true });
    fs.writeFileSync(
      path.join(upstreamActionDir, 'action.yml'),
      [
        'name: Upstream Composite Action',
        'description: Verifies upstream pins in composite actions',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '      with:',
        '        persist-credentials: false',
        `    - uses: actions/cache@${brokenCacheSha} # v4.2.3`,
        '',
      ].join('\n')
    );

    const requestedPaths: string[] = [];
    const mockApiBase = 'https://mock-github-api.test';
    mswServer.use(
      mswHttp.get(`${mockApiBase}/repos/:owner/:repo/commits/:sha`, ({ params }) => {
        const reqPath = `/repos/${String(params.owner)}/${String(params.repo)}/commits/${String(params.sha)}`;
        requestedPaths.push(reqPath);
        if (params.owner === 'actions' && params.repo === 'checkout' && params.sha === validCheckoutSha) {
          return HttpResponse.json({ sha: validCheckoutSha }, { status: 200 });
        }
        return HttpResponse.json({ message: 'No commit found for SHA' }, { status: 422 });
      }),
      mswHttp.get(`${mockApiBase}/repos/:owner/:repo/git/ref/tags/:tag`, ({ params }) => {
        const reqPath = `/repos/${String(params.owner)}/${String(params.repo)}/git/ref/tags/${String(params.tag)}`;
        requestedPaths.push(reqPath);
        if (params.owner === 'actions' && params.repo === 'checkout' && params.tag === 'v7.0.1') {
          return HttpResponse.json(
            { object: { type: 'commit', sha: validCheckoutSha } },
            { status: 200 }
          );
        }
        return HttpResponse.json({ message: 'Not Found' }, { status: 404 });
      })
    );

    const upstreamRes = await verifyUpstreamActionPins(
      workflowsDir,
      {
        apiBaseUrl: mockApiBase,
        token: 'ghs_mock_ci_token',
      },
      ['.github/actions/upstream-action/action.yml']
    );
    expect(upstreamRes.verifiedPins).toBe(2);
    expect(requestedPaths).toEqual([
      `/repos/actions/checkout/commits/${validCheckoutSha}`,
      '/repos/actions/checkout/git/ref/tags/v7.0.1',
      `/repos/actions/cache/commits/${brokenCacheSha}`,
    ]);
    expect(upstreamRes.violations).toHaveLength(1);
    expect(upstreamRes.violations[0]).toMatchObject({
      filePath: '.github/actions/upstream-action/action.yml',
      actionRef: `actions/cache@${brokenCacheSha}`,
    });
    expect(upstreamRes.violations[0].reason).toContain(
      `Upstream commit "${brokenCacheSha}" does not exist in "actions/cache" (HTTP 422)`
    );
  });

  it('rejects secrets context references inside job-level and step-level if conditionals', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'invalid-secrets-if.yml'),
      [
        'name: Invalid Secrets If',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  bad-job:',
        "    if: secrets.DEPLOY_TOKEN != ''",
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 5',
        '    steps:',
        '      - name: Bad Step',
        "        if: secrets.DOCKERHUB_USERNAME != '' && secrets.DOCKERHUB_TOKEN != ''",
        '        run: echo "bad"',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    const messages = violations.map((v) => v.reason);
    expect(
      messages.some((m) => m.includes('Job "bad-job" references the "secrets" context inside "if:"'))
    ).toBe(true);
    expect(
      messages.some((m) =>
        m.includes('Step 1 in job "bad-job" references the "secrets" context inside "if:"')
      )
    ).toBe(true);
  });

  it('enforces a top-level non-canceling concurrency block on deploy.yml', () => {
    const deployPath = path.join(workflowsDir, 'deploy.yml');
    const baseDeploy = [
      'name: Release Pipeline',
      'on:',
      '  workflow_dispatch:',
      'permissions:',
      '  contents: read',
    ];
    const deployJobs = [
      'jobs:',
      '  gate:',
      '    runs-on: ubuntu-latest',
      '    timeout-minutes: 5',
      '    steps:',
      '      - run: echo "ok"',
      '',
    ];

    // 1. Missing top-level concurrency fails
    fs.writeFileSync(deployPath, [...baseDeploy, ...deployJobs].join('\n'));
    const missingRes = checkActionPins(workflowsDir);
    expect(
      missingRes.violations.some(
        (v) =>
          v.actionRef === 'concurrency' &&
          v.reason.includes('deploy.yml must define a top-level non-canceling "concurrency:" block')
      )
    ).toBe(true);

    // 2. Canceling concurrency (cancel-in-progress: true) fails
    fs.writeFileSync(
      deployPath,
      [
        ...baseDeploy,
        'concurrency:',
        '  group: release-pipeline',
        '  cancel-in-progress: true',
        ...deployJobs,
      ].join('\n')
    );
    const cancelingRes = checkActionPins(workflowsDir);
    expect(
      cancelingRes.violations.some(
        (v) =>
          v.actionRef === 'concurrency.cancel-in-progress' &&
          v.reason.includes('cancel-in-progress: false')
      )
    ).toBe(true);

    // 3. Non-canceling concurrency with shared group passes
    fs.writeFileSync(
      deployPath,
      [
        ...baseDeploy,
        'concurrency:',
        '  group: release-pipeline',
        '  cancel-in-progress: false',
        ...deployJobs,
      ].join('\n')
    );
    expect(checkActionPins(workflowsDir).violations).toEqual([]);
  });

  it('rejects GCP_SA_KEY declarations, passthroughs, and credentials_json usage across workflows', () => {
    fs.writeFileSync(
      path.join(workflowsDir, 'static-gcp-key.yml'),
      [
        'name: Static GCP Key Workflow',
        'on:',
        '  workflow_call:',
        '    secrets:',
        '      GCP_SA_KEY:',
        '        required: false',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - name: Auth with static key',
        '        uses: google-github-actions/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093 # v3.0.0',
        '        with:',
        '          credentials_json: ${{ secrets.GCP_SA_KEY }}',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(
      violations.some(
        (v) => v.actionRef === 'GCP_SA_KEY' && v.reason.includes('Static Google Cloud key "GCP_SA_KEY"')
      )
    ).toBe(true);
    expect(
      violations.some(
        (v) =>
          v.actionRef === 'credentials_json' &&
          v.reason.includes('Static Google Cloud key "credentials_json"')
      )
    ).toBe(true);
  });

  it('enforces github-script, DOCKER_CONFIG, tar, curl, and GCP_SA_KEY/credentials_json policies on composite actions', () => {
    const githubScriptSha = 'ed597411d8f924073f98dfc5c65a23a2325f34cd';
    const dockerLoginSha = '65827bcbf780a503db4802a746dd7ef81ee58d33';
    const gcpAuthSha = '7c6bc770dae815cd3e89ee6cdf493a5fab2cc093';

    const unsafeActionDir = path.join(tempDir, '.github', 'actions', 'unsafe-composite');
    fs.mkdirSync(unsafeActionDir, { recursive: true });
    fs.writeFileSync(
      path.join(unsafeActionDir, 'action.yml'),
      [
        'name: Unsafe Composite Action',
        'description: Exercises all five shared step policies',
        'inputs:',
        '  GCP_SA_KEY:',
        '    description: Forbidden static key input',
        '    required: false',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: Actions/GitHub-Script@${githubScriptSha} # v8.0.0`,
        '      with:',
        '        script: |',
        '          console.log("${{ inputs.greeting }}");',
        `    - uses: docker/login-action@${dockerLoginSha} # v4.1.0`,
        '      with:',
        '        registry: ghcr.io',
        '    - shell: bash',
        '      env:',
        '        GH_TOKEN: ${{ github.token }}',
        '      run: echo "$GH_TOKEN" | docker login ghcr.io -u octocat --password-stdin',
        '    - shell: bash',
        '      run: tar -xf /ctx/deps.tar -C /',
        '    - shell: bash',
        '      run: tar --no-same-owner --no-same-permissions -xf /ctx/deps.tar -C /',
        '    - shell: bash',
        '      env:',
        '        DEPLOY_WEBHOOK_URL: ${{ inputs.webhook_url }}',
        '      run: |',
        '        curl --silent --location -X POST "$DEPLOY_WEBHOOK_URL"',
        '    - shell: bash',
        '      env:',
        '        DEPLOY_WEBHOOK_URL: ${{ inputs.webhook_url }}',
        '      run: |',
        '        curl -fsSL -X POST "$DEPLOY_WEBHOOK_URL" -H "X-Deploy-Signature-256: sha256=abc"',
        `    - uses: google-github-actions/auth@${gcpAuthSha} # v3.0.0`,
        '      with:',
        '        credentials_json: ${{ inputs.GCP_SA_KEY }}',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'GCP_SA_KEY',
          reason: expect.stringContaining('Static Google Cloud key "GCP_SA_KEY"'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'credentials_json',
          reason: expect.stringContaining('Static Google Cloud key "credentials_json"'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.steps[0].with.script',
          reason: expect.stringContaining(
            'interpolates "${{ ... }}" directly inside an actions/github-script "with.script" block'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: `docker/login-action@${dockerLoginSha}`,
          reason: expect.stringContaining(
            'uses docker/login-action without binding a temporary "DOCKER_CONFIG"'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.steps[2].docker-login',
          reason: expect.stringContaining(
            'runs "docker login" without scoping credentials to a temporary "DOCKER_CONFIG"'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.tar',
          reason: expect.stringContaining('--no-same-owner --no-same-permissions'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.tar',
          reason: expect.stringContaining('validate_cache_archive'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.steps[5].curl',
          reason: expect.stringContaining('invokes curl with "--location" / "-L" redirect following'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-composite/action.yml',
          actionRef: 'runs.steps[6].curl',
          reason: expect.stringContaining('invokes curl with "--location" / "-L" redirect following'),
        }),
      ])
    );

    // Replace with compliant composite action using safe patterns for all five policies
    fs.writeFileSync(
      path.join(unsafeActionDir, 'action.yml'),
      [
        'name: Hardened Composite Action',
        'description: Compliant composite action',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: actions/github-script@${githubScriptSha} # v8.0.0`,
        '      env:',
        '        GREETING: ${{ inputs.greeting }}',
        '      with:',
        '        script: |',
        '          console.log(process.env.GREETING ?? "");',
        '    - id: docker-config',
        '      shell: bash',
        '      run: |',
        '        SCOPED_DIR="$(mktemp -d)"',
        '        chmod 700 "$SCOPED_DIR"',
        '        echo "path=${SCOPED_DIR}" >> "$GITHUB_OUTPUT"',
        `    - uses: docker/login-action@${dockerLoginSha} # v4.1.0`,
        '      env:',
        '        DOCKER_CONFIG: ${{ steps.docker-config.outputs.path }}',
        '      with:',
        '        registry: ghcr.io',
        '    - if: always()',
        '      shell: bash',
        '      env:',
        '        SCOPED_DOCKER_CONFIG: ${{ steps.docker-config.outputs.path }}',
        '      run: rm -rf "$SCOPED_DOCKER_CONFIG"',
        '    - shell: bash',
        '      env:',
        '        GH_TOKEN: ${{ github.token }}',
        '      run: |',
        '        SCOPED_DOCKER_CONFIG="$(mktemp -d)"',
        '        export DOCKER_CONFIG="$SCOPED_DOCKER_CONFIG"',
        '        trap \'rm -rf "$SCOPED_DOCKER_CONFIG"\' EXIT',
        '        echo "$GH_TOKEN" | docker login ghcr.io -u octocat --password-stdin',
        '    - shell: bash',
        '      run: |',
        '        validate_cache_archive /ctx/deps.tar',
        '        tar --no-same-owner --no-same-permissions -xf /ctx/deps.tar -C /',
        '    - shell: bash',
        '      env:',
        '        DEPLOY_WEBHOOK_URL: ${{ inputs.webhook_url }}',
        '      run: curl --silent --show-error --fail-with-body -X POST "$DEPLOY_WEBHOOK_URL"',
        '',
      ].join('\n')
    );

    expect(checkActionPins(workflowsDir).violations).toEqual([]);
  });

  it('recursively discovers nested composite actions in deterministic order, skips directory symlinks, and validates nested paths in scoped CLI runs', () => {
    const nestedYmlDir = path.join(tempDir, '.github', 'actions', 'nested', 'sub');
    const deepYamlDir = path.join(tempDir, '.github', 'actions', 'alpha', 'deep', 'leaf');
    const outsideDir = path.join(tempDir, 'outside-action');
    fs.mkdirSync(nestedYmlDir, { recursive: true });
    fs.mkdirSync(deepYamlDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    fs.writeFileSync(
      path.join(nestedYmlDir, 'action.yml'),
      [
        'name: Nested Unsafe Composite',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: tar -xf archive.tar -C /tmp',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(deepYamlDir, 'action.yaml'),
      [
        'name: Deep Unsafe Composite',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: actions/setup-node@v4 # v4.2.0',
        '',
      ].join('\n')
    );

    // Symlink pointing outside .github/actions and a cyclic symlink must both be ignored
    fs.writeFileSync(
      path.join(outsideDir, 'action.yml'),
      [
        'name: Outside Symlink Target',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: actions/checkout@v4',
        '',
      ].join('\n')
    );
    fs.symlinkSync(outsideDir, path.join(tempDir, '.github', 'actions', 'symlinked-outside'));
    fs.symlinkSync(
      path.join(tempDir, '.github', 'actions'),
      path.join(tempDir, '.github', 'actions', 'nested', 'cyclic-loop')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toEqual([
      expect.objectContaining({
        filePath: '.github/actions/alpha/deep/leaf/action.yaml',
        actionRef: 'actions/setup-node@v4',
        reason: expect.stringContaining('is not a 40-character commit SHA'),
      }),
      expect.objectContaining({
        filePath: '.github/actions/nested/sub/action.yml',
        actionRef: 'runs.tar',
        reason: expect.stringContaining('--no-same-owner --no-same-permissions'),
      }),
    ]);

    // Scoped CLI invocation validates nested composite action directly
    const scopedNestedFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/nested/sub/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedNestedFail.status).toBe(1);
    expect(scopedNestedFail.stderr).toContain('.github/actions/nested/sub/action.yml');
    expect(scopedNestedFail.stderr).toContain('--no-same-owner --no-same-permissions');
    expect(scopedNestedFail.stderr).not.toContain('.github/actions/alpha/deep/leaf/action.yaml');

    // Full CLI invocation reports both nested composite actions and updated remediation text
    const fullCliFail = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(fullCliFail.status).toBe(1);
    expect(fullCliFail.stderr).toContain('.github/actions/alpha/deep/leaf/action.yaml');
    expect(fullCliFail.stderr).toContain('.github/actions/nested/sub/action.yml');
    expect(fullCliFail.stderr).toContain('.github/actions/**/action.yml');
  });

  it('propagates caller context into local composite actions for Rules 2a, 2b, 3, and 4 and deduplicates identical caller violations', () => {
    const validCheckoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    const validRuntimeSha = '8a3c42e5aac5ba805825da76410c181273ba90b2';
    const validDeployPagesSha = '7b3c42e5aac5ba805825da76410c181273ba90b3';
    const validCacheSha = '55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
    const validBuildPushSha = '99cc8345863c7cc4c66a329aec7e433d2d1c52a8';

    const setupNodeDir = path.join(tempDir, '.github', 'actions', 'setup-node-deps');
    const setupPlaywrightDir = path.join(tempDir, '.github', 'actions', 'setup-playwright');
    const runtimeActionDir = path.join(tempDir, '.github', 'actions', 'runtime-helper');
    const deployPagesActionDir = path.join(tempDir, '.github', 'actions', 'deploy-pages-helper');
    const cacheActionDir = path.join(tempDir, '.github', 'actions', 'release-cache-helper');
    const jsActionDir = path.join(tempDir, '.github', 'actions', 'js-action');
    const dockerActionDir = path.join(tempDir, '.github', 'actions', 'docker-action');

    for (const dir of [
      setupNodeDir,
      setupPlaywrightDir,
      runtimeActionDir,
      deployPagesActionDir,
      cacheActionDir,
      jsActionDir,
      dockerActionDir,
    ]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    fs.writeFileSync(
      path.join(setupNodeDir, 'action.yml'),
      [
        'name: Setup Node Deps',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - name: Install dependencies',
        '      shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(setupPlaywrightDir, 'action.yml'),
      [
        'name: Setup Playwright',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - name: Checkout inside composite',
        `      uses: actions/checkout@${validCheckoutSha} # v7.0.1`,
        '      with:',
        '        persist-credentials: false',
        '    - name: Configure APT',
        '      shell: bash',
        '      run: bash scripts/configure-playwright-apt.sh',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(runtimeActionDir, 'action.yml'),
      [
        'name: Runtime Helper',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: crazy-max/ghaction-github-runtime@${validRuntimeSha} # v3.1.0`,
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(deployPagesActionDir, 'action.yml'),
      [
        'name: Deploy Pages Helper',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: actions/deploy-pages@${validDeployPagesSha} # v5.0.1`,
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(cacheActionDir, 'action.yml'),
      [
        'name: Release Cache Helper',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: actions/cache@${validCacheSha} # v6.1.0`,
        '      with:',
        '        path: ~/.cache/test',
        '        key: shared-cache-key',
        '        restore-keys: |',
        '          shared-cache-',
        `    - uses: docker/build-push-action@${validBuildPushSha} # v6.15.0`,
        '      with:',
        '        cache-from: type=gha,scope=shared-scope',
        '        cache-to: type=gha,mode=max,scope=ci-scope',
        '    - name: Shared env scope',
        '      shell: bash',
        '      env:',
        '        GHA_CACHE_SCOPE: shared-ci',
        '      run: echo "$GHA_CACHE_SCOPE"',
        '',
      ].join('\n')
    );

    // Non-composite local actions (JavaScript + Dockerfile) must be skipped cleanly
    fs.writeFileSync(
      path.join(jsActionDir, 'action.yml'),
      [
        'name: JS Action',
        'runs:',
        '  using: node20',
        '  main: dist/index.js',
        '',
      ].join('\n')
    );
    fs.writeFileSync(path.join(dockerActionDir, 'Dockerfile'), 'FROM alpine:3.20\n');

    fs.writeFileSync(
      path.join(workflowsDir, 'pr-write-caller.yml'),
      [
        'name: Untrusted Write Caller',
        'on: [pull_request]',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  unsafe-pr:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/setup-node-deps',
        '      - uses: ./.github/actions/setup-node-deps',
        '      - uses: ./.github/actions/setup-playwright',
        '      - uses: ./.github/actions/runtime-helper',
        '      - uses: ./.github/actions/js-action',
        '      - uses: ./.github/actions/docker-action',
        '  unsafe-pages:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    permissions:',
        '      contents: read',
        '      pages: write',
        '    steps:',
        '      - uses: ./.github/actions/deploy-pages-helper',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'publish-artifact.yml'),
      [
        'name: Publish Artifact',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/release-cache-helper',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);

    // Deduplication: setup-node-deps called twice in unsafe-pr produces only 1 violation
    const setupNodeViolations = violations.filter(
      (v) => v.filePath === '.github/actions/setup-node-deps/action.yml'
    );
    expect(setupNodeViolations).toHaveLength(1);
    expect(setupNodeViolations[0]).toMatchObject({
      filePath: '.github/actions/setup-node-deps/action.yml',
      lineNumber: 7,
      actionRef: 'jobs.unsafe-pr.permissions',
    });
    expect(setupNodeViolations[0].reason).toContain('executes npm install/ci on pull_request');
    expect(setupNodeViolations[0].reason).toContain(
      '(called from .github/workflows/pr-write-caller.yml job "unsafe-pr" via .github/actions/setup-node-deps/action.yml)'
    );

    // Rule 2b on actions/checkout and bash scripts/... inside setup-playwright
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/actions/setup-playwright/action.yml',
          lineNumber: 6,
          actionRef: 'jobs.unsafe-pr.permissions',
          reason: expect.stringContaining(
            'Job "unsafe-pr" executes actions/checkout on pull_request while holding write permissions'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/setup-playwright/action.yml',
          lineNumber: 11,
          actionRef: 'jobs.unsafe-pr.permissions',
          reason: expect.stringContaining(
            'Job "unsafe-pr" executes npm or repository scripts on pull_request while holding write permissions'
          ),
        }),
        // Rule 2a on crazy-max/ghaction-github-runtime
        expect.objectContaining({
          filePath: '.github/actions/runtime-helper/action.yml',
          lineNumber: 5,
          actionRef: `crazy-max/ghaction-github-runtime@${validRuntimeSha}`,
          reason: expect.stringContaining(
            'called from .github/workflows/pr-write-caller.yml job "unsafe-pr" via .github/actions/runtime-helper/action.yml'
          ),
        }),
        // Rule 3 on actions/deploy-pages
        expect.objectContaining({
          filePath: '.github/actions/deploy-pages-helper/action.yml',
          lineNumber: 5,
          actionRef: `actions/deploy-pages@${validDeployPagesSha}`,
          reason: expect.stringContaining(
            'Job "unsafe-pages" uses actions/deploy-pages without "github-pages" concurrency'
          ),
        }),
        // Rule 4 on publish-artifact.yml cache isolation
        expect.objectContaining({
          filePath: '.github/actions/release-cache-helper/action.yml',
          lineNumber: 5,
          actionRef: `actions/cache@${validCacheSha}`,
          reason: expect.stringContaining(
            'actions/cache in publish-artifact.yml must use a "release-" namespaced cache key'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/release-cache-helper/action.yml',
          actionRef: `actions/cache@${validCacheSha}`,
          reason: expect.stringContaining(
            'actions/cache in publish-artifact.yml must omit prefix "restore-keys"'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/release-cache-helper/action.yml',
          actionRef: `docker/build-push-action@${validBuildPushSha}`,
          reason: expect.stringContaining(
            'docker/build-push-action "cache-from" in publish-artifact.yml'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/release-cache-helper/action.yml',
          actionRef: `docker/build-push-action@${validBuildPushSha}`,
          reason: expect.stringContaining(
            'docker/build-push-action "cache-to" in publish-artifact.yml'
          ),
        }),
        expect.objectContaining({
          filePath: '.github/actions/release-cache-helper/action.yml',
          actionRef: 'runs.steps[2].env.GHA_CACHE_SCOPE',
          reason: expect.stringContaining(
            'GHA_CACHE_SCOPE in publish-artifact.yml must use a "release-" namespaced cache scope'
          ),
        }),
      ])
    );

    // Non-composite JS and Dockerfile actions produce no violations
    expect(violations.some((v) => v.filePath.includes('js-action'))).toBe(false);
    expect(violations.some((v) => v.filePath.includes('docker-action'))).toBe(false);
  });

  it('propagates caller context through nested composite chains, terminates cyclic chains, respects if guards, and traces workflow_call chains', () => {
    const actionADir = path.join(tempDir, '.github', 'actions', 'action-a');
    const actionBDir = path.join(tempDir, '.github', 'actions', 'action-b');
    const guardedLeafDir = path.join(tempDir, '.github', 'actions', 'guarded-leaf');
    const bypassLeafDir = path.join(tempDir, '.github', 'actions', 'bypass-leaf');
    for (const dir of [actionADir, actionBDir, guardedLeafDir, bypassLeafDir]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    // Cyclic chain: action-a -> action-b -> action-a, where action-b also runs npm ci
    fs.writeFileSync(
      path.join(actionADir, 'action.yml'),
      [
        'name: Action A',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: ./.github/actions/action-b',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(actionBDir, 'action.yml'),
      [
        'name: Action B',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: ./.github/actions/action-a',
        '    - shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(guardedLeafDir, 'action.yml'),
      [
        'name: Guarded Leaf',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - name: Guarded npm ci',
        "      if: github.event_name != 'pull_request'",
        '      shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(bypassLeafDir, 'action.yml'),
      [
        'name: Bypass Leaf',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - name: Tautological guard bypass',
        "      if: github.event_name != 'pull_request' || always()",
        '      shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    // Workflow with nested/cyclic call + guarded job + guarded call-site step + guarded composite step + bypass composite step
    fs.writeFileSync(
      path.join(workflowsDir, 'nested-and-guards.yml'),
      [
        'name: Nested And Guards',
        'on: [pull_request]',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  nested-unsafe:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/action-a',
        '  guarded-job:',
        "    if: github.event_name != 'pull_request'",
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/action-a',
        '  guarded-call-step:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        "      - if: github.event_name != 'pull_request'",
        '        uses: ./.github/actions/action-a',
        '  guarded-composite-step:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/guarded-leaf',
        '  bypass-composite-step:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/bypass-leaf',
        '',
      ].join('\n')
    );

    // Reusable workflow chain: caller.yml (workflow_run) -> callee.yml (workflow_call) -> action-a -> action-b
    fs.writeFileSync(
      path.join(workflowsDir, 'wc-caller.yml'),
      [
        'name: Workflow Call Caller',
        'on:',
        '  workflow_run:',
        '    workflows: [CI]',
        '    types: [completed]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  invoke:',
        '    uses: ./.github/workflows/wc-callee.yml',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'wc-callee.yml'),
      [
        'name: Workflow Call Callee',
        'on:',
        '  workflow_call:',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  callee-job:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/action-a',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);

    // 1. Nested + cyclic chain terminates cleanly and reports full composite chain
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/actions/action-b/action.yml',
          lineNumber: 7,
          actionRef: 'jobs.nested-unsafe.permissions',
          reason: expect.stringContaining(
            '(called from .github/workflows/nested-and-guards.yml job "nested-unsafe" via .github/actions/action-a/action.yml -> .github/actions/action-b/action.yml)'
          ),
        }),
        // 2. Fail-closed bypass inside composite step is caught
        expect.objectContaining({
          filePath: '.github/actions/bypass-leaf/action.yml',
          lineNumber: 8,
          actionRef: 'jobs.bypass-composite-step.permissions',
        }),
        // 3. workflow_call propagation reaches nested composite action
        expect.objectContaining({
          filePath: '.github/actions/action-b/action.yml',
          lineNumber: 7,
          actionRef: 'jobs.callee-job.permissions',
          reason: expect.stringContaining(
            'workflow_run (via workflow_call from wc-caller.yml)'
          ),
        }),
      ])
    );

    // 4. Guarded job, guarded call-site step, and guarded composite step produce zero violations
    expect(violations.some((v) => v.actionRef === 'jobs.guarded-job.permissions')).toBe(false);
    expect(violations.some((v) => v.actionRef === 'jobs.guarded-call-step.permissions')).toBe(false);
    expect(violations.some((v) => v.actionRef === 'jobs.guarded-composite-step.permissions')).toBe(false);
  });

  it('enforces caller-context policies in scoped CLI runs for both workflows and composite actions while ignoring unrelated broken workflows', () => {
    const outerActionDir = path.join(tempDir, '.github', 'actions', 'outer-action');
    const targetActionDir = path.join(tempDir, '.github', 'actions', 'target-action');
    fs.mkdirSync(outerActionDir, { recursive: true });
    fs.mkdirSync(targetActionDir, { recursive: true });

    fs.writeFileSync(
      path.join(outerActionDir, 'action.yml'),
      [
        'name: Outer Action',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - uses: ./.github/actions/target-action',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(targetActionDir, 'action.yml'),
      [
        'name: Target Action',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'scoped-caller.yml'),
      [
        'name: Scoped Caller',
        'on: [pull_request]',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/outer-action',
        '',
      ].join('\n')
    );

    // Unrelated broken workflow that must be ignored in both scoped invocations
    fs.writeFileSync(
      path.join(workflowsDir, 'unrelated-broken.yml'),
      [
        'name: Unrelated Broken',
        'on: [push]',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  broken:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: actions/checkout@v4',
        '',
      ].join('\n')
    );

    // Direction 1: Scoped workflow catches violation in transitively referenced composite action
    const scopedWorkflowResult = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/workflows/scoped-caller.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedWorkflowResult.status).toBe(1);
    expect(scopedWorkflowResult.stderr).toContain('.github/actions/target-action/action.yml:6');
    expect(scopedWorkflowResult.stderr).toContain('scoped-caller.yml job "build"');
    expect(scopedWorkflowResult.stderr).not.toContain('unrelated-broken.yml');

    // Direction 2: Scoped composite action traces transitive workflow caller while ignoring unrelated broken workflow
    const scopedActionResult = spawnSync(
      process.execPath,
      [TSX_CLI_PATH, CHECK_SCRIPT_PATH, '.github/actions/target-action/action.yml'],
      { cwd: tempDir, encoding: 'utf8' }
    );
    expect(scopedActionResult.status).toBe(1);
    expect(scopedActionResult.stderr).toContain('.github/actions/target-action/action.yml:6');
    expect(scopedActionResult.stderr).toContain('scoped-caller.yml job "build"');
    expect(scopedActionResult.stderr).toContain(
      '.github/actions/outer-action/action.yml -> .github/actions/target-action/action.yml'
    );
    expect(scopedActionResult.stderr).not.toContain('unrelated-broken.yml');
  });

  it('rejects bare npm ci/install without --ignore-scripts, setup-node-deps ignore-scripts: false, and npx --yes / -y in workflows and composite actions', () => {
    const setupNodeDir = path.join(tempDir, '.github', 'actions', 'setup-node-deps');
    const badActionDir = path.join(tempDir, '.github', 'actions', 'unsafe-install');
    fs.mkdirSync(setupNodeDir, { recursive: true });
    fs.mkdirSync(badActionDir, { recursive: true });

    fs.writeFileSync(
      path.join(setupNodeDir, 'action.yml'),
      [
        'name: Setup Node Deps',
        'inputs:',
        '  ignore-scripts:',
        '    required: false',
        "    default: 'true'",
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: npm ci --ignore-scripts',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(badActionDir, 'action.yml'),
      [
        'name: Unsafe Composite Install',
        'runs:',
        '  using: composite',
        '  steps:',
        '    - shell: bash',
        '      run: npm ci',
        '    - shell: bash',
        '      run: npx -y some-pkg@1.0.0',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'unsafe-supply-chain.yml'),
      [
        'name: Unsafe Supply Chain',
        'on:',
        '  push:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  bad-installs:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - name: Bare npm ci',
        '        run: npm ci',
        '      - name: Bare npm install',
        '        run: npm install --no-audit',
        '      - name: Setup node deps with ignore-scripts false',
        '        uses: ./.github/actions/setup-node-deps',
        '        with:',
        "          ignore-scripts: 'false'",
        '      - name: Setup node deps with boolean false',
        '        uses: ./.github/actions/setup-node-deps',
        '        with:',
        '          ignore-scripts: false',
        '      - name: Unlocked npx --yes',
        '        run: npx --yes markdownlint-cli2@0.18.1 README.md',
        '      - name: Unlocked npx -y',
        '        run: npx -y cowsay hi',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);
    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[0].npm-ignore-scripts',
          reason: expect.stringContaining('without "--ignore-scripts"'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[1].npm-ignore-scripts',
          reason: expect.stringContaining('without "--ignore-scripts"'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[2].with.ignore-scripts',
          reason: expect.stringContaining('ignore-scripts: false'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[3].with.ignore-scripts',
          reason: expect.stringContaining('ignore-scripts: false'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[4].npx-yes',
          reason: expect.stringContaining('npx --yes'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/unsafe-supply-chain.yml',
          actionRef: 'jobs.bad-installs.steps[5].npx-yes',
          reason: expect.stringContaining('npx --yes'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-install/action.yml',
          actionRef: 'runs.steps[0].npm-ignore-scripts',
          reason: expect.stringContaining('without "--ignore-scripts"'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/unsafe-install/action.yml',
          actionRef: 'runs.steps[1].npx-yes',
          reason: expect.stringContaining('npx --yes'),
        }),
      ])
    );

    // Clean up failing fixtures and verify compliant workflow passes cleanly
    fs.rmSync(path.join(workflowsDir, 'unsafe-supply-chain.yml'));
    fs.rmSync(badActionDir, { recursive: true, force: true });

    fs.writeFileSync(
      path.join(workflowsDir, 'compliant-supply-chain.yml'),
      [
        'name: Compliant Supply Chain',
        'on:',
        '  push:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  safe-installs:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        '      - uses: ./.github/actions/setup-node-deps',
        '      - uses: ./.github/actions/setup-node-deps',
        '        with:',
        "          ignore-scripts: 'true'",
        '      - run: npm ci --ignore-scripts',
        '      - run: npx tsx scripts/check-doc-links.ts',
        '      - run: echo "Run npm ci locally"',
        '',
      ].join('\n')
    );

    expect(checkActionPins(workflowsDir).violations).toEqual([]);
  });

  it('enforces all action-identity policies case-insensitively while preserving original uses casing in diagnostics', () => {
    const checkoutSha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    const githubScriptSha = 'ed597411d8f924073f98dfc5c65a23a2325f34cd';
    const dockerLoginSha = 'c94ce9fb468520275223c153574b00df6fe4bcc9';
    const runtimeSha = '1b1b88a7a7a6a1a4b68c9a8d402685602d73f337';
    const deployPagesSha = 'd6db90164ac5ed86f2b6aed7e0febac5b3c0c03e';
    const cacheSha = '5a3cc84eff668545956fd180a8a553ed6d5e0d41';
    const buildPushSha = '10e5be3b05d86f2b6aed7e0febac5b3c0c03e111';
    const extraSha = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    const mixedCompositeDir = path.join(
      tempDir,
      '.github',
      'actions',
      'mixed-case-helper'
    );
    fs.mkdirSync(mixedCompositeDir, { recursive: true });
    fs.writeFileSync(
      path.join(mixedCompositeDir, 'action.yml'),
      [
        'name: Mixed Case Composite Helper',
        'runs:',
        '  using: composite',
        '  steps:',
        `    - uses: Actions/Checkout@${checkoutSha} # v7.0.1`,
        `    - uses: Actions/Deploy-Pages@${deployPagesSha} # v4.0.5`,
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'mixed-case-policies.yml'),
      [
        'name: Mixed Case Policy Violations',
        'on:',
        '  pull_request:',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  mixed:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        `      - uses: Actions/Checkout@${checkoutSha} # v7.0.1`,
        `      - uses: Actions/Checkout-Extra@${extraSha} # v1.0.0`,
        `      - uses: Actions/GitHub-Script@${githubScriptSha} # v7.0.1`,
        '        with:',
        '          script: |',
        '            console.log("${{ github.ref }}")',
        `      - uses: Docker/Login-Action@${dockerLoginSha} # v3.4.0`,
        `      - uses: Crazy-Max/GHAction-GitHub-Runtime@${runtimeSha} # v3.0.0`,
        `      - uses: Actions/Deploy-Pages@${deployPagesSha} # v4.0.5`,
        '      - uses: ./.github/actions/mixed-case-helper',
        '',
      ].join('\n')
    );

    fs.writeFileSync(
      path.join(workflowsDir, 'publish-artifact.yml'),
      [
        'name: Publish Artifact Mixed Case',
        'on:',
        '  workflow_dispatch:',
        'permissions:',
        '  contents: read',
        'jobs:',
        '  build:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 10',
        '    steps:',
        `      - uses: Actions/Cache@${cacheSha} # v4.2.0`,
        '        with:',
        '          path: ~/.npm',
        '          key: shared-cache-key',
        '          restore-keys: |',
        '            shared-cache-',
        `      - uses: Docker/Build-Push-Action@${buildPushSha} # v6.15.0`,
        '        with:',
        '          cache-from: type=gha,scope=shared-build',
        '          cache-to: type=gha,mode=max',
        '',
      ].join('\n')
    );

    const { violations } = checkActionPins(workflowsDir);

    expect(violations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: `Actions/Checkout@${checkoutSha}`,
          reason: expect.stringContaining('persist-credentials: false'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: 'jobs.mixed.permissions',
          reason: expect.stringContaining('executes actions/checkout on pull_request'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: 'jobs.mixed.steps[2].with.script',
          reason: expect.stringContaining('actions/github-script'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: `Docker/Login-Action@${dockerLoginSha}`,
          reason: expect.stringContaining('docker/login-action'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: `Crazy-Max/GHAction-GitHub-Runtime@${runtimeSha}`,
          reason: expect.stringContaining('crazy-max/ghaction-github-runtime'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/mixed-case-policies.yml',
          actionRef: `Actions/Deploy-Pages@${deployPagesSha}`,
          reason: expect.stringContaining('actions/deploy-pages'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/mixed-case-helper/action.yml',
          actionRef: `Actions/Checkout@${checkoutSha}`,
          reason: expect.stringContaining('persist-credentials: false'),
        }),
        expect.objectContaining({
          filePath: '.github/actions/mixed-case-helper/action.yml',
          actionRef: `Actions/Deploy-Pages@${deployPagesSha}`,
          reason: expect.stringContaining('actions/deploy-pages'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/publish-artifact.yml',
          actionRef: `Actions/Cache@${cacheSha}`,
          reason: expect.stringContaining('release-'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/publish-artifact.yml',
          actionRef: `Actions/Cache@${cacheSha}`,
          reason: expect.stringContaining('restore-keys'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/publish-artifact.yml',
          actionRef: `Docker/Build-Push-Action@${buildPushSha}`,
          reason: expect.stringContaining('"cache-from"'),
        }),
        expect.objectContaining({
          filePath: '.github/workflows/publish-artifact.yml',
          actionRef: `Docker/Build-Push-Action@${buildPushSha}`,
          reason: expect.stringContaining('"cache-to"'),
        }),
      ])
    );

    // Ensure unrelated suffix repository did not trigger actions/checkout rules
    expect(
      violations.some((v) => v.actionRef.includes('Actions/Checkout-Extra'))
    ).toBe(false);
  });
});
