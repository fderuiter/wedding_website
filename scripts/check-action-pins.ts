import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isMap, isPair, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import {
  conditionExcludesTrigger,
  extractLocalWorkflowCallTarget,
  getUntrustedWorkflowTriggers,
  permissionsHaveWriteScope,
  UntrustedTriggerInfo,
} from './action-pins/condition-parser';
import {
  CallerStepContext,
  collectScalarStrings,
  evaluateCallerStepPolicies,
  evaluateForbiddenGcpAuth,
  evaluateStepPolicies,
} from './action-pins/step-policy-evaluator';
import {
  findMapPair,
  getConditionString,
  getNodeLineNumber,
  getScalarString,
  PinnedActionOccurrence,
  VerifyUpstreamOptions,
  Violation,
} from './action-pins/types';
import { verifyUpstreamPins } from './action-pins/upstream-verifier';
import {
  resolveLocalCompositeActionManifest,
  validateUsesPair,
} from './action-pins/uses-validator';

const WORKFLOWS_DIR = path.join(process.cwd(), '.github', 'workflows');

const REMEDIATION_STEPS = [
  'All workflow files in .github/workflows/ must be valid YAML 1.2 with zero\n   parser errors or unresolved tag warnings (quote conditionals starting with "!").',
  'All third-party GitHub Actions and reusable workflows must be pinned to full\n   40-character commit SHAs reachable from an upstream tag or branch.',
  'Every third-party uses: directive must include an inline "# v..." version comment:\n   uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  'Local workflow and composite action references (starting with ./) do not require commit SHAs, and composite actions in .github/actions/**/action.yml must also pin third-party actions to 40-character commit SHAs.',
  'Concurrency blocks must never declare the unsupported "queue" key (GitHub Actions only supports "group" and "cancel-in-progress").',
  'Every job invoking actions/deploy-pages (directly or via local composite actions) must set concurrency: { group: github-pages, cancel-in-progress: false }.',
  'deploy.yml must define a top-level non-canceling concurrency block (group + cancel-in-progress: false) to serialize overlapping release runs.',
  'Workflows must authenticate to Google Cloud via keyless OIDC Workload Identity Federation (vars.GCP_WORKLOAD_IDENTITY_PROVIDER and vars.GCP_SERVICE_ACCOUNT) and must never declare, forward, or consume GCP_SA_KEY or credentials_json.',
  'Every runs-on job must declare an integer "timeout-minutes" between 1 and 60 (reusable workflow caller jobs with uses: and no runs-on are exempt), and any step "timeout-minutes" must be an integer strictly less than its enclosing job "timeout-minutes".',
  'Step "run" scripts and "actions/github-script" "with.script" blocks must bind GitHub Actions expressions via "env:" (reading "process.env" in github-script) instead of interpolating "${{ ... }}" directly.',
  'Jobs triggered directly or via local workflow_call by untrusted events (pull_request, pull_request_target, workflow_run) must not execute actions/checkout, npm, repository scripts, or unguarded crazy-max/ghaction-github-runtime while holding write permissions (including across local composite actions).',
  'Reusable workflow callers must pass minimal explicit secret maps instead of "secrets: inherit", and workflow_call.secrets must omit unused secret declarations.',
  'Every "docker login" command and "docker/login-action" step must isolate credentials to a temporary DOCKER_CONFIG directory (mktemp -d) and delete it before later steps run.',
  'publish-artifact.yml (including local composite actions it invokes) must isolate BuildKit GHA cache scopes under "release-*" and validate cache tar archives before extraction; webhook curl calls must never follow redirects (--location / -L).',
  'All workflow and composite action "npm ci" / "npm install" commands must pass "--ignore-scripts", callers of "./.github/actions/setup-node-deps" must never set "ignore-scripts: \'false\'", and workflows must never invoke "npx --yes" or "npx -y".',
];

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ScopedCompositeFilter {
  scopedPaths: Set<string>;
  reachingPaths: Set<string>;
}

function buildWorkflowTriggerInfos(
  onNode: unknown,
  propagatedTriggers: UntrustedTriggerInfo[]
): UntrustedTriggerInfo[] {
  const directTriggers = getUntrustedWorkflowTriggers(onNode);
  const triggerInfos: UntrustedTriggerInfo[] = directTriggers.map((trigger) => ({
    trigger,
    viaWorkflowCall: false,
  }));
  for (const prop of propagatedTriggers) {
    if (!triggerInfos.some((existing) => existing.trigger === prop.trigger)) {
      triggerInfos.push(prop);
    }
  }
  return triggerInfos;
}

