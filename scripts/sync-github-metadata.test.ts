import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/sync-github-metadata.sh');
const MANIFEST_PATH = path.join(REPO_ROOT, '.github/repo-metadata.json');
const LABELS_MANIFEST_PATH = path.join(REPO_ROOT, '.github/labels.json');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/readme-maintenance.yml');

interface LabelEntry {
  name: string;
  color: string;
  description: string | null;
}

interface StubGhState {
  description: string | null;
  has_issues: boolean;
  has_discussions: boolean;
  topics: string[];
  usesCustomOpenGraphImage?: boolean;
  openGraphImageUrl?: string;
  failGraphql?: boolean;
  labels?: LabelEntry[];
}

const DEFAULT_CUSTOM_OG_IMAGE_URL =
  'https://repository-images.githubusercontent.com/123456789/custom-social-preview';
const DEFAULT_GITHUB_OG_IMAGE_URL =
  'https://opengraph.githubassets.com/fb834c226b64af547dd9df747946856e1053a83567aac06d94c840bf1af2487e/fderuiter/wedding_website';

function readDefaultLabels(): LabelEntry[] {
  return JSON.parse(fs.readFileSync(LABELS_MANIFEST_PATH, 'utf8')) as LabelEntry[];
}

function createFakeGhEnvironment(initialState: StubGhState) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-gh-meta-'));
  const binDir = path.join(tempDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const statePath = path.join(tempDir, 'state.json');
  const callsLogPath = path.join(tempDir, 'calls.log');
  const hydratedState: Required<StubGhState> = {
    usesCustomOpenGraphImage: true,
    openGraphImageUrl: DEFAULT_CUSTOM_OG_IMAGE_URL,
    failGraphql: false,
    labels: readDefaultLabels(),
    ...initialState,
  };
  fs.writeFileSync(statePath, JSON.stringify(hydratedState, null, 2));
  fs.writeFileSync(callsLogPath, '');

  const fakeGhPath = path.join(binDir, 'gh');
  fs.writeFileSync(
    fakeGhPath,
    `#!/usr/bin/env bash
set -euo pipefail

STATE_FILE="${statePath}"
CALLS_LOG="${callsLogPath}"

if [ "\${1:-}" = "repo" ] && [ "\${2:-}" = "view" ]; then
  echo "fderuiter/wedding_website"
  exit 0
fi

if [ "\${1:-}" != "api" ]; then
  echo "Unexpected gh subcommand: $*" >&2
  exit 2
fi
shift

METHOD="GET"
ENDPOINT=""
HAS_INPUT=0
SLURP=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --method|-X)
      METHOD="$2"
      shift 2
      ;;
    --paginate)
      shift
      ;;
    --slurp)
      SLURP=1
      shift
      ;;
    -H|-f|-F)
      shift 2
      ;;
    --input)
      HAS_INPUT=1
      shift 2
      ;;
    *)
      ENDPOINT="$1"
      shift
      ;;
  esac
done

if [ "$ENDPOINT" = "graphql" ] && [ "$METHOD" = "GET" ]; then
  METHOD="POST"
fi

echo "\${METHOD} \${ENDPOINT}" >> "$CALLS_LOG"

if [ "$METHOD" = "POST" ] && [ "$ENDPOINT" = "graphql" ]; then
  if [ "$(jq -r '.failGraphql // false' "$STATE_FILE")" = "true" ]; then
    echo "gh: GraphQL API request failed (simulated)" >&2
    exit 1
  fi
  jq -c '{data: {repository: {usesCustomOpenGraphImage: .usesCustomOpenGraphImage, openGraphImageUrl: .openGraphImageUrl}}}' "$STATE_FILE"
  exit 0
fi

if [ "$METHOD" = "GET" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website" ]; then
  jq '{description, has_issues, has_discussions, topics}' "$STATE_FILE"
  exit 0
fi

if [ "$METHOD" = "GET" ] && [[ "$ENDPOINT" == repos/fderuiter/wedding_website/labels* ]]; then
  if [ "$SLURP" -eq 1 ]; then
    jq -c '[(.labels // [])]' "$STATE_FILE"
  else
    jq -c '(.labels // [])' "$STATE_FILE"
  fi
  exit 0
fi

BODY=""
if [ "$HAS_INPUT" -eq 1 ]; then
  BODY="$(cat)"
fi

if [ "$METHOD" = "PATCH" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website" ]; then
  UPDATED="$(jq --argjson patch "$BODY" '.description = $patch.description | .has_issues = $patch.has_issues | .has_discussions = $patch.has_discussions' "$STATE_FILE")"
  printf '%s\n' "$UPDATED" > "$STATE_FILE"
  printf '%s\n' "$UPDATED"
  exit 0
fi

if [ "$METHOD" = "PUT" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website/topics" ]; then
  UPDATED="$(jq --argjson payload "$BODY" '.topics = $payload.names' "$STATE_FILE")"
  printf '%s\n' "$UPDATED" > "$STATE_FILE"
  printf '%s\n' "$BODY"
  exit 0
fi

if [ "$METHOD" = "POST" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website/labels" ]; then
  UPDATED="$(jq --argjson payload "$BODY" '.labels = ((.labels // []) + [{name: $payload.name, color: $payload.color, description: $payload.description}])' "$STATE_FILE")"
  printf '%s\n' "$UPDATED" > "$STATE_FILE"
  printf '%s\n' "$BODY"
  exit 0
fi

if [ "$METHOD" = "PATCH" ] && [[ "$ENDPOINT" == repos/fderuiter/wedding_website/labels/* ]]; then
  ENCODED_NAME="\${ENDPOINT#repos/fderuiter/wedding_website/labels/}"
  DECODED_NAME="$(node -e "process.stdout.write(decodeURIComponent(process.argv[1]))" "$ENCODED_NAME")"
  UPDATED="$(jq --arg target "$DECODED_NAME" --argjson payload "$BODY" '
    .labels = ((.labels // []) | map(
      if (.name | ascii_downcase) == ($target | ascii_downcase) then
        {
          name: ($payload.new_name // .name),
          color: ($payload.color // .color),
          description: (if ($payload | has("description")) then $payload.description else .description end)
        }
      else
        .
      end
    ))
  ' "$STATE_FILE")"
  printf '%s\n' "$UPDATED" > "$STATE_FILE"
  printf '%s\n' "$BODY"
  exit 0
fi

echo "Unhandled gh api call: \${METHOD} \${ENDPOINT}" >&2
exit 3
`,
    { mode: 0o755 }
  );

  const run = (args: string[] = []) =>
    spawnSync('bash', [SCRIPT_PATH, ...args], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH ?? ''}`,
        GITHUB_REPOSITORY: '',
      },
    });

  const readState = (): StubGhState =>
    JSON.parse(fs.readFileSync(statePath, 'utf8')) as StubGhState;

  const readCalls = (): string[] =>
    fs
      .readFileSync(callsLogPath, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  const cleanup = () => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  };

  return { tempDir, run, readState, readCalls, cleanup };
}

interface RepoMetadataManifest {
  description: string;
  topics: string[];
  has_issues: boolean;
  has_discussions: boolean;
  social_preview_path?: string;
}

describe('scripts/sync-github-metadata.sh and .github/repo-metadata.json', () => {
  it('declares valid production metadata within GitHub and search-card limits', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;

    expect(manifest.description.length).toBeGreaterThan(0);
    expect(manifest.description.length).toBeLessThanOrEqual(160);
    expect(manifest.topics.length).toBeGreaterThanOrEqual(10);
    expect(manifest.topics.length).toBeLessThanOrEqual(15);
    expect(new Set(manifest.topics).size).toBe(manifest.topics.length);
    for (const topic of manifest.topics) {
      expect(topic).toMatch(/^[a-z0-9][a-z0-9-]{0,49}$/);
    }
    expect(manifest.has_issues).toBe(true);
    expect(manifest.has_discussions).toBe(true);
    expect(manifest.social_preview_path).toBe('docs/assets/social-preview.png');

    const socialPreviewAbsPath = path.join(REPO_ROOT, manifest.social_preview_path ?? '');
    expect(fs.existsSync(socialPreviewAbsPath)).toBe(true);
    expect(fs.statSync(socialPreviewAbsPath).size).toBeLessThanOrEqual(1_048_576);
  });

  it('reports drift in --check mode without mutating GitHub, and exits 0 in --dry-run mode', () => {
    const env = createFakeGhEnvironment({
      description: 'WIP wedding site',
      has_issues: false,
      has_discussions: false,
      topics: ['wedding-website'],
      usesCustomOpenGraphImage: true,
      openGraphImageUrl: DEFAULT_CUSTOM_OG_IMAGE_URL,
    });

    try {
      const checkResult = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkResult.status).toBe(1);
      expect(checkResult.stdout).toContain('Drift [description]:');
      expect(checkResult.stdout).toContain('Drift [has_issues]:');
      expect(checkResult.stdout).toContain('Drift [has_discussions]:');
      expect(checkResult.stdout).toContain('Drift [topics]:');
      expect(checkResult.stdout).not.toContain('Drift [social_preview]:');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);

      const dryRunResult = env.run(['--dry-run', '--repo', 'fderuiter/wedding_website']);
      expect(dryRunResult.status).toBe(0);
      expect(dryRunResult.stdout).toContain('[dry-run] Planned GitHub REST API calls');
      expect(dryRunResult.stdout).toContain('PATCH repos/fderuiter/wedding_website');
      expect(dryRunResult.stdout).toContain('PUT repos/fderuiter/wedding_website/topics');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('applies metadata idempotently and passes --check afterwards', () => {
    const env = createFakeGhEnvironment({
      description: null,
      has_issues: false,
      has_discussions: false,
      topics: ['wedding-website'],
      usesCustomOpenGraphImage: true,
      openGraphImageUrl: DEFAULT_CUSTOM_OG_IMAGE_URL,
    });

    try {
      const firstApply = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(firstApply.status).toBe(0);
      expect(firstApply.stdout).toContain('Successfully synced GitHub repository metadata');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'PATCH repos/fderuiter/wedding_website',
        'PUT repos/fderuiter/wedding_website/topics',
      ]);

      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
      expect(env.readState()).toMatchObject({
        description: manifest.description,
        has_issues: manifest.has_issues,
        has_discussions: manifest.has_discussions,
        topics: manifest.topics,
      });

      const checkAfterApply = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkAfterApply.status).toBe(0);
      expect(checkAfterApply.stdout).toContain('already in sync');

      const secondApply = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(secondApply.status).toBe(0);
      expect(secondApply.stdout).toContain('already in sync');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'PATCH repos/fderuiter/wedding_website',
        'PUT repos/fderuiter/wedding_website/topics',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('detects label drift, prints POST/PATCH in --dry-run, syncs idempotently, and preserves untracked automation labels', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const automationLabels: LabelEntry[] = [
      { name: 'codex', color: '111111', description: 'Automated Codex PRs' },
      { name: 'jules', color: '222222', description: 'Automated Jules PRs' },
      { name: 'loop:needs-human', color: '333333', description: 'Requires human review' },
      { name: 'dependencies', color: '0366d6', description: 'Pull requests that update a dependency file' },
    ];
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      usesCustomOpenGraphImage: true,
      openGraphImageUrl: DEFAULT_CUSTOM_OG_IMAGE_URL,
      labels: [
        ...automationLabels,
        { name: 'bug', color: 'd73a4a', description: "Something isn't working" },
        { name: 'good first issue', color: 'ffffff', description: 'Old description' },
        { name: 'ui/ux', color: '000000', description: null },
      ],
    });

    try {
      const checkBefore = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkBefore.status).toBe(1);
      expect(checkBefore.stdout).toContain('Drift [labels]:');
      expect(checkBefore.stdout).toContain('missing: accessibility');
      expect(checkBefore.stdout).toContain('missing: deployment');
      expect(checkBefore.stdout).toContain('update:  good first issue');
      expect(checkBefore.stdout).toContain('update:  ui/ux');

      const dryRun = env.run(['--dry-run', '--repo', 'fderuiter/wedding_website']);
      expect(dryRun.status).toBe(0);
      expect(dryRun.stdout).toContain('[dry-run] Planned GitHub REST API calls');
      expect(dryRun.stdout).toContain('POST repos/fderuiter/wedding_website/labels');
      expect(dryRun.stdout).toContain('PATCH repos/fderuiter/wedding_website/labels/good%20first%20issue');
      expect(dryRun.stdout).toContain('PATCH repos/fderuiter/wedding_website/labels/ui%2Fux');
      expect(dryRun.stdout).not.toContain('DELETE');

      const applyResult = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(applyResult.status).toBe(0);
      expect(applyResult.stdout).toContain('untracked labels will be preserved');
      expect(applyResult.stdout).toContain('Successfully synced GitHub repository metadata and labels');

      // Verify zero DELETE calls were ever made
      const calls = env.readCalls();
      expect(calls.some((call) => call.startsWith('DELETE '))).toBe(false);
      expect(calls).toContain('POST repos/fderuiter/wedding_website/labels');
      expect(calls).toContain('PATCH repos/fderuiter/wedding_website/labels/good%20first%20issue');
      expect(calls).toContain('PATCH repos/fderuiter/wedding_website/labels/ui%2Fux');

      // Verify all automation labels remain untouched
      const finalLabels = env.readState().labels ?? [];
      for (const automationLabel of automationLabels) {
        expect(finalLabels).toContainEqual(automationLabel);
      }

      // Verify all manifest labels exist with matching color and description
      for (const expectedLabel of readDefaultLabels()) {
        expect(finalLabels).toContainEqual(expectedLabel);
      }

      // Verify --check passes after apply
      const checkAfter = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkAfter.status).toBe(0);
      expect(checkAfter.stdout).toContain('already in sync');
    } finally {
      env.cleanup();
    }
  });

  it('rejects invalid labels manifests before calling gh api', () => {
    const env = createFakeGhEnvironment({
      description: 'Valid',
      has_issues: true,
      has_discussions: true,
      topics: ['wedding-website'],
    });

    try {
      const badLabelsPath = path.join(env.tempDir, 'bad-labels.json');
      fs.writeFileSync(
        badLabelsPath,
        JSON.stringify([{ name: 'bug', color: '#d73a4a', description: 'Leading hash' }])
      );
      const badColorResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--labels-manifest',
        badLabelsPath,
      ]);
      expect(badColorResult.status).toBe(1);
      expect(badColorResult.stderr).toContain('6-character hex string');

      const dupLabelsPath = path.join(env.tempDir, 'dup-labels.json');
      fs.writeFileSync(
        dupLabelsPath,
        JSON.stringify([
          { name: 'Bug', color: 'd73a4a', description: 'First' },
          { name: 'bug', color: 'd73a4a', description: 'Duplicate' },
        ])
      );
      const dupResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--labels-manifest',
        dupLabelsPath,
      ]);
      expect(dupResult.status).toBe(1);
      expect(dupResult.stderr).toContain('duplicate label names');
      expect(env.readCalls()).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  it('detects default og:image drift in --check and prints manual guidance without PATCH/PUT in --dry-run and apply', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      usesCustomOpenGraphImage: false,
      openGraphImageUrl: DEFAULT_GITHUB_OG_IMAGE_URL,
    });

    try {
      const checkResult = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkResult.status).toBe(1);
      expect(checkResult.stdout).toContain('Drift [social_preview]:');
      expect(checkResult.stdout).toContain('usesCustomOpenGraphImage: false');
      expect(checkResult.stdout).toContain(DEFAULT_GITHUB_OG_IMAGE_URL);
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);

      const dryRunResult = env.run(['--dry-run', '--repo', 'fderuiter/wedding_website']);
      expect(dryRunResult.status).toBe(0);
      expect(dryRunResult.stdout).toContain('Drift [social_preview]:');
      expect(dryRunResult.stdout).toContain('https://github.com/fderuiter/wedding_website/settings');
      expect(dryRunResult.stdout).toContain('docs/assets/social-preview.png');
      expect(dryRunResult.stdout).not.toContain('PATCH repos/');
      expect(dryRunResult.stdout).not.toContain('PUT repos/');

      const applyResult = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(applyResult.status).toBe(0);
      expect(applyResult.stdout).toContain('Drift [social_preview]:');
      expect(applyResult.stdout).toContain('https://github.com/fderuiter/wedding_website/settings');
      expect(applyResult.stdout).toContain('docs/assets/social-preview.png');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('flags social preview drift when openGraphImageUrl still points to opengraph.githubassets.com', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      usesCustomOpenGraphImage: true,
      openGraphImageUrl: DEFAULT_GITHUB_OG_IMAGE_URL,
    });

    try {
      const checkResult = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkResult.status).toBe(1);
      expect(checkResult.stdout).toContain('Drift [social_preview]:');
    } finally {
      env.cleanup();
    }
  });

  it('skips social preview audit when social_preview_path is omitted from a custom manifest', () => {
    const env = createFakeGhEnvironment({
      description: 'Valid description',
      has_issues: true,
      has_discussions: true,
      topics: ['wedding-website'],
      usesCustomOpenGraphImage: false,
      openGraphImageUrl: DEFAULT_GITHUB_OG_IMAGE_URL,
    });

    try {
      const customManifestPath = path.join(env.tempDir, 'legacy-manifest.json');
      fs.writeFileSync(
        customManifestPath,
        JSON.stringify({
          description: 'Valid description',
          topics: ['wedding-website'],
          has_issues: true,
          has_discussions: true,
        })
      );

      const result = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--manifest',
        customManifestPath,
      ]);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('already in sync');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('exits non-zero with a clear error when gh api graphql fails', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      failGraphql: true,
    });

    try {
      const result = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('gh api graphql');
      expect(result.stdout).not.toContain('already in sync');
    } finally {
      env.cleanup();
    }
  });

  it('rejects invalid manifests and invalid social_preview_path before calling gh api', () => {
    const env = createFakeGhEnvironment({
      description: 'Valid',
      has_issues: true,
      has_discussions: true,
      topics: ['wedding-website'],
    });

    try {
      const badManifestPath = path.join(env.tempDir, 'bad-manifest.json');
      fs.writeFileSync(
        badManifestPath,
        JSON.stringify({
          description: 'Valid description',
          topics: ['Invalid_Topic'],
          has_issues: true,
          has_discussions: true,
        })
      );

      const badTopicResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--manifest',
        badManifestPath,
      ]);
      expect(badTopicResult.status).toBe(1);
      expect(badTopicResult.stderr).toContain('lowercase hyphenated slugs');

      const nonPngManifestPath = path.join(env.tempDir, 'non-png-manifest.json');
      fs.writeFileSync(
        nonPngManifestPath,
        JSON.stringify({
          description: 'Valid description',
          topics: ['wedding-website'],
          has_issues: true,
          has_discussions: true,
          social_preview_path: 'docs/assets/social-preview.svg',
        })
      );
      const nonPngResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--manifest',
        nonPngManifestPath,
      ]);
      expect(nonPngResult.status).toBe(1);
      expect(nonPngResult.stderr).toContain('.png extension');

      const missingFileManifestPath = path.join(env.tempDir, 'missing-preview-manifest.json');
      fs.writeFileSync(
        missingFileManifestPath,
        JSON.stringify({
          description: 'Valid description',
          topics: ['wedding-website'],
          has_issues: true,
          has_discussions: true,
          social_preview_path: 'docs/assets/does-not-exist.png',
        })
      );
      const missingFileResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--manifest',
        missingFileManifestPath,
      ]);
      expect(missingFileResult.status).toBe(1);
      expect(missingFileResult.stderr).toContain('Social preview image not found');

      const oversizedPngPath = path.join(env.tempDir, 'oversized.png');
      fs.writeFileSync(oversizedPngPath, Buffer.alloc(1_048_577, 0));
      const oversizedManifestPath = path.join(env.tempDir, 'oversized-manifest.json');
      fs.writeFileSync(
        oversizedManifestPath,
        JSON.stringify({
          description: 'Valid description',
          topics: ['wedding-website'],
          has_issues: true,
          has_discussions: true,
          social_preview_path: oversizedPngPath,
        })
      );
      const oversizedResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--manifest',
        oversizedManifestPath,
      ]);
      expect(oversizedResult.status).toBe(1);
      expect(oversizedResult.stderr).toContain('1048576 bytes');

      expect(env.readCalls()).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  it('triggers check-repo-metadata on push to main for metadata manifests, issue templates, and sync script with contents: read', () => {
    interface ReadmeMaintenanceWorkflow {
      on?: {
        push?: {
          branches?: string[];
          paths?: string[];
        };
      };
      jobs?: {
        'check-repo-metadata'?: {
          if?: string;
          permissions?: Record<string, string>;
        };
      };
    }

    const workflow = parseYaml(
      fs.readFileSync(WORKFLOW_PATH, 'utf8')
    ) as ReadmeMaintenanceWorkflow;

    const pushPaths = workflow.on?.push?.paths ?? [];
    expect(workflow.on?.push?.branches).toContain('main');
    expect(pushPaths).toEqual(
      expect.arrayContaining([
        '.github/repo-metadata.json',
        '.github/labels.json',
        '.github/ISSUE_TEMPLATE/**',
        'scripts/sync-github-metadata.sh',
      ])
    );

    const checkJob = workflow.jobs?.['check-repo-metadata'];
    expect(checkJob).toBeDefined();
    expect(checkJob?.permissions).toEqual({ contents: 'read' });

    const jobCondition = checkJob?.if ?? '';
    expect(jobCondition).toContain("github.event_name == 'push'");
    expect(jobCondition).toContain("github.event_name == 'workflow_dispatch'");
    expect(jobCondition).toContain("github.event_name == 'schedule'");
    expect(jobCondition).not.toContain('pull_request');
  });
});
