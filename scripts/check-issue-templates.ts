import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parseDocument } from 'yaml';

interface LabelDefinition {
  name: string;
  color: string;
  description: string;
}

const ALLOWED_FORM_TOP_LEVEL_KEYS = new Set([
  'name',
  'description',
  'title',
  'labels',
  'assignees',
  'projects',
  'type',
  'body',
]);

const ALLOWED_CONFIG_KEYS = new Set(['blank_issues_enabled', 'contact_links']);

const ALLOWED_BODY_TYPES = new Set([
  'markdown',
  'textarea',
  'input',
  'dropdown',
  'checkboxes',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function loadLabelsManifest(
  repoRoot: string,
  errors: string[]
): Map<string, LabelDefinition> {
  const labelsPath = path.join(repoRoot, '.github', 'labels.json');
  const labelsByName = new Map<string, LabelDefinition>();

  if (!fs.existsSync(labelsPath)) {
    errors.push('.github/labels.json: Required labels manifest not found.');
    return labelsByName;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(labelsPath, 'utf8'));
  } catch (err) {
    errors.push(
      `.github/labels.json: Invalid JSON (${err instanceof Error ? err.message : String(err)}).`
    );
    return labelsByName;
  }

  if (!Array.isArray(parsed) || parsed.length === 0) {
    errors.push('.github/labels.json: Root must be a non-empty JSON array of label objects.');
    return labelsByName;
  }

  const seenLower = new Set<string>();
  for (let i = 0; i < parsed.length; i += 1) {
    const entry = parsed[i];
    const prefix = `.github/labels.json[${i}]`;
    if (!isPlainObject(entry)) {
      errors.push(`${prefix}: Label entry must be a JSON object.`);
      continue;
    }

    const { name, color, description } = entry;
    if (!isNonEmptyString(name) || name.length > 50) {
      errors.push(`${prefix}: "name" must be a non-empty string up to 50 characters.`);
      continue;
    }

    const lowerName = name.toLowerCase();
    if (seenLower.has(lowerName)) {
      errors.push(`${prefix}: Duplicate label name "${name}" (case-insensitive).`);
      continue;
    }
    seenLower.add(lowerName);

    if (typeof color !== 'string' || !/^[0-9a-fA-F]{6}$/.test(color)) {
      errors.push(
        `${prefix} ("${name}"): "color" must be a 6-character hex string without leading "#".`
      );
      continue;
    }

    if (typeof description !== 'string' || description.length > 100) {
      errors.push(
        `${prefix} ("${name}"): "description" must be a string up to 100 characters.`
      );
      continue;
    }

    labelsByName.set(name, { name, color, description });
  }

  return labelsByName;
}

function parseYamlFile(filePath: string, relPath: string, errors: string[]): unknown {
  const raw = fs.readFileSync(filePath, 'utf8');
  const doc = parseDocument(raw, { strict: true });

  for (const err of doc.errors) {
    errors.push(`${relPath}: YAML syntax error: ${err.message}`);
  }
  for (const warn of doc.warnings) {
    errors.push(`${relPath}: YAML warning: ${warn.message}`);
  }
  if (doc.errors.length > 0 || doc.warnings.length > 0) {
    return null;
  }

  return doc.toJS();
}

function validateConfigYml(configPath: string, errors: string[]): void {
  const relPath = '.github/ISSUE_TEMPLATE/config.yml';
  if (!fs.existsSync(configPath)) {
    errors.push(`${relPath}: Required issue template config file not found.`);
    return;
  }

  const parsed = parseYamlFile(configPath, relPath, errors);
  if (parsed === null) {
    return;
  }

  if (!isPlainObject(parsed)) {
    errors.push(`${relPath}: Root must be a YAML mapping.`);
    return;
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      errors.push(`${relPath}: Unknown top-level key "${key}".`);
    }
  }

  if (parsed.blank_issues_enabled !== false) {
    errors.push(`${relPath}: "blank_issues_enabled" must be set to false.`);
  }

  if (!Array.isArray(parsed.contact_links) || parsed.contact_links.length === 0) {
    errors.push(`${relPath}: "contact_links" must be a non-empty array.`);
    return;
  }

  for (let i = 0; i < parsed.contact_links.length; i += 1) {
    const link = parsed.contact_links[i];
    const prefix = `${relPath} contact_links[${i}]`;
    if (!isPlainObject(link)) {
      errors.push(`${prefix}: Must be a YAML mapping.`);
      continue;
    }
    if (!isNonEmptyString(link.name)) {
      errors.push(`${prefix}: "name" must be a non-empty string.`);
    }
    if (!isNonEmptyString(link.url) || !link.url.startsWith('https://')) {
      errors.push(`${prefix}: "url" must be an https:// URL string.`);
    }
    if (!isNonEmptyString(link.about)) {
      errors.push(`${prefix}: "about" must be a non-empty string.`);
    }
  }
}

