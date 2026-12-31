import fs from 'fs';
import path from 'path';
import ts from 'typescript';

const REPO_ROOT = process.cwd();
const SRC_ROOT = path.join(REPO_ROOT, 'src');

// Mirrors next.config.ts production `turbopack.resolveAlias` / webpack aliases when
// `shouldStripStaticDemoRuntime` is true (non-STATIC_EXPORT production builds).
const PRODUCTION_STATIC_DEMO_ALIASES: Readonly<Record<string, string>> = {
  '@/lib/staticDemo/runtime': path.join(SRC_ROOT, 'lib/staticDemo/runtime.noop.ts'),
  '@/components/demo/DemoContext': path.join(SRC_ROOT, 'components/demo/DemoContext.noop.ts'),
  '@/components/demo/DemoToolbar': path.join(SRC_ROOT, 'components/demo/DemoToolbar.noop.ts'),
  '@/components/demo/DemoSetupSlot': path.join(SRC_ROOT, 'components/demo/DemoSetupSlot.noop.ts'),
};

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  if (Object.prototype.hasOwnProperty.call(PRODUCTION_STATIC_DEMO_ALIASES, specifier)) {
    return PRODUCTION_STATIC_DEMO_ALIASES[specifier];
  }

  let basePath: string;
  if (specifier.startsWith('@/')) {
    basePath = path.join(SRC_ROOT, specifier.slice(2));
  } else if (specifier.startsWith('.')) {
    basePath = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }

  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.jsx`,
    `${basePath}.mjs`,
    path.join(basePath, 'index.ts'),
    path.join(basePath, 'index.tsx'),
    path.join(basePath, 'index.js'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }

  return null;
}

function collectStaticValueImports(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const scriptKind = filePath.endsWith('.tsx') || filePath.endsWith('.jsx')
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true, scriptKind);
  const specifiers: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) {
        // Side-effect import: `import 'foo'`
        specifiers.push(node.moduleSpecifier.text);
      } else if (!clause.isTypeOnly) {
        const hasDefault = Boolean(clause.name);
        const hasNamespace = Boolean(
          clause.namedBindings && ts.isNamespaceImport(clause.namedBindings),
        );
        const hasValueNamed = Boolean(
          clause.namedBindings &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.some((el) => !el.isTypeOnly),
        );
        if (hasDefault || hasNamespace || hasValueNamed) {
          specifiers.push(node.moduleSpecifier.text);
        }
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      if (
        !node.exportClause ||
        ts.isNamespaceExport(node.exportClause) ||
        node.exportClause.elements.some((el) => !el.isTypeOnly)
      ) {
        specifiers.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return specifiers;
}

function findStaticPackageImportChains(
  entryRelativePath: string,
  matchesPackage: (specifier: string) => boolean,
): string[][] {
  const entryAbsolutePath = path.join(REPO_ROOT, entryRelativePath);
  const visited = new Set<string>();
  const chains: string[][] = [];

  const dfs = (currentFile: string, trail: string[]): void => {
    if (visited.has(currentFile)) {
      return;
    }
    visited.add(currentFile);

    for (const specifier of collectStaticValueImports(currentFile)) {
      if (matchesPackage(specifier)) {
        chains.push([...trail, specifier]);
        continue;
      }

      const resolved = resolveLocalModule(currentFile, specifier);
      if (resolved && resolved.startsWith(REPO_ROOT)) {
        dfs(resolved, [...trail, path.relative(REPO_ROOT, resolved)]);
      }
    }
  };

  dfs(entryAbsolutePath, [entryRelativePath]);
  return chains;
}

function findStaticZodImportChains(entryRelativePath: string): string[][] {
  return findStaticPackageImportChains(
    entryRelativePath,
    (specifier) => specifier === 'zod' || specifier.startsWith('zod/'),
  );
}

function findStaticLocalImportChains(
  entryRelativePath: string,
  targetRelativePaths: readonly string[],
): string[][] {
  const entryAbsolutePath = path.join(REPO_ROOT, entryRelativePath);
  const targetAbsolutePaths = new Set(
    targetRelativePaths.map((relativePath) => path.join(REPO_ROOT, relativePath)),
  );
  const visited = new Set<string>();
  const chains: string[][] = [];

  const dfs = (currentFile: string, trail: string[]): void => {
    if (visited.has(currentFile)) {
      return;
    }
    visited.add(currentFile);

    for (const specifier of collectStaticValueImports(currentFile)) {
      const resolved = resolveLocalModule(currentFile, specifier);
      if (!resolved || !resolved.startsWith(REPO_ROOT)) {
        continue;
      }
      const nextTrail = [...trail, path.relative(REPO_ROOT, resolved)];
      if (targetAbsolutePaths.has(resolved)) {
        chains.push(nextTrail);
        continue;
      }
      dfs(resolved, nextTrail);
    }
  };

  dfs(entryAbsolutePath, [entryRelativePath]);
  return chains;
}

describe('Root-layout and public-route client bundle Zod exclusion guard', () => {
  it('reaches zero modules importing zod from src/components/ThemeProvider.tsx', () => {
    const chains = findStaticZodImportChains('src/components/ThemeProvider.tsx');
    expect(chains).toEqual([]);
  });

  it('reaches zero modules importing zod from src/components/layout/RootLayoutClient.tsx', () => {
    const chains = findStaticZodImportChains('src/components/layout/RootLayoutClient.tsx');
    expect(chains).toEqual([]);
  });

  it.each([
    'src/components/home/HomePageClient.tsx',
    'src/app/guest/GuestPortalClient.tsx',
    'src/app/guest/claim/GuestClaimClient.tsx',
    'src/app/guest/collect/GuestAddressCollectClient.tsx',
    'src/components/home/ScheduleRsvpDrawerBody.tsx',
    'src/components/photos/GuestPhotoDropzone.tsx',
    'src/components/WeddingPartyList.tsx',
    'src/app/things-to-do/components/ThingsToDoHeader.tsx',
    'src/app/things-to-do/components/ThingsToDoList.tsx',
    'src/app/weather/components/WeatherDateHeading.tsx',
    'src/features/weather/components/Forecast.tsx',
    'src/features/registry/pages/index.tsx',
    'src/features/registry/components/RegistryItemCard.tsx',
    'src/app/heart/HeartClient.tsx',
    'src/app/heart/components/HeartScene.tsx',
    'src/app/heart/components/Heart3D.tsx',
  ])('reaches zero modules importing zod from public route entrypoint %s', (entrypoint) => {
    const chains = findStaticZodImportChains(entrypoint);
    expect(chains).toEqual([]);
  });

  // Note: InvitationCodesClient.tsx, AdminRegistryClient.tsx, ThankYouNotesClient.tsx,
  // and SeatingChartClient.tsx currently import runtime UI/helpers through the
  // `@/features/registry` or `@/features/seating` barrels (which re-export server schemas).
  it.each([
    'src/app/admin/dashboard/AdminDashboardClient.tsx',
    'src/app/admin/dashboard/attractions/AttractionsDashboardClient.tsx',
    'src/app/admin/dashboard/content/ContentDashboardClient.tsx',
    'src/app/admin/dashboard/history/HistoryTimelineClient.tsx',
    'src/app/admin/dashboard/maintenance/MaintenanceHubClient.tsx',
    'src/app/admin/dashboard/media/MediaDashboardClient.tsx',
    'src/app/admin/dashboard/settings/AdminSettingsClient.tsx',
    'src/app/admin/dashboard/site-manager/SiteManagerClient.tsx',
    'src/app/admin/dashboard/sub-events/SubEventsMatrixClient.tsx',
    'src/app/admin/dashboard/wedding-party/WeddingPartyDashboardClient.tsx',
    'src/components/setup/SetupWizard.tsx',
    'src/features/registry/pages/add-item.tsx',
    'src/features/registry/pages/edit-item.tsx',
  ])('reaches zero modules importing zod from admin/setup/registry entrypoint %s', (entrypoint) => {
    const chains = findStaticZodImportChains(entrypoint);
    expect(chains).toEqual([]);
  });

  it('keeps extracted runtime leaf modules free of zod imports', () => {
    const leafModules = [
      'src/utils/urlSafety.ts',
      'src/features/content/brandMonogram.ts',
      'src/features/content/faqRuntime.ts',
      'src/features/registry/guestClaimClient.ts',
      'src/lib/modulesRuntime.ts',
      'src/lib/scene3dRuntime.ts',
      'src/lib/staticExport.js',
      'src/lib/theme/scene3d.ts',
      'src/lib/sampleData/archetypeMetadata.ts',
      'src/utils/guestSignInRecovery.ts',
      'src/utils/rsvpPromptsRuntime.ts',
      'src/utils/guestPhotoValidation.ts',
      'src/utils/uploadValidation.ts',
      'src/utils/cssTokenValidation.ts',
      'src/utils/contactValidation.ts',
      'src/utils/contributionValidation.ts',
      'src/utils/publicAddressValidation.ts',
      'src/utils/addressCollectionTag.ts',
      'src/hooks/useDraftPreviewListener.ts',
    ];

    for (const leafModule of leafModules) {
      expect(findStaticZodImportChains(leafModule)).toEqual([]);
    }
  });

  it('keeps RegistryItemCard.tsx free of static @stripe/react-stripe-js and qrcode.react imports', () => {
    const heavyCheckoutChains = findStaticPackageImportChains(
      'src/features/registry/components/RegistryItemCard.tsx',
      (specifier) =>
        specifier === '@stripe/react-stripe-js' ||
        specifier.startsWith('@stripe/react-stripe-js/') ||
        specifier === 'qrcode.react' ||
        specifier.startsWith('qrcode.react/'),
    );
    expect(heavyCheckoutChains).toEqual([]);
  });

  it('keeps GuestHelpModal.tsx and GuestHelpDialog.tsx free of static zod imports', () => {
    expect(findStaticZodImportChains('src/components/guest/GuestHelpModal.tsx')).toEqual([]);
    expect(findStaticZodImportChains('src/components/guest/GuestHelpDialog.tsx')).toEqual([]);
  });

  it('reaches zero static value import paths from RootLayoutClient.tsx to deferred GuestHelpDialog modules', () => {
    const deferredTargets = [
      'src/components/guest/GuestHelpDialog.tsx',
      'src/components/guest/GuestSignInLinkRecovery.tsx',
      'src/components/ui/SegmentedTabs.tsx',
      'src/components/ui/forms.tsx',
      'src/utils/linkifyText.ts',
      'src/utils/rsvpDeadline.ts',
      'src/utils/guestSignInRecovery.ts',
      'src/utils/dateTime.ts',
    ];
    const chains = findStaticLocalImportChains(
      'src/components/layout/RootLayoutClient.tsx',
      deferredTargets,
    );
    expect(chains).toEqual([]);
  });

  it('reaches zero static value import paths from GuestPortalClient.tsx to deferred RSVP workspace and timeline modules', () => {
    const deferredTargets = [
      'src/components/guest/HouseholdRsvpWorkspace.tsx',
      'src/hooks/useScheduleRsvpManager.ts',
      'src/components/schedule/InteractiveTimeline.tsx',
    ];
    const chains = findStaticLocalImportChains(
      'src/app/guest/GuestPortalClient.tsx',
      deferredTargets,
    );
    expect(chains).toEqual([]);
  });
});
