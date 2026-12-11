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

describe('Root layout framer-motion bundle boundary', () => {
  it.each([
    'src/app/layout.tsx',
    'src/components/ui/Overlay.tsx',
    'src/components/layout/RootLayoutClient.tsx',
  ])('%s has zero static runtime import chains to framer-motion', (entryPath) => {
    const chains = findStaticImportChains(entryPath, 'framer-motion');
    expect(chains).toEqual([]);
  });
});
