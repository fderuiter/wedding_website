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
  steps?: WorkflowStep[];
}

function parseCiWorkflowJobs(): Record<string, WorkflowJob> {
  const workflowPath = path.join(process.cwd(), '.github', 'workflows', 'ci.yml');
  const rawYaml = fs.readFileSync(workflowPath, 'utf8');
  const parsed = parseDocument(rawYaml, { version: '1.2', strict: true }).toJS() as {
    jobs?: Record<string, WorkflowJob>;
  };
  return parsed.jobs ?? {};
}

describe('CI workflow database preflight gate & Chromium-only Playwright caching', () => {
  const jobs = parseCiWorkflowJobs();

  it('requires PostgreSQL reachability via CI_REQUIRE_DB in unit-test', () => {
    const unitTestSteps = jobs['unit-test']?.steps ?? [];
    const runTestsStep = unitTestSteps.find((step) => step.run === 'npm run test:cov');
    expect(runTestsStep).toBeDefined();
    expect(runTestsStep?.env?.CI_REQUIRE_DB).toBe('true');
  });

  it('scopes Playwright browser cache keys, OS deps, and timeout bounds strictly to Chromium across all Playwright CI jobs', () => {
    for (const jobId of ['static-export-build', 'e2e-test', 'pages-verify'] as const) {
      const steps = jobs[jobId]?.steps ?? [];

      const cacheStep = steps.find((step) => step.id === 'playwright-chromium-cache');
      expect({ jobId, hasChromiumCacheStep: Boolean(cacheStep) }).toEqual({
        jobId,
        hasChromiumCacheStep: true,
      });
      expect(steps.find((step) => step.id === 'playwright-cache')).toBeUndefined();
      expect(cacheStep?.with?.path).toBe('~/.cache/ms-playwright');
      expect(cacheStep?.with?.key).toBe(
        "${{ runner.os }}-playwright-chromium-${{ hashFiles('package-lock.json') }}"
      );
      expect(cacheStep?.with?.['restore-keys']).toBeUndefined();

      const installBrowserStep = steps.find(
        (step) => step.run === 'npx playwright install --with-deps chromium'
      );
      expect(installBrowserStep).toBeDefined();
      expect(installBrowserStep?.if).toBe(
        "steps.playwright-chromium-cache.outputs.cache-hit != 'true'"
      );
      expect(installBrowserStep?.['timeout-minutes']).toBe(5);

      const installDepsStep = steps.find(
        (step) => step.run === 'npx playwright install-deps chromium'
      );
      expect(installDepsStep).toBeDefined();
      expect(installDepsStep?.if).toBe(
        "steps.playwright-chromium-cache.outputs.cache-hit == 'true'"
      );
      expect(installDepsStep?.['timeout-minutes']).toBe(5);

      for (const step of steps) {
        if (typeof step.run === 'string') {
          expect(step.run).not.toMatch(/^\s*npx playwright install --with-deps\s*$/m);
          expect(step.run).not.toMatch(/^\s*npx playwright install-deps\s*$/m);
        }
      }
    }
  });

  it('uploads failure traces with unique artifact names and 7-day retention across all Playwright CI jobs', () => {
    const expectedTraceUploads = [
      {
        jobId: 'static-export-build',
        runCommand: 'npm run test:e2e:static',
        artifactName: 'playwright-static-traces',
        tracePath: 'test-results/playwright-static/',
      },
      {
        jobId: 'e2e-test',
        runCommand: 'npx playwright test',
        artifactName: 'playwright-traces',
        tracePath: 'test-results/playwright/',
      },
      {
        jobId: 'pages-verify',
        runCommand: 'npm run pages:verify',
        artifactName: 'playwright-pages-traces',
        tracePath: 'test-results/playwright/',
      },
    ] as const;

    const artifactNames: string[] = [];

    for (const { jobId, runCommand, artifactName, tracePath } of expectedTraceUploads) {
      const steps = jobs[jobId]?.steps ?? [];
      const testStepIndex = steps.findIndex((step) => step.run === runCommand);
      expect({ jobId, testStepIndex }).toEqual({
        jobId,
        testStepIndex: expect.any(Number),
      });
      expect(testStepIndex).toBeGreaterThanOrEqual(0);

      const traceUploadIndex = steps.findIndex(
        (step) =>
          typeof step.uses === 'string' &&
          step.uses.startsWith('actions/upload-artifact@') &&
          step.with?.name === artifactName
      );
      expect({ jobId, hasTraceUploadStep: traceUploadIndex >= 0 }).toEqual({
        jobId,
        hasTraceUploadStep: true,
      });
      expect(traceUploadIndex).toBeGreaterThan(testStepIndex);

      const traceUploadStep = steps[traceUploadIndex];
      expect(traceUploadStep?.if).toBe('failure()');
      expect(traceUploadStep?.['timeout-minutes']).toBe(3);
      expect(traceUploadStep?.with?.path).toBe(tracePath);
      expect(traceUploadStep?.with?.['if-no-files-found']).toBe('ignore');
      expect(traceUploadStep?.with?.['retention-days']).toBe(7);

      if (typeof traceUploadStep?.with?.name === 'string') {
        artifactNames.push(traceUploadStep.with.name);
      }
    }

    expect(new Set(artifactNames).size).toBe(expectedTraceUploads.length);
  });

  it('enforces forbidOnly in CI across all Playwright configs', () => {
    for (const configFile of [
      'playwright.config.ts',
      'playwright.static.config.ts',
      'playwright.storybook.config.ts',
    ] as const) {
      const configPath = path.join(process.cwd(), configFile);
      const source = fs.readFileSync(configPath, 'utf8');
      expect({
        configFile,
        enforcesForbidOnly: /^\s*forbidOnly:\s*!!process\.env\.CI,?\s*$/m.test(source),
      }).toEqual({
        configFile,
        enforcesForbidOnly: true,
      });
    }
  });
});
