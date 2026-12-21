/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkRuntimeEol,
  main,
  RUNTIME_EOL_MANIFEST,
  type RuntimeEolManifest,
} from './check-runtime-eol';

function writeFixtureRepo(
  dir: string,
  overrides: {
    dockerfile?: string;
    dockerCompose?: string;
    devcontainerDockerfile?: string;
    devcontainerDockerCompose?: string;
    nvmrc?: string;
    nodeVersion?: string;
    packageJson?: string;
  } = {}
): void {
  fs.mkdirSync(path.join(dir, '.devcontainer'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'Dockerfile'),
    overrides.dockerfile ??
      [
        'FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS base',
        'FROM base AS builder',
        'FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runner',
      ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'docker-compose.yml'),
    overrides.dockerCompose ??
      [
        'services:',
        '  db:',
        '    image: postgres:15-alpine@sha256:e18480a22d6e48f4d816a6696769b1ec09ac73a824c5649e49c7d8b684913f3d',
      ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, '.devcontainer', 'Dockerfile'),
    overrides.devcontainerDockerfile ??
      'FROM node:22-bookworm-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070\n'
  );
  fs.writeFileSync(
    path.join(dir, '.devcontainer', 'docker-compose.yml'),
    overrides.devcontainerDockerCompose ??
      [
        'services:',
        '  app:',
        '    build:',
        '      context: .',
        '      dockerfile: Dockerfile',
        '  db:',
        '    image: postgres:15-alpine@sha256:e18480a22d6e48f4d816a6696769b1ec09ac73a824c5649e49c7d8b684913f3d',
      ].join('\n')
  );
  fs.writeFileSync(path.join(dir, '.nvmrc'), overrides.nvmrc ?? '22.22.1\n');
  fs.writeFileSync(path.join(dir, '.node-version'), overrides.nodeVersion ?? '22.22.1\n');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    overrides.packageJson ??
      JSON.stringify({
        name: 'fixture',
        engines: { node: '>=22.22.1 <23.0.0' },
      })
  );
}

