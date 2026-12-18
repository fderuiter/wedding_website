import { isMap, isPair, isScalar, isSeq, LineCounter } from 'yaml';
import {
  conditionExcludesTrigger,
  UntrustedTriggerInfo,
} from './condition-parser';
import {
  findMapPair,
  getConditionString,
  getNodeLineNumber,
  getScalarString,
  PinnedActionOccurrence,
  Violation,
} from './types';
import { validateUsesPair } from './uses-validator';

interface AstViolationContext {
  lineCounter: LineCounter;
  lines: string[];
  relPath: string;
  violations: Violation[];
}

interface EvaluateStepPoliciesParams extends AstViolationContext {
  stepNode: unknown;
  stepsItems: unknown[];
  stepIdx: number;
  scopeKind: 'workflow' | 'composite';
  scopePrefix: string;
  stepPrefix: string;
  subjectLabel: string;
  fileLabel: string;
  pinnedOccurrences: PinnedActionOccurrence[];
  parentEnvNode?: unknown;
  baseDir?: string;
}

interface EvaluatedStepNodes {
  usesRaw: string;
  usesNode: unknown;
  withNode: unknown;
  runNode: unknown;
  runScript: string | null;
  stepEnvNode: unknown;
}

const FORBIDDEN_GCP_KEY_PATTERN = /\b(GCP_SA_KEY|credentials_json)\b/;

function pushAstViolation(
  ctx: AstViolationContext,
  node: unknown,
  actionRef: string,
  reason: string
): void {
  const lineNumber = getNodeLineNumber(node, ctx.lineCounter);
  ctx.violations.push({
    filePath: ctx.relPath,
    lineNumber,
    lineContent: (ctx.lines[lineNumber - 1] ?? '').trim(),
    actionRef,
    reason,
  });
}

export function collectScalarStrings(node: unknown, out: string[] = []): string[] {
  if (isScalar(node)) {
    const str = getScalarString(node);
    if (str !== null) {
      out.push(str);
    }
    return out;
  }
  if (isSeq(node)) {
    for (const item of node.items) {
      collectScalarStrings(item, out);
    }
    return out;
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      if (isPair(pair)) {
        collectScalarStrings(pair.key, out);
        collectScalarStrings(pair.value, out);
      }
    }
  }
  return out;
}

function getScopedDockerConfigBinding(envNode: unknown): string | null {
  if (!isMap(envNode) || !envNode.has('DOCKER_CONFIG')) {
    return null;
  }
  const val = getScalarString(envNode.get('DOCKER_CONFIG', true))?.trim() ?? '';
  if (!val || /^~\/\.docker\b|^\$HOME\/\.docker\b|^\$\{HOME\}\/\.docker\b/.test(val)) {
    return null;
  }
  return val;
}

function subsequentStepCleansDockerConfig(
  stepsItems: unknown[],
  fromIdx: number
): boolean {
  for (let idx = fromIdx + 1; idx < stepsItems.length; idx += 1) {
    const candidate = stepsItems[idx];
    if (!isMap(candidate)) {
      continue;
    }
    const candidateIf = getConditionString(candidate.get('if', true)) ?? '';
    const candidateRun = getScalarString(candidate.get('run', true)) ?? '';
    if (
      /\balways\s*\(\s*\)/.test(candidateIf) &&
      /\brm\s+-rf\b/.test(candidateRun) &&
      (/DOCKER_CONFIG/.test(candidateRun) ||
        Boolean(getScopedDockerConfigBinding(candidate.get('env', true))) ||
        (isMap(candidate.get('env', true)) &&
          collectScalarStrings(candidate.get('env', true)).some((s) =>
            /docker-config|DOCKER_CONFIG/i.test(s)
          )))
    ) {
      return true;
    }
  }
  return false;
}

