import { isMap, isPair, isScalar, isSeq } from 'yaml';

type TriState = 'true' | 'false' | 'unknown';

interface ConditionToken {
  type: 'lparen' | 'rparen' | 'not' | 'and' | 'or' | 'atom';
  value: string;
}

const UNTRUSTED_WORKFLOW_TRIGGERS = new Set([
  'pull_request',
  'pull_request_target',
  'workflow_run',
]);

export interface UntrustedTriggerInfo {
  trigger: string;
  viaWorkflowCall: boolean;
  callerChain?: string;
}

export interface ConditionEvalOptions {
  viaWorkflowCall?: boolean;
}

export function extractLocalWorkflowCallTarget(usesValue: string): string | null {
  const trimmed = usesValue.trim();
  const match = trimmed.match(/^\.\/\.github\/workflows\/([^/\s@]+\.ya?ml)$/);
  return match ? match[1] : null;
}

export function getDeclaredWorkflowTriggers(onNode: unknown): string[] {
  if (isScalar(onNode)) {
    return typeof onNode.value === 'string' && onNode.value.trim().length > 0
      ? [onNode.value.trim()]
      : [];
  }
  if (isSeq(onNode)) {
    const triggers: string[] = [];
    for (const item of onNode.items) {
      if (isScalar(item) && typeof item.value === 'string') {
        const val = item.value.trim();
        if (val && !triggers.includes(val)) {
          triggers.push(val);
        }
      }
    }
    return triggers;
  }
  if (isMap(onNode)) {
    const triggers: string[] = [];
    for (const pair of onNode.items) {
      if (isPair(pair) && isScalar(pair.key) && typeof pair.key.value === 'string') {
        const val = pair.key.value.trim();
        if (val && !triggers.includes(val)) {
          triggers.push(val);
        }
      }
    }
    return triggers;
  }
  return [];
}

export function getUntrustedWorkflowTriggers(onNode: unknown): string[] {
  return getDeclaredWorkflowTriggers(onNode).filter((trigger) =>
    UNTRUSTED_WORKFLOW_TRIGGERS.has(trigger)
  );
}

function unwrapIfExpression(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }
  if (!trimmed.includes('${{')) {
    return trimmed;
  }
  if (!trimmed.startsWith('${{') || !trimmed.endsWith('}}')) {
    return null;
  }
  const inner = trimmed.slice(3, -2).trim();
  // Reject multiple `${{ ... }}` interpolations concatenated within a single string
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\'' && !inDouble) {
      if (inSingle && inner[i + 1] === '\'') {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (inDouble && ch === '\\') {
      i += 1;
      continue;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (inner.startsWith('}}', i) || inner.startsWith('${{', i)) {
        return null;
      }
    }
  }
  return inner || null;
}

function tokenizeCondition(expr: string): ConditionToken[] | null {
  const tokens: ConditionToken[] = [];
  let i = 0;

  const readQuoted = (quote: '\'' | '"'): string | null => {
    const start = i;
    i += 1; // consume opening quote
    while (i < expr.length) {
      const ch = expr[i];
      if (quote === '\'' && ch === '\'') {
        if (expr[i + 1] === '\'') {
          i += 2;
          continue;
        }
        i += 1;
        return expr.slice(start, i);
      }
      if (quote === '"') {
        if (ch === '\\') {
          i += 2;
          continue;
        }
        if (ch === '"') {
          i += 1;
          return expr.slice(start, i);
        }
      }
      i += 1;
    }
    return null;
  };

  while (i < expr.length) {
    while (i < expr.length && /\s/.test(expr[i])) {
      i += 1;
    }
    if (i >= expr.length) {
      break;
    }

    if (expr.startsWith('&&', i)) {
      tokens.push({ type: 'and', value: '&&' });
      i += 2;
      continue;
    }
    if (expr.startsWith('||', i)) {
      tokens.push({ type: 'or', value: '||' });
      i += 2;
      continue;
    }
    if (expr[i] === '(') {
      tokens.push({ type: 'lparen', value: '(' });
      i += 1;
      continue;
    }
    if (expr[i] === ')') {
      tokens.push({ type: 'rparen', value: ')' });
      i += 1;
      continue;
    }
    if (expr[i] === '!' && expr[i + 1] !== '=') {
      tokens.push({ type: 'not', value: '!' });
      i += 1;
      continue;
    }

    // Read an atomic clause (such as `github.event_name != 'pull_request'`, `always()`, `cancelled()`)
    // stopping at top-level `&&`, `||`, or `)` while respecting nested function-call parentheses and quotes.
    let atom = '';
    let callParenDepth = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (ch === '\'' || ch === '"') {
        const quoted = readQuoted(ch);
        if (quoted === null) {
          return null;
        }
        atom += quoted;
        continue;
      }
      if (callParenDepth === 0) {
        if (expr.startsWith('&&', i) || expr.startsWith('||', i) || ch === ')') {
          break;
        }
      }
      if (ch === '(') {
        callParenDepth += 1;
        atom += ch;
        i += 1;
        continue;
      }
      if (ch === ')') {
        callParenDepth -= 1;
        atom += ch;
        i += 1;
        continue;
      }
      atom += ch;
      i += 1;
    }

    if (callParenDepth !== 0) {
      return null;
    }
    const normalizedAtom = atom.replace(/\s+/g, ' ').trim();
    if (!normalizedAtom) {
      return null;
    }
    tokens.push({ type: 'atom', value: normalizedAtom });
  }

  return tokens;
}

