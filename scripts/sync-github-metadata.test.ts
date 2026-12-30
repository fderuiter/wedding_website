import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parse as parseYaml } from 'yaml';

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/sync-github-metadata.sh');
const MANIFEST_PATH = path.join(REPO_ROOT, '.github/repo-metadata.json');
const LABELS_MANIFEST_PATH = path.join(REPO_ROOT, '.github/labels.json');
const STARTER_ISSUES_MANIFEST_PATH = path.join(REPO_ROOT, '.github/starter-issues.json');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/readme-maintenance.yml');

interface LabelEntry {
  name: string;
  color: string;
  description: string | null;
}

interface StarterIssueManifestEntry {
  title: string;
  labels: string[];
  body: string;
}

interface IssueEntry {
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: Array<{ name: string }>;
  pull_request?: { url: string };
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
  issues?: IssueEntry[];
}

const DEFAULT_CUSTOM_OG_IMAGE_URL =
  'https://repository-images.githubusercontent.com/123456789/custom-social-preview';
const DEFAULT_GITHUB_OG_IMAGE_URL =
  'https://opengraph.githubassets.com/fb834c226b64af547dd9df747946856e1053a83567aac06d94c840bf1af2487e/fderuiter/wedding_website';
const OPEN_STARTER_ISSUES_ENDPOINT =
  'repos/fderuiter/wedding_website/issues?state=open&labels=good%20first%20issue&per_page=100';

function readDefaultLabels(): LabelEntry[] {
  return JSON.parse(fs.readFileSync(LABELS_MANIFEST_PATH, 'utf8')) as LabelEntry[];
}

function readDefaultStarterIssueManifest(): StarterIssueManifestEntry[] {
  return JSON.parse(
    fs.readFileSync(STARTER_ISSUES_MANIFEST_PATH, 'utf8')
  ) as StarterIssueManifestEntry[];
}