function evaluateAstPolicies(
  doc: ReturnType<typeof parseDocument>,
  lineCounter: LineCounter,
  lines: string[],
  relPath: string,
  fileName: string,
  violations: Violation[],
  pinnedOccurrences: PinnedActionOccurrence[],
  propagatedTriggers: UntrustedTriggerInfo[] = [],
  baseDir?: string,
  compositeRecordCache?: Map<string, ParsedWorkflowRecord>,
  seenCallerViolations?: Set<string>
): void {
  if (!isMap(doc.contents)) {
    return;
  }

  const addAstViolation = (
    node: unknown,
    actionRef: string,
    reason: string
  ): void => {
    const lineNumber = getNodeLineNumber(node, lineCounter);
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent: (lines[lineNumber - 1] ?? '').trim(),
      actionRef,
      reason,
    });
  };

  const checkConcurrencyPolicy = (
    concurrencyNode: unknown,
    scopeRef: string
  ): void => {
    if (concurrencyNode === undefined || concurrencyNode === null) {
      return;
    }

    const queuePair = isMap(concurrencyNode)
      ? findMapPair(concurrencyNode, 'queue')
      : undefined;
    if (queuePair) {
      addAstViolation(
        queuePair.value ?? queuePair.key ?? concurrencyNode,
        scopeRef,
        `Unsupported ${scopeRef}.queue key; GitHub Actions does not support "concurrency.queue" (use "group" and "cancel-in-progress" only).`
      );
    }
  };

  const onNode: unknown = doc.contents.get('on', true);
  const triggerInfos = buildWorkflowTriggerInfos(onNode, propagatedTriggers);
  const topPermissionsNode: unknown = doc.contents.get('permissions', true);
  const topConcurrencyNode: unknown = doc.contents.get('concurrency', true);

  checkConcurrencyPolicy(topConcurrencyNode, 'concurrency');

  // Rule: deploy.yml must define a top-level non-canceling concurrency block
  if (fileName === 'deploy.yml') {
    if (!isMap(topConcurrencyNode)) {
      addAstViolation(
        doc.contents,
        'concurrency',
        'deploy.yml must define a top-level non-canceling "concurrency:" block with a non-empty "group" and "cancel-in-progress: false" to prevent overlapping release runs.'
      );
    } else {
      const groupPair = findMapPair(topConcurrencyNode, 'group');
      const groupVal = getScalarString(groupPair?.value)?.trim() ?? '';
      if (!groupVal) {
        addAstViolation(
          groupPair?.key ?? topConcurrencyNode,
          'concurrency.group',
          'deploy.yml top-level "concurrency.group" must be a non-empty string.'
        );
      }
      const cancelPair = findMapPair(topConcurrencyNode, 'cancel-in-progress');
      const cancelVal: unknown = cancelPair?.value;
      if (!(isScalar(cancelVal) && cancelVal.value === false)) {
        addAstViolation(
          cancelPair?.value ?? cancelPair?.key ?? topConcurrencyNode,
          'concurrency.cancel-in-progress',
          'deploy.yml top-level concurrency must set "cancel-in-progress: false" so overlapping runs queue without aborting active deployments.'
        );
      }
    }
  }

  // Rule: Ban static Google Cloud service account keys (GCP_SA_KEY / credentials_json) across all workflows
  evaluateForbiddenGcpAuth(doc.contents, {
    lineCounter,
    lines,
    relPath,
    violations,
  });

  // Rule: workflow_call.secrets must not declare unused secrets
  const jobsNode: unknown = doc.contents.get('jobs', true);
  if (isMap(onNode)) {
    const workflowCallNode: unknown = onNode.get('workflow_call', true);
    if (isMap(workflowCallNode)) {
      const secretsDeclNode: unknown = workflowCallNode.get('secrets', true);
      if (isMap(secretsDeclNode)) {
        const jobsScalarStrings = collectScalarStrings(jobsNode);
        for (const pair of secretsDeclNode.items) {
          if (isPair(pair) && isScalar(pair.key) && typeof pair.key.value === 'string') {
            const secretName = pair.key.value.trim();
            if (!secretName) {
              continue;
            }
            const secretRefPattern = new RegExp(
              `\\bsecrets\\.${escapeRegExp(secretName)}\\b|\\bsecrets\\[\\s*['"]${escapeRegExp(secretName)}['"]\\s*\\]`
            );
            const isReferencedInJobs = jobsScalarStrings.some((str) =>
              secretRefPattern.test(str)
            );
            if (!isReferencedInJobs) {
              addAstViolation(
                pair.key,
                `on.workflow_call.secrets.${secretName}`,
                `Reusable workflow secret "${secretName}" is declared under workflow_call.secrets in ${fileName} but never referenced in jobs.`
              );
            }
          }
        }
      }
    }
  }

  // Rule: rollback_environment must not appear under workflow_dispatch.inputs outside rollback.yml
  if (fileName !== 'rollback.yml' && isMap(onNode)) {
    const dispatchNode: unknown = onNode.get('workflow_dispatch', true);
    if (isMap(dispatchNode)) {
      const inputsNode: unknown = dispatchNode.get('inputs', true);
      if (isMap(inputsNode)) {
        for (const pair of inputsNode.items) {
          if (
            isPair(pair) &&
            isScalar(pair.key) &&
            pair.key.value === 'rollback_environment'
          ) {
            addAstViolation(
              pair.key,
              'workflow_dispatch.inputs.rollback_environment',
              '"rollback_environment" must not be exposed on workflow_dispatch inputs; restrict rollback environment overrides to workflow_call or rollback.yml.'
            );
          }
        }
      }
    }
  }

  if (!isMap(jobsNode)) {
    return;
  }

  for (const jobPair of jobsNode.items) {
    if (!isPair(jobPair) || !isScalar(jobPair.key) || !isMap(jobPair.value)) {
      continue;
    }
    const jobId = String(jobPair.key.value);
    const jobMap = jobPair.value;

    const jobUsesPair = findMapPair(jobMap, 'uses');
    if (jobUsesPair) {
      validateUsesPair(
        jobUsesPair,
        `jobs.${jobId}.uses`,
        lineCounter,
        lines,
        relPath,
        violations,
        pinnedOccurrences,
        baseDir
      );
    }

    const jobSecretsPair = findMapPair(jobMap, 'secrets');
    if (jobSecretsPair) {
      const secretsScalar = getScalarString(jobSecretsPair.value)?.trim();
      if (secretsScalar === 'inherit') {
        addAstViolation(
          jobSecretsPair.value ?? jobSecretsPair.key,
          `jobs.${jobId}.secrets`,
          `Job "${jobId}" uses "secrets: inherit"; pass only minimal explicit secrets required by the called reusable workflow.`
        );
      }
    }

    const jobEnvNode: unknown = jobMap.get('env', true);

    const jobIfNode: unknown = jobMap.get('if', true);
    const jobIf = getConditionString(jobIfNode);
    if (jobIf && /\bsecrets(?:\.[A-Za-z0-9_]+|\[)/.test(jobIf)) {
      addAstViolation(
        jobIfNode ?? jobPair.key,
        `jobs.${jobId}.if`,
        `Job "${jobId}" references the "secrets" context inside "if:", which GitHub Actions rejects at workflow parse time; pass secrets through a step env/output instead.`
      );
    }
    const jobPermissionsNode: unknown = jobMap.has('permissions')
      ? jobMap.get('permissions', true)
      : topPermissionsNode;
    const jobHasWritePermissions = permissionsHaveWriteScope(jobPermissionsNode);

    const jobConcurrencyNode: unknown = jobMap.get('concurrency', true);
    checkConcurrencyPolicy(
      jobConcurrencyNode,
      `jobs.${jobId}.concurrency`
    );
    const effectiveJobConcurrency: unknown = jobMap.has('concurrency')
      ? jobConcurrencyNode
      : topConcurrencyNode;

    // Rule: Every runs-on job must declare an integer timeout-minutes between 1 and 60
    let validJobTimeoutMinutes: number | null = null;
    if (jobMap.has('runs-on')) {
      const timeoutPair = findMapPair(jobMap, 'timeout-minutes');
      if (!timeoutPair) {
        addAstViolation(
          jobPair.key,
          `jobs.${jobId}.timeout-minutes`,
          `Job "${jobId}" with runs-on must set an explicit integer "timeout-minutes" between 1 and 60 to prevent 6-hour hung runner locks.`
        );
      } else {
        const timeoutNode: unknown = timeoutPair.value;
        if (
          isScalar(timeoutNode) &&
          typeof timeoutNode.value === 'number' &&
          Number.isInteger(timeoutNode.value) &&
          timeoutNode.value >= 1 &&
          timeoutNode.value <= 60
        ) {
          validJobTimeoutMinutes = timeoutNode.value;
        } else {
          const formattedActual = isScalar(timeoutNode)
            ? JSON.stringify(timeoutNode.value)
            : 'non-scalar value';
          addAstViolation(
            timeoutPair.key ?? timeoutNode ?? jobPair.key,
            `jobs.${jobId}.timeout-minutes`,
            `Job "${jobId}" must set "timeout-minutes" to an integer between 1 and 60 (got ${formattedActual}).`
          );
        }
      }
    }

    // Rule: jobs.<id>.environment referencing rollback_environment outside rollback.yml must guard on workflow_call
    if (fileName !== 'rollback.yml' && jobMap.has('environment')) {
      const envNode: unknown = jobMap.get('environment', true);
      const envExpr = isScalar(envNode)
        ? getScalarString(envNode)
        : isMap(envNode)
          ? getScalarString(envNode.get('name', true))
          : null;
      if (
        envExpr &&
        envExpr.includes('rollback_environment') &&
        !/github\.event_name\s*==\s*['"]workflow_call['"]/.test(envExpr)
      ) {
        addAstViolation(
          envNode,
          `jobs.${jobId}.environment`,
          `Job "${jobId}" environment references rollback_environment without guarding on "github.event_name == 'workflow_call'".`
        );
      }
    }

    const stepsNode: unknown = jobMap.get('steps', true);
    if (!isSeq(stepsNode)) {
      continue;
    }

    for (let stepIdx = 0; stepIdx < stepsNode.items.length; stepIdx += 1) {
      const stepNode: unknown = stepsNode.items[stepIdx];
      if (!isMap(stepNode)) {
        continue;
      }

      const stepTimeoutPair = findMapPair(stepNode, 'timeout-minutes');
      if (stepTimeoutPair) {
        const stepTimeoutNode: unknown = stepTimeoutPair.value;
        if (
          isScalar(stepTimeoutNode) &&
          typeof stepTimeoutNode.value === 'number' &&
          Number.isInteger(stepTimeoutNode.value) &&
          stepTimeoutNode.value >= 1 &&
          stepTimeoutNode.value <= 60
        ) {
          if (
            validJobTimeoutMinutes !== null &&
            stepTimeoutNode.value >= validJobTimeoutMinutes
          ) {
            addAstViolation(
              stepTimeoutPair.key ?? stepTimeoutNode ?? stepNode,
              `jobs.${jobId}.steps[${stepIdx}].timeout-minutes`,
              `Step ${stepIdx + 1} in job "${jobId}" sets "timeout-minutes: ${stepTimeoutNode.value}", which must be strictly less than enclosing job "timeout-minutes: ${validJobTimeoutMinutes}".`
            );
          }
        } else {
          const formattedStepTimeout = isScalar(stepTimeoutNode)
            ? JSON.stringify(stepTimeoutNode.value)
            : 'non-scalar value';
          addAstViolation(
            stepTimeoutPair.key ?? stepTimeoutNode ?? stepNode,
            `jobs.${jobId}.steps[${stepIdx}].timeout-minutes`,
            `Step ${stepIdx + 1} in job "${jobId}" must set "timeout-minutes" to an integer between 1 and 60 (got ${formattedStepTimeout}).`
          );
        }
      }

      const {
        usesRaw,
        usesNode,
        withNode,
        runNode,
        runScript,
        stepEnvNode,
      } = evaluateStepPolicies({
        stepNode,
        stepsItems: stepsNode.items,
        stepIdx,
        scopeKind: 'workflow',
        scopePrefix: `jobs.${jobId}`,
        stepPrefix: `jobs.${jobId}.steps[${stepIdx}]`,
        subjectLabel: `Job "${jobId}"`,
        fileLabel: fileName,
        lineCounter,
        lines,
        relPath,
        violations,
        pinnedOccurrences,
        parentEnvNode: jobEnvNode,
        baseDir,
      });

      const stepIfNode: unknown = stepNode.get('if', true);
      const stepIf = getConditionString(stepIfNode);
      if (stepIf && /\bsecrets(?:\.[A-Za-z0-9_]+|\[)/.test(stepIf)) {
        addAstViolation(
          stepIfNode ?? stepNode,
          `jobs.${jobId}.steps[${stepIdx}].if`,
          `Step ${stepIdx + 1} in job "${jobId}" references the "secrets" context inside "if:", which GitHub Actions rejects at workflow parse time; pass secrets through a step env/output instead.`
        );
      }

      const callerContext: CallerStepContext = {
        triggerInfos,
        hasWritePermissions: jobHasWritePermissions,
        effectiveJobConcurrency,
        callerWorkflowFileName: fileName,
        callerWorkflowRelPath: relPath,
        callerJobId: jobId,
        callerConditions: [jobIf],
        compositeChain: [],
      };

      evaluateCallerStepPolicies({
        stepNode,
        stepPrefix: `jobs.${jobId}.steps[${stepIdx}]`,
        usesRaw,
        usesNode,
        withNode,
        runNode,
        runScript,
        stepEnvNode,
        stepIf,
        callerContext,
        lineCounter,
        lines,
        relPath,
        violations,
        seenViolationKeys: seenCallerViolations,
      });

      const localCompositeManifest = resolveLocalCompositeActionManifest(
        usesRaw,
        baseDir
      );
      if (localCompositeManifest && baseDir) {
        evaluateCompositeActionInCallerContext(
          localCompositeManifest,
          {
            ...callerContext,
            callerConditions: [jobIf, stepIf],
          },
          new Set<string>(),
          compositeRecordCache ?? new Map<string, ParsedWorkflowRecord>(),
          violations,
          seenCallerViolations ?? new Set<string>(),
          baseDir
        );
      }
    }
  }
}

interface ParsedWorkflowRecord {
  fileName: string;
  filePath: string;
  relPath: string;
  baseDir: string;
  lines: string[];
  lineCounter: LineCounter;
  doc: ReturnType<typeof parseDocument>;
  directTriggers: Set<string>;
  propagatedTriggers: Map<string, string>;
}

interface LocalWorkflowCallEdge {
  callerFile: string;
  targetFile: string;
  callerJobIf: string | null;
}

function parseWorkflowRecord(
  filePath: string,
  baseDir: string = process.cwd()
): ParsedWorkflowRecord {
  const relPath = path.relative(baseDir, filePath).replace(/\\/g, '/');
  const fileName = path.basename(filePath);
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);

  const lineCounter = new LineCounter();
  const doc = parseDocument(content, {
    version: '1.2',
    strict: true,
    lineCounter,
  });

  const onNode: unknown = isMap(doc.contents) ? doc.contents.get('on', true) : undefined;
  const directTriggers = new Set<string>(getUntrustedWorkflowTriggers(onNode));

  return {
    fileName,
    filePath,
    relPath,
    baseDir,
    lines,
    lineCounter,
    doc,
    directTriggers,
    propagatedTriggers: new Map<string, string>(),
  };
}

function extractLocalCallEdges(record: ParsedWorkflowRecord): LocalWorkflowCallEdge[] {
  if (!isMap(record.doc.contents)) {
    return [];
  }
  const jobsNode: unknown = record.doc.contents.get('jobs', true);
  if (!isMap(jobsNode)) {
    return [];
  }
  const edges: LocalWorkflowCallEdge[] = [];
  for (const jobPair of jobsNode.items) {
    if (!isPair(jobPair) || !isScalar(jobPair.key) || !isMap(jobPair.value)) {
      continue;
    }
    const jobMap = jobPair.value;
    const jobUsesPair = findMapPair(jobMap, 'uses');
    if (!jobUsesPair) {
      continue;
    }
    const usesVal = getScalarString(jobUsesPair.value);
    if (!usesVal) {
      continue;
    }
    const targetFile = extractLocalWorkflowCallTarget(usesVal);
    if (!targetFile) {
      continue;
    }
    const callerJobIf = getConditionString(jobMap.get('if', true));
    edges.push({
      callerFile: record.fileName,
      targetFile,
      callerJobIf,
    });
  }
  return edges;
}

function propagateUntrustedTriggersAcrossWorkflows(
  records: ParsedWorkflowRecord[]
): void {
  const recordByFile = new Map<string, ParsedWorkflowRecord>();
  for (const record of records) {
    recordByFile.set(record.fileName, record);
  }
  const edges = records.flatMap((record) => extractLocalCallEdges(record));
  let changed = true;
  while (changed) {
    changed = false;
    for (const edge of edges) {
      const caller = recordByFile.get(edge.callerFile);
      const callee = recordByFile.get(edge.targetFile);
      if (!caller || !callee) {
        continue;
      }
      const activeCallerTriggers = new Set<string>([
        ...caller.directTriggers,
        ...caller.propagatedTriggers.keys(),
      ]);
      for (const trigger of activeCallerTriggers) {
        const callerViaWorkflowCall = !caller.directTriggers.has(trigger);
        if (
          conditionExcludesTrigger(edge.callerJobIf, trigger, {
            viaWorkflowCall: callerViaWorkflowCall,
          })
        ) {
          continue;
        }
        if (
          !callee.directTriggers.has(trigger) &&
          !callee.propagatedTriggers.has(trigger)
        ) {
          const chainPrefix = caller.directTriggers.has(trigger)
            ? caller.fileName
            : `${caller.propagatedTriggers.get(trigger)} -> ${caller.fileName}`;
          callee.propagatedTriggers.set(trigger, chainPrefix);
          changed = true;
        }
      }
    }
  }
}

function evaluateCompositeActionRecord(
  record: ParsedWorkflowRecord,
  violations: Violation[],
  pinnedOccurrences: PinnedActionOccurrence[]
): void {
  for (const err of record.doc.errors) {
    const lineNumber = err.linePos?.[0]?.line ?? 1;
    const summary = err.message.split(/\r?\n/)[0].trim();
    violations.push({
      filePath: record.relPath,
      lineNumber,
      lineContent: (record.lines[lineNumber - 1] ?? '').trim(),
      actionRef: err.code,
      reason: `YAML 1.2 parse error (${err.code}): ${summary}`,
    });
  }

  for (const warn of record.doc.warnings) {
    const lineNumber = warn.linePos?.[0]?.line ?? 1;
    const summary = warn.message.split(/\r?\n/)[0].trim();
    violations.push({
      filePath: record.relPath,
      lineNumber,
      lineContent: (record.lines[lineNumber - 1] ?? '').trim(),
      actionRef: warn.code,
      reason: `YAML 1.2 warning (${warn.code}): ${summary}`,
    });
  }

  if (!isMap(record.doc.contents)) {
    return;
  }

  evaluateForbiddenGcpAuth(record.doc.contents, {
    lineCounter: record.lineCounter,
    lines: record.lines,
    relPath: record.relPath,
    violations,
  });

  const runsNode: unknown = record.doc.contents.get('runs', true);
  if (!isMap(runsNode)) {
    return;
  }
  const stepsNode: unknown = runsNode.get('steps', true);
  if (!isSeq(stepsNode)) {
    return;
  }

  for (let stepIdx = 0; stepIdx < stepsNode.items.length; stepIdx += 1) {
    const stepNode: unknown = stepsNode.items[stepIdx];
    if (!isMap(stepNode)) {
      continue;
    }

    evaluateStepPolicies({
      stepNode,
      stepsItems: stepsNode.items,
      stepIdx,
      scopeKind: 'composite',
      scopePrefix: 'runs',
      stepPrefix: `runs.steps[${stepIdx}]`,
      subjectLabel: 'Composite action step',
      fileLabel: record.relPath,
      lineCounter: record.lineCounter,
      lines: record.lines,
      relPath: record.relPath,
      violations,
      pinnedOccurrences,
      baseDir: record.baseDir,
    });
  }
}

function discoverCompositeActionFiles(actionsDir: string): string[] {
  if (!fs.existsSync(actionsDir)) {
    return [];
  }
  const results: string[] = [];

  const walk = (dirPath: string): void => {
    let entries: string[];
    try {
      entries = fs.readdirSync(dirPath).sort();
    } catch {
      // Ignore unreadable directories
      return;
    }

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry);
      try {
        const stats = fs.lstatSync(entryPath);
        if (stats.isSymbolicLink()) {
          continue;
        }
        if (stats.isDirectory()) {
          walk(entryPath);
        } else if (
          stats.isFile() &&
          (entry === 'action.yml' || entry === 'action.yaml')
        ) {
          results.push(entryPath);
        }
      } catch {
        // Ignore unreadable entries
      }
    }
  };

  walk(actionsDir);
  return results.sort();
}

