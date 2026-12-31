/**
 * @jest-environment node
 */
import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = process.cwd();
const PROMOTION_SCRIPT = path.join(REPO_ROOT, 'scripts', 'ghcr-release-promotion.sh');
const PERSIST_MOUNTS_SCRIPT = path.join(REPO_ROOT, 'scripts', 'persist-buildkit-mounts.sh');
const INTEGRITY_SCRIPT = path.join(REPO_ROOT, 'scripts', 'release-integrity.sh');

const TARGET_SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const INDEX_DIGEST = `sha256:${'1'.repeat(64)}`;
const AMD64_DIGEST = `sha256:${'2'.repeat(64)}`;
const ARM64_DIGEST = `sha256:${'3'.repeat(64)}`;

interface MockRegistryState {
  tagDigest?: string;
  rawManifests: Record<string, unknown>;
  provenanceBySubject: Record<string, unknown>;
  spdxV23BySubject?: Record<string, unknown>;
  spdxLegacyBySubject?: Record<string, unknown>;
  dockerCalls: string[][];
  dockerConfigPaths?: string[];
  ghCalls: string[][];
  skopeoCalls: string[][];
}

function makeProvenancePayload(options: {
  sourceRef?: unknown;
  omitSourceRef?: boolean;
  oidcDigest?: string;
  subjectRevision?: string;
  inputCommitSha?: string;
}): unknown[] {
  const {
    omitSourceRef = false,
    oidcDigest = TARGET_SHA,
    subjectRevision = TARGET_SHA,
    inputCommitSha,
  } = options;
  const hasExplicitSourceRef = Object.prototype.hasOwnProperty.call(options, 'sourceRef');
  const resolvedSourceRef = hasExplicitSourceRef ? options.sourceRef : 'refs/heads/main';
  const certificate: Record<string, unknown> = {
    sourceRepositoryDigest: oidcDigest,
  };
  if (!omitSourceRef && resolvedSourceRef !== undefined) {
    certificate.sourceRepositoryRef = resolvedSourceRef;
  }

  return [
    {
      verificationResult: {
        signature: {
          certificate,
        },
        statement: {
          subject: [
            {
              name: 'ghcr.io/fderuiter/wedding_website',
              annotations: subjectRevision
                ? { 'org.opencontainers.image.revision': subjectRevision }
                : {},
            },
          ],
          predicate: {
            buildDefinition: {
              externalParameters: inputCommitSha
                ? { inputs: { commit_sha: inputCommitSha } }
                : {},
              resolvedDependencies: [
                {
                  uri: 'git+https://github.com/fderuiter/wedding_website',
                  digest: { gitCommit: oidcDigest },
                },
              ],
            },
          },
        },
      },
    },
  ];
}

function makeSpdxPayload(
  archLabel: string,
  sourceRef: unknown = 'refs/heads/main',
  options?: { omitSourceRef?: boolean }
): unknown[] {
  const certificate: Record<string, unknown> = {};
  if (!options?.omitSourceRef && sourceRef !== undefined) {
    certificate.sourceRepositoryRef = sourceRef;
  }

  return [
    {
      verificationResult: {
        signature: {
          certificate,
        },
        statement: {
          predicate: {
            spdxVersion: 'SPDX-2.3',
            name: `wedding-website-${archLabel}`,
            packages: [{ name: 'wedding-website', SPDXID: `SPDXRef-${archLabel}` }],
          },
        },
      },
    },
  ];
}

function buildValidState(): MockRegistryState {
  const repo = 'ghcr.io/fderuiter/wedding_website';
  const indexUri = `${repo}@${INDEX_DIGEST}`;
  const amd64Uri = `${repo}@${AMD64_DIGEST}`;
  const arm64Uri = `${repo}@${ARM64_DIGEST}`;

  return {
    tagDigest: INDEX_DIGEST,
    rawManifests: {
      [indexUri]: {
        schemaVersion: 2,
        annotations: {
          'org.opencontainers.image.revision': TARGET_SHA,
        },
        manifests: [
          {
            digest: AMD64_DIGEST,
            platform: { os: 'linux', architecture: 'amd64' },
          },
          {
            digest: ARM64_DIGEST,
            platform: { os: 'linux', architecture: 'arm64' },
          },
        ],
      },
      [amd64Uri]: {
        schemaVersion: 2,
        annotations: {
          'org.opencontainers.image.revision': TARGET_SHA,
        },
      },
      [arm64Uri]: {
        schemaVersion: 2,
        annotations: {
          'org.opencontainers.image.revision': TARGET_SHA,
        },
      },
    },
    provenanceBySubject: {
      [`oci://${indexUri}`]: makeProvenancePayload({}),
      [`oci://${amd64Uri}`]: makeProvenancePayload({}),
      [`oci://${arm64Uri}`]: makeProvenancePayload({}),
    },
    spdxV23BySubject: {
      [`oci://${indexUri}`]: makeSpdxPayload('index'),
      [`oci://${amd64Uri}`]: makeSpdxPayload('amd64'),
      [`oci://${arm64Uri}`]: makeSpdxPayload('arm64'),
    },
    spdxLegacyBySubject: {},
    dockerCalls: [],
    ghCalls: [],
    skopeoCalls: [],
  };
}

function setupMockCliHarness(initialState: MockRegistryState): {
  tmpDir: string;
  binDir: string;
  stateFile: string;
  outputFile: string;
  summaryFile: string;
  readState: () => MockRegistryState;
  cleanup: () => void;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ghcr-promo-test-'));
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const stateFile = path.join(tmpDir, 'state.json');
  const outputFile = path.join(tmpDir, 'github-output.txt');
  const summaryFile = path.join(tmpDir, 'step-summary.md');
  fs.writeFileSync(stateFile, JSON.stringify(initialState, null, 2));
  fs.writeFileSync(outputFile, '');
  fs.writeFileSync(summaryFile, '');

  const mockDocker = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const stateFile = process.env.MOCK_STATE_FILE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);
state.dockerCalls.push(args);
if (args[0] === 'login' && process.env.DOCKER_CONFIG) {
  state.dockerConfigPaths = state.dockerConfigPaths || [];
  state.dockerConfigPaths.push(process.env.DOCKER_CONFIG);
  fs.writeFileSync(
    path.join(process.env.DOCKER_CONFIG, 'config.json'),
    JSON.stringify({ auths: { 'ghcr.io': { auth: 'mock-credentials' } } })
  );
}
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

if (args[0] === 'login') {
  process.exit(0);
}
if (args[0] === 'buildx' && args[1] === 'imagetools' && args[2] === 'inspect') {
  if (args[3] === '--format' && args[4] === '{{.Manifest.Digest}}') {
    if (!state.tagDigest) {
      process.exit(1);
    }
    process.stdout.write(state.tagDigest + '\\n');
    process.exit(0);
  }
  if (args[3] === '--raw') {
    const ref = args[4];
    const manifest = state.rawManifests[ref];
    if (!manifest) {
      process.exit(1);
    }
    process.stdout.write(JSON.stringify(manifest));
    process.exit(0);
  }
}
process.exit(1);
`;

  const mockGh = `#!/usr/bin/env node
const fs = require('fs');
const stateFile = process.env.MOCK_STATE_FILE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);
state.ghCalls.push(args);
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));

if (args[0] === 'attestation' && args[1] === 'verify') {
  const subject = args[2];
  const predIdx = args.indexOf('--predicate-type');
  const predType = predIdx >= 0 ? args[predIdx + 1] : '';
  if (predType === 'https://slsa.dev/provenance/v1') {
    const payload = state.provenanceBySubject[subject];
    if (!payload) process.exit(1);
    process.stdout.write(JSON.stringify(payload));
    process.exit(0);
  }
  if (predType === 'https://spdx.dev/Document/v2.3') {
    const payload = (state.spdxV23BySubject || {})[subject];
    if (!payload) process.exit(1);
    process.stdout.write(JSON.stringify(payload));
    process.exit(0);
  }
  if (predType === 'https://spdx.dev/Document') {
    const payload = (state.spdxLegacyBySubject || {})[subject];
    if (!payload) process.exit(1);
    process.stdout.write(JSON.stringify(payload));
    process.exit(0);
  }
}
process.exit(1);
`;

  const mockSkopeo = `#!/usr/bin/env node