describe('scripts/check-runtime-eol.ts', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-runtime-eol-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('passes with zero warnings when all runtimes are more than 180 days from EOL', () => {
    writeFixtureRepo(tempDir);
    const report = checkRuntimeEol({ rootDir: tempDir, now: '2025-10-01' });

    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
    expect(report.errors).toEqual([]);
    expect(report.results).toHaveLength(10);
    expect(report.results.every((r) => r.status === 'ok')).toBe(true);
  });

  it('warns without failing when Node, Debian, or PostgreSQL is within 180 days of EOL', () => {
    writeFixtureRepo(tempDir);

    // 2026-12-18: Node 22 EOL is 2027-04-30 (133 days remaining -> warning),
    // Debian bookworm regular EOL passed 2026-06-10 but LTS acknowledged until 2028-06-30 (560 days -> lts-acknowledged),
    // PostgreSQL 15 EOL is 2027-11-11 (328 days -> ok).
    const dec2026Report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(dec2026Report.ok).toBe(true);
    expect(dec2026Report.errors).toEqual([]);
    // Dockerfile node, .devcontainer/Dockerfile node, .nvmrc, .node-version, package.json engines.node
    expect(dec2026Report.warnings).toHaveLength(5);
    for (const warning of dec2026Report.warnings) {
      expect(warning).toContain('Node.js 22 LTS');
      expect(warning).toContain('133 day(s) remaining');
    }

    const debianResults = dec2026Report.results.filter((r) => r.pin.product === 'debian');
    expect(debianResults).toHaveLength(3);
    for (const debianResult of debianResults) {
      expect(debianResult.status).toBe('lts-acknowledged');
      expect(debianResult.effectiveEol).toBe('2028-06-30');
      expect(debianResult.daysRemaining).toBe(560);
    }

    const pgResults = dec2026Report.results.filter((r) => r.pin.product === 'postgres');
    expect(pgResults).toHaveLength(2);
    for (const pgResult of pgResults) {
      expect(pgResult.status).toBe('ok');
      expect(pgResult.daysRemaining).toBe(328);
    }

    // PostgreSQL 15 warning window (2027-06-01 -> 163 days before 2027-11-11)
    writeFixtureRepo(tempDir, {
      dockerfile: [
        'FROM node:24-bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS base',
        'FROM debian:bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS runner',
      ].join('\n'),
      devcontainerDockerfile:
        'FROM node:24-bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000\n',
      nvmrc: '24.0.0\n',
      nodeVersion: '24.0.0\n',
      packageJson: JSON.stringify({ engines: { node: '>=24.0.0 <25.0.0' } }),
    });
    const pgWarnReport = checkRuntimeEol({ rootDir: tempDir, now: '2027-06-01' });
    expect(pgWarnReport.ok).toBe(true);
    const pgWarn = pgWarnReport.results.find((r) => r.pin.product === 'postgres');
    expect(pgWarn?.status).toBe('warning');
    expect(pgWarn?.daysRemaining).toBe(163);
  });

  it('fails for Debian bookworm after regular EOL if LTS acknowledgment metadata is missing', () => {
    writeFixtureRepo(tempDir);
    const unacknowledgedManifest: RuntimeEolManifest = {
      ...RUNTIME_EOL_MANIFEST,
      debian: {
        ...RUNTIME_EOL_MANIFEST.debian,
        bookworm: {
          label: 'Debian 12 (bookworm)',
          eol: '2026-06-10',
          ltsEol: '2028-06-30',
        },
      },
    };

    const report = checkRuntimeEol({
      rootDir: tempDir,
      now: '2026-12-18',
      manifest: unacknowledgedManifest,
    });
    expect(report.ok).toBe(false);
    expect(report.errors).toHaveLength(3);
    for (const err of report.errors) {
      expect(err).toContain('Debian 12 (bookworm)');
      expect(err).toContain('explicit ltsAcknowledged metadata is missing');
    }
  });

  it('warns within 180 days of Debian LTS EOL and fails once LTS EOL passes', () => {
    writeFixtureRepo(tempDir, {
      dockerfile: [
        'FROM node:26-bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS base',
        'FROM debian:bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS runner',
      ].join('\n'),
      dockerCompose: 'services:\n  db:\n    image: postgres:17-alpine\n',
      devcontainerDockerfile:
        'FROM node:26-bookworm-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000\n',
      devcontainerDockerCompose: 'services:\n  db:\n    image: postgres:17-alpine\n',
      nvmrc: '26.0.0\n',
      nodeVersion: '26.0.0\n',
      packageJson: JSON.stringify({ engines: { node: '>=26.0.0 <27.0.0' } }),
    });

    const warnReport = checkRuntimeEol({ rootDir: tempDir, now: '2028-02-01' });
    expect(warnReport.ok).toBe(true);
    const debianWarn = warnReport.results.find((r) => r.pin.product === 'debian');
    expect(debianWarn?.status).toBe('warning');
    expect(debianWarn?.effectiveEol).toBe('2028-06-30');

    const expiredReport = checkRuntimeEol({ rootDir: tempDir, now: '2028-07-01' });
    expect(expiredReport.ok).toBe(false);
    const debianExpired = expiredReport.results.find((r) => r.pin.product === 'debian');
    expect(debianExpired?.status).toBe('expired');
    expect(expiredReport.errors[0]).toContain('passed acknowledged LTS EOL on 2028-06-30');
  });

  it('fails when Node.js or PostgreSQL passes its EOL date', () => {
    writeFixtureRepo(tempDir);

    // 2027-05-01: Node 22 expired (EOL 2027-04-30), PostgreSQL 15 still active (2027-11-11)
    const nodeExpired = checkRuntimeEol({ rootDir: tempDir, now: '2027-05-01' });
    expect(nodeExpired.ok).toBe(false);
    expect(nodeExpired.errors).toHaveLength(5);
    expect(nodeExpired.errors.every((e) => e.includes('Node.js 22 LTS passed EOL on 2027-04-30'))).toBe(
      true
    );

    // 2027-11-12: Both Node 22 and PostgreSQL 15 expired
    const bothExpired = checkRuntimeEol({ rootDir: tempDir, now: '2027-11-12' });
    expect(bothExpired.ok).toBe(false);
    expect(bothExpired.errors.some((e) => e.includes('PostgreSQL 15 passed EOL on 2027-11-11'))).toBe(
      true
    );
  });

  it('fails on expired Debian codenames embedded in FROM node:... tags', () => {
    writeFixtureRepo(tempDir, {
      dockerfile: [
        'FROM node:22-bullseye-slim@sha256:0000000000000000000000000000000000000000000000000000000000000000 AS base',
        'FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS runner',
      ].join('\n'),
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Dockerfile (base): Debian 11 (bullseye) passed EOL on 2024-08-14'),
      ])
    );
  });

  it('parses --platform flags, registry prefixes, non-slim tags, comments, and secondary Dockerfile stages', () => {
    writeFixtureRepo(tempDir, {
      dockerfile: [
        '# FROM node:20-bullseye-slim AS commented-out',
        'FROM --platform=linux/amd64 docker.io/library/node:22-bullseye AS base',
        'FROM localhost:5000/org/debian:bookworm AS runner',
        'FROM --platform=linux/arm64 debian:bullseye-slim AS secondary-runner',
      ].join('\n'),
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Dockerfile (base): Debian 11 (bullseye) passed EOL on 2024-08-14'),
        expect.stringContaining(
          'Dockerfile (secondary-runner): Debian 11 (bullseye) passed EOL on 2024-08-14'
        ),
      ])
    );
    expect(report.results.some((r) => r.pin.source.includes('commented-out'))).toBe(false);
  });

  it('inspects all Compose services including secondary postgres, node, and debian services', () => {
    writeFixtureRepo(tempDir, {
      dockerCompose: [
        'services:',
        '  db:',
        '    image: postgres:15-alpine',
        '  analytics_db:',
        '    image: mirror.gcr.io/library/postgres:14-alpine',
        '  worker:',
        '    image: node:20-bullseye',
        '  sidecar:',
        '    image: debian:bullseye-slim',
      ].join('\n'),
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'docker-compose.yml (analytics_db): PostgreSQL 14 passed EOL on 2026-11-12'
        ),
        expect.stringContaining(
          'docker-compose.yml (worker): Node.js 20 LTS passed EOL on 2026-04-30'
        ),
        expect.stringContaining(
          'docker-compose.yml (worker): Debian 11 (bullseye) passed EOL on 2024-08-14'
        ),
        expect.stringContaining(
          'docker-compose.yml (sidecar): Debian 11 (bullseye) passed EOL on 2024-08-14'
        ),
      ])
    );
  });

  it('validates .devcontainer/Dockerfile, .devcontainer/docker-compose.yml, and .node-version', () => {
    writeFixtureRepo(tempDir, {
      devcontainerDockerfile: 'FROM node:22-bullseye-slim\n',
      devcontainerDockerCompose: [
        'services:',
        '  db:',
        '    image: postgres:14-alpine',
      ].join('\n'),
      nodeVersion: '20.19.0\n',
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          '.devcontainer/Dockerfile (stage 1): Debian 11 (bullseye) passed EOL on 2024-08-14'
        ),
        expect.stringContaining(
          '.devcontainer/docker-compose.yml (db): PostgreSQL 14 passed EOL on 2026-11-12'
        ),
        expect.stringContaining('.node-version: Node.js 20 LTS passed EOL on 2026-04-30'),
      ])
    );
    // .devcontainer/Dockerfile must not demand a separate FROM debian runner stage
    expect(
      report.errors.some((e) =>
        e.includes('.devcontainer/Dockerfile: Unable to find a pinned "FROM debian:<codename>..."')
      )
    ).toBe(false);
  });

  it('fails closed on omitted versions, omitted Debian codenames, invalid YAML, or missing pins', () => {
    writeFixtureRepo(tempDir, {
      dockerfile: [
        'FROM node:latest AS base',
        'FROM node:22-slim AS slim-without-codename',
        'FROM debian:12-slim AS numeric-debian',
      ].join('\n'),
      dockerCompose: 'services:\n  db:\n    image: postgres:latest\n',
      devcontainerDockerfile: 'FROM alpine:3.20\n',
      devcontainerDockerCompose: 'services: [invalid\n',
      nvmrc: 'not-a-version\n',
      nodeVersion: 'invalid-node-version\n',
      packageJson: JSON.stringify({ name: 'fixture' }),
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Dockerfile (base): Unable to parse Node.js major version'),
        expect.stringContaining(
          'Dockerfile (slim-without-codename): Unable to parse Debian codename'
        ),
        expect.stringContaining('Dockerfile (numeric-debian): Unable to parse Debian codename'),
        expect.stringContaining(
          'docker-compose.yml (db): Unable to parse PostgreSQL major version'
        ),
        expect.stringContaining(
          '.devcontainer/Dockerfile: Unable to find a pinned "FROM node:<major>..."'
        ),
        expect.stringContaining('.devcontainer/docker-compose.yml: Failed to parse YAML'),
        expect.stringContaining('.nvmrc: Unable to parse Node.js major version'),
        expect.stringContaining('.node-version: Unable to parse Node.js major version'),
        expect.stringContaining('package.json: Missing "engines.node"'),
      ])
    );
  });

  it('fails closed on unknown release cycles or missing required Dockerfile pins', () => {
    writeFixtureRepo(tempDir, {
      dockerfile: 'FROM alpine:3.20\n',
      dockerCompose: 'services:\n  db:\n    image: postgres:99-alpine\n',
      nvmrc: 'not-a-version\n',
      packageJson: JSON.stringify({ name: 'fixture' }),
    });

    const report = checkRuntimeEol({ rootDir: tempDir, now: '2026-12-18' });
    expect(report.ok).toBe(false);
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Dockerfile: Unable to find a pinned "FROM node:<major>..."'),
        expect.stringContaining('Dockerfile: Unable to find a pinned "FROM debian:<codename>..."'),
        expect.stringContaining('.nvmrc: Unable to parse Node.js major version'),
        expect.stringContaining('package.json: Missing "engines.node"'),
        expect.stringContaining('Unknown postgres release cycle "99"'),
      ])
    );
  });

  it('evaluates all seven tracked runtime-pin files on the live repository and returns exit code 0 from main()', () => {
    const liveReport = checkRuntimeEol({ rootDir: process.cwd(), now: '2026-12-18' });
    expect(liveReport.ok).toBe(true);
    const sources = liveReport.results.map((r) => r.pin.source);
    expect(sources).toEqual(
      expect.arrayContaining([
        'Dockerfile (base)',
        'Dockerfile (runner)',
        'docker-compose.yml (db)',
        '.devcontainer/Dockerfile (stage 1)',
        '.devcontainer/docker-compose.yml (db)',
        '.nvmrc',
        '.node-version',
        'package.json (engines.node)',
      ])
    );

    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const code = main({ rootDir: process.cwd(), now: '2026-12-18' });
      expect(code).toBe(0);
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
