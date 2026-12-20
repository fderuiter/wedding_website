import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ARCHITECTURAL_DOCS,
  cleanStagedPortalDocs,
  resolvePortalSiteUrl,
  stageLlmsFullTxt,
  stageLlmsTxt,
  stageRobotsTxt,
} from './generate-portal';

describe('generate-portal robots.txt, llms.txt, and site URL resolution', () => {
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

  it('generates llms.txt idempotently with all architectural docs and custom origin/base URLs', () => {
    const env: Record<string, string | undefined> = {
      DOCS_SITE_URL: 'https://docs.custom-wedding.example',
      VITEPRESS_BASE: '/custom-portal/',
    };

    expect(stageLlmsTxt(tempDir, false, env)).toBe(true);
    const llmsPath = path.join(tempDir, 'public', 'llms.txt');
    expect(fs.existsSync(llmsPath)).toBe(true);

    const content = fs.readFileSync(llmsPath, 'utf8');
    expect(content).toContain('# Wedding Platform');
    expect(content).toContain('- [Live Demo](https://docs.custom-wedding.example/custom-portal/demo/):');
    expect(content).toContain('- [Storybook](https://docs.custom-wedding.example/custom-portal/storybook/):');
    expect(content).toContain('- [API Explorer](https://docs.custom-wedding.example/custom-portal/api/):');
    expect(content).toContain(
      '- [Full Documentation (llms-full.txt)](https://docs.custom-wedding.example/custom-portal/llms-full.txt):'
    );
    expect(content).toContain('- [GitHub Repository](https://github.com/fderuiter/wedding_website):');
    expect(content).not.toContain('fderuiter.github.io');

    for (const category of ['Architecture', 'Deployment', 'Development', 'Features', 'Security', 'Guides']) {
      expect(content).toContain(`## ${category}`);
    }
    expect(ARCHITECTURAL_DOCS).toHaveLength(23);
    for (const doc of ARCHITECTURAL_DOCS) {
      const expectedUrl = `https://docs.custom-wedding.example/custom-portal/${doc.dest.replace(/\.md$/, '.html')}`;
      expect(content).toContain(`- [${doc.title}](${expectedUrl}):`);
    }

    // Second run with identical inputs is idempotent
    expect(stageLlmsTxt(tempDir, false, env)).toBe(false);
  });

  it('generates llms-full.txt idempotently, strips frontmatter and auto-generated comments, and survives cleanStagedPortalDocs', () => {
    const env: Record<string, string | undefined> = {
      DOCS_SITE_URL: 'https://docs.custom-wedding.example',
      VITEPRESS_BASE: '/custom-portal/',
    };
    const sampleDocs = ARCHITECTURAL_DOCS.slice(0, 2);

    const firstDocPath = path.join(tempDir, sampleDocs[0].dest);
    fs.mkdirSync(path.dirname(firstDocPath), { recursive: true });
    fs.writeFileSync(
      firstDocPath,
      [
        '---',
        `title: ${sampleDocs[0].title}`,
        '---',
        `<!-- AUTO-GENERATED FILE: Staged from ${sampleDocs[0].src} by scripts/generate-portal.ts. Edit the source file instead. -->`,
        '',
        '# Heading One',
        '',
        '<!-- BEGIN AUTOGENERATED ENV -->',
        'Body paragraph.',
        '<!-- END AUTOGENERATED ENV -->',
        '',
        '```html',
        '<!-- AUTO-GENERATED EXAMPLE IN FENCE -->',
        '```',
        '',
      ].join('\n'),
      'utf8'
    );

    const secondDocPath = path.join(tempDir, sampleDocs[1].dest);
    fs.mkdirSync(path.dirname(secondDocPath), { recursive: true });
    fs.writeFileSync(
      secondDocPath,
      [
        '---',
        `title: ${sampleDocs[1].title}`,
        '---',
        `<!-- AUTO-GENERATED FILE: Staged from ${sampleDocs[1].src} by scripts/generate-portal.ts. Edit the source file instead. -->`,
        '',
        '# Second Doc',
        '',
        'Setup steps.',
        '',
      ].join('\n'),
      'utf8'
    );

    expect(stageLlmsTxt(tempDir, false, env, sampleDocs)).toBe(true);
    expect(stageLlmsFullTxt(tempDir, false, env, sampleDocs)).toBe(true);

    const llmsPath = path.join(tempDir, 'public', 'llms.txt');
    const llmsFullPath = path.join(tempDir, 'public', 'llms-full.txt');
    const fullContent = fs.readFileSync(llmsFullPath, 'utf8');

    expect(fullContent).toContain('- Portal: https://docs.custom-wedding.example/custom-portal/');
    expect(fullContent).toContain(
      `- Canonical URL: https://docs.custom-wedding.example/custom-portal/${sampleDocs[0].dest.replace(/\.md$/, '.html')}`
    );
    expect(fullContent).toContain(`## ${sampleDocs[0].title}`);
    expect(fullContent).toContain(`## ${sampleDocs[1].title}`);
    expect(fullContent).toContain('# Heading One');
    expect(fullContent).toContain('Body paragraph.');
    expect(fullContent).toContain('<!-- AUTO-GENERATED EXAMPLE IN FENCE -->');
    expect(fullContent).not.toContain('AUTO-GENERATED FILE:');
    expect(fullContent).not.toContain('BEGIN AUTOGENERATED');
    expect(fullContent).not.toContain('END AUTOGENERATED');
    expect(fullContent).not.toContain(`title: ${sampleDocs[0].title}`);
    expect(fullContent).not.toContain('fderuiter.github.io');

    // Second run with identical inputs is idempotent
    expect(stageLlmsFullTxt(tempDir, false, env, sampleDocs)).toBe(false);

    // Cleaning staged portal docs removes staged .md files while preserving public/llms*.txt
    expect(cleanStagedPortalDocs(tempDir)).toBe(2);
    expect(fs.existsSync(firstDocPath)).toBe(false);
    expect(fs.existsSync(secondDocPath)).toBe(false);
    expect(fs.existsSync(llmsPath)).toBe(true);
    expect(fs.existsSync(llmsFullPath)).toBe(true);
  });
});
