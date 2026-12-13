import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/sync-github-metadata.sh');
const MANIFEST_PATH = path.join(REPO_ROOT, '.github/repo-metadata.json');

interface StubGhState {
  description: string | null;
  has_issues: boolean;
  has_discussions: boolean;
  topics: string[];
}

function createFakeGhEnvironment(initialState: StubGhState) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-gh-meta-'));
  const binDir = path.join(tempDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const statePath = path.join(tempDir, 'state.json');
  const callsLogPath = path.join(tempDir, 'calls.log');
  fs.writeFileSync(statePath, JSON.stringify(initialState, null, 2));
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

while [ "$#" -gt 0 ]; do
  case "$1" in
    --method|-X)
      METHOD="$2"
      shift 2
      ;;
    -H)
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

echo "\${METHOD} \${ENDPOINT}" >> "$CALLS_LOG"

if [ "$METHOD" = "GET" ] && [ "$ENDPOINT" = "repos/fderuiter/wedding_website" ]; then
  cat "$STATE_FILE"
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

describe('scripts/sync-github-metadata.sh and .github/repo-metadata.json', () => {
  it('declares valid production metadata within GitHub and search-card limits', () => {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as {
      description: string;
      topics: string[];
      has_issues: boolean;
      has_discussions: boolean;
    };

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
  });

  it('reports drift in --check mode without mutating GitHub, and exits 0 in --dry-run mode', () => {
    const env = createFakeGhEnvironment({
      description: 'WIP wedding site',
      has_issues: false,
      has_discussions: false,
      topics: ['wedding-website'],
    });

    try {
      const checkResult = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkResult.status).toBe(1);
      expect(checkResult.stdout).toContain('Drift [description]:');
      expect(checkResult.stdout).toContain('Drift [has_issues]:');
      expect(checkResult.stdout).toContain('Drift [has_discussions]:');
      expect(checkResult.stdout).toContain('Drift [topics]:');
      expect(env.readCalls()).toEqual(['GET repos/fderuiter/wedding_website']);

      const dryRunResult = env.run(['--dry-run', '--repo', 'fderuiter/wedding_website']);
      expect(dryRunResult.status).toBe(0);
      expect(dryRunResult.stdout).toContain('[dry-run] Planned GitHub REST API calls');
      expect(dryRunResult.stdout).toContain('PATCH repos/fderuiter/wedding_website');
      expect(dryRunResult.stdout).toContain('PUT repos/fderuiter/wedding_website/topics');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'GET repos/fderuiter/wedding_website',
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
    });

    try {
      const firstApply = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(firstApply.status).toBe(0);
      expect(firstApply.stdout).toContain('Successfully synced GitHub repository metadata');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'PATCH repos/fderuiter/wedding_website',
        'PUT repos/fderuiter/wedding_website/topics',
      ]);

      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')) as StubGhState;
      expect(env.readState()).toEqual(manifest);

      const checkAfterApply = env.run(['--check', '--repo', 'fderuiter/wedding_website']);
      expect(checkAfterApply.status).toBe(0);
      expect(checkAfterApply.stdout).toContain('already in sync');

      const secondApply = env.run(['--repo', 'fderuiter/wedding_website']);
      expect(secondApply.status).toBe(0);
      expect(secondApply.stdout).toContain('already in sync');
      expect(env.readCalls()).toEqual([
        'GET repos/fderuiter/wedding_website',
        'PATCH repos/fderuiter/wedding_website',
        'PUT repos/fderuiter/wedding_website/topics',
        'GET repos/fderuiter/wedding_website',
        'GET repos/fderuiter/wedding_website',
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('rejects invalid manifests before calling gh api', () => {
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

      const result = env.run(['--check', '--repo', 'fderuiter/wedding_website', '--manifest', badManifestPath]);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('lowercase hyphenated slugs');
      expect(env.readCalls()).toEqual([]);
    } finally {
      env.cleanup();
    }
  });
});