function getOrParseCompositeRecord(
  manifestPath: string,
  baseDir: string,
  cache: Map<string, ParsedWorkflowRecord>
): ParsedWorkflowRecord | null {
  const canonicalPath = path.resolve(manifestPath);
  const cached = cache.get(canonicalPath);
  if (cached) {
    return cached;
  }
  try {
    const parsed = parseWorkflowRecord(canonicalPath, baseDir);
    cache.set(canonicalPath, parsed);
    return parsed;
  } catch {
    return null;
  }
}

function extractDirectCompositeTargets(record: ParsedWorkflowRecord): string[] {
  if (!isMap(record.doc.contents)) {
    return [];
  }
  const runsNode: unknown = record.doc.contents.get('runs', true);
  if (!isMap(runsNode)) {
    return [];
  }
  const stepsNode: unknown = runsNode.get('steps', true);
  if (!isSeq(stepsNode)) {
    return [];
  }
  const targets: string[] = [];
  for (const stepNode of stepsNode.items) {
    if (!isMap(stepNode)) {
      continue;
    }
    const usesVal = getScalarString(stepNode.get('uses', true));
    if (!usesVal) {
      continue;
    }
    const resolved = resolveLocalCompositeActionManifest(usesVal, record.baseDir);
    if (resolved) {
      targets.push(path.resolve(resolved));
    }
  }
  return targets;
}

