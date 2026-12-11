/**
 * Zod-free RSVP prompt normalizers for public client views.
 *
 * Mirrors `MealOptionSchema` and `CustomRsvpQuestionSchema` in
 * `src/utils/rsvpPrompts.ts` without pulling `zod` into public route bundles.
 */

export type MealOptionDTO = {
  id: string;
  label: string;
  description?: string;
  dietaryTags: string[];
};

export type CustomRsvpQuestionDTO = {
  id: string;
  prompt: string;
  type: 'text' | 'choice';
  required: boolean;
  options: string[];
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseTrimmedString(value: unknown, minLen: number, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return null;
  return trimmed;
}

export function normalizeMealOptions(raw: unknown): MealOptionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: MealOptionDTO[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!isPlainRecord(entry)) continue;

    const id = parseTrimmedString(entry.id, 1, 100);
    if (id === null) continue;

    const label = parseTrimmedString(entry.label, 1, 120);
    if (label === null) continue;

    let description = '';
    if (entry.description !== undefined) {
      const parsedDescription = parseTrimmedString(entry.description, 0, 300);
      if (parsedDescription === null) continue;
      description = parsedDescription;
    }

    const rawTags = entry.dietaryTags;
    let normalizedTags: string[] = [];
    if (rawTags !== undefined) {
      if (!Array.isArray(rawTags)) continue;
      let tagsValid = true;
      const seenTags = new Set<string>();
      const nextTags: string[] = [];
      for (const tag of rawTags) {
        const trimmedTag = parseTrimmedString(tag, 1, 50);
        if (trimmedTag === null) {
          tagsValid = false;
          break;
        }
        const lowerTag = trimmedTag.toLowerCase();
        if (!seenTags.has(lowerTag)) {
          seenTags.add(lowerTag);
          nextTags.push(lowerTag);
        }
      }
      if (!tagsValid) continue;
      normalizedTags = nextTags;
    }

    if (seen.has(id)) continue;
    seen.add(id);

    parsed.push({
      id,
      label,
      description,
      dietaryTags: normalizedTags,
    });
  }

  return parsed;
}

export function normalizeCustomQuestions(raw: unknown): CustomRsvpQuestionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CustomRsvpQuestionDTO[] = [];
  const seen = new Set<string>();

  for (const entry of raw) {
    if (!isPlainRecord(entry)) continue;

    const id = parseTrimmedString(entry.id, 1, 100);
    if (id === null) continue;

    const prompt = parseTrimmedString(entry.prompt, 1, 300);
    if (prompt === null) continue;

    let type: 'text' | 'choice' = 'text';
    if (entry.type !== undefined) {
      if (entry.type !== 'text' && entry.type !== 'choice') continue;
      type = entry.type;
    }

    let required = false;
    if (entry.required !== undefined) {
      if (typeof entry.required !== 'boolean') continue;
      required = entry.required;
    }

    const rawOptions = entry.options;
    let validatedOptions: string[] = [];
    if (rawOptions !== undefined) {
      if (!Array.isArray(rawOptions)) continue;
      let optionsValid = true;
      const nextOptions: string[] = [];
      for (const opt of rawOptions) {
        const trimmedOpt = parseTrimmedString(opt, 1, 150);
        if (trimmedOpt === null) {
          optionsValid = false;
          break;
        }
        nextOptions.push(trimmedOpt);
      }
      if (!optionsValid) continue;
      validatedOptions = nextOptions;
    }

    if (type === 'choice' && validatedOptions.length === 0) continue;

    if (seen.has(id)) continue;
    seen.add(id);

    const uniqueOptions =
      type === 'choice' ? Array.from(new Set(validatedOptions)) : [];

    parsed.push({
      id,
      prompt,
      type,
      required,
      options: uniqueOptions,
    });
  }

  return parsed;
}