const fs = require('fs');
const stateFile = process.env.MOCK_STATE_FILE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);
state.skopeoCalls.push(args);
fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
process.exit(0);
`;

  for (const [name, content] of [
    ['docker', mockDocker],
    ['gh', mockGh],
    ['skopeo', mockSkopeo],
  ] as const) {
    const binPath = path.join(binDir, name);
    fs.writeFileSync(binPath, content, { mode: 0o755 });
  }

  return {
    tmpDir,
    binDir,
    stateFile,
    outputFile,
    summaryFile,
    readState: () => JSON.parse(fs.readFileSync(stateFile, 'utf8')) as MockRegistryState,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function parseKeyValueFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    out[line.slice(0, eqIdx)] = line.slice(eqIdx + 1);
  }
  return out;
}

describe('GHCR release promotion and BuildKit cache mount helpers', () => {
  describe('workflow delegation contracts', () => {
    const ciWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'),
      'utf8'
    );
    const publishWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'publish-artifact.yml'),
      'utf8'
    );
    const releaseWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8'
    );
    const storybookWorkflow = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'storybook.yml'),
      'utf8'
    );

    it('wires ci.yml, storybook.yml, publish-artifact.yml, and release.yml steps to shared scripts with bounded timeouts', () => {
      const ciPersistRefs =
        ciWorkflow.match(/run:\s*bash scripts\/persist-buildkit-mounts\.sh/g) ?? [];
      expect(ciPersistRefs).toHaveLength(2);
      expect(publishWorkflow).toContain('bash scripts/persist-buildkit-mounts.sh');
      expect(publishWorkflow).toContain('bash scripts/ghcr-release-promotion.sh inspect-preflight');
      expect(publishWorkflow).toContain(
        'bash scripts/ghcr-release-promotion.sh extract-promoted-sboms'
      );
      expect(publishWorkflow).toContain(
        'bash scripts/ghcr-release-promotion.sh mirror-promoted-digests'
      );
      expect(publishWorkflow).toContain('bash scripts/release-integrity.sh generate-sums');
      expect(publishWorkflow).toContain('bash scripts/release-integrity.sh verify-sums');
      expect(publishWorkflow).toContain('bash scripts/release-integrity.sh verify-spdx');
      expect(publishWorkflow).toMatch(
        /name: promoted-oci-metadata[\s\S]*?\/tmp\/oci-handoff\/sha256-promoted\.sums/
      );
      expect(publishWorkflow).toContain(
        "- name: Download Verified OCI Archive Artifacts\n        if: needs.preflight.outputs.promote_existing != 'true'"
      );
      expect(ciWorkflow).toContain('bash scripts/release-integrity.sh generate-tree-sums');
      expect(ciWorkflow).toContain('bash scripts/release-integrity.sh verify-tree-sums');
      expect(storybookWorkflow).toContain('bash scripts/release-integrity.sh generate-tree-sums');
      expect(storybookWorkflow).toContain('bash scripts/release-integrity.sh verify-tree-sums');
      expect(releaseWorkflow).toContain(
        'bash scripts/ghcr-release-promotion.sh extract-release-sboms'
      );
      expect(releaseWorkflow).toContain('bash scripts/release-integrity.sh generate-sums');
      expect(releaseWorkflow).toContain('bash scripts/release-integrity.sh verify-sums');
      expect(releaseWorkflow).toContain(
        'bash scripts/release-integrity.sh extract-changelog-notes'
      );
      expect(releaseWorkflow).toMatch(
        /bash scripts\/release-integrity\.sh extract-changelog-notes \\\n\s+"\$TARGET_CHANGELOG" \\\n\s+"\$EXPECTED_VERSION"/
      );
    });

    it('exports and enforces out-of-band manifest digests across release.yml, storybook.yml, and ci.yml', () => {
      // release.yml: prepare-release exports sums_sha256 and release_notes_sha256; checkout-free publish-release enforces both via env:
      const prepareReleaseIdx = releaseWorkflow.indexOf('  prepare-release:');
      const publishReleaseIdx = releaseWorkflow.indexOf('  publish-release:');
      expect(prepareReleaseIdx).toBeGreaterThan(-1);
      expect(publishReleaseIdx).toBeGreaterThan(prepareReleaseIdx);
      const prepareReleaseJob = releaseWorkflow.slice(prepareReleaseIdx, publishReleaseIdx);
      const publishReleaseJob = releaseWorkflow.slice(publishReleaseIdx);

      expect(prepareReleaseJob).toContain('sums_sha256: ${{ steps.bundle.outputs.sums_sha256 }}');
      expect(prepareReleaseJob).toContain(
        'release_notes_sha256: ${{ steps.bundle.outputs.release_notes_sha256 }}'
      );
      expect(prepareReleaseJob).toContain('SUMS_SHA256=$(sha256sum "${ASSETS_DIR}/SHA256SUMS"');
      expect(prepareReleaseJob).toContain(
        'RELEASE_NOTES_SHA256=$(sha256sum /tmp/release-bundle/release-notes.md'
      );
      expect(prepareReleaseJob).toContain('echo "sums_sha256=${SUMS_SHA256}"');
      expect(prepareReleaseJob).toContain('echo "release_notes_sha256=${RELEASE_NOTES_SHA256}"');
      const generateSumsSection = prepareReleaseJob.slice(
        prepareReleaseJob.indexOf('generate-sums'),
        prepareReleaseJob.indexOf('verify-sums')
      );
      expect(generateSumsSection).not.toContain('release-notes.md');

      expect(publishReleaseJob).not.toContain('actions/checkout');
      expect(publishReleaseJob).toContain(
        'EXPECTED_SUMS_SHA256: ${{ needs.prepare-release.outputs.sums_sha256 }}'
      );
      expect(publishReleaseJob).toContain(
        'EXPECTED_RELEASE_NOTES_SHA256: ${{ needs.prepare-release.outputs.release_notes_sha256 }}'
      );
      expect(publishReleaseJob).toContain(
        'if [[ ! "${EXPECTED_SUMS_SHA256:-}" =~ ^[a-f0-9]{64}$ ]]; then'
      );
      expect(publishReleaseJob).toContain(
        'if [[ ! "${EXPECTED_RELEASE_NOTES_SHA256:-}" =~ ^[a-f0-9]{64}$ ]]; then'
      );
      const sumsCompareIdx = publishReleaseJob.indexOf(
        'if [ "$ACTUAL_SUMS_SHA256" != "$EXPECTED_SUMS_SHA256" ]; then'
      );
      const notesCompareIdx = publishReleaseJob.indexOf(
        'if [ "$ACTUAL_RELEASE_NOTES_SHA256" != "$EXPECTED_RELEASE_NOTES_SHA256" ]; then'
      );
      const releaseCheckSumsIdx = publishReleaseJob.indexOf('sha256sum --check --strict SHA256SUMS');
      const releaseAttestIdx = publishReleaseJob.indexOf('actions/attest-build-provenance@');
      expect(sumsCompareIdx).toBeGreaterThan(-1);
      expect(notesCompareIdx).toBeGreaterThan(-1);
      expect(sumsCompareIdx).toBeLessThan(releaseCheckSumsIdx);
      expect(notesCompareIdx).toBeLessThan(releaseCheckSumsIdx);
      expect(releaseCheckSumsIdx).toBeLessThan(releaseAttestIdx);

      // storybook.yml: read-only workflow exports storybook_sums_sha256 from build and workflow_call without attest-storybook
      expect(storybookWorkflow).not.toContain('attest-storybook:');
      expect(storybookWorkflow).not.toContain('attestations: write');
      expect(storybookWorkflow).toContain(
        'value: ${{ jobs.build.outputs.storybook_sums_sha256 }}'
      );
      expect(storybookWorkflow).toContain(
        'storybook_sums_sha256: ${{ steps.checksums.outputs.storybook_sums_sha256 }}'
      );
      expect(storybookWorkflow).toContain(
        'STORYBOOK_SUMS_SHA256=$(sha256sum storybook-static/SHA256SUMS'
      );
      expect(storybookWorkflow).toContain('if [[ ! "$STORYBOOK_SUMS_SHA256" =~ ^[a-f0-9]{64}$ ]]; then');
      expect(storybookWorkflow).toContain(
        'echo "storybook_sums_sha256=${STORYBOOK_SUMS_SHA256}" >> "$GITHUB_OUTPUT"'
      );

      // ci.yml: pages-verify, checkout-free attest-bundles, and prepare-docs enforce out-of-band digests
      const pagesVerifyIdx = ciWorkflow.indexOf('  pages-verify:');
      const ciCompleteIdx = ciWorkflow.indexOf('  ci-complete:');
      const attestBundlesIdx = ciWorkflow.indexOf('  attest-bundles:');
      const prepareDocsIdx = ciWorkflow.indexOf('  prepare-docs:');
      const deployDocsIdx = ciWorkflow.indexOf('  deploy-docs:');
      expect(pagesVerifyIdx).toBeGreaterThan(-1);
      expect(ciCompleteIdx).toBeGreaterThan(pagesVerifyIdx);
      expect(attestBundlesIdx).toBeGreaterThan(ciCompleteIdx);
      expect(prepareDocsIdx).toBeGreaterThan(attestBundlesIdx);
      expect(deployDocsIdx).toBeGreaterThan(prepareDocsIdx);

      const pagesVerifyJob = ciWorkflow.slice(pagesVerifyIdx, ciCompleteIdx);
      const attestBundlesJob = ciWorkflow.slice(attestBundlesIdx, prepareDocsIdx);
      const prepareDocsJob = ciWorkflow.slice(prepareDocsIdx, deployDocsIdx);

      expect(pagesVerifyJob).toContain(
        'pages_sums_sha256: ${{ steps.pages-checksums.outputs.pages_sums_sha256 }}'
      );
      expect(pagesVerifyJob).toContain(
        'EXPECTED_DOCS_PORTAL_SUMS_SHA256: ${{ needs.docs-build.outputs.docs_portal_sums_sha256 }}'
      );
      expect(pagesVerifyJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist --expected-sha256 "${EXPECTED_DOCS_PORTAL_SUMS_SHA256:-}"'
      );
      expect(pagesVerifyJob).toContain(
        'EXPECTED_DEMO_SUMS_SHA256: ${{ needs.static-export-build.outputs.demo_sums_sha256 }}'
      );
      expect(pagesVerifyJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/demo --expected-sha256 "${EXPECTED_DEMO_SUMS_SHA256:-}"'
      );
      expect(pagesVerifyJob).toContain(
        'EXPECTED_STORYBOOK_SUMS_SHA256: ${{ needs.storybook-build.outputs.storybook_sums_sha256 }}'
      );
      expect(pagesVerifyJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/storybook --expected-sha256 "${EXPECTED_STORYBOOK_SUMS_SHA256:-}"'
      );
      expect(pagesVerifyJob).toContain(
        'PAGES_SUMS_SHA256=$(sha256sum docs-portal/.vitepress/dist/SHA256SUMS'
      );
      expect(pagesVerifyJob).toContain('echo "pages_sums_sha256=${PAGES_SUMS_SHA256}" >> "$GITHUB_OUTPUT"');

      expect(attestBundlesJob).not.toContain('actions/checkout');
      expect(attestBundlesJob).toContain(
        'EXPECTED_STORYBOOK_SUMS_SHA256: ${{ needs.storybook-build.outputs.storybook_sums_sha256 }}'
      );
      expect(attestBundlesJob).toContain(
        'EXPECTED_PAGES_SUMS_SHA256: ${{ needs.pages-verify.outputs.pages_sums_sha256 }}'
      );
      expect(attestBundlesJob).toContain(
        'if [[ ! "${EXPECTED_STORYBOOK_SUMS_SHA256:-}" =~ ^[a-f0-9]{64}$ ]]; then'
      );
      expect(attestBundlesJob).toContain(
        'if [[ ! "${EXPECTED_PAGES_SUMS_SHA256:-}" =~ ^[a-f0-9]{64}$ ]]; then'
      );
      const attestCompareIdx = attestBundlesJob.indexOf(
        'if [ "$ACTUAL_SUMS_SHA256" != "$expected_sums_sha256" ]; then'
      );
      const attestCheckSumsIdx = attestBundlesJob.indexOf('sha256sum --check --strict SHA256SUMS');
      const attestActionIdx = attestBundlesJob.indexOf('actions/attest-build-provenance@');
      expect(attestCompareIdx).toBeGreaterThan(-1);
      expect(attestCompareIdx).toBeLessThan(attestCheckSumsIdx);
      expect(attestCheckSumsIdx).toBeLessThan(attestActionIdx);

      expect(prepareDocsJob).toContain(
        'EXPECTED_PAGES_SUMS_SHA256: ${{ needs.pages-verify.outputs.pages_sums_sha256 }}'
      );
      expect(prepareDocsJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist --expected-sha256 "${EXPECTED_PAGES_SUMS_SHA256:-}"'
      );
      expect(prepareDocsJob).toContain(
        'EXPECTED_DEMO_SUMS_SHA256: ${{ needs.static-export-build.outputs.demo_sums_sha256 }}'
      );
      expect(prepareDocsJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/demo --expected-sha256 "${EXPECTED_DEMO_SUMS_SHA256:-}"'
      );
      expect(prepareDocsJob).toContain(
        'EXPECTED_STORYBOOK_SUMS_SHA256: ${{ needs.storybook-build.outputs.storybook_sums_sha256 }}'
      );
      expect(prepareDocsJob).toContain(
        'bash scripts/release-integrity.sh verify-tree-sums docs-portal/.vitepress/dist/storybook --expected-sha256 "${EXPECTED_STORYBOOK_SUMS_SHA256:-}"'
      );
    });
  });

  describe('scripts/ghcr-release-promotion.sh inspect-preflight', () => {
    it('skips GHCR inspection on workflow_call events without calling docker or gh', () => {
      const harness = setupMockCliHarness(buildValidState());
      try {
        const stdout = execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            GITHUB_OUTPUT: harness.outputFile,
            GITHUB_STEP_SUMMARY: harness.summaryFile,
            EVENT_NAME: 'workflow_call',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        expect(stdout).toContain("Event 'workflow_call' builds fresh artifacts");
        expect(parseKeyValueFile(harness.outputFile)).toEqual({
          promote_existing: 'false',
          amd64_digest: '',
          arm64_digest: '',
          source_index_digest: '',
        });
        const recorded = harness.readState();
        expect(recorded.dockerCalls).toHaveLength(0);
        expect(recorded.ghCalls).toHaveLength(0);
      } finally {
        harness.cleanup();
      }
    });

    it('promotes verified multi-platform GHCR images on tag push and workflow_dispatch runs', () => {
      for (const eventName of ['push', 'workflow_dispatch'] as const) {
        const harness = setupMockCliHarness(buildValidState());
        try {
          execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: harness.stateFile,
              GITHUB_OUTPUT: harness.outputFile,
              GITHUB_STEP_SUMMARY: harness.summaryFile,
              GH_TOKEN: 'ghs_test_token',
              GITHUB_ACTOR_LOGIN: 'fderuiter',
              EVENT_NAME: eventName,
              RESOLVED_SHA: TARGET_SHA.toUpperCase(),
              GITHUB_REPOSITORY: 'FdeRuiter/Wedding_Website',
              REPO_OWNER: 'fderuiter',
              SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
            },
            encoding: 'utf8',
          });

          expect(parseKeyValueFile(harness.outputFile)).toEqual({
            promote_existing: 'true',
            amd64_digest: AMD64_DIGEST,
            arm64_digest: ARM64_DIGEST,
            source_index_digest: INDEX_DIGEST,
          });
          const summary = fs.readFileSync(harness.summaryFile, 'utf8');
          expect(summary).toContain('Verified Existing Attested GHCR Artifact');
          expect(summary).toContain(AMD64_DIGEST);
          expect(summary).toContain(ARM64_DIGEST);

          const recorded = harness.readState();
          expect(recorded.dockerCalls[0]).toEqual([
            'login',
            'ghcr.io',
            '-u',
            'fderuiter',
            '--password-stdin',
          ]);
        } finally {
          harness.cleanup();
        }
      }
    });

    it('supports workflow_run burst-commit provenance while rejecting conflicting input vs subject revisions', () => {
      const burstState = buildValidState();
      const repo = 'ghcr.io/fderuiter/wedding_website';
      for (const uri of [
        `oci://${repo}@${INDEX_DIGEST}`,
        `oci://${repo}@${AMD64_DIGEST}`,
        `oci://${repo}@${ARM64_DIGEST}`,
      ]) {
        // OIDC certificate reflects newer main tip OTHER_SHA, while built subject & input_sha match TARGET_SHA
        burstState.provenanceBySubject[uri] = makeProvenancePayload({
          oidcDigest: OTHER_SHA,
          subjectRevision: TARGET_SHA,
          inputCommitSha: TARGET_SHA,
        });
      }

      const okHarness = setupMockCliHarness(burstState);
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${okHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: okHarness.stateFile,
            GITHUB_OUTPUT: okHarness.outputFile,
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });
        expect(parseKeyValueFile(okHarness.outputFile).promote_existing).toBe('true');
      } finally {
        okHarness.cleanup();
      }

      const conflictState = buildValidState();
      conflictState.provenanceBySubject[`oci://${repo}@${AMD64_DIGEST}`] = makeProvenancePayload({
        oidcDigest: TARGET_SHA,
        subjectRevision: OTHER_SHA,
        inputCommitSha: TARGET_SHA,
      });

      const conflictHarness = setupMockCliHarness(conflictState);
      try {
        const stdout = execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${conflictHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: conflictHarness.stateFile,
            GITHUB_OUTPUT: conflictHarness.outputFile,
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });
        expect(stdout).toContain('OIDC provenance attestation verification failed');
        expect(parseKeyValueFile(conflictHarness.outputFile).promote_existing).toBe('false');
      } finally {
        conflictHarness.cleanup();
      }
    });

    it('falls back cleanly when target commit predates scripts/ghcr-release-promotion.sh', () => {
      const harness = setupMockCliHarness(buildValidState());
      const gitDir = path.join(harness.tmpDir, 'repo');
      fs.mkdirSync(gitDir, { recursive: true });

      try {
        const gitEnv = {
          ...process.env,
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        };
        execFileSync('git', ['init', '-b', 'main'], { cwd: gitDir, env: gitEnv });
        fs.writeFileSync(path.join(gitDir, 'README.md'), 'legacy commit\n');
        execFileSync('git', ['add', 'README.md'], { cwd: gitDir, env: gitEnv });
        execFileSync('git', ['commit', '-m', 'legacy'], { cwd: gitDir, env: gitEnv });
        const legacySha = execFileSync('git', ['rev-parse', 'HEAD'], {
          cwd: gitDir,
          env: gitEnv,
          encoding: 'utf8',
        }).trim();

        fs.mkdirSync(path.join(gitDir, 'scripts'), { recursive: true });
        fs.copyFileSync(PROMOTION_SCRIPT, path.join(gitDir, 'scripts', 'ghcr-release-promotion.sh'));
        execFileSync('git', ['add', 'scripts/ghcr-release-promotion.sh'], {
          cwd: gitDir,
          env: gitEnv,
        });
        execFileSync('git', ['commit', '-m', 'add helper'], { cwd: gitDir, env: gitEnv });

        const stdout = execFileSync(
          'bash',
          [path.join(gitDir, 'scripts', 'ghcr-release-promotion.sh'), 'inspect-preflight'],
          {
            cwd: gitDir,
            env: {
              ...process.env,
              PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: harness.stateFile,
              GITHUB_OUTPUT: harness.outputFile,
              EVENT_NAME: 'workflow_dispatch',
              RESOLVED_SHA: legacySha,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            },
            encoding: 'utf8',
          }
        );

        expect(stdout).toContain('predates scripts/ghcr-release-promotion.sh');
        expect(parseKeyValueFile(harness.outputFile).promote_existing).toBe('false');
        expect(harness.readState().dockerCalls).toHaveLength(0);
      } finally {
        harness.cleanup();
      }
    });

    it.each([
      [
        'missing GHCR tag manifest',
        (s: MockRegistryState) => {
          s.tagDigest = undefined;
        },
        'No existing GHCR manifest found',
      ],
      [
        'missing arm64 manifest in OCI index',
        (s: MockRegistryState) => {
          s.rawManifests[`ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] = {
            schemaVersion: 2,
            annotations: { 'org.opencontainers.image.revision': TARGET_SHA },
            manifests: [
              { digest: AMD64_DIGEST, platform: { os: 'linux', architecture: 'amd64' } },
            ],
          };
        },
        'missing valid linux/amd64 or linux/arm64 manifest digests',
      ],
      [
        'mismatched index revision annotation',
        (s: MockRegistryState) => {
          s.rawManifests[`ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] = {
            schemaVersion: 2,
            annotations: { 'org.opencontainers.image.revision': OTHER_SHA },
            manifests: [
              { digest: AMD64_DIGEST, platform: { os: 'linux', architecture: 'amd64' } },
              { digest: ARM64_DIGEST, platform: { os: 'linux', architecture: 'arm64' } },
            ],
          };
        },
        'does not match',
      ],
      [
        'untrusted pull_request certificate ref on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: 'refs/pull/99/merge' });
        },
        'OIDC provenance attestation verification failed',
      ],
      [
        'missing sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
            makeProvenancePayload({ omitSourceRef: true });
        },
        'OIDC provenance attestation verification failed',
      ],
      [
        'null sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: null });
        },
        'OIDC provenance attestation verification failed',
      ],
      [
        'non-string sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: 123 });
        },
        'OIDC provenance attestation verification failed',
      ],
      [
        'empty sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: '' });
        },
        'OIDC provenance attestation verification failed',
      ],
      [
        'missing sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', undefined, { omitSourceRef: true });
          }
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
      [
        'null sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', null);
          }
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
      [
        'non-string sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', 123);
          }
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
      [
        'empty sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', '');
          }
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
      [
        'empty sourceRepositoryRef on legacy SPDX SBOM',
        (s: MockRegistryState) => {
          const subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
          if (s.spdxV23BySubject) {
            delete s.spdxV23BySubject[subject];
          }
          s.spdxLegacyBySubject = {
            [subject]: makeSpdxPayload('arm64-legacy', ''),
          };
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
      [
        'missing SPDX SBOM attestation on architecture digest',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            delete s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`];
          }
        },
        'OIDC SPDX SBOM attestation verification failed',
      ],
    ])('falls back to native matrix build on %s', (_label, mutate, expectedMessage) => {
      const state = buildValidState();
      mutate(state);
      const harness = setupMockCliHarness(state);
      try {
        const stdout = execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            GITHUB_OUTPUT: harness.outputFile,
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        expect(stdout).toContain(expectedMessage);
        expect(parseKeyValueFile(harness.outputFile)).toEqual({
          promote_existing: 'false',
          amd64_digest: '',
          arm64_digest: '',
          source_index_digest: '',
        });
      } finally {
        harness.cleanup();
      }
    });

    it('promotes when mixed attestation arrays contain invalid refs alongside an authorized entry', () => {
      const state = buildValidState();
      const arm64Subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
      state.provenanceBySubject[arm64Subject] = [
        ...makeProvenancePayload({ omitSourceRef: true }),
        ...makeProvenancePayload({ sourceRef: null }),
        ...makeProvenancePayload({ sourceRef: 123 }),
        ...makeProvenancePayload({ sourceRef: '' }),
        ...makeProvenancePayload({ sourceRef: 'refs/pull/42/merge' }),
        ...makeProvenancePayload({ sourceRef: 'refs/tags/v2.1.0' }),
      ];
      state.spdxV23BySubject = {
        ...state.spdxV23BySubject,
        [arm64Subject]: [
          ...makeSpdxPayload('arm64-missing', undefined, { omitSourceRef: true }),
          ...makeSpdxPayload('arm64-null', null),
          ...makeSpdxPayload('arm64-number', 123),
          ...makeSpdxPayload('arm64-empty', ''),
          ...makeSpdxPayload('arm64-valid', 'refs/tags/v2.1.0'),
        ],
      };

      const harness = setupMockCliHarness(state);
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            GITHUB_OUTPUT: harness.outputFile,
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        expect(parseKeyValueFile(harness.outputFile)).toEqual({
          promote_existing: 'true',
          amd64_digest: AMD64_DIGEST,
          arm64_digest: ARM64_DIGEST,
          source_index_digest: INDEX_DIGEST,
        });
      } finally {
        harness.cleanup();
      }
    });

    it('fails closed when RESOLVED_SHA is malformed or GITHUB_REPOSITORY is missing', () => {
      const harness = setupMockCliHarness(buildValidState());
      try {
        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: harness.stateFile,
              GITHUB_OUTPUT: harness.outputFile,
              EVENT_NAME: 'push',
              RESOLVED_SHA: 'not-a-sha',
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            },
            stdio: 'pipe',
          })
        ).toThrow();

        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: harness.stateFile,
              GITHUB_OUTPUT: harness.outputFile,
              EVENT_NAME: 'push',
              RESOLVED_SHA: TARGET_SHA,
              GITHUB_REPOSITORY: '',
            },
            stdio: 'pipe',
          })
        ).toThrow();
      } finally {
        harness.cleanup();
      }
    });

    it('removes temporary DOCKER_CONFIG directory after inspect-preflight succeeds, falls back, or fails', () => {
      // 1. Normal promotion success (exit 0)
      const successHarness = setupMockCliHarness(buildValidState());
      const successRunnerTemp = path.join(successHarness.tmpDir, 'runner-temp');
      fs.mkdirSync(successRunnerTemp, { recursive: true });
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${successHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: successHarness.stateFile,
            GITHUB_OUTPUT: successHarness.outputFile,
            GITHUB_STEP_SUMMARY: successHarness.summaryFile,
            RUNNER_TEMP: successRunnerTemp,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'fderuiter',
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        const dockerConfigPaths = successHarness.readState().dockerConfigPaths ?? [];
        expect(dockerConfigPaths).toHaveLength(1);
        expect(dockerConfigPaths[0]).toMatch(
          new RegExp(`^${successRunnerTemp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-config-`)
        );
        expect(fs.existsSync(dockerConfigPaths[0])).toBe(false);
        expect(
          fs.readdirSync(successRunnerTemp).filter((entry) => entry.startsWith('docker-config-'))
        ).toHaveLength(0);
      } finally {
        successHarness.cleanup();
      }

      // 2. Fallback exit via fallback_to_build (exit 0)
      const fallbackState = buildValidState();
      fallbackState.tagDigest = undefined;
      const fallbackHarness = setupMockCliHarness(fallbackState);
      const fallbackRunnerTemp = path.join(fallbackHarness.tmpDir, 'runner-temp');
      fs.mkdirSync(fallbackRunnerTemp, { recursive: true });
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${fallbackHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: fallbackHarness.stateFile,
            GITHUB_OUTPUT: fallbackHarness.outputFile,
            RUNNER_TEMP: fallbackRunnerTemp,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'fderuiter',
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        const dockerConfigPaths = fallbackHarness.readState().dockerConfigPaths ?? [];
        expect(dockerConfigPaths).toHaveLength(1);
        expect(fs.existsSync(dockerConfigPaths[0])).toBe(false);
        expect(
          fs.readdirSync(fallbackRunnerTemp).filter((entry) => entry.startsWith('docker-config-'))
        ).toHaveLength(0);
      } finally {
        fallbackHarness.cleanup();
      }

      // 3. Non-zero failure after docker login (missing GITHUB_OUTPUT)
      const failHarness = setupMockCliHarness(buildValidState());
      const failRunnerTemp = path.join(failHarness.tmpDir, 'runner-temp');
      fs.mkdirSync(failRunnerTemp, { recursive: true });
      try {
        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${failHarness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: failHarness.stateFile,
              GITHUB_OUTPUT: '',
              RUNNER_TEMP: failRunnerTemp,
              GH_TOKEN: 'ghs_test_token',
              GITHUB_ACTOR_LOGIN: 'fderuiter',
              EVENT_NAME: 'push',
              RESOLVED_SHA: TARGET_SHA,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            },
            stdio: 'pipe',
          })
        ).toThrow();

        const dockerConfigPaths = failHarness.readState().dockerConfigPaths ?? [];
        expect(dockerConfigPaths).toHaveLength(1);
        expect(fs.existsSync(dockerConfigPaths[0])).toBe(false);
        expect(
          fs.readdirSync(failRunnerTemp).filter((entry) => entry.startsWith('docker-config-'))
        ).toHaveLength(0);
      } finally {
        failHarness.cleanup();
      }
    });
  });

  describe('scripts/ghcr-release-promotion.sh publish promotion subcommands', () => {
    it('extracts per-arch SPDX SBOMs (including legacy predicate fallback) and mirrors digests to Docker Hub', () => {
      const state = buildValidState();
      const arm64Subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
      if (state.spdxV23BySubject) {
        delete state.spdxV23BySubject[arm64Subject];
      }
      state.spdxLegacyBySubject = {
        [arm64Subject]: makeSpdxPayload('arm64-legacy', 'refs/tags/v1.2.3'),
      };

      const harness = setupMockCliHarness(state);
      const handoffDir = path.join(harness.tmpDir, 'oci-handoff');
      const digestsDir = path.join(harness.tmpDir, 'digests');

      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'extract-promoted-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            OCI_HANDOFF_DIR: handoffDir,
            IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
            PROMOTED_AMD64_DIGEST: AMD64_DIGEST,
            PROMOTED_ARM64_DIGEST: ARM64_DIGEST,
            REVISION: '',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        const amd64Sbom = JSON.parse(
          fs.readFileSync(path.join(handoffDir, 'sbom-amd64.spdx.json'), 'utf8')
        ) as { spdxVersion: string; name: string };
        const arm64Sbom = JSON.parse(
          fs.readFileSync(path.join(handoffDir, 'sbom-arm64.spdx.json'), 'utf8')
        ) as { spdxVersion: string; name: string };
        expect(amd64Sbom).toMatchObject({
          spdxVersion: 'SPDX-2.3',
          name: 'wedding-website-amd64',
        });
        expect(arm64Sbom).toMatchObject({
          spdxVersion: 'SPDX-2.3',
          name: 'wedding-website-arm64-legacy',
        });

        execFileSync('bash', [PROMOTION_SCRIPT, 'mirror-promoted-digests'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            DIGESTS_DIR: digestsDir,
            IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
            PROMOTED_INDEX_DIGEST: INDEX_DIGEST,
            PROMOTED_AMD64_DIGEST: AMD64_DIGEST,
            PROMOTED_ARM64_DIGEST: ARM64_DIGEST,
            REVISION: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        expect(fs.readFileSync(path.join(digestsDir, 'amd64.digest'), 'utf8').trim()).toBe(
          AMD64_DIGEST
        );
        expect(fs.readFileSync(path.join(digestsDir, 'arm64.digest'), 'utf8').trim()).toBe(
          ARM64_DIGEST
        );
        expect(harness.readState().skopeoCalls).toEqual([]);
      } finally {
        harness.cleanup();
      }
    });

    it('fails closed during publish promotion when index digests or revision drift from preflight', () => {
      const driftedState = buildValidState();
      driftedState.rawManifests[`ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] = {
        schemaVersion: 2,
        annotations: { 'org.opencontainers.image.revision': OTHER_SHA },
        manifests: [
          { digest: AMD64_DIGEST, platform: { os: 'linux', architecture: 'amd64' } },
          { digest: ARM64_DIGEST, platform: { os: 'linux', architecture: 'arm64' } },
        ],
      };

      const harness = setupMockCliHarness(driftedState);
      try {
        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'mirror-promoted-digests'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: harness.stateFile,
              DIGESTS_DIR: path.join(harness.tmpDir, 'digests'),
              IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
              PROMOTED_INDEX_DIGEST: INDEX_DIGEST,
              PROMOTED_AMD64_DIGEST: AMD64_DIGEST,
              PROMOTED_ARM64_DIGEST: ARM64_DIGEST,
              REVISION: TARGET_SHA,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            },
            stdio: 'pipe',
          })
        ).toThrow();
      } finally {
        harness.cleanup();
      }
    });

    it.each([
      [
        'missing sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${AMD64_DIGEST}`] =
            makeProvenancePayload({ omitSourceRef: true });
        },
      ],
      [
        'null sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${AMD64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: null });
        },
      ],
      [
        'non-string sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${AMD64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: 123 });
        },
      ],
      [
        'empty sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${AMD64_DIGEST}`] =
            makeProvenancePayload({ sourceRef: '' });
        },
      ],
      [
        'missing sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', undefined, { omitSourceRef: true });
          }
        },
      ],
      [
        'null sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', null);
          }
        },
      ],
      [
        'non-string sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', 123);
          }
        },
      ],
      [
        'empty sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', '');
          }
        },
      ],
      [
        'empty sourceRepositoryRef on legacy SPDX SBOM',
        (s: MockRegistryState) => {
          const subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
          if (s.spdxV23BySubject) {
            delete s.spdxV23BySubject[subject];
          }
          s.spdxLegacyBySubject = {
            [subject]: makeSpdxPayload('arm64-legacy', ''),
          };
        },
      ],
    ])('extract-promoted-sboms exits non-zero on %s', (_label, mutate) => {
      const state = buildValidState();
      mutate(state);
      const harness = setupMockCliHarness(state);
      try {
        const result = spawnSync('bash', [PROMOTION_SCRIPT, 'extract-promoted-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            OCI_HANDOFF_DIR: path.join(harness.tmpDir, 'oci-handoff'),
            IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
            PROMOTED_AMD64_DIGEST: AMD64_DIGEST,
            PROMOTED_ARM64_DIGEST: ARM64_DIGEST,
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });
        expect(result.status).not.toBe(0);
      } finally {
        harness.cleanup();
      }
    });

    it('extract-promoted-sboms selects valid SPDX entry from mixed invalid/valid arrays', () => {
      const state = buildValidState();
      const arm64Subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
      state.provenanceBySubject[arm64Subject] = [
        ...makeProvenancePayload({ omitSourceRef: true }),
        ...makeProvenancePayload({ sourceRef: null }),
        ...makeProvenancePayload({ sourceRef: 42 }),
        ...makeProvenancePayload({ sourceRef: '' }),
        ...makeProvenancePayload({ sourceRef: 'refs/heads/main' }),
      ];
      state.spdxV23BySubject = {
        ...state.spdxV23BySubject,
        [arm64Subject]: [
          ...makeSpdxPayload('arm64-invalid-missing', undefined, { omitSourceRef: true }),
          ...makeSpdxPayload('arm64-invalid-null', null),
          ...makeSpdxPayload('arm64-invalid-num', 42),
          ...makeSpdxPayload('arm64-invalid-empty', ''),
          ...makeSpdxPayload('arm64-authorized', 'refs/tags/v2.1.0'),
        ],
      };

      const harness = setupMockCliHarness(state);
      const handoffDir = path.join(harness.tmpDir, 'oci-handoff');
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'extract-promoted-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            OCI_HANDOFF_DIR: handoffDir,
            IMAGE_REPOSITORY: 'ghcr.io/fderuiter/wedding_website',
            PROMOTED_AMD64_DIGEST: AMD64_DIGEST,
            PROMOTED_ARM64_DIGEST: ARM64_DIGEST,
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });

        const arm64Sbom = JSON.parse(
          fs.readFileSync(path.join(handoffDir, 'sbom-arm64.spdx.json'), 'utf8')
        ) as { name: string };
        expect(arm64Sbom.name).toBe('wedding-website-arm64-authorized');
      } finally {
        harness.cleanup();
      }
    });
  });

  describe('scripts/persist-buildkit-mounts.sh', () => {
    it('skips docker buildx when both cache hits are true and omits empty tar archives on GHA layer hits', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persist-mounts-test-'));
      const binDir = path.join(tmpDir, 'bin');
      const mountCacheDir = path.join(tmpDir, 'mounts');
      const callsFile = path.join(tmpDir, 'docker-calls.json');
      fs.mkdirSync(binDir, { recursive: true });
      fs.writeFileSync(callsFile, '[]');

      const mockDocker = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const callsFile = process.env.MOCK_DOCKER_CALLS;
const calls = JSON.parse(fs.readFileSync(callsFile, 'utf8'));
const args = process.argv.slice(2);
const stdin = fs.readFileSync(0, 'utf8');
calls.push({ args, stdin });
fs.writeFileSync(callsFile, JSON.stringify(calls, null, 2));

const outArg = args.find((a) => a.startsWith('--output'));
const destIdx = args.indexOf('--output');
const outputSpec = destIdx >= 0 ? args[destIdx + 1] : (outArg || '');
const destMatch = outputSpec.match(/dest=([^,]+)/);
if (!destMatch) process.exit(1);
const outDir = destMatch[1];

const mode = process.env.MOCK_MOUNT_POPULATION || 'empty';
if (mode === 'empty-dirs-tar') {
  // Simulate an exporter producing a directory-only tar archive with zero regular files
  const stageDir = fs.mkdtempSync(path.join(outDir, 'stage-'));
  fs.mkdirSync(path.join(stageDir, 'app', '.next', 'cache'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'next'), { recursive: true });
  execFileSync('tar', ['-cf', path.join(outDir, 'next', 'mounts.tar'), '-C', stageDir, 'app/.next/cache']);
  fs.rmSync(stageDir, { recursive: true, force: true });
} else if (mode === 'populated') {
  const stageDir = fs.mkdtempSync(path.join(outDir, 'stage-'));
  fs.mkdirSync(path.join(stageDir, 'root', '.npm'), { recursive: true });
  fs.writeFileSync(path.join(stageDir, 'root', '.npm', 'pkg.tgz'), 'cached-npm-tarball');
  fs.mkdirSync(path.join(stageDir, 'var', 'cache', 'apt'), { recursive: true });
  fs.mkdirSync(path.join(stageDir, 'var', 'lib', 'apt'), { recursive: true });
  fs.mkdirSync(path.join(outDir, 'deps'), { recursive: true });
  execFileSync('tar', [
    '-cf',
    path.join(outDir, 'deps', 'mounts.tar'),
    '-C',
    stageDir,
    'var/cache/apt',
    'var/lib/apt',
    'root/.npm',
  ]);

  fs.mkdirSync(path.join(stageDir, 'app', '.next', 'cache'), { recursive: true });
  fs.writeFileSync(path.join(stageDir, 'app', '.next', 'cache', 'webpack.pack'), 'cached-next');
  fs.mkdirSync(path.join(outDir, 'next'), { recursive: true });
  execFileSync('tar', [
    '-cf',
    path.join(outDir, 'next', 'mounts.tar'),
    '-C',
    stageDir,
    'app/.next/cache',
  ]);
  fs.rmSync(stageDir, { recursive: true, force: true });
}
process.exit(0);
`;
      fs.writeFileSync(path.join(binDir, 'docker'), mockDocker, { mode: 0o755 });

      try {
        // 1. Both caches hit -> exits immediately without calling docker
        execFileSync('bash', [PERSIST_MOUNTS_SCRIPT], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            MOCK_DOCKER_CALLS: callsFile,
            TARGET_PLATFORM: 'linux/amd64',
            MOUNT_CACHE_DIR: mountCacheDir,
            DEPS_CACHE_HIT: 'true',
            NEXT_CACHE_HIT: 'true',
          },
        });
        expect(JSON.parse(fs.readFileSync(callsFile, 'utf8'))).toHaveLength(0);

        // 2. Empty BuildKit mounts (GHA layer hit) or directory-only tar -> zero mounts.tar persisted
        execFileSync('bash', [PERSIST_MOUNTS_SCRIPT], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            MOCK_DOCKER_CALLS: callsFile,
            MOCK_MOUNT_POPULATION: 'empty-dirs-tar',
            TARGET_PLATFORM: 'linux/amd64',
            MOUNT_CACHE_DIR: mountCacheDir,
            DEPS_CACHE_HIT: 'true',
            NEXT_CACHE_HIT: 'false',
          },
        });
        const callsAfterEmpty = JSON.parse(fs.readFileSync(callsFile, 'utf8')) as Array<{
          stdin: string;
        }>;
        expect(callsAfterEmpty).toHaveLength(1);
        expect(callsAfterEmpty[0]?.stdin).toContain('find /app/.next/cache -type f -print -quit');
        expect(fs.existsSync(path.join(mountCacheDir, 'next', 'mounts.tar'))).toBe(false);
        expect(fs.existsSync(path.join(mountCacheDir, 'deps', 'mounts.tar'))).toBe(false);

        // 3. Populated BuildKit mounts -> persists both deps/mounts.tar and next/mounts.tar
        execFileSync('bash', [PERSIST_MOUNTS_SCRIPT], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            MOCK_DOCKER_CALLS: callsFile,
            MOCK_MOUNT_POPULATION: 'populated',
            TARGET_PLATFORM: 'linux/arm64',
            MOUNT_CACHE_DIR: mountCacheDir,
            DEPS_CACHE_HIT: 'false',
            NEXT_CACHE_HIT: 'false',
          },
        });
        expect(fs.existsSync(path.join(mountCacheDir, 'deps', 'mounts.tar'))).toBe(true);
        expect(fs.existsSync(path.join(mountCacheDir, 'next', 'mounts.tar'))).toBe(true);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('scripts/ghcr-release-promotion.sh extract-release-sboms & empty SPDX package guards', () => {
    it('extracts index, amd64, and arm64 SPDX SBOMs for attested GHCR v* release tags and rejects empty .packages arrays', () => {
      const harness = setupMockCliHarness(buildValidState());
      const releaseSbomDir = path.join(harness.tmpDir, 'release-sboms');
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            GITHUB_OUTPUT: harness.outputFile,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'fderuiter',
            TAG_NAME: 'v0.1.0',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            REPO_OWNER: 'fderuiter',
            SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
            RELEASE_SBOM_DIR: releaseSbomDir,
          },
          encoding: 'utf8',
        });

        expect(parseKeyValueFile(harness.outputFile)).toEqual({
          index_digest: INDEX_DIGEST,
          amd64_digest: AMD64_DIGEST,
          arm64_digest: ARM64_DIGEST,
        });
        for (const label of ['index', 'amd64', 'arm64']) {
          const sbom = JSON.parse(
            fs.readFileSync(path.join(releaseSbomDir, `sbom-${label}.spdx.json`), 'utf8')
          ) as { spdxVersion: string; packages: unknown[] };
          expect(sbom.spdxVersion).toBe('SPDX-2.3');
          expect(sbom.packages.length).toBeGreaterThan(0);
        }
      } finally {
        harness.cleanup();
      }

      // Reject empty .packages: [] during both inspect-preflight and extract-release-sboms
      const emptyPkgState = buildValidState();
      const arm64Subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
      emptyPkgState.spdxV23BySubject = {
        ...emptyPkgState.spdxV23BySubject,
        [arm64Subject]: [
          {
            verificationResult: {
              signature: { certificate: { sourceRepositoryRef: 'refs/heads/main' } },
              statement: {
                predicate: {
                  spdxVersion: 'SPDX-2.3',
                  name: 'empty-arm64',
                  packages: [],
                },
              },
            },
          },
        ],
      };
      const emptyHarness = setupMockCliHarness(emptyPkgState);
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'inspect-preflight'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${emptyHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: emptyHarness.stateFile,
            GITHUB_OUTPUT: emptyHarness.outputFile,
            EVENT_NAME: 'push',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
          },
          encoding: 'utf8',
        });
        expect(parseKeyValueFile(emptyHarness.outputFile).promote_existing).toBe('false');

        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${emptyHarness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: emptyHarness.stateFile,
              TAG_NAME: 'v0.1.0',
              RESOLVED_SHA: TARGET_SHA,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
              RELEASE_SBOM_DIR: path.join(emptyHarness.tmpDir, 'bad-sboms'),
            },
            stdio: 'pipe',
          })
        ).toThrow();
      } finally {
        emptyHarness.cleanup();
      }
    });

    it('removes temporary DOCKER_CONFIG directory after extract-release-sboms succeeds or fails', () => {
      // 1. Normal extraction success (exit 0)
      const successHarness = setupMockCliHarness(buildValidState());
      const successRunnerTemp = path.join(successHarness.tmpDir, 'runner-temp');
      const releaseSbomDir = path.join(successHarness.tmpDir, 'release-sboms');
      fs.mkdirSync(successRunnerTemp, { recursive: true });
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${successHarness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: successHarness.stateFile,
            GITHUB_OUTPUT: successHarness.outputFile,
            RUNNER_TEMP: successRunnerTemp,
            GH_TOKEN: 'ghs_test_token',
            GITHUB_ACTOR_LOGIN: 'fderuiter',
            TAG_NAME: 'v0.1.0',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            REPO_OWNER: 'fderuiter',
            SIGNER_WORKFLOW: 'fderuiter/wedding_website/.github/workflows/publish-artifact.yml',
            RELEASE_SBOM_DIR: releaseSbomDir,
          },
          encoding: 'utf8',
        });

        const dockerConfigPaths = successHarness.readState().dockerConfigPaths ?? [];
        expect(dockerConfigPaths).toHaveLength(1);
        expect(dockerConfigPaths[0]).toMatch(
          new RegExp(`^${successRunnerTemp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docker-config-`)
        );
        expect(fs.existsSync(dockerConfigPaths[0])).toBe(false);
        expect(
          fs.readdirSync(successRunnerTemp).filter((entry) => entry.startsWith('docker-config-'))
        ).toHaveLength(0);
      } finally {
        successHarness.cleanup();
      }

      // 2. Non-zero failure after docker login (missing tag digest)
      const failState = buildValidState();
      failState.tagDigest = undefined;
      const failHarness = setupMockCliHarness(failState);
      const failRunnerTemp = path.join(failHarness.tmpDir, 'runner-temp');
      fs.mkdirSync(failRunnerTemp, { recursive: true });
      try {
        expect(() =>
          execFileSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
            cwd: REPO_ROOT,
            env: {
              ...process.env,
              PATH: `${failHarness.binDir}:${process.env.PATH ?? ''}`,
              MOCK_STATE_FILE: failHarness.stateFile,
              RUNNER_TEMP: failRunnerTemp,
              GH_TOKEN: 'ghs_test_token',
              GITHUB_ACTOR_LOGIN: 'fderuiter',
              TAG_NAME: 'v0.1.0',
              RESOLVED_SHA: TARGET_SHA,
              GITHUB_REPOSITORY: 'fderuiter/wedding_website',
              RELEASE_SBOM_DIR: path.join(failHarness.tmpDir, 'bad-sboms'),
            },
            stdio: 'pipe',
          })
        ).toThrow();

        const dockerConfigPaths = failHarness.readState().dockerConfigPaths ?? [];
        expect(dockerConfigPaths).toHaveLength(1);
        expect(fs.existsSync(dockerConfigPaths[0])).toBe(false);
        expect(
          fs.readdirSync(failRunnerTemp).filter((entry) => entry.startsWith('docker-config-'))
        ).toHaveLength(0);
      } finally {
        failHarness.cleanup();
      }
    });

    it.each([
      [
        'missing sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] =
            makeProvenancePayload({ omitSourceRef: true });
        },
      ],
      [
        'null sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] =
            makeProvenancePayload({ sourceRef: null });
        },
      ],
      [
        'non-string sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] =
            makeProvenancePayload({ sourceRef: 123 });
        },
      ],
      [
        'empty sourceRepositoryRef on provenance',
        (s: MockRegistryState) => {
          s.provenanceBySubject[`oci://ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`] =
            makeProvenancePayload({ sourceRef: '' });
        },
      ],
      [
        'missing sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', undefined, { omitSourceRef: true });
          }
        },
      ],
      [
        'null sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', null);
          }
        },
      ],
      [
        'non-string sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', 123);
          }
        },
      ],
      [
        'empty sourceRepositoryRef on SPDX v2.3 SBOM',
        (s: MockRegistryState) => {
          if (s.spdxV23BySubject) {
            s.spdxV23BySubject[`oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`] =
              makeSpdxPayload('arm64', '');
          }
        },
      ],
      [
        'empty sourceRepositoryRef on legacy SPDX SBOM',
        (s: MockRegistryState) => {
          const subject = `oci://ghcr.io/fderuiter/wedding_website@${ARM64_DIGEST}`;
          if (s.spdxV23BySubject) {
            delete s.spdxV23BySubject[subject];
          }
          s.spdxLegacyBySubject = {
            [subject]: makeSpdxPayload('arm64-legacy', ''),
          };
        },
      ],
    ])('extract-release-sboms exits non-zero on %s', (_label, mutate) => {
      const state = buildValidState();
      mutate(state);
      const harness = setupMockCliHarness(state);
      try {
        const result = spawnSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            TAG_NAME: 'v0.1.0',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            RELEASE_SBOM_DIR: path.join(harness.tmpDir, 'release-sboms'),
          },
          encoding: 'utf8',
        });
        expect(result.status).not.toBe(0);
      } finally {
        harness.cleanup();
      }
    });

    it('extract-release-sboms selects valid entries from mixed invalid/valid attestation arrays', () => {
      const state = buildValidState();
      const indexSubject = `oci://ghcr.io/fderuiter/wedding_website@${INDEX_DIGEST}`;
      state.provenanceBySubject[indexSubject] = [
        ...makeProvenancePayload({ omitSourceRef: true }),
        ...makeProvenancePayload({ sourceRef: null }),
        ...makeProvenancePayload({ sourceRef: 123 }),
        ...makeProvenancePayload({ sourceRef: '' }),
        ...makeProvenancePayload({ sourceRef: 'refs/tags/v0.1.0' }),
      ];
      state.spdxV23BySubject = {
        ...state.spdxV23BySubject,
        [indexSubject]: [
          ...makeSpdxPayload('index-missing', undefined, { omitSourceRef: true }),
          ...makeSpdxPayload('index-null', null),
          ...makeSpdxPayload('index-num', 123),
          ...makeSpdxPayload('index-empty', ''),
          ...makeSpdxPayload('index-authorized', 'refs/tags/v0.1.0'),
        ],
      };

      const harness = setupMockCliHarness(state);
      const releaseSbomDir = path.join(harness.tmpDir, 'release-sboms');
      try {
        execFileSync('bash', [PROMOTION_SCRIPT, 'extract-release-sboms'], {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PATH: `${harness.binDir}:${process.env.PATH ?? ''}`,
            MOCK_STATE_FILE: harness.stateFile,
            GITHUB_OUTPUT: harness.outputFile,
            TAG_NAME: 'v0.1.0',
            RESOLVED_SHA: TARGET_SHA,
            GITHUB_REPOSITORY: 'fderuiter/wedding_website',
            RELEASE_SBOM_DIR: releaseSbomDir,
          },
          encoding: 'utf8',
        });

        const indexSbom = JSON.parse(
          fs.readFileSync(path.join(releaseSbomDir, 'sbom-index.spdx.json'), 'utf8')
        ) as { name: string };
        expect(indexSbom.name).toBe('wedding-website-index-authorized');
      } finally {
        harness.cleanup();
      }
    });
  });

  describe('scripts/release-integrity.sh', () => {
    it('validates SPDX non-empty .packages, explicit file SHA256SUMS, directory tree SHA256SUMS, and changelog release notes', () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-integrity-test-'));
      try {
        // 1. verify-spdx rejects empty .packages and accepts populated SPDX JSON
        const emptySpdx = path.join(tmpDir, 'empty.spdx.json');
        const validSpdx = path.join(tmpDir, 'valid.spdx.json');
        fs.writeFileSync(emptySpdx, JSON.stringify({ spdxVersion: 'SPDX-2.3', packages: [] }));
        fs.writeFileSync(
          validSpdx,
          JSON.stringify({
            spdxVersion: 'SPDX-2.3',
            packages: [{ name: 'wedding_website', SPDXID: 'SPDXRef-App' }],
          })
        );

        expect(() =>
          execFileSync('bash', [INTEGRITY_SCRIPT, 'verify-spdx', emptySpdx], { stdio: 'pipe' })
        ).toThrow();
        execFileSync('bash', [INTEGRITY_SCRIPT, 'verify-spdx', validSpdx], { stdio: 'pipe' });

        // 2. generate-sums & verify-sums detect modified or deleted files and path traversal
        const handoffDir = path.join(tmpDir, 'handoff');
        fs.mkdirSync(handoffDir, { recursive: true });
        const archivePath = path.join(handoffDir, 'oci-amd64.tar.zst');
        const sbomPath = path.join(handoffDir, 'sbom-amd64.spdx.json');
        const sumsPath = path.join(handoffDir, 'sha256-amd64.sums');
        fs.writeFileSync(archivePath, 'compressed-oci-bytes');
        fs.copyFileSync(validSpdx, sbomPath);

        execFileSync(
          'bash',
          [
            INTEGRITY_SCRIPT,
            'generate-sums',
            '--dir',
            handoffDir,
            '--output',
            sumsPath,
            'oci-amd64.tar.zst',
            'sbom-amd64.spdx.json',
          ],
          { stdio: 'pipe' }
        );
        execFileSync(
          'bash',
          [
            INTEGRITY_SCRIPT,
            'verify-sums',
            '--dir',
            handoffDir,
            '--manifest',
            sumsPath,
            'oci-amd64.tar.zst',
            'sbom-amd64.spdx.json',
          ],
          { stdio: 'pipe' }
        );

        // Tampering with oci-amd64.tar.zst fails verify-sums
        fs.writeFileSync(archivePath, 'tampered-oci-bytes');
        expect(() =>
          execFileSync(
            'bash',
            [
              INTEGRITY_SCRIPT,
              'verify-sums',
              '--dir',
              handoffDir,
              '--manifest',
              sumsPath,
              'oci-amd64.tar.zst',
              'sbom-amd64.spdx.json',
            ],
            { stdio: 'pipe' }
          )
        ).toThrow();

        // Traversal path in manifest fails verify-sums
        expect(() =>
          execFileSync(
            'bash',
            [
              INTEGRITY_SCRIPT,
              'generate-sums',
              '--dir',
              handoffDir,
              '--output',
              sumsPath,
              '../valid.spdx.json',
            ],
            { stdio: 'pipe' }
          )
        ).toThrow();

        // 3. generate-tree-sums & verify-tree-sums detect modified, deleted, or injected bundle files
        const bundleDir = path.join(tmpDir, 'pages-bundle');
        fs.mkdirSync(path.join(bundleDir, 'storybook'), { recursive: true });
        fs.writeFileSync(path.join(bundleDir, '.nojekyll'), '');
        fs.writeFileSync(path.join(bundleDir, 'index.html'), '<h1>Docs</h1>');
        fs.writeFileSync(path.join(bundleDir, 'storybook', 'index.html'), '<h1>Storybook</h1>');

        execFileSync('bash', [INTEGRITY_SCRIPT, 'generate-tree-sums', bundleDir], {
          stdio: 'pipe',
        });
        execFileSync('bash', [INTEGRITY_SCRIPT, 'verify-tree-sums', bundleDir], {
          stdio: 'pipe',
        });

        // Injecting an unindexed file fails verify-tree-sums
        const rogueFile = path.join(bundleDir, 'rogue.js');
        fs.writeFileSync(rogueFile, 'alert(1)');
        expect(() =>
          execFileSync('bash', [INTEGRITY_SCRIPT, 'verify-tree-sums', bundleDir], {
            stdio: 'pipe',
          })
        ).toThrow();
        fs.unlinkSync(rogueFile);

        // Deleting .nojekyll fails verify-tree-sums (sha256sum --check --strict)
        fs.unlinkSync(path.join(bundleDir, '.nojekyll'));
        expect(() =>
          execFileSync('bash', [INTEGRITY_SCRIPT, 'verify-tree-sums', bundleDir], {
            stdio: 'pipe',
          })
        ).toThrow();

        // 4. extract-changelog-notes reads matching version or falls back to [Unreleased]
        const notes010 = path.join(tmpDir, 'notes-0.1.0.md');
        const notesNext = path.join(tmpDir, 'notes-0.2.0.md');
        execFileSync(
          'bash',
          [
            INTEGRITY_SCRIPT,
            'extract-changelog-notes',
            path.join(REPO_ROOT, 'CHANGELOG.md'),
            'v0.1.0',
            notes010,
          ],
          { stdio: 'pipe' }
        );
        expect(fs.readFileSync(notes010, 'utf8')).toContain(
          'Adopter Action Required**: Yes (Initial setup and database migration)'
        );

        execFileSync(
          'bash',
          [
            INTEGRITY_SCRIPT,
            'extract-changelog-notes',
            path.join(REPO_ROOT, 'CHANGELOG.md'),
            'v0.2.0',
            notesNext,
          ],
          { stdio: 'pipe' }
        );
        expect(fs.readFileSync(notesNext, 'utf8')).toContain('Adopter Action Required');

        // 5. extract-changelog-notes strips +build metadata for versioned headings
        const notesBuildMeta = path.join(tmpDir, 'notes-2.1.0-build.md');
        execFileSync(
          'bash',
          [
            INTEGRITY_SCRIPT,
            'extract-changelog-notes',
            path.join(REPO_ROOT, 'CHANGELOG.md'),
            'v2.1.0+build.1',
            notesBuildMeta,
          ],
          { stdio: 'pipe' }
        );
        const buildMetaContent = fs.readFileSync(notesBuildMeta, 'utf8');
        expect(buildMetaContent).toContain('20261214000200_add_appconfig_admin_password_hash');
        expect(buildMetaContent).not.toContain('WEDDING_IMAGE_REF');

        // 6. extract-changelog-notes supports combined -prerelease+build tags (with or without leading v)
        const syntheticChangelog = path.join(tmpDir, 'CHANGELOG.synthetic.md');
        fs.writeFileSync(
          syntheticChangelog,
          [
            '# Changelog',
            '',
            '## [Unreleased]',
            '',
            '> **Adopter Action Required**: No (Unreleased marker)',
            '',
            '- Unreleased-only entry',
            '',
            '---',
            '',
            '## [2.1.0-rc.1] - 2026-12-16',
            '',
            '> **Adopter Action Required**: Yes (Prerelease rc.1 migration)',
            '',
            '- Prerelease rc.1 entry',
            '',
          ].join('\n')
        );

        for (const prereleaseTag of ['v2.1.0-rc.1+build.42', '2.1.0-rc.1+build.42']) {
          const notesPrerelease = path.join(tmpDir, `notes-${prereleaseTag}.md`);
          execFileSync(
            'bash',
            [
              INTEGRITY_SCRIPT,
              'extract-changelog-notes',
              syntheticChangelog,
              prereleaseTag,
              notesPrerelease,
            ],
            { stdio: 'pipe' }
          );
          const prereleaseContent = fs.readFileSync(notesPrerelease, 'utf8');
          expect(prereleaseContent).toContain('Prerelease rc.1 entry');
          expect(prereleaseContent).not.toContain('Unreleased-only entry');
        }

        // 7. extract-changelog-notes rejects malformed +build metadata and leading zeros with exit code 1
        for (const invalidVersion of ['v2.1.0+', 'v2.1.0+bad$meta', 'v01.2.3']) {
          const invalidOut = path.join(tmpDir, 'notes-invalid.md');
          const invalidRes = spawnSync(
            'bash',
            [
              INTEGRITY_SCRIPT,
              'extract-changelog-notes',
              syntheticChangelog,
              invalidVersion,
              invalidOut,
            ],
            { encoding: 'utf8' }
          );
          expect(invalidRes.status).toBe(1);
          expect(invalidRes.stderr).toContain('Invalid SemVer release version');
        }

        // 8. extract-changelog-notes handles large (>64KB pipe buffer) release notes without SIGPIPE under pipefail
        //    and still rejects sections missing the required 'Adopter Action Required' callout
        const largeChangelog = path.join(tmpDir, 'CHANGELOG.large.md');
        const largeBody = '- '.concat('x'.repeat(120), '\n').repeat(1200);
        fs.writeFileSync(
          largeChangelog,
          [
            '# Changelog',
            '',
            '## [3.0.0] - 2026-12-30',
            '',
            '> **Adopter Action Required**: No (Large release notes SIGPIPE regression check)',
            '',
            largeBody,
            '## [2.9.0] - 2026-12-01',
            '',
            '- Missing required callout entry',
            '',
          ].join('\n')
        );
        const largeNotesOut = path.join(tmpDir, 'notes-3.0.0.md');
        execFileSync(
          'bash',
          [INTEGRITY_SCRIPT, 'extract-changelog-notes', largeChangelog, 'v3.0.0', largeNotesOut],
          { stdio: 'pipe' }
        );
        expect(fs.readFileSync(largeNotesOut, 'utf8')).toContain(
          'Large release notes SIGPIPE regression check'
        );

        const missingCalloutOut = path.join(tmpDir, 'notes-2.9.0.md');
        const missingCalloutRes = spawnSync(
          'bash',
          [INTEGRITY_SCRIPT, 'extract-changelog-notes', largeChangelog, 'v2.9.0', missingCalloutOut],
          { encoding: 'utf8' }
        );
        expect(missingCalloutRes.status).toBe(1);
        expect(missingCalloutRes.stderr).toContain("missing the required 'Adopter Action Required' callout");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });
});
