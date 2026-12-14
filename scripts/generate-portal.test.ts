import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  cleanStagedPortalDocs,
  resolvePortalSiteUrl,
  stageRobotsTxt,
} from './generate-portal';

describe('generate-portal robots.txt and site URL resolution', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'generate-portal-robots-'));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves site URL from DOCS_SITE_URL, PAGES_ORIGIN, GITHUB_REPOSITORY, and default fallback', () => {
    expect(
      resolvePortalSiteUrl({
        DOCS_SITE_URL: 'https://docs.example.com/ignored-path',
        VITEPRESS_BASE: '/wedding_website/',
      })
    ).toBe('https://docs.example.com/wedding_website/');

    expect(
      resolvePortalSiteUrl({
        PAGES_ORIGIN: 'https://wedding.example.com',
        VITEPRESS_BASE: '/',
      })
    ).toBe('https://wedding.example.com/');

    expect(
      resolvePortalSiteUrl({
        GITHUB_REPOSITORY: 'OctoCat/custom-wedding',
        VITEPRESS_BASE: 'custom-wedding',
      })
    ).toBe('https://octocat.github.io/custom-wedding/');

    expect(
      resolvePortalSiteUrl({
        VITEPRESS_BASE: '/wedding_website/',
      })
    ).toBe('https://fderuiter.github.io/wedding_website/');

    expect(resolvePortalSiteUrl({})).toBe('https://fderuiter.github.io/');
  });

  it('writes robots.txt idempotently and preserves it across cleanStagedPortalDocs', () => {
    const env: Record<string, string | undefined> = {
      VITEPRESS_BASE: '/wedding_website/',
    };

    expect(stageRobotsTxt(tempDir, false, env)).toBe(true);
    const robotsPath = path.join(tempDir, 'public', 'robots.txt');
    expect(fs.existsSync(robotsPath)).toBe(true);
    expect(fs.readFileSync(robotsPath, 'utf8')).toBe(
      'User-agent: *\nAllow: /\n\nSitemap: https://fderuiter.github.io/wedding_website/sitemap.xml\n'
    );

    // Second run with identical env is idempotent
    expect(stageRobotsTxt(tempDir, false, env)).toBe(false);

    // Cleaning staged portal docs preserves public/robots.txt
    const stagedMd = path.join(tempDir, 'architecture', 'architecture.md');
    fs.mkdirSync(path.dirname(stagedMd), { recursive: true });
    fs.writeFileSync(stagedMd, '# Staged\n', 'utf8');

    expect(cleanStagedPortalDocs(tempDir)).toBe(1);
    expect(fs.existsSync(stagedMd)).toBe(false);
    expect(fs.existsSync(robotsPath)).toBe(true);
  });
});