function findCompositeActionsReachingTargets(
  scopedPaths: Set<string>,
  compositeRecordCache: Map<string, ParsedWorkflowRecord>
): Set<string> {
  const reverseEdges = new Map<string, Set<string>>();
  for (const [parentPath, record] of compositeRecordCache.entries()) {
    for (const childPath of extractDirectCompositeTargets(record)) {
      let parents = reverseEdges.get(childPath);
      if (!parents) {
        parents = new Set<string>();
        reverseEdges.set(childPath, parents);
      }
      parents.add(parentPath);
    }
  }

  const reaching = new Set<string>();
  const queue: string[] = [];
  for (const scopedPath of scopedPaths) {
    const canonical = path.resolve(scopedPath);
    if (!reaching.has(canonical)) {
      reaching.add(canonical);
      queue.push(canonical);
    }
  }

  while (queue.length > 0) {
    const current = queue.shift()!;
    const parents = reverseEdges.get(current);
    if (!parents) {
      continue;
    }
    for (const parent of parents) {
      if (!reaching.has(parent)) {
        reaching.add(parent);
        queue.push(parent);
      }
    }
  }

  return reaching;
}

function evaluateCompositeActionInCallerContext(
  manifestPath: string,
  callerContext: CallerStepContext,
  activeCallStack: Set<string>,
  compositeRecordCache: Map<string, ParsedWorkflowRecord>,
  violations: Violation[],
  seenCallerViolations: Set<string>,
  baseDir: string,
  scopedFilter?: ScopedCompositeFilter,
  passedThroughScoped = false
): void {
  const canonicalPath = path.resolve(manifestPath);
  if (activeCallStack.has(canonicalPath)) {
    return;
  }
  if (
    scopedFilter &&
    !passedThroughScoped &&
    !scopedFilter.reachingPaths.has(canonicalPath)
  ) {
    return;
  }

  const record = getOrParseCompositeRecord(
    canonicalPath,
    baseDir,
    compositeRecordCache
  );
  if (!record || !isMap(record.doc.contents)) {
    return;
  }

  const runsNode: unknown = record.doc.contents.get('runs', true);
  if (!isMap(runsNode)) {
    return;
  }
  const stepsNode: unknown = runsNode.get('steps', true);
  if (!isSeq(stepsNode)) {
    return;
  }

  const nowInScope =
    !scopedFilter ||
    passedThroughScoped ||
    scopedFilter.scopedPaths.has(canonicalPath);

  activeCallStack.add(canonicalPath);
  try {
    const nextChain = [...callerContext.compositeChain, record.relPath];
    const stepCallerContext: CallerStepContext = {
      ...callerContext,
      compositeChain: nextChain,
    };

    for (let stepIdx = 0; stepIdx < stepsNode.items.length; stepIdx += 1) {
      const stepNode: unknown = stepsNode.items[stepIdx];
      if (!isMap(stepNode)) {
        continue;
      }

      const stepUsesPair = findMapPair(stepNode, 'uses');
      const usesNode: unknown = stepUsesPair?.value;
      const usesRaw = getScalarString(usesNode)?.trim() ?? '';
      const withNode: unknown = stepNode.get('with', true);
      const runNode: unknown = stepNode.get('run', true);
      const runScript = getScalarString(runNode);
      const stepEnvNode: unknown = stepNode.get('env', true);
      const stepIf = getConditionString(stepNode.get('if', true));

      if (nowInScope) {
        evaluateCallerStepPolicies({
          stepNode,
          stepPrefix: `runs.steps[${stepIdx}]`,
          usesRaw,
          usesNode,
          withNode,
          runNode,
          runScript,
          stepEnvNode,
          stepIf,
          callerContext: stepCallerContext,
          lineCounter: record.lineCounter,
          lines: record.lines,
          relPath: record.relPath,
          violations,
          seenViolationKeys: seenCallerViolations,
        });
      }

      const nestedManifest = resolveLocalCompositeActionManifest(
        usesRaw,
        record.baseDir
      );
      if (nestedManifest) {
        evaluateCompositeActionInCallerContext(
          nestedManifest,
          {
            ...stepCallerContext,
            callerConditions: [...callerContext.callerConditions, stepIf],
          },
          activeCallStack,
          compositeRecordCache,
          violations,
          seenCallerViolations,
          record.baseDir,
          scopedFilter,
          nowInScope
        );
      }
    }
  } finally {
    activeCallStack.delete(canonicalPath);
  }
}

