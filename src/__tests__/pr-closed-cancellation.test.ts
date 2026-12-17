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

type WorkflowExpressionValue = string | number | boolean | null;

interface WorkflowExpressionContext {
  github: {
    event_name: string;
    ref: string;
    event?: {
      pull_request?: {
        number?: number;
      };
    };
  };
}

type TokenType =
  | 'string'
  | 'number'
  | 'ident'
  | 'op'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
}

function tokenizeWorkflowExpression(expr: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;

  while (index < expr.length) {
    const ch = expr[index];

    if (/\s/.test(ch)) {
      index += 1;
      continue;
    }

    if (ch === '\'') {
      index += 1;
      let str = '';
      let closed = false;
      while (index < expr.length) {
        if (expr[index] === '\'') {
          if (expr[index + 1] === '\'') {
            str += '\'';
            index += 2;
            continue;
          }
          closed = true;
          index += 1;
          break;
        }
        str += expr[index];
        index += 1;
      }
      if (!closed) {
        throw new Error(`Unterminated string literal in workflow expression: ${expr}`);
      }
      tokens.push({ type: 'string', value: str });
      continue;
    }

    const twoChar = expr.slice(index, index + 2);
    if (twoChar === '&&' || twoChar === '||' || twoChar === '==' || twoChar === '!=') {
      tokens.push({ type: 'op', value: twoChar });
      index += 2;
      continue;
    }

    if (ch === '!') {
      tokens.push({ type: 'op', value: '!' });
      index += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      index += 1;
      continue;
    }

    if (ch === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      index += 1;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma', value: ',' });
      index += 1;
      continue;
    }

    if (/[0-9]/.test(ch)) {
      let end = index + 1;
      while (end < expr.length && /[0-9.]/.test(expr[end])) {
        end += 1;
      }
      tokens.push({ type: 'number', value: expr.slice(index, end) });
      index = end;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let end = index + 1;
      while (end < expr.length && /[A-Za-z0-9_.-]/.test(expr[end])) {
        end += 1;
      }
      tokens.push({ type: 'ident', value: expr.slice(index, end) });
      index = end;
      continue;
    }

    throw new Error(`Unexpected character '${ch}' at position ${index} in workflow expression: ${expr}`);
  }

  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

function isTruthy(value: WorkflowExpressionValue): boolean {
  return Boolean(value);
}

function valuesEqual(left: WorkflowExpressionValue, right: WorkflowExpressionValue): boolean {
  if (typeof left === 'string' && typeof right === 'string') {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

function resolveContextPath(pathExpr: string, context: WorkflowExpressionContext): WorkflowExpressionValue {
  const segments = pathExpr.split('.');
  let current: unknown = context;
  for (const segment of segments) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return '';
    }
    current = (current as Record<string, unknown>)[segment];
  }
  if (
    typeof current === 'string' ||
    typeof current === 'number' ||
    typeof current === 'boolean'
  ) {
    return current;
  }
  return '';
}

function evaluateFormatFunction(args: WorkflowExpressionValue[]): string {
  if (args.length < 1 || typeof args[0] !== 'string') {
    throw new Error('format() requires a string template as its first argument');
  }
  const template = args[0];
  const values = args.slice(1);
  return template.replace(/\{\{|\}\}|\{(\d+)\}/g, (match, indexStr?: string) => {
    if (match === '{{') return '{';
    if (match === '}}') return '}';
    const argIndex = Number(indexStr);
    if (!Number.isInteger(argIndex) || argIndex < 0 || argIndex >= values.length) {
      throw new Error(`format() placeholder ${match} out of range for ${values.length} arguments`);
    }
    const replacement = values[argIndex];
    return replacement === null ? '' : String(replacement);
  });
}

function evaluateWorkflowExpression(
  rawExpression: string,
  context: WorkflowExpressionContext
): WorkflowExpressionValue {
  const inner = unwrapWorkflowExpression(rawExpression);
  const tokens = tokenizeWorkflowExpression(inner);
  let cursor = 0;

  const peek = (): Token => tokens[cursor];
  const consume = (): Token => {
    const token = tokens[cursor];
    cursor += 1;
    return token;
  };

  function parseOr(): WorkflowExpressionValue {
    let left = parseAnd();
    while (peek().type === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      left = isTruthy(left) ? left : right;
    }
    return left;
  }

  function parseAnd(): WorkflowExpressionValue {
    let left = parseEquality();
    while (peek().type === 'op' && peek().value === '&&') {
      consume();
      const right = parseEquality();
      left = isTruthy(left) ? right : left;
    }
    return left;
  }

  function parseEquality(): WorkflowExpressionValue {
    let left = parseUnary();
    while (peek().type === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const operator = consume().value;
      const right = parseUnary();
      left = operator === '==' ? valuesEqual(left, right) : !valuesEqual(left, right);
    }
    return left;
  }

  function parseUnary(): WorkflowExpressionValue {
    if (peek().type === 'op' && peek().value === '!') {
      consume();
      return !isTruthy(parseUnary());
    }
    return parsePrimary();
  }

  function parsePrimary(): WorkflowExpressionValue {
    const token = peek();

    if (token.type === 'lparen') {
      consume();
      const value = parseOr();
      if (peek().type !== 'rparen') {
        throw new Error(`Expected ')' in workflow expression: ${rawExpression}`);
      }
      consume();
      return value;
    }

    if (token.type === 'string') {
      consume();
      return token.value;
    }

    if (token.type === 'number') {
      consume();
      return Number(token.value);
    }

    if (token.type === 'ident') {
      consume();
      if (peek().type === 'lparen') {
        consume();
        const args: WorkflowExpressionValue[] = [];
        if (peek().type !== 'rparen') {
          args.push(parseOr());
          while (peek().type === 'comma') {
            consume();
            args.push(parseOr());
          }
        }
        if (peek().type !== 'rparen') {
          throw new Error(`Expected ')' after function arguments in workflow expression: ${rawExpression}`);
        }
        consume();
        if (token.value === 'format') {
          return evaluateFormatFunction(args);
        }
        throw new Error(`Unsupported workflow expression function '${token.value}' in: ${rawExpression}`);
      }

      if (token.value === 'true') return true;
      if (token.value === 'false') return false;
      if (token.value === 'null') return null;

      return resolveContextPath(token.value, context);
    }

    throw new Error(`Unexpected token '${token.value}' (${token.type}) in workflow expression: ${rawExpression}`);
  }

  const result = parseOr();
  if (peek().type !== 'eof') {
    throw new Error(`Unexpected trailing token '${peek().value}' in workflow expression: ${rawExpression}`);
  }
  return result;
}

describe('Closed PR zero-runner cancellation workflows', () => {
  const workflowPairs = [
    {
      label: 'CI',
      sourceFile: 'ci.yml',
      cancelFile: 'cancel-closed-pr-ci.yml',
      expectedPrefix: 'CI',
    },
    {
      label: 'README Maintenance',
      sourceFile: 'readme-maintenance.yml',
      cancelFile: 'cancel-closed-pr-readme.yml',
      expectedPrefix: 'readme-maintenance',
    },
  ] as const;

  it.each(workflowPairs)(
    'parses $sourceFile and $cancelFile as strict YAML 1.2 and enforces closed-PR cancellation contract for $label',
    ({ sourceFile, cancelFile, expectedPrefix }) => {
      const sourceWorkflow = parseStrictWorkflow(sourceFile);
      const cancelWorkflow = parseStrictWorkflow(cancelFile);

      // Top-level permissions must be strictly empty ({}) so the workflow is non-write-scoped.
      expect(cancelWorkflow.permissions).toEqual({});

      // Trigger must be strictly pull_request with types: [closed].
      expect(cancelWorkflow.on).toBeDefined();
      expect(Object.keys(cancelWorkflow.on ?? {})).toEqual(['pull_request']);
      expect(cancelWorkflow.on?.pull_request?.types).toEqual(['closed']);

      // Top-level concurrency must cancel in-progress runs, omit unsupported queue key,
      // and resolve to the exact same PR concurrency group as the source workflow.
      expect(cancelWorkflow.concurrency).toBeDefined();
      expect(cancelWorkflow.concurrency?.['cancel-in-progress']).toBe(true);
      expect(cancelWorkflow.concurrency).not.toHaveProperty('queue');

      const sourceGroup = sourceWorkflow.concurrency?.group;
      const cancelGroup = cancelWorkflow.concurrency?.group;
      expect(typeof sourceGroup).toBe('string');
      expect(typeof cancelGroup).toBe('string');

      const pullRequestContext: WorkflowExpressionContext = {
        github: {
          event_name: 'pull_request',
          ref: 'refs/pull/1700/merge',
          event: {
            pull_request: {
              number: 1700,
            },
          },
        },
      };

      const expectedPrGroup = `${expectedPrefix}-1700`;
      const resolvedSourceGroup = evaluateWorkflowExpression(sourceGroup as string, pullRequestContext);
      const resolvedCancelGroup = evaluateWorkflowExpression(cancelGroup as string, pullRequestContext);

      expect(resolvedSourceGroup).toBe(expectedPrGroup);
      expect(resolvedCancelGroup).toBe(expectedPrGroup);
      expect(resolvedCancelGroup).toBe(resolvedSourceGroup);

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

  it.each(workflowPairs)(
    'isolates workflow_dispatch, push, and merge_group concurrency lanes on $sourceFile from closed-PR cancel groups',
    ({ sourceFile, cancelFile, expectedPrefix }) => {
      const sourceWorkflow = parseStrictWorkflow(sourceFile);
      const cancelWorkflow = parseStrictWorkflow(cancelFile);

      const sourceGroup = sourceWorkflow.concurrency?.group as string;
      const cancelGroup = cancelWorkflow.concurrency?.group as string;

      const closedPrCancelGroup = evaluateWorkflowExpression(cancelGroup, {
        github: {
          event_name: 'pull_request',
          ref: 'refs/pull/1700/merge',
          event: {
            pull_request: {
              number: 1700,
            },
          },
        },
      });

      const dispatchGroup = evaluateWorkflowExpression(sourceGroup, {
        github: {
          event_name: 'workflow_dispatch',
          ref: 'refs/heads/main',
        },
      });

      const pushGroup = evaluateWorkflowExpression(sourceGroup, {
        github: {
          event_name: 'push',
          ref: 'refs/heads/main',
        },
      });

      const mergeGroupRef = 'refs/heads/gh-readonly-queue/main/pr-1700-abcdef123456';
      const mergeGroup = evaluateWorkflowExpression(sourceGroup, {
        github: {
          event_name: 'merge_group',
          ref: mergeGroupRef,
        },
      });

      expect(dispatchGroup).toBe(`${expectedPrefix}-dispatch-refs/heads/main`);
      expect(pushGroup).toBe(`${expectedPrefix}-refs/heads/main`);
      expect(mergeGroup).toBe(`${expectedPrefix}-${mergeGroupRef}`);

      expect(dispatchGroup).not.toBe(closedPrCancelGroup);
      expect(pushGroup).not.toBe(closedPrCancelGroup);
      expect(mergeGroup).not.toBe(closedPrCancelGroup);
      expect(new Set([dispatchGroup, pushGroup, mergeGroup, closedPrCancelGroup]).size).toBe(4);
    }
  );

  it('omits paths filters on cancel-closed-pr-readme.yml to prevent path-list drift', () => {
    const cancelReadmeWorkflow = parseStrictWorkflow('cancel-closed-pr-readme.yml');
    expect(cancelReadmeWorkflow.on?.pull_request?.paths).toBeUndefined();
    expect(cancelReadmeWorkflow.on?.pull_request?.['paths-ignore']).toBeUndefined();
  });
});