function readQuotedStringPrefix(
  raw: string,
  startIndex = 0
): { value: string; endIndex: number } | null {
  if (startIndex < 0 || startIndex >= raw.length) {
    return null;
  }
  const quote = raw[startIndex];
  if (quote !== '\'' && quote !== '"') {
    return null;
  }
  let value = '';
  let i = startIndex + 1;
  while (i < raw.length) {
    const ch = raw[i];
    if (quote === '\'') {
      if (ch === '\'') {
        if (raw[i + 1] === '\'') {
          value += '\'';
          i += 2;
          continue;
        }
        return { value, endIndex: i + 1 };
      }
      value += ch;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= raw.length) {
        return null;
      }
      value += raw[i + 1];
      i += 2;
      continue;
    }
    if (ch === '"') {
      return { value, endIndex: i + 1 };
    }
    value += ch;
    i += 1;
  }
  return null;
}

function unquoteLiteral(raw: string): string | null {
  const trimmed = raw.trim();
  const parsed = readQuotedStringPrefix(trimmed, 0);
  if (!parsed || parsed.endIndex !== trimmed.length) {
    return null;
  }
  return parsed.value;
}

function evaluateAtomForTrigger(
  atom: string,
  trigger: string,
  viaWorkflowCall: boolean
): TriState {
  const trimmed = atom.trim();
  const triggerLower = trigger.toLowerCase();

  if (trimmed === 'false') {
    return 'false';
  }
  if (trimmed === 'true' || /^always\s*\(\s*\)$/.test(trimmed)) {
    return 'true';
  }

  if (trimmed.startsWith('github.event_name')) {
    const afterIdent = trimmed.slice('github.event_name'.length).trimStart();
    const op = afterIdent.startsWith('==')
      ? '=='
      : afterIdent.startsWith('!=')
        ? '!='
        : null;
    if (op !== null) {
      const compared = unquoteLiteral(afterIdent.slice(op.length))?.toLowerCase();
      if (compared !== undefined) {
        if (viaWorkflowCall && compared === 'workflow_call') {
          return 'unknown';
        }
        const isEqual = compared === triggerLower;
        return op === '=='
          ? isEqual
            ? 'true'
            : 'false'
          : isEqual
            ? 'false'
            : 'true';
      }
    }
  }

  const leadingLiteral = readQuotedStringPrefix(trimmed, 0);
  if (leadingLiteral) {
    const afterLiteral = trimmed.slice(leadingLiteral.endIndex).trimStart();
    const op = afterLiteral.startsWith('==')
      ? '=='
      : afterLiteral.startsWith('!=')
        ? '!='
        : null;
    if (op !== null && afterLiteral.slice(op.length).trim() === 'github.event_name') {
      const compared = leadingLiteral.value.toLowerCase();
      if (viaWorkflowCall && compared === 'workflow_call') {
        return 'unknown';
      }
      const isEqual = compared === triggerLower;
      return op === '=='
        ? isEqual
          ? 'true'
          : 'false'
        : isEqual
          ? 'false'
          : 'true';
    }
  }

  return 'unknown';
}