function evaluateWorkflowCompositeCallersOnly(
  record: ParsedWorkflowRecord,
  scopedFilter: ScopedCompositeFilter,
  compositeRecordCache: Map<string, ParsedWorkflowRecord>,
  violations: Violation[],
  seenCallerViolations: Set<string>
): void {
  if (!isMap(record.doc.contents)) {
    return;
  }

  const jobsNode: unknown = record.doc.contents.get('jobs', true);
  if (!isMap(jobsNode)) {
    return;
  }

  const onNode: unknown = record.doc.contents.get('on', true);
  const propagatedList: UntrustedTriggerInfo[] = Array.from(
    record.propagatedTriggers.entries()
  ).map(([trigger, callerChain]) => ({
    trigger,
    viaWorkflowCall: true,
    callerChain,
  }));
  const triggerInfos = buildWorkflowTriggerInfos(onNode, propagatedList);
  const topPermissionsNode: unknown = record.doc.contents.get('permissions', true);
  const topConcurrencyNode: unknown = record.doc.contents.get('concurrency', true);

  for (const jobPair of jobsNode.items) {
    if (!isPair(jobPair) || !isScalar(jobPair.key) || !isMap(jobPair.value)) {
      continue;
    }
    const jobId = String(jobPair.key.value);
    const jobMap = jobPair.value;
    const stepsNode: unknown = jobMap.get('steps', true);
    if (!isSeq(stepsNode)) {
      continue;
    }

    const jobIf = getConditionString(jobMap.get('if', true));
    const jobPermissionsNode: unknown = jobMap.has('permissions')
      ? jobMap.get('permissions', true)
      : topPermissionsNode;
    const jobHasWritePermissions = permissionsHaveWriteScope(jobPermissionsNode);
    const effectiveJobConcurrency: unknown = jobMap.has('concurrency')
      ? jobMap.get('concurrency', true)
      : topConcurrencyNode;

    for (const stepNode of stepsNode.items) {
      if (!isMap(stepNode)) {
        continue;
      }
      const usesRaw = getScalarString(stepNode.get('uses', true))?.trim() ?? '';
      if (!usesRaw) {
        continue;
      }
      const localCompositeManifest = resolveLocalCompositeActionManifest(
        usesRaw,
        record.baseDir
      );
      if (!localCompositeManifest) {
        continue;
      }
      const canonicalManifest = path.resolve(localCompositeManifest);
      if (!scopedFilter.reachingPaths.has(canonicalManifest)) {
        continue;
      }
      const stepIf = getConditionString(stepNode.get('if', true));
      evaluateCompositeActionInCallerContext(
        canonicalManifest,
        {
          triggerInfos,
          hasWritePermissions: jobHasWritePermissions,
          effectiveJobConcurrency,
          callerWorkflowFileName: record.fileName,
          callerWorkflowRelPath: record.relPath,
          callerJobId: jobId,
          callerConditions: [jobIf, stepIf],
          compositeChain: [],
        },
        new Set<string>(),
        compositeRecordCache,
        violations,
        seenCallerViolations,
        record.baseDir,
        scopedFilter,
        false
      );
    }
  }
}

