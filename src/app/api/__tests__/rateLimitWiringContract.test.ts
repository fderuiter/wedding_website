/** @jest-environment node */

import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { KNOWN_STATIC_API_PATHS } from '@/utils/rateLimitStaticPaths';

const REPO_ROOT = process.cwd();
const API_ROOT = path.join(REPO_ROOT, 'src', 'app', 'api');
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const EXEMPT_PROBE_PATHS = new Set(['/api/live']);

function discoverApiRouteFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') {
        continue;
      }
      results.push(...discoverApiRouteFiles(fullPath));
    } else if (entry.name === 'route.ts' || entry.name === 'route.tsx') {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function toApiRoutePath(routeFile: string): string {
  const relDir = path.relative(API_ROOT, path.dirname(routeFile)).replace(/\\/g, '/');
  return relDir ? `/api/${relDir}` : '/api';
}

function resolveModuleFile(fromFile: string, specifier: string): string | null {
  let basePath: string;
  if (specifier.startsWith('@/')) {
    basePath = path.join(REPO_ROOT, 'src', specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }

  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.mts`,
    `${basePath}.js`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

const sourceFileCache = new Map<string, ts.SourceFile>();

function getSourceFile(filePath: string): ts.SourceFile {
  let cached = sourceFileCache.get(filePath);
  if (!cached) {
    const content = fs.readFileSync(filePath, 'utf8');
    const scriptKind = filePath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    cached = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
    sourceFileCache.set(filePath, cached);
  }
  return cached;
}

function nodeContainsRateLimitOrMiddlewareCall(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node) => {
    if (found) return;
    if (ts.isCallExpression(current) && ts.isIdentifier(current.expression)) {
      if (
        current.expression.text === 'withApiMiddleware' ||
        current.expression.text === 'rateLimit'
      ) {
        found = true;
        return;
      }
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

function collectImports(sourceFile: ts.SourceFile): Map<string, { specifier: string; importedName: string }> {
  const imports = new Map<string, { specifier: string; importedName: string }>();
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) {
      continue;
    }
    const specifier = stmt.moduleSpecifier.text;
    const namedBindings = stmt.importClause?.namedBindings;
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        const localName = element.name.text;
        const importedName = element.propertyName?.text ?? localName;
        imports.set(localName, { specifier, importedName });
      }
    }
  }
  return imports;
}

function getTopLevelDeclarations(sourceFile: ts.SourceFile): Map<string, ts.Node> {
  const decls = new Map<string, ts.Node>();
  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      decls.set(stmt.name.text, stmt);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          decls.set(decl.name.text, decl);
        }
      }
    }
  }
  return decls;
}

function isExportedSymbolRateLimited(
  filePath: string,
  symbolName: string,
  visited: Set<string> = new Set()
): boolean {
  const visitKey = `${filePath}#${symbolName}`;
  if (visited.has(visitKey)) {
    return false;
  }
  visited.add(visitKey);

  const sourceFile = getSourceFile(filePath);
  const imports = collectImports(sourceFile);
  const decls = getTopLevelDeclarations(sourceFile);

  // 1. Check direct re-exports: `export { foo as POST } from './bar'` or `export { foo as POST }`
  for (const stmt of sourceFile.statements) {
    if (!ts.isExportDeclaration(stmt) || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) {
      continue;
    }
    for (const element of stmt.exportClause.elements) {
      const exportedName = element.name.text;
      if (exportedName !== symbolName) {
        continue;
      }
      const localOrSourceName = element.propertyName?.text ?? exportedName;
      if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
        const resolved = resolveModuleFile(filePath, stmt.moduleSpecifier.text);
        if (resolved) {
          return isExportedSymbolRateLimited(resolved, localOrSourceName, visited);
        }
        return false;
      }
      // Re-export of a local import or local declaration
      const imported = imports.get(localOrSourceName);
      if (imported) {
        const resolved = resolveModuleFile(filePath, imported.specifier);
        if (resolved) {
          return isExportedSymbolRateLimited(resolved, imported.importedName, visited);
        }
      }
      if (decls.has(localOrSourceName)) {
        return isDeclarationRateLimited(filePath, decls.get(localOrSourceName)!, imports, decls, visited);
      }
    }
  }

  // 2. Check direct exported declaration in this file
  const directDecl = decls.get(symbolName);
  if (directDecl) {
    return isDeclarationRateLimited(filePath, directDecl, imports, decls, visited);
  }

  return false;
}

function isDeclarationRateLimited(
  filePath: string,
  decl: ts.Node,
  imports: Map<string, { specifier: string; importedName: string }>,
  decls: Map<string, ts.Node>,
  visited: Set<string>
): boolean {
  if (nodeContainsRateLimitOrMiddlewareCall(decl)) {
    return true;
  }

  // Follow factory wrappers like `export const POST = createAdminBroadcastRoute(...)`
  if (ts.isVariableDeclaration(decl) && decl.initializer) {
    if (ts.isCallExpression(decl.initializer) && ts.isIdentifier(decl.initializer.expression)) {
      const calleeName = decl.initializer.expression.text;
      const importedCallee = imports.get(calleeName);
      if (importedCallee) {
        const resolved = resolveModuleFile(filePath, importedCallee.specifier);
        if (resolved) {
          return isExportedSymbolRateLimited(resolved, importedCallee.importedName, visited);
        }
      }
      const localCallee = decls.get(calleeName);
      if (localCallee) {
        return isDeclarationRateLimited(filePath, localCallee, imports, decls, visited);
      }
    }
    if (ts.isIdentifier(decl.initializer)) {
      const targetName = decl.initializer.text;
      const importedTarget = imports.get(targetName);
      if (importedTarget) {
        const resolved = resolveModuleFile(filePath, importedTarget.specifier);
        if (resolved) {
          return isExportedSymbolRateLimited(resolved, importedTarget.importedName, visited);
        }
      }
      const localTarget = decls.get(targetName);
      if (localTarget) {
        return isDeclarationRateLimited(filePath, localTarget, imports, decls, visited);
      }
    }
  }

  return false;
}

function getExportedHttpMethods(routeFile: string): string[] {
  const sourceFile = getSourceFile(routeFile);
  const methods = new Set<string>();

  for (const stmt of sourceFile.statements) {
    const isExported =
      ts.canHaveModifiers(stmt) &&
      Boolean(ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));

    if (isExported && ts.isFunctionDeclaration(stmt) && stmt.name && HTTP_METHODS.has(stmt.name.text)) {
      methods.add(stmt.name.text);
    } else if (isExported && ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && HTTP_METHODS.has(decl.name.text)) {
          methods.add(decl.name.text);
        }
      }
    } else if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const element of stmt.exportClause.elements) {
        if (HTTP_METHODS.has(element.name.text)) {
          methods.add(element.name.text);
        }
      }
    }
  }

  return Array.from(methods).sort();
}