function validateBodyElement(
  element: unknown,
  index: number,
  relPath: string,
  seenIds: Set<string>,
  errors: string[]
): void {
  const prefix = `${relPath} body[${index}]`;
  if (!isPlainObject(element)) {
    errors.push(`${prefix}: Form element must be a YAML mapping.`);
    return;
  }

  const elementType = element.type;
  if (typeof elementType !== 'string' || !ALLOWED_BODY_TYPES.has(elementType)) {
    errors.push(
      `${prefix}: Invalid or missing "type" ("${String(elementType ?? '')}"). Allowed types: ${Array.from(ALLOWED_BODY_TYPES).join(', ')}.`
    );
    return;
  }

  if (elementType !== 'markdown') {
    if (!isNonEmptyString(element.id) || !/^[a-zA-Z0-9_-]+$/.test(element.id)) {
      errors.push(
        `${prefix} (${elementType}): "id" must be a non-empty identifier matching ^[a-zA-Z0-9_-]+$.`
      );
    } else if (seenIds.has(element.id)) {
      errors.push(`${prefix} (${elementType}): Duplicate field id "${element.id}".`);
    } else {
      seenIds.add(element.id);
    }
  } else if (element.id !== undefined) {
    if (!isNonEmptyString(element.id)) {
      errors.push(`${prefix} (markdown): Optional "id" must be a non-empty string when provided.`);
    } else if (seenIds.has(element.id)) {
      errors.push(`${prefix} (markdown): Duplicate field id "${element.id}".`);
    } else {
      seenIds.add(element.id);
    }
  }

  const attributes = element.attributes;
  if (!isPlainObject(attributes)) {
    errors.push(`${prefix} (${elementType}): "attributes" must be a YAML mapping.`);
    return;
  }

  if (elementType === 'markdown') {
    if (!isNonEmptyString(attributes.value)) {
      errors.push(`${prefix} (markdown): "attributes.value" must be a non-empty string.`);
    }
    if (element.validations !== undefined) {
      errors.push(`${prefix} (markdown): "validations" is not supported on markdown elements.`);
    }
    return;
  }

  if (!isNonEmptyString(attributes.label)) {
    errors.push(`${prefix} (${elementType}): "attributes.label" must be a non-empty string.`);
  }

  if (elementType === 'dropdown') {
    const options = attributes.options;
    if (
      !Array.isArray(options) ||
      options.length === 0 ||
      !options.every((opt) => isNonEmptyString(opt))
    ) {
      errors.push(
        `${prefix} (dropdown): "attributes.options" must be a non-empty array of non-empty strings.`
      );
    }
    if (attributes.multiple !== undefined && typeof attributes.multiple !== 'boolean') {
      errors.push(`${prefix} (dropdown): "attributes.multiple" must be a boolean.`);
    }
  }

  if (elementType === 'checkboxes') {
    const options = attributes.options;
    if (!Array.isArray(options) || options.length === 0) {
      errors.push(`${prefix} (checkboxes): "attributes.options" must be a non-empty array.`);
    } else {
      for (let optIdx = 0; optIdx < options.length; optIdx += 1) {
        const opt = options[optIdx];
        if (!isPlainObject(opt) || !isNonEmptyString(opt.label)) {
          errors.push(
            `${prefix} (checkboxes) options[${optIdx}]: Must be a mapping with a non-empty "label" string.`
          );
        } else if (opt.required !== undefined && typeof opt.required !== 'boolean') {
          errors.push(
            `${prefix} (checkboxes) options[${optIdx}]: Optional "required" must be a boolean.`
          );
        }
      }
    }
  }

  if (element.validations !== undefined) {
    if (!isPlainObject(element.validations)) {
      errors.push(`${prefix} (${elementType}): "validations" must be a YAML mapping.`);
    } else if (
      element.validations.required !== undefined &&
      typeof element.validations.required !== 'boolean'
    ) {
      errors.push(`${prefix} (${elementType}): "validations.required" must be a boolean.`);
    }
  }
}