function evaluateWorkflowRecord(
  record: ParsedWorkflowRecord,
  violations: Violation[],
  pinnedOccurrences: PinnedActionOccurrence[],
  compositeRecordCache?: Map<string, ParsedWorkflowRecord>,
  seenCallerViolations?: Set<string>
): void {
  for (const err of record.doc.errors) {
    const lineNumber = err.linePos?.[0]?.line ?? 1;
    const summary = err.message.split(/\r?\n/)[0].trim();
    violations.push({
      filePath: record.relPath,
      lineNumber,
      lineContent: (record.lines[lineNumber - 1] ?? '').trim(),
      actionRef: err.code,
      reason: `YAML 1.2 parse error (${err.code}): ${summary}`,
    });
  }

  for (const warn of record.doc.warnings) {
    const lineNumber = warn.linePos?.[0]?.line ?? 1;
    const summary = warn.message.split(/\r?\n/)[0].trim();
    violations.push({
      filePath: record.relPath,
      lineNumber,
      lineContent: (record.lines[lineNumber - 1] ?? '').trim(),
      actionRef: warn.code,
      reason: `YAML 1.2 warning (${warn.code}): ${summary}`,
    });
  }

  const propagatedList: UntrustedTriggerInfo[] = Array.from(
    record.propagatedTriggers.entries()
  ).map(([trigger, callerChain]) => ({
    trigger,
    viaWorkflowCall: true,
    callerChain,
  }));

  evaluateAstPolicies(
    record.doc,
    record.lineCounter,
    record.lines,
    record.relPath,
    record.fileName,
    violations,
    pinnedOccurrences,
    propagatedList,
    record.baseDir,
    compositeRecordCache,
    seenCallerViolations
  );
}