describe('API Rate-Limit & Middleware Wiring Contract', () => {
  const allRouteFiles = discoverApiRouteFiles(API_ROOT);

  it('ensures every non-probe API route handler outside /api/live uses withApiMiddleware or rateLimit', () => {
    expect(allRouteFiles.length).toBeGreaterThan(0);

    const violations: string[] = [];
    const verifiedPaths = new Set<string>();

    for (const routeFile of allRouteFiles) {
      const apiPath = toApiRoutePath(routeFile);
      if (EXEMPT_PROBE_PATHS.has(apiPath)) {
        continue;
      }

      const exportedMethods = getExportedHttpMethods(routeFile);
      expect(exportedMethods.length).toBeGreaterThan(0);

      for (const method of exportedMethods) {
        const isWired = isExportedSymbolRateLimited(routeFile, method);
        if (!isWired) {
          violations.push(`${method} ${apiPath} (${path.relative(REPO_ROOT, routeFile)})`);
        }
      }
      verifiedPaths.add(apiPath);
    }

    expect(verifiedPaths.has('/api/uploads/[...path]')).toBe(true);
    expect(verifiedPaths.has('/api/registry/webhook/stripe')).toBe(true);
    expect(violations).toEqual([]);
  });

  it('ensures every non-probe path in KNOWN_STATIC_API_PATHS maps to a live route wired with withApiMiddleware or rateLimit', () => {
    const missingRoutes: string[] = [];
    const unwiredStaticPaths: string[] = [];

    for (const staticPath of KNOWN_STATIC_API_PATHS) {
      if (EXEMPT_PROBE_PATHS.has(staticPath)) {
        continue;
      }

      const relSubPath = staticPath.replace(/^\/api\/?/, '');
      const tsCandidate = path.join(API_ROOT, relSubPath, 'route.ts');
      const tsxCandidate = path.join(API_ROOT, relSubPath, 'route.tsx');
      const routeFile = fs.existsSync(tsCandidate)
        ? tsCandidate
        : fs.existsSync(tsxCandidate)
          ? tsxCandidate
          : null;

      if (!routeFile) {
        missingRoutes.push(staticPath);
        continue;
      }

      const exportedMethods = getExportedHttpMethods(routeFile);
      if (exportedMethods.length === 0) {
        unwiredStaticPaths.push(`${staticPath} (no exported HTTP handlers)`);
        continue;
      }

      for (const method of exportedMethods) {
        if (!isExportedSymbolRateLimited(routeFile, method)) {
          unwiredStaticPaths.push(`${method} ${staticPath}`);
        }
      }
    }

    expect(missingRoutes).toEqual([]);
    expect(unwiredStaticPaths).toEqual([]);
  });
});