function readDefaultOpenStarterIssues(): IssueEntry[] {
  return readDefaultStarterIssueManifest().map((entry) => ({
    title: entry.title,
    body: entry.body,
    state: 'open',
    labels: entry.labels.map((name) => ({ name })),
  }));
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
    issues: readDefaultOpenStarterIssues(),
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

if [ "$METHOD" = "GET" ] && [[ "$ENDPOINT" == repos/fderuiter/wedding_website/issues* ]]; then
  node -e '
    const fs = require("fs");
    const state = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const endpoint = process.argv[2];
    const slurp = process.argv[3] === "1";
    const queryIndex = endpoint.indexOf("?");
    const params = new URLSearchParams(queryIndex >= 0 ? endpoint.slice(queryIndex + 1) : "");
    const stateFilter = params.get("state") || "open";
    const labelsParam = params.get("labels");
    const requiredLabels = labelsParam
      ? labelsParam.split(",").map((l) => l.trim().toLowerCase()).filter(Boolean)
      : [];
    const filtered = (state.issues || []).filter((issue) => {
      if (stateFilter !== "all" && issue.state !== stateFilter) {
        return false;
      }
      if (requiredLabels.length > 0) {
        const issueLabels = (issue.labels || []).map((l) => String(l.name || "").toLowerCase());
        for (const req of requiredLabels) {
          if (!issueLabels.includes(req)) {
            return false;
          }
        }
      }
      return true;
    });
    process.stdout.write(JSON.stringify(slurp ? [filtered] : filtered));
  ' "$STATE_FILE" "$ENDPOINT" "$SLURP"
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

if [ "$METHOD" = "POST" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website/issues" ]; then
  UPDATED="$(jq --argjson payload "$BODY" '
    .issues = ((.issues // []) + [{
      title: $payload.title,
      body: $payload.body,
      state: "open",
      labels: (($payload.labels // []) | map({name: .}))
    }])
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
        'PATCH repos/fderuiter/wedding_website',
        'PUT repos/fderuiter/wedding_website/topics',
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
        'GET repos/fderuiter/wedding_website',
        'POST graphql',
        'GET repos/fderuiter/wedding_website/labels?per_page=100',
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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
        `GET ${OPEN_STARTER_ISSUES_ENDPOINT}`,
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

  it('declares valid curated starter issues in .github/starter-issues.json with labels declared in .github/labels.json', () => {
    const starterIssues = readDefaultStarterIssueManifest();
    const declaredLabelNames = new Set(readDefaultLabels().map((label) => label.name));

    expect(starterIssues).toHaveLength(4);
    expect(new Set(starterIssues.map((issue) => issue.title)).size).toBe(starterIssues.length);
    for (const issue of starterIssues) {
      expect(issue.title.trim().length).toBeGreaterThan(0);
      expect(issue.body.trim().length).toBeGreaterThan(0);
      expect(issue.labels).toContain('good first issue');
      expect(issue.labels).toContain('help wanted');
      for (const label of issue.labels) {
        expect(declaredLabelNames.has(label)).toBe(true);
      }
    }
  });

  it('rejects invalid starter-issues manifests and --check --seed-starter-issues before calling gh api', () => {
    const env = createFakeGhEnvironment({
      description: 'Valid',
      has_issues: true,
      has_discussions: true,
      topics: ['wedding-website'],
    });

    try {
      const combinedFlagsResult = env.run([
        '--check',
        '--seed-starter-issues',
        '--repo',
        'fderuiter/wedding_website',
      ]);
      expect(combinedFlagsResult.status).toBe(1);
      expect(combinedFlagsResult.stderr).toContain('--check and --seed-starter-issues cannot be combined');

      const emptyTitlePath = path.join(env.tempDir, 'empty-title-starter.json');
      fs.writeFileSync(
        emptyTitlePath,
        JSON.stringify([{ title: '   ', labels: ['good first issue', 'help wanted'], body: 'Valid body' }])
      );
      const emptyTitleResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--starter-issues-manifest',
        emptyTitlePath,
      ]);
      expect(emptyTitleResult.status).toBe(1);
      expect(emptyTitleResult.stderr).toContain('"title" must be a non-empty string');

      const emptyBodyPath = path.join(env.tempDir, 'empty-body-starter.json');
      fs.writeFileSync(
        emptyBodyPath,
        JSON.stringify([{ title: 'Valid title', labels: ['good first issue', 'help wanted'], body: '' }])
      );
      const emptyBodyResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--starter-issues-manifest',
        emptyBodyPath,
      ]);
      expect(emptyBodyResult.status).toBe(1);
      expect(emptyBodyResult.stderr).toContain('"body" must be a non-empty string');

      const unknownLabelPath = path.join(env.tempDir, 'unknown-label-starter.json');
      fs.writeFileSync(
        unknownLabelPath,
        JSON.stringify([
          {
            title: 'Valid title',
            labels: ['good first issue', 'undeclared-label'],
            body: 'Valid body',
          },
        ])
      );
      const unknownLabelResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--starter-issues-manifest',
        unknownLabelPath,
      ]);
      expect(unknownLabelResult.status).toBe(1);
      expect(unknownLabelResult.stderr).toContain('undeclared-label');

      const dupTitlePath = path.join(env.tempDir, 'dup-title-starter.json');
      fs.writeFileSync(
        dupTitlePath,
        JSON.stringify([
          { title: 'Same title', labels: ['good first issue', 'help wanted'], body: 'Body 1' },
          { title: 'Same title', labels: ['good first issue', 'help wanted'], body: 'Body 2' },
        ])
      );
      const dupTitleResult = env.run([
        '--check',
        '--repo',
        'fderuiter/wedding_website',
        '--starter-issues-manifest',
        dupTitlePath,
      ]);
      expect(dupTitleResult.status).toBe(1);
      expect(dupTitleResult.stderr).toContain('duplicate issue titles');

      expect(env.readCalls()).toEqual([]);
    } finally {
      env.cleanup();
    }
  });

  it('detects Drift [starter_issues] while filtering out pull requests and prints one combined remediation block', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      usesCustomOpenGraphImage: false,
      openGraphImageUrl: DEFAULT_GITHUB_OG_IMAGE_URL,
      issues: [
        {
          title: 'Starter Issue 1',
          body: 'Body 1',
          state: 'open',
          labels: [{ name: 'good first issue' }, { name: 'help wanted' }],
        },
        {
          title: 'Starter Issue 2',
          body: 'Body 2',
          state: 'open',
          labels: [{ name: 'good first issue' }, { name: 'help wanted' }],
        },
        {
          title: 'Starter PR should be ignored',
          body: 'PR body',
          state: 'open',
          labels: [{ name: 'good first issue' }, { name: 'help wanted' }],
          pull_request: { url: 'https://api.github.com/repos/fderuiter/wedding_website/pulls/99' },
        },
        {
          title: 'Issue missing help wanted',
          body: 'Body 4',
          state: 'open',
          labels: [{ name: 'good first issue' }],
        },
      ],
    });

    try {
      const checkResult = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkResult.status).toBe(1);
      expect(checkResult.stdout).toContain('Drift [social_preview]:');
      expect(checkResult.stdout).toContain('Drift [starter_issues]:');
      expect(checkResult.stdout).toContain('live_open_starter_issues: 2');
      expect(checkResult.stdout).toContain('minimum_required:         3');
      expect(checkResult.stderr).toContain('Remediation steps for fderuiter/wedding_website:');
      expect(checkResult.stderr).toContain(
        './scripts/sync-github-metadata.sh --seed-starter-issues --repo fderuiter/wedding_website'
      );
      expect(checkResult.stderr).toContain('https://github.com/fderuiter/wedding_website/settings');
      expect(checkResult.stderr).toContain(
        './scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website'
      );
    } finally {
      env.cleanup();
    }
  });

  it('previews missing starter issues in --dry-run --seed-starter-issues without mutating GitHub', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const starterManifest = readDefaultStarterIssueManifest();
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      issues: [
        {
          title: starterManifest[0].title,
          body: starterManifest[0].body,
          state: 'open',
          labels: starterManifest[0].labels.map((name) => ({ name })),
        },
      ],
    });

    try {
      const dryRunResult = env.run([
        '--dry-run',
        '--seed-starter-issues',
        '--repo',
        'fderuiter/wedding_website',
      ]);
      expect(dryRunResult.status).toBe(0);
      expect(dryRunResult.stdout).toContain('Drift [starter_issues]:');
      expect(dryRunResult.stdout).toContain('[dry-run] Planned GitHub REST API calls');
      expect(dryRunResult.stdout).toContain('POST repos/fderuiter/wedding_website/issues');
      expect(dryRunResult.stdout).not.toContain(starterManifest[0].title);
      expect(dryRunResult.stdout).toContain(starterManifest[1].title);
      expect(dryRunResult.stdout).toContain(starterManifest[2].title);
      expect(dryRunResult.stdout).toContain(starterManifest[3].title);

      expect(env.readState().issues).toHaveLength(1);
      expect(env.readCalls().some((call) => call.startsWith('POST repos/'))).toBe(false);
    } finally {
      env.cleanup();
    }
  });

  it('seeds only missing starter issues idempotently after label sync against open and closed titles', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as RepoMetadataManifest;
    const starterManifest = readDefaultStarterIssueManifest();
    const env = createFakeGhEnvironment({
      description: manifest.description,
      has_issues: manifest.has_issues,
      has_discussions: manifest.has_discussions,
      topics: manifest.topics,
      labels: readDefaultLabels().filter((label) => label.name !== 'accessibility'),
      issues: [
        {
          title: starterManifest[0].title,
          body: starterManifest[0].body,
          state: 'open',
          labels: starterManifest[0].labels.map((name) => ({ name })),
        },
        {
          title: starterManifest[1].title,
          body: starterManifest[1].body,
          state: 'closed',
          labels: starterManifest[1].labels.map((name) => ({ name })),
        },
        {
          title: starterManifest[2].title,
          body: 'PR with same title should not block seeding the issue',
          state: 'open',
          labels: [{ name: 'documentation' }],
          pull_request: { url: 'https://api.github.com/repos/fderuiter/wedding_website/pulls/101' },
        },
      ],
    });

    try {
      const seedResult = env.run(['--seed-starter-issues', '--repo', 'fderuiter/wedding_website']);
      expect(seedResult.status).toBe(0);
      expect(seedResult.stdout).toContain('Seeding 2 missing starter issue(s)');
      expect(seedResult.stdout).toContain(starterManifest[2].title);
      expect(seedResult.stdout).toContain(starterManifest[3].title);
      expect(seedResult.stdout).not.toContain(`Creating issue: ${starterManifest[0].title}`);
      expect(seedResult.stdout).not.toContain(`Creating issue: ${starterManifest[1].title}`);

      const callsAfterFirstSeed = env.readCalls();
      const labelPostIdx = callsAfterFirstSeed.indexOf('POST repos/fderuiter/wedding_website/labels');
      const firstIssuePostIdx = callsAfterFirstSeed.indexOf(
        'POST repos/fderuiter/wedding_website/issues'
      );
      expect(labelPostIdx).toBeGreaterThan(-1);
      expect(firstIssuePostIdx).toBeGreaterThan(labelPostIdx);
      expect(
        callsAfterFirstSeed.filter((call) => call === 'POST repos/fderuiter/wedding_website/issues')
      ).toHaveLength(2);

      const stateIssues = (env.readState().issues ?? []).filter((issue) => !issue.pull_request);
      expect(stateIssues).toHaveLength(4);
      expect(stateIssues.filter((issue) => issue.state === 'open')).toHaveLength(3);
      expect(stateIssues.filter((issue) => issue.state === 'closed')).toHaveLength(1);

      const checkAfterSeed = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkAfterSeed.status).toBe(0);
      expect(checkAfterSeed.stdout).toContain('already in sync');

      const secondSeed = env.run(['--seed-starter-issues', '--repo', 'fderuiter/wedding_website']);
      expect(secondSeed.status).toBe(0);
      expect(secondSeed.stdout).toContain('already in sync');
      expect(
        env.readCalls().filter((call) => call === 'POST repos/fderuiter/wedding_website/issues')
      ).toHaveLength(2);
    } finally {
      env.cleanup();
    }
  });

  it('validates manifests and social preview offline with --validate-only without calling gh', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      description: string;
      has_issues: boolean;
      has_discussions: boolean;
      topics: string[];
    };

    const env = createFakeGhEnvironment({
      description: 'Drifted live description that must not be queried',
      has_issues: !manifest.has_issues,
      has_discussions: !manifest.has_discussions,
      topics: ['drifted-topic'],
      labels: [],
      issues: [],
    });

    try {
      const result = env.run(['--validate-only']);
      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Validated manifests offline');
      expect(env.readCalls()).toEqual([]);

      const badManifestPath = path.join(env.tempDir, 'bad-manifest.json');
      fs.writeFileSync(
        badManifestPath,
        JSON.stringify({
          description: '',
          topics: ['nextjs'],
          has_issues: true,
          has_discussions: true,
        })
      );
      const invalidResult = env.run(['--validate-only', '--manifest', badManifestPath]);
      expect(invalidResult.status).toBe(1);
      expect(invalidResult.stderr).toContain('non-empty string');
      expect(env.readCalls()).toEqual([]);

      for (const combo of [
        ['--validate-only', '--check'],
        ['--validate-only', '--dry-run'],
        ['--validate-only', '--seed-starter-issues'],
        ['--check', '--validate-only'],
        ['--dry-run', '--validate-only'],
        ['--seed-starter-issues', '--validate-only'],
      ]) {
        const comboResult = env.run(combo);
        expect(comboResult.status).toBe(1);
        expect(comboResult.stderr).toContain('cannot be combined');
      }
    } finally {
      env.cleanup();
    }
  });

  it('triggers check-repo-metadata with offline push validation, advisory scheduled/dispatch drift checks, strict_metadata_check opt-in, and independent check-ghcr-release-parity job', () => {
    interface WorkflowStep {
      name?: string;
      uses?: string;
      with?: Record<string, unknown>;
      env?: Record<string, string>;
      'timeout-minutes'?: number;
      run?: string;
    }

    interface WorkflowJob {
      if?: string;
      needs?: string | string[];
      'timeout-minutes'?: number;
      permissions?: Record<string, string>;
      steps?: WorkflowStep[];
    }

    interface ReadmeMaintenanceWorkflow {
      permissions?: Record<string, string>;
      on?: {
        push?: {
          branches?: string[];
          paths?: string[];
        };
        workflow_dispatch?: {
          inputs?: {
            strict_metadata_check?: {
              type?: string;
              default?: boolean;
              required?: boolean;
            };
          };
        };
      };
      jobs?: {
        'readme-checks'?: WorkflowJob;
        'check-repo-metadata'?: WorkflowJob;
        'check-ghcr-release-parity'?: WorkflowJob;
        'refresh-visual-assets'?: WorkflowJob;
      };
    }

    const workflow = parseYaml(
      fs.readFileSync(WORKFLOW_PATH, 'utf8')
    ) as ReadmeMaintenanceWorkflow;

    expect(workflow.permissions).toEqual({});

    const strictInput = workflow.on?.workflow_dispatch?.inputs?.strict_metadata_check;
    expect(strictInput).toBeDefined();
    expect(strictInput?.type).toBe('boolean');
    expect(strictInput?.default).toBe(false);

    const pushPaths = workflow.on?.push?.paths ?? [];
    expect(workflow.on?.push?.branches).toContain('main');
    expect(pushPaths).toEqual(
      expect.arrayContaining([
        '.github/repo-metadata.json',
        '.github/labels.json',
        '.github/starter-issues.json',
        '.github/ISSUE_TEMPLATE/**',
        'scripts/sync-github-metadata.sh',
      ])
    );

    const checkJob = workflow.jobs?.['check-repo-metadata'];
    expect(checkJob).toBeDefined();
    expect(checkJob?.permissions).toEqual({ contents: 'read' });
    expect(checkJob?.['timeout-minutes']).toBe(10);

    const jobCondition = checkJob?.if ?? '';
    expect(jobCondition).toContain("github.event_name == 'push'");
    expect(jobCondition).toContain("github.event_name == 'workflow_dispatch'");
    expect(jobCondition).toContain("github.event_name == 'schedule'");
    expect(jobCondition).not.toContain('pull_request');

    const auditStep = checkJob?.steps?.find((step) =>
      step.run?.includes('./scripts/sync-github-metadata.sh --check')
    );
    expect(auditStep).toBeDefined();
    expect(auditStep?.env?.EVENT_NAME).toBe('${{ github.event_name }}');
    expect(auditStep?.env?.STRICT_METADATA_CHECK).toBe('${{ inputs.strict_metadata_check }}');
    expect(auditStep?.run).toContain('./scripts/sync-github-metadata.sh --validate-only');
    expect(auditStep?.run).toContain('::warning');
    expect(auditStep?.run).toContain('GITHUB_STEP_SUMMARY');
    expect(auditStep?.run).toContain('--seed-starter-issues');
    expect(auditStep?.run).toContain('docs/assets/social-preview.png');
    expect(auditStep?.run).not.toContain('${{');
    expect(
      checkJob?.steps?.some((step) => step.run?.includes('./scripts/verify-ghcr-release-parity.sh'))
    ).toBe(false);

    const parityJob = workflow.jobs?.['check-ghcr-release-parity'];
    expect(parityJob).toBeDefined();
    expect(parityJob?.needs).toBeUndefined();
    expect(parityJob?.permissions).toEqual({ contents: 'read' });
    expect(parityJob?.['timeout-minutes']).toBe(10);
    expect(parityJob?.if).toContain("github.event_name == 'schedule'");
    expect(parityJob?.if).toContain("github.event_name == 'workflow_dispatch'");
    expect(parityJob?.if).not.toContain("'push'");
    expect(parityJob?.if).not.toContain('pull_request');
    const parityCheckout = parityJob?.steps?.find((step) =>
      step.uses?.startsWith('actions/checkout@')
    );
    expect(parityCheckout?.uses).toBe(
      'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
    );
    expect(parityCheckout?.with?.['persist-credentials']).toBe(false);
    const parityStep = parityJob?.steps?.find((step) =>
      step.run?.includes('./scripts/verify-ghcr-release-parity.sh')
    );
    expect(parityStep).toBeDefined();
    expect(parityStep?.run).toContain('GITHUB_STEP_SUMMARY');

    // Execute the check-repo-metadata audit step script directly to verify push, advisory, and strict modes
    const env = createFakeGhEnvironment({
      description: 'Drifted description',
      has_issues: true,
      has_discussions: true,
      topics: ['nextjs'],
      labels: [],
      issues: [],
    });
    const summaryPath = path.join(env.tempDir, 'step-summary.md');

    try {
      const runAuditStep = (eventName: string, strictMetadataCheck: string) => {
        fs.writeFileSync(summaryPath, '');
        return spawnSync('bash', ['-euo', 'pipefail', '-c', auditStep!.run!], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${path.join(env.tempDir, 'bin')}:${process.env.PATH ?? ''}`,
            TARGET_REPO: 'fderuiter/wedding_website',
            EVENT_NAME: eventName,
            STRICT_METADATA_CHECK: strictMetadataCheck,
            GITHUB_STEP_SUMMARY: summaryPath,
          },
        });
      };

      const pushRun = runAuditStep('push', '');
      expect(pushRun.status).toBe(0);
      expect(pushRun.stdout).toContain('Validated manifests offline');
      expect(env.readCalls()).toEqual([]);

      const scheduleRun = runAuditStep('schedule', '');
      expect(scheduleRun.status).toBe(0);
      expect(scheduleRun.stdout).toContain('::warning');
      expect(fs.readFileSync(summaryPath, 'utf8')).toContain(
        'Repository Metadata & Starter Issue Drift Detected'
      );

      const defaultDispatchRun = runAuditStep('workflow_dispatch', 'false');
      expect(defaultDispatchRun.status).toBe(0);
      expect(defaultDispatchRun.stdout).toContain('::warning');
      expect(fs.readFileSync(summaryPath, 'utf8')).toContain(
        './scripts/sync-github-metadata.sh --seed-starter-issues --repo fderuiter/wedding_website'
      );

      const strictDispatchRun = runAuditStep('workflow_dispatch', 'true');
      expect(strictDispatchRun.status).toBe(1);
      expect(strictDispatchRun.stdout).toContain('::warning');
      expect(fs.readFileSync(summaryPath, 'utf8')).toContain(
        'Repository Metadata & Starter Issue Drift Detected'
      );
    } finally {
      env.cleanup();
    }
  });
});