export function evaluateConditionForTrigger(
  ifValue: string | null,
  trigger: string,
  options: ConditionEvalOptions = {}
): TriState {
  if (!ifValue) {
    return 'unknown';
  }
  const expr = unwrapIfExpression(ifValue);
  if (!expr) {
    return 'unknown';
  }
  const tokens = tokenizeCondition(expr);
  if (!tokens || tokens.length === 0) {
    return 'unknown';
  }

  const viaWorkflowCall = options.viaWorkflowCall === true;
  let pos = 0;

  const parseOr = (): TriState | null => {
    let left = parseAnd();
    if (left === null) {
      return null;
    }
    while (pos < tokens.length && tokens[pos].type === 'or') {
      pos += 1;
      const right = parseAnd();
      if (right === null) {
        return null;
      }
      if (left === 'true' || right === 'true') {
        left = 'true';
      } else if (left === 'false' && right === 'false') {
        left = 'false';
      } else {
        left = 'unknown';
      }
    }
    return left;
  };

  const parseAnd = (): TriState | null => {
    let left = parseUnary();
    if (left === null) {
      return null;
    }
    while (pos < tokens.length && tokens[pos].type === 'and') {
      pos += 1;
      const right = parseUnary();
      if (right === null) {
        return null;
      }
      if (left === 'false' || right === 'false') {
        left = 'false';
      } else if (left === 'true' && right === 'true') {
        left = 'true';
      } else {
        left = 'unknown';
      }
    }
    return left;
  };

  const parseUnary = (): TriState | null => {
    if (pos >= tokens.length) {
      return null;
    }
    if (tokens[pos].type === 'not') {
      pos += 1;
      const inner = parseUnary();
      if (inner === null) {
        return null;
      }
      if (inner === 'true') return 'false';
      if (inner === 'false') return 'true';
      return 'unknown';
    }
    if (tokens[pos].type === 'lparen') {
      pos += 1;
      const inner = parseOr();
      if (inner === null || pos >= tokens.length || tokens[pos].type !== 'rparen') {
        return null;
      }
      pos += 1;
      return inner;
    }
    if (tokens[pos].type === 'atom') {
      const atomVal = tokens[pos].value;
      pos += 1;
      return evaluateAtomForTrigger(atomVal, trigger, viaWorkflowCall);
    }
    return null;
  };

  const outcome = parseOr();
  if (outcome === null || pos !== tokens.length) {
    return 'unknown';
  }
  return outcome;
}

export function conditionExcludesTrigger(
  ifValue: string | null,
  trigger: string,
  options: ConditionEvalOptions = {}
): boolean {
  return evaluateConditionForTrigger(ifValue, trigger, options) === 'false';
}

