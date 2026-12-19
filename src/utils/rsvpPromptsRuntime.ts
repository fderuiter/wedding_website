/**
 * Zod-free RSVP prompt and draft helpers for public client views.
 *
 * Mirrors `MealOptionSchema`, `CustomRsvpQuestionSchema`, and RSVP draft types
 * in `src/utils/rsvpPrompts.ts` without pulling `zod` into public route bundles.
 */

export const MAX_RSVP_PLUS_ONE_COUNT = 20;

export const DIETARY_TAG_OPTIONS = [
  'gluten-free',
  'vegetarian',
  'vegan',
  'dairy-free',
  'nut-free',
  'halal',
  'kosher',
  'kids',
] as const;

const PLACEHOLDER_PLUS_ONE_NAME_PATTERN =
  /^(?:open\s+plus[- ]?one(?:\s+slot)?|unnamed\s+plus[- ]?one|plus[- ]?one(?:\s*#?\s*\d+)?|guest(?:\s*[+#]?\s*\d+)?)$/i;

export function isPlaceholderPlusOneName(name: string | null | undefined): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_PLUS_ONE_NAME_PATTERN.test(trimmed);
}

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

type RsvpDraftMemberItem = {
  householdMemberId: string;
  status: 'attending' | 'declined' | 'pending';
  mealOptionId?: string | null;
  dietaryNotes?: string | null;
};

type RsvpDraftEventItem = {
  status?: 'attending' | 'declined' | 'pending';
  plusOneCount?: number;
  dietaryNotes?: string;
  mealSelections?: string[];
  customAnswers?: Record<string, string>;
  plusOneNames?: string[];
  memberRsvps?: RsvpDraftMemberItem[];
};

type RsvpDraftPartyMember = {
  id: string;
  fullName: string;
  email?: string;
  phone?: string;
  dietaryNotes?: string;
};

type RsvpDraftAddress = {
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
};

export type RsvpDraftPatchInput = {
  partyMembers?: RsvpDraftPartyMember[] | null;
  events?: Record<string, RsvpDraftEventItem> | null;
  address?: RsvpDraftAddress | null;
  clear?: boolean;
  clearWorkspace?: boolean;
};

export interface RsvpDraftData {
  updatedAt: string;
  partyMembers?: RsvpDraftPartyMember[];
  events?: Record<string, RsvpDraftEventItem>;
  address?: RsvpDraftAddress;
}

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

export function normalizeMealSelections(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => (typeof item === 'string' ? item.trim() : ''));
}

export function normalizeCustomAnswers(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey || typeof val !== 'string') continue;
    const trimmedVal = val.trim();
    if (trimmedVal) {
      out[trimmedKey] = trimmedVal;
    }
  }
  return out;
}

export function normalizePlusOneNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => (typeof item === 'string' ? item.trim() : ''));
}

export function filterActiveCustomAnswers(
  rawAnswers: unknown,
  activeQuestions?: ReadonlyArray<Pick<CustomRsvpQuestionDTO, 'id'>> | null,
): Record<string, string> {
  const normalized = normalizeCustomAnswers(rawAnswers);
  if (!Array.isArray(activeQuestions)) {
    return normalized;
  }
  const activeIds = new Set(activeQuestions.map((q) => q.id.trim()).filter(Boolean));
  const filtered: Record<string, string> = {};
  for (const [qId, answer] of Object.entries(normalized)) {
    if (activeIds.has(qId)) {
      filtered[qId] = answer;
    }
  }
  return filtered;
}
