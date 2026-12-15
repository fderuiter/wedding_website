import fs from 'fs';
import os from 'os';
import path from 'path';
import { validateIssueTemplates } from './check-issue-templates';

function copyIssueTemplateFixtures(srcRoot: string, destRoot: string): void {
  const githubDir = path.join(destRoot, '.github');
  const templateDir = path.join(githubDir, 'ISSUE_TEMPLATE');
  fs.mkdirSync(templateDir, { recursive: true });
  fs.copyFileSync(
    path.join(srcRoot, '.github', 'labels.json'),
    path.join(githubDir, 'labels.json')
  );

  for (const entry of fs.readdirSync(path.join(srcRoot, '.github', 'ISSUE_TEMPLATE'))) {
    fs.copyFileSync(
      path.join(srcRoot, '.github', 'ISSUE_TEMPLATE', entry),
      path.join(templateDir, entry)
    );
  }
}

describe('scripts/check-issue-templates.ts', () => {
  const repoRoot = process.cwd();
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-issue-templates-'));
    copyIssueTemplateFixtures(repoRoot, tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('passes with zero errors against the live repository templates and .github/labels.json', () => {
    expect(validateIssueTemplates(repoRoot)).toEqual([]);
  });

  it('rejects legacy Markdown templates in .github/ISSUE_TEMPLATE/', () => {
    fs.writeFileSync(
      path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'legacy_bug.md'),
      '---\nname: Legacy Bug\n---\nBody\n'
    );

    const errors = validateIssueTemplates(tempDir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('legacy_bug.md: Legacy Markdown issue templates are forbidden'),
      ])
    );
  });

  it('rejects undeclared labels missing from .github/labels.json', () => {
    const bugFormPath = path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'bug_report.yml');
    const updated = fs
      .readFileSync(bugFormPath, 'utf8')
      .replace('  - bug\n', '  - bug\n  - non-existent-label\n');
    fs.writeFileSync(bugFormPath, updated);

    const errors = validateIssueTemplates(tempDir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Undeclared label "non-existent-label" is missing from .github/labels.json'),
      ])
    );
  });

  it('rejects unknown top-level YAML fields and invalid body element types', () => {
    const featureFormPath = path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'feature_request.yml');
    fs.writeFileSync(
      featureFormPath,
      [
        'name: Feature Request',
        'description: Suggest a feature',
        'unsupported_key: true',
        'labels:',
        '  - enhancement',
        'body:',
        '  - type: radio',
        '    id: bad_widget',
        '    attributes:',
        '      label: Unsupported widget',
        '',
      ].join('\n')
    );

    const errors = validateIssueTemplates(tempDir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Unknown top-level Issue Form field "unsupported_key"'),
        expect.stringContaining('Invalid or missing "type" ("radio")'),
      ])
    );
  });

  it('rejects invalid YAML syntax, duplicate field IDs, and blank_issues_enabled: true', () => {
    const configPath = path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'config.yml');
    fs.writeFileSync(
      configPath,
      fs.readFileSync(configPath, 'utf8').replace('blank_issues_enabled: false', 'blank_issues_enabled: true')
    );

    const docFormPath = path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'documentation.yml');
    fs.writeFileSync(
      docFormPath,
      [
        'name: Documentation Improvement',
        'description: Report doc gaps',
        'labels:',
        '  - documentation',
        'body:',
        '  - type: input',
        '    id: duplicate_field',
        '    attributes:',
        '      label: Field 1',
        '  - type: textarea',
        '    id: duplicate_field',
        '    attributes:',
        '      label: Field 2',
        '',
      ].join('\n')
    );

    const badYamlPath = path.join(tempDir, '.github', 'ISSUE_TEMPLATE', 'broken.yml');
    fs.writeFileSync(badYamlPath, 'name: [unterminated\n');

    const errors = validateIssueTemplates(tempDir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"blank_issues_enabled" must be set to false'),
        expect.stringContaining('Duplicate field id "duplicate_field"'),
        expect.stringContaining('broken.yml: YAML syntax error'),
      ])
    );
  });

  it('rejects malformed .github/labels.json entries', () => {
    fs.writeFileSync(
      path.join(tempDir, '.github', 'labels.json'),
      JSON.stringify([
        { name: 'bug', color: '#d73a4a', description: 'Invalid leading hash' },
      ])
    );

    const errors = validateIssueTemplates(tempDir);
    expect(errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('"color" must be a 6-character hex string without leading "#"'),
      ])
    );
  });
});