function stripQuotedLiterals(expr: string): string {
  let out = '';
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === '\'') {
      i += 1;
      while (i < expr.length) {
        if (expr[i] === '\'') {
          if (expr[i + 1] === '\'') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < expr.length) {
        if (expr[i] === '\\') {
          i += 2;
          continue;
        }
        if (expr[i] === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function stripOuterParens(raw: string): string {
  let cur = raw.trim();
  while (cur.startsWith('(') && cur.endsWith(')')) {
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let wrapsEntireExpr = true;
    for (let i = 0; i < cur.length; i += 1) {
      const ch = cur[i];
      if (ch === '\'' && !inDouble) {
        if (inSingle && cur[i + 1] === '\'') {
          i += 1;
          continue;
        }
        inSingle = !inSingle;
      } else if (inDouble && ch === '\\') {
        i += 1;
        continue;
      } else if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
      } else if (!inSingle && !inDouble) {
        if (ch === '(') {
          depth += 1;
        } else if (ch === ')') {
          depth -= 1;
          if (depth === 0 && i < cur.length - 1) {
            wrapsEntireExpr = false;
            break;
          }
        }
      }
    }
    if (!wrapsEntireExpr || depth !== 0) {
      break;
    }
    cur = cur.slice(1, -1).trim();
  }
  return cur;
}

function findLastTopLevelOperator(expr: string, op: '||' | '&&'): number {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let lastIdx = -1;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '\'' && !inDouble) {
      if (inSingle && expr[i + 1] === '\'') {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (inDouble && ch === '\\') {
      i += 1;
      continue;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      } else if (depth === 0 && expr.startsWith(op, i)) {
        lastIdx = i;
        i += op.length - 1;
      }
    }
  }
  return depth === 0 ? lastIdx : -1;
}

function isDefinitelyTruthyValueExpr(raw: string): boolean {
  const trimmed = stripOuterParens(raw);
  if (!trimmed || trimmed === 'false' || trimmed === 'null' || trimmed === '0') {
    return false;
  }
  const unquoted = unquoteLiteral(trimmed);
  if (unquoted !== null) {
    return unquoted.length > 0;
  }
  if (trimmed.startsWith('format')) {
    const afterKeyword = trimmed.slice('format'.length).trimStart();
    if (
      afterKeyword.startsWith('(') &&
      afterKeyword.endsWith(')') &&
      stripOuterParens(afterKeyword) !== afterKeyword
    ) {
      const innerArgs = afterKeyword.slice(1, -1).trimStart();
      const firstArg = readQuotedStringPrefix(innerArgs, 0);
      if (firstArg !== null) {
        const restArgs = innerArgs.slice(firstArg.endIndex).trimStart();
        if (restArgs.length === 0 || restArgs.startsWith(',')) {
          return firstArg.value.replace(/\{\d+\}/g, '').length > 0;
        }
      }
    }
  }
  return false;
}

function extractWorkflowExpressions(raw: string): string[] {
  const expressions: string[] = [];
  let i = 0;
  while (i < raw.length) {
    const openIdx = raw.indexOf('${{', i);
    if (openIdx === -1) {
      break;
    }
    let j = openIdx + 3;
    let inSingle = false;
    let inDouble = false;
    let closed = false;
    while (j < raw.length) {
      const ch = raw[j];
      if (ch === '\'' && !inDouble) {
        if (inSingle && raw[j + 1] === '\'') {
          j += 2;
          continue;
        }
        inSingle = !inSingle;
      } else if (inDouble && ch === '\\') {
        j += 2;
        continue;
      } else if (ch === '"' && !inSingle) {
        inDouble = !inDouble;
      } else if (!inSingle && !inDouble && raw.startsWith('}}', j)) {
        expressions.push(raw.slice(openIdx + 3, j).trim());
        i = j + 2;
        closed = true;
        break;
      }
      j += 1;
    }
    if (!closed) {
      break;
    }
  }
  return expressions;
}

function hasBalancedQuotesAndParens(expr: string): boolean {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < expr.length; i += 1) {
    const ch = expr[i];
    if (ch === '\'' && !inDouble) {
      if (inSingle && expr[i + 1] === '\'') {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (inDouble && ch === '\\') {
      if (i + 1 >= expr.length) {
        return false;
      }
      i += 1;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble) {
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth < 0) {
          return false;
        }
      }
    }
  }
  return !inSingle && !inDouble && depth === 0;
}

function expressionGuaranteesRunIdOnTrigger(exprRaw: string, trigger: string): boolean {
  const expr = stripOuterParens(exprRaw);
  if (!expr || !hasBalancedQuotesAndParens(expr)) {
    return false;
  }

  const orIdx = findLastTopLevelOperator(expr, '||');
  if (orIdx !== -1) {
    const lhs = stripOuterParens(expr.slice(0, orIdx));
    const rhs = stripOuterParens(expr.slice(orIdx + 2));
    const andIdx = findLastTopLevelOperator(lhs, '&&');
    if (andIdx !== -1) {
      const cond = lhs.slice(0, andIdx).trim();
      const trueBranch = lhs.slice(andIdx + 2).trim();
      const condState = evaluateConditionForTrigger(cond, trigger);
      if (condState === 'false') {
        return expressionGuaranteesRunIdOnTrigger(rhs, trigger);
      }
      if (condState === 'true' && isDefinitelyTruthyValueExpr(trueBranch)) {
        return expressionGuaranteesRunIdOnTrigger(trueBranch, trigger);
      }
      return (
        isDefinitelyTruthyValueExpr(trueBranch) &&
        expressionGuaranteesRunIdOnTrigger(trueBranch, trigger) &&
        expressionGuaranteesRunIdOnTrigger(rhs, trigger)
      );
    }
    return (
      isDefinitelyTruthyValueExpr(lhs) &&
      expressionGuaranteesRunIdOnTrigger(lhs, trigger) &&
      expressionGuaranteesRunIdOnTrigger(rhs, trigger)
    );
  }

  const andIdx = findLastTopLevelOperator(expr, '&&');
  if (andIdx !== -1) {
    const cond = expr.slice(0, andIdx).trim();
    const trueBranch = expr.slice(andIdx + 2).trim();
    return (
      evaluateConditionForTrigger(cond, trigger) === 'true' &&
      expressionGuaranteesRunIdOnTrigger(trueBranch, trigger)
    );
  }

  return /\bgithub\.run_id\b/.test(stripQuotedLiterals(expr));
}

export function groupIsolatesTriggerByRunId(groupRaw: string, trigger: string): boolean {
  const expressions = extractWorkflowExpressions(groupRaw);
  return expressions.some((expr) => expressionGuaranteesRunIdOnTrigger(expr, trigger));
}

export function permissionsHaveWriteScope(permissionsNode: unknown): boolean {
  if (permissionsNode === undefined || permissionsNode === null) {
    return true;
  }
  if (isScalar(permissionsNode)) {
    if (
      typeof permissionsNode.value === 'string' &&
      permissionsNode.value.trim() === 'read-all'
    ) {
      return false;
    }
    return true;
  }
  if (isMap(permissionsNode)) {
    return permissionsNode.items.some(
      (pair) =>
        isPair(pair) &&
        isScalar(pair.value) &&
        typeof pair.value.value === 'string' &&
        pair.value.value.trim() === 'write'
    );
  }
  return true;
}