function validateIssueForm(
  formPath: string,
  relPath: string,
  labelsByName: Map<string, LabelDefinition>,
  errors: string[]
): void {
  const parsed = parseYamlFile(formPath, relPath, errors);
  if (parsed === null) {
    return;
  }

  if (!isPlainObject(parsed)) {
    errors.push(`${relPath}: Root must be a YAML mapping.`);
    return;
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_FORM_TOP_LEVEL_KEYS.has(key)) {
      errors.push(`${relPath}: Unknown top-level Issue Form field "${key}".`);
    }
  }

  if (!isNonEmptyString(parsed.name)) {
    errors.push(`${relPath}: "name" must be a non-empty string.`);
  }
  if (!isNonEmptyString(parsed.description)) {
    errors.push(`${relPath}: "description" must be a non-empty string.`);
  }
  if (parsed.title !== undefined && typeof parsed.title !== 'string') {
    errors.push(`${relPath}: Optional "title" must be a string.`);
  }
  if (parsed.assignees !== undefined) {
    const validAssignees =
      typeof parsed.assignees === 'string' ||
      (Array.isArray(parsed.assignees) && parsed.assignees.every((a) => isNonEmptyString(a)));
    if (!validAssignees) {
      errors.push(`${relPath}: Optional "assignees" must be a string or array of non-empty strings.`);
    }
  }

  const rawLabels = parsed.labels;
  let declaredLabels: string[] = [];
  if (typeof rawLabels === 'string') {
    declaredLabels = rawLabels
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  } else if (Array.isArray(rawLabels) && rawLabels.every((item) => isNonEmptyString(item))) {
    declaredLabels = rawLabels.map((item) => item.trim());
  } else {
    errors.push(`${relPath}: "labels" must be a non-empty string or array of non-empty strings.`);
  }

  if (declaredLabels.length === 0) {
    errors.push(`${relPath}: Must declare at least one label.`);
  } else {
    for (const label of declaredLabels) {
      if (!labelsByName.has(label)) {
        errors.push(
          `${relPath}: Undeclared label "${label}" is missing from .github/labels.json.`
        );
      }
    }
  }

  if (!Array.isArray(parsed.body) || parsed.body.length === 0) {
    errors.push(`${relPath}: "body" must be a non-empty array of Issue Form elements.`);
    return;
  }

  const seenIds = new Set<string>();
  for (let i = 0; i < parsed.body.length; i += 1) {
    validateBodyElement(parsed.body[i], i, relPath, seenIds, errors);
  }
}

export function validateIssueTemplates(repoRoot: string = process.cwd()): string[] {
  const errors: string[] = [];
  const labelsByName = loadLabelsManifest(repoRoot, errors);

  const templateDir = path.join(repoRoot, '.github', 'ISSUE_TEMPLATE');
  if (!fs.existsSync(templateDir) || !fs.statSync(templateDir).isDirectory()) {
    errors.push('.github/ISSUE_TEMPLATE/: Directory not found.');
    return errors;
  }

  validateConfigYml(path.join(templateDir, 'config.yml'), errors);

  const entries = fs.readdirSync(templateDir, { withFileTypes: true });
  const formFiles: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      errors.push(
        `.github/ISSUE_TEMPLATE/${entry.name}: Legacy Markdown issue templates are forbidden; migrate to YAML Issue Forms (.yml).`
      );
      continue;
    }
    if (lower === 'config.yml' || lower === 'config.yaml') {
      continue;
    }
    if (lower.endsWith('.yml') || lower.endsWith('.yaml')) {
      formFiles.push(entry.name);
    }
  }

  if (formFiles.length === 0) {
    errors.push('.github/ISSUE_TEMPLATE/: Must contain at least one YAML Issue Form (.yml).');
    return errors;
  }

  for (const fileName of formFiles.sort()) {
    const absPath = path.join(templateDir, fileName);
    const relPath = `.github/ISSUE_TEMPLATE/${fileName}`;
    validateIssueForm(absPath, relPath, labelsByName, errors);
  }

  return errors;
}

function main(): void {
  const errors = validateIssueTemplates(process.cwd());
  if (errors.length > 0) {
    console.error('❌ GitHub Issue Template and label validation failed:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log('✅ All GitHub Issue Forms, config.yml, and .github/labels.json entries are valid.');
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  (path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url)) ||
    process.argv[1].endsWith('check-issue-templates.ts') ||
    process.argv[1].endsWith('check-issue-templates.js'));

if (isDirectExecution) {
  main();
}
