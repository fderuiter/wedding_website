import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const SRC_ROOT = path.join(REPO_ROOT, 'src');

const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let basePath: string;
  if (specifier.startsWith('@/')) {
    basePath = path.join(SRC_ROOT, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }

  if (fs.existsSync(basePath) && fs.statSync(basePath).isFile()) {
    return basePath;
  }

  for (const ext of RESOLVE_EXTENSIONS) {
    const withExt = `${basePath}${ext}`;
    if (fs.existsSync(withExt) && fs.statSync(withExt).isFile()) {
      return withExt;
    }
  }

  for (const ext of RESOLVE_EXTENSIONS) {
    const indexFile = path.join(basePath, `index${ext}`);
    if (fs.existsSync(indexFile) && fs.statSync(indexFile).isFile()) {
      return indexFile;
    }
  }

  return null;
}

function extractStaticRuntimeSpecifiers(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const specifiers: string[] = [];

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly) {
        continue;
      }
      if (
        statement.importClause &&
        !statement.importClause.name &&
        statement.importClause.namedBindings &&
        ts.isNamedImports(statement.importClause.namedBindings) &&
        statement.importClause.namedBindings.elements.length > 0 &&
        statement.importClause.namedBindings.elements.every((el) => el.isTypeOnly)
      ) {
        continue;
      }
      if (ts.isStringLiteral(statement.moduleSpecifier)) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) {
        continue;
      }
      if (
        statement.exportClause &&
        ts.isNamedExports(statement.exportClause) &&
        statement.exportClause.elements.length > 0 &&
        statement.exportClause.elements.every((el) => el.isTypeOnly)
      ) {
        continue;
      }
      if (statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
        specifiers.push(statement.moduleSpecifier.text);
      }
    }
  }

  return specifiers;
}

function findStaticImportChains(entryRelativePath: string, targetPackage: string): string[][] {
  const entryAbsolutePath = path.join(REPO_ROOT, entryRelativePath);
  const visited = new Set<string>();
  const chains: string[][] = [];

  function walk(currentFile: string, trail: string[]) {
    if (visited.has(currentFile)) {
      return;
    }
    visited.add(currentFile);

    const specifiers = extractStaticRuntimeSpecifiers(currentFile);
    for (const specifier of specifiers) {
      if (specifier === targetPackage || specifier.startsWith(`${targetPackage}/`)) {
        chains.push([...trail, specifier]);
        continue;
      }
      const resolved = resolveLocalModule(currentFile, specifier);
      if (resolved) {
        walk(resolved, [...trail, path.relative(REPO_ROOT, resolved)]);
      }
    }
  }

  walk(entryAbsolutePath, [entryRelativePath]);
  return chains;
}

const DISALLOWED_FRAMER_MOTION_EXPORTS = new Set(['motion', 'domMax']);
const EXCLUDED_DIR_NAMES = new Set(['__tests__', 'mocks', 'testing']);

function collectProductionSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDED_DIR_NAMES.has(entry.name)) {
        continue;
      }
      results.push(...collectProductionSourceFiles(path.join(dir, entry.name)));
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    const name = entry.name;
    if (
      name.endsWith('.d.ts') ||
      name.includes('.test.') ||
      name.includes('.spec.') ||
      name.includes('.stories.')
    ) {
      continue;
    }

    if (RESOLVE_EXTENSIONS.some((ext) => name.endsWith(ext))) {
      results.push(path.join(dir, name));
    }
  }
  return results;
}

function findDisallowedFramerMotionImports(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : filePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const violations: string[] = [];

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      if (statement.importClause?.isTypeOnly || !ts.isStringLiteral(statement.moduleSpecifier)) {
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      if (specifier !== 'framer-motion' && !specifier.startsWith('framer-motion/')) {
        continue;
      }
      const namedBindings = statement.importClause?.namedBindings;
      if (!namedBindings) {
        continue;
      }
      if (ts.isNamespaceImport(namedBindings)) {
        violations.push(`${path.relative(REPO_ROOT, filePath)}: namespace import from '${specifier}'`);
      } else if (ts.isNamedImports(namedBindings)) {
        for (const el of namedBindings.elements) {
          if (el.isTypeOnly) {
            continue;
          }
          const importedName = el.propertyName?.text ?? el.name.text;
          if (DISALLOWED_FRAMER_MOTION_EXPORTS.has(importedName)) {
            violations.push(`${path.relative(REPO_ROOT, filePath)}: imports '${importedName}' from '${specifier}'`);
          }
        }
      }
    } else if (ts.isExportDeclaration(statement)) {
      if (
        statement.isTypeOnly ||
        !statement.moduleSpecifier ||
        !ts.isStringLiteral(statement.moduleSpecifier)
      ) {
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      if (specifier !== 'framer-motion' && !specifier.startsWith('framer-motion/')) {
        continue;
      }
      if (!statement.exportClause) {
        violations.push(`${path.relative(REPO_ROOT, filePath)}: wildcard re-export from '${specifier}'`);
      } else if (ts.isNamedExports(statement.exportClause)) {
        for (const el of statement.exportClause.elements) {
          if (el.isTypeOnly) {
            continue;
          }
          const exportedName = el.propertyName?.text ?? el.name.text;
          if (DISALLOWED_FRAMER_MOTION_EXPORTS.has(exportedName)) {
            violations.push(`${path.relative(REPO_ROOT, filePath)}: re-exports '${exportedName}' from '${specifier}'`);
          }
        }
      }
    }
  }

  return violations;
}

describe('Root layout framer-motion bundle boundary', () => {
  it.each([
    'src/app/layout.tsx',
    'src/components/ui/Overlay.tsx',
    'src/components/layout/RootLayoutClient.tsx',
  ])('%s has zero static runtime import chains to framer-motion', (entryPath) => {
    const chains = findStaticImportChains(entryPath, 'framer-motion');
    expect(chains).toEqual([]);
  });

  it('forbids static runtime imports of motion or domMax from framer-motion across src/', () => {
    const productionFiles = collectProductionSourceFiles(SRC_ROOT);
    expect(productionFiles.length).toBeGreaterThan(0);

    const violations = productionFiles.flatMap(findDisallowedFramerMotionImports);
    expect(violations).toEqual([]);
  });
});