function resolveScopedWorkflowPaths(
  targetFiles: string[],
  cwd: string = process.cwd()
): { resolvedPaths: string[]; hasMissingTarget: boolean } {
  const seen = new Set<string>();
  const resolved: string[] = [];
  let hasMissingTarget = false;
  for (const rawFile of targetFiles) {
    const absPath = path.resolve(cwd, rawFile);
    if (seen.has(absPath)) {
      continue;
    }
    seen.add(absPath);
    try {
      if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
        resolved.push(absPath);
      } else {
        hasMissingTarget = true;
      }
    } catch {
      hasMissingTarget = true;
    }
  }
  return { resolvedPaths: resolved.sort(), hasMissingTarget };
}

function findReachableCalleeFiles(
  seedFiles: Iterable<string>,
  records: ParsedWorkflowRecord[]
): Set<string> {
  const edges = records.flatMap((record) => extractLocalCallEdges(record));
  const reachable = new Set<string>();
  const queue = Array.from(seedFiles);
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.callerFile === current && !reachable.has(edge.targetFile)) {
        reachable.add(edge.targetFile);
        queue.push(edge.targetFile);
      }
    }
  }
  return reachable;
}

function isPathInsideDir(filePath: string, dirPath: string): boolean {
  const rel = path.relative(path.resolve(dirPath), path.resolve(filePath));
  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  );
}

function collectActionPins(
  workflowsDir: string = WORKFLOWS_DIR,
  targetFiles?: string[]
): {
  workflowFiles: string[];
  violations: Violation[];
  pinnedOccurrences: PinnedActionOccurrence[];
} {
  const baseDir = path.resolve(workflowsDir, '..', '..');
  const actionsDir = path.resolve(path.dirname(workflowsDir), 'actions');
  const violations: Violation[] = [];
  const pinnedOccurrences: PinnedActionOccurrence[] = [];

  if (targetFiles && targetFiles.length > 0) {
    const { resolvedPaths, hasMissingTarget } = resolveScopedWorkflowPaths(
      targetFiles,
      baseDir
    );
    if (!hasMissingTarget) {
      const workflowFiles = resolvedPaths.map((absPath) =>
        path.relative(workflowsDir, absPath).replace(/\\/g, '/')
      );
      if (resolvedPaths.length === 0) {
        return { workflowFiles, violations, pinnedOccurrences };
      }

      const compositeActionPaths: string[] = [];
      const workflowPaths: string[] = [];
      for (const absPath of resolvedPaths) {
        if (isPathInsideDir(absPath, actionsDir)) {
          compositeActionPaths.push(absPath);
        } else {
          workflowPaths.push(absPath);
        }
      }

      const compositeRecordCache = new Map<string, ParsedWorkflowRecord>();
      const seenCallerViolations = new Set<string>();

      for (const actionFilePath of compositeActionPaths) {
        const canonicalActionPath = path.resolve(actionFilePath);
        const actionRecord = parseWorkflowRecord(canonicalActionPath, baseDir);
        compositeRecordCache.set(canonicalActionPath, actionRecord);
        evaluateCompositeActionRecord(actionRecord, violations, pinnedOccurrences);
      }

      const scopedWorkflowAbsSet = new Set(workflowPaths.map((p) => path.resolve(p)));
      const scopedWorkflowRecords = workflowPaths.map((absPath) =>
        parseWorkflowRecord(absPath, baseDir)
      );
      const peerWorkflowRecords: ParsedWorkflowRecord[] = [];
      if (fs.existsSync(workflowsDir)) {
        for (const entry of fs.readdirSync(workflowsDir).sort()) {
          if (!entry.endsWith('.yml') && !entry.endsWith('.yaml')) {
            continue;
          }
          const peerAbsPath = path.resolve(workflowsDir, entry);
          if (scopedWorkflowAbsSet.has(peerAbsPath)) {
            continue;
          }
          try {
            if (fs.statSync(peerAbsPath).isFile()) {
              const peer = parseWorkflowRecord(peerAbsPath, baseDir);
              if (peer.doc.errors.length === 0 && peer.doc.warnings.length === 0) {
                peerWorkflowRecords.push(peer);
              }
            }
          } catch {
            // Ignore unreadable peer workflow files during scoped checks
          }
        }
      }

      const allWorkflowRecords = [...scopedWorkflowRecords, ...peerWorkflowRecords];
      propagateUntrustedTriggersAcrossWorkflows(allWorkflowRecords);

      if (scopedWorkflowRecords.length > 0) {
        for (const record of scopedWorkflowRecords) {
          evaluateWorkflowRecord(
            record,
            violations,
            pinnedOccurrences,
            compositeRecordCache,
            seenCallerViolations
          );
        }

        const reachableCallees = findReachableCalleeFiles(
          scopedWorkflowRecords.map((r) => r.fileName),
          allWorkflowRecords
        );
        for (const peer of peerWorkflowRecords) {
          if (reachableCallees.has(peer.fileName) && peer.propagatedTriggers.size > 0) {
            evaluateWorkflowRecord(
              peer,
              violations,
              [],
              compositeRecordCache,
              seenCallerViolations
            );
          }
        }
      }

      if (compositeActionPaths.length > 0) {
        for (const peerActionPath of discoverCompositeActionFiles(actionsDir)) {
          getOrParseCompositeRecord(peerActionPath, baseDir, compositeRecordCache);
        }
        const scopedCompositePaths = new Set(
          compositeActionPaths.map((p) => path.resolve(p))
        );
        const reachingPaths = findCompositeActionsReachingTargets(
          scopedCompositePaths,
          compositeRecordCache
        );
        const scopedFilter: ScopedCompositeFilter = {
          scopedPaths: scopedCompositePaths,
          reachingPaths,
        };
        for (const workflowRecord of allWorkflowRecords) {
          evaluateWorkflowCompositeCallersOnly(
            workflowRecord,
            scopedFilter,
            compositeRecordCache,
            violations,
            seenCallerViolations
          );
        }
      }

      return { workflowFiles, violations, pinnedOccurrences };
    }
  }

  const files = fs.existsSync(workflowsDir) ? fs.readdirSync(workflowsDir).sort() : [];
  const workflowFiles = files.filter(
    (f) => f.endsWith('.yml') || f.endsWith('.yaml')
  );

  const records = workflowFiles.map((file) =>
    parseWorkflowRecord(path.join(workflowsDir, file), baseDir)
  );
  propagateUntrustedTriggersAcrossWorkflows(records);

  const compositeRecordCache = new Map<string, ParsedWorkflowRecord>();
  const seenCallerViolations = new Set<string>();
  const discoveredActionFiles = discoverCompositeActionFiles(actionsDir);
  for (const actionFilePath of discoveredActionFiles) {
    getOrParseCompositeRecord(actionFilePath, baseDir, compositeRecordCache);
  }

  for (const record of records) {
    evaluateWorkflowRecord(
      record,
      violations,
      pinnedOccurrences,
      compositeRecordCache,
      seenCallerViolations
    );
  }

  for (const actionFilePath of discoveredActionFiles) {
    const actionRecord = getOrParseCompositeRecord(
      actionFilePath,
      baseDir,
      compositeRecordCache
    );
    if (actionRecord) {
      evaluateCompositeActionRecord(actionRecord, violations, pinnedOccurrences);
    }
  }

  return { workflowFiles, violations, pinnedOccurrences };
}