export function evaluateForbiddenGcpAuth(
  node: unknown,
  ctx: AstViolationContext
): void {
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!isPair(pair)) {
        continue;
      }
      const keyStr = getScalarString(pair.key)?.trim() ?? '';
      if (keyStr === 'GCP_SA_KEY' || keyStr === 'credentials_json') {
        pushAstViolation(
          ctx,
          pair.key,
          keyStr,
          `Static Google Cloud key "${keyStr}" is prohibited in workflows; authenticate via keyless OIDC Workload Identity Federation (vars.GCP_WORKLOAD_IDENTITY_PROVIDER and vars.GCP_SERVICE_ACCOUNT) instead.`
        );
        continue;
      }
      evaluateForbiddenGcpAuth(pair.value, ctx);
    }
    return;
  }
  if (isSeq(node)) {
    for (const item of node.items) {
      evaluateForbiddenGcpAuth(item, ctx);
    }
    return;
  }
  if (isScalar(node)) {
    const str = getScalarString(node);
    if (str !== null) {
      const match = str.match(FORBIDDEN_GCP_KEY_PATTERN);
      if (match) {
        pushAstViolation(
          ctx,
          node,
          match[1],
          `Static Google Cloud key reference "${match[1]}" is prohibited in workflows; authenticate via keyless OIDC Workload Identity Federation (vars.GCP_WORKLOAD_IDENTITY_PROVIDER and vars.GCP_SERVICE_ACCOUNT) instead.`
        );
      }
    }
  }
}

