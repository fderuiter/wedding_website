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
  services?: Record<string, unknown>;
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

function parseSetupPlaywrightSteps(): WorkflowStep[] {
  const actionPath = path.join(process.cwd(), '.github', 'actions', 'setup-playwright', 'action.yml');
  const rawYaml = fs.readFileSync(actionPath, 'utf8');
  const parsed = parseDocument(rawYaml, { version: '1.2', strict: true }).toJS() as {
    runs?: { steps?: WorkflowStep[] };
  };
  return parsed.runs?.steps ?? [];
}

describe('CI workflow database preflight gate & Chromium-only Playwright caching', () => {
  const jobs = parseCiWorkflowJobs();
  const setupPlaywrightSteps = parseSetupPlaywrightSteps();

  it('requires PostgreSQL reachability via CI_REQUIRE_DB in unit-test-db', () => {
    const unitTestDbSteps = jobs['unit-test-db']?.steps ?? [];
    const runTestsStep = unitTestDbSteps.find(
      (step) => step.run === 'npm run test:cov -- --selectProjects db-serial'
    );
    expect(runTestsStep).toBeDefined();
    expect(runTestsStep?.env?.CI_REQUIRE_DB).toBe('true');
  });

  it('scopes Playwright browser cache keys, OS deps, and timeout bounds strictly to Chromium across all Playwright CI jobs', () => {
    const cacheStep = setupPlaywrightSteps.find((step) => step.id === 'playwright-chromium-cache');
    expect(cacheStep).toBeDefined();
    expect(setupPlaywrightSteps.find((step) => step.id === 'playwright-cache')).toBeUndefined();
    expect(cacheStep?.with?.path).toBe('~/.cache/ms-playwright');
    expect(cacheStep?.with?.key).toBe(
      "${{ runner.os }}-playwright-chromium-${{ hashFiles('node_modules/playwright-core/package.json', 'node_modules/playwright-core/browsers.json') || hashFiles('package-lock.json') }}"
    );
    expect(cacheStep?.with?.['restore-keys']).toBeUndefined();

    const checkOsDepsStep = setupPlaywrightSteps.find((step) => step.id === 'playwright-os-deps');
    expect(checkOsDepsStep).toBeDefined();
    expect(checkOsDepsStep?.if).toBe(
      "steps.playwright-chromium-cache.outputs.cache-hit == 'true'"
    );
    expect(checkOsDepsStep?.run).toContain('npx playwright install-deps --dry-run chromium');

    const configureAptStep = setupPlaywrightSteps.find(
      (step) => step.run === 'bash scripts/configure-playwright-apt.sh'
    );
    expect(configureAptStep).toBeDefined();
    expect(configureAptStep?.if).toBe("steps.playwright-os-deps.outputs.installed != 'true'");

    const installBrowserStep = setupPlaywrightSteps.find(
      (step) => step.run === 'npx playwright install --with-deps chromium'
    );
    expect(installBrowserStep).toBeDefined();
    expect(installBrowserStep?.if).toBe(
      "steps.playwright-chromium-cache.outputs.cache-hit != 'true'"
    );

    const installDepsStep = setupPlaywrightSteps.find(
      (step) => step.run === 'npx playwright install-deps chromium'
    );
    expect(installDepsStep).toBeDefined();
    expect(installDepsStep?.if).toBe(
      "steps.playwright-chromium-cache.outputs.cache-hit == 'true' && steps.playwright-os-deps.outputs.installed != 'true'"
    );

    for (const step of setupPlaywrightSteps) {
      if (typeof step.run === 'string') {
        expect(step.run).not.toMatch(/^\s*npx playwright install --with-deps\s*$/m);
        expect(step.run).not.toMatch(/^\s*npx playwright install-deps\s*$/m);
      }
    }

    for (const jobId of ['static-export-build', 'e2e-test', 'pages-verify'] as const) {
      const steps = jobs[jobId]?.steps ?? [];
      const setupStep = steps.find(
        (step) => step.uses === './.github/actions/setup-playwright'
      );
      expect({ jobId, hasSetupPlaywrightAction: Boolean(setupStep) }).toEqual({
        jobId,
        hasSetupPlaywrightAction: true,
      });
      expect(setupStep?.['timeout-minutes']).toBe(8);
      expect(steps.find((step) => step.id === 'playwright-cache')).toBeUndefined();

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

  it('never restarts Docker via configure-docker-mirror in CI jobs that declare service containers', () => {
    for (const [jobId, job] of Object.entries(jobs)) {
      const hasServices = Boolean(job.services && Object.keys(job.services).length > 0);
      if (!hasServices) {
        continue;
      }
      const mirrorStep = (job.steps ?? []).find(
        (step) => step.uses === './.github/actions/configure-docker-mirror'
      );
      expect({ jobId, usesConfigureDockerMirror: Boolean(mirrorStep) }).toEqual({
        jobId,
        usesConfigureDockerMirror: false,
      });
    }

    for (const dockerJobId of ['build', 'container-arm64'] as const) {
      const steps = jobs[dockerJobId]?.steps ?? [];
      expect(
        steps.some((step) => step.uses === './.github/actions/configure-docker-mirror')
      ).toBe(true);
    }

    const actionPath = path.join(
      process.cwd(),
      '.github',
      'actions',
      'configure-docker-mirror',
      'action.yml'
    );
    const rawAction = fs.readFileSync(actionPath, 'utf8');
    const parsedAction = parseDocument(rawAction, { version: '1.2', strict: true }).toJS() as {
      runs?: { steps?: WorkflowStep[] };
    };
    const actionRunScript = (parsedAction.runs?.steps ?? [])
      .map((step) => step.run ?? '')
      .join('\n');

    expect(actionRunScript).toContain('index("https://mirror.gcr.io") != null');
    expect(actionRunScript).toContain('docker ps -q');
    expect(actionRunScript).toContain('Refusing to restart Docker daemon while containers are running');
  });
});
