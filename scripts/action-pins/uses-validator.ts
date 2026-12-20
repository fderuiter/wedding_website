import fs from 'fs';
import path from 'path';
import { isScalar, LineCounter, Pair } from 'yaml';
import {
  COMMIT_SHA_REGEX,
  getNodeLineNumber,
  PinnedActionOccurrence,
  VERSION_COMMENT_REGEX,
  Violation,
} from './types';

export function matchesActionRef(
  usesRaw: string,
  expectedAction: string
): boolean {
  const normalizedUses = usesRaw.trim().toLowerCase();
  const normalizedExpected = expectedAction.trim().toLowerCase();
  if (!normalizedUses || !normalizedExpected) {
    return false;
  }
  return (
    normalizedUses === normalizedExpected ||
    normalizedUses.startsWith(`${normalizedExpected}@`)
  );
}

export function validateUsesPair(
  usesPair: Pair,
  scopeRef: string,
  lineCounter: LineCounter,
  lines: string[],
  relPath: string,
  violations: Violation[],
  pinnedOccurrences: PinnedActionOccurrence[],
  baseDir?: string
): string {
  const usesNode: unknown = usesPair.value;
  const locationNode: unknown = usesNode ?? usesPair.key;
  const lineNumber = getNodeLineNumber(locationNode, lineCounter);
  const lineContent = (lines[lineNumber - 1] ?? '').trim();

  if (usesNode === null || usesNode === undefined) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: scopeRef,
      reason: 'Empty "uses" directive; specify a local "./..." path or "<owner>/<repo>@<40-char-commit-sha> # v...".',
    });
    return '';
  }

  if (!isScalar(usesNode)) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: scopeRef,
      reason: 'Non-scalar "uses" directive; "uses" must be a string scalar.',
    });
    return '';
  }

  if (usesNode.value === null) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: scopeRef,
      reason: 'Empty "uses" directive; specify a local "./..." path or "<owner>/<repo>@<40-char-commit-sha> # v...".',
    });
    return '';
  }

  if (typeof usesNode.value !== 'string') {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: scopeRef,
      reason: 'Non-scalar "uses" directive; "uses" must be a string scalar.',
    });
    return '';
  }

  const actionTarget = usesNode.value.trim();
  if (!actionTarget) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: scopeRef,
      reason: 'Empty "uses" directive; specify a local "./..." path or "<owner>/<repo>@<40-char-commit-sha> # v...".',
    });
    return '';
  }

  // Validate local path references (e.g., ./.github/workflows/publish-artifact.yml or ./.github/actions/my-action)
  if (actionTarget.startsWith('./')) {
    if (/\s/.test(actionTarget)) {
      violations.push({
        filePath: relPath,
        lineNumber,
        lineContent,
        actionRef: actionTarget,
        reason: `Invalid whitespace in action target "${actionTarget}".`,
      });
      return actionTarget;
    }
    if (actionTarget.includes('@')) {
      violations.push({
        filePath: relPath,
        lineNumber,
        lineContent,
        actionRef: actionTarget,
        reason: `Local path reference "${actionTarget}" must not specify "@<ref>".`,
      });
      return actionTarget;
    }
    if (baseDir) {
      const resolvedBase = path.resolve(baseDir);
      const resolvedTarget = path.resolve(resolvedBase, actionTarget);
      const relToBase = path.relative(resolvedBase, resolvedTarget).replace(/\\/g, '/');
      if (!relToBase || relToBase.startsWith('..') || path.isAbsolute(relToBase)) {
        violations.push({
          filePath: relPath,
          lineNumber,
          lineContent,
          actionRef: actionTarget,
          reason: `Local path reference "${actionTarget}" resolves outside the repository root.`,
        });
        return actionTarget;
      }

      const isWorkflowFile =
        actionTarget.endsWith('.yml') || actionTarget.endsWith('.yaml');
      if (isWorkflowFile) {
        let existsAsFile = false;
        try {
          existsAsFile = fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isFile();
        } catch {
          existsAsFile = false;
        }
        if (!existsAsFile) {
          violations.push({
            filePath: relPath,
            lineNumber,
            lineContent,
            actionRef: actionTarget,
            reason: `Local reusable workflow "${actionTarget}" does not exist.`,
          });
        }
      } else {
        let hasActionManifest = false;
        try {
          if (fs.existsSync(resolvedTarget) && fs.statSync(resolvedTarget).isDirectory()) {
            hasActionManifest = ['action.yml', 'action.yaml', 'Dockerfile'].some((manifest) => {
              const manifestPath = path.join(resolvedTarget, manifest);
              return fs.existsSync(manifestPath) && fs.statSync(manifestPath).isFile();
            });
          }
        } catch {
          hasActionManifest = false;
        }
        if (!hasActionManifest) {
          violations.push({
            filePath: relPath,
            lineNumber,
            lineContent,
            actionRef: actionTarget,
            reason: `Local action directory "${actionTarget}" does not exist or is missing an action.yml, action.yaml, or Dockerfile manifest.`,
          });
        }
      }
    }
    return actionTarget;
  }

  if (/\s/.test(actionTarget)) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      reason: `Invalid whitespace in action target "${actionTarget}".`,
    });
    return actionTarget;
  }

  const lastAtIdx = actionTarget.lastIndexOf('@');
  if (lastAtIdx === -1) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      reason: 'Missing "@<commit-sha>" reference specifier.',
    });
    return actionTarget;
  }

  const actionPath = actionTarget.substring(0, lastAtIdx);
  const ref = actionTarget.substring(lastAtIdx + 1);
  let hasPinViolation = false;

  const rawSegments = actionPath.split('/');
  if (
    actionPath.startsWith('.') ||
    actionPath.startsWith('docker://') ||
    rawSegments.length < 2 ||
    rawSegments.some((seg) => !seg || seg === '.' || seg === '..')
  ) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      reason: `Action target "${actionPath}" must specify "<owner>/<repo>".`,
    });
    hasPinViolation = true;
  }

  if (!COMMIT_SHA_REGEX.test(ref)) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      reason: `Action tag "${ref}" is not a 40-character commit SHA.`,
    });
    hasPinViolation = true;
  }

  const rawComment = typeof usesNode.comment === 'string' ? usesNode.comment : '';
  const inlineComment = rawComment.split(/\r?\n/)[0].trim();
  if (!inlineComment || !VERSION_COMMENT_REGEX.test(inlineComment)) {
    violations.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      reason: 'Missing inline "# v..." version comment (e.g., "# v4.2.2").',
    });
    hasPinViolation = true;
  }

  if (!hasPinViolation && rawSegments.length >= 2) {
    const versionTag = inlineComment.split(/\s+/)[0];
    pinnedOccurrences.push({
      filePath: relPath,
      lineNumber,
      lineContent,
      actionRef: actionTarget,
      owner: rawSegments[0],
      repo: rawSegments[1],
      sha: ref.toLowerCase(),
      versionTag,
    });
  }

  return actionTarget;
}

export function resolveLocalCompositeActionManifest(
  usesTarget: string,
  baseDir?: string
): string | null {
  if (!baseDir) {
    return null;
  }
  const trimmed = usesTarget.trim();
  if (
    !trimmed.startsWith('./') ||
    /\s/.test(trimmed) ||
    trimmed.includes('@') ||
    trimmed.endsWith('.yml') ||
    trimmed.endsWith('.yaml')
  ) {
    return null;
  }

  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, trimmed);
  const relToBase = path.relative(resolvedBase, resolvedTarget).replace(/\\/g, '/');
  if (
    !relToBase ||
    relToBase.startsWith('..') ||
    path.isAbsolute(relToBase) ||
    !relToBase.startsWith('.github/actions/')
  ) {
    return null;
  }

  try {
    if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isDirectory()) {
      return null;
    }
    for (const manifest of ['action.yml', 'action.yaml'] as const) {
      const manifestPath = path.join(resolvedTarget, manifest);
      if (fs.existsSync(manifestPath) && fs.statSync(manifestPath).isFile()) {
        return manifestPath;
      }
    }
  } catch {
    return null;
  }

  return null;
}