export function evaluateStepPolicies(
  params: EvaluateStepPoliciesParams
): EvaluatedStepNodes {
  const {
    stepNode,
    stepsItems,
    stepIdx,
    scopeKind,
    scopePrefix,
    stepPrefix,
    subjectLabel,
    fileLabel,
    lineCounter,
    lines,
    relPath,
    violations,
    pinnedOccurrences,
    parentEnvNode,
    baseDir,
  } = params;

  if (!isMap(stepNode)) {
    return {
      usesRaw: '',
      usesNode: undefined,
      withNode: undefined,
      runNode: undefined,
      runScript: null,
      stepEnvNode: undefined,
    };
  }

  const stepUsesPair = findMapPair(stepNode, 'uses');
  const usesNode: unknown = stepUsesPair?.value;
  const usesRaw = stepUsesPair
    ? validateUsesPair(
      stepUsesPair,
      `${stepPrefix}.uses`,
      lineCounter,
      lines,
      relPath,
      violations,
      pinnedOccurrences,
      baseDir
    )
    : '';

  const withNode: unknown = stepNode.get('with', true);
  const runNode: unknown = stepNode.get('run', true);
  const runScript = getScalarString(runNode);
  const stepEnvNode: unknown = stepNode.get('env', true);

  // Rule: Every actions/checkout step must set with.persist-credentials: false
  if (
    usesRaw === 'actions/checkout' ||
    usesRaw.startsWith('actions/checkout@')
  ) {
    const persistCredsNode: unknown = isMap(withNode)
      ? withNode.get('persist-credentials', true)
      : undefined;
    const hasPersistFalse =
      isScalar(persistCredsNode) && persistCredsNode.value === false;
    if (!hasPersistFalse) {
      pushAstViolation(
        params,
        usesNode ?? stepNode,
        usesRaw,
        'actions/checkout must set "with.persist-credentials: false" to avoid persisting GITHUB_TOKEN in .git/config.'
      );
    }
  }

  // Rule: steps[].run must never interpolate ${{ ... }} expressions directly
  if (runScript && /\$\{\{/.test(runScript)) {
    const runTargetPhrase =
      scopeKind === 'workflow' ? 'a step "run" script' : 'a "run" script';
    pushAstViolation(
      params,
      runNode ?? stepNode,
      `${stepPrefix}.run`,
      `${subjectLabel} interpolates "\${{ ... }}" directly inside ${runTargetPhrase}; bind GitHub Actions expressions via "env:" instead.`
    );
  }

  // Rule: actions/github-script with.script must never interpolate ${{ ... }} expressions directly
  const usesLower = usesRaw.toLowerCase();
  if (
    (usesLower === 'actions/github-script' ||
      usesLower.startsWith('actions/github-script@')) &&
    isMap(withNode)
  ) {
    const githubScriptNode: unknown = withNode.get('script', true);
    const githubScript = getScalarString(githubScriptNode);
    if (githubScript && /\$\{\{/.test(githubScript)) {
      pushAstViolation(
        params,
        githubScriptNode ?? withNode ?? stepNode,
        `${stepPrefix}.with.script`,
        `${subjectLabel} interpolates "\${{ ... }}" directly inside an actions/github-script "with.script" block; bind GitHub Actions expressions via "env:" and read them from "process.env" instead.`
      );
    }
  }

  // Rule: Scoped temporary DOCKER_CONFIG isolation and cleanup for docker/login-action and docker login
  const effectiveStepDockerConfig =
    getScopedDockerConfigBinding(stepEnvNode) ??
    getScopedDockerConfigBinding(parentEnvNode);

  if (
    usesRaw === 'docker/login-action' ||
    usesRaw.startsWith('docker/login-action@')
  ) {
    if (
      !effectiveStepDockerConfig ||
      !subsequentStepCleansDockerConfig(stepsItems, stepIdx)
    ) {
      pushAstViolation(
        params,
        usesNode ?? stepNode,
        usesRaw,
        `${subjectLabel} uses docker/login-action without binding a temporary "DOCKER_CONFIG" directory and deleting it in a subsequent "if: always()" cleanup step.`
      );
    }
  }

  if (runScript && /\bdocker\s+login\b/.test(runScript)) {
    const inlineScopedAndCleaned =
      /\bmktemp\s+-d\b/.test(runScript) &&
      /\bDOCKER_CONFIG=/.test(runScript) &&
      /\btrap\b[^\n]*\brm\s+-rf\b/.test(runScript);
    const envScopedAndCleaned =
      Boolean(effectiveStepDockerConfig) &&
      subsequentStepCleansDockerConfig(stepsItems, stepIdx);
    if (!inlineScopedAndCleaned && !envScopedAndCleaned) {
      pushAstViolation(
        params,
        runNode ?? stepNode,
        `${stepPrefix}.docker-login`,
        `${subjectLabel} runs "docker login" without scoping credentials to a temporary "DOCKER_CONFIG" directory and deleting it on step exit.`
      );
    }
  }

  // Rule: Safe tar extraction (--no-same-owner --no-same-permissions and validate_cache_archive)
  if (
    runScript &&
    /\btar\b[^\n]*(?:\s-[a-zA-Z]*x[a-zA-Z]*\b|\s--extract\b)/.test(runScript)
  ) {
    if (
      !runScript.includes('--no-same-owner') ||
      !runScript.includes('--no-same-permissions')
    ) {
      pushAstViolation(
        params,
        runNode ?? stepNode,
        `${scopePrefix}.tar`,
        `tar archive extraction in ${fileLabel} must pass "--no-same-owner --no-same-permissions".`
      );
    } else if (
      (runScript.includes('mounts.tar') ||
        runScript.includes('/ctx/deps.tar') ||
        runScript.includes('/ctx/next.tar')) &&
      !runScript.includes('validate_cache_archive')
    ) {
      pushAstViolation(
        params,
        runNode ?? stepNode,
        `${scopePrefix}.tar`,
        `BuildKit cache archive extraction in ${fileLabel} must run "validate_cache_archive" before extracting tar archives.`
      );
    }
  }

  // Rule: setup-node-deps must never pass ignore-scripts != 'true'
  if (
    usesRaw === './.github/actions/setup-node-deps' ||
    usesRaw.endsWith('/setup-node-deps')
  ) {
    if (isMap(withNode) && withNode.has('ignore-scripts')) {
      const ignoreScriptsNode: unknown = withNode.get('ignore-scripts', true);
      const ignoreScriptsVal = isScalar(ignoreScriptsNode)
        ? String(ignoreScriptsNode.value).trim().toLowerCase()
        : '';
      if (ignoreScriptsVal !== 'true') {
        pushAstViolation(
          params,
          ignoreScriptsNode ?? withNode ?? stepNode,
          `${stepPrefix}.with.ignore-scripts`,
          `${subjectLabel} invokes "${usesRaw}" with "ignore-scripts: ${ignoreScriptsVal || '<non-scalar>'}"; CI workflows must run npm ci with "--ignore-scripts" (omit "ignore-scripts" or set it to 'true').`
        );
      }
    }
  }

  // Rule: Workflow and composite action run scripts must pass --ignore-scripts to npm ci/install and never invoke npx --yes / -y
  if (runScript) {
    const flattenedRun = runScript.replace(/\\\r?\n/g, ' ');
    let flaggedBareNpmInstall = false;
    let flaggedNpxYes = false;

    for (const rawLine of flattenedRun.split(/\r?\n/)) {
      const trimmedLine = rawLine.trim();
      if (!trimmedLine || trimmedLine.startsWith('#')) {
        continue;
      }
      for (const rawStatement of trimmedLine.split(/;|&&|\|\||\|/)) {
        const statement = rawStatement.trim();
        if (!statement || statement.startsWith('#') || /^(?:echo|printf)\b/.test(statement)) {
          continue;
        }
        if (
          !flaggedBareNpmInstall &&
          /\bnpm(?:\s+(?:--[a-z-]+(?:=\S+|\s+\S+)|-[a-zA-Z]+))*\s+(?:ci|install|i)\b/.test(
            statement
          ) &&
          !/--ignore-scripts\b/.test(statement)
        ) {
          pushAstViolation(
            params,
            runNode ?? stepNode,
            `${stepPrefix}.npm-ignore-scripts`,
            `${subjectLabel} runs "npm ci" or "npm install" without "--ignore-scripts"; pass "--ignore-scripts" and run explicit generation/build steps instead.`
          );
          flaggedBareNpmInstall = true;
        }
        if (
          !flaggedNpxYes &&
          /\bnpx\b[^\n;&|]*(?:^|\s)(?:--yes|-y)(?:\s|$)/.test(statement)
        ) {
          pushAstViolation(
            params,
            runNode ?? stepNode,
            `${stepPrefix}.npx-yes`,
            `${subjectLabel} invokes "npx --yes" / "npx -y", which downloads unlocked packages outside package-lock.json; lock the dependency in package.json and invoke it via an npm script instead.`
          );
          flaggedNpxYes = true;
        }
      }
    }
  }

  // Rule: Ban redirecting curl calls (--location, --location-trusted, and webhook -L)
  if (runScript && /\bcurl\b/.test(runScript)) {
    const flattenedRun = runScript.replace(/\\\r?\n/g, ' ');
    const stepEnvHasWebhook =
      isMap(stepEnvNode) &&
      stepEnvNode.items.some(
        (pair) =>
          isPair(pair) &&
          isScalar(pair.key) &&
          /webhook/i.test(String(pair.key.value))
      );
    const stepReferencesWebhook =
      stepEnvHasWebhook ||
      /DEPLOY_WEBHOOK_URL|WEBHOOK_URL|X-Hub-Signature|X-Deploy-Signature/i.test(
        flattenedRun
      );
    for (const statement of flattenedRun.split(/\r?\n|;|&&|\|\|/)) {
      if (!/\bcurl\b/.test(statement)) {
        continue;
      }
      const hasLongLocation = /(?:^|\s)--location(?:-trusted)?(?:\s|$)/.test(
        statement
      );
      const hasShortLocation = /(?:^|\s)-[a-zA-Z]*L[a-zA-Z]*(?:\s|$)/.test(
        statement
      );
      const statementTargetsWebhook =
        /WEBHOOK|X-Hub-Signature|X-Deploy-Signature/i.test(statement) ||
        (stepReferencesWebhook && !/\bAPI_BASE\b|api\.github\.com/i.test(statement));
      if (hasLongLocation || (hasShortLocation && statementTargetsWebhook)) {
        pushAstViolation(
          params,
          runNode ?? stepNode,
          `${stepPrefix}.curl`,
          `${subjectLabel} invokes curl with "--location" / "-L" redirect following; signed webhook requests must fail on redirects without following them.`
        );
        break;
      }
    }
  }

  return {
    usesRaw,
    usesNode,
    withNode,
    runNode,
    runScript,
    stepEnvNode,
  };
}

export interface CallerStepContext {
  triggerInfos: UntrustedTriggerInfo[];
  hasWritePermissions: boolean;
  effectiveJobConcurrency: unknown;
  callerWorkflowFileName: string;
  callerWorkflowRelPath: string;
  callerJobId: string;
  callerConditions: Array<string | null>;
  compositeChain: string[];
}

interface EvaluateCallerStepPoliciesParams extends AstViolationContext {
  stepNode: unknown;
  stepPrefix: string;
  usesRaw: string;
  usesNode: unknown;
  withNode: unknown;
  runNode: unknown;
  runScript: string | null;
  stepEnvNode: unknown;
  stepIf: string | null;
  callerContext: CallerStepContext;
  seenViolationKeys?: Set<string>;
}

function hasGithubPagesConcurrency(concurrencyNode: unknown): boolean {
  if (!isMap(concurrencyNode)) {
    return false;
  }
  const groupVal = getScalarString(concurrencyNode.get('group', true))?.trim();
  const cancelNode: unknown = concurrencyNode.get('cancel-in-progress', true);
  return (
    groupVal === 'github-pages' &&
    isScalar(cancelNode) &&
    cancelNode.value === false &&
    !concurrencyNode.has('queue')
  );
}

function pushDeduplicatedCallerViolation(
  params: EvaluateCallerStepPoliciesParams,
  node: unknown,
  actionRef: string,
  reason: string
): void {
  const lineNumber = getNodeLineNumber(node, params.lineCounter);
  const key = `${params.relPath}\0${lineNumber}\0${actionRef}\0${reason}`;
  if (params.seenViolationKeys) {
    if (params.seenViolationKeys.has(key)) {
      return;
    }
    params.seenViolationKeys.add(key);
  }
  params.violations.push({
    filePath: params.relPath,
    lineNumber,
    lineContent: (params.lines[lineNumber - 1] ?? '').trim(),
    actionRef,
    reason,
  });
}

export function evaluateCallerStepPolicies(
  params: EvaluateCallerStepPoliciesParams
): void {
  const {
    stepNode,
    stepPrefix,
    usesRaw,
    usesNode,
    withNode,
    runNode,
    runScript,
    stepEnvNode,
    stepIf,
    callerContext,
  } = params;

  const {
    triggerInfos,
    hasWritePermissions,
    effectiveJobConcurrency,
    callerWorkflowFileName,
    callerWorkflowRelPath,
    callerJobId,
    callerConditions,
    compositeChain,
  } = callerContext;

  const hasUntrustedTrigger = triggerInfos.length > 0;
  const untrustedTriggerLabel = triggerInfos
    .map((info) =>
      info.viaWorkflowCall && info.callerChain
        ? `${info.trigger} (via workflow_call from ${info.callerChain})`
        : info.trigger
    )
    .join('/');

  const allConditions = [...callerConditions, stepIf];
  const stepExcludesAllUntrustedTriggers =
    hasUntrustedTrigger &&
    triggerInfos.every((info) =>
      allConditions.some((cond) =>
        conditionExcludesTrigger(cond, info.trigger, {
          viaWorkflowCall: info.viaWorkflowCall,
        })
      )
    );

  const callerSuffix =
    compositeChain.length > 0
      ? ` (called from ${callerWorkflowRelPath} job "${callerJobId}" via ${compositeChain.join(' -> ')})`
      : '';

  // Rule 2a: crazy-max/ghaction-github-runtime must be guarded against untrusted triggers
  if (
    hasUntrustedTrigger &&
    (usesRaw === 'crazy-max/ghaction-github-runtime' ||
      usesRaw.startsWith('crazy-max/ghaction-github-runtime@')) &&
    !stepExcludesAllUntrustedTriggers
  ) {
    const guardHint = triggerInfos
      .map((info) => `github.event_name != '${info.trigger}'`)
      .join(' && ');
    pushDeduplicatedCallerViolation(
      params,
      usesNode ?? stepNode,
      usesRaw,
      `crazy-max/ghaction-github-runtime must be guarded with "if: ${guardHint}" in ${untrustedTriggerLabel} workflows.${callerSuffix}`
    );
  }

  // Rule 2b: Jobs running actions/checkout, npm, or repository scripts on untrusted triggers must not hold write permissions
  if (
    hasUntrustedTrigger &&
    !stepExcludesAllUntrustedTriggers &&
    hasWritePermissions &&
    (usesRaw === 'actions/checkout' || usesRaw.startsWith('actions/checkout@'))
  ) {
    pushDeduplicatedCallerViolation(
      params,
      usesNode ?? stepNode,
      `jobs.${callerJobId}.permissions`,
      `Job "${callerJobId}" executes actions/checkout on ${untrustedTriggerLabel} while holding write permissions; isolate repository checkouts to read-only jobs and move write operations to a checkout-free job.${callerSuffix}`
    );
  }

  if (
    hasUntrustedTrigger &&
    !stepExcludesAllUntrustedTriggers &&
    hasWritePermissions &&
    runScript &&
    /\bnpm\s+(?:ci|install|i)\b/.test(runScript)
  ) {
    pushDeduplicatedCallerViolation(
      params,
      runNode ?? stepNode,
      `jobs.${callerJobId}.permissions`,
      `Job "${callerJobId}" executes npm install/ci on ${untrustedTriggerLabel} while holding write permissions; drop write scopes before running package scripts.${callerSuffix}`
    );
  } else if (
    hasUntrustedTrigger &&
    !stepExcludesAllUntrustedTriggers &&
    hasWritePermissions &&
    runScript &&
    (/\bnpm\s+(?:run|exec|test|t)\b/.test(runScript) ||
      /(?:^|[\s;&|()])(?:\.\/)?scripts\/[A-Za-z0-9_./-]+/.test(runScript))
  ) {
    pushDeduplicatedCallerViolation(
      params,
      runNode ?? stepNode,
      `jobs.${callerJobId}.permissions`,
      `Job "${callerJobId}" executes npm or repository scripts on ${untrustedTriggerLabel} while holding write permissions; move workspace script execution to a read-only preflight job.${callerSuffix}`
    );
  }

  // Rule 3: Every actions/deploy-pages step must execute inside github-pages concurrency
  if (
    usesRaw === 'actions/deploy-pages' ||
    usesRaw.startsWith('actions/deploy-pages@')
  ) {
    if (!hasGithubPagesConcurrency(effectiveJobConcurrency)) {
      pushDeduplicatedCallerViolation(
        params,
        usesNode ?? stepNode,
        usesRaw,
        `Job "${callerJobId}" uses actions/deploy-pages without "github-pages" concurrency (group: github-pages, cancel-in-progress: false).${callerSuffix}`
      );
    }
  }

  // Rule 4: Workflow-only release cache isolation in publish-artifact.yml
  if (callerWorkflowFileName === 'publish-artifact.yml') {
    if (usesRaw === 'actions/cache' || usesRaw.startsWith('actions/cache@')) {
      const keyVal = isMap(withNode)
        ? getScalarString(withNode.get('key', true))?.trim() ?? ''
        : '';
      if (!keyVal.startsWith('release-')) {
        pushDeduplicatedCallerViolation(
          params,
          usesNode ?? stepNode,
          usesRaw,
          `actions/cache in publish-artifact.yml must use a "release-" namespaced cache key.${callerSuffix}`
        );
      }
      if (isMap(withNode) && withNode.has('restore-keys')) {
        pushDeduplicatedCallerViolation(
          params,
          withNode.get('restore-keys', true) ?? usesNode ?? stepNode,
          usesRaw,
          `actions/cache in publish-artifact.yml must omit prefix "restore-keys" to enforce exact hash-locked cache hits.${callerSuffix}`
        );
      }
    }

    if (
      usesRaw === 'docker/build-push-action' ||
      usesRaw.startsWith('docker/build-push-action@')
    ) {
      for (const cacheField of ['cache-from', 'cache-to'] as const) {
        const cacheFieldNode: unknown = isMap(withNode)
          ? withNode.get(cacheField, true)
          : undefined;
        const cacheVal = getScalarString(cacheFieldNode)?.trim() ?? '';
        if (cacheVal) {
          const cacheEntries = cacheVal
            .split(/\r?\n/)
            .map((entry) => entry.trim())
            .filter(Boolean);
          const hasSharedGhaScope = cacheEntries.some(
            (entry) =>
              /\btype=gha\b/.test(entry) &&
              !/\bscope=release-[^\s,]+/.test(entry)
          );
          if (hasSharedGhaScope) {
            pushDeduplicatedCallerViolation(
              params,
              cacheFieldNode ?? usesNode ?? stepNode,
              usesRaw,
              `docker/build-push-action "${cacheField}" in publish-artifact.yml must isolate BuildKit GitHub Actions caches under a "scope=release-..." cache scope.${callerSuffix}`
            );
          }
        }
      }
    }

    if (isMap(stepEnvNode) && stepEnvNode.has('GHA_CACHE_SCOPE')) {
      const ghaScopeNode: unknown = stepEnvNode.get('GHA_CACHE_SCOPE', true);
      const ghaScopeVal = getScalarString(ghaScopeNode)?.trim() ?? '';
      if (!ghaScopeVal.startsWith('release-')) {
        pushDeduplicatedCallerViolation(
          params,
          ghaScopeNode ?? stepEnvNode ?? stepNode,
          `${stepPrefix}.env.GHA_CACHE_SCOPE`,
          `GHA_CACHE_SCOPE in publish-artifact.yml must use a "release-" namespaced cache scope.${callerSuffix}`
        );
      }
    }
  }
}
