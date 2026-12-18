/** @jest-environment node */

import fs from 'node:fs';
import path from 'node:path';
import { parseDocument } from 'yaml';

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  'timeout-minutes'?: number;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  if?: string;
  needs?: string[] | string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

function parseCiWorkflow(): {
  on?: Record<string, unknown>;
  jobs?: Record<string, WorkflowJob>;
} {
  const workflowPath = path.join(process.cwd(), '.github', 'workflows', 'ci.yml');
  const rawYaml = fs.readFileSync(workflowPath, 'utf8');
  return parseDocument(rawYaml, { version: '1.2', strict: true }).toJS() as {
    on?: Record<string, unknown>;
    jobs?: Record<string, WorkflowJob>;
  };
}

describe('CI workflow Gitleaks secret-scan gate and .gitleaks.toml contract', () => {
  const workflow = parseCiWorkflow();
  const jobs = workflow.jobs ?? {};

  it('defines a read-only secret-scan job with bounded timeouts and full-history SHA-pinned checkout', () => {
    expect(workflow.on).toHaveProperty('push');
    expect(workflow.on).toHaveProperty('pull_request');
    expect(workflow.on).toHaveProperty('merge_group');
    expect(workflow.on).toHaveProperty('workflow_dispatch');

    const secretScan = jobs['secret-scan'];
    expect(secretScan).toBeDefined();
    expect(secretScan?.if).toBeUndefined();
    expect(secretScan?.['runs-on']).toBe('ubuntu-latest');
    expect(secretScan?.permissions).toEqual({ contents: 'read' });

    const jobTimeout = secretScan?.['timeout-minutes'];
    expect(typeof jobTimeout).toBe('number');
    expect(jobTimeout).toBeGreaterThanOrEqual(1);
    expect(jobTimeout).toBeLessThanOrEqual(60);

    const steps = secretScan?.steps ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(3);
    for (const step of steps) {
      expect(typeof step['timeout-minutes']).toBe('number');
      expect(step['timeout-minutes']).toBeGreaterThanOrEqual(1);
      expect(step['timeout-minutes']).toBeLessThan(jobTimeout!);
      if (typeof step.run === 'string') {
        expect(step.run).not.toContain('${{');
      }
    }

    const checkoutStep = steps.find(
      (step) => typeof step.uses === 'string' && step.uses.startsWith('actions/checkout@')
    );
    expect(checkoutStep).toBeDefined();
    expect(checkoutStep?.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/);
    expect(checkoutStep?.with?.['persist-credentials']).toBe(false);
    expect(checkoutStep?.with?.['fetch-depth']).toBe(0);
  });

  it('verifies the Gitleaks binary SHA-256 checksum and runs redacted scans with .gitleaks.toml', () => {
    const steps = jobs['secret-scan']?.steps ?? [];

    const installStep = steps.find((step) =>
      (step.run ?? '').includes('sha256sum --check --strict')
    );
    expect(installStep).toBeDefined();
    expect(installStep?.env?.GITLEAKS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(installStep?.env?.GITLEAKS_SHA256).toMatch(/^[0-9a-f]{64}$/);

    const scanStep = steps.find((step) => (step.run ?? '').includes('gitleaks git'));
    expect(scanStep).toBeDefined();
    expect(scanStep?.run).toContain('--redact');
    expect(scanStep?.run).toContain('--config .gitleaks.toml');
    expect(scanStep?.env?.EVENT_NAME).toBe('${{ github.event_name }}');
    expect(scanStep?.env?.PR_BASE_SHA).toBe('${{ github.event.pull_request.base.sha }}');
    expect(scanStep?.env?.PR_HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
    expect(scanStep?.env?.PUSH_BEFORE_SHA).toBe('${{ github.event.before }}');
    expect(scanStep?.env?.MERGE_GROUP_BASE_SHA).toBe('${{ github.event.merge_group.base_sha }}');
    expect(scanStep?.env?.MERGE_GROUP_HEAD_SHA).toBe('${{ github.event.merge_group.head_sha }}');
  });

  it('wires secret-scan into ci-complete as a required fail-closed gate', () => {
    const ciComplete = jobs['ci-complete'];
    expect(ciComplete).toBeDefined();
    expect(Array.isArray(ciComplete?.needs)).toBe(true);
    expect(ciComplete?.needs).toContain('secret-scan');

    const gateStep = (ciComplete?.steps ?? []).find(
      (step) => step.name === 'Verify All Required CI Quality Gates Succeeded'
    );
    expect(gateStep).toBeDefined();
    expect(gateStep?.env?.SECRET_SCAN_RESULT).toBe('${{ needs.secret-scan.result }}');
    expect(gateStep?.run).toContain('check_required "secret-scan" "$SECRET_SCAN_RESULT"');
  });

  it('ships a root .gitleaks.toml extending defaults and allowlisting non-secret fixtures', () => {
    const configPath = path.join(process.cwd(), '.gitleaks.toml');
    expect(fs.existsSync(configPath)).toBe(true);
    const content = fs.readFileSync(configPath, 'utf8');
    expect(content).toMatch(/\[extend\]\s+useDefault\s*=\s*true/);
    expect(content).toContain('.env\\.example');
    expect(content).toContain('.env\\.test');
    expect(content).toContain('scripts/check-personal-identifiers\\.ts');
  });
});