export function checkActionPins(
  workflowsDir: string = WORKFLOWS_DIR,
  targetFiles?: string[]
): {
  workflowFiles: string[];
  violations: Violation[];
} {
  const { workflowFiles, violations } = collectActionPins(workflowsDir, targetFiles);
  return { workflowFiles, violations };
}

export async function verifyUpstreamActionPins(
  workflowsDir: string = WORKFLOWS_DIR,
  options: VerifyUpstreamOptions = {},
  targetFiles?: string[]
): Promise<{
  workflowFiles: string[];
  violations: Violation[];
  verifiedPins: number;
}> {
  const { workflowFiles, violations, pinnedOccurrences } = collectActionPins(
    workflowsDir,
    targetFiles
  );
  const verifiedPins = await verifyUpstreamPins(pinnedOccurrences, violations, options);

  return {
    workflowFiles,
    violations,
    verifiedPins,
  };
}

function reportViolationsAndExit(violations: Violation[]): never {
  console.error(
    `\n❌ Found ${violations.length} workflow YAML or action pin violation(s):\n`
  );
  violations.forEach((v, idx) => {
    console.error(`  [${idx + 1}] ${v.filePath}:${v.lineNumber}`);
    console.error(`      Line: "${v.lineContent}"`);
    console.error(`      Reason: ${v.reason}\n`);
  });

  const formattedRemediation = REMEDIATION_STEPS.map(
    (step, idx) => `${idx + 1}. ${step}`
  ).join('\n');

  console.error(`
================================================================================
ACTIONABLE REMEDIATION:
--------------------------------------------------------------------------------
${formattedRemediation}
================================================================================
`);
  process.exit(1);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const unknownArgs = args.filter(
    (arg) => arg !== '--verify-upstream' && !/\.ya?ml$/i.test(arg)
  );
  if (unknownArgs.length > 0) {
    console.error(`❌ Unknown option(s): ${unknownArgs.join(', ')}`);
    process.exit(1);
  }

  const fileArgs = args.filter((arg) => /\.ya?ml$/i.test(arg));
  const verifyUpstream = args.includes('--verify-upstream');
  console.log(
    verifyUpstream
      ? '🔍 Checking GitHub Actions workflow YAML 1.2 syntax, version comments, and upstream action pin SHAs...'
      : '🔍 Checking GitHub Actions workflow YAML 1.2 syntax, action pin SHAs, and version comments...'
  );

  if (fileArgs.length === 0 && !fs.existsSync(WORKFLOWS_DIR)) {
    console.error(`❌ Workflows directory not found at: ${WORKFLOWS_DIR}`);
    process.exit(1);
  }

  const scopedFiles = fileArgs.length > 0 ? fileArgs : undefined;

  if (verifyUpstream) {
    const { workflowFiles, violations, verifiedPins } = await verifyUpstreamActionPins(
      WORKFLOWS_DIR,
      {},
      scopedFiles
    );
    if (violations.length > 0) {
      reportViolationsAndExit(violations);
    }
    console.log(
      `✅ Workflow YAML 1.2 and upstream action pin validation passed! All ${workflowFiles.length} workflow file(s) parse cleanly and ${verifiedPins} unique action pin SHA(s) resolved upstream.`
    );
    process.exit(0);
  }

  const { workflowFiles, violations } = checkActionPins(WORKFLOWS_DIR, scopedFiles);
  if (violations.length > 0) {
    reportViolationsAndExit(violations);
  }

  console.log(
    `✅ Workflow YAML 1.2 and action pin validation passed! All ${workflowFiles.length} workflow file(s) parse cleanly and pin third-party actions to 40-character commit SHAs with version comments.`
  );
  process.exit(0);
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  (path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
    process.argv[1].endsWith('check-action-pins.ts') ||
    process.argv[1].endsWith('check-action-pins.js'));

if (isDirectExecution) {
  void main();
}
