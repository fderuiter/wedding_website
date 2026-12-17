/**
 * @jest-environment node
 */
import fs from 'fs';
import path from 'path';
import { parseDocument } from 'yaml';

const WORKFLOWS_DIR = path.join(process.cwd(), '.github', 'workflows');

interface ParsedConcurrency {
  group?: string;
  'cancel-in-progress'?: boolean | string;
  queue?: unknown;
}

interface ParsedStep {
  name?: string;
  run?: string;
  uses?: string;
  'timeout-minutes'?: unknown;
}

interface ParsedJob {
  if?: boolean | string;
  'runs-on'?: string;
  'timeout-minutes'?: unknown;
  concurrency?: ParsedConcurrency;
  steps?: ParsedStep[];
}

interface ParsedWorkflow {
  name?: string;
  permissions?: Record<string, unknown>;
  on?: {
    pull_request?: {
      types?: unknown[];
      paths?: unknown[];
      'paths-ignore'?: unknown[];
    };
    [key: string]: unknown;
  };
  concurrency?: ParsedConcurrency;
  jobs?: Record<string, ParsedJob>;
}

function parseStrictWorkflow(fileName: string): ParsedWorkflow {
  const filePath = path.join(WORKFLOWS_DIR, fileName);
  const content = fs.readFileSync(filePath, 'utf8');
  const doc = parseDocument(content, { version: '1.2', strict: true });

  expect(doc.errors).toEqual([]);
  expect(doc.warnings).toEqual([]);

  return doc.toJS() as ParsedWorkflow;
}

function unwrapWorkflowExpression(raw: string): string {
  const trimmed = raw.trim();
  const match = trimmed.match(/^\$\{\{\s*([\s\S]+?)\s*\}\}$/);
  if (!match) {
    throw new Error(`Expected GitHub Actions expression wrapped in \${{ ... }}, got: ${raw}`);
  }
  return match[1].trim();
}

function extractPrConcurrencyGroupExpression(rawGroup: string): string {
  const inner = unwrapWorkflowExpression(rawGroup);
  const ternaryMatch = inner.match(/^([\s\S]+?)\s*&&\s*([\s\S]+?)\s*\|\|\s*([\s\S]+)$/);
  if (!ternaryMatch) {
    throw new Error(
      `Expected PR/fallback ternary concurrency.group expression (<cond> && <pr-group> || <fallback>), got: ${rawGroup}`
    );
  }

  const [, condition, prBranch] = ternaryMatch;
  if (!/github\.event_name\s*==\s*['"]pull_request['"]/.test(condition)) {
    throw new Error(
      `Expected concurrency.group condition to guard on github.event_name == 'pull_request', got: ${condition}`
    );
  }

  return prBranch.trim();
}

describe('Closed PR zero-runner cancellation workflows', () => {
  const workflowPairs = [
    {
      label: 'CI',
      sourceFile: 'ci.yml',
      cancelFile: 'cancel-closed-pr-ci.yml',
    },
    {
      label: 'README Maintenance',
      sourceFile: 'readme-maintenance.yml',
      cancelFile: 'cancel-closed-pr-readme.yml',
    },
  ] as const;

  it.each(workflowPairs)(
    'parses $sourceFile and $cancelFile as strict YAML 1.2 and enforces closed-PR cancellation contract for $label',
    ({ sourceFile, cancelFile }) => {
      const sourceWorkflow = parseStrictWorkflow(sourceFile);
      const cancelWorkflow = parseStrictWorkflow(cancelFile);

      // Top-level permissions must be strictly empty ({}) so the workflow is non-write-scoped.
      expect(cancelWorkflow.permissions).toEqual({});

      // Trigger must be strictly pull_request with types: [closed].
      expect(cancelWorkflow.on).toBeDefined();
      expect(Object.keys(cancelWorkflow.on ?? {})).toEqual(['pull_request']);
      expect(cancelWorkflow.on?.pull_request?.types).toEqual(['closed']);

      // Top-level concurrency must cancel in-progress runs, omit unsupported queue key,
      // and match the exact PR concurrency.group branch from the source workflow.
      expect(cancelWorkflow.concurrency).toBeDefined();
      expect(cancelWorkflow.concurrency?.['cancel-in-progress']).toBe(true);
      expect(cancelWorkflow.concurrency).not.toHaveProperty('queue');

      const sourceGroup = sourceWorkflow.concurrency?.group;
      const cancelGroup = cancelWorkflow.concurrency?.group;
      expect(typeof sourceGroup).toBe('string');
      expect(typeof cancelGroup).toBe('string');

      const expectedPrGroupExpr = extractPrConcurrencyGroupExpression(sourceGroup as string);
      const actualCancelGroupExpr = unwrapWorkflowExpression(cancelGroup as string);
      expect(actualCancelGroupExpr).toBe(expectedPrGroupExpr);

      // Single no-op job with if: false, ubuntu-latest, integer timeout-minutes in [1, 60],
      // no job-level concurrency, and a minimal run: 'true' step without an invalid step timeout.
      const jobs = cancelWorkflow.jobs ?? {};
      const jobEntries = Object.entries(jobs);
      expect(jobEntries).toHaveLength(1);

      const [, job] = jobEntries[0];
      expect(job.concurrency).toBeUndefined();
      expect(job.if).toBe(false);
      expect(job['runs-on']).toBe('ubuntu-latest');

      const jobTimeout = job['timeout-minutes'];
      expect(typeof jobTimeout).toBe('number');
      expect(Number.isInteger(jobTimeout)).toBe(true);
      expect(jobTimeout as number).toBeGreaterThanOrEqual(1);
      expect(jobTimeout as number).toBeLessThanOrEqual(60);

      expect(job.steps).toHaveLength(1);
      const [step] = job.steps ?? [];
      expect(step.run).toBe('true');
      expect(step['timeout-minutes']).toBeUndefined();
    }
  );

  it('omits paths filters on cancel-closed-pr-readme.yml to prevent path-list drift', () => {
    const cancelReadmeWorkflow = parseStrictWorkflow('cancel-closed-pr-readme.yml');
    expect(cancelReadmeWorkflow.on?.pull_request?.paths).toBeUndefined();
    expect(cancelReadmeWorkflow.on?.pull_request?.['paths-ignore']).toBeUndefined();
  });
});
