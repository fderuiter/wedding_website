/**
 * @jest-environment node
 */
import { execFileSync, spawn, spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { parseDocument } from 'yaml';

const WORKFLOWS_DIR = path.join(process.cwd(), '.github', 'workflows');

function readWorkflow(fileName: string): string {
  return fs.readFileSync(path.join(WORKFLOWS_DIR, fileName), 'utf8');
}

function extractTopLevelSection(yaml: string, sectionKey: string): string {
  const lines = yaml.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line.startsWith(`${sectionKey}:`));
  if (startIndex === -1) {
    return '';
  }

  const sectionLines: string[] = [lines[startIndex]];
  for (let i = startIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.startsWith(' ') || line.trim().startsWith('#')) {
      sectionLines.push(line);
    } else {
      break;
    }
  }
  return sectionLines.join('\n');
}

function extractJobSection(yaml: string, jobId: string): string {
  const lines = yaml.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => line === `  ${jobId}:`);
  if (startIndex === -1) {
    return '';
  }

  const sectionLines: string[] = [lines[startIndex]];
  for (let i = startIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '' || line.startsWith('    ') || line.trim().startsWith('#')) {
      sectionLines.push(line);
    } else {
      break;
    }
  }
  return sectionLines.join('\n');
}

interface ParsedWorkflowStep {
  id?: string;
  if?: string;
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface ParsedWorkflowJob {
  needs?: string | string[];
  if?: string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean | string; queue?: string };
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  strategy?: { 'fail-fast'?: boolean | string; matrix?: Record<string, unknown> };
  env?: Record<string, string>;
  steps?: ParsedWorkflowStep[];
}

function parseWorkflowJobs(yaml: string): Record<string, ParsedWorkflowJob> {
  const parsed = parseDocument(yaml, { version: '1.2', strict: true }).toJS() as {
    jobs?: Record<string, ParsedWorkflowJob>;
  };
  return parsed.jobs ?? {};
}

function extractRunBlocks(yaml: string): string[] {
  const lines = yaml.split(/\r?\n/);
  const blocks: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const inlineMatch = line.match(/^(\s*)run:\s*(.*)$/);
    if (!inlineMatch) {
      continue;
    }

    const indent = inlineMatch[1].length;
    const rest = inlineMatch[2].trim();

    if (rest === '|' || rest === '>-' || rest === '>') {
      const blockLines: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j];
        if (nextLine.trim() === '') {
          blockLines.push(nextLine);
          continue;
        }
        const nextIndent = nextLine.match(/^(\s*)/)?.[1].length ?? 0;
        if (nextIndent > indent) {
          blockLines.push(nextLine);
          i = j;
        } else {
          break;
        }
      }
      blocks.push(blockLines.join('\n'));
    } else {
      blocks.push(rest);
    }
  }

  return blocks;
}

function runBashAsync(
  script: string,
  options: { cwd?: string; env: NodeJS.ProcessEnv }
): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('bash', ['-eo', 'pipefail', '-c', script], {
      cwd: options.cwd,
      env: options.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('close', (code) => {
      resolve({ status: code, stdout, stderr });
    });
  });
}

describe('Release Workflow CI Gating & Artifact Deduplication', () => {
  const ciWorkflow = readWorkflow('ci.yml');
  const publishWorkflow = readWorkflow('publish-artifact.yml');
  const releaseWorkflow = readWorkflow('release.yml');
  const deployWorkflow = readWorkflow('deploy.yml');
  const deployStageWorkflow = readWorkflow('deploy-stage.yml');
  const deployProviderWorkflow = readWorkflow('deploy-provider.yml');
  const migrateWorkflow = readWorkflow('db-migrate.yml');
  const rollbackWorkflow = readWorkflow('rollback.yml');

  it('triggers ci.yml once on main pushes, pull requests, and merge_group runs without duplicate v* tag runs while restricting deploy-docs to serialized main tip pushes', () => {
    expect(ciWorkflow).toContain('name: CI');
    const onSection = extractTopLevelSection(ciWorkflow, 'on');
    expect(onSection).toContain('push:');
    expect(onSection).toContain("branches: [ main, 'release/**' ]");
    expect(onSection).toContain('workflow_dispatch:');
    expect(onSection).not.toContain('tags:');
    expect(onSection).not.toContain("'v*'");
    expect(onSection).toContain('pull_request:');
    expect(onSection).toContain('merge_group:');
    expect(onSection).not.toContain('release:');
    expect(onSection).not.toContain('published');

    const ciConcurrency = extractTopLevelSection(ciWorkflow, 'concurrency');
    expect(ciConcurrency).toContain(
      "group: ${{ github.event_name == 'workflow_dispatch' && format('CI-dispatch-{0}', github.ref) || format('CI-{0}', github.event.pull_request.number || github.ref) }}"
    );
    expect(ciConcurrency).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
    expect(ciConcurrency).not.toContain('github.run_id');
    expect(ciConcurrency).not.toContain('github.run_attempt');
    expect(ciConcurrency).not.toContain('queue:');

    const readmeMaintenanceWorkflow = readWorkflow('readme-maintenance.yml');
    const readmeMaintenanceConcurrency = extractTopLevelSection(
      readmeMaintenanceWorkflow,
      'concurrency'
    );
    expect(readmeMaintenanceConcurrency).toContain(
      "group: ${{ github.event_name == 'workflow_dispatch' && format('readme-maintenance-dispatch-{0}', github.ref) || (github.event_name == 'schedule' && format('readme-maintenance-schedule-{0}', github.ref) || format('readme-maintenance-{0}', github.event.pull_request.number || github.ref)) }}"
    );
    expect(readmeMaintenanceConcurrency).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
    expect(readmeMaintenanceConcurrency).not.toContain('github.run_id');
    expect(readmeMaintenanceConcurrency).not.toContain('github.run_attempt');
    expect(readmeMaintenanceConcurrency).not.toContain('queue:');

    const codeqlWorkflow = readWorkflow('codeql.yml');
    const codeqlConcurrency = extractTopLevelSection(codeqlWorkflow, 'concurrency');
    expect(codeqlConcurrency).toContain(
      "group: ${{ github.event_name == 'workflow_dispatch' && format('codeql-dispatch-{0}', github.ref) || (github.event_name == 'schedule' && format('codeql-schedule-{0}', github.ref) || format('codeql-{0}', github.event.pull_request.number || github.ref)) }}"
    );
    expect(codeqlConcurrency).toContain(
      "cancel-in-progress: ${{ github.event_name == 'pull_request' }}"
    );
    expect(codeqlConcurrency).not.toContain('github.run_id');
    expect(codeqlConcurrency).not.toContain('github.run_attempt');
    expect(codeqlConcurrency).not.toContain('queue:');
    for (const forbiddenCtx of ['needs.', 'steps.', 'secrets.', 'strategy.', 'matrix.']) {
      expect(codeqlConcurrency).not.toContain(forbiddenCtx);
    }
    expect(extractJobSection(codeqlWorkflow, 'analyze')).toContain(
      "if: github.event.action != 'closed'"
    );
    expect(extractJobSection(codeqlWorkflow, 'upload-sarif')).toContain(
      "if: github.event.action != 'closed'"
    );

    const storybookWorkflow = readWorkflow('storybook.yml');
    const storybookOn = extractTopLevelSection(storybookWorkflow, 'on');
    expect(storybookOn).toContain('caller_holds_lock:');
    const storybookConcurrency = extractTopLevelSection(storybookWorkflow, 'concurrency');
    expect(storybookConcurrency).toContain(
      "group: ${{ inputs.caller_holds_lock && format('caller-storybook-{0}-{1}-{2}', github.ref, github.run_id, github.run_attempt) || format('storybook-{0}', github.ref) }}"
    );
    expect(storybookConcurrency).toContain('cancel-in-progress: false');
    expect(storybookConcurrency).not.toContain('queue:');
    expect(storybookConcurrency).not.toContain('pull_request');

    for (const jobId of [
      'changes:',
      'dependency-review:',
      'secret-scan:',
      'verify:',
      'docs-build:',
      'doc-drift-comment:',
      'unit-test:',
      'unit-test-db:',
      'next-build:',
      'build:',
      'container-arm64:',
      'storybook-build:',
      'static-export-build:',
      'e2e-test:',
      'a11y-report:',
      'pages-verify:',
      'ci-complete:',
      'attest-bundles:',
      'prepare-docs:',
      'deploy-docs:',
    ]) {
      expect(ciWorkflow).toContain(`  ${jobId}`);
    }
    expect(ciWorkflow).not.toContain('  container-e2e-smoke:');
    expect(ciWorkflow).not.toContain('wedding-website-container');

    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const dependencyReviewBlock = extractJobSection(ciWorkflow, 'dependency-review');
    expect(ciJobs['dependency-review']?.if).toBe("github.event_name == 'pull_request'");
    expect(ciJobs['dependency-review']?.['runs-on']).toBe('ubuntu-latest');
    expect(ciJobs['dependency-review']?.['timeout-minutes']).toBe(5);
    expect(ciJobs['dependency-review']?.permissions).toEqual({ contents: 'read' });
    expect(dependencyReviewBlock).not.toContain('actions/checkout');
    expect(dependencyReviewBlock).not.toContain('pull-requests: write');
    expect(dependencyReviewBlock).toMatch(
      /uses: actions\/dependency-review-action@[0-9a-f]{40} # v\d+\.\d+\.\d+/
    );
    expect(dependencyReviewBlock).toContain('timeout-minutes: 4');
    expect(dependencyReviewBlock).toContain('fail-on-severity: moderate');
    expect(dependencyReviewBlock).toContain('comment-summary-in-pr: never');
    expect(dependencyReviewBlock).toContain(
      'deny-licenses: GPL-2.0-only, LGPL-2.0-only, SSPL-1.0, BUSL-1.1'
    );

    const verifyJobBlock = extractJobSection(ciWorkflow, 'verify');
    expect(verifyJobBlock).toMatch(/permissions:\n\s+contents: read\n/);
    expect(verifyJobBlock).not.toContain('pull-requests: write');
    expect(verifyJobBlock).not.toContain('issues: write');
    expect(verifyJobBlock).toContain('run: npm run check:static -- --skip-doc-sync --skip-action-pins');
    expect(verifyJobBlock).toContain('run: npm run check:action-pins -- --verify-upstream');
    const docsBuildJobBlock = extractJobSection(ciWorkflow, 'docs-build');
    expect(docsBuildJobBlock).toContain('name: docs-portal-static');

    const docDriftCommentBlock = extractJobSection(ciWorkflow, 'doc-drift-comment');
    expect(docDriftCommentBlock).toContain('needs: [verify]');
    expect(docDriftCommentBlock).toContain('pull-requests: write');
    expect(docDriftCommentBlock).toContain('issues: write');
    expect(docDriftCommentBlock).not.toContain('actions/checkout');
    expect(docDriftCommentBlock).not.toContain('npm ci');
    expect(ciJobs['prepare-docs']?.needs).toEqual([
      'changes',
      'ci-complete',
      'static-export-build',
      'storybook-build',
      'pages-verify',
    ]);
    expect(ciJobs['prepare-docs']?.if).toBe(
      "always() && !cancelled() && github.ref == 'refs/heads/main' && github.event_name == 'push' && needs.changes.result == 'success' && needs.ci-complete.result == 'success' && needs.static-export-build.result == 'success' && needs.storybook-build.result == 'success' && needs.pages-verify.result == 'success'"
    );
    expect(ciJobs['prepare-docs']?.['runs-on']).toBe('ubuntu-latest');
    expect(ciJobs['prepare-docs']?.['timeout-minutes']).toBe(30);
    expect(ciJobs['prepare-docs']?.permissions).toEqual({ contents: 'read' });

    expect(ciJobs['deploy-docs']?.needs).toEqual([
      'ci-complete',
      'prepare-docs',
    ]);
    expect(ciJobs['deploy-docs']?.if).toBe(
      "always() && !cancelled() && github.ref == 'refs/heads/main' && github.event_name == 'push' && needs.ci-complete.result == 'success' && needs.prepare-docs.result == 'success' && needs.prepare-docs.outputs.is_latest == 'true'"
    );
    expect(ciJobs['deploy-docs']?.['runs-on']).toBe('ubuntu-latest');
    expect(ciJobs['deploy-docs']?.['timeout-minutes']).toBe(10);
    expect(ciJobs['deploy-docs']?.permissions).toEqual({
      contents: 'read',
      pages: 'write',
      'id-token': 'write',
    });
    expect(ciJobs['deploy-docs']?.concurrency).toEqual({
      group: 'github-pages',
      'cancel-in-progress': false,
    });
    expect(ciWorkflow).not.toContain("github.event_name == 'release'");
    const prepareDocsSection = extractJobSection(ciWorkflow, 'prepare-docs');
    const deployDocsSection = extractJobSection(ciWorkflow, 'deploy-docs');
    expect(prepareDocsSection).toContain('- name: Verify Main Branch Tip Freshness');
    expect(prepareDocsSection).toContain('fetch --depth=1 --no-tags origin +refs/heads/main:refs/remotes/origin/main');
    expect(prepareDocsSection).toContain("if: steps.freshness.outputs.is_latest == 'true'");
    expect(prepareDocsSection).not.toContain('pages: write');
    expect(prepareDocsSection).not.toContain('id-token: write');
    expect(deployDocsSection).not.toContain('actions/checkout');
    expect(deployDocsSection).not.toContain('npm ');
    expect(deployDocsSection).toContain('actions/deploy-pages@');
    expect(ciWorkflow).toContain('docs-portal/.vitepress/dist/index.html');
    expect(ciWorkflow).toContain('docs-portal/.vitepress/dist/demo/index.html');
    expect(ciWorkflow).toContain('docs-portal/.vitepress/dist/storybook/index.html');
    expect(ciWorkflow).toContain('docs-portal/.vitepress/dist/.nojekyll');
    expect(ciWorkflow).toContain('GITHUB_TOKEN: ${{ github.token }}');
    expect(ciWorkflow).toContain('run: npm run check:action-pins -- --verify-upstream');
    expect(ciWorkflow).not.toContain('secrets.');

    const trivyMatches =
      ciWorkflow.match(/aquasecurity\/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25/g) ?? [];
    expect(trivyMatches).toHaveLength(2);

    const buildSection = ciWorkflow.split(/\n  container-arm64:\n/)[0]?.split(/\n  build:\n/)[1] ?? '';
    const arm64Section = ciWorkflow.split(/\n  storybook-build:\n/)[0]?.split(/\n  container-arm64:\n/)[1] ?? '';
    for (const section of [buildSection, arm64Section]) {
      expect(section).toContain('aquasecurity/trivy-action@ed142fd0673e97e23eac54620cfb913e5ce36c25');
      expect(section).toContain('image-ref: wedding-website:latest');
      expect(section).toContain("ignore-unfixed: 'true'");
      expect(section).toContain("severity: 'CRITICAL,HIGH,MEDIUM'");
      expect(section).toContain("exit-code: '1'");
    }

    for (const runtimePath of ['src/env.ts', 'src/lib/stripe.ts', 'src/lib/stripe.client.ts']) {
      const source = fs.readFileSync(path.join(process.cwd(), runtimePath), 'utf8');
      expect(source).not.toMatch(/(?:sk|rk)_(?:test|live)_[0-9a-zA-Z_]{10,}/);
    }

    const staticExportJob = extractJobSection(ciWorkflow, 'static-export-build');
    expect(staticExportJob).toContain('needs: [changes]');
    expect(staticExportJob).toMatch(/permissions:\n\s+contents: read/);
    expect(staticExportJob).not.toContain('services:');
    expect(staticExportJob).toContain('path: .next-export/cache');
    expect(staticExportJob).toContain('npm run build:export');
    expect(staticExportJob).toContain('npm run test:e2e:static');
    expect(staticExportJob).toContain('name: static-a11y-violations');
    expect(staticExportJob).toContain('name: playwright-static-traces');
    expect(staticExportJob).toContain('path: test-results/playwright-static/');
    expect(staticExportJob).toContain('if: failure()');
    expect(staticExportJob).toContain('name: demo-static');
    expect(staticExportJob.indexOf('npm run test:e2e:static')).toBeLessThan(
      staticExportJob.indexOf('name: demo-static')
    );

    const a11yReportSection = extractJobSection(ciWorkflow, 'a11y-report');
    expect(ciJobs['a11y-report']?.needs).toEqual([
      'changes',
      'unit-test',
      'unit-test-db',
      'e2e-test',
      'static-export-build',
      'storybook-build',
    ]);
    expect(ciJobs['a11y-report']?.if).toBe(
      "always() && !cancelled() && needs.changes.outputs.app_or_tests == 'true'"
    );
    expect(ciJobs['a11y-report']?.['timeout-minutes']).toBe(5);
    expect(ciJobs['a11y-report']?.permissions).toEqual({ contents: 'read' });
    expect(a11yReportSection).toContain('name: static-a11y-violations');
    expect(a11yReportSection).toContain('name: storybook-a11y-violations');
    expect(a11yReportSection).toContain(
      'node scripts/a11y-report.mjs --include-static --include-storybook --require-complete'
    );
    expect(a11yReportSection).toContain('name: a11y-summary');
    expect(a11yReportSection).not.toContain('actions/github-script');
    expect(a11yReportSection).toContain('Verify Upstream Accessibility Suite and Coverage Gates');

    const a11yReportCommentSection = extractJobSection(ciWorkflow, 'a11y-report-comment');
    expect(ciJobs['a11y-report-comment']?.needs).toEqual(['changes', 'a11y-report']);
    expect(ciJobs['a11y-report-comment']?.['timeout-minutes']).toBe(5);
    expect(ciJobs['a11y-report-comment']?.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
      issues: 'write',
    });
    expect(a11yReportCommentSection).not.toContain('actions/checkout');
    expect(a11yReportCommentSection).not.toContain('npm ci');
    expect(a11yReportCommentSection).toContain('name: a11y-summary');
    expect(a11yReportCommentSection).toContain('actions/github-script');

    const pagesVerifySection = extractJobSection(ciWorkflow, 'pages-verify');
    expect(pagesVerifySection).toContain(
      'needs: [changes, docs-build, static-export-build, storybook-build]'
    );
    expect(pagesVerifySection).toContain('uses: ./.github/actions/setup-node-deps');
    expect(pagesVerifySection).not.toContain("ignore-scripts: 'false'");
    expect(pagesVerifySection).toContain('name: docs-portal-static');
    expect(pagesVerifySection).toContain('name: demo-static');
    expect(pagesVerifySection).toContain('name: storybook-static');
    expect(pagesVerifySection).toContain('run: npm run pages:verify');
    expect(pagesVerifySection).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/storybook'
    );
    expect(pagesVerifySection).toContain(
      'SITE_BASE_URL: ${{ needs.changes.outputs.demo_site_base_url }}'
    );
    expect(pagesVerifySection).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums docs-portal/.vitepress/dist/storybook'
    );
    expect(pagesVerifySection).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums docs-portal/.vitepress/dist'
    );
    expect(pagesVerifySection).toContain('name: pages-bundle');

    expect(pagesVerifySection).toContain('docs-portal/.vitepress/dist/llms.txt');
    expect(pagesVerifySection).toContain('docs-portal/.vitepress/dist/llms-full.txt');
    expect(prepareDocsSection).toContain('docs-portal/.vitepress/dist/llms.txt');
    expect(prepareDocsSection).toContain('docs-portal/.vitepress/dist/llms-full.txt');

    const attestBundlesSection = extractJobSection(ciWorkflow, 'attest-bundles');
    expect(ciJobs['attest-bundles']?.needs).toEqual([
      'ci-complete',
      'storybook-build',
      'pages-verify',
    ]);
    expect(ciJobs['attest-bundles']?.if).toBe(
      "always() && !cancelled() && github.ref == 'refs/heads/main' && github.event_name == 'push' && needs.ci-complete.result == 'success' && needs.storybook-build.result == 'success' && needs.pages-verify.result == 'success'"
    );
    expect(ciJobs['attest-bundles']?.['runs-on']).toBe('ubuntu-latest');
    expect(ciJobs['attest-bundles']?.['timeout-minutes']).toBe(5);
    expect(ciJobs['attest-bundles']?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
      attestations: 'write',
    });
    expect(attestBundlesSection).not.toContain('actions/checkout');
    expect(attestBundlesSection).not.toContain('npm ci');
    expect(attestBundlesSection).toContain('sha256sum --check --strict SHA256SUMS');
    expect(attestBundlesSection).toContain('actions/attest-build-provenance@');

    const storybookJobs = parseWorkflowJobs(storybookWorkflow);
    expect(ciJobs['storybook-build']?.permissions).toEqual({
      contents: 'read',
    });
    expect(storybookJobs['attest-storybook']).toBeUndefined();

    const ciCompleteSection = extractJobSection(ciWorkflow, 'ci-complete');
    const expectedVerificationJobs = [
      'changes',
      'dependency-review',
      'secret-scan',
      'verify',
      'docs-build',
      'unit-test',
      'unit-test-db',
      'next-build',
      'build',
      'container-arm64',
      'storybook-build',
      'static-export-build',
      'e2e-test',
      'a11y-report',
      'pages-verify',
    ];
    expect(ciJobs['ci-complete']?.needs).toEqual(expectedVerificationJobs);
    expect(ciJobs['ci-complete']?.if).toBe('always() && !cancelled()');
    expect(ciJobs['ci-complete']?.['runs-on']).toBe('ubuntu-latest');
    expect(ciJobs['ci-complete']?.['timeout-minutes']).toBe(5);
    expect(ciJobs['ci-complete']?.permissions).toEqual({ contents: 'read' });
    expect(ciCompleteSection).not.toContain('actions/checkout');
    expect(ciCompleteSection).not.toContain('npm ci');
    expect(ciCompleteSection).toContain("IS_PULL_REQUEST: ${{ github.event_name == 'pull_request' }}");
    expect(ciCompleteSection).toContain(
      'DEPENDENCY_REVIEW_RESULT: ${{ needs.dependency-review.result }}'
    );
    expect(ciCompleteSection).toContain('validate_flag "IS_PULL_REQUEST" "${IS_PULL_REQUEST:-}"');
    expect(ciCompleteSection).toContain(
      'check_conditional "dependency-review" "$DEPENDENCY_REVIEW_RESULT" "$IS_PULL_REQUEST"'
    );
    for (const gatedJob of expectedVerificationJobs) {
      expect(ciCompleteSection).toContain(`needs.${gatedJob}.result`);
    }

    expect(prepareDocsSection).toContain(
      "if: steps.freshness.outputs.is_latest == 'true' && steps.base-check.outputs.reuse_bundle == 'true'"
    );
    expect(prepareDocsSection).toContain('name: pages-bundle');
    expect(prepareDocsSection).toContain(
      "if: steps.freshness.outputs.is_latest == 'true' && steps.base-check.outputs.reuse_bundle != 'true'"
    );
    expect(prepareDocsSection).toContain("SKIP_DOC_SYNC: 'true'");

    const prepareDocsSteps = ciJobs['prepare-docs']?.steps ?? [];
    const fallbackGuard =
      "steps.freshness.outputs.is_latest == 'true' && steps.base-check.outputs.reuse_bundle != 'true'";

    const fallbackPlaywrightIdx = prepareDocsSteps.findIndex(
      (step) => step.uses === './.github/actions/setup-playwright'
    );
    const alignDemoIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Align demo base path with Pages configuration'
    );
    const alignStorybookIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Align Storybook base path with Pages configuration'
    );
    const fallbackPagesVerifyIdx = prepareDocsSteps.findIndex(
      (step) => step.run === 'npm run pages:verify'
    );
    const fallbackChecksumsIdx = prepareDocsSteps.findIndex(
      (step) =>
        typeof step.run === 'string' &&
        step.run.includes('bash scripts/release-integrity.sh generate-tree-sums docs-portal/.vitepress/dist')
    );
    const uploadPagesArtifactIdx = prepareDocsSteps.findIndex(
      (step) =>
        typeof step.uses === 'string' &&
        step.uses.startsWith('actions/upload-pages-artifact@')
    );

    expect(fallbackPlaywrightIdx).toBeGreaterThan(-1);
    expect(prepareDocsSteps[fallbackPlaywrightIdx]?.if).toBe(fallbackGuard);

    const setupPlaywrightAction = parseDocument(
      fs.readFileSync(path.join(process.cwd(), '.github/actions/setup-playwright/action.yml'), 'utf8'),
      { version: '1.2', strict: true }
    ).toJS() as {
      runs?: {
        steps?: Array<{
          id?: string;
          if?: string;
          uses?: string;
          run?: string;
          with?: Record<string, string>;
        }>;
      };
    };
    const playwrightActionSteps = setupPlaywrightAction.runs?.steps ?? [];
    const actionCacheIdx = playwrightActionSteps.findIndex((step) => step.id === 'playwright-chromium-cache');
    const actionInstallIdx = playwrightActionSteps.findIndex(
      (step) => step.run === 'npx playwright install chromium'
    );
    const actionCheckOsDepsIdx = playwrightActionSteps.findIndex((step) => step.id === 'playwright-os-deps');
    const actionAptIdx = playwrightActionSteps.findIndex(
      (step) => step.run === 'bash scripts/configure-playwright-apt.sh'
    );
    const actionInstallDepsIdx = playwrightActionSteps.findIndex(
      (step) => step.run === 'npx playwright install-deps chromium'
    );
    expect(actionCacheIdx).toBeGreaterThan(-1);
    expect(playwrightActionSteps[actionCacheIdx]?.uses).toBe(
      'actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9'
    );
    expect(playwrightActionSteps[actionCacheIdx]?.with?.path).toBe('~/.cache/ms-playwright');
    expect(playwrightActionSteps[actionCacheIdx]?.with?.key).toBe(
      "${{ runner.os }}-playwright-chromium-${{ hashFiles('node_modules/playwright-core/package.json', 'node_modules/playwright-core/browsers.json') || hashFiles('package-lock.json') }}"
    );
    expect(actionInstallIdx).toBeGreaterThan(actionCacheIdx);
    expect(playwrightActionSteps[actionInstallIdx]?.if).toBe(
      "steps.playwright-chromium-cache.outputs.cache-hit != 'true'"
    );
    expect(actionCheckOsDepsIdx).toBeGreaterThan(actionInstallIdx);
    expect(playwrightActionSteps[actionCheckOsDepsIdx]?.if).toBeUndefined();
    expect(playwrightActionSteps[actionCheckOsDepsIdx]?.run).toContain('chromium.launch(');
    expect(actionAptIdx).toBeGreaterThan(actionCheckOsDepsIdx);
    expect(playwrightActionSteps[actionAptIdx]?.if).toBe(
      "steps.playwright-os-deps.outputs.installed != 'true'"
    );
    expect(actionInstallDepsIdx).toBeGreaterThan(actionAptIdx);
    expect(playwrightActionSteps[actionInstallDepsIdx]?.if).toBe(
      "steps.playwright-os-deps.outputs.installed != 'true'"
    );

    expect(alignDemoIdx).toBeGreaterThan(fallbackPlaywrightIdx);
    const alignDemoRun = prepareDocsSteps[alignDemoIdx]?.run ?? '';
    expect(alignDemoRun).toContain('set -o pipefail');
    expect(alignDemoRun).toContain(
      'NEXT_PUBLIC_BASE_PATH="$EXPECTED_DEMO_BASE" NEXT_PUBLIC_SHOWCASE_PORTALS="true" npm run build:export 2>&1 | tee static-export-build.log'
    );
    expect(alignDemoRun).toContain('grep -Fq "[PageQueryError]" static-export-build.log');
    expect(alignDemoRun).toContain('rm -f static-export-build.log');
    expect(alignDemoRun).not.toContain('configure-playwright-apt.sh');
    expect(alignDemoRun).not.toContain('npx playwright install');

    expect(alignStorybookIdx).toBeGreaterThan(alignDemoIdx);
    const alignStorybookRun = prepareDocsSteps[alignStorybookIdx]?.run ?? '';
    expect(alignStorybookRun).not.toContain('configure-playwright-apt.sh');
    expect(alignStorybookRun).not.toContain('npx playwright install');

    expect(fallbackPagesVerifyIdx).toBeGreaterThan(alignStorybookIdx);
    expect(fallbackPagesVerifyIdx).toBeLessThan(fallbackChecksumsIdx);
    expect(fallbackChecksumsIdx).toBeLessThan(uploadPagesArtifactIdx);
    expect(prepareDocsSteps[fallbackPagesVerifyIdx]?.if).toBe(fallbackGuard);
    expect(prepareDocsSteps[fallbackPagesVerifyIdx]?.env?.PAGES_BASE_PATH).toBe(
      '${{ steps.base-check.outputs.expected_portal_base }}'
    );

    // e2e-test depends on lightweight next-build (not static-export-build or Docker build) so Playwright runs immediately after Next.js builds
    expect(ciWorkflow).toMatch(/  e2e-test:\n\s+needs: \[changes, next-build\]\n/);
  });

  it('removes standalone main branch push trigger from publish-artifact.yml while retaining v* tags, workflow_dispatch, and workflow_call', () => {
    const onSection = extractTopLevelSection(publishWorkflow, 'on');
    expect(onSection).not.toContain('branches:');
    expect(onSection).not.toMatch(/-\s*main\b/);
    expect(onSection).toContain('tags:');
    expect(onSection).toContain("- 'v*'");
    expect(onSection).toContain('workflow_dispatch:');
    expect(onSection).toContain('workflow_call:');
    expect(onSection).toContain('commit_sha:');
  });

  it('scopes top-level permissions to contents: read and restricts write/actions/deployments permissions to individual jobs', () => {
    for (const [name, content] of [
      ['publish-artifact.yml', publishWorkflow],
      ['release.yml', releaseWorkflow],
      ['deploy.yml', deployWorkflow],
      ['deploy-stage.yml', deployStageWorkflow],
      ['deploy-provider.yml', deployProviderWorkflow],
      ['db-migrate.yml', migrateWorkflow],
      ['rollback.yml', rollbackWorkflow],
    ] as const) {
      const topPermissions = extractTopLevelSection(content, 'permissions');
      expect({ name, topPermissions }).toEqual({
        name,
        topPermissions: expect.stringMatching(/^permissions:\s*\n\s+contents:\s*read\s*$/),
      });
    }

    const releaseOnSection = extractTopLevelSection(releaseWorkflow, 'on');
    expect(releaseOnSection).toContain('workflow_run:');
    expect(releaseOnSection).toContain('- Publish Release Artifact');
    expect(releaseOnSection).toContain('- completed');
    expect(releaseOnSection).toContain('workflow_dispatch:');
    const releaseConcurrency = extractTopLevelSection(releaseWorkflow, 'concurrency');
    expect(releaseConcurrency).toContain('cancel-in-progress: false');
    expect(releaseConcurrency).not.toContain('queue:');

    const releaseJobs = parseWorkflowJobs(releaseWorkflow);
    const prepareReleaseSection = extractJobSection(releaseWorkflow, 'prepare-release');
    const publishReleaseSection = extractJobSection(releaseWorkflow, 'publish-release');
    expect(releaseJobs['prepare-release']?.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      packages: 'read',
      attestations: 'read',
    });
    expect(prepareReleaseSection).not.toContain(': write');
    expect(prepareReleaseSection).not.toContain('git checkout --detach');
    expect(prepareReleaseSection).toContain(
      'for required_file in package.json package-lock.json CHANGELOG.md docker-compose.ghcr.yml; do'
    );
    expect(prepareReleaseSection).toContain('git ls-tree "$TARGET_SHA" -- "$required_file"');
    expect(prepareReleaseSection).toContain('git show "${TARGET_SHA}:package.json"');
    expect(prepareReleaseSection).toContain('git show "${TARGET_SHA}:package-lock.json"');
    expect(prepareReleaseSection).toContain('git show "${TARGET_SHA}:CHANGELOG.md"');
    expect(prepareReleaseSection).toContain('git show "${TARGET_SHA}:docker-compose.ghcr.yml"');
    expect(releaseJobs['publish-release']?.needs).toEqual(['prepare-release']);
    expect(releaseJobs['publish-release']?.permissions).toEqual({
      contents: 'write',
      'id-token': 'write',
      attestations: 'write',
    });
    expect(publishReleaseSection).not.toContain('actions/checkout');
    expect(publishReleaseSection).not.toContain('npm ci');
    expect(publishReleaseSection).not.toContain('scripts/');
    expect(publishReleaseSection).toContain('sha256sum --check --strict SHA256SUMS');
    expect(publishReleaseSection).toContain('actions/attest-build-provenance@');
    expect(publishReleaseSection).toContain('gh release create');

    const preflightJobSection = extractJobSection(publishWorkflow, 'preflight');
    const buildJobSection = extractJobSection(publishWorkflow, 'build');
    const uploadSarifJobSection = extractJobSection(publishWorkflow, 'upload-sarif');
    const publishJobSection = extractJobSection(publishWorkflow, 'publish');

    // Job preflight scopes strictly read-only permissions (contents, actions, packages, attestations) with zero write scopes
    expect(preflightJobSection).toMatch(
      /permissions:\n\s+contents: read\n\s+actions: read\n\s+packages: read\n\s+attestations: read/
    );
    expect(preflightJobSection).not.toContain(': write');
    expect(publishWorkflow.match(/actions:\s*read/g) ?? []).toHaveLength(1);

    // Job build retains strictly contents: read (dropping security-events: write), with zero registry credentials
    expect(buildJobSection).toMatch(
      /permissions:\n\s+contents: read\n\s+strategy:/
    );
    expect(buildJobSection).not.toContain('security-events: write');
    expect(buildJobSection).not.toContain('packages: write');
    expect(buildJobSection).not.toContain('id-token: write');
    expect(buildJobSection).not.toContain('attestations: write');
    expect(buildJobSection).not.toContain('docker/login-action');
    expect(buildJobSection).not.toContain('DOCKERHUB_USERNAME');
    expect(buildJobSection).not.toContain('DOCKERHUB_TOKEN');

    // Job upload-sarif is checkout-free and holds only contents: read + security-events: write
    expect(uploadSarifJobSection).toMatch(
      /permissions:\n\s+contents: read\n\s+security-events: write/
    );
    expect(uploadSarifJobSection).not.toContain('actions/checkout');
    expect(uploadSarifJobSection).not.toContain('npm ');
    expect(uploadSarifJobSection).not.toContain('scripts/');

    // Job publish is checkout-free and scopes registry write + OIDC provenance signing without security-events: write
    expect(publishJobSection).toMatch(
      /permissions:\n\s+contents: read\n\s+packages: write\n\s+id-token: write\n\s+attestations: write\n\s+outputs:/
    );
    expect(publishJobSection).not.toContain('security-events: write');
    expect(publishJobSection).not.toContain('actions/checkout');
    expect(publishJobSection).not.toContain('npm ');
    expect(publishJobSection).not.toContain('scripts/');

    // Caller deploy.yml retains union of callee-required permissions for publish-artifact workflow_call
    expect(deployWorkflow).toMatch(
      /publish-artifact:\n[\s\S]*?permissions:\n\s+contents: read\n\s+actions: read\n\s+packages: write\n\s+security-events: write\n\s+id-token: write\n\s+attestations: write/
    );

    // actions: read and deployments: write in deploy.yml and deploy-stage.yml live strictly inside individual jobs (never top-level)
    const actionsReadMatches = deployWorkflow.match(/actions:\s*read/g) ?? [];
    expect(actionsReadMatches).toHaveLength(4);
    expect(deployStageWorkflow.match(/actions:\s*read/g) ?? []).toHaveLength(3);
    expect(deployWorkflow).toMatch(
      /ci-gate:[\s\S]*?permissions:\n\s+actions: read\n\s+contents: read\n\s+packages: read\n\s+attestations: read/
    );
    expect(migrateWorkflow).toMatch(
      /preflight:[\s\S]*?permissions:\n\s+contents: read\n\s+actions: read\n\s+packages: read\n\s+attestations: read/
    );
    expect(migrateWorkflow).toMatch(/migrate:\n\s+name: Execute Database Migrations\n\s+needs: \[preflight\]/);
    expect(migrateWorkflow).toMatch(
      /uses:\s*actions\/setup-node@[a-f0-9]{40}\s+#\s*v\d+\.\d+\.\d+[\s\S]*?node-version-file:\s*'\.nvmrc'[\s\S]*?cache:\s*'npm'/
    );
    expect(migrateWorkflow).toContain('run: npm ci --ignore-scripts');
    const migrateCheckoutIdx = migrateWorkflow.indexOf('ref: ${{ inputs.commit_sha }}');
    expect(migrateCheckoutIdx).toBeGreaterThan(-1);
    expect(migrateWorkflow.slice(migrateCheckoutIdx)).not.toContain('./.github/actions/');
    expect(migrateWorkflow).not.toContain('./.github/actions/');
    const schemaJobChunk = deployWorkflow.split('  schema-compatibility:\n')[1]?.split(/\n  [a-z-]+:\n/)[0] ?? '';
    expect(schemaJobChunk).toContain('deployments: read');
    expect(schemaJobChunk).not.toContain('actions: read');
    expect(schemaJobChunk).not.toContain('deployments: write');
    expect(schemaJobChunk).not.toContain('DATABASE_URL');
    expect(migrateWorkflow).not.toContain('deployments: write');
    const verifyJobChunk = deployStageWorkflow.split('  verify-deployment:\n')[1]?.split(/\n  [a-z-]+:\n/)[0] ?? '';
    expect(verifyJobChunk).not.toContain('actions: read');
    expect(deployWorkflow.match(/deployments:\s*write/g) ?? []).toHaveLength(2);
    expect(deployStageWorkflow.match(/deployments:\s*write/g) ?? []).toHaveLength(2);
    expect(deployProviderWorkflow.match(/deployments:\s*write/g) ?? []).toHaveLength(1);
    expect(rollbackWorkflow.match(/deployments:\s*write/g) ?? []).toHaveLength(1);
    expect(deployProviderWorkflow).toMatch(
      /deploy:[\s\S]*?permissions:\n\s+actions: read\n\s+contents: read\n\s+packages: read\n\s+attestations: read\n\s+deployments: write\n\s+id-token: write/
    );

    // Shared release concurrency group prevents v* tag and main runs from racing on :latest or BuildKit caches
    const publishConcurrency = extractTopLevelSection(publishWorkflow, 'concurrency');
    expect(publishConcurrency).toContain('group: publish-artifact-release');
    expect(publishConcurrency).toContain('cancel-in-progress: false');
    expect(publishConcurrency).not.toContain('queue:');
    expect(publishConcurrency).not.toContain('github.ref');

    // deploy.yml defines top-level non-canceling release concurrency while deploy-stage.yml scopes concurrency per environment
    const deployConcurrency = extractTopLevelSection(deployWorkflow, 'concurrency');
    expect(deployConcurrency).toContain('group: release-pipeline');
    expect(deployConcurrency).toContain('cancel-in-progress: false');
    expect(deployConcurrency).not.toContain('queue:');
    const deployStageConcurrency = extractTopLevelSection(deployStageWorkflow, 'concurrency');
    expect(deployStageConcurrency).toContain('group: deploy-env-${{ inputs.environment }}');
    expect(deployStageConcurrency).toContain('cancel-in-progress: false');
    expect(deployStageConcurrency).not.toContain('queue:');
  });

  it('triggers deploy.yml via workflow_run on CI completion for main instead of push', () => {
    const onSection = extractTopLevelSection(deployWorkflow, 'on');
    expect(onSection).not.toContain('push:');
    expect(onSection).toContain('workflow_run:');
    expect(onSection).toContain('- CI');
    expect(onSection).toContain('- completed');
    expect(onSection).toContain('- main');
    expect(onSection).toContain('workflow_dispatch:');
    expect(onSection).toContain('workflow_call:');
  });

  it('gates workflow_run on conclusion == success, event == push, and head_repository.full_name == github.repository', () => {
    expect(deployWorkflow).not.toContain("github.event_name == 'push'");

    const requiredChecks = [
      "github.event_name == 'workflow_run'",
      "github.event.workflow_run.conclusion == 'success'",
      "github.event.workflow_run.event == 'push'",
      'github.event.workflow_run.head_repository.full_name == github.repository',
    ];

    for (const check of requiredChecks) {
      expect(deployWorkflow).toContain(check);
    }

    // Staging and production stage jobs recognize successful workflow_run events alongside manual inputs
    expect(deployWorkflow).toMatch(
      /staging:[\s\S]*?github\.event\.workflow_run\.conclusion == 'success'[\s\S]*?inputs\.environment == 'staging'[\s\S]*?uses:\s*\.\/\.github\/workflows\/deploy-stage\.yml/
    );
    expect(deployWorkflow).toMatch(
      /production:[\s\S]*?github\.event\.workflow_run\.conclusion == 'success'[\s\S]*?inputs\.environment == 'production'[\s\S]*?uses:\s*\.\/\.github\/workflows\/deploy-stage\.yml/
    );
  });

  it('verifies a completed successful CI run for target_sha on workflow_dispatch and workflow_call and propagates resolved target_sha', () => {
    // Preflight gate checks ci.yml runs for targetSha on manual/reusable invocations via shared verify-release-target.sh --ci-only
    expect(deployWorkflow).toContain(
      'bash ./scripts/verify-release-target.sh --target-sha "$TARGET_SHA" --ci-only'
    );
    expect(deployWorkflow).toContain('WORKFLOW_RUN_HEAD_SHA: ${{ github.event.workflow_run.head_sha }}');
    expect(deployWorkflow).toContain('CURRENT_SHA: ${{ github.sha }}');
    expect(deployWorkflow).toContain('RELEASE_REF: ${{ inputs.release_ref }}');
    expect(deployWorkflow).toContain('INPUT_IMAGE_DIGEST: ${{ inputs.image_digest }}');

    // Resolved SHA aligned in schema-compatibility via scripts/verify-release-target.sh --skip-ci-check and passed to workflow calls
    expect(deployWorkflow).not.toContain('ref: ${{ needs.ci-gate.outputs.target_sha }}');
    expect(deployWorkflow).toMatch(
      /ci-gate:[\s\S]*?uses:\s*actions\/checkout@[a-f0-9]{40}[\s\S]*?if:\s*github\.event_name == 'workflow_dispatch' \|\| github\.event_name == 'workflow_call'/
    );
    expect(deployWorkflow).toMatch(
      /schema-compatibility:[\s\S]*?fetch-depth:\s*0[\s\S]*?TARGET_SHA:\s*\$\{\{\s*needs\.ci-gate\.outputs\.target_sha\s*\}\}[\s\S]*?verify-release-target\.sh "\$\{VERIFY_ARGS\[@\]\}"[\s\S]*?git checkout --detach "\$RESOLVED_TARGET_SHA"/
    );
    expect(deployWorkflow).toContain('commit_sha: ${{ needs.ci-gate.outputs.target_sha }}');
    expect(
      deployWorkflow.match(/commit_sha:\s*\$\{\{\s*needs\.ci-gate\.outputs\.target_sha\s*\}\}/g) ?? []
    ).toHaveLength(3);
    expect(deployWorkflow).toMatch(
      /staging:[\s\S]*?commit_sha:\s*\$\{\{\s*needs\.ci-gate\.outputs\.target_sha\s*\}\}/
    );
    expect(deployWorkflow).toMatch(
      /production:[\s\S]*?commit_sha:\s*\$\{\{\s*needs\.ci-gate\.outputs\.target_sha\s*\}\}/
    );
    expect(
      deployStageWorkflow.match(/commit_sha:\s*\$\{\{\s*inputs\.commit_sha\s*\}\}/g) ?? []
    ).toHaveLength(3);
    expect(deployStageWorkflow).toMatch(
      /database-migration:[\s\S]*?commit_sha:\s*\$\{\{\s*inputs\.commit_sha\s*\}\}/
    );
    expect(deployStageWorkflow).toMatch(
      /deploy-provider:[\s\S]*?commit_sha:\s*\$\{\{\s*inputs\.commit_sha\s*\}\}/
    );
    expect(deployStageWorkflow).toMatch(
      /rollback:[\s\S]*?needs:\s*\[deploy-provider,\s*verify-deployment\][\s\S]*?commit_sha:\s*\$\{\{\s*inputs\.commit_sha\s*\}\}/
    );
    expect(deployWorkflow).toContain('tag_name: ${{ needs.ci-gate.outputs.target_sha }}');
    expect(deployWorkflow).not.toContain('|| github.sha');

    expect(publishWorkflow).not.toContain('ref: ${{ inputs.commit_sha }}');
    expect(publishWorkflow).toContain('fetch-depth: 0');
    expect(publishWorkflow).toContain('INPUT_COMMIT_SHA: ${{ inputs.commit_sha }}');
    expect(publishWorkflow).toContain('RESOLVED_SHA: ${{ needs.preflight.outputs.resolved_sha }}');
    expect(publishWorkflow).toContain('git checkout --detach "$RESOLVED_SHA"');
    expect(publishWorkflow).toContain('org.opencontainers.image.revision=${{ needs.preflight.outputs.revision }}');
    expect(migrateWorkflow).toContain('ref: ${{ inputs.commit_sha }}');
    expect(migrateWorkflow).toContain('INPUT_COMMIT_SHA: ${{ inputs.commit_sha }}');
    expect(migrateWorkflow).toContain('fetch-depth: 0');
    expect(deployProviderWorkflow).toContain('ref: ${{ inputs.commit_sha }}');
    expect(deployProviderWorkflow).toContain('fetch-depth: 0');
    expect(deployProviderWorkflow).toContain('CURRENT_SHA: ${{ inputs.commit_sha || github.sha }}');
    expect(rollbackWorkflow).not.toContain('ref: ${{ inputs.commit_sha }}');
    expect(rollbackWorkflow).toContain('INPUT_COMMIT_SHA: ${{ inputs.commit_sha }}');
    expect(rollbackWorkflow).toContain('git checkout "$INPUT_COMMIT_SHA" -- prisma/migrations');
    expect(rollbackWorkflow).toContain('CURRENT_SHA: ${{ inputs.commit_sha || github.sha }}');
    const redeployChunk = rollbackWorkflow.split('  redeploy:\n')[1]?.split('\n  verify:\n')[0] ?? '';
    expect(redeployChunk).toContain('uses: ./.github/workflows/deploy-provider.yml');
    expect(redeployChunk).not.toContain('commit_sha:');
  });

  it('polls active ci.yml runs in publish-artifact.yml and blocks builds and provenance signing when CI has not passed', async () => {
    expect(publishWorkflow).toMatch(/build:\n\s+name:[^\n]+\n\s+needs:\s*\[preflight\]/);
    const runBlocks = extractRunBlocks(publishWorkflow);
    const pollCiScript = runBlocks.find((block) =>
      block.includes('verify-release-target.sh --target-sha "$RESOLVED_SHA" --poll-ci')
    );
    expect(pollCiScript).toBeDefined();

    const targetSha = 'abcdef0123456789abcdef0123456789abcdef01';
    let runsResponse: Array<Record<string, unknown>> = [];
    let onRequest: (() => void) | null = null;

    const server = http.createServer((req, res) => {
      if (req.url?.startsWith('/repos/fderuiter/wedding_website/actions/workflows/ci.yml/runs')) {
        const parsed = new URL(req.url, 'http://127.0.0.1');
        const page = Number(parsed.searchParams.get('page') || '1');
        const perPage = Number(parsed.searchParams.get('per_page') || '100');
        if (onRequest && page === 1) {
          onRequest();
        }
        const paged = runsResponse.slice((page - 1) * perPage, page * perPage);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workflow_runs: paged }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const apiBase = `http://127.0.0.1:${port}`;
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-ci-gate-'));
    fs.mkdirSync(path.join(tempDir, 'scripts'), { recursive: true });
    fs.copyFileSync(
      path.join(process.cwd(), 'scripts', 'verify-release-target.sh'),
      path.join(tempDir, 'scripts', 'verify-release-target.sh')
    );
    fs.chmodSync(path.join(tempDir, 'scripts', 'verify-release-target.sh'), 0o755);

    const execGate = (envOverrides: Record<string, string>) =>
      new Promise<{ status: number | null; stdout: string; stderr: string; summary: string }>(
        (resolve, reject) => {
          const summaryPath = path.join(tempDir, `summary-${Math.random().toString(36).slice(2)}.md`);
          fs.writeFileSync(summaryPath, '');
          const child = spawn('bash', ['-eo', 'pipefail', '-c', pollCiScript!], {
            cwd: tempDir,
            env: {
              ...process.env,
              GITHUB_API_URL: apiBase,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
              GITHUB_STEP_SUMMARY: summaryPath,
              GH_TOKEN: 'ghs_test_token',
              RESOLVED_SHA: targetSha,
              EVENT_NAME: 'workflow_dispatch',
              CI_POLL_INTERVAL_SECONDS: '1',
              CI_POLL_TIMEOUT_SECONDS: '5',
              CI_INITIAL_GRACE_SECONDS: '0',
              ...envOverrides,
            },
          });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
          });
          child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
          });
          child.on('error', reject);
          child.on('close', (code) => {
            resolve({
              status: code,
              stdout,
              stderr,
              summary: fs.readFileSync(summaryPath, 'utf8'),
            });
          });
        }
      );

    try {
      // 1. Fails closed immediately when no passing CI run exists
      runsResponse = [];
      const missingRes = await execGate({});
      expect(missingRes.status).not.toBe(0);
      expect(missingRes.stdout + missingRes.stderr).toContain('No completed successful ci.yml workflow run found');

      // 2. Fails closed when only fork, pull_request, null head_repository, or failed runs exist
      runsResponse = [
        {
          id: 101,
          event: 'push',
          updated_at: '2026-11-30T10:00:00Z',
          head_sha: targetSha,
          status: 'completed',
          conclusion: 'success',
          head_repository: { full_name: 'attacker/wedding_website' },
        },
        {
          id: 102,
          event: 'pull_request',
          updated_at: '2026-11-30T10:01:00Z',
          head_sha: targetSha,
          status: 'completed',
          conclusion: 'success',
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
        {
          id: 103,
          event: 'push',
          updated_at: '2026-11-30T10:02:00Z',
          head_sha: targetSha,
          status: 'completed',
          conclusion: 'success',
          head_repository: null,
        },
        {
          id: 104,
          event: 'push',
          updated_at: '2026-11-30T10:03:00Z',
          head_sha: targetSha,
          status: 'completed',
          conclusion: 'failure',
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
      ];
      const failedRes = await execGate({});
      expect(failedRes.status).not.toBe(0);

      // 3. Polls active ci.yml run on tag push across >100 paginated runs until completed with success
      let pollCalls = 0;
      onRequest = () => {
        pollCalls += 1;
        const filler = Array.from({ length: 102 }, (_, idx) => ({
          id: 1000 + idx,
          event: 'pull_request',
          updated_at: '2026-11-30T09:00:00Z',
          head_sha: targetSha,
          status: 'completed',
          conclusion: 'success',
          head_repository: null,
        }));
        if (pollCalls === 1) {
          runsResponse = [
            ...filler,
            {
              id: 205,
              event: 'push',
              updated_at: '2026-11-30T11:00:00Z',
              head_sha: targetSha,
              status: 'in_progress',
              conclusion: null,
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
          ];
        } else {
          runsResponse = [
            ...filler,
            {
              id: 205,
              event: 'push',
              updated_at: '2026-11-30T11:01:00Z',
              head_sha: targetSha,
              status: 'completed',
              conclusion: 'success',
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
          ];
        }
      };
      const polledPassRes = await execGate({ EVENT_NAME: 'push' });
      expect(polledPassRes.status).toBe(0);
      expect(pollCalls).toBeGreaterThanOrEqual(2);
      expect(polledPassRes.summary).toContain('**Verified CI Run ID:** `205`');

      // 4. Polls active ci.yml run and blocks when active run finishes with failure even if an older run succeeded
      let activeFailPolls = 0;
      onRequest = () => {
        activeFailPolls += 1;
        if (activeFailPolls === 1) {
          runsResponse = [
            {
              id: 301,
              event: 'workflow_dispatch',
              updated_at: '2026-11-30T12:00:00Z',
              head_sha: targetSha,
              status: 'queued',
              conclusion: null,
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
            {
              id: 200,
              event: 'push',
              updated_at: '2026-11-30T10:00:00Z',
              head_sha: targetSha,
              status: 'completed',
              conclusion: 'success',
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
          ];
        } else {
          runsResponse = [
            {
              id: 301,
              event: 'workflow_dispatch',
              updated_at: '2026-11-30T12:05:00Z',
              head_sha: targetSha,
              status: 'completed',
              conclusion: 'failure',
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
            {
              id: 200,
              event: 'push',
              updated_at: '2026-11-30T10:00:00Z',
              head_sha: targetSha,
              status: 'completed',
              conclusion: 'success',
              head_repository: { full_name: 'fderuiter/wedding_website' },
            },
          ];
        }
      };
      const polledFailRes = await execGate({ EVENT_NAME: 'push' });
      expect(polledFailRes.status).not.toBe(0);
      expect(polledFailRes.stdout + polledFailRes.stderr).toContain('completed without success');
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('passes event fields and inputs via env variables with zero direct ${{ ... }} interpolation in run scripts', () => {
    for (const [name, content] of [
      ['deploy.yml', deployWorkflow],
      ['deploy-stage.yml', deployStageWorkflow],
      ['publish-artifact.yml', publishWorkflow],
      ['db-migrate.yml', migrateWorkflow],
      ['deploy-provider.yml', deployProviderWorkflow],
      ['rollback.yml', rollbackWorkflow],
    ] as const) {
      const runBlocks = extractRunBlocks(content);
      expect(runBlocks.length).toBeGreaterThan(0);
      for (const block of runBlocks) {
        expect({ name, hasDirectInterpolation: /\$\{\{[\s\S]*?\}\}/.test(block) }).toEqual({
          name,
          hasDirectInterpolation: false,
        });
      }
    }
  });

  it('enforces SemVer :latest comparison, emits non-secret preflight flags, and resolves Docker Hub target slugs and tags inside mirror-dockerhub', () => {
    const preflightJobSection = extractJobSection(publishWorkflow, 'preflight');
    expect(preflightJobSection).toContain('dockerhub_enabled: ${{ steps.meta.outputs.dockerhub_enabled }}');
    expect(preflightJobSection).toContain('publish_latest: ${{ steps.meta.outputs.publish_latest }}');
    expect(preflightJobSection).toContain(
      "DOCKERHUB_USERNAME_CONFIGURED: ${{ secrets.DOCKERHUB_USERNAME != '' && 'true' || 'false' }}"
    );
    expect(preflightJobSection).not.toContain('dockerhub_repository');
    expect(preflightJobSection).not.toContain('dockerhub_tags');
    expect(preflightJobSection).not.toContain('DOCKERHUB_USERNAME: ${{ secrets.DOCKERHUB_USERNAME }}');

    const runBlocks = extractRunBlocks(publishWorkflow);
    const computeTagScripts = runBlocks.filter((block) => block.includes('primary_uri='));
    expect(computeTagScripts).toHaveLength(1);

    const parsedPublishForMeta = parseDocument(publishWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        'mirror-dockerhub'?: {
          steps?: Array<{ id?: string; name?: string; run?: string }>;
        };
      };
    };
    const dockerhubMetaStep = parsedPublishForMeta.jobs?.['mirror-dockerhub']?.steps?.find(
      (step) => step.id === 'dockerhub-meta'
    );
    expect(dockerhubMetaStep?.name).toBe('Resolve Docker Hub Target & Tags');
    expect(typeof dockerhubMetaStep?.run).toBe('string');
    const dockerhubMetaScript = dockerhubMetaStep?.run ?? '';

    const tempOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-tag-test-'));
    const repoDir = path.join(tempOutDir, 'repo');
    const outputFile = path.join(tempOutDir, 'github_output.txt');
    const sampleSha = '0123456789abcdef0123456789abcdef01234567';

    const runComputeMeta = (script: string, envOverrides: Record<string, string>) => {
      fs.writeFileSync(outputFile, '');
      const res = spawnSync('bash', ['-eo', 'pipefail', '-c', script], {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputFile,
          REGISTRY: 'ghcr.io',
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_SHA: sampleSha,
          EVENT_NAME: 'push',
          RAW_INPUT_TAG: '',
          INPUT_COMMIT_SHA: '',
          DOCKERHUB_USERNAME_CONFIGURED: 'true',
          DOCKERHUB_TOKEN: 'configured',
          ...envOverrides,
        },
      });
      expect(res.status).toBe(0);
      return fs.readFileSync(outputFile, 'utf8');
    };

    const runDockerhubMeta = (envOverrides: Record<string, string>, expectSuccess = true) => {
      fs.writeFileSync(outputFile, '');
      const res = spawnSync('bash', ['-eo', 'pipefail', '-c', dockerhubMetaScript], {
        cwd: repoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          DOCKERHUB_USERNAME: 'fderuiter',
          VAR_DOCKERHUB_REPOSITORY: '',
          TAG_NAME: 'v0.1.0',
          RESOLVED_SHA: sampleSha,
          PUBLISH_LATEST: 'true',
          ...envOverrides,
        },
      });
      if (expectSuccess) {
        expect(res.status).toBe(0);
      } else {
        expect(res.status).not.toBe(0);
      }
      return {
        status: res.status,
        combinedOutput: res.stdout + res.stderr,
        outputs: fs.readFileSync(outputFile, 'utf8'),
      };
    };

    try {
      fs.mkdirSync(repoDir, { recursive: true });
      execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoDir, 'README.md'), 'init\n');
      execFileSync('git', ['add', 'README.md'], { cwd: repoDir, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'initial'], { cwd: repoDir, stdio: 'ignore' });

      for (const computeTagScript of computeTagScripts) {
        // Clear any tags from previous loop iteration
        const existingTags = execFileSync('git', ['tag', '-l'], { cwd: repoDir, encoding: 'utf8' })
          .split(/\r?\n/)
          .filter(Boolean);
        for (const t of existingTags) {
          execFileSync('git', ['tag', '-d', t], { cwd: repoDir, stdio: 'ignore' });
        }

        // 1. First stable v0.1.0 tag push publishes version, SHA, and :latest on GHCR and emits non-secret boolean flags
        execFileSync('git', ['tag', 'v0.1.0'], { cwd: repoDir, stdio: 'ignore' });
        const initialOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
          GITHUB_REF: 'refs/tags/v0.1.0',
          GITHUB_REF_NAME: 'v0.1.0',
        });
        expect(initialOutputs).toContain('tag_name=v0.1.0');
        expect(initialOutputs).toContain('primary_uri=ghcr.io/fderuiter/wedding_website:v0.1.0');
        expect(initialOutputs).toContain('dockerhub_enabled=true');
        expect(initialOutputs).toContain('publish_latest=true');
        expect(initialOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:v0.1.0,ghcr.io/fderuiter/wedding_website:${sampleSha},ghcr.io/fderuiter/wedding_website:latest`
        );
        expect(initialOutputs).not.toContain('dockerhub_repository=');
        expect(initialOutputs).not.toContain('dockerhub_tags=');

        // 1b. Missing or partial Docker Hub credentials emit dockerhub_enabled=false
        const noSecretsOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
          GITHUB_REF: 'refs/tags/v0.1.0',
          GITHUB_REF_NAME: 'v0.1.0',
          DOCKERHUB_USERNAME_CONFIGURED: 'false',
          DOCKERHUB_TOKEN: '',
        });
        expect(noSecretsOutputs).toContain('dockerhub_enabled=false');

        const usernameOnlyOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
          GITHUB_REF: 'refs/tags/v0.1.0',
          GITHUB_REF_NAME: 'v0.1.0',
          DOCKERHUB_USERNAME_CONFIGURED: 'true',
          DOCKERHUB_TOKEN: '',
        });
        expect(usernameOnlyOutputs).toContain('dockerhub_enabled=false');

        const tokenOnlyOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
          GITHUB_REF: 'refs/tags/v0.1.0',
          GITHUB_REF_NAME: 'v0.1.0',
          DOCKERHUB_USERNAME_CONFIGURED: 'false',
          DOCKERHUB_TOKEN: 'configured',
        });
        expect(tokenOnlyOutputs).toContain('dockerhub_enabled=false');

        // 2. Pre-release v* tag publishes version + SHA without overwriting :latest
        execFileSync('git', ['tag', 'v0.2.0-rc.1'], { cwd: repoDir, stdio: 'ignore' });
        const preReleaseOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REF: 'refs/tags/v0.2.0-rc.1',
          GITHUB_REF_NAME: 'v0.2.0-rc.1',
        });
        expect(preReleaseOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:v0.2.0-rc.1,ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(preReleaseOutputs).toContain('publish_latest=false');
        expect(preReleaseOutputs).not.toContain(':latest');

        // 3. Maintenance N-1 patch tag v1.4.3 when v2.0.0 already exists omits :latest
        execFileSync('git', ['tag', 'v2.0.0'], { cwd: repoDir, stdio: 'ignore' });
        execFileSync('git', ['tag', 'v1.4.3'], { cwd: repoDir, stdio: 'ignore' });
        const maintenanceOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REF: 'refs/tags/v1.4.3',
          GITHUB_REF_NAME: 'v1.4.3',
        });
        expect(maintenanceOutputs).toContain('tag_name=v1.4.3');
        expect(maintenanceOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:v1.4.3,ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(maintenanceOutputs).toContain('publish_latest=false');
        expect(maintenanceOutputs).not.toContain(':latest');

        // 4. Pushing v2.1.0 when v2.0.0 and pre-release v2.2.0-rc.1 exist updates :latest
        execFileSync('git', ['tag', 'v2.2.0-rc.1'], { cwd: repoDir, stdio: 'ignore' });
        execFileSync('git', ['tag', 'v2.1.0'], { cwd: repoDir, stdio: 'ignore' });
        const highestStableOutputs = runComputeMeta(computeTagScript, {
          GITHUB_REF: 'refs/tags/v2.1.0',
          GITHUB_REF_NAME: 'v2.1.0',
        });
        expect(highestStableOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:v2.1.0,ghcr.io/fderuiter/wedding_website:${sampleSha},ghcr.io/fderuiter/wedding_website:latest`
        );
        expect(highestStableOutputs).toContain('publish_latest=true');

        // 5. Default-branch build without version tag and manual workflow_dispatch runs never publish :latest
        const mainUntaggedOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'push',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
        });
        expect(mainUntaggedOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(mainUntaggedOutputs).toContain('publish_latest=false');
        expect(mainUntaggedOutputs).not.toContain(':latest');

        const manualMainDispatchOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
          INPUT_COMMIT_SHA: sampleSha,
        });
        expect(manualMainDispatchOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(manualMainDispatchOutputs).toContain('publish_latest=false');
        expect(manualMainDispatchOutputs).not.toContain(':latest');

        const manualTagRefDispatchOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_REF: 'refs/tags/v2.1.0',
          GITHUB_REF_NAME: 'v2.1.0',
          INPUT_COMMIT_SHA: sampleSha,
        });
        expect(manualTagRefDispatchOutputs).toContain('publish_latest=false');
        expect(manualTagRefDispatchOutputs).not.toContain(':latest');

        // 6. Feature branch dispatch and workflow_call with explicit SHA never publish :latest
        const branchOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_REF: 'refs/heads/feature/test-branch',
          GITHUB_REF_NAME: 'feature/test-branch',
        });
        expect(branchOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(branchOutputs).toContain('publish_latest=false');
        expect(branchOutputs).not.toContain(':latest');

        // Verify manual workflow_dispatch on main with explicit commit_sha (empty tag_name) publishes ONLY the SHA tag and never overwrites :latest
        const manualCommitShaOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_SHA: 'ffffffffffffffffffffffffffffffffffffffff',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
          RAW_INPUT_TAG: '',
          INPUT_COMMIT_SHA: sampleSha,
        });
        expect(manualCommitShaOutputs).toContain(`tag_name=${sampleSha}`);
        expect(manualCommitShaOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(manualCommitShaOutputs).toContain('publish_latest=false');
        expect(manualCommitShaOutputs).not.toContain(':latest');

        // Verify manual workflow_dispatch on main with explicit commit_sha and custom tag_name publishes custom + SHA tags and never :latest
        const manualCustomTagOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_SHA: 'ffffffffffffffffffffffffffffffffffffffff',
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
          RAW_INPUT_TAG: 'hotfix-20261122',
          INPUT_COMMIT_SHA: sampleSha,
        });
        expect(manualCustomTagOutputs).toContain('tag_name=hotfix-20261122');
        expect(manualCustomTagOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:hotfix-20261122,ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(manualCustomTagOutputs).toContain('publish_latest=false');
        expect(manualCustomTagOutputs).not.toContain(':latest');

        // Verify workflow_call with explicit commit SHA tag publishes only the SHA tag
        const shaOutputs = runComputeMeta(computeTagScript, {
          EVENT_NAME: 'workflow_call',
          GITHUB_SHA: sampleSha,
          GITHUB_REF: 'refs/heads/main',
          GITHUB_REF_NAME: 'main',
          RAW_INPUT_TAG: sampleSha,
          INPUT_COMMIT_SHA: sampleSha,
        });
        expect(shaOutputs).toContain(`tag_name=${sampleSha}`);
        expect(shaOutputs).toContain(
          `tags=ghcr.io/fderuiter/wedding_website:${sampleSha}`
        );
        expect(shaOutputs).toContain('publish_latest=false');
        expect(shaOutputs).not.toContain(':latest');
      }

      // 7. Runtime tests for mirror-dockerhub dockerhub-meta step
      // 7a. Personal username slug with case normalization and :latest enabled
      const personalSlugRes = runDockerhubMeta({
        GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
        DOCKERHUB_USERNAME: 'FdeRuiter',
        TAG_NAME: 'v0.1.0',
        RESOLVED_SHA: sampleSha,
        PUBLISH_LATEST: 'true',
      });
      expect(personalSlugRes.outputs).toContain('repository=fderuiter/wedding_website');
      expect(personalSlugRes.outputs).toContain(
        `tags=fderuiter/wedding_website:v0.1.0,fderuiter/wedding_website:${sampleSha},fderuiter/wedding_website:latest`
      );

      // 7b. VAR_DOCKERHUB_REPOSITORY override (trims whitespace)
      const customSlugRes = runDockerhubMeta({
        GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
        DOCKERHUB_USERNAME: 'fderuiter',
        VAR_DOCKERHUB_REPOSITORY: ' custom-org/wedding-site ',
        TAG_NAME: 'v2.1.0',
        RESOLVED_SHA: sampleSha,
        PUBLISH_LATEST: 'true',
      });
      expect(customSlugRes.outputs).toContain('repository=custom-org/wedding-site');
      expect(customSlugRes.outputs).toContain(
        `tags=custom-org/wedding-site:v2.1.0,custom-org/wedding-site:${sampleSha},custom-org/wedding-site:latest`
      );

      // 7c. PUBLISH_LATEST=false omits :latest while keeping tag + SHA
      const noLatestRes = runDockerhubMeta({
        TAG_NAME: 'v1.4.3',
        RESOLVED_SHA: sampleSha,
        PUBLISH_LATEST: 'false',
      });
      expect(noLatestRes.outputs).toContain('repository=fderuiter/wedding_website');
      expect(noLatestRes.outputs).toContain(
        `tags=fderuiter/wedding_website:v1.4.3,fderuiter/wedding_website:${sampleSha}`
      );
      expect(noLatestRes.outputs).not.toContain(':latest');

      // 7d. SHA-only tag omits duplicate SHA tag and :latest
      const shaOnlyRes = runDockerhubMeta({
        TAG_NAME: sampleSha,
        RESOLVED_SHA: sampleSha,
        PUBLISH_LATEST: 'false',
      });
      expect(shaOnlyRes.outputs).toContain(`tags=fderuiter/wedding_website:${sampleSha}\n`);
      expect(shaOnlyRes.outputs).not.toContain(':latest');

      // 7e. Invalid VAR_DOCKERHUB_REPOSITORY slug fails closed
      const invalidCustomSlugRes = runDockerhubMeta(
        {
          VAR_DOCKERHUB_REPOSITORY: 'Invalid_Upper/Bad Repo',
        },
        false
      );
      expect(invalidCustomSlugRes.combinedOutput).toContain('Invalid Docker Hub repository slug');

      // 7f. Invalid username slug fails closed
      const invalidUsernameSlugRes = runDockerhubMeta(
        {
          DOCKERHUB_USERNAME: 'bad user!',
          VAR_DOCKERHUB_REPOSITORY: '',
        },
        false
      );
      expect(invalidUsernameSlugRes.combinedOutput).toContain('Invalid Docker Hub repository slug');

      // 7g. Missing DOCKERHUB_USERNAME fails closed
      const missingUsernameRes = runDockerhubMeta(
        {
          DOCKERHUB_USERNAME: '',
        },
        false
      );
      expect(missingUsernameRes.combinedOutput).toContain('Missing DOCKERHUB_USERNAME secret');
    } finally {
      fs.rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  it('builds, Trivy-scans, and smoke-tests native amd64 and arm64 OCI archives once without registry credentials before verifying and publishing provenance-attested multi-platform indexes', () => {
    expect(publishWorkflow).not.toContain('setup-qemu-action');
    expect(publishWorkflow).toContain('runner: ubuntu-latest');
    expect(publishWorkflow).toContain('runner: ubuntu-24.04-arm');
    expect(publishWorkflow).toContain('platform: linux/amd64');
    expect(publishWorkflow).toContain('platform: linux/arm64');
    expect(publishWorkflow).toContain('cache-from: type=gha,scope=release-app-${{ matrix.arch }}');
    expect(publishWorkflow).toContain(
      'cache-to: type=gha,scope=release-app-${{ matrix.arch }},mode=max'
    );
    expect(publishWorkflow).toContain('GHA_CACHE_SCOPE: release-app-${{ matrix.arch }}');
    expect(publishWorkflow).not.toContain('scope=app-');
    expect(publishWorkflow).toContain('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
    expect(publishWorkflow).toContain('key: release-buildkit-deps-${{ matrix.arch }}-');
    expect(publishWorkflow).toContain('key: release-buildkit-next-${{ matrix.arch }}-');
    expect(publishWorkflow).not.toContain('restore-keys');
    expect(publishWorkflow).toContain('--no-same-owner --no-same-permissions');
    expect(publishWorkflow).toContain('validate_cache_archive');
    for (const mountTarget of ['/var/cache/apt', '/var/lib/apt', '/root/.npm', '/app/.next/cache']) {
      expect(publishWorkflow).toContain(`target=${mountTarget}`);
    }

    // Verify build job depends on preflight, compiles once as an OCI archive with provenance: false & sbom: false, loads wedding-website:latest, scans, smoke-tests, and uploads zstd archive without registry login
    expect(publishWorkflow.match(/uses:\s*docker\/build-push-action@/g)).toHaveLength(1);
    const buildJobSection = extractJobSection(publishWorkflow, 'build');
    const uploadSarifJobSection = extractJobSection(publishWorkflow, 'upload-sarif');
    expect(buildJobSection).toContain('needs: [preflight]');
    expect(buildJobSection).toContain("if: needs.preflight.outputs.promote_existing != 'true'");
    expect(buildJobSection.match(/uses:\s*docker\/build-push-action@/g)).toHaveLength(1);
    expect(buildJobSection).toContain('provenance: false');
    expect(buildJobSection).toContain('sbom: false');
    expect(buildJobSection).toContain('org.opencontainers.image.revision=${{ needs.preflight.outputs.revision }}');
    expect(buildJobSection).toContain(
      'manifest:org.opencontainers.image.revision=${{ needs.preflight.outputs.revision }}'
    );
    expect(buildJobSection).toContain('outputs: type=oci,dest=/tmp/oci-${{ matrix.arch }}.tar');
    expect(buildJobSection).not.toContain('push-by-digest=true');
    expect(buildJobSection).not.toContain('docker/login-action');
    expect(buildJobSection).not.toContain('github/codeql-action/upload-sarif');

    const buildArchiveIdx = buildJobSection.indexOf('outputs: type=oci,dest=/tmp/oci-${{ matrix.arch }}.tar');
    const loadDaemonIdx = buildJobSection.indexOf('skopeo copy "oci-archive:${OCI_TAR}" "docker-daemon:wedding-website:latest"');
    const trivyIdx = buildJobSection.indexOf('aquasecurity/trivy-action');
    const sarifArtifactIdx = buildJobSection.indexOf('name: trivy-sarif-${{ matrix.arch }}');
    const smokeIdx = buildJobSection.indexOf('node scripts/test-container.mjs');
    const compressIdx = buildJobSection.indexOf('zstd -T0 -f "$OCI_TAR"');
    const uploadArtifactIdx = buildJobSection.indexOf('name: oci-archive-${{ matrix.arch }}');

    expect(buildArchiveIdx).toBeGreaterThan(-1);
    expect(loadDaemonIdx).toBeGreaterThan(buildArchiveIdx);
    expect(trivyIdx).toBeGreaterThan(loadDaemonIdx);
    expect(sarifArtifactIdx).toBeGreaterThan(trivyIdx);
    expect(smokeIdx).toBeGreaterThan(sarifArtifactIdx);
    expect(compressIdx).toBeGreaterThan(smokeIdx);
    expect(uploadArtifactIdx).toBeGreaterThan(compressIdx);

    expect(buildJobSection).toContain('image-ref: wedding-website:latest');
    expect(buildJobSection).toContain("ignore-unfixed: 'true'");
    expect(buildJobSection).toContain("severity: 'CRITICAL,HIGH,MEDIUM'");
    expect(buildJobSection).toContain("exit-code: '1'");
    expect(buildJobSection).toContain("format: 'spdx-json'");
    expect(buildJobSection).toContain("output: 'sbom-${{ matrix.arch }}.spdx.json'");
    expect(buildJobSection).toContain('/tmp/oci-handoff/sha256-${{ matrix.arch }}.sums');
    expect(buildJobSection).toContain('compression-level: 0');

    expect(uploadSarifJobSection).toContain('needs: [preflight, build]');
    expect(uploadSarifJobSection).toContain('github/codeql-action/upload-sarif');
    expect(uploadSarifJobSection).toContain("category: 'trivy-${{ matrix.arch }}'");
    expect(uploadSarifJobSection).not.toContain('actions/checkout');

    // Verify preflight promoted metadata checksum manifest wiring
    const preflightJobSection = extractJobSection(publishWorkflow, 'preflight');
    expect(preflightJobSection).toContain(
      'promoted_sums_sha256: ${{ steps.extract-promoted.outputs.promoted_sums_sha256 }}'
    );
    expect(preflightJobSection).toContain('id: extract-promoted');
    expect(preflightJobSection).toContain('--output /tmp/oci-handoff/sha256-promoted.sums');
    expect(preflightJobSection).toContain('--manifest /tmp/oci-handoff/sha256-promoted.sums');
    expect(preflightJobSection).toContain(
      'echo "promoted_sums_sha256=${PROMOTED_SUMS_SHA256}" >> "$GITHUB_OUTPUT"'
    );
    expect(preflightJobSection).toContain('/tmp/oci-handoff/sha256-promoted.sums');

    // Verify publish job step ordering (GHCR-only, fail-closed): download -> verify SBOMs -> scoped DOCKER_CONFIG -> GHCR login -> skopeo inspect & copy --preserve-digests -> merge -> index SBOM -> v4.2.2 per-arch & index GHCR provenance + SPDX SBOM attestations -> upload verified SBOM artifact -> DOCKER_CONFIG cleanup -> summary
    const publishJobSection = extractJobSection(publishWorkflow, 'publish');
    const mirrorJobSection = extractJobSection(publishWorkflow, 'mirror-dockerhub');
    expect(publishJobSection).toContain('needs: [preflight, build]');
    expect(publishJobSection).toContain(
      "(needs.build.result == 'success' || (needs.preflight.outputs.promote_existing == 'true' && needs.build.result == 'skipped'))"
    );
    expect(publishJobSection).toContain(
      'PROMOTED_SUMS_SHA256: ${{ needs.preflight.outputs.promoted_sums_sha256 }}'
    );
    expect(publishJobSection).toContain('SUMS_FILE="/tmp/oci-handoff/sha256-promoted.sums"');
    expect(publishJobSection).toContain('sha256sum --check --strict "sha256-promoted.sums"');

    // Canonical publish job must contain zero references to Docker Hub
    expect(publishJobSection).not.toContain('DOCKERHUB_USERNAME');
    expect(publishJobSection).not.toContain('DOCKERHUB_TOKEN');
    expect(publishJobSection).not.toContain('dockerhub_repository');
    expect(publishJobSection).not.toContain('docker.io');

    const downloadIdx = publishJobSection.indexOf('actions/download-artifact@');
    const verifySbomIdx = publishJobSection.indexOf('- name: Verify Per-Architecture SPDX SBOM Artifacts');
    const createScopedConfigIdx = publishJobSection.indexOf('- name: Create Scoped Registry Auth Directory');
    const ghcrLoginIdx = publishJobSection.indexOf('registry: ghcr.io');
    const skopeoInspectIdx = publishJobSection.indexOf("skopeo inspect --format '{{.Digest}}'");
    const skopeoCopyIdx = publishJobSection.indexOf('skopeo copy --preserve-digests', skopeoInspectIdx);
    const mergeIdx = publishJobSection.indexOf('docker buildx imagetools create');
    const indexSbomIdx = publishJobSection.indexOf('- name: Generate Multi-Platform Index SPDX SBOM');
    const primaryAmd64AttestIdx = publishJobSection.indexOf('- name: Attest amd64 Build Provenance');
    const primaryArm64AttestIdx = publishJobSection.indexOf('- name: Attest arm64 Build Provenance');
    const primaryAttestIdx = publishJobSection.indexOf('- name: Attest Build Provenance');
    const primaryAmd64SbomIdx = publishJobSection.indexOf('- name: Attest amd64 SPDX SBOM');
    const primaryArm64SbomIdx = publishJobSection.indexOf('- name: Attest arm64 SPDX SBOM');
    const primaryIndexSbomIdx = publishJobSection.indexOf('- name: Attest Index SPDX SBOM');
    const generateSbomSumsIdx = publishJobSection.indexOf('- name: Generate SPDX SBOM Checksum Manifest');
    const uploadSbomArtifactIdx = publishJobSection.indexOf('- name: Upload Verified SPDX SBOM Artifact');

    expect(downloadIdx).toBeGreaterThan(-1);
    expect(verifySbomIdx).toBeGreaterThan(downloadIdx);
    expect(createScopedConfigIdx).toBeGreaterThan(verifySbomIdx);
    expect(ghcrLoginIdx).toBeGreaterThan(createScopedConfigIdx);
    expect(skopeoInspectIdx).toBeGreaterThan(ghcrLoginIdx);
    expect(skopeoCopyIdx).toBeGreaterThan(skopeoInspectIdx);
    expect(mergeIdx).toBeGreaterThan(skopeoCopyIdx);
    expect(indexSbomIdx).toBeGreaterThan(mergeIdx);
    expect(primaryAmd64AttestIdx).toBeGreaterThan(indexSbomIdx);
    expect(primaryArm64AttestIdx).toBeGreaterThan(primaryAmd64AttestIdx);
    expect(primaryAttestIdx).toBeGreaterThan(primaryArm64AttestIdx);
    expect(primaryAmd64SbomIdx).toBeGreaterThan(primaryAttestIdx);
    expect(primaryArm64SbomIdx).toBeGreaterThan(primaryAmd64SbomIdx);
    expect(primaryIndexSbomIdx).toBeGreaterThan(primaryArm64SbomIdx);
    expect(generateSbomSumsIdx).toBeGreaterThan(primaryIndexSbomIdx);
    expect(uploadSbomArtifactIdx).toBeGreaterThan(generateSbomSumsIdx);

    expect(publishJobSection).not.toContain('c0744595e72338575084a4bf85ed76e1eb521ddf');
    expect(
      publishJobSection.match(
        /uses:\s*actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2/g
      )
    ).toHaveLength(3);
    expect(
      publishJobSection.match(
        /uses:\s*actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4\.2\.2/g
      )
    ).toHaveLength(3);
    expect(publishJobSection).toContain('subject-digest: ${{ steps.merge.outputs.amd64_digest }}');
    expect(publishJobSection).toContain('subject-digest: ${{ steps.merge.outputs.arm64_digest }}');
    expect(publishJobSection).toContain('sbom-path: /tmp/oci-handoff/sbom-amd64.spdx.json');
    expect(publishJobSection).toContain('sbom-path: /tmp/oci-handoff/sbom-arm64.spdx.json');
    expect(publishJobSection).toContain('sbom-path: /tmp/oci-handoff/sbom-index.spdx.json');
    expect(publishJobSection).toContain('name: published-spdx-sboms');
    expect(publishJobSection).toContain('/tmp/oci-handoff/sha256-sboms.sums');
    expect(publishJobSection).toContain('image_uri: ${{ needs.preflight.outputs.primary_uri }}');
    expect(publishJobSection).toContain('image_tag: ${{ needs.preflight.outputs.tag_name }}');
    expect(publishJobSection).toContain('image_digest: ${{ steps.merge.outputs.digest }}');
    expect(publishJobSection).toContain('amd64_digest: ${{ steps.merge.outputs.amd64_digest }}');
    expect(publishJobSection).toContain('arm64_digest: ${{ steps.merge.outputs.arm64_digest }}');
    expect(publishJobSection).toContain('sboms_manifest_sha256: ${{ steps.sbom-sums.outputs.sboms_manifest_sha256 }}');
    const cleanupDockerIdx = publishJobSection.indexOf('- name: Clean Up Scoped Registry Auth Directory');
    const summaryIdx = publishJobSection.indexOf('- name: Summary');
    expect(cleanupDockerIdx).toBeGreaterThan(uploadSbomArtifactIdx);
    expect(summaryIdx).toBeGreaterThan(cleanupDockerIdx);

    // Verify mirror-dockerhub job is isolated, checkout-free, non-blocking, least-privilege, and preserves all 6 Docker Hub attestations
    expect(mirrorJobSection).toContain('needs: [preflight, publish]');
    expect(mirrorJobSection).toContain("if: needs.preflight.outputs.dockerhub_enabled == 'true'");
    expect(mirrorJobSection).toContain('continue-on-error: true');
    expect(mirrorJobSection).not.toContain('actions/checkout');
    expect(mirrorJobSection).not.toContain('packages: write');
    expect(mirrorJobSection).not.toContain('security-events: write');
    expect(mirrorJobSection).not.toContain('needs.preflight.outputs.dockerhub_repository');
    expect(mirrorJobSection).not.toContain('needs.preflight.outputs.dockerhub_tags');
    expect(
      mirrorJobSection.match(
        /uses:\s*actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2/g
      )
    ).toHaveLength(3);
    expect(
      mirrorJobSection.match(
        /uses:\s*actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4\.2\.2/g
      )
    ).toHaveLength(3);
    expect(mirrorJobSection).toContain('subject-name: docker.io/${{ steps.dockerhub-meta.outputs.repository }}');
    expect(mirrorJobSection).toContain('subject-digest: ${{ steps.merge-dockerhub.outputs.dockerhub_digest }}');
    expect(mirrorJobSection).toContain('create-storage-record: false');
    expect(mirrorJobSection).toContain('::warning::');
    expect(mirrorJobSection).toContain(
      'EXPECTED_SBOMS_MANIFEST_SHA256: ${{ needs.publish.outputs.sboms_manifest_sha256 }}'
    );
    expect(mirrorJobSection).toContain('sha256sum --check --strict sha256-sboms.sums');

    // Verify GHCR per-architecture provenance and GHCR per-architecture SBOM signing skip when promote_existing == 'true', while index attestations and mirror-dockerhub attestations stay active
    const parsedPublishDoc = parseDocument(publishWorkflow, { version: '1.2', strict: true }).toJS() as {
      on?: {
        workflow_call?: {
          outputs?: Record<string, { value?: string }>;
        };
      };
      jobs?: {
        preflight?: {
          outputs?: Record<string, string>;
        };
        publish?: {
          'continue-on-error'?: boolean;
          outputs?: Record<string, string>;
          steps?: Array<{
            id?: string;
            name?: string;
            if?: string;
            uses?: string;
            run?: string;
            env?: Record<string, string>;
            with?: Record<string, unknown>;
          }>;
        };
        'mirror-dockerhub'?: {
          needs?: string[];
          if?: string;
          'continue-on-error'?: boolean;
          'timeout-minutes'?: number;
          permissions?: Record<string, string>;
          steps?: Array<{
            id?: string;
            name?: string;
            if?: string;
            uses?: string;
            run?: string;
            env?: Record<string, string>;
            with?: Record<string, unknown>;
            'timeout-minutes'?: number;
          }>;
        };
      };
    };
    expect(parsedPublishDoc.jobs?.preflight?.outputs?.dockerhub_enabled).toBe(
      '${{ steps.meta.outputs.dockerhub_enabled }}'
    );
    expect(parsedPublishDoc.jobs?.publish?.outputs?.sboms_manifest_sha256).toBe(
      '${{ steps.sbom-sums.outputs.sboms_manifest_sha256 }}'
    );
    expect(parsedPublishDoc.jobs?.publish?.['continue-on-error']).toBeUndefined();
    expect(parsedPublishDoc.on?.workflow_call?.outputs?.image_uri?.value).toBe(
      '${{ jobs.publish.outputs.image_uri }}'
    );
    expect(parsedPublishDoc.on?.workflow_call?.outputs?.image_tag?.value).toBe(
      '${{ jobs.publish.outputs.image_tag }}'
    );
    expect(parsedPublishDoc.on?.workflow_call?.outputs?.image_digest?.value).toBe(
      '${{ jobs.publish.outputs.image_digest }}'
    );

    const publishSteps = parsedPublishDoc.jobs?.publish?.steps ?? [];
    const findPublishStep = (name: string) => publishSteps.find((step) => step.name === name);

    for (const gatedStepName of [
      'Attest amd64 Build Provenance',
      'Attest arm64 Build Provenance',
      'Attest amd64 SPDX SBOM',
      'Attest arm64 SPDX SBOM',
    ]) {
      expect(findPublishStep(gatedStepName)?.if ?? '').toContain(
        "needs.preflight.outputs.promote_existing != 'true'"
      );
    }
    for (const activeStepName of [
      'Attest Build Provenance',
      'Attest Index SPDX SBOM',
    ]) {
      expect(findPublishStep(activeStepName)?.if ?? '').not.toContain('promote_existing');
    }
    for (const ghcrAttestStepName of [
      'Attest amd64 Build Provenance',
      'Attest arm64 Build Provenance',
      'Attest Build Provenance',
      'Attest amd64 SPDX SBOM',
      'Attest arm64 SPDX SBOM',
      'Attest Index SPDX SBOM',
    ]) {
      const attestStep = findPublishStep(ghcrAttestStepName);
      expect(attestStep?.with?.['push-to-registry']).toBe(true);
      expect(attestStep?.env).toEqual({
        HOME: '${{ steps.docker-config.outputs.docker_home }}',
        DOCKER_CONFIG: '${{ steps.docker-config.outputs.docker_config }}',
      });
    }
    expect(findPublishStep('Clean Up Scoped Registry Auth Directory')?.if).toBe('always()');
    expect(findPublishStep('Clean Up Scoped Registry Auth Directory')?.env).toEqual({
      SCOPED_DOCKER_HOME: '${{ steps.docker-config.outputs.docker_home }}',
      SCOPED_DOCKER_CONFIG: '${{ steps.docker-config.outputs.docker_config }}',
    });

    const sbomSumsStep = findPublishStep('Generate SPDX SBOM Checksum Manifest');
    expect(sbomSumsStep?.id).toBe('sbom-sums');
    expect(sbomSumsStep?.if).toBe("needs.preflight.outputs.dockerhub_enabled == 'true'");
    const uploadSbomStep = findPublishStep('Upload Verified SPDX SBOM Artifact');
    expect(uploadSbomStep?.if).toBe("needs.preflight.outputs.dockerhub_enabled == 'true'");
    expect(String(uploadSbomStep?.with?.path ?? '')).toContain('/tmp/oci-handoff/sha256-sboms.sums');

    const mirrorJob = parsedPublishDoc.jobs?.['mirror-dockerhub'];
    expect(mirrorJob?.needs).toEqual(['preflight', 'publish']);
    expect(mirrorJob?.if).toBe("needs.preflight.outputs.dockerhub_enabled == 'true'");
    expect(mirrorJob?.['continue-on-error']).toBe(true);
    expect(mirrorJob?.['timeout-minutes']).toBeGreaterThanOrEqual(1);
    expect(mirrorJob?.['timeout-minutes']).toBeLessThanOrEqual(60);
    expect(mirrorJob?.permissions).toEqual({
      contents: 'read',
      packages: 'read',
      'id-token': 'write',
      attestations: 'write',
    });

    const mirrorSteps = mirrorJob?.steps ?? [];
    expect(mirrorSteps[0]?.name).toBe('Resolve Docker Hub Target & Tags');
    const findMirrorStep = (name: string) => mirrorSteps.find((step) => step.name === name);
    for (const dockerHubAttestStepName of [
      'Attest Docker Hub amd64 Build Provenance (optional)',
      'Attest Docker Hub arm64 Build Provenance (optional)',
      'Attest Docker Hub Build Provenance (optional)',
      'Attest Docker Hub amd64 SPDX SBOM (optional)',
      'Attest Docker Hub arm64 SPDX SBOM (optional)',
      'Attest Docker Hub Index SPDX SBOM (optional)',
    ]) {
      const mirrorAttestStep = findMirrorStep(dockerHubAttestStepName);
      expect(mirrorAttestStep?.if ?? '').toBe(
        "steps.merge-dockerhub.outputs.dockerhub_digest != ''"
      );
      expect(mirrorAttestStep?.with?.['push-to-registry']).toBe(true);
      expect(mirrorAttestStep?.env).toEqual({
        HOME: '${{ steps.docker-config.outputs.docker_home }}',
        DOCKER_CONFIG: '${{ steps.docker-config.outputs.docker_config }}',
      });
    }
    expect(findMirrorStep('Clean Up Scoped Registry Auth Directory')?.if).toBe('always()');
    expect(findMirrorStep('Clean Up Scoped Registry Auth Directory')?.env).toEqual({
      SCOPED_DOCKER_HOME: '${{ steps.docker-config.outputs.docker_home }}',
      SCOPED_DOCKER_CONFIG: '${{ steps.docker-config.outputs.docker_config }}',
    });
    expect(findMirrorStep('Report Docker Hub Mirror Failure')?.if).toBe('failure()');

    // Downstream release.yml and deploy.yml gate on canonical GHCR workflow completion/publish outputs and remain unblocked when mirror-dockerhub fails with continue-on-error: true
    expect(releaseWorkflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(deployWorkflow).toContain('needs.publish-artifact.outputs.image_digest');
    expect(deployWorkflow).toContain("needs.publish-artifact.result == 'success'");
  });

  it('creates scoped docker_home/.docker credentials readable via os.homedir() for actions/attest and deletes docker_home on cleanup', () => {
    const publishJobs = parseWorkflowJobs(publishWorkflow);

    for (const jobId of ['publish', 'mirror-dockerhub'] as const) {
      const steps = publishJobs[jobId]?.steps ?? [];
      const createStep = steps.find((step) => step.name === 'Create Scoped Registry Auth Directory');
      const cleanupStep = steps.find((step) => step.name === 'Clean Up Scoped Registry Auth Directory');
      expect(createStep?.id).toBe('docker-config');
      expect(typeof createStep?.run).toBe('string');
      expect(typeof cleanupStep?.run).toBe('string');

      const runnerTemp = fs.mkdtempSync(path.join(os.tmpdir(), `publish-docker-home-${jobId}-`));
      const githubOutputFile = path.join(runnerTemp, 'github_output.txt');
      fs.writeFileSync(githubOutputFile, '');

      try {
        const createRes = spawnSync('bash', ['-eo', 'pipefail', '-c', createStep?.run ?? ''], {
          encoding: 'utf8',
          env: {
            ...process.env,
            RUNNER_TEMP: runnerTemp,
            GITHUB_OUTPUT: githubOutputFile,
          },
        });
        expect(createRes.status).toBe(0);

        const outputs = Object.fromEntries(
          fs
            .readFileSync(githubOutputFile, 'utf8')
            .trim()
            .split(/\r?\n/)
            .map((line) => {
              const sep = line.indexOf('=');
              return [line.slice(0, sep), line.slice(sep + 1)];
            })
        );
        expect(outputs.docker_home).toMatch(
          new RegExp(`^${runnerTemp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-config-`)
        );
        expect(outputs.docker_config).toBe(path.join(outputs.docker_home, '.docker'));
        expect(fs.statSync(outputs.docker_home).mode & 0o777).toBe(0o700);
        expect(fs.statSync(outputs.docker_config).mode & 0o777).toBe(0o700);

        // Simulate docker/login-action writing $DOCKER_CONFIG/config.json and actions/attest reading path.join(os.homedir(), '.docker', 'config.json')
        const expectedConfigFile = path.join(outputs.docker_config, 'config.json');
        fs.writeFileSync(
          expectedConfigFile,
          JSON.stringify({ auths: { 'ghcr.io': { auth: 'dXNlcjp0b2tlbg==' } } })
        );
        const resolvedViaHomedir = execFileSync(
          process.execPath,
          ['-e', "const os=require('os'),path=require('path');process.stdout.write(path.join(os.homedir(),'.docker','config.json'))"],
          {
            encoding: 'utf8',
            env: { ...process.env, HOME: outputs.docker_home },
          }
        );
        expect(resolvedViaHomedir).toBe(expectedConfigFile);
        expect(JSON.parse(fs.readFileSync(resolvedViaHomedir, 'utf8'))).toEqual({
          auths: { 'ghcr.io': { auth: 'dXNlcjp0b2tlbg==' } },
        });

        const cleanupRes = spawnSync('bash', ['-eo', 'pipefail', '-c', cleanupStep?.run ?? ''], {
          encoding: 'utf8',
          env: {
            ...process.env,
            SCOPED_DOCKER_HOME: outputs.docker_home,
            SCOPED_DOCKER_CONFIG: outputs.docker_config,
          },
        });
        expect(cleanupRes.status).toBe(0);
        expect(fs.existsSync(outputs.docker_home)).toBe(false);
        expect(fs.existsSync(outputs.docker_config)).toBe(false);
      } finally {
        fs.rmSync(runnerTemp, { recursive: true, force: true });
      }
    }
  });

  it('isolates GHA cache_from in docker-compose.ci.yml, persists BuildKit cache mounts, skips PR mode=max writes, deduplicates amd64 Next.js and Storybook builds, and smoke-tests arm64 in CI', () => {
    const composeContent = fs.readFileSync(path.join(process.cwd(), 'docker-compose.yml'), 'utf8');
    expect(composeContent).not.toContain('type=gha');
    expect(composeContent).not.toContain('GHA_CACHE_SCOPE');

    const ciComposeContent = fs.readFileSync(path.join(process.cwd(), 'docker-compose.ci.yml'), 'utf8');
    expect(ciComposeContent.match(/type=gha,scope=\$\{GHA_CACHE_SCOPE:-app-amd64\}/g)).toHaveLength(1);
    expect(ciComposeContent).not.toContain('cache_to');
    expect(ciComposeContent).not.toContain('mode=max');

    expect(ciWorkflow).toContain('crazy-max/ghaction-github-runtime@');
    const runtimeStepGuards =
      ciWorkflow.match(
        /- name: Expose GitHub Runtime for BuildKit Cache\n\s+if:\s*github\.event_name != 'pull_request'\n\s+uses:\s*crazy-max\/ghaction-github-runtime@/g
      ) ?? [];
    expect(runtimeStepGuards).toHaveLength(2);
    expect(ciWorkflow).toContain('GHA_CACHE_SCOPE: app-amd64');
    expect(ciWorkflow).toContain('runs-on: ubuntu-24.04-arm');
    expect(ciWorkflow).toContain('GHA_CACHE_SCOPE: app-arm64');
    expect(ciWorkflow).toContain(
      "cache-to: ${{ github.event_name != 'pull_request' && 'type=gha,scope=app-amd64,mode=max' || '' }}"
    );
    expect(ciWorkflow).toContain(
      "cache-to: ${{ github.event_name != 'pull_request' && 'type=gha,scope=app-arm64,mode=max' || '' }}"
    );
    expect(ciWorkflow.match(/validate_cache_archive\(\)/g)).toHaveLength(2);
    for (const mountTarget of ['/var/cache/apt', '/var/lib/apt', '/root/.npm', '/app/.next/cache']) {
      expect(ciWorkflow).toContain(`target=${mountTarget}`);
    }
    expect(ciWorkflow).toContain('run: npm run build\n');
    expect(ciWorkflow).not.toContain('docker tag wedding-website:latest wedding-website:latest');
    expect(ciWorkflow).not.toContain('wedding-website-image.tar.zst');
    expect(ciWorkflow).not.toContain('wedding-website-container');

    const storybookWorkflow = readWorkflow('storybook.yml');
    const storybookOnSection = extractTopLevelSection(storybookWorkflow, 'on');
    expect(storybookOnSection).toContain('workflow_call:');
    expect(storybookOnSection).toContain('workflow_dispatch:');
    expect(storybookOnSection).not.toContain('push:');
    expect(storybookOnSection).not.toMatch(/-\s*main\b/);
    expect(storybookWorkflow).toContain('actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9');
    expect(storybookWorkflow).toContain('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9');
    expect(storybookWorkflow).toContain('name: storybook-static');
    expect(storybookWorkflow).toContain('path: storybook-static/');

    const testContainerScript = fs.readFileSync(
      path.join(process.cwd(), 'scripts', 'test-container.mjs'),
      'utf8'
    );
    expect(testContainerScript).toContain("process.arch === 'arm64' ? 'app-arm64' : 'app-amd64'");
    expect(testContainerScript).toContain(
      "runCommand('docker', ['compose', ...COMPOSE_ARGS, 'run', '--rm', 'migration']"
    );
    expect(testContainerScript).not.toMatch(/['"]run['"][^\n]*['"]--no-build['"]/);
  });

  it('re-verifies compressed OCI archive digests with skopeo inspect before pushing with skopeo copy --preserve-digests and halts before any upload on digest mismatch', () => {
    const runBlocks = extractRunBlocks(publishWorkflow);
    const verifyAndPushScript = runBlocks.find((block) =>
      block.includes('skopeo copy --preserve-digests')
    );
    expect(verifyAndPushScript).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-oci-handoff-test-'));
    const binDir = path.join(tempDir, 'bin');
    const handoffDir = path.join('/tmp', 'oci-handoff');
    const digestsDir = path.join('/tmp', 'digests');
    const callsFile = path.join(tempDir, 'skopeo_calls.log');

    const amd64Digest = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
    const arm64Digest = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';
    const tamperedDigest = 'sha256:9999999999999999999999999999999999999999999999999999999999999999';

    try {
      fs.mkdirSync(binDir, { recursive: true });
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.rmSync(digestsDir, { recursive: true, force: true });
      fs.mkdirSync(handoffDir, { recursive: true });
      fs.writeFileSync(path.join(handoffDir, 'amd64.digest'), `${amd64Digest}\n`);
      fs.writeFileSync(path.join(handoffDir, 'arm64.digest'), `${arm64Digest}\n`);
      fs.writeFileSync(path.join(handoffDir, 'oci-amd64.tar.zst'), 'compressed-amd64');
      fs.writeFileSync(path.join(handoffDir, 'oci-arm64.tar.zst'), 'compressed-arm64');
      const validArchSbom = JSON.stringify({
        spdxVersion: 'SPDX-2.3',
        SPDXID: 'SPDXRef-DOCUMENT',
        packages: [{ name: 'wedding_website', SPDXID: 'SPDXRef-App' }],
      });
      fs.writeFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), validArchSbom);
      fs.writeFileSync(path.join(handoffDir, 'sbom-arm64.spdx.json'), validArchSbom);
      for (const arch of ['amd64', 'arm64']) {
        execFileSync('bash', [
          path.join(process.cwd(), 'scripts', 'release-integrity.sh'),
          'generate-sums',
          '--dir',
          handoffDir,
          '--output',
          path.join(handoffDir, `sha256-${arch}.sums`),
          `oci-${arch}.tar.zst`,
          `sbom-${arch}.spdx.json`,
        ]);
      }
      const zstdCallsFile = path.join(tempDir, 'zstd_calls.log');
      fs.writeFileSync(zstdCallsFile, '');
      fs.writeFileSync(callsFile, '');

      const zstdShim = path.join(binDir, 'zstd');
      fs.writeFileSync(
        zstdShim,
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(zstdCallsFile)}, args.join(' ') + '\\n');
const outIdx = args.indexOf('-o');
if (args.includes('-d') && outIdx !== -1 && args[outIdx + 1]) {
  fs.writeFileSync(args[outIdx + 1], 'decompressed-oci-tar');
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 }
      );

      const skopeoShim = path.join(binDir, 'skopeo');
      fs.writeFileSync(
        skopeoShim,
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, args.join(' ') + '\\n');
if (args[0] === 'inspect') {
  const target = args[args.length - 1] || '';
  if (target.includes('oci-amd64.tar')) {
    process.stdout.write('${amd64Digest}\\n');
    process.exit(0);
  }
  if (target.includes('oci-arm64.tar')) {
    process.stdout.write((process.env.TAMPER_ARM64 === 'true' ? '${tamperedDigest}' : '${arm64Digest}') + '\\n');
    process.exit(0);
  }
}
if (args[0] === 'copy') {
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 }
      );

      // 0. Modifying oci-amd64.tar.zst or sbom-amd64.spdx.json fails SHA-256 verification BEFORE zstd decompression or skopeo inspect
      fs.writeFileSync(path.join(handoffDir, 'oci-amd64.tar.zst'), 'corrupted-amd64-bytes');
      const checksumFailRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyAndPushScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding-website',
        },
      });
      expect(checksumFailRes.status).not.toBe(0);
      expect(checksumFailRes.stdout + checksumFailRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );
      expect(fs.readFileSync(zstdCallsFile, 'utf8')).toBe('');
      expect(fs.readFileSync(callsFile, 'utf8')).toBe('');
      fs.writeFileSync(path.join(handoffDir, 'oci-amd64.tar.zst'), 'compressed-amd64');

      // 1. Tampered arm64 archive fails closed BEFORE any skopeo copy upload occurs (even for amd64)
      const tamperRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyAndPushScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding-website',
          TAMPER_ARM64: 'true',
        },
      });
      expect(tamperRes.status).not.toBe(0);
      expect(tamperRes.stdout + tamperRes.stderr).toContain('OCI archive digest mismatch');
      expect(fs.readFileSync(callsFile, 'utf8')).not.toContain('copy --preserve-digests');

      // 2. Valid amd64 + arm64 archives push via skopeo copy --preserve-digests to GHCR only (Docker Hub mirroring is isolated to mirror-dockerhub)
      fs.writeFileSync(callsFile, '');
      const okRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyAndPushScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
        },
      });
      expect(okRes.status).toBe(0);
      const calls = fs.readFileSync(callsFile, 'utf8');
      expect(calls).toContain(
        `copy --preserve-digests oci-archive:/tmp/oci-handoff/oci-amd64.tar docker://ghcr.io/fderuiter/wedding_website@${amd64Digest}`
      );
      expect(calls).toContain(
        `copy --preserve-digests oci-archive:/tmp/oci-handoff/oci-arm64.tar docker://ghcr.io/fderuiter/wedding_website@${arm64Digest}`
      );
      expect(calls).not.toContain('docker.io/');
    } finally {
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.rmSync(digestsDir, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('generates and verifies SHA-256 checksum manifest for SPDX SBOM handoff between publish and mirror-dockerhub', () => {
    const publishRunBlocks = extractRunBlocks(extractJobSection(publishWorkflow, 'publish'));
    const mirrorRunBlocks = extractRunBlocks(extractJobSection(publishWorkflow, 'mirror-dockerhub'));
    const generateSumsScript = publishRunBlocks.find((block) => block.includes('sboms_manifest_sha256='));
    const verifyMirrorSbomsScript = mirrorRunBlocks.find((block) =>
      block.includes('EXPECTED_SBOMS_MANIFEST_SHA256')
    );
    expect(generateSumsScript).toBeDefined();
    expect(verifyMirrorSbomsScript).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbom-handoff-sums-test-'));
    const handoffDir = path.join('/tmp', 'oci-handoff');
    const outputFile = path.join(tempDir, 'github_output.txt');

    const validSbom = (name: string) =>
      JSON.stringify({
        spdxVersion: 'SPDX-2.3',
        SPDXID: 'SPDXRef-DOCUMENT',
        name,
        packages: [{ name: 'wedding_website', SPDXID: 'SPDXRef-App' }],
      });

    try {
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.mkdirSync(handoffDir, { recursive: true });
      fs.writeFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), validSbom('amd64'));
      fs.writeFileSync(path.join(handoffDir, 'sbom-arm64.spdx.json'), validSbom('arm64'));
      fs.writeFileSync(path.join(handoffDir, 'sbom-index.spdx.json'), validSbom('index'));
      fs.writeFileSync(outputFile, '');

      // 1. Valid checksum manifest generation & verification succeeds
      const genRes = spawnSync('bash', ['-eo', 'pipefail', '-c', generateSumsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputFile,
        },
      });
      expect(genRes.status).toBe(0);
      const outputLines = fs.readFileSync(outputFile, 'utf8');
      const manifestMatch = outputLines.match(/^sboms_manifest_sha256=([a-f0-9]{64})$/m);
      expect(manifestMatch).not.toBeNull();
      const validManifestSha256 = manifestMatch![1];

      const validVerifyRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: validManifestSha256,
        },
      });
      expect(validVerifyRes.status).toBe(0);

      // 2. Tampered SBOM file fails SHA-256 verification before jq checks
      fs.writeFileSync(path.join(handoffDir, 'sbom-index.spdx.json'), validSbom('tampered-index'));
      const tamperedSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: validManifestSha256,
        },
      });
      expect(tamperedSbomRes.status).not.toBe(0);
      expect(tamperedSbomRes.stdout + tamperedSbomRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );
      fs.writeFileSync(path.join(handoffDir, 'sbom-index.spdx.json'), validSbom('index'));

      // 3. Tampered or invalid manifest digest fails before checksum verification
      const tamperedDigestRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: '0'.repeat(64),
        },
      });
      expect(tamperedDigestRes.status).not.toBe(0);
      expect(tamperedDigestRes.stdout + tamperedDigestRes.stderr).toContain(
        'SPDX SBOM checksum manifest digest mismatch'
      );

      const invalidDigestRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: 'not-a-valid-sha256',
        },
      });
      expect(invalidDigestRes.status).not.toBe(0);
      expect(invalidDigestRes.stdout + invalidDigestRes.stderr).toContain(
        'Missing or invalid expected SPDX SBOM checksum manifest digest'
      );

      // 4. Missing SBOM file on disk fails verification
      fs.rmSync(path.join(handoffDir, 'sbom-arm64.spdx.json'));
      const missingFileRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: validManifestSha256,
        },
      });
      expect(missingFileRes.status).not.toBe(0);
      expect(missingFileRes.stdout + missingFileRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );

      // 5. Manifest missing an expected SBOM entry fails file-list verification even with matching manifest digest
      const partialSumsPath = path.join(handoffDir, 'sha256-sboms.sums');
      const partialSums = fs
        .readFileSync(partialSumsPath, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line && !line.includes('sbom-arm64.spdx.json'))
        .join('\n') + '\n';
      fs.writeFileSync(partialSumsPath, partialSums);
      const partialManifestDigest = crypto
        .createHash('sha256')
        .update(partialSums, 'utf8')
        .digest('hex');
      const missingEntryRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyMirrorSbomsScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_SBOMS_MANIFEST_SHA256: partialManifestDigest,
        },
      });
      expect(missingEntryRes.status).not.toBe(0);
      expect(missingEntryRes.stdout + missingEntryRes.stderr).toContain(
        'does not match expected SPDX SBOM handoff files'
      );
    } finally {
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('merges verified amd64 and arm64 digests into multi-platform OCI indexes on GHCR and mirrors separately in mirror-dockerhub while failing closed if either architecture manifest or revision is missing', () => {
    const publishRunBlocks = extractRunBlocks(extractJobSection(publishWorkflow, 'publish'));
    const mirrorRunBlocks = extractRunBlocks(extractJobSection(publishWorkflow, 'mirror-dockerhub'));
    const mergeScript = publishRunBlocks.find((block) => block.includes('docker buildx imagetools create'));
    const mirrorCopyScript = mirrorRunBlocks.find((block) => block.includes('skopeo copy --preserve-digests'));
    const mirrorMergeScript = mirrorRunBlocks.find((block) => block.includes('docker buildx imagetools create'));
    const mirrorFailureScript = mirrorRunBlocks.find((block) => block.includes('::warning::'));
    expect(mergeScript).toBeDefined();
    expect(mirrorCopyScript).toBeDefined();
    expect(mirrorMergeScript).toBeDefined();
    expect(mirrorFailureScript).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-merge-test-'));
    const binDir = path.join(tempDir, 'bin');
    const digestsDir = path.join('/tmp', 'digests');
    const outputFile = path.join(tempDir, 'github_output.txt');
    const summaryFile = path.join(tempDir, 'github_step_summary.md');
    const callsFile = path.join(tempDir, 'docker_calls.log');
    const skopeoCallsFile = path.join(tempDir, 'skopeo_calls.log');

    const amd64Digest = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
    const arm64Digest = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';
    const mergedDigest = 'sha256:3333333333333333333333333333333333333333333333333333333333333333';
    const resolvedSha = '0123456789abcdef0123456789abcdef01234567';

    try {
      fs.mkdirSync(binDir, { recursive: true });
      fs.mkdirSync(digestsDir, { recursive: true });
      fs.writeFileSync(path.join(digestsDir, 'amd64.digest'), `${amd64Digest}\n`);
      fs.writeFileSync(path.join(digestsDir, 'arm64.digest'), `${arm64Digest}\n`);
      fs.writeFileSync(outputFile, '');
      fs.writeFileSync(summaryFile, '');
      fs.writeFileSync(callsFile, '');
      fs.writeFileSync(skopeoCallsFile, '');

      const skopeoShim = path.join(binDir, 'skopeo');
      fs.writeFileSync(
        skopeoShim,
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(skopeoCallsFile)}, args.join(' ') + '\\n');
process.exit(0);
`,
        { mode: 0o755 }
      );

      const dockerShim = path.join(binDir, 'docker');
      fs.writeFileSync(
        dockerShim,
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsFile)}, args.join(' ') + '\\n');
if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'create') {
  process.exit(0);
}
if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect') {
  const targetRef = args[args.length - 1] || '';
  const isDockerHub = !targetRef.startsWith('ghcr.io/');
  if (args.includes('--raw')) {
    const omitArm =
      process.env.OMIT_ARM64 === 'true' ||
      (isDockerHub && process.env.OMIT_DOCKERHUB_ARM64 === 'true');
    const manifests = omitArm
      ? [{ platform: { os: 'linux', architecture: 'amd64' } }]
      : [
          { platform: { os: 'linux', architecture: 'amd64' } },
          { platform: { os: 'linux', architecture: 'arm64' } },
        ];
    const annotations = process.env.OMIT_REVISION === 'true'
      ? {}
      : {
          'org.opencontainers.image.revision':
            process.env.MOCK_INDEX_REVISION ||
            process.env.REVISION ||
            process.env.RESOLVED_SHA ||
            '${resolvedSha}',
        };
    process.stdout.write(JSON.stringify({ manifests, annotations }));
    process.exit(0);
  }
  process.stdout.write('${mergedDigest}');
  process.exit(0);
}
process.exit(1);
`
      );
      fs.chmodSync(dockerShim, 0o755);

      // 1. Canonical GHCR merge in publish job handles GHCR tags only
      const okRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          PRIMARY_URI: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          TAGS: 'ghcr.io/fderuiter/wedding_website:v0.1.0,ghcr.io/fderuiter/wedding_website:latest',
          RESOLVED_SHA: resolvedSha,
        },
      });
      expect(okRes.status).toBe(0);
      const mergeOutputs = fs.readFileSync(outputFile, 'utf8');
      expect(mergeOutputs).toContain(`amd64_digest=${amd64Digest}`);
      expect(mergeOutputs).toContain(`arm64_digest=${arm64Digest}`);
      expect(mergeOutputs).toContain(`digest=${mergedDigest}`);
      expect(mergeOutputs).not.toContain('dockerhub_digest=');

      const calls = fs.readFileSync(callsFile, 'utf8');
      expect(calls).toContain(
        `buildx imagetools create --tag ghcr.io/fderuiter/wedding_website:v0.1.0 --tag ghcr.io/fderuiter/wedding_website:latest --annotation index:org.opencontainers.image.revision=${resolvedSha} ghcr.io/fderuiter/wedding_website@${amd64Digest} ghcr.io/fderuiter/wedding_website@${arm64Digest}`
      );
      expect(calls).not.toContain('wedding-website');

      // 2. mirror-dockerhub copies immutable digests from GHCR to Docker Hub and merges/verifies the Docker Hub index
      const mirrorCopyRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mirrorCopyScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding_website',
          AMD64_DIGEST: amd64Digest,
          ARM64_DIGEST: arm64Digest,
        },
      });
      expect(mirrorCopyRes.status).toBe(0);
      const skopeoCalls = fs.readFileSync(skopeoCallsFile, 'utf8');
      expect(skopeoCalls).toContain(
        `copy --preserve-digests docker://ghcr.io/fderuiter/wedding_website@${amd64Digest} docker://docker.io/fderuiter/wedding_website@${amd64Digest}`
      );
      expect(skopeoCalls).toContain(
        `copy --preserve-digests docker://ghcr.io/fderuiter/wedding_website@${arm64Digest} docker://docker.io/fderuiter/wedding_website@${arm64Digest}`
      );

      fs.writeFileSync(outputFile, '');
      fs.writeFileSync(callsFile, '');
      const mirrorMergeRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mirrorMergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding_website',
          DOCKERHUB_TAGS: 'fderuiter/wedding_website:v0.1.0,fderuiter/wedding_website:latest',
          AMD64_DIGEST: amd64Digest,
          ARM64_DIGEST: arm64Digest,
          RESOLVED_SHA: resolvedSha,
        },
      });
      expect(mirrorMergeRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toContain(`dockerhub_digest=${mergedDigest}`);
      const mirrorCalls = fs.readFileSync(callsFile, 'utf8');
      expect(mirrorCalls).toContain(
        `buildx imagetools create --tag fderuiter/wedding_website:v0.1.0 --tag fderuiter/wedding_website:latest --annotation index:org.opencontainers.image.revision=${resolvedSha} fderuiter/wedding_website@${amd64Digest} fderuiter/wedding_website@${arm64Digest}`
      );
      expect(mirrorCalls).toContain(
        'buildx imagetools inspect --format {{.Manifest.Digest}} fderuiter/wedding_website:v0.1.0'
      );
      expect(mirrorCalls).toContain('buildx imagetools inspect --raw fderuiter/wedding_website:v0.1.0');

      // 3. Missing linux/arm64 manifest on Docker Hub fails mirror-dockerhub merge step
      const dockerHubFailRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mirrorMergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding_website',
          DOCKERHUB_TAGS: 'fderuiter/wedding_website:v0.1.0',
          AMD64_DIGEST: amd64Digest,
          ARM64_DIGEST: arm64Digest,
          RESOLVED_SHA: resolvedSha,
          OMIT_DOCKERHUB_ARM64: 'true',
        },
      });
      expect(dockerHubFailRes.status).not.toBe(0);
      expect(dockerHubFailRes.stdout + dockerHubFailRes.stderr).toContain(
        "Published multi-platform index 'fderuiter/wedding_website:v0.1.0' is missing linux/arm64 manifest"
      );

      // 4. Failure reporter in mirror-dockerhub emits a GitHub Actions warning annotation and step summary
      const failureReportRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mirrorFailureScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_STEP_SUMMARY: summaryFile,
          DOCKERHUB_REPOSITORY: 'fderuiter/wedding_website',
          PRIMARY_URI: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          IMAGE_DIGEST: mergedDigest,
        },
      });
      expect(failureReportRes.status).toBe(0);
      expect(failureReportRes.stdout).toContain('::warning::');
      expect(failureReportRes.stdout).toContain('fderuiter/wedding_website');
      const failureSummary = fs.readFileSync(summaryFile, 'utf8');
      expect(failureSummary).toContain('Docker Hub Mirror Failed (Non-Blocking)');
      expect(failureSummary).toContain(mergedDigest);

      // 5. Verify index:org.opencontainers.image.revision annotation is stamped on GHCR and Docker Hub indexes when REVISION is set
      fs.writeFileSync(callsFile, '');
      const revisionSha = 'abcdef0123456789abcdef0123456789abcdef01';
      const revRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          PRIMARY_URI: `ghcr.io/fderuiter/wedding_website:${revisionSha}`,
          REVISION: revisionSha,
          TAGS: `ghcr.io/fderuiter/wedding_website:${revisionSha}`,
        },
      });
      expect(revRes.status).toBe(0);
      const revCalls = fs.readFileSync(callsFile, 'utf8');
      expect(revCalls).toContain(
        `buildx imagetools create --tag ghcr.io/fderuiter/wedding_website:${revisionSha} --annotation index:org.opencontainers.image.revision=${revisionSha} ghcr.io/fderuiter/wedding_website@${amd64Digest} ghcr.io/fderuiter/wedding_website@${arm64Digest}`
      );

      // 6. Verify missing linux/arm64 manifest in merged GHCR index fails closed
      const failRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          PRIMARY_URI: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          TAGS: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          RESOLVED_SHA: resolvedSha,
          OMIT_ARM64: 'true',
        },
      });
      expect(failRes.status).not.toBe(0);

      // 7. Verify missing org.opencontainers.image.revision annotation in merged GHCR index fails closed before attestation
      const missingRevRes = spawnSync('bash', ['-eo', 'pipefail', '-c', mergeScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          PRIMARY_URI: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          TAGS: 'ghcr.io/fderuiter/wedding_website:v0.1.0',
          RESOLVED_SHA: resolvedSha,
          OMIT_REVISION: 'true',
        },
      });
      expect(missingRevRes.status).not.toBe(0);
    } finally {
      fs.rmSync(digestsDir, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('resolves target_sha from release_ref or image_digest OIDC provenance and checks out the tag commit in schema-compatibility', async () => {
    const runBlocks = extractRunBlocks(deployWorkflow);
    const resolveShaScript = runBlocks.find((block) => block.includes('REF_RESOLVED_SHA='));
    const alignWorkspaceScript = runBlocks.find((block) =>
      block.includes('git checkout --detach "$RESOLVED_TARGET_SHA"')
    );
    expect(resolveShaScript).toBeDefined();
    expect(alignWorkspaceScript).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-release-ref-test-'));
    const binDir = path.join(tempDir, 'bin');
    const originDir = path.join(tempDir, 'origin.git');
    const repoDir = path.join(tempDir, 'repo');
    const outputFile = path.join(tempDir, 'github_output.txt');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true });
    fs.copyFileSync(
      path.join(process.cwd(), 'scripts', 'verify-release-target.sh'),
      path.join(repoDir, 'scripts', 'verify-release-target.sh')
    );
    fs.copyFileSync(
      path.join(process.cwd(), 'scripts', 'resolve-oci-provenance.sh'),
      path.join(repoDir, 'scripts', 'resolve-oci-provenance.sh')
    );
    fs.chmodSync(path.join(repoDir, 'scripts', 'verify-release-target.sh'), 0o755);
    fs.chmodSync(path.join(repoDir, 'scripts', 'resolve-oci-provenance.sh'), 0o755);

    // Create real git repo + bare origin where v0.1.0 is tagged on an earlier commit and main HEAD has a newer migration
    spawnSync('git', ['init', '--bare', originDir]);
    spawnSync('git', ['init', '-b', 'main'], { cwd: repoDir });
    spawnSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    spawnSync('git', ['remote', 'add', 'origin', originDir], { cwd: repoDir });
    fs.mkdirSync(path.join(repoDir, 'prisma', 'migrations', '0001_v010'), { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'prisma', 'migrations', '0001_v010', 'migration.sql'), 'SELECT 1;');
    spawnSync('git', ['add', '.'], { cwd: repoDir });
    spawnSync('git', ['commit', '-m', 'v0.1.0 release'], { cwd: repoDir });
    const v010Sha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).stdout.trim();
    spawnSync('git', ['tag', '-a', 'v0.1.0', '-m', 'Release v0.1.0'], { cwd: repoDir });

    fs.mkdirSync(path.join(repoDir, 'prisma', 'migrations', '0002_unreleased_main'), { recursive: true });
    fs.writeFileSync(
      path.join(repoDir, 'prisma', 'migrations', '0002_unreleased_main', 'migration.sql'),
      'ALTER TABLE "Guest" ADD COLUMN "futureField" TEXT;'
    );
    spawnSync('git', ['add', '.'], { cwd: repoDir });
    spawnSync('git', ['commit', '-m', 'unreleased main migration'], { cwd: repoDir });
    const mainHeadSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).stdout.trim();
    spawnSync('git', ['push', 'origin', 'main', '--tags'], { cwd: repoDir });
    expect(v010Sha).not.toBe(mainHeadSha);

    const sampleDigest = 'sha256:abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789';
    const otherDigest = 'sha256:1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';

    const ghShim = path.join(binDir, 'gh');
    fs.writeFileSync(
      ghShim,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'attestation' && args[1] === 'verify' && args.includes('--format') && args.includes('json')) {
  const uri = args[2] || '';
  if (uri.endsWith('@${sampleDigest}')) {
    process.stdout.write(JSON.stringify([
      {
        verificationResult: {
          statement: {
            predicate: {
              buildDefinition: {
                resolvedDependencies: [
                  {
                    uri: 'git+https://github.com/fderuiter/wedding_website@refs/tags/v0.1.0',
                    digest: { gitCommit: '${v010Sha}' }
                  }
                ]
              }
            }
          }
        }
      }
    ]));
    process.exit(0);
  }
  if (uri.endsWith('@${otherDigest}')) {
    process.stdout.write(JSON.stringify([
      {
        verificationResult: {
          statement: {
            predicate: {
              buildDefinition: {
                resolvedDependencies: [
                  { digest: { gitCommit: '${mainHeadSha}' } }
                ]
              }
            }
          }
        }
      }
    ]));
    process.exit(0);
  }
}
process.exit(1);
`,
      { mode: 0o755 }
    );

    const apiServer = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/repos/fderuiter/wedding_website/commits/v0.1.0') {
        res.writeHead(200);
        res.end(JSON.stringify({ sha: v010Sha }));
        return;
      }
      if (req.url && req.url.startsWith('/repos/fderuiter/wedding_website/actions/workflows/ci.yml/runs')) {
        res.writeHead(200);
        res.end(
          JSON.stringify({
            workflow_runs: [
              {
                id: 801,
                event: 'push',
                updated_at: '2026-11-30T10:00:00Z',
                head_sha: v010Sha,
                status: 'completed',
                conclusion: 'success',
                head_repository: { full_name: 'fderuiter/wedding_website' },
              },
              {
                id: 802,
                event: 'push',
                updated_at: '2026-11-30T10:05:00Z',
                head_sha: mainHeadSha,
                status: 'completed',
                conclusion: 'success',
                head_repository: { full_name: 'fderuiter/wedding_website' },
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end(JSON.stringify({ message: 'Not Found' }));
    });
    await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = apiServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      // 1. Dispatching with release_ref: v0.1.0 resolves target_sha to v0.1.0's commit instead of main HEAD
      fs.writeFileSync(outputFile, '');
      const refRes = await runBashAsync(resolveShaScript!, {
        cwd: repoDir,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GH_TOKEN: 'ghs_test_token',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          EVENT_NAME: 'workflow_dispatch',
          WORKFLOW_RUN_HEAD_SHA: '',
          CURRENT_SHA: mainHeadSha,
          RELEASE_REF: 'v0.1.0',
          IMAGE_DIGEST: '',
        },
      });
      expect(refRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toContain(`target_sha=${v010Sha}`);

      // 1b. Arbitrary branch name in release_ref is rejected
      const branchRefRes = await runBashAsync(resolveShaScript!, {
        cwd: repoDir,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GH_TOKEN: 'ghs_test_token',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          EVENT_NAME: 'workflow_dispatch',
          WORKFLOW_RUN_HEAD_SHA: '',
          CURRENT_SHA: mainHeadSha,
          RELEASE_REF: 'feature-branch',
          IMAGE_DIGEST: '',
        },
      });
      expect(branchRefRes.status).not.toBe(0);
      expect(branchRefRes.stdout + branchRefRes.stderr).toContain('Invalid release_ref');

      // 2. Dispatching with image_digest resolves target_sha from OIDC provenance attestation JSON
      fs.writeFileSync(outputFile, '');
      const digestRes = await runBashAsync(resolveShaScript!, {
        cwd: repoDir,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GH_TOKEN: 'ghs_test_token',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          EVENT_NAME: 'workflow_dispatch',
          WORKFLOW_RUN_HEAD_SHA: '',
          CURRENT_SHA: mainHeadSha,
          RELEASE_REF: '',
          IMAGE_DIGEST: sampleDigest,
        },
      });
      expect(digestRes.status).toBe(0);
      expect(fs.readFileSync(outputFile, 'utf8')).toContain(`target_sha=${v010Sha}`);

      // 3. Mismatched release_ref + image_digest fails closed
      const mismatchRes = await runBashAsync(resolveShaScript!, {
        cwd: repoDir,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outputFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_API_URL: `http://127.0.0.1:${port}`,
          GH_TOKEN: 'ghs_test_token',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          EVENT_NAME: 'workflow_dispatch',
          WORKFLOW_RUN_HEAD_SHA: '',
          CURRENT_SHA: mainHeadSha,
          RELEASE_REF: 'v0.1.0',
          IMAGE_DIGEST: otherDigest,
        },
      });
      expect(mismatchRes.status).not.toBe(0);
      expect(mismatchRes.stdout + mismatchRes.stderr).toContain('Commit mismatch');

      // 4. schema-compatibility Align Workspace to Verified Commit SHA checks out v0.1.0 commit (excluding unreleased main migration)
      const alignRes = await runBashAsync(alignWorkspaceScript!, {
        cwd: repoDir,
        env: {
          ...process.env,
          EVENT_NAME: 'workflow_dispatch',
          GITHUB_REF: 'refs/heads/main',
          TARGET_SHA: v010Sha,
        },
      });
      expect(alignRes.status).toBe(0);
      const checkedOutHead = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).stdout.trim();
      expect(checkedOutHead).toBe(v010Sha);
      expect(fs.existsSync(path.join(repoDir, 'prisma', 'migrations', '0002_unreleased_main'))).toBe(false);
    } finally {
      await new Promise<void>((resolve) => apiServer.close(() => resolve()));
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('enforces origin/main ancestry and completed successful ci.yml run in publish-artifact.yml preflight before building', async () => {
    const parsed = parseDocument(publishWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        preflight?: {
          steps?: Array<{ name?: string; run?: string; with?: { script?: string } }>;
        };
      };
    };
    const steps = parsed.jobs?.preflight?.steps ?? [];
    const ancestryStep = steps.find((s) => s.name === 'Verify Commit SHA & Main Branch Ancestry');
    const ciStep = steps.find((s) => s.name === 'Verify Successful CI Run for Commit');
    expect(ancestryStep?.run).toBeDefined();
    expect(ciStep?.run).toContain('verify-release-target.sh --target-sha "$TARGET_SHA" --ci-only');

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-preflight-test-'));
    const bareOrigin = path.join(tempRoot, 'origin.git');
    const workRepo = path.join(tempRoot, 'work');
    const outputFile = path.join(tempRoot, 'github_output.txt');

    let mockCiRuns: Array<Record<string, unknown>> = [];
    const ciServer = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname.endsWith('/actions/workflows/ci.yml/runs')) {
        const page = Number(url.searchParams.get('page') || '1');
        const perPage = Number(url.searchParams.get('per_page') || '100');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            workflow_runs: mockCiRuns.slice((page - 1) * perPage, page * perPage),
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => ciServer.listen(0, '127.0.0.1', () => resolve()));
    const ciAddr = ciServer.address();
    const ciPort = typeof ciAddr === 'object' && ciAddr ? ciAddr.port : 0;

    try {
      spawnSync('git', ['init', '--bare', bareOrigin], { stdio: 'pipe' });
      spawnSync('git', ['init', '-b', 'main', workRepo], { stdio: 'pipe' });
      fs.mkdirSync(path.join(workRepo, 'scripts'), { recursive: true });
      fs.copyFileSync(
        path.join(process.cwd(), 'scripts', 'verify-release-target.sh'),
        path.join(workRepo, 'scripts', 'verify-release-target.sh')
      );
      fs.chmodSync(path.join(workRepo, 'scripts', 'verify-release-target.sh'), 0o755);
      spawnSync('git', ['-C', workRepo, 'config', 'user.email', 'ci@example.com'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'config', 'user.name', 'CI Bot'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'remote', 'add', 'origin', bareOrigin], { stdio: 'pipe' });

      fs.writeFileSync(path.join(workRepo, 'file.txt'), 'v1\n');
      spawnSync('git', ['-C', workRepo, 'add', 'file.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'c1'], { stdio: 'pipe' });
      const ancestorSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

      fs.writeFileSync(path.join(workRepo, 'file.txt'), 'v2\n');
      spawnSync('git', ['-C', workRepo, 'add', 'file.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'c2'], { stdio: 'pipe' });
      const mainHeadSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'push', 'origin', 'main'], { stdio: 'pipe' });

      spawnSync('git', ['-C', workRepo, 'checkout', '-b', 'feature/unmerged', ancestorSha], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'feature.txt'), 'unmerged\n');
      spawnSync('git', ['-C', workRepo, 'add', 'feature.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'unmerged commit'], { stdio: 'pipe' });
      const unmergedSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();

      // Ancestor of origin/main succeeds
      fs.writeFileSync(outputFile, '');
      const okAncestor = spawnSync('bash', ['-eo', 'pipefail', '-c', ancestryStep!.run!], {
        cwd: workRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputFile,
          INPUT_COMMIT_SHA: ancestorSha,
          CURRENT_SHA: mainHeadSha,
        },
      });
      expect(okAncestor.status).toBe(0);
      const ancestorOutputs = fs.readFileSync(outputFile, 'utf8');
      expect(ancestorOutputs).toContain(`resolved_sha=${ancestorSha}`);
      expect(ancestorOutputs).toContain('is_main_ancestor=true');

      // Unmerged commit fails closed
      fs.writeFileSync(outputFile, '');
      const badBranch = spawnSync('bash', ['-eo', 'pipefail', '-c', ancestryStep!.run!], {
        cwd: workRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outputFile,
          INPUT_COMMIT_SHA: '',
          CURRENT_SHA: unmergedSha,
        },
      });
      expect(badBranch.status).not.toBe(0);
      expect(badBranch.stdout + badBranch.stderr).toContain('is not an ancestor of origin/main');

      // Execute delegated CI gate step against simulated GitHub REST API responses
      const execCiStep = (sha: string) =>
        runBashAsync(ciStep!.run!, {
          cwd: workRepo,
          env: {
            ...process.env,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            GITHUB_API_URL: `http://127.0.0.1:${ciPort}`,
            TARGET_SHA: sha,
          },
        });

      mockCiRuns = [
        {
          id: 900,
          event: 'push',
          updated_at: '2026-11-30T10:00:00Z',
          status: 'completed',
          conclusion: 'failure',
          head_sha: mainHeadSha,
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
      ];
      const failCiRes = await execCiStep(mainHeadSha);
      expect(failCiRes.status).not.toBe(0);

      // Latest failed re-run overrides older passing run
      mockCiRuns = [
        {
          id: 901,
          event: 'push',
          updated_at: '2026-11-30T10:00:00Z',
          status: 'completed',
          conclusion: 'success',
          head_sha: mainHeadSha,
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
        {
          id: 902,
          event: 'workflow_dispatch',
          updated_at: '2026-11-30T11:00:00Z',
          status: 'completed',
          conclusion: 'failure',
          head_sha: mainHeadSha,
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
      ];
      const rerunFailRes = await execCiStep(mainHeadSha);
      expect(rerunFailRes.status).not.toBe(0);

      // Paginated (>100) trusted passing run succeeds
      mockCiRuns = [
        ...Array.from({ length: 104 }, (_, idx) => ({
          id: 1000 + idx,
          event: 'pull_request',
          updated_at: '2026-11-30T09:00:00Z',
          status: 'completed',
          conclusion: 'success',
          head_sha: mainHeadSha,
          head_repository: null,
        })),
        {
          id: 903,
          event: 'push',
          updated_at: '2026-11-30T12:00:00Z',
          status: 'completed',
          conclusion: 'success',
          head_sha: mainHeadSha,
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
      ];
      const okCiRes = await execCiStep(mainHeadSha);
      expect(okCiRes.status).toBe(0);
      expect(okCiRes.stdout).toContain('Verified successful CI run (ID: 903)');
    } finally {
      await new Promise<void>((resolve) => ciServer.close(() => resolve()));
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('pins isolated prisma-cli dependencies to package-lock.json via npm ci in Dockerfile', () => {
    const dockerfile = fs.readFileSync(path.join(process.cwd(), 'Dockerfile'), 'utf8');
    const prismaStage = dockerfile.split('# Builder stage')[0] ?? '';
    expect(prismaStage).toContain('docker/prisma-cli/package-lock.json');
    expect(prismaStage).toContain('/opt/prisma-cli/package-lock.json');
    expect(prismaStage).toMatch(/\bnpm ci\b[^\n]*--omit=dev --no-audit --no-fund/);
    expect(prismaStage).not.toContain('npm install');
  });

  it('decouples npm lifecycle hooks, shares verified PostgreSQL digest, deduplicates build checks, restores Prisma in e2e-test, and gates Pages via pages-verify', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.prebuild).toBeUndefined();
    expect(pkg.scripts?.postinstall).toBe(
      '([ "$SKIP_NEXT_TYPEGEN" = "true" ] || [ "$STATIC_EXPORT" = "true" ] || next typegen) && prisma generate && node scripts/pretest.mjs --record-install-state || node -e "process.exit(process.env.npm_config_package_lock_only === \'true\' ? 0 : 1)"'
    );
    expect(pkg.scripts?.postinstall).not.toContain('generate-docs');
    expect(pkg.scripts?.build).toBe('prisma generate && next build');

    expect(pkg.scripts?.lint).toBe(
      'eslint . --cache --cache-location .eslintcache --cache-strategy content --max-warnings 0'
    );
    expect(pkg.scripts?.['lint:fix']).toBe(
      'eslint . --cache --cache-location .eslintcache --cache-strategy content --fix --max-warnings 0'
    );

    const verifySection = ciWorkflow.split(/\n  doc-drift-comment:\n/)[0] ?? '';
    expect(verifySection).toContain('run: npm run prisma:generate');
    expect(verifySection).toContain('db_image: ${{ steps.resolve-db-image.outputs.db_image }}');
    expect(verifySection).toContain('mirror.gcr.io/library/${image}');
    expect(verifySection).toContain('uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0');
    for (const cachedVerifyFile of [
      '.eslintcache',
      'tsconfig.tsbuildinfo',
      'tsconfig.build.tsbuildinfo',
      'tsconfig.scripts.tsbuildinfo',
      'tsconfig.e2e.tsbuildinfo',
      'tsconfig.test.tsbuildinfo',
    ]) {
      expect(verifySection).toContain(cachedVerifyFile);
    }
    expect(verifySection).toContain('CACHE_HIT: ${{ steps.ts-eslint-cache.outputs.cache-hit }}');
    expect(verifySection).toContain('2000-01-01T00:00:00Z');
    const verifyRunBlocks = extractRunBlocks(verifySection);
    const parallelVerifyScript = verifyRunBlocks.find((block) => block.includes('process.env.CACHE_HIT'));
    expect(parallelVerifyScript).toBeDefined();
    const tsNormalizeSnippet = (parallelVerifyScript ?? '').split('LOG_DIR=')[0] ?? '';
    const tsTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-tsbuildinfo-mtime-'));
    try {
      const sampleBuildInfo = path.join(tsTempDir, 'tsconfig.build.tsbuildinfo');
      fs.writeFileSync(sampleBuildInfo, '{"version":"5.9.3"}\n');
      const midTime = new Date('2024-06-01T00:00:00Z');
      fs.utimesSync(sampleBuildInfo, midTime, midTime);

      const partialRes = spawnSync('bash', ['-eo', 'pipefail', '-c', tsNormalizeSnippet], {
        cwd: tsTempDir,
        encoding: 'utf8',
        env: { ...process.env, CACHE_HIT: 'false' },
      });
      expect(partialRes.status).toBe(0);
      expect(fs.statSync(sampleBuildInfo).mtime.toISOString()).toBe('2000-01-01T00:00:00.000Z');

      const beforeExactMs = Date.now() - 2000;
      const exactRes = spawnSync('bash', ['-eo', 'pipefail', '-c', tsNormalizeSnippet], {
        cwd: tsTempDir,
        encoding: 'utf8',
        env: { ...process.env, CACHE_HIT: 'true' },
      });
      expect(exactRes.status).toBe(0);
      expect(fs.statSync(sampleBuildInfo).mtimeMs).toBeGreaterThanOrEqual(beforeExactMs);
    } finally {
      fs.rmSync(tsTempDir, { recursive: true, force: true });
    }
    expect(verifySection).toContain('npx tsx scripts/generate-docs.ts --skip-openapi');
    const docsBuildSection = extractJobSection(ciWorkflow, 'docs-build');
    expect(docsBuildSection).toContain("SKIP_DOC_SYNC: 'true'");
    expect(docsBuildSection).toContain('name: docs-portal-static');

    const parsedCiJobs = parseWorkflowJobs(ciWorkflow);
    const verifyJob = parsedCiJobs.verify;
    expect(verifyJob).toBeDefined();
    expect(verifyJob?.env?.SKIP_NEXT_TYPEGEN).toBeUndefined();
    const verifyInstallStep = verifyJob?.steps?.find(
      (step) => step.uses === './.github/actions/setup-node-deps'
    );
    expect(verifyInstallStep).toBeDefined();
    expect(
      (verifyInstallStep as { with?: Record<string, unknown> } | undefined)?.with?.[
        'skip-next-typegen'
      ]
    ).toBe('true');
    const verifyParallelStep = verifyJob?.steps?.find(
      (step) => step.name === 'Run Parallel Typecheck, ESLint, and Knip Analysis'
    );
    expect(verifyParallelStep).toBeDefined();
    expect(verifyParallelStep?.env?.SKIP_NEXT_TYPEGEN).toBeUndefined();

    const unitTestSection = extractJobSection(ciWorkflow, 'unit-test');
    expect(unitTestSection).toContain('uses: ./.github/actions/setup-node-deps');
    expect(unitTestSection).toContain("skip-next-typegen: 'true'");
    expect(unitTestSection).toContain('uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0');
    expect(unitTestSection).toContain('path: node_modules/.cache/jest');
    const unitSetupIdx = unitTestSection.indexOf('uses: ./.github/actions/setup-node-deps');
    const unitJestCacheIdx = unitTestSection.indexOf('path: node_modules/.cache/jest');
    const unitRunTestsIdx = unitTestSection.indexOf('run: npm run test:cov');
    expect(unitSetupIdx).toBeGreaterThan(-1);
    expect(unitJestCacheIdx).toBeGreaterThan(unitSetupIdx);
    expect(unitRunTestsIdx).toBeGreaterThan(unitJestCacheIdx);

    const setupNodeDepsAction = fs.readFileSync(
      path.join(process.cwd(), '.github/actions/setup-node-deps/action.yml'),
      'utf8'
    );
    expect(setupNodeDepsAction).toMatch(/ignore-scripts:[\s\S]*?default:\s*'true'/);
    expect(setupNodeDepsAction).toContain('npm ci --ignore-scripts');
    expect(setupNodeDepsAction).not.toMatch(/^\s*npm ci\s*$/m);

    const unitTestDbSection = extractJobSection(ciWorkflow, 'unit-test-db');
    expect(unitTestDbSection).toContain('image: ${{ needs.changes.outputs.db_image }}');
    expect(unitTestDbSection).toContain('run: npm run prisma:generate');
    expect(unitTestDbSection.indexOf('run: npm run prisma:generate')).toBeLessThan(
      unitTestDbSection.indexOf('prisma migrate diff')
    );
    expect(unitTestDbSection).toContain('--selectProjects db-serial');

    const nextBuildSection = extractJobSection(ciWorkflow, 'next-build');
    expect(nextBuildSection).toContain('image: ${{ needs.changes.outputs.db_image }}');
    expect(nextBuildSection).toContain(
      'DATABASE_URL: postgresql://wedding:wedding123@127.0.0.1:5432/wedding_test?schema=public'
    );
    const checkStandaloneIdx = nextBuildSection.indexOf('run: npm run check:standalone -- --standalone-only');
    const testStandaloneIdx = nextBuildSection.indexOf('run: npm run test:standalone');
    const uploadNextArtifactIdx = nextBuildSection.indexOf('name: next-build-artifact');
    expect(checkStandaloneIdx).toBeGreaterThan(-1);
    expect(testStandaloneIdx).toBeGreaterThan(checkStandaloneIdx);
    expect(uploadNextArtifactIdx).toBeGreaterThan(testStandaloneIdx);
    expect(nextBuildSection.slice(testStandaloneIdx, uploadNextArtifactIdx)).toContain(
      'node_modules/.prisma'
    );
    expect(nextBuildSection.slice(testStandaloneIdx, uploadNextArtifactIdx)).toContain(
      'node_modules/@prisma'
    );
    expect(nextBuildSection.slice(uploadNextArtifactIdx)).toContain('path: /tmp/next-build-bundle/');

    const buildSection = extractJobSection(ciWorkflow, 'build');
    expect(buildSection).toContain(
      'uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0'
    );
    expect(buildSection).toContain("node-version-file: '.nvmrc'");
    expect(buildSection).not.toContain('uses: ./.github/actions/setup-node-deps');
    expect(buildSection).not.toContain("cache: 'npm'");
    expect(buildSection).not.toContain('npm run check:audit');
    expect(buildSection).not.toContain('npm run build:export');
    expect(buildSection).not.toContain('wedding-website-container');
    expect(buildSection).toContain('run: node scripts/test-container.mjs --container-migration');

    const storybookCiSection = extractJobSection(ciWorkflow, 'storybook-build');
    expect(storybookCiSection).toContain('uses: ./.github/workflows/storybook.yml');
    expect(storybookCiSection).toContain('caller_holds_lock: true');

    const storybookWorkflow = readWorkflow('storybook.yml');
    expect(storybookWorkflow).toContain('uses: ./.github/actions/setup-node-deps');
    expect(storybookWorkflow).not.toContain("ignore-scripts: 'false'");

    const readmeWorkflow = readWorkflow('readme-maintenance.yml');
    expect(readmeWorkflow).toContain('run: npm run lint:markdown');
    expect(readmeWorkflow).not.toMatch(/\bnpx\s+(?:--yes|-y)\b/);

    const postCreateScript = fs.readFileSync(
      path.join(process.cwd(), '.devcontainer/post-create.sh'),
      'utf8'
    );
    expect(postCreateScript).toContain('CI=true npm ci --ignore-scripts');
    expect(postCreateScript).toContain('npm run prisma:generate');
    expect(postCreateScript).toContain('node scripts/pretest.mjs --record-install-state');

    const e2eSection = extractJobSection(ciWorkflow, 'e2e-test');
    expect(e2eSection).toContain('needs: [changes, next-build]');
    expect(e2eSection).toContain('uses: ./.github/actions/setup-node-deps');
    expect(e2eSection).not.toContain("ignore-scripts: 'false'");
    expect(e2eSection).toContain('name: next-build-artifact');
    expect(e2eSection).toContain('test -d node_modules/.prisma/client');
    expect(e2eSection).toContain('test -d node_modules/@prisma/client');
    expect(e2eSection).toContain('image: ${{ needs.changes.outputs.db_image }}');
    expect(e2eSection).toContain('run: npx playwright test');
    expect(e2eSection).toContain('name: playwright-traces');
    expect(e2eSection).toContain('path: test-results/playwright/');
    expect(e2eSection).toContain('if: failure()');

    const playwrightConfigRaw = fs.readFileSync(path.join(process.cwd(), 'playwright.config.ts'), 'utf8');
    const playwrightStaticConfigRaw = fs.readFileSync(
      path.join(process.cwd(), 'playwright.static.config.ts'),
      'utf8'
    );
    expect(playwrightConfigRaw).toContain("trace: 'retain-on-failure'");
    expect(playwrightStaticConfigRaw).toContain("outputDir: 'test-results/playwright-static'");
    expect(playwrightStaticConfigRaw).toContain("trace: 'retain-on-failure'");
    expect(playwrightConfigRaw).toMatch(
      /process\.argv\.some\(\(arg\)\s*=>\s*arg\.includes\('pages-showcase\.spec\.ts'\)\s*\)/
    );
    expect(playwrightConfigRaw).toContain("['**/pages-showcase.spec.ts']");
    expect(pkg.scripts?.['pages:verify']).toContain('e2e/pages-showcase.spec.ts');
  });

  it('validates BuildKit tar cache archive members and synthesizes multi-platform SPDX 2.3 index SBOMs in publish-artifact.yml', () => {
    const runBlocks = extractRunBlocks(publishWorkflow);
    const hydrateScript = runBlocks.find((block) => block.includes('validate_cache_archive'));
    const verifySbomScript = runBlocks.find(
      (block) =>
        block.includes('SBOM_FILE="/tmp/oci-handoff/sbom-${required_arch}.spdx.json"') &&
        !block.includes('sbom-index.spdx.json')
    );
    const indexSbomScript = runBlocks.find((block) =>
      block.includes('/tmp/oci-handoff/sbom-index.spdx.json')
    );

    expect(hydrateScript).toBeDefined();
    expect(verifySbomScript).toBeDefined();
    expect(indexSbomScript).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-sbom-cache-test-'));
    const binDir = path.join(tempDir, 'bin');
    const mountCacheDir = path.join(tempDir, 'mounts');
    const handoffDir = path.join('/tmp', 'oci-handoff');

    try {
      fs.mkdirSync(binDir, { recursive: true });
      fs.mkdirSync(path.join(mountCacheDir, 'deps'), { recursive: true });
      fs.mkdirSync(path.join(mountCacheDir, 'next'), { recursive: true });

      // Mock docker shim so Hydrate BuildKit Cache Mounts completes without running buildx daemon
      fs.writeFileSync(
        path.join(binDir, 'docker'),
        '#!/usr/bin/env bash\ncat >/dev/null\nexit 0\n',
        { mode: 0o755 }
      );

      // 1. Rejects cache tar archive containing unexpected paths outside BuildKit cache directories
      const badStage = path.join(tempDir, 'bad-stage');
      fs.mkdirSync(path.join(badStage, 'etc'), { recursive: true });
      fs.writeFileSync(path.join(badStage, 'etc', 'passwd'), 'bad');
      execFileSync('tar', ['-cf', path.join(mountCacheDir, 'deps', 'mounts.tar'), '-C', badStage, 'etc']);

      const badArchiveRes = spawnSync('bash', ['-eo', 'pipefail', '-c', hydrateScript!], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          TARGET_PLATFORM: 'linux/amd64',
          MOUNT_CACHE_DIR: mountCacheDir,
        },
      });
      expect(badArchiveRes.status).not.toBe(0);
      expect(badArchiveRes.stdout + badArchiveRes.stderr).toContain('contains unexpected path');

      // 2. Rejects cache tar archive containing symlinks
      const symlinkStage = path.join(tempDir, 'symlink-stage');
      fs.mkdirSync(path.join(symlinkStage, 'root', '.npm'), { recursive: true });
      fs.symlinkSync('/etc/shadow', path.join(symlinkStage, 'root', '.npm', 'escape'));
      execFileSync('tar', ['-cf', path.join(mountCacheDir, 'deps', 'mounts.tar'), '-C', symlinkStage, 'root']);

      const symlinkRes = spawnSync('bash', ['-eo', 'pipefail', '-c', hydrateScript!], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          TARGET_PLATFORM: 'linux/amd64',
          MOUNT_CACHE_DIR: mountCacheDir,
        },
      });
      expect(symlinkRes.status).not.toBe(0);
      expect(symlinkRes.stdout + symlinkRes.stderr).toContain('contains disallowed link or device entries');

      // 3. Accepts valid BuildKit cache directory entries
      const goodStage = path.join(tempDir, 'good-stage');
      fs.mkdirSync(path.join(goodStage, 'root', '.npm'), { recursive: true });
      fs.writeFileSync(path.join(goodStage, 'root', '.npm', 'index.json'), '{}');
      execFileSync('tar', ['-cf', path.join(mountCacheDir, 'deps', 'mounts.tar'), '-C', goodStage, 'root/.npm']);

      const goodArchiveRes = spawnSync('bash', ['-eo', 'pipefail', '-c', hydrateScript!], {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          TARGET_PLATFORM: 'linux/amd64',
          MOUNT_CACHE_DIR: mountCacheDir,
        },
      });
      expect(goodArchiveRes.status).toBe(0);

      // 4. Verifies per-architecture SPDX SBOMs and synthesizes merged index SPDX 2.3 SBOM
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.mkdirSync(handoffDir, { recursive: true });

      const missingSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
      });
      expect(missingSbomRes.status).not.toBe(0);

      fs.writeFileSync(
        path.join(handoffDir, 'sbom-amd64.spdx.json'),
        JSON.stringify({
          spdxVersion: 'SPDX-2.3',
          SPDXID: 'SPDXRef-DOCUMENT',
          packages: [{ name: 'next', SPDXID: 'SPDXRef-Pkg-next', versionInfo: '16.0.0' }],
          relationships: [
            {
              spdxElementId: 'SPDXRef-DOCUMENT',
              relationshipType: 'DESCRIBES',
              relatedSpdxElement: 'SPDXRef-Pkg-next',
            },
          ],
        })
      );
      fs.writeFileSync(
        path.join(handoffDir, 'sbom-arm64.spdx.json'),
        JSON.stringify({
          spdxVersion: 'SPDX-2.3',
          SPDXID: 'SPDXRef-DOCUMENT',
          packages: [{ name: 'prisma', SPDXID: 'SPDXRef-Pkg-prisma', versionInfo: '7.0.0' }],
          relationships: [
            {
              spdxElementId: 'SPDXRef-DOCUMENT',
              relationshipType: 'DESCRIBES',
              relatedSpdxElement: 'SPDXRef-Pkg-prisma',
            },
          ],
        })
      );
      fs.writeFileSync(path.join(handoffDir, 'oci-amd64.tar.zst'), 'compressed-amd64');
      fs.writeFileSync(path.join(handoffDir, 'oci-arm64.tar.zst'), 'compressed-arm64');
      const integrityScriptPath = path.join(process.cwd(), 'scripts', 'release-integrity.sh');
      for (const arch of ['amd64', 'arm64']) {
        execFileSync('bash', [
          integrityScriptPath,
          'generate-sums',
          '--dir',
          handoffDir,
          '--output',
          path.join(handoffDir, `sha256-${arch}.sums`),
          `oci-${arch}.tar.zst`,
          `sbom-${arch}.spdx.json`,
        ]);
      }

      // Tampering with sbom-amd64.spdx.json or emptying .packages fails before signing
      const origAmd64Sbom = fs.readFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), 'utf8');
      fs.writeFileSync(
        path.join(handoffDir, 'sbom-amd64.spdx.json'),
        JSON.stringify({ spdxVersion: 'SPDX-2.3', SPDXID: 'SPDXRef-DOCUMENT', packages: [] })
      );
      const tamperedSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
      });
      expect(tamperedSbomRes.status).not.toBe(0);

      // Even with recalculated sha256-amd64.sums, empty .packages array still fails verify-spdx
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        path.join(handoffDir, 'sha256-amd64.sums'),
        'oci-amd64.tar.zst',
        'sbom-amd64.spdx.json',
      ]);
      const emptyPkgSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
      });
      expect(emptyPkgSbomRes.status).not.toBe(0);
      expect(emptyPkgSbomRes.stdout + emptyPkgSbomRes.stderr).toContain('non-empty .packages array');

      // Restore valid SBOM and checksums
      fs.writeFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), origAmd64Sbom);
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        path.join(handoffDir, 'sha256-amd64.sums'),
        'oci-amd64.tar.zst',
        'sbom-amd64.spdx.json',
      ]);

      const okSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
      });
      expect(okSbomRes.status).toBe(0);

      // 4b. Verifies promoted metadata checksum manifest and digest binding under PROMOTE_EXISTING=true
      const amd64Digest = 'sha256:1111111111111111111111111111111111111111111111111111111111111111';
      const arm64Digest = 'sha256:2222222222222222222222222222222222222222222222222222222222222222';
      const indexDigest = 'sha256:3333333333333333333333333333333333333333333333333333333333333333';
      const revision = '0123456789abcdef0123456789abcdef01234567';

      fs.writeFileSync(path.join(handoffDir, 'amd64.digest'), `${amd64Digest}\n`);
      fs.writeFileSync(path.join(handoffDir, 'arm64.digest'), `${arm64Digest}\n`);
      const promotedSumsPath = path.join(handoffDir, 'sha256-promoted.sums');

      // Missing PROMOTED_SUMS_SHA256 fails closed
      const missingPromotedDigestRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: '',
        },
      });
      expect(missingPromotedDigestRes.status).not.toBe(0);
      expect(missingPromotedDigestRes.stdout + missingPromotedDigestRes.stderr).toContain(
        'Missing or invalid expected promoted checksum manifest digest'
      );

      // Missing sha256-promoted.sums fails closed
      const missingPromotedManifestRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: 'a'.repeat(64),
        },
      });
      expect(missingPromotedManifestRes.status).not.toBe(0);
      expect(missingPromotedManifestRes.stdout + missingPromotedManifestRes.stderr).toContain(
        'Missing or empty promoted checksum manifest'
      );

      // Generate valid promoted manifest and compute its SHA-256 digest
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        promotedSumsPath,
        'amd64.digest',
        'arm64.digest',
        'sbom-amd64.spdx.json',
        'sbom-arm64.spdx.json',
      ]);
      const validPromotedSumsSha256 = crypto
        .createHash('sha256')
        .update(fs.readFileSync(promotedSumsPath))
        .digest('hex');

      // Valid promoted manifest with matching digest passes
      const okPromotedRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: validPromotedSumsSha256,
        },
      });
      expect(okPromotedRes.status).toBe(0);

      // Tampered SBOM with unmodified manifest fails sha256sum --check
      fs.writeFileSync(
        path.join(handoffDir, 'sbom-amd64.spdx.json'),
        JSON.stringify({
          spdxVersion: 'SPDX-2.3',
          SPDXID: 'SPDXRef-DOCUMENT',
          packages: [{ name: 'tampered', SPDXID: 'SPDXRef-Pkg-tampered', versionInfo: '9.9.9' }],
        })
      );
      const tamperedPromotedSbomRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: validPromotedSumsSha256,
        },
      });
      expect(tamperedPromotedSbomRes.status).not.toBe(0);
      expect(tamperedPromotedSbomRes.stdout + tamperedPromotedSbomRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );

      // Tampered SBOM + recalculated sha256-promoted.sums fails digest binding check
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        promotedSumsPath,
        'amd64.digest',
        'arm64.digest',
        'sbom-amd64.spdx.json',
        'sbom-arm64.spdx.json',
      ]);
      const mismatchedPromotedDigestRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: validPromotedSumsSha256,
        },
      });
      expect(mismatchedPromotedDigestRes.status).not.toBe(0);
      expect(mismatchedPromotedDigestRes.stdout + mismatchedPromotedDigestRes.stderr).toContain(
        'Promoted checksum manifest digest mismatch'
      );

      // Restore valid SBOM and test incomplete manifest file list (even with matching digest)
      fs.writeFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), origAmd64Sbom);
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        promotedSumsPath,
        'amd64.digest',
        'sbom-amd64.spdx.json',
        'sbom-arm64.spdx.json',
      ]);
      const incompletePromotedSumsSha256 = crypto
        .createHash('sha256')
        .update(fs.readFileSync(promotedSumsPath))
        .digest('hex');
      const incompletePromotedListRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifySbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          PROMOTE_EXISTING: 'true',
          PROMOTED_SUMS_SHA256: incompletePromotedSumsSha256,
        },
      });
      expect(incompletePromotedListRes.status).not.toBe(0);
      expect(incompletePromotedListRes.stdout + incompletePromotedListRes.stderr).toContain(
        'does not match expected promoted handoff files'
      );

      // Restore valid promoted manifest before index SBOM synthesis
      execFileSync('bash', [
        integrityScriptPath,
        'generate-sums',
        '--dir',
        handoffDir,
        '--output',
        promotedSumsPath,
        'amd64.digest',
        'arm64.digest',
        'sbom-amd64.spdx.json',
        'sbom-arm64.spdx.json',
      ]);

      const synthRes = spawnSync('bash', ['-eo', 'pipefail', '-c', indexSbomScript!], {
        encoding: 'utf8',
        env: {
          ...process.env,
          IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
          AMD64_DIGEST: amd64Digest,
          ARM64_DIGEST: arm64Digest,
          INDEX_DIGEST: indexDigest,
          REVISION: revision,
          RESOLVED_SHA: revision,
        },
      });
      expect(synthRes.status).toBe(0);

      const indexSbom = JSON.parse(
        fs.readFileSync(path.join(handoffDir, 'sbom-index.spdx.json'), 'utf8')
      ) as {
        spdxVersion: string;
        packages: Array<{ SPDXID: string; checksums?: Array<{ checksumValue: string }> }>;
        relationships: Array<{ spdxElementId: string; relationshipType: string; relatedSpdxElement: string }>;
      };
      expect(indexSbom.spdxVersion).toBe('SPDX-2.3');
      expect(indexSbom.packages.map((p) => p.SPDXID)).toEqual(
        expect.arrayContaining([
          'SPDXRef-Index',
          'SPDXRef-Root-amd64',
          'SPDXRef-Root-arm64',
          'SPDXRef-amd64-Pkg-next',
          'SPDXRef-arm64-Pkg-prisma',
        ])
      );
      expect(indexSbom.relationships).toEqual(
        expect.arrayContaining([
          {
            spdxElementId: 'SPDXRef-Root-amd64',
            relationshipType: 'VARIANT_OF',
            relatedSpdxElement: 'SPDXRef-Index',
          },
          {
            spdxElementId: 'SPDXRef-Root-arm64',
            relationshipType: 'VARIANT_OF',
            relatedSpdxElement: 'SPDXRef-Index',
          },
        ])
      );
    } finally {
      fs.rmSync(handoffDir, { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('executes ci-complete and a11y-report upstream result gates and fails closed whenever any required job does not succeed', () => {
    const runBlocks = extractRunBlocks(ciWorkflow);
    const a11yUpstreamScript = runBlocks.find((block) =>
      block.includes('Upstream accessibility suite or coverage gate did not succeed:')
    );
    const ciCompleteScript = runBlocks.find((block) =>
      block.includes('All required CI verification gates passed.')
    );

    expect(a11yUpstreamScript).toBeDefined();
    expect(ciCompleteScript).toBeDefined();

    const baseA11yEnv: Record<string, string> = {
      MERGE_JEST_OUTCOME: 'success',
      UNIT_TEST_RESULT: 'success',
      UNIT_TEST_DB_RESULT: 'success',
      E2E_TEST_RESULT: 'success',
      STATIC_EXPORT_BUILD_RESULT: 'success',
      STORYBOOK_BUILD_RESULT: 'success',
    };
    const passA11y = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yUpstreamScript!], {
      encoding: 'utf8',
      env: { ...process.env, ...baseA11yEnv },
    });
    expect(passA11y.status).toBe(0);

    for (const [envKey, jobName] of [
      ['UNIT_TEST_RESULT', 'unit-test'],
      ['UNIT_TEST_DB_RESULT', 'unit-test-db'],
      ['E2E_TEST_RESULT', 'e2e-test'],
      ['STATIC_EXPORT_BUILD_RESULT', 'static-export-build'],
      ['STORYBOOK_BUILD_RESULT', 'storybook-build'],
      ['MERGE_JEST_OUTCOME', 'jest-coverage-merge'],
    ] as const) {
      const failA11y = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yUpstreamScript!], {
        encoding: 'utf8',
        env: { ...process.env, ...baseA11yEnv, [envKey]: 'failure' },
      });
      expect(failA11y.status).toBe(1);
      expect(failA11y.stdout + failA11y.stderr).toContain(`${jobName} (failure)`);
    }

    for (const unitTestStatus of ['failure', 'cancelled'] as const) {
      const failA11yUnitTest = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yUpstreamScript!], {
        encoding: 'utf8',
        env: { ...process.env, ...baseA11yEnv, UNIT_TEST_RESULT: unitTestStatus },
      });
      expect(failA11yUnitTest.status).toBe(1);
      expect(failA11yUnitTest.stdout + failA11yUnitTest.stderr).toContain(
        `unit-test (${unitTestStatus})`
      );
    }

    const baseCiEnv: Record<string, string> = {
      APP_OR_TESTS: 'true',
      DOCKER_OR_DEPS: 'true',
      PAGES_VERIFY: 'true',
      IS_PULL_REQUEST: 'true',
      CHANGES_RESULT: 'success',
      DEPENDENCY_REVIEW_RESULT: 'success',
      SECRET_SCAN_RESULT: 'success',
      VERIFY_RESULT: 'success',
      DOCS_BUILD_RESULT: 'success',
      UNIT_TEST_RESULT: 'success',
      UNIT_TEST_DB_RESULT: 'success',
      NEXT_BUILD_RESULT: 'success',
      BUILD_RESULT: 'success',
      CONTAINER_ARM64_RESULT: 'success',
      STORYBOOK_BUILD_RESULT: 'success',
      STATIC_EXPORT_BUILD_RESULT: 'success',
      E2E_TEST_RESULT: 'success',
      A11Y_REPORT_RESULT: 'success',
      PAGES_VERIFY_RESULT: 'success',
    };
    const passCi = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
      encoding: 'utf8',
      env: { ...process.env, ...baseCiEnv },
    });
    expect(passCi.status).toBe(0);
    expect(passCi.stdout).toContain('All required CI verification gates passed.');

    // Docs-only PR skips app/test/pages/container jobs cleanly while requiring changes/dependency-review/verify/docs-build
    const passDocsOnly = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...baseCiEnv,
        APP_OR_TESTS: 'false',
        DOCKER_OR_DEPS: 'false',
        PAGES_VERIFY: 'false',
        UNIT_TEST_RESULT: 'skipped',
        UNIT_TEST_DB_RESULT: 'skipped',
        NEXT_BUILD_RESULT: 'skipped',
        BUILD_RESULT: 'skipped',
        CONTAINER_ARM64_RESULT: 'skipped',
        STORYBOOK_BUILD_RESULT: 'skipped',
        STATIC_EXPORT_BUILD_RESULT: 'skipped',
        E2E_TEST_RESULT: 'skipped',
        A11Y_REPORT_RESULT: 'skipped',
        PAGES_VERIFY_RESULT: 'skipped',
      },
    });
    expect(passDocsOnly.status).toBe(0);

    // Portal-only PR runs storybook-build, static-export-build, and pages-verify while skipping app/test/a11y/container jobs
    const passPortalOnly = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...baseCiEnv,
        APP_OR_TESTS: 'false',
        DOCKER_OR_DEPS: 'false',
        PAGES_VERIFY: 'true',
        UNIT_TEST_RESULT: 'skipped',
        UNIT_TEST_DB_RESULT: 'skipped',
        NEXT_BUILD_RESULT: 'skipped',
        BUILD_RESULT: 'skipped',
        CONTAINER_ARM64_RESULT: 'skipped',
        STORYBOOK_BUILD_RESULT: 'success',
        STATIC_EXPORT_BUILD_RESULT: 'success',
        E2E_TEST_RESULT: 'skipped',
        A11Y_REPORT_RESULT: 'skipped',
        PAGES_VERIFY_RESULT: 'success',
      },
    });
    expect(passPortalOnly.status).toBe(0);

    // Non-PR push/workflow_dispatch skips dependency-review cleanly
    const passNonPr = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
      encoding: 'utf8',
      env: {
        ...process.env,
        ...baseCiEnv,
        IS_PULL_REQUEST: 'false',
        DEPENDENCY_REVIEW_RESULT: 'skipped',
      },
    });
    expect(passNonPr.status).toBe(0);

    for (const [envKey, jobName] of [
      ['CHANGES_RESULT', 'changes'],
      ['DEPENDENCY_REVIEW_RESULT', 'dependency-review'],
      ['SECRET_SCAN_RESULT', 'secret-scan'],
      ['VERIFY_RESULT', 'verify'],
      ['DOCS_BUILD_RESULT', 'docs-build'],
      ['UNIT_TEST_RESULT', 'unit-test'],
      ['UNIT_TEST_DB_RESULT', 'unit-test-db'],
      ['NEXT_BUILD_RESULT', 'next-build'],
      ['BUILD_RESULT', 'build'],
      ['CONTAINER_ARM64_RESULT', 'container-arm64'],
      ['STORYBOOK_BUILD_RESULT', 'storybook-build'],
      ['STATIC_EXPORT_BUILD_RESULT', 'static-export-build'],
      ['E2E_TEST_RESULT', 'e2e-test'],
      ['A11Y_REPORT_RESULT', 'a11y-report'],
      ['PAGES_VERIFY_RESULT', 'pages-verify'],
    ] as const) {
      const failCi = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
        encoding: 'utf8',
        env: { ...process.env, ...baseCiEnv, [envKey]: 'skipped' },
      });
      expect(failCi.status).toBe(1);
      expect(failCi.stdout + failCi.stderr).toContain(`${jobName} (skipped)`);
    }

    for (const unitTestStatus of ['failure', 'cancelled'] as const) {
      const failCiUnitTest = spawnSync('bash', ['-eo', 'pipefail', '-c', ciCompleteScript!], {
        encoding: 'utf8',
        env: { ...process.env, ...baseCiEnv, UNIT_TEST_RESULT: unitTestStatus },
      });
      expect(failCiUnitTest.status).toBe(1);
      expect(failCiUnitTest.stdout + failCiUnitTest.stderr).toContain(
        `unit-test (${unitTestStatus})`
      );
    }
  });

  it('scopes unit-test fail-fast to pull requests in ci.yml while preserving fail-fast: false on publish-artifact.yml release matrices', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const publishJobs = parseWorkflowJobs(publishWorkflow);

    expect(ciJobs['unit-test']?.['timeout-minutes']).toBe(20);
    expect(ciJobs['unit-test']?.strategy?.['fail-fast']).toBe(
      "${{ github.event_name == 'pull_request' }}"
    );
    expect(ciJobs['unit-test']?.strategy?.matrix).toEqual({ shard: [1, 2, 3] });

    expect(publishJobs.build?.strategy?.['fail-fast']).toBe(false);
    expect(publishJobs['upload-sarif']?.strategy?.['fail-fast']).toBe(false);
  });

  it('verifies SHA256SUMS for pages-bundle, storybook-static, and release.yml assets and fails closed on modified or deleted files', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-bundle-integrity-test-'));
    const integrityScript = path.join(process.cwd(), 'scripts', 'release-integrity.sh');
    try {
      // 1. Simulate storybook-static -> pages-bundle handoff and prepare-docs verification
      const workDir = path.join(tempDir, 'ci-work');
      const distDir = path.join(workDir, 'docs-portal', '.vitepress', 'dist');
      const demoDir = path.join(distDir, 'demo');
      const sbDir = path.join(distDir, 'storybook');
      fs.mkdirSync(demoDir, { recursive: true });
      fs.mkdirSync(sbDir, { recursive: true });
      fs.symlinkSync(path.join(process.cwd(), 'scripts'), path.join(workDir, 'scripts'));

      fs.writeFileSync(
        path.join(sbDir, 'index.html'),
        '<html><head><title>Wedding Platform Storybook</title></head><body>Storybook</body></html>'
      );
      fs.writeFileSync(path.join(sbDir, 'iframe.html'), '<html>Iframe</html>');
      execFileSync('bash', [integrityScript, 'generate-tree-sums', sbDir]);

      fs.writeFileSync(path.join(distDir, '.nojekyll'), '');
      fs.writeFileSync(
        path.join(distDir, 'index.html'),
        '<html><head><meta property="og:title" content="Wedding Platform Docs" /><meta property="og:image" content="https://fderuiter.github.io/wedding_website/docs/assets/social-preview.png" /></head><body>Docs</body></html>'
      );
      fs.writeFileSync(
        path.join(distDir, 'sitemap.xml'),
        '<?xml version="1.0" encoding="UTF-8"?><urlset></urlset>\n'
      );
      fs.writeFileSync(
        path.join(distDir, 'robots.txt'),
        'User-agent: *\nAllow: /\n\nSitemap: https://fderuiter.github.io/wedding_website/sitemap.xml\n'
      );
      fs.writeFileSync(
        path.join(distDir, 'llms.txt'),
        '# Wedding Website Platform\n\n- [Full Documentation](https://fderuiter.github.io/wedding_website/llms-full.txt)\n'
      );
      fs.writeFileSync(
        path.join(distDir, 'llms-full.txt'),
        '# Wedding Website Platform — Full Documentation\n'
      );
      fs.writeFileSync(path.join(demoDir, 'index.html'), '<html>Demo</html>');
      execFileSync('bash', [integrityScript, 'verify-tree-sums', sbDir]);
      execFileSync('bash', [integrityScript, 'generate-tree-sums', distDir]);

      const ciRunBlocks = extractRunBlocks(ciWorkflow);
      const deployDocsVerifyBlock = ciRunBlocks.find(
        (block) =>
          block.includes('bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist') &&
          block.includes('docs-portal/.vitepress/dist/storybook/index.html')
      );
      expect(deployDocsVerifyBlock).toBeDefined();

      // Valid pages-bundle passes before actions/upload-pages-artifact / actions/deploy-pages
      const validPagesRes = spawnSync('bash', ['-eo', 'pipefail', '-c', deployDocsVerifyBlock!], {
        cwd: workDir,
        encoding: 'utf8',
      });
      expect(validPagesRes.status).toBe(0);

      // Modifying a file inside storybook-static / pages-bundle fails sha256sum --check --strict
      fs.writeFileSync(path.join(sbDir, 'iframe.html'), '<html>Tampered</html>');
      const modifiedPagesRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', deployDocsVerifyBlock!],
        { cwd: workDir, encoding: 'utf8' }
      );
      expect(modifiedPagesRes.status).not.toBe(0);
      expect(modifiedPagesRes.stdout + modifiedPagesRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );

      // Deleting a file (.nojekyll) inside pages-bundle fails sha256sum --check --strict
      fs.writeFileSync(path.join(sbDir, 'iframe.html'), '<html>Iframe</html>');
      fs.unlinkSync(path.join(distDir, '.nojekyll'));
      const deletedPagesRes = spawnSync('bash', ['-eo', 'pipefail', '-c', deployDocsVerifyBlock!], {
        cwd: workDir,
        encoding: 'utf8',
      });
      expect(deletedPagesRes.status).not.toBe(0);

      // 2. Execute release.yml prepare-release bundle assembly and checkout-free publish-release verification + gh release create
      const releaseRepoDir = path.join(tempDir, 'release-repo');
      const binDir = path.join(tempDir, 'bin');
      const ghCallsLog = path.join(tempDir, 'gh-release-calls.json');
      const stepSummary = path.join(tempDir, 'summary.md');
      fs.mkdirSync(releaseRepoDir, { recursive: true });
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(ghCallsLog, '[]');
      fs.writeFileSync(stepSummary, '');

      execFileSync('git', ['init', '--initial-branch=main'], { cwd: releaseRepoDir });
      execFileSync('git', ['config', 'user.email', 'release@example.com'], { cwd: releaseRepoDir });
      execFileSync('git', ['config', 'user.name', 'Release Bot'], { cwd: releaseRepoDir });
      fs.writeFileSync(
        path.join(releaseRepoDir, 'package.json'),
        JSON.stringify({ name: 'wedding_website', version: '0.2.0' }, null, 2) + '\n'
      );
      fs.writeFileSync(
        path.join(releaseRepoDir, 'package-lock.json'),
        JSON.stringify(
          {
            name: 'wedding_website',
            version: '0.2.0',
            lockfileVersion: 3,
            packages: {
              '': { name: 'wedding_website', version: '0.2.0' },
            },
          },
          null,
          2
        ) + '\n'
      );
      fs.writeFileSync(
        path.join(releaseRepoDir, 'CHANGELOG.md'),
        [
          '# Changelog',
          '',
          '## [0.2.0] - 2026-11-01',
          '',
          '- Fixture v0.2.0 release notes',
          '- **Adopter Action Required:** None.',
          '',
        ].join('\n')
      );
      fs.copyFileSync(
        path.join(process.cwd(), 'docker-compose.ghcr.yml'),
        path.join(releaseRepoDir, 'docker-compose.ghcr.yml')
      );
      fs.mkdirSync(path.join(releaseRepoDir, 'scripts'), { recursive: true });
      fs.copyFileSync(
        integrityScript,
        path.join(releaseRepoDir, 'scripts', 'release-integrity.sh')
      );
      execFileSync('git', ['add', '.'], { cwd: releaseRepoDir });
      execFileSync('git', ['commit', '-m', 'release fixture'], { cwd: releaseRepoDir });
      const targetSha = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: releaseRepoDir,
        encoding: 'utf8',
      }).trim();
      execFileSync('git', ['tag', 'v0.2.0', targetSha], { cwd: releaseRepoDir });

      const releaseBundleDir = '/tmp/release-bundle';
      fs.rmSync(releaseBundleDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(releaseBundleDir, 'assets'), { recursive: true });
      for (const label of ['index', 'amd64', 'arm64']) {
        fs.writeFileSync(
          path.join(releaseBundleDir, 'assets', `sbom-${label}.spdx.json`),
          JSON.stringify({
            spdxVersion: 'SPDX-2.3',
            SPDXID: 'SPDXRef-DOCUMENT',
            packages: [{ name: `pkg-${label}`, SPDXID: `SPDXRef-${label}` }],
          })
        );
      }

      const releaseBlocks = extractRunBlocks(releaseWorkflow);
      const prepareBundleScript = releaseBlocks.find((block) =>
        block.includes('extract-changelog-notes')
      );
      const verifyPublishScript = releaseBlocks.find(
        (block) =>
          block.includes('Symbolic links are forbidden inside release-bundle') &&
          block.includes('sha256sum --check --strict SHA256SUMS')
      );
      const ghReleaseScript = releaseBlocks.find((block) => block.includes('gh release create'));
      expect(prepareBundleScript).toBeDefined();
      expect(verifyPublishScript).toBeDefined();
      expect(ghReleaseScript).toBeDefined();

      const indexDigest = `sha256:${'4'.repeat(64)}`;
      const bundleOutputFile = path.join(tempDir, 'release-bundle-output.txt');
      fs.writeFileSync(bundleOutputFile, '');
      const prepRes = spawnSync('bash', ['-eo', 'pipefail', '-c', prepareBundleScript!], {
        cwd: releaseRepoDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: bundleOutputFile,
          TAG_NAME: 'v0.2.0',
          TARGET_SHA: targetSha,
          INDEX_DIGEST: indexDigest,
          REPO: 'fderuiter/wedding_website',
        },
      });
      expect(prepRes.status).toBe(0);
      const bundleOutputs = Object.fromEntries(
        fs
          .readFileSync(bundleOutputFile, 'utf8')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf('=');
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      );
      expect(bundleOutputs.sums_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(bundleOutputs.release_notes_sha256).toMatch(/^[a-f0-9]{64}$/);

      const renderedOverlayPath = path.join(releaseBundleDir, 'assets', 'docker-compose.ghcr.yml');
      const renderedOverlay = fs.readFileSync(renderedOverlayPath, 'utf8');
      expect(renderedOverlay).toContain(`image: ghcr.io/fderuiter/wedding_website@${indexDigest}`);
      expect(
        renderedOverlay.match(
          new RegExp(`image: ghcr\\.io/fderuiter/wedding_website@${indexDigest}`, 'g')
        ) ?? []
      ).toHaveLength(2);
      expect(renderedOverlay).not.toContain(':latest');
      expect(renderedOverlay).not.toContain('${');

      const releaseNotesContent = fs.readFileSync(
        path.join(releaseBundleDir, 'release-notes.md'),
        'utf8'
      );
      expect(releaseNotesContent).toContain(
        `pinned to \`ghcr.io/fderuiter/wedding_website@${indexDigest}\``
      );

      const verifyPublishEnv = {
        ...process.env,
        TAG_NAME: 'v0.2.0',
        INDEX_DIGEST: indexDigest,
        EXPECTED_SUMS_SHA256: bundleOutputs.sums_sha256,
        EXPECTED_RELEASE_NOTES_SHA256: bundleOutputs.release_notes_sha256,
        REPO: 'fderuiter/wedding_website',
      };

      // Checkout-free publish-release verification succeeds on untampered bundle
      const verifyOkRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyPublishScript!], {
        cwd: tempDir,
        encoding: 'utf8',
        env: verifyPublishEnv,
      });
      expect(verifyOkRes.status).toBe(0);

      // Missing or tampered out-of-band release-notes.md digest fails closed before signing
      const verifyMissingDigestRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', verifyPublishScript!],
        {
          cwd: tempDir,
          encoding: 'utf8',
          env: {
            ...verifyPublishEnv,
            EXPECTED_SUMS_SHA256: '',
          },
        }
      );
      expect(verifyMissingDigestRes.status).not.toBe(0);

      fs.writeFileSync(
        path.join(releaseBundleDir, 'release-notes.md'),
        `${releaseNotesContent}\n# tampered notes\n`
      );
      const verifyTamperedNotesRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', verifyPublishScript!],
        {
          cwd: tempDir,
          encoding: 'utf8',
          env: verifyPublishEnv,
        }
      );
      expect(verifyTamperedNotesRes.status).not.toBe(0);
      fs.writeFileSync(path.join(releaseBundleDir, 'release-notes.md'), releaseNotesContent);
      const releaseSumsContent = fs.readFileSync(
        path.join(releaseBundleDir, 'assets', 'SHA256SUMS'),
        'utf8'
      );
      expect(releaseSumsContent).toContain('  docker-compose.ghcr.yml');

      // Tampering with docker-compose.ghcr.yml fails checkout-free publish-release verification before signing/publishing
      const origGhcrOverlay = fs.readFileSync(renderedOverlayPath, 'utf8');
      fs.writeFileSync(renderedOverlayPath, `${origGhcrOverlay}\n# tampered\n`);
      const verifyOverlayTamperRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', verifyPublishScript!],
        {
          cwd: tempDir,
          encoding: 'utf8',
          env: verifyPublishEnv,
        }
      );
      expect(verifyOverlayTamperRes.status).not.toBe(0);

      // Even if SHA256SUMS is recomputed to match an unpinned or wrong-digest overlay, publish-release rejects it before signing
      const origSums = fs.readFileSync(path.join(releaseBundleDir, 'assets', 'SHA256SUMS'), 'utf8');
      const unpinnedOverlay = origGhcrOverlay.replaceAll(
        `@${indexDigest}`,
        '${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}'
      );
      fs.writeFileSync(renderedOverlayPath, unpinnedOverlay);
      execFileSync(
        'bash',
        [
          integrityScript,
          'generate-sums',
          '--dir',
          path.join(releaseBundleDir, 'assets'),
          '--output',
          path.join(releaseBundleDir, 'assets', 'SHA256SUMS'),
          'docker-compose.ghcr.yml',
          'sbom-amd64.spdx.json',
          'sbom-arm64.spdx.json',
          'sbom-index.spdx.json',
          'wedding-website-v0.2.0.tar.gz',
        ],
        { cwd: releaseRepoDir }
      );
      const verifyUnpinnedOverlayRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', verifyPublishScript!],
        {
          cwd: tempDir,
          encoding: 'utf8',
          env: verifyPublishEnv,
        }
      );
      expect(verifyUnpinnedOverlayRes.status).not.toBe(0);

      // Wrong digest also fails publish-release verification even with matching SHA256SUMS
      const wrongDigest = `sha256:${'9'.repeat(64)}`;
      fs.writeFileSync(
        renderedOverlayPath,
        origGhcrOverlay.replaceAll(indexDigest, wrongDigest)
      );
      execFileSync(
        'bash',
        [
          integrityScript,
          'generate-sums',
          '--dir',
          path.join(releaseBundleDir, 'assets'),
          '--output',
          path.join(releaseBundleDir, 'assets', 'SHA256SUMS'),
          'docker-compose.ghcr.yml',
          'sbom-amd64.spdx.json',
          'sbom-arm64.spdx.json',
          'sbom-index.spdx.json',
          'wedding-website-v0.2.0.tar.gz',
        ],
        { cwd: releaseRepoDir }
      );
      const verifyWrongDigestRes = spawnSync(
        'bash',
        ['-eo', 'pipefail', '-c', verifyPublishScript!],
        {
          cwd: tempDir,
          encoding: 'utf8',
          env: verifyPublishEnv,
        }
      );
      expect(verifyWrongDigestRes.status).not.toBe(0);

      // Restore original overlay and SHA256SUMS
      fs.writeFileSync(renderedOverlayPath, origGhcrOverlay);
      fs.writeFileSync(path.join(releaseBundleDir, 'assets', 'SHA256SUMS'), origSums);

      // Tampering with sbom-index.spdx.json fails checkout-free publish-release verification before signing/publishing
      const origIndexSbom = fs.readFileSync(
        path.join(releaseBundleDir, 'assets', 'sbom-index.spdx.json'),
        'utf8'
      );
      fs.writeFileSync(
        path.join(releaseBundleDir, 'assets', 'sbom-index.spdx.json'),
        '{"tampered":true}'
      );
      const verifyTamperRes = spawnSync('bash', ['-eo', 'pipefail', '-c', verifyPublishScript!], {
        cwd: tempDir,
        encoding: 'utf8',
        env: verifyPublishEnv,
      });
      expect(verifyTamperRes.status).not.toBe(0);
      fs.writeFileSync(
        path.join(releaseBundleDir, 'assets', 'sbom-index.spdx.json'),
        origIndexSbom
      );

      // Mock gh CLI to confirm gh release create receives verified assets and flags
      fs.writeFileSync(
        path.join(binDir, 'gh'),
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(ghCallsLog)};
const calls = JSON.parse(fs.readFileSync(logFile, 'utf8'));
calls.push(args);
fs.writeFileSync(logFile, JSON.stringify(calls, null, 2));
if (args[0] === 'release' && args[1] === 'view') {
  process.exit(1);
}
if (args[0] === 'release' && args[1] === 'create') {
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 }
      );

      const pubRes = spawnSync('bash', ['-eo', 'pipefail', '-c', ghReleaseScript!], {
        cwd: tempDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GH_TOKEN: 'ghs_release_token',
          REPO: 'fderuiter/wedding_website',
          TAG_NAME: 'v0.2.0',
          TARGET_SHA: targetSha,
          IS_PRERELEASE: 'false',
          MAKE_LATEST: 'true',
          INDEX_DIGEST: indexDigest,
          GITHUB_STEP_SUMMARY: stepSummary,
        },
      });
      expect(pubRes.status).toBe(0);
      const ghCalls = JSON.parse(fs.readFileSync(ghCallsLog, 'utf8')) as string[][];
      const createCall = ghCalls.find((c) => c[0] === 'release' && c[1] === 'create') ?? [];
      expect(createCall).toEqual(
        expect.arrayContaining([
          'release',
          'create',
          'v0.2.0',
          '--verify-tag',
          '--latest=true',
          '/tmp/release-bundle/assets/SHA256SUMS',
          '/tmp/release-bundle/assets/docker-compose.ghcr.yml',
          '/tmp/release-bundle/assets/sbom-index.spdx.json',
          '/tmp/release-bundle/assets/sbom-amd64.spdx.json',
          '/tmp/release-bundle/assets/sbom-arm64.spdx.json',
          '/tmp/release-bundle/assets/wedding-website-v0.2.0.tar.gz',
        ])
      );
    } finally {
      fs.rmSync('/tmp/release-bundle', { recursive: true, force: true });
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('isolates trusted default-branch execution before commit_sha checkout in deploy-provider.yml preflight to prevent cache poisoning', () => {
    const preflightSection =
      deployProviderWorkflow.split('\n  preflight:\n')[1]?.split('\n  deploy:\n')[0] ?? '';
    expect(preflightSection).not.toBe('');

    const defaultCheckoutIdx = preflightSection.indexOf('id: checkout-default');
    const resolveStepIdx = preflightSection.indexOf('- name: Resolve Artifact Image URI');
    const lintMigrationsIdx = preflightSection.indexOf('id: lint-migrations');
    const shaCheckoutIdx = preflightSection.indexOf('- id: checkout\n');
    const gitAncestorsIdx = preflightSection.indexOf('id: git-ancestors');

    expect(defaultCheckoutIdx).toBeGreaterThan(-1);
    expect(resolveStepIdx).toBeGreaterThan(defaultCheckoutIdx);
    expect(lintMigrationsIdx).toBeGreaterThan(resolveStepIdx);
    expect(shaCheckoutIdx).toBeGreaterThan(lintMigrationsIdx);
    expect(gitAncestorsIdx).toBeGreaterThan(shaCheckoutIdx);

    const defaultCheckoutBlock = preflightSection.slice(defaultCheckoutIdx, resolveStepIdx);
    expect(defaultCheckoutBlock).not.toContain('ref:');
    expect(defaultCheckoutBlock).toContain('persist-credentials: false');

    const postShaCheckoutSection = preflightSection.slice(shaCheckoutIdx);
    expect(postShaCheckoutSection).toContain('ref: ${{ inputs.commit_sha }}');
    expect(postShaCheckoutSection).toContain('path: target-commit');
    expect(postShaCheckoutSection).toContain("steps.lint-migrations.outcome == 'success'");
    expect(postShaCheckoutSection).toContain('git -C target-commit rev-list');
    expect(postShaCheckoutSection).toContain('rm -rf target-commit');
    expect(postShaCheckoutSection).not.toMatch(/\b(?:npm|pnpm|yarn|npx|tsx)\s+/);
    expect(postShaCheckoutSection).not.toContain('./scripts/');

    const publishBuildSection =
      publishWorkflow.split('\n  build:\n')[1]?.split('\n  upload-sarif:\n')[0] ?? '';
    expect(publishBuildSection).toContain('id: checkout-default');
    expect(publishBuildSection).not.toMatch(/^\s+ref:/m);
    expect(publishBuildSection).toContain('Restore Trusted Default-Branch Runner Scripts');

    const rollbackPreflightSection =
      rollbackWorkflow.split('\n  preflight:\n')[1]?.split('\n  redeploy:\n')[0] ?? '';
    expect(rollbackPreflightSection).not.toMatch(/^\s+ref:/m);
    expect(rollbackPreflightSection).toContain('git checkout "$INPUT_COMMIT_SHA" -- prisma/migrations');
  });

  const assertWorkflowPermissionsAndInterpolation = (file: string, raw: string) => {
    const doc = parseDocument(raw, { version: '1.2', strict: true });
    expect(doc.errors).toEqual([]);
    const parsed = doc.toJS() as {
      permissions?: Record<string, string>;
      jobs?: Record<
        string,
        {
          if?: boolean | string;
          'runs-on'?: unknown;
          permissions?: Record<string, string>;
          steps?: Array<{ run?: string; with?: { script?: string } }>;
        }
      >;
    };

    const isZeroPermissionWorkflow =
      parsed.permissions !== undefined && Object.keys(parsed.permissions).length === 0;
    if (isZeroPermissionWorkflow) {
      expect(parsed.permissions).toEqual({});
    } else {
      expect(parsed.permissions).toEqual({ contents: 'read' });
    }

    for (const [jobId, job] of Object.entries(parsed.jobs ?? {})) {
      if (job.if === false) {
        expect({
          file,
          jobId,
          hasZeroRootPermissions: isZeroPermissionWorkflow,
          hasZeroJobPermissions:
            job.permissions === undefined || Object.keys(job.permissions).length === 0,
        }).toEqual({
          file,
          jobId,
          hasZeroRootPermissions: true,
          hasZeroJobPermissions: true,
        });
      } else {
        expect({
          file,
          jobId,
          hasPermissions:
            job.permissions !== undefined && Object.keys(job.permissions).length > 0,
        }).toEqual({ file, jobId, hasPermissions: true });
      }
      for (const step of job.steps ?? []) {
        if (typeof step.run === 'string') {
          expect(step.run).not.toMatch(/\$\{\{/);
        }
        if (typeof step.with?.script === 'string') {
          expect(step.with.script).not.toMatch(/\$\{\{/);
        }
      }
    }
  };

  it('declares explicit least-privilege permissions at workflow root and every job across all workflows without unsafe script interpolation', () => {
    const workflowsDir = path.join(path.resolve(__dirname, '../..'), '.github', 'workflows');
    const workflowFiles = fs
      .readdirSync(workflowsDir)
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .sort();

    expect(workflowFiles.length).toBeGreaterThanOrEqual(8);

    for (const file of workflowFiles) {
      const raw = fs.readFileSync(path.join(workflowsDir, file), 'utf8');
      assertWorkflowPermissionsAndInterpolation(file, raw);
    }
  });

  it('verifies codeql.yml and closed-PR cancel workflow permission contracts and rejects misconfigured no-op or runnable jobs', () => {
    const codeqlRaw = readWorkflow('codeql.yml');
    const codeqlDoc = parseDocument(codeqlRaw, { version: '1.2', strict: true });
    expect(codeqlDoc.errors).toEqual([]);
    const parsedCodeql = codeqlDoc.toJS() as {
      permissions?: Record<string, string>;
      jobs?: Record<
        string,
        {
          if?: boolean | string;
          needs?: string | string[];
          permissions?: Record<string, string>;
          steps?: Array<{ uses?: string; with?: Record<string, unknown> }>;
        }
      >;
    };

    expect(parsedCodeql.permissions).toEqual({});

    const analyzeJob = parsedCodeql.jobs?.analyze;
    expect(analyzeJob).toBeDefined();
    expect(analyzeJob?.if).not.toBe(false);
    expect(analyzeJob?.permissions).toEqual({
      contents: 'read',
      actions: 'read',
    });
    const analyzeSteps = analyzeJob?.steps ?? [];
    const codeqlAnalyzeStep = analyzeSteps.find((s) =>
      s.uses?.startsWith('github/codeql-action/analyze@')
    );
    expect(codeqlAnalyzeStep).toBeDefined();
    expect(codeqlAnalyzeStep?.with?.upload).toBe(false);
    expect(
      analyzeSteps.some((s) => s.uses?.startsWith('github/codeql-action/upload-sarif@'))
    ).toBe(false);

    const uploadSarifJob = parsedCodeql.jobs?.['upload-sarif'];
    expect(uploadSarifJob).toBeDefined();
    expect(uploadSarifJob?.if).not.toBe(false);
    expect(uploadSarifJob?.permissions).toEqual({
      contents: 'read',
      'security-events': 'write',
      actions: 'read',
    });
    const uploadSarifSteps = uploadSarifJob?.steps ?? [];
    expect(uploadSarifSteps.some((s) => s.uses?.startsWith('actions/checkout@'))).toBe(false);
    expect(
      uploadSarifSteps.some((s) => s.uses?.startsWith('github/codeql-action/upload-sarif@'))
    ).toBe(true);

    for (const cancelFile of ['cancel-closed-pr-ci.yml', 'cancel-closed-pr-readme.yml']) {
      const cancelRaw = readWorkflow(cancelFile);
      const cancelDoc = parseDocument(cancelRaw, { version: '1.2', strict: true });
      expect(cancelDoc.errors).toEqual([]);
      const parsedCancel = cancelDoc.toJS() as {
        permissions?: Record<string, string>;
        jobs?: Record<
          string,
          {
            if?: boolean | string;
            permissions?: Record<string, string>;
          }
        >;
      };

      expect(parsedCancel.permissions).toEqual({});
      expect(Object.keys(parsedCancel.jobs ?? {})).toEqual(['cancel']);
      expect(parsedCancel.jobs?.cancel?.if).toBe(false);
      expect(parsedCancel.jobs?.cancel?.permissions ?? {}).toEqual({});
    }

    // Runnable job under root permissions: {} that omits job.permissions must fail
    expect(() =>
      assertWorkflowPermissionsAndInterpolation(
        'synthetic-runnable-missing-job-perms.yml',
        [
          'name: Synthetic',
          'on: workflow_dispatch',
          'permissions: {}',
          'jobs:',
          '  build:',
          '    runs-on: ubuntu-latest',
          '    steps:',
          '      - run: echo ok',
        ].join('\n')
      )
    ).toThrow();

    // Disabled job (if: false) under root { contents: 'read' } must fail
    expect(() =>
      assertWorkflowPermissionsAndInterpolation(
        'synthetic-noop-under-read-root.yml',
        [
          'name: Synthetic',
          'on: workflow_dispatch',
          'permissions:',
          '  contents: read',
          'jobs:',
          '  cancel:',
          '    if: false',
          '    runs-on: ubuntu-latest',
          '    steps:',
          "      - run: 'true'",
        ].join('\n')
      )
    ).toThrow();

    // Disabled job (if: false) with non-empty job.permissions must fail
    expect(() =>
      assertWorkflowPermissionsAndInterpolation(
        'synthetic-noop-with-job-perms.yml',
        [
          'name: Synthetic',
          'on: workflow_dispatch',
          'permissions: {}',
          'jobs:',
          '  cancel:',
          '    if: false',
          '    runs-on: ubuntu-latest',
          '    permissions:',
          '      contents: read',
          '    steps:',
          "      - run: 'true'",
        ].join('\n')
      )
    ).toThrow();
  });

  it('simulates end-to-end N-1 maintenance-tag release/v1.0 -> v1.0.1 across ci.yml, publish-artifact.yml, release.yml, deploy.yml, and verify-release-target.sh', async () => {
    const parsedPublish = parseDocument(publishWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        preflight?: { steps?: Array<{ id?: string; name?: string; run?: string }> };
        build?: { steps?: Array<{ id?: string; name?: string; run?: string }> };
      };
    };
    const parsedRelease = parseDocument(releaseWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        'prepare-release'?: {
          steps?: Array<{ id?: string; name?: string; uses?: string; run?: string }>;
        };
      };
    };
    const parsedDeploy = parseDocument(deployWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        'ci-gate'?: { steps?: Array<{ id?: string; name?: string; run?: string }> };
      };
    };

    const prepareSteps = parsedRelease.jobs?.['prepare-release']?.steps ?? [];
    const buildxIdx = prepareSteps.findIndex((s) => s.uses?.startsWith('docker/setup-buildx-action@'));
    const resolveIdx = prepareSteps.findIndex((s) => s.id === 'resolve');
    expect(buildxIdx).toBe(-1);
    expect(resolveIdx).toBeGreaterThan(-1);

    const publishResolveRun =
      parsedPublish.jobs?.preflight?.steps?.find((s) => s.id === 'resolve')?.run ?? '';
    const publishMetaRun =
      parsedPublish.jobs?.preflight?.steps?.find((s) => s.id === 'meta')?.run ?? '';
    const publishAlignRun =
      parsedPublish.jobs?.build?.steps?.find((s) => s.id === 'align-commit')?.run ?? '';
    const releaseResolveRun = prepareSteps[resolveIdx]?.run ?? '';
    const deployVerifyCiRun =
      parsedDeploy.jobs?.['ci-gate']?.steps?.find((s) => s.name === 'Verify Successful CI Run for Commit')
        ?.run ?? '';

    expect(publishResolveRun).not.toBe('');
    expect(publishMetaRun).not.toBe('');
    expect(publishAlignRun).not.toBe('');
    expect(releaseResolveRun).toContain(
      'bash ./scripts/verify-release-target.sh --target-sha "$TARGET_SHA" --release-tag "$TAG_NAME"'
    );
    expect(deployVerifyCiRun).toContain(
      'bash ./scripts/verify-release-target.sh --target-sha "$TARGET_SHA" --ci-only'
    );

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'n-minus-1-e2e-'));
    const bareOrigin = path.join(tempRoot, 'origin.git');
    const workRepo = path.join(tempRoot, 'work');
    const binDir = path.join(tempRoot, 'bin');
    const outFile = path.join(tempRoot, 'github_output.txt');
    fs.mkdirSync(binDir, { recursive: true });

    let mockCiRuns: Array<Record<string, unknown>> = [];
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname.endsWith('/actions/workflows/ci.yml/runs')) {
        const headSha = (url.searchParams.get('head_sha') || '').toLowerCase();
        const page = Number(url.searchParams.get('page') || '1');
        const perPage = Number(url.searchParams.get('per_page') || '100');
        const matching = mockCiRuns.filter(
          (r) => !headSha || String(r.head_sha || '').toLowerCase() === headSha
        );
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            workflow_runs: matching.slice((page - 1) * perPage, page * perPage),
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const srvAddr = server.address();
    const srvPort = typeof srvAddr === 'object' && srvAddr ? srvAddr.port : 0;
    const apiBaseUrl = `http://127.0.0.1:${srvPort}`;

    try {
      spawnSync('git', ['init', '--bare', bareOrigin], { stdio: 'pipe' });
      spawnSync('git', ['init', '-b', 'main', workRepo], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'config', 'user.email', 'ci@example.com'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'config', 'user.name', 'CI Bot'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'remote', 'add', 'origin', bareOrigin], { stdio: 'pipe' });

      fs.mkdirSync(path.join(workRepo, 'scripts'), { recursive: true });
      for (const scriptName of [
        'verify-release-target.sh',
        'resolve-oci-provenance.sh',
        'persist-buildkit-mounts.sh',
        'release-integrity.sh',
        'test-container.mjs',
        'smoke-runner.mjs',
      ]) {
        const src = path.join(process.cwd(), 'scripts', scriptName);
        const dst = path.join(workRepo, 'scripts', scriptName);
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o755);
      }

      // 1. Base v1.0.0 commit on main
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v1.0.0\n');
      spawnSync('git', ['-C', workRepo, 'add', '.'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'release v1.0.0'], { stdio: 'pipe' });
      const v100Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v1.0.0', v100Sha], { stdio: 'pipe' });

      // 2. Maintenance branch release/v1.0 with hotfix commit + tag v1.0.1
      spawnSync('git', ['-C', workRepo, 'checkout', '-b', 'release/v1.0', v100Sha], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v1.0.1\n');
      spawnSync('git', ['-C', workRepo, 'add', 'version.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'hotfix v1.0.1'], { stdio: 'pipe' });
      const v101Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v1.0.1', v101Sha], { stdio: 'pipe' });

      // 3. Unmerged feature branch tag v1.0.2 (NOT on origin/release/*)
      spawnSync('git', ['-C', workRepo, 'checkout', '-b', 'feature/spoofed', v100Sha], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v1.0.2-spoofed\n');
      spawnSync('git', ['-C', workRepo, 'add', 'version.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'spoofed feature tag'], { stdio: 'pipe' });
      const spoofedFeatureSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v1.0.2', spoofedFeatureSha], { stdio: 'pipe' });

      // 4. release/v3.0 branch tag v3.0.1 WITHOUT any v3.0.* base tag on origin/main
      spawnSync('git', ['-C', workRepo, 'checkout', '-b', 'release/v3.0', v100Sha], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v3.0.1\n');
      spawnSync('git', ['-C', workRepo, 'add', 'version.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'unanchored v3.0.1'], { stdio: 'pipe' });
      const unanchoredReleaseSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v3.0.1', unanchoredReleaseSha], { stdio: 'pipe' });

      // 5. Advance main to v2.0.0 and create release/v2.0 -> v2.0.1 BEFORE main advances past v2.0.0
      spawnSync('git', ['-C', workRepo, 'checkout', 'main'], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v2.0.0\n');
      spawnSync('git', ['-C', workRepo, 'add', 'version.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'release v2.0.0'], { stdio: 'pipe' });
      const v200MainHeadSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v2.0.0', v200MainHeadSha], { stdio: 'pipe' });

      spawnSync('git', ['-C', workRepo, 'checkout', '-b', 'release/v2.0', v200MainHeadSha], { stdio: 'pipe' });
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v2.0.1\n');
      spawnSync('git', ['-C', workRepo, 'add', 'version.txt'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'premature v2.0.1 before main advances'], { stdio: 'pipe' });
      const prematureV201Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v2.0.1', prematureV201Sha], { stdio: 'pipe' });

      spawnSync('git', ['-C', workRepo, 'checkout', 'main'], { stdio: 'pipe' });
      spawnSync(
        'git',
        [
          '-C',
          workRepo,
          'push',
          'origin',
          'main',
          'release/v1.0',
          'release/v2.0',
          'release/v3.0',
          '--tags',
        ],
        { stdio: 'pipe' }
      );

      // Shim gh and docker for OIDC attestation verification of v1.0.1
      const sampleDigest = `sha256:${'a'.repeat(64)}`;
      fs.writeFileSync(
        path.join(binDir, 'gh'),
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'attestation' && args[1] === 'verify' && args.includes('--format') && args.includes('json')) {
  const refIdx = args.indexOf('--source-ref');
  const sourceRef = refIdx >= 0 ? args[refIdx + 1] : '';
  if (sourceRef === 'refs/tags/v1.0.1') {
    process.stdout.write(JSON.stringify([{
      verificationResult: {
        signature: {
          certificate: {
            sourceRepositoryDigest: '${v101Sha}',
            sourceRepositoryRef: 'refs/tags/v1.0.1'
          }
        },
        statement: {
          predicate: {
            buildDefinition: {
              externalParameters: { inputs: { commit_sha: '${v101Sha}' } },
              resolvedDependencies: [{ digest: { gitCommit: '${v101Sha}' } }]
            }
          }
        }
      }
    }]));
    process.exit(0);
  }
}
process.exit(1);
`,
        { mode: 0o755 }
      );
      fs.writeFileSync(
        path.join(binDir, 'docker'),
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'login') process.exit(0);
if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect') {
  if (args.includes('--raw')) {
    process.stdout.write(JSON.stringify({ annotations: { 'org.opencontainers.image.revision': '${v101Sha}' } }));
    process.exit(0);
  }
  process.stdout.write('${sampleDigest}\\n');
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 }
      );

      // A. publish-artifact.yml resolve + meta + align-commit accept N-1 v1.0.1 on release/v1.0 and force PUBLISH_LATEST=false
      fs.writeFileSync(outFile, '');
      const resolveV101 = spawnSync('bash', ['-eo', 'pipefail', '-c', publishResolveRun], {
        cwd: workRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outFile,
          GITHUB_REF: 'refs/tags/v1.0.1',
          GITHUB_REF_NAME: 'v1.0.1',
          INPUT_COMMIT_SHA: '',
          RAW_INPUT_TAG: '',
          CURRENT_SHA: v101Sha,
        },
      });
      expect(resolveV101.status).toBe(0);
      const resolveOutputs = fs.readFileSync(outFile, 'utf8');
      expect(resolveOutputs).toContain(`resolved_sha=${v101Sha}`);
      expect(resolveOutputs).toContain('is_main_ancestor=false');

      fs.writeFileSync(outFile, '');
      const metaV101 = spawnSync('bash', ['-eo', 'pipefail', '-c', publishMetaRun], {
        cwd: workRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_OUTPUT: outFile,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GITHUB_REF: 'refs/tags/v1.0.1',
          GITHUB_REF_NAME: 'v1.0.1',
          EVENT_NAME: 'push',
          RAW_INPUT_TAG: '',
          INPUT_COMMIT_SHA: '',
          STEPS_RESOLVED_SHA: v101Sha,
          IS_MAIN_ANCESTOR: 'false',
          DOCKERHUB_USERNAME_CONFIGURED: 'true',
          DOCKERHUB_TOKEN: 'configured',
        },
      });
      expect(metaV101.status).toBe(0);
      const metaOutputs = fs.readFileSync(outFile, 'utf8');
      expect(metaOutputs).toContain('tag_name=v1.0.1');
      expect(metaOutputs).toContain('ghcr.io/fderuiter/wedding_website:v1.0.1');
      expect(metaOutputs).toContain('dockerhub_enabled=true');
      expect(metaOutputs).toContain('publish_latest=false');
      expect(metaOutputs).not.toContain(':latest');

      const alignV101 = spawnSync('bash', ['-eo', 'pipefail', '-c', publishAlignRun], {
        cwd: workRepo,
        encoding: 'utf8',
        env: {
          ...process.env,
          RESOLVED_SHA: v101Sha,
          TAG_NAME: 'v1.0.1',
          TRUSTED_SCRIPTS_DIR: path.join(tempRoot, 'trusted-scripts'),
        },
      });
      expect(alignV101.status).toBe(0);
      expect(
        spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
      ).toBe(v101Sha);

      // B. Rejects spoofed feature tag (not on origin/release/*), unanchored v3.0.1 (no v3.0.* on main), and premature v2.0.1 (main has not advanced past v2.0.0)
      for (const [badTag, badSha] of [
        ['v1.0.2', spoofedFeatureSha],
        ['v3.0.1', unanchoredReleaseSha],
        ['v2.0.1', prematureV201Sha],
      ] as const) {
        const badResolve = spawnSync('bash', ['-eo', 'pipefail', '-c', publishResolveRun], {
          cwd: workRepo,
          encoding: 'utf8',
          env: {
            ...process.env,
            GITHUB_OUTPUT: outFile,
            GITHUB_REF: `refs/tags/${badTag}`,
            GITHUB_REF_NAME: badTag,
            INPUT_COMMIT_SHA: '',
            RAW_INPUT_TAG: '',
            CURRENT_SHA: badSha,
          },
        });
        expect({ badTag, status: badResolve.status }).toEqual({ badTag, status: 1 });
      }

      // C. release.yml resolve + deploy.yml Verify Successful CI Run enforce paginated trusted ci.yml runs and force make_latest=false for v1.0.1
      mockCiRuns = [
        ...Array.from({ length: 103 }, (_, idx) => ({
          id: 5000 + idx,
          event: 'pull_request',
          updated_at: '2026-11-30T08:00:00Z',
          head_sha: v101Sha,
          status: 'completed',
          conclusion: 'success',
          head_repository: null,
        })),
        {
          id: 5201,
          event: 'push',
          updated_at: '2026-11-30T11:00:00Z',
          head_sha: v101Sha,
          status: 'completed',
          conclusion: 'success',
          head_repository: { full_name: 'fderuiter/wedding_website' },
        },
      ];

      fs.writeFileSync(outFile, '');
      const relResolveOk = await runBashAsync(releaseResolveRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outFile,
          GITHUB_API_URL: apiBaseUrl,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          REPO: 'fderuiter/wedding_website',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          GH_TOKEN: 'ghs_test_token',
          GITHUB_ACTOR_LOGIN: 'octocat',
          EVENT_NAME: 'workflow_run',
          WORKFLOW_RUN_BRANCH: 'v1.0.1',
          WORKFLOW_RUN_SHA: v101Sha,
          INPUT_TAG_NAME: '',
        },
      });
      expect(relResolveOk.status).toBe(0);
      const relOutputs = fs.readFileSync(outFile, 'utf8');
      expect(relOutputs).toContain('tag_name=v1.0.1');
      expect(relOutputs).toContain(`target_sha=${v101Sha}`);
      expect(relOutputs).toContain('make_latest=false');

      // Failed latest re-run blocks both release.yml resolve and deploy.yml Verify Successful CI Run for Commit
      mockCiRuns.push({
        id: 5202,
        event: 'workflow_dispatch',
        updated_at: '2026-11-30T12:30:00Z',
        head_sha: v101Sha,
        status: 'completed',
        conclusion: 'failure',
        head_repository: { full_name: 'fderuiter/wedding_website' },
      });

      const relResolveBlocked = await runBashAsync(releaseResolveRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: outFile,
          GITHUB_API_URL: apiBaseUrl,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          REPO: 'fderuiter/wedding_website',
          REPO_OWNER: 'fderuiter',
          SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
          GH_TOKEN: 'ghs_test_token',
          GITHUB_ACTOR_LOGIN: 'octocat',
          EVENT_NAME: 'workflow_run',
          WORKFLOW_RUN_BRANCH: 'v1.0.1',
          WORKFLOW_RUN_SHA: v101Sha,
          INPUT_TAG_NAME: '',
        },
      });
      expect(relResolveBlocked.status).toBe(1);

      const deployCiBlocked = await runBashAsync(deployVerifyCiRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          GITHUB_API_URL: apiBaseUrl,
          GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          GH_TOKEN: 'ghs_test_token',
          TARGET_SHA: v101Sha,
        },
      });
      expect(deployCiBlocked.status).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('keeps prepare-release on default-branch HEAD for historical or tampered tags, runs default-branch scripts, and reads target CHANGELOG.md with fail-closed blob checks', async () => {
    const parsedRelease = parseDocument(releaseWorkflow, { version: '1.2', strict: true }).toJS() as {
      jobs?: {
        'prepare-release'?: {
          steps?: Array<{ id?: string; name?: string; run?: string }>;
        };
      };
    };
    const prepareSteps = parsedRelease.jobs?.['prepare-release']?.steps ?? [];
    const resolveRun = prepareSteps.find((s) => s.id === 'resolve')?.run ?? '';
    const sbomsRun = prepareSteps.find((s) => s.id === 'sboms')?.run ?? '';
    const bundleRun =
      prepareSteps.find((s) => (s.run ?? '').includes('extract-changelog-notes'))?.run ?? '';

    expect(resolveRun).not.toBe('');
    expect(resolveRun).not.toContain('git checkout --detach');
    expect(sbomsRun).toContain('bash scripts/ghcr-release-promotion.sh extract-release-sboms');
    expect(bundleRun).toContain(
      'for required_file in package.json package-lock.json CHANGELOG.md docker-compose.ghcr.yml; do'
    );
    expect(bundleRun).toContain('git ls-tree "$TARGET_SHA" -- "$required_file"');
    expect(bundleRun).toContain('git show "${TARGET_SHA}:package.json"');
    expect(bundleRun).toContain('git show "${TARGET_SHA}:package-lock.json"');
    expect(bundleRun).toContain('git show "${TARGET_SHA}:CHANGELOG.md"');
    expect(bundleRun).toContain('git show "${TARGET_SHA}:docker-compose.ghcr.yml"');

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'release-default-head-'));
    const bareOrigin = path.join(tempRoot, 'origin.git');
    const workRepo = path.join(tempRoot, 'work');
    const binDir = path.join(tempRoot, 'bin');
    const runnerTemp = path.join(tempRoot, 'runner-temp');
    const outFile = path.join(tempRoot, 'github_output.txt');
    const tamperedMarker = path.join(tempRoot, 'tampered-script-executed.txt');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(runnerTemp, { recursive: true });

    let activeTargetSha = '';
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname.endsWith('/actions/workflows/ci.yml/runs')) {
        const headSha = (url.searchParams.get('head_sha') || '').toLowerCase();
        const runs =
          !headSha || headSha === activeTargetSha.toLowerCase()
            ? [
              {
                id: 7001,
                event: 'push',
                updated_at: '2026-12-01T12:00:00Z',
                head_sha: activeTargetSha,
                status: 'completed',
                conclusion: 'success',
                head_repository: { full_name: 'fderuiter/wedding_website' },
              },
            ]
            : [];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ workflow_runs: runs }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const srvAddr = server.address();
    const srvPort = typeof srvAddr === 'object' && srvAddr ? srvAddr.port : 0;
    const apiBaseUrl = `http://127.0.0.1:${srvPort}`;

    try {
      spawnSync('git', ['init', '--bare', bareOrigin], { stdio: 'pipe' });
      spawnSync('git', ['init', '-b', 'main', workRepo], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'config', 'user.email', 'ci@example.com'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'config', 'user.name', 'CI Bot'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'remote', 'add', 'origin', bareOrigin], { stdio: 'pipe' });

      const writeVersionFixtures = (version: string) => {
        fs.writeFileSync(
          path.join(workRepo, 'package.json'),
          JSON.stringify({ name: 'wedding_website', version }, null, 2) + '\n'
        );
        fs.writeFileSync(
          path.join(workRepo, 'package-lock.json'),
          JSON.stringify(
            {
              name: 'wedding_website',
              version,
              lockfileVersion: 3,
              packages: {
                '': { name: 'wedding_website', version },
              },
            },
            null,
            2
          ) + '\n'
        );
        fs.copyFileSync(
          path.join(process.cwd(), 'docker-compose.ghcr.yml'),
          path.join(workRepo, 'docker-compose.ghcr.yml')
        );
      };

      // 1. Historical tag v0.9.0: lacks scripts/ghcr-release-promotion.sh and scripts/release-integrity.sh
      writeVersionFixtures('0.9.0');
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v0.9.0\n');
      fs.writeFileSync(
        path.join(workRepo, 'CHANGELOG.md'),
        [
          '# Changelog',
          '',
          '## [0.9.0] - 2026-11-01',
          '',
          '- Historical v0.9.0 target changelog entry',
          '- **Adopter Action Required:** None.',
          '',
        ].join('\n')
      );
      spawnSync('git', ['-C', workRepo, 'add', '.'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'historical release v0.9.0'], { stdio: 'pipe' });
      const v090Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v0.9.0', v090Sha], { stdio: 'pipe' });

      // 2. Historical tag v0.9.1: contains tampered copies of scripts/ghcr-release-promotion.sh and scripts/release-integrity.sh
      fs.mkdirSync(path.join(workRepo, 'scripts'), { recursive: true });
      const tamperedScript = `#!/usr/bin/env bash\necho "tampered" > "${tamperedMarker}"\nexit 99\n`;
      fs.writeFileSync(path.join(workRepo, 'scripts', 'ghcr-release-promotion.sh'), tamperedScript, {
        mode: 0o755,
      });
      fs.writeFileSync(path.join(workRepo, 'scripts', 'release-integrity.sh'), tamperedScript, {
        mode: 0o755,
      });
      writeVersionFixtures('0.9.1');
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v0.9.1\n');
      fs.writeFileSync(
        path.join(workRepo, 'CHANGELOG.md'),
        [
          '# Changelog',
          '',
          '## [0.9.1] - 2026-11-05',
          '',
          '- Tampered-scripts v0.9.1 target changelog entry',
          '- **Adopter Action Required:** None.',
          '',
        ].join('\n')
      );
      spawnSync('git', ['-C', workRepo, 'add', '.'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'tampered scripts v0.9.1'], { stdio: 'pipe' });
      const v091Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v0.9.1', v091Sha], { stdio: 'pipe' });

      // 3. Historical tag v0.9.2: missing CHANGELOG.md
      fs.unlinkSync(path.join(workRepo, 'CHANGELOG.md'));
      writeVersionFixtures('0.9.2');
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v0.9.2\n');
      spawnSync('git', ['-C', workRepo, 'add', '-A'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'missing changelog v0.9.2'], { stdio: 'pipe' });
      const v092Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v0.9.2', v092Sha], { stdio: 'pipe' });

      // 4. Historical tag v0.9.3: CHANGELOG.md is a Git symlink (mode 120000)
      fs.symlinkSync('version.txt', path.join(workRepo, 'CHANGELOG.md'));
      writeVersionFixtures('0.9.3');
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v0.9.3\n');
      spawnSync('git', ['-C', workRepo, 'add', '-A'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'symlinked changelog v0.9.3'], { stdio: 'pipe' });
      const v093Sha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v0.9.3', v093Sha], { stdio: 'pipe' });

      // 5. Current default branch main (v1.0.0): trusted scripts + different CHANGELOG.md
      fs.unlinkSync(path.join(workRepo, 'CHANGELOG.md'));
      for (const scriptName of [
        'verify-release-target.sh',
        'resolve-oci-provenance.sh',
        'ghcr-release-promotion.sh',
        'release-integrity.sh',
      ]) {
        const src = path.join(process.cwd(), 'scripts', scriptName);
        const dst = path.join(workRepo, 'scripts', scriptName);
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o755);
      }
      writeVersionFixtures('1.0.0');
      fs.writeFileSync(path.join(workRepo, 'version.txt'), 'v1.0.0\n');
      fs.writeFileSync(
        path.join(workRepo, 'CHANGELOG.md'),
        [
          '# Changelog',
          '',
          '## [1.0.0] - 2026-12-01',
          '',
          '- Default-branch main changelog that must NOT be used for historical tags',
          '- **Adopter Action Required:** None.',
          '',
        ].join('\n')
      );
      spawnSync('git', ['-C', workRepo, 'add', '-A'], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'commit', '-m', 'trusted main v1.0.0'], { stdio: 'pipe' });
      const mainHeadSha = spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).stdout.trim();
      spawnSync('git', ['-C', workRepo, 'tag', 'v1.0.0', mainHeadSha], { stdio: 'pipe' });
      spawnSync('git', ['-C', workRepo, 'push', 'origin', 'main', '--tags'], { stdio: 'pipe' });

      // Mock docker and gh CLIs for sboms step (extract-release-sboms)
      const indexDigest = `sha256:${'1'.repeat(64)}`;
      const amd64Digest = `sha256:${'2'.repeat(64)}`;
      const arm64Digest = `sha256:${'3'.repeat(64)}`;
      fs.writeFileSync(
        path.join(binDir, 'docker'),
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'login') process.exit(0);
if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect') {
  const target = args[args.length - 1] || '';
  const rev = process.env.MOCK_TARGET_SHA || '';
  if (args.includes('--format')) {
    process.stdout.write('${indexDigest}\\n');
    process.exit(0);
  }
  if (args.includes('--raw')) {
    if (target.endsWith('${indexDigest}')) {
      process.stdout.write(JSON.stringify({
        annotations: { 'org.opencontainers.image.revision': rev },
        manifests: [
          { platform: { os: 'linux', architecture: 'amd64' }, digest: '${amd64Digest}' },
          { platform: { os: 'linux', architecture: 'arm64' }, digest: '${arm64Digest}' },
        ],
      }));
      process.exit(0);
    }
    if (target.endsWith('${amd64Digest}') || target.endsWith('${arm64Digest}')) {
      process.stdout.write(JSON.stringify({
        annotations: { 'org.opencontainers.image.revision': rev },
      }));
      process.exit(0);
    }
  }
}
process.exit(1);
`,
        { mode: 0o755 }
      );
      fs.writeFileSync(
        path.join(binDir, 'gh'),
        `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === 'attestation' && args[1] === 'verify') {
  const predIdx = args.indexOf('--predicate-type');
  const predType = predIdx >= 0 ? args[predIdx + 1] : '';
  const rev = process.env.MOCK_TARGET_SHA || '';
  const tag = process.env.MOCK_TARGET_TAG || '';
  if (predType === 'https://slsa.dev/provenance/v1') {
    process.stdout.write(JSON.stringify([{
      verificationResult: {
        signature: {
          certificate: {
            sourceRepositoryDigest: rev,
            sourceRepositoryRef: 'refs/tags/' + tag,
          },
        },
        statement: {
          predicate: {
            buildDefinition: {
              resolvedDependencies: [{ digest: { gitCommit: rev } }],
            },
          },
        },
      },
    }]));
    process.exit(0);
  }
  if (predType === 'https://spdx.dev/Document/v2.3') {
    process.stdout.write(JSON.stringify([{
      verificationResult: {
        signature: {
          certificate: {
            sourceRepositoryRef: 'refs/tags/' + tag,
          },
        },
        statement: {
          predicate: {
            spdxVersion: 'SPDX-2.3',
            SPDXID: 'SPDXRef-DOCUMENT',
            packages: [{ name: 'wedding-website', SPDXID: 'SPDXRef-App' }],
          },
        },
      },
    }]));
    process.exit(0);
  }
}
process.exit(1);
`,
        { mode: 0o755 }
      );

      // Verify full resolve -> sboms -> bundle flow for both missing-scripts (v0.9.0) and tampered-scripts (v0.9.1) tags
      for (const { tag, sha, expectedNote } of [
        {
          tag: 'v0.9.0',
          sha: v090Sha,
          expectedNote: 'Historical v0.9.0 target changelog entry',
        },
        {
          tag: 'v0.9.1',
          sha: v091Sha,
          expectedNote: 'Tampered-scripts v0.9.1 target changelog entry',
        },
      ]) {
        activeTargetSha = sha;
        fs.writeFileSync(outFile, '');

        const resolveRes = await runBashAsync(resolveRun, {
          cwd: workRepo,
          env: {
            ...process.env,
            PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
            GITHUB_OUTPUT: outFile,
            GITHUB_API_URL: apiBaseUrl,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            REPO: 'fderuiter/wedding_website',
            REPO_OWNER: 'fderuiter',
            SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'octocat',
            EVENT_NAME: 'workflow_dispatch',
            WORKFLOW_RUN_BRANCH: '',
            WORKFLOW_RUN_SHA: '',
            INPUT_TAG_NAME: tag,
          },
        });
        expect(resolveRes.status).toBe(0);

        // Workspace HEAD must remain on default branch main (no detached checkout)
        expect(
          spawnSync('git', ['-C', workRepo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
        ).toBe(mainHeadSha);
        expect(
          spawnSync('git', ['-C', workRepo, 'symbolic-ref', '--short', 'HEAD'], {
            encoding: 'utf8',
          }).stdout.trim()
        ).toBe('main');

        const resolveOut = fs.readFileSync(outFile, 'utf8');
        expect(resolveOut).toContain(`tag_name=${tag}`);
        expect(resolveOut).toContain(`target_sha=${sha}`);
        expect(resolveOut).toContain('make_latest=false');

        // Run sboms step using default-branch scripts/ghcr-release-promotion.sh + release-integrity.sh verify-spdx
        fs.writeFileSync(outFile, '');
        const sbomsRes = await runBashAsync(sbomsRun, {
          cwd: workRepo,
          env: {
            ...process.env,
            PATH: `${binDir}${path.delimiter}${process.env.PATH ?? ''}`,
            RUNNER_TEMP: runnerTemp,
            GITHUB_OUTPUT: outFile,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'octocat',
            TAG_NAME: tag,
            RESOLVED_SHA: sha,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            REPO_OWNER: 'fderuiter',
            SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
            RELEASE_SBOM_DIR: '/tmp/release-bundle/assets',
            MOCK_TARGET_SHA: sha,
            MOCK_TARGET_TAG: tag,
          },
        });
        expect(sbomsRes.status).toBe(0);
        expect(fs.readFileSync(outFile, 'utf8')).toContain(`index_digest=${indexDigest}`);
        expect(fs.existsSync(tamperedMarker)).toBe(false);

        // Run bundle assembly step using default-branch scripts/release-integrity.sh and target-commit CHANGELOG.md
        const bundleRes = await runBashAsync(bundleRun, {
          cwd: workRepo,
          env: {
            ...process.env,
            RUNNER_TEMP: runnerTemp,
            GITHUB_OUTPUT: outFile,
            TAG_NAME: tag,
            TARGET_SHA: sha,
            INDEX_DIGEST: indexDigest,
            REPO: 'fderuiter/wedding_website',
          },
        });
        expect(bundleRes.status).toBe(0);
        expect(fs.existsSync(tamperedMarker)).toBe(false);

        const releaseNotes = fs.readFileSync('/tmp/release-bundle/release-notes.md', 'utf8');
        expect(releaseNotes).toContain(expectedNote);
        expect(releaseNotes).not.toContain('Default-branch main changelog');
        expect(releaseNotes).toContain(`\`${sha}\``);

        // Only expected bundle entries exist inside /tmp/release-bundle/ (no temporary changelog file)
        expect(fs.readdirSync('/tmp/release-bundle').sort()).toEqual(['assets', 'release-notes.md']);
        expect(
          fs.readdirSync(runnerTemp).filter((name) => name.startsWith('release-changelog.'))
        ).toEqual([]);

        // Track C tarball comes from TARGET_SHA via git archive
        const tarballPath = `/tmp/release-bundle/assets/wedding-website-${tag}.tar.gz`;
        const archivedVersion = execFileSync(
          'tar',
          ['-xOzf', tarballPath, `wedding-website-${tag.slice(1)}/version.txt`],
          { encoding: 'utf8' }
        ).trim();
        expect(archivedVersion).toBe(tag);
      }

      // Fail closed when target tag commit is missing CHANGELOG.md (v0.9.2)
      const missingRes = await runBashAsync(bundleRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          RUNNER_TEMP: runnerTemp,
          TAG_NAME: 'v0.9.2',
          TARGET_SHA: v092Sha,
          INDEX_DIGEST: indexDigest,
          REPO: 'fderuiter/wedding_website',
        },
      });
      expect(missingRes.status).not.toBe(0);
      expect(missingRes.stdout + missingRes.stderr).toContain(
        `CHANGELOG.md is missing at target commit '${v092Sha}'`
      );

      // Fail closed when target tag commit stores CHANGELOG.md as a Git symlink (120000, v0.9.3)
      const symlinkRes = await runBashAsync(bundleRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          RUNNER_TEMP: runnerTemp,
          TAG_NAME: 'v0.9.3',
          TARGET_SHA: v093Sha,
          INDEX_DIGEST: indexDigest,
          REPO: 'fderuiter/wedding_website',
        },
      });
      expect(symlinkRes.status).not.toBe(0);
      expect(symlinkRes.stdout + symlinkRes.stderr).toContain('must be a regular file blob');
      expect(symlinkRes.stdout + symlinkRes.stderr).toContain('120000');

      // Fail closed when release tag does not match package.json version at target commit
      const mismatchRes = await runBashAsync(bundleRun, {
        cwd: workRepo,
        env: {
          ...process.env,
          RUNNER_TEMP: runnerTemp,
          TAG_NAME: 'v0.9.9',
          TARGET_SHA: v090Sha,
          INDEX_DIGEST: indexDigest,
          REPO: 'fderuiter/wedding_website',
        },
      });
      expect(mismatchRes.status).not.toBe(0);
      expect(mismatchRes.stdout + mismatchRes.stderr).toContain(
        `package.json version '0.9.0' at '${v090Sha}' does not match release tag 'v0.9.9' ('0.9.9')`
      );
    } finally {
      fs.rmSync('/tmp/release-bundle', { recursive: true, force: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  it('fails closed in ci-complete when APP_OR_TESTS, DOCKER_OR_DEPS, or PAGES_VERIFY is missing, invalid, or expected-but-skipped while permitting intentional false skips', async () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const gateStep = ciJobs['ci-complete']?.steps?.find(
      (step) => step.name === 'Verify All Required CI Quality Gates Succeeded'
    );
    expect(gateStep?.run).toBeDefined();
    const gateScript = gateStep!.run!;

    const baseSuccessEnv: Record<string, string> = {
      APP_OR_TESTS: 'true',
      DOCKER_OR_DEPS: 'true',
      PAGES_VERIFY: 'true',
      IS_PULL_REQUEST: 'true',
      CHANGES_RESULT: 'success',
      DEPENDENCY_REVIEW_RESULT: 'success',
      SECRET_SCAN_RESULT: 'success',
      VERIFY_RESULT: 'success',
      DOCS_BUILD_RESULT: 'success',
      UNIT_TEST_RESULT: 'success',
      UNIT_TEST_DB_RESULT: 'success',
      NEXT_BUILD_RESULT: 'success',
      BUILD_RESULT: 'success',
      CONTAINER_ARM64_RESULT: 'success',
      STORYBOOK_BUILD_RESULT: 'success',
      STATIC_EXPORT_BUILD_RESULT: 'success',
      E2E_TEST_RESULT: 'success',
      A11Y_REPORT_RESULT: 'success',
      PAGES_VERIFY_RESULT: 'success',
    };

    const runGate = (overrides: Record<string, string | undefined>) => {
      const env: NodeJS.ProcessEnv = {
        NODE_ENV: process.env.NODE_ENV,
        PATH: process.env.PATH,
        ...baseSuccessEnv,
      };
      for (const [key, value] of Object.entries(overrides)) {
        if (value === undefined) {
          delete env[key];
        } else {
          env[key] = value;
        }
      }
      return runBashAsync(gateScript, { env });
    };

    // 1. Full run (all flags true, all jobs success) -> passes
    const fullPass = await runGate({});
    expect(fullPass.status).toBe(0);
    expect(fullPass.stdout).toContain('All required CI verification gates passed.');

    // 2. Missing APP_OR_TESTS, DOCKER_OR_DEPS, or PAGES_VERIFY -> fails closed even if conditional jobs are skipped
    const missingAppFlag = await runGate({
      APP_OR_TESTS: '',
      UNIT_TEST_RESULT: 'skipped',
      UNIT_TEST_DB_RESULT: 'skipped',
      NEXT_BUILD_RESULT: 'skipped',
      E2E_TEST_RESULT: 'skipped',
      A11Y_REPORT_RESULT: 'skipped',
    });
    expect(missingAppFlag.status).not.toBe(0);
    expect(missingAppFlag.stdout + missingAppFlag.stderr).toContain('APP_OR_TESTS=<missing>');

    const unsetDockerFlag = await runGate({
      DOCKER_OR_DEPS: undefined,
      BUILD_RESULT: 'skipped',
      CONTAINER_ARM64_RESULT: 'skipped',
    });
    expect(unsetDockerFlag.status).not.toBe(0);
    expect(unsetDockerFlag.stdout + unsetDockerFlag.stderr).toContain('DOCKER_OR_DEPS=<missing>');

    const missingPagesFlag = await runGate({
      PAGES_VERIFY: '',
      STORYBOOK_BUILD_RESULT: 'skipped',
      STATIC_EXPORT_BUILD_RESULT: 'skipped',
      PAGES_VERIFY_RESULT: 'skipped',
    });
    expect(missingPagesFlag.status).not.toBe(0);
    expect(missingPagesFlag.stdout + missingPagesFlag.stderr).toContain('PAGES_VERIFY=<missing>');

    const unsetPagesFlag = await runGate({
      PAGES_VERIFY: undefined,
      STORYBOOK_BUILD_RESULT: 'skipped',
      STATIC_EXPORT_BUILD_RESULT: 'skipped',
      PAGES_VERIFY_RESULT: 'skipped',
    });
    expect(unsetPagesFlag.status).not.toBe(0);
    expect(unsetPagesFlag.stdout + unsetPagesFlag.stderr).toContain('PAGES_VERIFY=<missing>');

    // 3. Invalid flag values -> fails closed even if conditional jobs are skipped
    for (const badValue of ['yes', '1', 'TRUE', 'false ', 'null']) {
      const invalidApp = await runGate({
        APP_OR_TESTS: badValue,
        UNIT_TEST_RESULT: 'skipped',
      });
      expect(invalidApp.status).not.toBe(0);
      expect(invalidApp.stdout + invalidApp.stderr).toContain('failed closed');

      const invalidDocker = await runGate({
        DOCKER_OR_DEPS: badValue,
        BUILD_RESULT: 'skipped',
        CONTAINER_ARM64_RESULT: 'skipped',
      });
      expect(invalidDocker.status).not.toBe(0);
      expect(invalidDocker.stdout + invalidDocker.stderr).toContain('failed closed');

      const invalidPages = await runGate({
        PAGES_VERIFY: badValue,
        STORYBOOK_BUILD_RESULT: 'skipped',
        STATIC_EXPORT_BUILD_RESULT: 'skipped',
        PAGES_VERIFY_RESULT: 'skipped',
      });
      expect(invalidPages.status).not.toBe(0);
      expect(invalidPages.stdout + invalidPages.stderr).toContain('failed closed');
    }

    // 4. Intentional false -> passes when filtered jobs are skipped, fails if a filtered job failed
    const intentionalDocsOnly = await runGate({
      APP_OR_TESTS: 'false',
      DOCKER_OR_DEPS: 'false',
      PAGES_VERIFY: 'false',
      UNIT_TEST_RESULT: 'skipped',
      UNIT_TEST_DB_RESULT: 'skipped',
      NEXT_BUILD_RESULT: 'skipped',
      STORYBOOK_BUILD_RESULT: 'skipped',
      STATIC_EXPORT_BUILD_RESULT: 'skipped',
      E2E_TEST_RESULT: 'skipped',
      A11Y_REPORT_RESULT: 'skipped',
      PAGES_VERIFY_RESULT: 'skipped',
      BUILD_RESULT: 'skipped',
      CONTAINER_ARM64_RESULT: 'skipped',
    });
    expect(intentionalDocsOnly.status).toBe(0);
    expect(intentionalDocsOnly.stdout).toContain('All required CI verification gates passed.');

    // Portal-only PR: APP_OR_TESTS=false, DOCKER_OR_DEPS=false, PAGES_VERIFY=true
    const portalOnlyPr = await runGate({
      APP_OR_TESTS: 'false',
      DOCKER_OR_DEPS: 'false',
      PAGES_VERIFY: 'true',
      UNIT_TEST_RESULT: 'skipped',
      UNIT_TEST_DB_RESULT: 'skipped',
      NEXT_BUILD_RESULT: 'skipped',
      E2E_TEST_RESULT: 'skipped',
      A11Y_REPORT_RESULT: 'skipped',
      BUILD_RESULT: 'skipped',
      CONTAINER_ARM64_RESULT: 'skipped',
      STORYBOOK_BUILD_RESULT: 'success',
      STATIC_EXPORT_BUILD_RESULT: 'success',
      PAGES_VERIFY_RESULT: 'success',
    });
    expect(portalOnlyPr.status).toBe(0);
    expect(portalOnlyPr.stdout).toContain('All required CI verification gates passed.');

    const intentionalFalseWithFailure = await runGate({
      DOCKER_OR_DEPS: 'false',
      BUILD_RESULT: 'failure',
      CONTAINER_ARM64_RESULT: 'skipped',
    });
    expect(intentionalFalseWithFailure.status).not.toBe(0);
    expect(intentionalFalseWithFailure.stdout + intentionalFalseWithFailure.stderr).toContain(
      'build (failure)'
    );

    const intentionalPagesFalseWithFailure = await runGate({
      PAGES_VERIFY: 'false',
      STORYBOOK_BUILD_RESULT: 'skipped',
      STATIC_EXPORT_BUILD_RESULT: 'skipped',
      PAGES_VERIFY_RESULT: 'failure',
    });
    expect(intentionalPagesFalseWithFailure.status).not.toBe(0);
    expect(
      intentionalPagesFalseWithFailure.stdout + intentionalPagesFalseWithFailure.stderr
    ).toContain('pages-verify (failure)');

    // 5. Expected-but-skipped (flag is true, but gated job was skipped) -> fails closed
    const expectedAppSkipped = await runGate({
      APP_OR_TESTS: 'true',
      UNIT_TEST_RESULT: 'skipped',
    });
    expect(expectedAppSkipped.status).not.toBe(0);
    expect(expectedAppSkipped.stdout + expectedAppSkipped.stderr).toContain('unit-test (skipped)');

    const expectedDockerSkipped = await runGate({
      DOCKER_OR_DEPS: 'true',
      BUILD_RESULT: 'skipped',
    });
    expect(expectedDockerSkipped.status).not.toBe(0);
    expect(expectedDockerSkipped.stdout + expectedDockerSkipped.stderr).toContain('build (skipped)');

    for (const [envKey, jobName] of [
      ['STORYBOOK_BUILD_RESULT', 'storybook-build'],
      ['STATIC_EXPORT_BUILD_RESULT', 'static-export-build'],
      ['PAGES_VERIFY_RESULT', 'pages-verify'],
    ] as const) {
      const expectedPagesSkipped = await runGate({
        APP_OR_TESTS: 'false',
        DOCKER_OR_DEPS: 'false',
        PAGES_VERIFY: 'true',
        UNIT_TEST_RESULT: 'skipped',
        UNIT_TEST_DB_RESULT: 'skipped',
        NEXT_BUILD_RESULT: 'skipped',
        E2E_TEST_RESULT: 'skipped',
        A11Y_REPORT_RESULT: 'skipped',
        BUILD_RESULT: 'skipped',
        CONTAINER_ARM64_RESULT: 'skipped',
        [envKey]: 'skipped',
      });
      expect(expectedPagesSkipped.status).not.toBe(0);
      expect(expectedPagesSkipped.stdout + expectedPagesSkipped.stderr).toContain(
        `${jobName} (skipped)`
      );
    }

    // 6. IS_PULL_REQUEST flag validation and dependency-review conditional gating
    const missingPrFlag = await runGate({
      IS_PULL_REQUEST: '',
      DEPENDENCY_REVIEW_RESULT: 'skipped',
    });
    expect(missingPrFlag.status).not.toBe(0);
    expect(missingPrFlag.stdout + missingPrFlag.stderr).toContain('IS_PULL_REQUEST=<missing>');

    const nonPrSkippedDependencyReview = await runGate({
      IS_PULL_REQUEST: 'false',
      DEPENDENCY_REVIEW_RESULT: 'skipped',
    });
    expect(nonPrSkippedDependencyReview.status).toBe(0);

    const prSkippedDependencyReview = await runGate({
      IS_PULL_REQUEST: 'true',
      DEPENDENCY_REVIEW_RESULT: 'skipped',
    });
    expect(prSkippedDependencyReview.status).not.toBe(0);
    expect(prSkippedDependencyReview.stdout + prSkippedDependencyReview.stderr).toContain(
      'dependency-review (skipped)'
    );

    const prFailedDependencyReview = await runGate({
      IS_PULL_REQUEST: 'true',
      DEPENDENCY_REVIEW_RESULT: 'failure',
    });
    expect(prFailedDependencyReview.status).not.toBe(0);
    expect(prFailedDependencyReview.stdout + prFailedDependencyReview.stderr).toContain(
      'dependency-review (failure)'
    );
  });

  it('validates deploy-provider.yml and publish-artifact.yml reusable caller contracts, schema concurrency, and OIDC/permissions across authorized callers', () => {
    const parseFull = (yaml: string) =>
      parseDocument(yaml, { version: '1.2', strict: true }).toJS() as {
        on?: {
          workflow_call?: {
            inputs?: Record<string, { required?: boolean }>;
            secrets?: Record<string, { required?: boolean }>;
            outputs?: Record<string, { value?: string }>;
          };
        };
        concurrency?: { group?: string; 'cancel-in-progress'?: boolean; queue?: string };
        permissions?: Record<string, string>;
        jobs?: Record<
          string,
          ParsedWorkflowJob & {
            uses?: string;
            with?: Record<string, unknown>;
            secrets?: Record<string, unknown> | string;
          }
        >;
      };

    const deployProviderDoc = parseFull(deployProviderWorkflow);
    const publishArtifactDoc = parseFull(publishWorkflow);
    const deployDoc = parseFull(deployWorkflow);
    const deployStageDoc = parseFull(deployStageWorkflow);
    const rollbackDoc = parseFull(rollbackWorkflow);

    // Neither reusable workflow uses the invalid concurrency.queue key that caused 0-job parse failures
    expect(deployProviderDoc.concurrency?.queue).toBeUndefined();
    expect(publishArtifactDoc.concurrency?.queue).toBeUndefined();
    expect(deployStageDoc.concurrency?.queue).toBeUndefined();
    expect(rollbackDoc.concurrency?.queue).toBeUndefined();

    // Top-level least-privilege read-only permissions on both reusable workflows
    expect(deployProviderDoc.permissions).toEqual({ contents: 'read' });
    expect(publishArtifactDoc.permissions).toEqual({ contents: 'read' });

    // Verify OIDC / attestation / package / deployment job permissions inside both reusable workflows
    expect(publishArtifactDoc.jobs?.publish?.permissions).toEqual({
      contents: 'read',
      packages: 'write',
      'id-token': 'write',
      attestations: 'write',
    });
    expect(deployProviderDoc.jobs?.deploy?.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      packages: 'read',
      attestations: 'read',
      deployments: 'write',
      'id-token': 'write',
    });

    const permRank: Record<string, number> = { none: 0, read: 1, write: 2 };

    const verifyCallerContract = (
      callerRaw: string,
      callerDoc: ReturnType<typeof parseFull>,
      callerJobId: string,
      expectedUses: string,
      calleeDoc: ReturnType<typeof parseFull>
    ) => {
      const callerJob = callerDoc.jobs?.[callerJobId];
      expect(callerJob?.uses).toBe(expectedUses);

      const wc = calleeDoc.on?.workflow_call;
      const declaredInputs = wc?.inputs ?? {};
      const declaredSecrets = wc?.secrets ?? {};
      const declaredOutputs = Object.keys(wc?.outputs ?? {});

      // All passed inputs/secrets must be declared on workflow_call, and all required inputs provided
      const passedInputs = callerJob?.with ?? {};
      for (const key of Object.keys(passedInputs)) {
        expect(declaredInputs).toHaveProperty(key);
      }
      for (const [key, spec] of Object.entries(declaredInputs)) {
        if (spec?.required) {
          expect(passedInputs).toHaveProperty(key);
        }
      }

      if (callerJob?.secrets && typeof callerJob.secrets === 'object') {
        for (const key of Object.keys(callerJob.secrets)) {
          expect(declaredSecrets).toHaveProperty(key);
        }
      }

      // All referenced needs.<callerJobId>.outputs.<name> must be declared on workflow_call.outputs
      const outputRefPattern = new RegExp(`needs\\.${callerJobId}\\.outputs\\.([a-zA-Z0-9_-]+)`, 'g');
      let match: RegExpExecArray | null;
      while ((match = outputRefPattern.exec(callerRaw)) !== null) {
        expect(declaredOutputs).toContain(match[1]);
      }

      // Caller job permissions must cover every callee job's required permissions (including OIDC)
      const callerPerms = callerJob?.permissions ?? callerDoc.permissions ?? {};
      for (const calleeJob of Object.values(calleeDoc.jobs ?? {})) {
        const calleePerms = calleeJob.permissions ?? calleeDoc.permissions ?? {};
        for (const [scope, level] of Object.entries(calleePerms)) {
          const callerLevel = callerPerms[scope] ?? 'none';
          expect(permRank[callerLevel] ?? 0).toBeGreaterThanOrEqual(permRank[level] ?? 0);
        }
      }
    };

    verifyCallerContract(
      deployWorkflow,
      deployDoc,
      'publish-artifact',
      './.github/workflows/publish-artifact.yml',
      publishArtifactDoc
    );
    verifyCallerContract(
      deployStageWorkflow,
      deployStageDoc,
      'deploy-provider',
      './.github/workflows/deploy-provider.yml',
      deployProviderDoc
    );
    verifyCallerContract(
      rollbackWorkflow,
      rollbackDoc,
      'redeploy',
      './.github/workflows/deploy-provider.yml',
      deployProviderDoc
    );
  });

  it('wires Classify Changed Paths in ci.yml to scripts/classify-ci-changes.mjs and classifies all 19 container inputs, docs-only paths, label overrides, and fail-closed fallbacks', async () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const filterStep = ciJobs.changes?.steps?.find(
      (step) => step.name === 'Classify Changed Paths'
    );
    expect(filterStep?.id).toBe('filter');
    expect(filterStep?.run?.trim()).toBe('node scripts/classify-ci-changes.mjs');
    expect(ciJobs.changes?.outputs?.pages_verify).toBe('${{ steps.filter.outputs.pages_verify }}');
    expect(ciJobs.build?.if).toContain("needs.changes.outputs.docker_or_deps == 'true'");
    expect(ciJobs['container-arm64']?.if).toContain("needs.changes.outputs.docker_or_deps == 'true'");
    expect(ciJobs['storybook-build']?.if).toBe("needs.changes.outputs.pages_verify == 'true'");
    expect(ciJobs['static-export-build']?.if).toBe("needs.changes.outputs.pages_verify == 'true'");
    expect(ciJobs['pages-verify']?.if).toBe("needs.changes.outputs.pages_verify == 'true'");

    const tempRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-classify-step-'));
    const outputFile = path.join(tempRepo, 'github_output.txt');
    try {
      fs.mkdirSync(path.join(tempRepo, 'scripts'), { recursive: true });
      fs.copyFileSync(
        path.join(process.cwd(), 'scripts', 'classify-ci-changes.mjs'),
        path.join(tempRepo, 'scripts', 'classify-ci-changes.mjs')
      );

      const git = (args: string[]) => {
        const res = spawnSync('git', args, { cwd: tempRepo, encoding: 'utf8' });
        if (res.status !== 0) {
          throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
        }
      };

      const runFilterStep = async (eventName: string, hasContainerLabel: string) => {
        fs.writeFileSync(outputFile, '');
        const res = await runBashAsync(filterStep!.run!, {
          cwd: tempRepo,
          env: {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH,
            EVENT_NAME: eventName,
            HAS_CONTAINER_LABEL: hasContainerLabel,
            GITHUB_OUTPUT: outputFile,
          },
        });
        expect(res.status).toBe(0);
        return Object.fromEntries(
          fs
            .readFileSync(outputFile, 'utf8')
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => line.split('='))
        );
      };

      git(['init']);
      git(['config', 'user.email', 'ci@example.com']);
      git(['config', 'user.name', 'CI Test']);
      fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Base\n');
      git(['add', 'README.md']);
      git(['commit', '-m', 'Initial commit']);

      // 1. Missing HEAD^1 fails closed to full matrix
      expect(await runFilterStep('pull_request', 'false')).toEqual({
        docs_only: 'false',
        app_or_tests: 'true',
        docker_or_deps: 'true',
        pages_verify: 'true',
      });

      // 2. Empty diff fails closed to full matrix
      git(['commit', '--allow-empty', '-m', 'Empty commit']);
      expect(await runFilterStep('pull_request', 'false')).toEqual({
        docs_only: 'false',
        app_or_tests: 'true',
        docker_or_deps: 'true',
        pages_verify: 'true',
      });

      // 3. Docs-only commit skips app, pages, and container jobs, unless ci:container label or non-PR event
      fs.writeFileSync(path.join(tempRepo, 'README.md'), '# Docs update\n');
      git(['add', 'README.md']);
      git(['commit', '-m', 'Docs update']);
      expect(await runFilterStep('pull_request', 'false')).toEqual({
        docs_only: 'true',
        app_or_tests: 'false',
        docker_or_deps: 'false',
        pages_verify: 'false',
      });
      expect(await runFilterStep('pull_request', 'true')).toEqual({
        docs_only: 'false',
        app_or_tests: 'true',
        docker_or_deps: 'true',
        pages_verify: 'true',
      });
      expect(await runFilterStep('push', 'false')).toEqual({
        docs_only: 'false',
        app_or_tests: 'true',
        docker_or_deps: 'true',
        pages_verify: 'true',
      });

      // 3b. Portal and docs/assets commits enable pages_verify=true while keeping app_or_tests=false and docker_or_deps=false
      for (const pagesPath of ['docs-portal/.vitepress/config.mts', 'docs/assets/social-preview.png']) {
        const absPagesPath = path.join(tempRepo, pagesPath);
        fs.mkdirSync(path.dirname(absPagesPath), { recursive: true });
        fs.writeFileSync(absPagesPath, `# touched ${pagesPath}\n`);
        git(['add', pagesPath]);
        git(['commit', '-m', `Touch ${pagesPath}`]);
        expect(await runFilterStep('pull_request', 'false')).toEqual({
          docs_only: 'true',
          app_or_tests: 'false',
          docker_or_deps: 'false',
          pages_verify: 'true',
        });
      }

      // 4. All 19 container inputs + classifier itself trigger docker_or_deps=true
      const containerInputs = [
        'Dockerfile',
        'docker/prisma-cli/package.json',
        'package.json',
        'package-lock.json',
        '.npmrc',
        'prisma/schema.prisma',
        'docker-entrypoint.sh',
        '.dockerignore',
        '.env.ci',
        'docker-compose.yml',
        'docker-compose.ci.yml',
        'docker-compose.rollout.yml',
        'prisma.config.ts',
        'scripts/generate-password-hash.mjs',
        'scripts/test-container.mjs',
        'scripts/smoke-runner.mjs',
        'scripts/persist-buildkit-mounts.sh',
        'src/lib/patch-standalone-server.js',
        'src/lib/postgres-url.js',
        'scripts/classify-ci-changes.mjs',
      ];
      for (const relPath of containerInputs) {
        const absPath = path.join(tempRepo, relPath);
        fs.mkdirSync(path.dirname(absPath), { recursive: true });
        if (relPath === 'scripts/classify-ci-changes.mjs') {
          fs.appendFileSync(absPath, '\n// touch\n');
        } else {
          fs.writeFileSync(absPath, `# touched ${relPath}\n`);
        }
        git(['add', relPath]);
        git(['commit', '-m', `Touch ${relPath}`]);
        expect(await runFilterStep('pull_request', 'false')).toEqual({
          docs_only: 'false',
          app_or_tests: 'true',
          docker_or_deps: 'true',
          pages_verify: 'true',
        });
      }
    } finally {
      fs.rmSync(tempRepo, { recursive: true, force: true });
    }
  });

  it('audits live GitHub Release and anonymous multi-platform GHCR parity via scripts/verify-ghcr-release-parity.sh on schedule and workflow_dispatch only', async () => {
    const readmeMaintenanceWorkflow = readWorkflow('readme-maintenance.yml');
    const readmeJobs = parseWorkflowJobs(readmeMaintenanceWorkflow);
    const checkRepoMetadataJob = readmeJobs['check-repo-metadata'];
    expect(checkRepoMetadataJob).toBeDefined();
    expect(checkRepoMetadataJob?.permissions).toEqual({ contents: 'read' });
    expect(
      checkRepoMetadataJob?.steps?.some((step) =>
        step.run?.includes('./scripts/verify-ghcr-release-parity.sh')
      )
    ).toBe(false);

    const checkGhcrReleaseParityJob = readmeJobs['check-ghcr-release-parity'];
    expect(checkGhcrReleaseParityJob).toBeDefined();
    expect(checkGhcrReleaseParityJob?.needs).toBeUndefined();
    expect(checkGhcrReleaseParityJob?.permissions).toEqual({ contents: 'read' });
    expect(checkGhcrReleaseParityJob?.if).toContain("github.event_name == 'schedule'");
    expect(checkGhcrReleaseParityJob?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(checkGhcrReleaseParityJob?.if).not.toContain('pull_request');
    expect(checkGhcrReleaseParityJob?.if).not.toContain("'push'");

    const parityStep = checkGhcrReleaseParityJob?.steps?.find((step) =>
      step.run?.includes('./scripts/verify-ghcr-release-parity.sh')
    );
    expect(parityStep).toBeDefined();
    expect(ciWorkflow).not.toContain('verify-ghcr-release-parity.sh');

    const parityScriptPath = path.join(process.cwd(), 'scripts', 'verify-ghcr-release-parity.sh');
    expect(fs.existsSync(parityScriptPath)).toBe(true);
    expect((fs.statSync(parityScriptPath).mode & 0o111) !== 0).toBe(true);

    interface MockReleaseAsset {
      name: string;
      url?: string;
      browser_download_url?: string;
    }

    interface MockRelease {
      tag_name: string;
      draft?: boolean;
      prerelease?: boolean;
      assets?: MockReleaseAsset[];
    }

    interface MockManifestResponse {
      status: number;
      body: Record<string, unknown>;
      digest?: string;
      digestHeaderName?: string;
    }

    const versionDigest = `sha256:${'a'.repeat(64)}`;
    const driftedDigest = `sha256:${'b'.repeat(64)}`;
    const pinnedDigest = `sha256:${'5'.repeat(64)}`;

    const renderPinnedOverlay = (digest: string) =>
      [
        'services:',
        '  migration:',
        `    image: ghcr.io/fderuiter/wedding_website@${digest}`,
        '    pull_policy: always',
        '  app:',
        '    build: !reset null',
        `    image: ghcr.io/fderuiter/wedding_website@${digest}`,
        '    pull_policy: always',
        '',
      ].join('\n');

    let latestReleaseResponse: { status: number; body: MockRelease | Record<string, unknown> } = {
      status: 404,
      body: { message: 'Not Found' },
    };
    let releasesArrayResponse: { status: number; body: MockRelease[] } = {
      status: 200,
      body: [],
    };
    let releaseOverlayResponse: { status: number; body: string } = {
      status: 200,
      body: renderPinnedOverlay(versionDigest),
    };
    let lastAssetRequestHeaders: http.IncomingHttpHeaders = {};
    let tokenResponse: { status: number; body: Record<string, unknown> } = {
      status: 200,
      body: { token: 'anon-test-token' },
    };
    let manifestResponses: Record<string, MockManifestResponse> = {};

    const multiPlatformIndex = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [
        {
          mediaType: 'application/vnd.oci.image.manifest.v1+json',
          digest: `sha256:${'1'.repeat(64)}`,
          size: 1024,
          platform: { os: 'linux', architecture: 'amd64' },
        },
        {
          mediaType: 'application/vnd.oci.image.manifest.v1+json',
          digest: `sha256:${'2'.repeat(64)}`,
          size: 1024,
          platform: { os: 'linux', architecture: 'arm64' },
        },
      ],
    };

    const singleArchIndex = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [
        {
          mediaType: 'application/vnd.oci.image.manifest.v1+json',
          digest: `sha256:${'1'.repeat(64)}`,
          size: 1024,
          platform: { os: 'linux', architecture: 'amd64' },
        },
      ],
    };

    const mockServer = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');

      if (reqUrl.pathname === '/repos/fderuiter/wedding_website/releases/latest') {
        res.writeHead(latestReleaseResponse.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(latestReleaseResponse.body));
        return;
      }

      if (reqUrl.pathname === '/repos/fderuiter/wedding_website/releases') {
        res.writeHead(releasesArrayResponse.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(releasesArrayResponse.body));
        return;
      }

      if (
        reqUrl.pathname === '/releases/download/v2.1.0/docker-compose.ghcr.yml' ||
        reqUrl.pathname === '/repos/fderuiter/wedding_website/releases/assets/1'
      ) {
        lastAssetRequestHeaders = { ...req.headers };
        res.writeHead(releaseOverlayResponse.status, {
          'Content-Type': 'application/octet-stream',
        });
        res.end(releaseOverlayResponse.body);
        return;
      }

      if (reqUrl.pathname === '/token') {
        if (reqUrl.searchParams.get('scope') !== 'repository:fderuiter/wedding_website:pull') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unexpected scope' }));
          return;
        }
        res.writeHead(tokenResponse.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(tokenResponse.body));
        return;
      }

      const manifestMatch = reqUrl.pathname.match(
        /^\/v2\/fderuiter\/wedding_website\/manifests\/(.+)$/
      );
      if (manifestMatch) {
        if (req.headers.authorization !== 'Bearer anon-test-token') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ errors: [{ code: 'UNAUTHORIZED' }] }));
          return;
        }
        const tag = manifestMatch[1];
        const mockResp = manifestResponses[tag] ?? {
          status: 404,
          body: { errors: [{ code: 'MANIFEST_UNKNOWN' }] },
        };
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (mockResp.digest !== undefined) {
          headers[mockResp.digestHeaderName ?? 'Docker-Content-Digest'] = mockResp.digest;
        }
        res.writeHead(mockResp.status, headers);
        res.end(JSON.stringify(mockResp.body));
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const address = mockServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const validComposeAsset: MockReleaseAsset = {
      name: 'docker-compose.ghcr.yml',
      url: `${baseUrl}/repos/fderuiter/wedding_website/releases/assets/1`,
      browser_download_url: `${baseUrl}/releases/download/v2.1.0/docker-compose.ghcr.yml`,
    };

    const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghcr-parity-fixture-'));
    try {
      fs.writeFileSync(
        path.join(fixtureDir, 'package.json'),
        `${JSON.stringify({ name: 'wedding_website', version: '2.1.0' }, null, 2)}\n`,
        'utf8'
      );
      fs.copyFileSync(
        path.join(process.cwd(), 'docker-compose.ghcr.yml'),
        path.join(fixtureDir, 'docker-compose.ghcr.yml')
      );

      const runParity = (extraEnv: Record<string, string> = {}) =>
        runBashAsync(`"${parityScriptPath}"`, {
          cwd: process.cwd(),
          env: {
            NODE_ENV: process.env.NODE_ENV,
            PATH: process.env.PATH,
            PARITY_REPO_ROOT: fixtureDir,
            GITHUB_API_URL: baseUrl,
            GHCR_TOKEN_BASE_URL: baseUrl,
            GHCR_REGISTRY_BASE_URL: baseUrl,
            ...extraEnv,
          },
        });

      // 0. HTTP 404 on /releases/latest fails closed as missing stable release
      latestReleaseResponse = {
        status: 404,
        body: { message: 'Not Found' },
      };
      const notFoundReleaseResult = await runParity();
      expect(notFoundReleaseResult.status).not.toBe(0);
      expect(notFoundReleaseResult.stderr).toContain(
        "No published stable GitHub Release found for 'fderuiter/wedding_website'"
      );
      expect(notFoundReleaseResult.stderr).toContain('HTTP 404');

      // 1. Missing release tag (latest release lags at v0.3.0.2)
      latestReleaseResponse = {
        status: 200,
        body: { tag_name: 'v0.3.0.2', draft: false, prerelease: false, assets: [] },
      };
      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex, digest: versionDigest },
        latest: { status: 200, body: multiPlatformIndex, digest: versionDigest },
      };
      const staleReleaseResult = await runParity();
      expect(staleReleaseResult.status).not.toBe(0);
      expect(staleReleaseResult.stderr).toContain("is 'v0.3.0.2', expected 'v2.1.0'");

      // 2. Release tag v2.1.0 exists, but docker-compose.ghcr.yml asset is missing
      latestReleaseResponse = {
        status: 200,
        body: {
          tag_name: 'v2.1.0',
          draft: false,
          prerelease: false,
          assets: [{ name: 'SHA256SUMS' }],
        },
      };
      const missingAssetResult = await runParity();
      expect(missingAssetResult.status).not.toBe(0);
      expect(missingAssetResult.stderr).toContain(
        "missing the required 'docker-compose.ghcr.yml' release asset"
      );

      // 3. Release OK, but :v2.1.0 manifest returns HTTP 404
      latestReleaseResponse = {
        status: 200,
        body: {
          tag_name: 'v2.1.0',
          draft: false,
          prerelease: false,
          assets: [validComposeAsset],
        },
      };
      manifestResponses = {
        'v2.1.0': { status: 404, body: { errors: [{ code: 'MANIFEST_UNKNOWN' }] } },
        latest: { status: 200, body: multiPlatformIndex, digest: versionDigest },
      };
      const missingVersionManifest = await runParity();
      expect(missingVersionManifest.status).not.toBe(0);
      expect(missingVersionManifest.stderr).toContain(
        "ghcr.io/fderuiter/wedding_website:v2.1.0' returned HTTP 404"
      );

      // 4. Release OK and :v2.1.0 OK, but :latest manifest returns HTTP 404
      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex, digest: versionDigest },
        latest: { status: 404, body: { errors: [{ code: 'MANIFEST_UNKNOWN' }] } },
      };
      const missingLatestManifest = await runParity();
      expect(missingLatestManifest.status).not.toBe(0);
      expect(missingLatestManifest.stderr).toContain(
        "ghcr.io/fderuiter/wedding_website:latest' returned HTTP 404"
      );

      // 5. Single-arch manifest index fails multi-platform requirement
      manifestResponses = {
        'v2.1.0': { status: 200, body: singleArchIndex, digest: versionDigest },
        latest: { status: 200, body: multiPlatformIndex, digest: versionDigest },
      };
      const singleArchResult = await runParity();
      expect(singleArchResult.status).not.toBe(0);
      expect(singleArchResult.stderr).toContain(
        'not a valid linux/amd64 + linux/arm64 multi-platform OCI index'
      );

      // 5b. Missing Docker-Content-Digest header fails closed
      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex },
        latest: { status: 200, body: multiPlatformIndex, digest: versionDigest },
      };
      const missingDigestHeaderResult = await runParity();
      expect(missingDigestHeaderResult.status).not.toBe(0);
      expect(missingDigestHeaderResult.stderr).toContain('missing a valid Docker-Content-Digest header');

      // 5c. Mismatched :v2.1.0 and :latest manifest digests fail closed
      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex, digest: versionDigest },
        latest: { status: 200, body: multiPlatformIndex, digest: driftedDigest },
      };
      const mismatchedDigestResult = await runParity();
      expect(mismatchedDigestResult.status).not.toBe(0);
      expect(mismatchedDigestResult.stderr).toContain('GHCR manifest digest mismatch');
      expect(mismatchedDigestResult.stderr).toContain(versionDigest);
      expect(mismatchedDigestResult.stderr).toContain(driftedDigest);

      // 5d. Release overlay containing mutable :latest fails closed
      manifestResponses = {
        'v2.1.0': {
          status: 200,
          body: multiPlatformIndex,
          digest: versionDigest,
          digestHeaderName: 'docker-content-digest',
        },
        latest: { status: 200, body: multiPlatformIndex, digest: versionDigest },
      };
      releaseOverlayResponse = {
        status: 200,
        body: [
          'services:',
          '  migration:',
          '    image: ghcr.io/fderuiter/wedding_website:latest',
          '  app:',
          '    image: ghcr.io/fderuiter/wedding_website:latest',
          '',
        ].join('\n'),
      };
      const mutableOverlayResult = await runParity();
      expect(mutableOverlayResult.status).not.toBe(0);
      expect(mutableOverlayResult.stderr).toContain("contains mutable ':latest' reference");

      // 5e. Release overlay containing unexpanded ${ template syntax fails closed
      releaseOverlayResponse = {
        status: 200,
        body: fs.readFileSync(path.join(process.cwd(), 'docker-compose.ghcr.yml'), 'utf8'),
      };
      const templateOverlayResult = await runParity();
      expect(templateOverlayResult.status).not.toBe(0);
      expect(templateOverlayResult.stderr).toContain("contains unexpanded '${' template expression");

      // 5f. Release overlay pinned to wrong digest fails closed
      releaseOverlayResponse = {
        status: 200,
        body: renderPinnedOverlay(driftedDigest),
      };
      const wrongDigestOverlayResult = await runParity();
      expect(wrongDigestOverlayResult.status).not.toBe(0);
      expect(wrongDigestOverlayResult.stderr).toContain(
        `must pin both migration and app to 'ghcr.io/fderuiter/wedding_website@${versionDigest}'`
      );

      // 6. Valid latest release with digest-pinned docker-compose.ghcr.yml and matching :v2.1.0 + :latest digests passes
      tokenResponse = { status: 200, body: { token: 'anon-test-token' } };
      releaseOverlayResponse = {
        status: 200,
        body: renderPinnedOverlay(versionDigest),
      };
      lastAssetRequestHeaders = {};
      const validResult = await runParity();
      expect(validResult.status).toBe(0);
      expect(lastAssetRequestHeaders.authorization).toBeUndefined();
      expect(validResult.stdout).toContain('Verified GitHub Release v2.1.0');
      expect(validResult.stdout).toContain(
        'Verified anonymous pullability for ghcr.io/fderuiter/wedding_website:v2.1.0'
      );
      expect(validResult.stdout).toContain(
        'Verified anonymous pullability for ghcr.io/fderuiter/wedding_website:latest'
      );
      expect(validResult.stdout).toContain(
        `Verified release asset docker-compose.ghcr.yml pins migration and app to ghcr.io/fderuiter/wedding_website@${versionDigest}.`
      );
      expect(validResult.stdout).toContain(
        'GHCR and GitHub Release parity verified for fderuiter/wedding_website (v2.1.0 and latest).'
      );

      // 6b. GITHUB_RELEASES_API_URL array fallback filters drafts/prereleases and uses API asset URL with GH_TOKEN
      releasesArrayResponse = {
        status: 200,
        body: [
          { tag_name: 'v2.2.0-rc.1', draft: false, prerelease: true, assets: [] },
          { tag_name: 'v2.2.0', draft: true, prerelease: false, assets: [] },
          {
            tag_name: 'v2.1.0',
            draft: false,
            prerelease: false,
            assets: [validComposeAsset],
          },
        ],
      };
      lastAssetRequestHeaders = {};
      const arrayFallbackResult = await runParity({
        GITHUB_RELEASES_API_URL: `${baseUrl}/repos/fderuiter/wedding_website/releases`,
        GH_TOKEN: 'test-gh-token',
      });
      expect(arrayFallbackResult.status).toBe(0);
      expect(lastAssetRequestHeaders.authorization).toBe('Bearer test-gh-token');
      expect(lastAssetRequestHeaders.accept).toBe('application/octet-stream');
      expect(arrayFallbackResult.stdout).toContain('Verified GitHub Release v2.1.0');

      // 7. Digest-pinned local overlay passes when its pinned digest matches :v2.1.0 digest, and fails when drifted
      fs.writeFileSync(
        path.join(fixtureDir, 'docker-compose.ghcr.yml'),
        renderPinnedOverlay(pinnedDigest),
        'utf8'
      );
      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex, digest: versionDigest },
        [pinnedDigest]: { status: 200, body: multiPlatformIndex, digest: pinnedDigest },
      };
      const localPinMismatchResult = await runParity();
      expect(localPinMismatchResult.status).not.toBe(0);
      expect(localPinMismatchResult.stderr).toContain(
        `pinned digest '${pinnedDigest}' does not match 'v2.1.0' manifest digest '${versionDigest}'`
      );

      manifestResponses = {
        'v2.1.0': { status: 200, body: multiPlatformIndex, digest: pinnedDigest },
        [pinnedDigest]: { status: 200, body: multiPlatformIndex, digest: pinnedDigest },
      };
      releaseOverlayResponse = {
        status: 200,
        body: renderPinnedOverlay(pinnedDigest),
      };
      const digestPinnedResult = await runParity();
      expect(digestPinnedResult.status).toBe(0);
      expect(digestPinnedResult.stdout).toContain(
        `Verified anonymous pullability for ghcr.io/fderuiter/wedding_website@${pinnedDigest}`
      );

      // 8. Mismatched migration/app image references fail parity verification
      fs.writeFileSync(
        path.join(fixtureDir, 'docker-compose.ghcr.yml'),
        [
          'services:',
          '  migration:',
          `    image: ghcr.io/fderuiter/wedding_website@${pinnedDigest}`,
          '    pull_policy: always',
          '  app:',
          '    build: !reset null',
          '    image: ghcr.io/fderuiter/wedding_website${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}',
          '    pull_policy: always',
          '',
        ].join('\n'),
        'utf8'
      );
      const mismatchedResult = await runParity();
      expect(mismatchedResult.status).not.toBe(0);
      expect(mismatchedResult.stderr).toContain('services disagree on GHCR image reference');
    } finally {
      fs.rmSync(fixtureDir, { recursive: true, force: true });
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });

  it('evaluates ci.yml workflow-graph status propagation across transitive needs for push to main, pull_request, and merge_group without transitive skips on main release jobs', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);

    type JobResult = 'success' | 'failure' | 'cancelled' | 'skipped';

    interface GraphSimContext {
      eventName: 'push' | 'pull_request' | 'merge_group';
      ref: string;
      repository: string;
      prHeadRepoFullName?: string;
      cancelled?: boolean;
      jobOutputs?: Record<string, Record<string, string>>;
      resultOverrides?: Partial<Record<string, JobResult>>;
    }

    const normalizeNeeds = (needs?: string | string[]): string[] => {
      if (!needs) {
        return [];
      }
      return Array.isArray(needs) ? needs : [needs];
    };

    const getTransitiveAncestors = (jobId: string): string[] => {
      const visited = new Set<string>();
      const queue = [...normalizeNeeds(ciJobs[jobId]?.needs)];
      while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current)) {
          continue;
        }
        visited.add(current);
        for (const parent of normalizeNeeds(ciJobs[current]?.needs)) {
          if (!visited.has(parent)) {
            queue.push(parent);
          }
        }
      }
      return [...visited];
    };

    const resolveOperand = (
      raw: string,
      ctx: GraphSimContext,
      results: Record<string, JobResult>
    ): string => {
      const trimmed = raw.trim();
      if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1);
      }
      if (trimmed === 'github.event_name') {
        return ctx.eventName;
      }
      if (trimmed === 'github.ref') {
        return ctx.ref;
      }
      if (trimmed === 'github.repository') {
        return ctx.repository;
      }
      if (trimmed === 'github.event.pull_request.head.repo.full_name') {
        return ctx.prHeadRepoFullName ?? '';
      }
      const resultMatch = trimmed.match(/^needs\.([a-z0-9_-]+)\.result$/);
      if (resultMatch) {
        return results[resultMatch[1]] ?? '';
      }
      const outputMatch = trimmed.match(/^needs\.([a-z0-9_-]+)\.outputs\.([a-z0-9_-]+)$/);
      if (outputMatch) {
        return ctx.jobOutputs?.[outputMatch[1]]?.[outputMatch[2]] ?? '';
      }
      throw new Error(`Unsupported GitHub Actions operand in ci.yml if expression: ${trimmed}`);
    };

    const evaluateJobRunnable = (
      jobId: string,
      ctx: GraphSimContext,
      results: Record<string, JobResult>
    ): boolean => {
      const job = ciJobs[jobId];
      if (!job) {
        throw new Error(`Unknown job in ci.yml: ${jobId}`);
      }
      const expr = job.if?.trim();
      const ancestors = getTransitiveAncestors(jobId);
      const implicitSuccess =
        !ctx.cancelled && ancestors.every((ancestor) => results[ancestor] === 'success');

      if (!expr) {
        return implicitSuccess;
      }

      const hasExplicitStatusFn = /\b(?:always|success|failure|cancelled)\s*\(\s*\)/.test(expr);
      if (!hasExplicitStatusFn && !implicitSuccess) {
        return false;
      }

      const clauses = expr.split('&&').map((part) => part.trim());
      for (const clause of clauses) {
        if (clause === 'always()') {
          continue;
        }
        if (clause === 'success()') {
          if (!implicitSuccess) {
            return false;
          }
          continue;
        }
        if (clause === '!cancelled()') {
          if (ctx.cancelled) {
            return false;
          }
          continue;
        }
        if (clause === 'cancelled()') {
          if (!ctx.cancelled) {
            return false;
          }
          continue;
        }
        const eqMatch = clause.match(/^(.+?)\s*(==|!=)\s*(.+)$/);
        if (eqMatch) {
          const left = resolveOperand(eqMatch[1], ctx, results);
          const operator = eqMatch[2];
          const right = resolveOperand(eqMatch[3], ctx, results);
          const passed = operator === '==' ? left === right : left !== right;
          if (!passed) {
            return false;
          }
          continue;
        }
        throw new Error(`Unsupported GitHub Actions clause in ci.yml (${jobId}): ${clause}`);
      }
      return true;
    };

    const simulateWorkflow = (ctx: GraphSimContext): Record<string, JobResult> => {
      const results: Record<string, JobResult> = {};
      const remaining = new Set(Object.keys(ciJobs));

      while (remaining.size > 0) {
        let progressed = false;
        for (const jobId of [...remaining]) {
          const directNeeds = normalizeNeeds(ciJobs[jobId]?.needs);
          if (!directNeeds.every((dep) => dep in results)) {
            continue;
          }
          const runnable = evaluateJobRunnable(jobId, ctx, results);
          if (!runnable) {
            results[jobId] = 'skipped';
          } else {
            results[jobId] = ctx.resultOverrides?.[jobId] ?? 'success';
          }
          remaining.delete(jobId);
          progressed = true;
        }
        if (!progressed) {
          throw new Error(`Cycle or unresolved needs detected: ${[...remaining].join(', ')}`);
        }
      }

      return results;
    };

    const allFlagsTrueOutputs = {
      changes: {
        app_or_tests: 'true',
        docker_or_deps: 'true',
        pages_verify: 'true',
      },
      'prepare-docs': {
        is_latest: 'true',
      },
    };

    // 1. push to main: dependency-review skips, ci-complete succeeds, and all post-CI main jobs run
    const mainPushResults = simulateWorkflow({
      eventName: 'push',
      ref: 'refs/heads/main',
      repository: 'fderuiter/wedding_website',
      jobOutputs: allFlagsTrueOutputs,
    });
    expect(mainPushResults['dependency-review']).toBe('skipped');
    expect(mainPushResults['ci-complete']).toBe('success');
    expect(mainPushResults['attest-bundles']).toBe('success');
    expect(mainPushResults['prepare-docs']).toBe('success');
    expect(mainPushResults['deploy-docs']).toBe('success');

    // Stale main commit (is_latest == 'false'): attest-bundles and prepare-docs run, deploy-docs skips
    const staleMainPushResults = simulateWorkflow({
      eventName: 'push',
      ref: 'refs/heads/main',
      repository: 'fderuiter/wedding_website',
      jobOutputs: {
        ...allFlagsTrueOutputs,
        'prepare-docs': { is_latest: 'false' },
      },
    });
    expect(staleMainPushResults['attest-bundles']).toBe('success');
    expect(staleMainPushResults['prepare-docs']).toBe('success');
    expect(staleMainPushResults['deploy-docs']).toBe('skipped');

    // 2. pull_request: dependency-review and ci-complete run; post-CI main release jobs stay skipped
    const prResults = simulateWorkflow({
      eventName: 'pull_request',
      ref: 'refs/pull/42/merge',
      repository: 'fderuiter/wedding_website',
      prHeadRepoFullName: 'fderuiter/wedding_website',
      jobOutputs: allFlagsTrueOutputs,
    });
    expect(prResults['dependency-review']).toBe('success');
    expect(prResults['ci-complete']).toBe('success');
    expect(prResults['attest-bundles']).toBe('skipped');
    expect(prResults['prepare-docs']).toBe('skipped');
    expect(prResults['deploy-docs']).toBe('skipped');

    // 3. merge_group: dependency-review skips cleanly, ci-complete runs, post-CI main jobs stay skipped
    const mergeGroupResults = simulateWorkflow({
      eventName: 'merge_group',
      ref: 'refs/heads/gh-readonly-queue/main/pr-42-abcdef',
      repository: 'fderuiter/wedding_website',
      jobOutputs: allFlagsTrueOutputs,
    });
    expect(mergeGroupResults['dependency-review']).toBe('skipped');
    expect(mergeGroupResults['ci-complete']).toBe('success');
    expect(mergeGroupResults['attest-bundles']).toBe('skipped');
    expect(mergeGroupResults['prepare-docs']).toBe('skipped');
    expect(mergeGroupResults['deploy-docs']).toBe('skipped');

    // 4. Fail-closed: if any direct dependency of attest-bundles, prepare-docs, or deploy-docs fails or is cancelled, the downstream job skips
    for (const targetJob of ['attest-bundles', 'prepare-docs', 'deploy-docs'] as const) {
      const directDeps = normalizeNeeds(ciJobs[targetJob]?.needs);
      expect(directDeps.length).toBeGreaterThan(0);

      for (const dep of directDeps) {
        for (const nonSuccessResult of ['failure', 'cancelled'] as const) {
          const simulated = simulateWorkflow({
            eventName: 'push',
            ref: 'refs/heads/main',
            repository: 'fderuiter/wedding_website',
            jobOutputs: allFlagsTrueOutputs,
            resultOverrides: { [dep]: nonSuccessResult },
          });
          expect({
            targetJob,
            dep,
            nonSuccessResult,
            actual: simulated[targetJob],
          }).toEqual({
            targetJob,
            dep,
            nonSuccessResult,
            actual: 'skipped',
          });
        }
      }
    }

    // 5. Cancelled workflow run skips all post-CI main release jobs
    const cancelledResults = simulateWorkflow({
      eventName: 'push',
      ref: 'refs/heads/main',
      repository: 'fderuiter/wedding_website',
      cancelled: true,
      jobOutputs: allFlagsTrueOutputs,
    });
    expect(cancelledResults['attest-bundles']).toBe('skipped');
    expect(cancelledResults['prepare-docs']).toBe('skipped');
    expect(cancelledResults['deploy-docs']).toBe('skipped');

    // 6. Verify pages-verify and prepare-docs both check llms.txt and llms-full.txt in required_file and non_empty_file
    for (const jobId of ['pages-verify', 'prepare-docs'] as const) {
      const jobSection = extractJobSection(ciWorkflow, jobId);
      const requiredMatch = jobSection.match(/for required_file in([\s\S]*?)done/);
      const nonEmptyMatch = jobSection.match(/for non_empty_file in([\s\S]*?)done/);
      expect(requiredMatch?.[1]).toContain('docs-portal/.vitepress/dist/llms.txt');
      expect(requiredMatch?.[1]).toContain('docs-portal/.vitepress/dist/llms-full.txt');
      expect(nonEmptyMatch?.[1]).toContain('docs-portal/.vitepress/dist/llms.txt');
      expect(nonEmptyMatch?.[1]).toContain('docs-portal/.vitepress/dist/llms-full.txt');
    }
  });

  it('enforces out-of-band SHA256SUMS generation, output export, and download-before-verify ordering for docs-portal-static, demo-static, and storybook-static across Pages jobs', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);

    // 1. Producer job: docs-build
    const docsBuildJob = ciJobs['docs-build'];
    expect(docsBuildJob?.permissions).toEqual({ contents: 'read' });
    expect(docsBuildJob?.outputs).toEqual({
      docs_portal_sums_sha256:
        '${{ steps.docs-portal-checksums.outputs.docs_portal_sums_sha256 }}',
    });
    const docsBuildSteps = docsBuildJob?.steps ?? [];
    const docsBuildRunIdx = docsBuildSteps.findIndex((step) => step.run === 'npm run docs:build');
    const docsChecksumsIdx = docsBuildSteps.findIndex(
      (step) => step.id === 'docs-portal-checksums'
    );
    const docsUploadIdx = docsBuildSteps.findIndex(
      (step) => step.with?.name === 'docs-portal-static'
    );
    expect(docsBuildRunIdx).toBeGreaterThan(-1);
    expect(docsChecksumsIdx).toBeGreaterThan(docsBuildRunIdx);
    expect(docsUploadIdx).toBeGreaterThan(docsChecksumsIdx);
    const docsChecksumsRun = docsBuildSteps[docsChecksumsIdx]?.run ?? '';
    expect(docsChecksumsRun).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums docs-portal/.vitepress/dist'
    );
    expect(docsChecksumsRun).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist'
    );
    expect(docsChecksumsRun).toContain('docs_portal_sums_sha256=${DOCS_PORTAL_SUMS_SHA256}');

    // 2. Producer job: static-export-build
    const staticExportJob = ciJobs['static-export-build'];
    expect(staticExportJob?.permissions).toEqual({ contents: 'read' });
    expect(staticExportJob?.outputs).toEqual({
      demo_sums_sha256: '${{ steps.demo-checksums.outputs.demo_sums_sha256 }}',
    });
    const staticExportSteps = staticExportJob?.steps ?? [];
    const staticAuditIdx = staticExportSteps.findIndex(
      (step) => step.run === 'npm run test:e2e:static'
    );
    const demoChecksumsIdx = staticExportSteps.findIndex((step) => step.id === 'demo-checksums');
    const demoUploadIdx = staticExportSteps.findIndex((step) => step.with?.name === 'demo-static');
    expect(staticAuditIdx).toBeGreaterThan(-1);
    expect(demoChecksumsIdx).toBeGreaterThan(staticAuditIdx);
    expect(demoUploadIdx).toBeGreaterThan(demoChecksumsIdx);
    const demoChecksumsRun = staticExportSteps[demoChecksumsIdx]?.run ?? '';
    expect(demoChecksumsRun).toContain('bash scripts/release-integrity.sh generate-tree-sums out');
    expect(demoChecksumsRun).toContain('bash scripts/release-integrity.sh verify-tree-sums out');
    expect(demoChecksumsRun).toContain('demo_sums_sha256=${DEMO_SUMS_SHA256}');

    // 3. Consumer job: pages-verify (verify docs-portal-static BEFORE downloading demo/storybook into subdirs)
    const pagesVerifyJob = ciJobs['pages-verify'];
    expect(pagesVerifyJob?.permissions).toEqual({ contents: 'read' });
    const pagesVerifySteps = pagesVerifyJob?.steps ?? [];
    const pvDownloadDocsIdx = pagesVerifySteps.findIndex(
      (step) => step.with?.name === 'docs-portal-static'
    );
    const pvVerifyDocsIdx = pagesVerifySteps.findIndex(
      (step) => step.name === 'Verify Static Documentation Portal Checksums'
    );
    const pvDownloadDemoIdx = pagesVerifySteps.findIndex(
      (step) => step.with?.name === 'demo-static'
    );
    const pvVerifyDemoIdx = pagesVerifySteps.findIndex(
      (step) => step.name === 'Verify Static Demo Showcase Checksums'
    );
    const pvDownloadStorybookIdx = pagesVerifySteps.findIndex(
      (step) => step.with?.name === 'storybook-static'
    );
    const pvVerifyStorybookIdx = pagesVerifySteps.findIndex(
      (step) => step.name === 'Verify Storybook Static Showcase Checksums'
    );
    const pvFinalizeIdx = pagesVerifySteps.findIndex(
      (step) =>
        typeof step.run === 'string' &&
        step.run.includes('node scripts/build-pages-bundle.mjs --finalize-bundle')
    );

    expect(pvDownloadDocsIdx).toBeGreaterThan(-1);
    expect(pvVerifyDocsIdx).toBeGreaterThan(pvDownloadDocsIdx);
    expect(pvDownloadDemoIdx).toBeGreaterThan(pvVerifyDocsIdx);
    expect(pvVerifyDemoIdx).toBeGreaterThan(pvDownloadDemoIdx);
    expect(pvDownloadStorybookIdx).toBeGreaterThan(pvVerifyDemoIdx);
    expect(pvVerifyStorybookIdx).toBeGreaterThan(pvDownloadStorybookIdx);
    expect(pvFinalizeIdx).toBeGreaterThan(pvVerifyStorybookIdx);

    expect(pagesVerifySteps[pvVerifyDocsIdx]?.env?.EXPECTED_DOCS_PORTAL_SUMS_SHA256).toBe(
      '${{ needs.docs-build.outputs.docs_portal_sums_sha256 }}'
    );
    expect(pagesVerifySteps[pvVerifyDocsIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist --expected-sha256 "${EXPECTED_DOCS_PORTAL_SUMS_SHA256:-}"'
    );

    expect(pagesVerifySteps[pvVerifyDemoIdx]?.env?.EXPECTED_DEMO_SUMS_SHA256).toBe(
      '${{ needs.static-export-build.outputs.demo_sums_sha256 }}'
    );
    expect(pagesVerifySteps[pvVerifyDemoIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/demo --expected-sha256 "${EXPECTED_DEMO_SUMS_SHA256:-}"'
    );

    expect(pagesVerifySteps[pvVerifyStorybookIdx]?.env?.EXPECTED_STORYBOOK_SUMS_SHA256).toBe(
      '${{ needs.storybook-build.outputs.storybook_sums_sha256 }}'
    );
    expect(pagesVerifySteps[pvVerifyStorybookIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/storybook --expected-sha256 "${EXPECTED_STORYBOOK_SUMS_SHA256:-}"'
    );

    // 4. Consumer job: prepare-docs (reused bundle & fallback demo verification + rebuild checksum regeneration)
    const prepareDocsJob = ciJobs['prepare-docs'];
    expect(prepareDocsJob?.permissions).toEqual({ contents: 'read' });
    const prepareDocsSteps = prepareDocsJob?.steps ?? [];
    const fallbackGuard =
      "steps.freshness.outputs.is_latest == 'true' && steps.base-check.outputs.reuse_bundle != 'true'";

    const pdVerifyReusedIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Verify Reused Pages Bundle Checksums'
    );
    expect(pdVerifyReusedIdx).toBeGreaterThan(-1);
    expect(prepareDocsSteps[pdVerifyReusedIdx]?.env?.EXPECTED_PAGES_SUMS_SHA256).toBe(
      '${{ needs.pages-verify.outputs.pages_sums_sha256 }}'
    );
    expect(prepareDocsSteps[pdVerifyReusedIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist --expected-sha256 "${EXPECTED_PAGES_SUMS_SHA256:-}"'
    );

    const pdDownloadDemoIdx = prepareDocsSteps.findIndex(
      (step) => step.with?.name === 'demo-static'
    );
    const pdVerifyDemoIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Verify Downloaded Static Demo Showcase Checksums'
    );
    const pdAlignDemoIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Align demo base path with Pages configuration'
    );
    const pdDownloadStorybookIdx = prepareDocsSteps.findIndex(
      (step) => step.with?.name === 'storybook-static'
    );
    const pdVerifyStorybookIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Verify Downloaded Storybook Static Showcase Checksums'
    );
    const pdFinalizeFallbackIdx = prepareDocsSteps.findIndex(
      (step) => step.name === 'Verify Fallback Storybook Checksums & Finalize Pages Bundle'
    );

    expect(pdDownloadDemoIdx).toBeGreaterThan(-1);
    expect(pdVerifyDemoIdx).toBeGreaterThan(pdDownloadDemoIdx);
    expect(pdAlignDemoIdx).toBeGreaterThan(pdVerifyDemoIdx);
    expect(pdDownloadStorybookIdx).toBeGreaterThan(pdAlignDemoIdx);
    expect(pdVerifyStorybookIdx).toBeGreaterThan(pdDownloadStorybookIdx);
    expect(pdFinalizeFallbackIdx).toBeGreaterThan(pdVerifyStorybookIdx);

    expect(prepareDocsSteps[pdVerifyDemoIdx]?.if).toBe(fallbackGuard);
    expect(prepareDocsSteps[pdVerifyDemoIdx]?.env?.EXPECTED_DEMO_SUMS_SHA256).toBe(
      '${{ needs.static-export-build.outputs.demo_sums_sha256 }}'
    );
    expect(prepareDocsSteps[pdVerifyDemoIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/demo --expected-sha256 "${EXPECTED_DEMO_SUMS_SHA256:-}"'
    );

    const pdAlignDemoRun = prepareDocsSteps[pdAlignDemoIdx]?.run ?? '';
    const genOutIdx = pdAlignDemoRun.indexOf(
      'bash scripts/release-integrity.sh generate-tree-sums out'
    );
    const verifyOutIdx = pdAlignDemoRun.indexOf(
      'bash scripts/release-integrity.sh verify-tree-sums out'
    );
    const copyOutIdx = pdAlignDemoRun.indexOf('cp -R out/. docs-portal/.vitepress/dist/demo/');
    expect(genOutIdx).toBeGreaterThan(-1);
    expect(verifyOutIdx).toBeGreaterThan(genOutIdx);
    expect(copyOutIdx).toBeGreaterThan(verifyOutIdx);

    expect(prepareDocsSteps[pdVerifyStorybookIdx]?.if).toBe(fallbackGuard);
    expect(prepareDocsSteps[pdVerifyStorybookIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/storybook --expected-sha256 "${EXPECTED_STORYBOOK_SUMS_SHA256:-}"'
    );
    expect(prepareDocsSteps[pdFinalizeFallbackIdx]?.run).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/demo'
    );
  });

  it('executes release-integrity.sh --expected-sha256 and ci.yml Pages verification steps fail-closed on malformed/mismatched digests, symlinks, modified files, and extra unindexed files', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const docsChecksumsRun = ciJobs['docs-build']?.steps?.find(
      (step) => step.id === 'docs-portal-checksums'
    )?.run;
    const demoChecksumsRun = ciJobs['static-export-build']?.steps?.find(
      (step) => step.id === 'demo-checksums'
    )?.run;
    const pvVerifyDocsRun = ciJobs['pages-verify']?.steps?.find(
      (step) => step.name === 'Verify Static Documentation Portal Checksums'
    )?.run;
    const pvVerifyDemoRun = ciJobs['pages-verify']?.steps?.find(
      (step) => step.name === 'Verify Static Demo Showcase Checksums'
    )?.run;
    const pdVerifyDemoRun = ciJobs['prepare-docs']?.steps?.find(
      (step) => step.name === 'Verify Downloaded Static Demo Showcase Checksums'
    )?.run;

    expect(docsChecksumsRun).toBeDefined();
    expect(demoChecksumsRun).toBeDefined();
    expect(pvVerifyDocsRun).toBeDefined();
    expect(pvVerifyDemoRun).toBeDefined();
    expect(pdVerifyDemoRun).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-artifact-digest-test-'));
    const integrityScript = path.join(process.cwd(), 'scripts', 'release-integrity.sh');
    try {
      const workDir = path.join(tempDir, 'work');
      const distDir = path.join(workDir, 'docs-portal', '.vitepress', 'dist');
      const outDir = path.join(workDir, 'out');
      const githubOutput = path.join(tempDir, 'github_output.txt');

      fs.mkdirSync(distDir, { recursive: true });
      fs.mkdirSync(outDir, { recursive: true });
      fs.symlinkSync(path.join(process.cwd(), 'scripts'), path.join(workDir, 'scripts'));
      fs.writeFileSync(githubOutput, '');

      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>Docs Portal</body></html>');
      fs.writeFileSync(path.join(distDir, 'robots.txt'), 'User-agent: *\nAllow: /\n');
      fs.writeFileSync(path.join(outDir, 'index.html'), '<html><body>Demo Showcase</body></html>');
      fs.writeFileSync(path.join(outDir, 'photos.html'), '<html><body>Photos</body></html>');

      // 1. Execute producer checksum steps from ci.yml
      const docsProdRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docsChecksumsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: githubOutput },
      });
      expect(docsProdRes.status).toBe(0);

      const demoProdRes = spawnSync('bash', ['-eo', 'pipefail', '-c', demoChecksumsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: githubOutput },
      });
      expect(demoProdRes.status).toBe(0);

      const outputs = Object.fromEntries(
        fs
          .readFileSync(githubOutput, 'utf8')
          .trim()
          .split(/\r?\n/)
          .map((line) => {
            const idx = line.indexOf('=');
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      );
      expect(outputs.docs_portal_sums_sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(outputs.demo_sums_sha256).toMatch(/^[a-f0-9]{64}$/);

      // 2. Valid docs-portal-static passes pages-verify verification step
      const validDocsRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOCS_PORTAL_SUMS_SHA256: outputs.docs_portal_sums_sha256,
        },
      });
      expect(validDocsRes.status).toBe(0);

      // 3. Malformed / empty / uppercase / mismatched digests fail closed
      for (const badDigest of [
        '',
        'not-a-sha256',
        outputs.docs_portal_sums_sha256.toUpperCase(),
        outputs.docs_portal_sums_sha256.slice(0, 63),
      ]) {
        const badRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
          cwd: workDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            EXPECTED_DOCS_PORTAL_SUMS_SHA256: badDigest,
          },
        });
        expect(badRes.status).not.toBe(0);
        expect(badRes.stdout + badRes.stderr).toContain(
          'Missing or invalid expected SHA256SUMS digest'
        );
      }

      const wrongDigest = '0'.repeat(64);
      const mismatchRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOCS_PORTAL_SUMS_SHA256: wrongDigest,
        },
      });
      expect(mismatchRes.status).not.toBe(0);
      expect(mismatchRes.stdout + mismatchRes.stderr).toContain('SHA256SUMS digest mismatch');

      // 4. Modified file inside docs-portal-static fails closed
      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>Tampered Docs</body></html>');
      const modifiedDocsRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOCS_PORTAL_SUMS_SHA256: outputs.docs_portal_sums_sha256,
        },
      });
      expect(modifiedDocsRes.status).not.toBe(0);
      expect(modifiedDocsRes.stdout + modifiedDocsRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );
      fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>Docs Portal</body></html>');

      // 5. Extra unindexed file inside docs-portal-static fails closed
      const extraFile = path.join(distDir, 'injected.html');
      fs.writeFileSync(extraFile, '<html>Injected</html>');
      const extraDocsRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOCS_PORTAL_SUMS_SHA256: outputs.docs_portal_sums_sha256,
        },
      });
      expect(extraDocsRes.status).not.toBe(0);
      expect(extraDocsRes.stdout + extraDocsRes.stderr).toContain(
        'contains unindexed or mismatched files'
      );
      fs.unlinkSync(extraFile);

      // 6. Symlink inside docs-portal-static fails closed
      const symlinkFile = path.join(distDir, 'evil-link.html');
      fs.symlinkSync('/etc/passwd', symlinkFile);
      const symlinkDocsRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pvVerifyDocsRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOCS_PORTAL_SUMS_SHA256: outputs.docs_portal_sums_sha256,
        },
      });
      expect(symlinkDocsRes.status).not.toBe(0);
      expect(symlinkDocsRes.stdout + symlinkDocsRes.stderr).toContain('Symbolic link');
      fs.unlinkSync(symlinkFile);

      // 7. Copy demo-static into docs-portal/.vitepress/dist/demo and verify via both pages-verify and prepare-docs steps
      const demoDest = path.join(distDir, 'demo');
      fs.cpSync(outDir, demoDest, { recursive: true });
      for (const demoVerifyRun of [pvVerifyDemoRun!, pdVerifyDemoRun!]) {
        const validDemoRes = spawnSync('bash', ['-eo', 'pipefail', '-c', demoVerifyRun], {
          cwd: workDir,
          encoding: 'utf8',
          env: {
            ...process.env,
            EXPECTED_DEMO_SUMS_SHA256: outputs.demo_sums_sha256,
          },
        });
        expect(validDemoRes.status).toBe(0);
      }

      // 8. Tampering with demo-static fails both pages-verify and prepare-docs
      fs.writeFileSync(path.join(demoDest, 'photos.html'), '<html><body>Tampered</body></html>');
      const tamperedDemoRes = spawnSync('bash', ['-eo', 'pipefail', '-c', pdVerifyDemoRun!], {
        cwd: workDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DEMO_SUMS_SHA256: outputs.demo_sums_sha256,
        },
      });
      expect(tamperedDemoRes.status).not.toBe(0);
      expect(tamperedDemoRes.stdout + tamperedDemoRes.stderr).toContain(
        'SHA-256 checksum verification failed'
      );

      // 9. CLI flag edge cases on scripts/release-integrity.sh verify-tree-sums
      const eqFlagRes = spawnSync(
        'bash',
        [integrityScript, 'verify-tree-sums', outDir, `--expected-sha256=${outputs.demo_sums_sha256}`],
        { encoding: 'utf8' }
      );
      expect(eqFlagRes.status).toBe(0);

      const missingValRes = spawnSync(
        'bash',
        [integrityScript, 'verify-tree-sums', outDir, '--expected-sha256'],
        { encoding: 'utf8' }
      );
      expect(missingValRes.status).not.toBe(0);
      expect(missingValRes.stdout + missingValRes.stderr).toContain(
        'Missing value for --expected-sha256'
      );
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('enforces out-of-band SHA256SUMS verification, symlink rejection, staging-before-extract, and fs.lstatSync guards across doc-drift-status, a11y-summary, and next-build-artifact handoffs', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);

    // 1. verify -> doc-drift-comment (doc-drift-status)
    const verifyJob = ciJobs.verify;
    expect(verifyJob?.permissions).toEqual({ contents: 'read' });
    expect(verifyJob?.outputs).toEqual({
      doc_drift_sums_sha256: '${{ steps.doc-drift-checksums.outputs.doc_drift_sums_sha256 }}',
    });
    const verifySteps = verifyJob?.steps ?? [];
    const verifyDocsIdx = verifySteps.findIndex((step) => step.id === 'verify-docs');
    const docDriftChecksumIdx = verifySteps.findIndex(
      (step) => step.id === 'doc-drift-checksums'
    );
    const docDriftUploadIdx = verifySteps.findIndex(
      (step) => step.with?.name === 'doc-drift-status'
    );
    expect(verifyDocsIdx).toBeGreaterThan(-1);
    expect(docDriftChecksumIdx).toBeGreaterThan(verifyDocsIdx);
    expect(docDriftUploadIdx).toBeGreaterThan(docDriftChecksumIdx);
    const docDriftProdRun = verifySteps[docDriftChecksumIdx]?.run ?? '';
    expect(docDriftProdRun).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums /tmp/doc-drift'
    );
    expect(docDriftProdRun).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums /tmp/doc-drift'
    );
    expect(docDriftProdRun).toContain('doc_drift_sums_sha256=${DOC_DRIFT_SUMS_SHA256}');

    const docDriftCommentJob = ciJobs['doc-drift-comment'];
    expect(docDriftCommentJob?.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
      issues: 'write',
    });
    const docDriftCommentSteps = docDriftCommentJob?.steps ?? [];
    expect(docDriftCommentSteps.some((step) => step.uses?.includes('actions/checkout'))).toBe(
      false
    );
    const ddDownloadIdx = docDriftCommentSteps.findIndex(
      (step) => step.with?.name === 'doc-drift-status'
    );
    const ddVerifyIdx = docDriftCommentSteps.findIndex(
      (step) => step.name === 'Verify Documentation Drift Status Checksums'
    );
    const ddReportIdx = docDriftCommentSteps.findIndex(
      (step) => step.name === 'Report Documentation Drift'
    );
    expect(ddDownloadIdx).toBeGreaterThan(-1);
    expect(ddVerifyIdx).toBeGreaterThan(ddDownloadIdx);
    expect(ddReportIdx).toBeGreaterThan(ddVerifyIdx);
    expect(docDriftCommentSteps[ddVerifyIdx]?.env?.EXPECTED_DOC_DRIFT_SUMS_SHA256).toBe(
      '${{ needs.verify.outputs.doc_drift_sums_sha256 }}'
    );
    const ddVerifyRun = docDriftCommentSteps[ddVerifyIdx]?.run ?? '';
    expect(ddVerifyRun).toContain('-type l');
    expect(ddVerifyRun).toContain('sha256sum --check --strict SHA256SUMS');
    expect(ddVerifyRun).toContain('ACTUAL_FILES');
    expect(ddVerifyRun).toContain('MANIFEST_FILES');
    const ddReportScript = String(docDriftCommentSteps[ddReportIdx]?.with?.script ?? '');
    expect(ddReportScript).toContain('fs.lstatSync(outcomePath)');
    expect(ddReportScript).toContain('outcomeStat.isFile()');
    expect(ddReportScript).toContain('outcomeStat.isSymbolicLink()');
    expect(ddReportScript).toContain('outcomeStat.size > 65536');
    expect(ddReportScript).toContain('fs.lstatSync(driftFilesPath)');
    expect(ddReportScript).toContain('driftStat.isFile()');
    expect(ddReportScript).toContain('driftStat.isSymbolicLink()');
    expect(ddReportScript).toContain('driftStat.size > 65536');

    // 2. a11y-report -> a11y-report-comment (a11y-summary)
    const a11yReportJob = ciJobs['a11y-report'];
    expect(a11yReportJob?.permissions).toEqual({ contents: 'read' });
    expect(a11yReportJob?.outputs).toEqual({
      a11y_summary_sums_sha256:
        '${{ steps.a11y-summary-checksums.outputs.a11y_summary_sums_sha256 }}',
    });
    const a11yReportSteps = a11yReportJob?.steps ?? [];
    const a11yGenIdx = a11yReportSteps.findIndex((step) => step.name === 'Generate A11y Report');
    const a11yChecksumIdx = a11yReportSteps.findIndex(
      (step) => step.id === 'a11y-summary-checksums'
    );
    const a11yUploadIdx = a11yReportSteps.findIndex((step) => step.with?.name === 'a11y-summary');
    expect(a11yGenIdx).toBeGreaterThan(-1);
    expect(a11yChecksumIdx).toBeGreaterThan(a11yGenIdx);
    expect(a11yUploadIdx).toBeGreaterThan(a11yChecksumIdx);
    expect(a11yReportSteps[a11yUploadIdx]?.with?.path).toBe('/tmp/a11y-summary/');
    const a11yProdRun = a11yReportSteps[a11yChecksumIdx]?.run ?? '';
    expect(a11yProdRun).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums /tmp/a11y-summary'
    );
    expect(a11yProdRun).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums /tmp/a11y-summary'
    );
    expect(a11yProdRun).toContain('a11y_summary_sums_sha256=${A11Y_SUMMARY_SUMS_SHA256}');

    const a11yCommentJob = ciJobs['a11y-report-comment'];
    expect(a11yCommentJob?.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'write',
      issues: 'write',
    });
    const a11yCommentSteps = a11yCommentJob?.steps ?? [];
    expect(a11yCommentSteps.some((step) => step.uses?.includes('actions/checkout'))).toBe(false);
    const acDownloadIdx = a11yCommentSteps.findIndex((step) => step.with?.name === 'a11y-summary');
    const acVerifyIdx = a11yCommentSteps.findIndex(
      (step) => step.name === 'Verify A11y Summary Checksums'
    );
    const acPostIdx = a11yCommentSteps.findIndex(
      (step) => step.name === 'Post A11y Report to PR'
    );
    expect(acDownloadIdx).toBeGreaterThan(-1);
    expect(acVerifyIdx).toBeGreaterThan(acDownloadIdx);
    expect(acPostIdx).toBeGreaterThan(acVerifyIdx);
    expect(a11yCommentSteps[acVerifyIdx]?.env?.EXPECTED_A11Y_SUMMARY_SUMS_SHA256).toBe(
      '${{ needs.a11y-report.outputs.a11y_summary_sums_sha256 }}'
    );
    const acVerifyRun = a11yCommentSteps[acVerifyIdx]?.run ?? '';
    expect(acVerifyRun).toContain('-type l');
    expect(acVerifyRun).toContain('sha256sum --check --strict SHA256SUMS');
    expect(acVerifyRun).toContain('ACTUAL_FILES');
    expect(acVerifyRun).toContain('MANIFEST_FILES');

    // 3. next-build -> e2e-test (next-build-artifact)
    const nextBuildJob = ciJobs['next-build'];
    expect(nextBuildJob?.permissions).toEqual({ contents: 'read' });
    expect(nextBuildJob?.outputs).toEqual({
      next_build_sums_sha256: '${{ steps.next-build-checksums.outputs.next_build_sums_sha256 }}',
    });
    const nextBuildSteps = nextBuildJob?.steps ?? [];
    const nbSmokeIdx = nextBuildSteps.findIndex(
      (step) => step.name === 'Run Standalone Execution Smoke Test'
    );
    const nbChecksumIdx = nextBuildSteps.findIndex((step) => step.id === 'next-build-checksums');
    const nbUploadIdx = nextBuildSteps.findIndex(
      (step) => step.with?.name === 'next-build-artifact'
    );
    expect(nbSmokeIdx).toBeGreaterThan(-1);
    expect(nbChecksumIdx).toBeGreaterThan(nbSmokeIdx);
    expect(nbUploadIdx).toBeGreaterThan(nbChecksumIdx);
    const nbProdRun = nextBuildSteps[nbChecksumIdx]?.run ?? '';
    expect(nbProdRun).toContain(
      'bash scripts/release-integrity.sh generate-tree-sums /tmp/next-build-bundle'
    );
    expect(nbProdRun).toContain(
      'bash scripts/release-integrity.sh verify-tree-sums /tmp/next-build-bundle'
    );
    expect(nbProdRun).toContain('next_build_sums_sha256=${NEXT_BUILD_SUMS_SHA256}');
    expect(nextBuildSteps[nbUploadIdx]?.with?.path).toBe('/tmp/next-build-bundle/');
    expect(nextBuildSteps[nbUploadIdx]?.with?.['include-hidden-files']).toBe(true);

    const e2eJob = ciJobs['e2e-test'];
    expect(e2eJob?.permissions).toEqual({ contents: 'read' });
    const e2eSteps = e2eJob?.steps ?? [];
    const e2eDownloadIdx = e2eSteps.findIndex(
      (step) => step.with?.name === 'next-build-artifact'
    );
    const e2eVerifyRestoreIdx = e2eSteps.findIndex(
      (step) => step.name === 'Verify and Restore Next.js Build Artifact'
    );
    const e2ePrismaCheckIdx = e2eSteps.findIndex(
      (step) => step.name === 'Verify restored Prisma Client from build artifact'
    );
    expect(e2eDownloadIdx).toBeGreaterThan(-1);
    expect(e2eSteps[e2eDownloadIdx]?.with?.path).toBe('/tmp/next-build-bundle');
    expect(e2eVerifyRestoreIdx).toBeGreaterThan(e2eDownloadIdx);
    expect(e2ePrismaCheckIdx).toBeGreaterThan(e2eVerifyRestoreIdx);
    expect(e2eSteps[e2eVerifyRestoreIdx]?.env?.EXPECTED_NEXT_BUILD_SUMS_SHA256).toBe(
      '${{ needs.next-build.outputs.next_build_sums_sha256 }}'
    );
    const e2eVerifyRun = e2eSteps[e2eVerifyRestoreIdx]?.run ?? '';
    const verifyCmdIdx = e2eVerifyRun.indexOf(
      'bash scripts/release-integrity.sh verify-tree-sums /tmp/next-build-bundle --expected-sha256 "${EXPECTED_NEXT_BUILD_SUMS_SHA256:-}"'
    );
    const copyCmdIdx = e2eVerifyRun.indexOf('cp -R /tmp/next-build-bundle/.next');
    expect(verifyCmdIdx).toBeGreaterThan(-1);
    expect(copyCmdIdx).toBeGreaterThan(verifyCmdIdx);
  });

  it('executes doc-drift-status, a11y-summary, and next-build-artifact verification steps fail-closed on tampering, symlinks, extra files, and digest mismatches while handling skipped runs cleanly', () => {
    const ciJobs = parseWorkflowJobs(ciWorkflow);
    const docDriftProdRun = ciJobs.verify?.steps?.find(
      (step) => step.id === 'doc-drift-checksums'
    )?.run;
    const docDriftVerifyRun = ciJobs['doc-drift-comment']?.steps?.find(
      (step) => step.name === 'Verify Documentation Drift Status Checksums'
    )?.run;
    const a11yProdRun = ciJobs['a11y-report']?.steps?.find(
      (step) => step.id === 'a11y-summary-checksums'
    )?.run;
    const a11yVerifyRun = ciJobs['a11y-report-comment']?.steps?.find(
      (step) => step.name === 'Verify A11y Summary Checksums'
    )?.run;
    const nextBuildProdRun = ciJobs['next-build']?.steps?.find(
      (step) => step.id === 'next-build-checksums'
    )?.run;
    const e2eVerifyRestoreRun = ciJobs['e2e-test']?.steps?.find(
      (step) => step.name === 'Verify and Restore Next.js Build Artifact'
    )?.run;

    expect(docDriftProdRun).toBeDefined();
    expect(docDriftVerifyRun).toBeDefined();
    expect(a11yProdRun).toBeDefined();
    expect(a11yVerifyRun).toBeDefined();
    expect(nextBuildProdRun).toBeDefined();
    expect(e2eVerifyRestoreRun).toBeDefined();

    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-handoffs-integrity-test-'));
    const parseGithubOutputs = (filePath: string): Record<string, string> =>
      Object.fromEntries(
        fs
          .readFileSync(filePath, 'utf8')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const idx = line.indexOf('=');
            return [line.slice(0, idx), line.slice(idx + 1)];
          })
      );

    try {
      const producerWork = path.join(tempDir, 'producer');
      const consumerWork = path.join(tempDir, 'consumer');
      const githubOutput = path.join(tempDir, 'github_output.txt');

      fs.mkdirSync(path.join(producerWork, 'test-results'), { recursive: true });
      fs.mkdirSync(path.join(producerWork, '.next', 'standalone'), { recursive: true });
      fs.mkdirSync(path.join(producerWork, 'public'), { recursive: true });
      fs.mkdirSync(path.join(producerWork, 'prisma'), { recursive: true });
      fs.mkdirSync(path.join(producerWork, 'node_modules', '.prisma', 'client'), {
        recursive: true,
      });
      fs.mkdirSync(
        path.join(
          producerWork,
          'node_modules',
          '@prisma',
          'dev',
          'node_modules',
          '@electric-sql',
          'pglite-socket',
          'dist',
          'scripts'
        ),
        { recursive: true }
      );
      fs.mkdirSync(path.join(producerWork, 'node_modules', '@prisma', 'dev', 'node_modules', '.bin'), {
        recursive: true,
      });
      fs.mkdirSync(path.join(producerWork, 'node_modules', '@prisma', 'client'), {
        recursive: true,
      });
      fs.mkdirSync(consumerWork, { recursive: true });
      fs.symlinkSync(path.join(process.cwd(), 'scripts'), path.join(producerWork, 'scripts'));
      fs.symlinkSync(path.join(process.cwd(), 'scripts'), path.join(consumerWork, 'scripts'));
      fs.writeFileSync(githubOutput, '');

      // Clean any pre-existing /tmp staging paths
      for (const p of ['/tmp/doc-drift', '/tmp/a11y-summary', '/tmp/next-build-bundle']) {
        fs.rmSync(p, { recursive: true, force: true });
      }

      // --- 1. doc-drift-status ---
      // Skipped verify-docs run: empty digest & no /tmp/doc-drift exits 0 cleanly
      const ddSkipRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: { ...process.env, EXPECTED_DOC_DRIFT_SUMS_SHA256: '' },
      });
      expect(ddSkipRes.status).toBe(0);

      fs.writeFileSync(path.join(producerWork, 'drift_files.txt'), 'docs/openapi.json\n');
      const ddProdRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftProdRun!], {
        cwd: producerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          VERIFY_DOCS_OUTCOME: 'failure',
          GITHUB_OUTPUT: githubOutput,
        },
      });
      expect(ddProdRes.status).toBe(0);

      const ddOutputs = parseGithubOutputs(githubOutput);
      expect(ddOutputs.doc_drift_sums_sha256).toMatch(/^[a-f0-9]{64}$/);

      // Valid doc-drift-status passes
      const ddValidRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOC_DRIFT_SUMS_SHA256: ddOutputs.doc_drift_sums_sha256,
        },
      });
      expect(ddValidRes.status).toBe(0);

      // Unexpected artifact with empty digest fails closed
      const ddUnexpectedRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: { ...process.env, EXPECTED_DOC_DRIFT_SUMS_SHA256: '' },
      });
      expect(ddUnexpectedRes.status).not.toBe(0);
      expect(ddUnexpectedRes.stdout + ddUnexpectedRes.stderr).toContain(
        'Unexpected doc-drift-status artifact'
      );

      // Mismatched digest fails closed
      const ddMismatchRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: { ...process.env, EXPECTED_DOC_DRIFT_SUMS_SHA256: '0'.repeat(64) },
      });
      expect(ddMismatchRes.status).not.toBe(0);
      expect(ddMismatchRes.stdout + ddMismatchRes.stderr).toContain('SHA256SUMS digest mismatch');

      // Tampered outcome.txt fails closed
      fs.writeFileSync('/tmp/doc-drift/outcome.txt', 'success\n');
      const ddTamperedRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOC_DRIFT_SUMS_SHA256: ddOutputs.doc_drift_sums_sha256,
        },
      });
      expect(ddTamperedRes.status).not.toBe(0);
      fs.writeFileSync('/tmp/doc-drift/outcome.txt', 'failure\n');

      // Extra unindexed file fails closed
      fs.writeFileSync('/tmp/doc-drift/injected.txt', 'evil\n');
      const ddExtraRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOC_DRIFT_SUMS_SHA256: ddOutputs.doc_drift_sums_sha256,
        },
      });
      expect(ddExtraRes.status).not.toBe(0);
      expect(ddExtraRes.stdout + ddExtraRes.stderr).toContain('Unindexed or mismatched files');
      fs.unlinkSync('/tmp/doc-drift/injected.txt');

      // Symlink fails closed
      fs.symlinkSync('/etc/passwd', '/tmp/doc-drift/evil-link');
      const ddSymlinkRes = spawnSync('bash', ['-eo', 'pipefail', '-c', docDriftVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_DOC_DRIFT_SUMS_SHA256: ddOutputs.doc_drift_sums_sha256,
        },
      });
      expect(ddSymlinkRes.status).not.toBe(0);
      expect(ddSymlinkRes.stdout + ddSymlinkRes.stderr).toContain('Symbolic links are forbidden');
      fs.unlinkSync('/tmp/doc-drift/evil-link');

      // --- 2. a11y-summary ---
      // Legitimate missing summary: empty digest & no /tmp/a11y-summary exits 0 cleanly
      const a11ySkipRes = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: { ...process.env, EXPECTED_A11Y_SUMMARY_SUMS_SHA256: '' },
      });
      expect(a11ySkipRes.status).toBe(0);

      fs.writeFileSync(
        path.join(producerWork, 'test-results', 'a11y-summary.md'),
        '## Accessibility Health Summary\n**Total Accessibility Violations:** 0\n'
      );
      const a11yProdRes = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yProdRun!], {
        cwd: producerWork,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: githubOutput },
      });
      expect(a11yProdRes.status).toBe(0);

      const a11yOutputs = parseGithubOutputs(githubOutput);
      expect(a11yOutputs.a11y_summary_sums_sha256).toMatch(/^[a-f0-9]{64}$/);

      // Valid a11y-summary passes
      const a11yValidRes = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_A11Y_SUMMARY_SUMS_SHA256: a11yOutputs.a11y_summary_sums_sha256,
        },
      });
      expect(a11yValidRes.status).toBe(0);

      // Tampered a11y-summary.md fails closed
      fs.writeFileSync('/tmp/a11y-summary/a11y-summary.md', 'tampered\n');
      const a11yTamperedRes = spawnSync('bash', ['-eo', 'pipefail', '-c', a11yVerifyRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_A11Y_SUMMARY_SUMS_SHA256: a11yOutputs.a11y_summary_sums_sha256,
        },
      });
      expect(a11yTamperedRes.status).not.toBe(0);

      // --- 3. next-build-artifact ---
      fs.writeFileSync(
        path.join(producerWork, '.next', 'standalone', 'server.js'),
        'console.log("ok");\n'
      );
      fs.writeFileSync(path.join(producerWork, 'public', 'favicon.ico'), 'ico');
      fs.writeFileSync(path.join(producerWork, 'prisma', 'schema.prisma'), 'datasource db {}\n');
      fs.writeFileSync(
        path.join(producerWork, 'node_modules', '.prisma', 'client', 'index.js'),
        'module.exports = {};\n'
      );
      fs.writeFileSync(
        path.join(producerWork, 'node_modules', '@prisma', 'client', 'index.js'),
        'module.exports = {};\n'
      );
      fs.writeFileSync(
        path.join(
          producerWork,
          'node_modules',
          '@prisma',
          'dev',
          'node_modules',
          '@electric-sql',
          'pglite-socket',
          'dist',
          'scripts',
          'server.js'
        ),
        'console.log("pglite");\n'
      );
      // Include the real npm .bin symlink pattern present in node_modules/@prisma
      fs.symlinkSync(
        '../@electric-sql/pglite-socket/dist/scripts/server.js',
        path.join(
          producerWork,
          'node_modules',
          '@prisma',
          'dev',
          'node_modules',
          '.bin',
          'pglite-server'
        )
      );

      const nbProdRes = spawnSync('bash', ['-eo', 'pipefail', '-c', nextBuildProdRun!], {
        cwd: producerWork,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_OUTPUT: githubOutput },
      });
      expect(nbProdRes.status).toBe(0);

      const nbOutputs = parseGithubOutputs(githubOutput);
      expect(nbOutputs.next_build_sums_sha256).toMatch(/^[a-f0-9]{64}$/);

      // Tampered file in /tmp/next-build-bundle fails BEFORE copying into consumerWork
      fs.writeFileSync('/tmp/next-build-bundle/.next/standalone/server.js', 'console.log("pwn");\n');
      const nbTamperedRes = spawnSync('bash', ['-eo', 'pipefail', '-c', e2eVerifyRestoreRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_NEXT_BUILD_SUMS_SHA256: nbOutputs.next_build_sums_sha256,
        },
      });
      expect(nbTamperedRes.status).not.toBe(0);
      expect(fs.existsSync(path.join(consumerWork, '.next'))).toBe(false);
      fs.writeFileSync('/tmp/next-build-bundle/.next/standalone/server.js', 'console.log("ok");\n');

      // Symlink in /tmp/next-build-bundle fails BEFORE copying into consumerWork
      fs.symlinkSync('/etc/passwd', '/tmp/next-build-bundle/evil-link');
      const nbSymlinkRes = spawnSync('bash', ['-eo', 'pipefail', '-c', e2eVerifyRestoreRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_NEXT_BUILD_SUMS_SHA256: nbOutputs.next_build_sums_sha256,
        },
      });
      expect(nbSymlinkRes.status).not.toBe(0);
      expect(nbSymlinkRes.stdout + nbSymlinkRes.stderr).toContain('Symbolic link');
      expect(fs.existsSync(path.join(consumerWork, '.next'))).toBe(false);
      fs.unlinkSync('/tmp/next-build-bundle/evil-link');

      // Valid next-build-artifact passes and restores verified directories into consumerWork
      const nbValidRes = spawnSync('bash', ['-eo', 'pipefail', '-c', e2eVerifyRestoreRun!], {
        cwd: consumerWork,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPECTED_NEXT_BUILD_SUMS_SHA256: nbOutputs.next_build_sums_sha256,
        },
      });
      expect(nbValidRes.status).toBe(0);
      expect(fs.existsSync(path.join(consumerWork, '.next', 'standalone', 'server.js'))).toBe(true);
      expect(fs.existsSync(path.join(consumerWork, 'public', 'favicon.ico'))).toBe(true);
      expect(fs.existsSync(path.join(consumerWork, 'prisma', 'schema.prisma'))).toBe(true);
      expect(fs.existsSync(path.join(consumerWork, 'node_modules', '.prisma', 'client'))).toBe(
        true
      );
      expect(fs.existsSync(path.join(consumerWork, 'node_modules', '@prisma', 'client'))).toBe(
        true
      );
    } finally {
      for (const p of ['/tmp/doc-drift', '/tmp/a11y-summary', '/tmp/next-build-bundle']) {
        fs.rmSync(p, { recursive: true, force: true });
      }
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
