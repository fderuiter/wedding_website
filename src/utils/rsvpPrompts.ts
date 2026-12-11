import { z } from 'zod';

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

export const MAX_RSVP_PLUS_ONE_COUNT = 20;
export const OPEN_PLUS_ONE_PLACEHOLDER = 'Open Plus-One Slot';
const MAX_PLUS_ONE_NAME_LENGTH = 120;

const PLACEHOLDER_PLUS_ONE_NAME_PATTERN =
  /^(?:open\s+plus[- ]?one(?:\s+slot)?|unnamed\s+plus[- ]?one|plus[- ]?one(?:\s*#?\s*\d+)?|guest(?:\s*[+#]?\s*\d+)?)$/i;
const DISALLOWED_COMPANION_TEXT_PATTERN = /[<>]|\p{Cc}/u;

export function isPlaceholderPlusOneName(name: string | null | undefined): boolean {
  if (!name) return true;
  const trimmed = name.trim();
  if (!trimmed) return true;
  return PLACEHOLDER_PLUS_ONE_NAME_PATTERN.test(trimmed);
}

export const RealCompanionFullNameSchema = z
  .string({ message: 'Please enter a full name for your plus-one guest.' })
  .refine((val) => !DISALLOWED_COMPANION_TEXT_PATTERN.test(val), {
    message: 'Companion name cannot contain HTML brackets or control characters.',
  })
  .trim()
  .min(1, 'Please enter the full name for each attending plus-one guest.')
  .max(
    MAX_PLUS_ONE_NAME_LENGTH,
    `Plus-one name must be under ${MAX_PLUS_ONE_NAME_LENGTH} characters.`
  )
  .refine((val) => !isPlaceholderPlusOneName(val), {
    message: 'Please enter a real full name instead of a placeholder like "Plus-One #1".',
  });

export const PlusOneNamesSubmissionSchema = z
  .array(RealCompanionFullNameSchema)
  .max(MAX_RSVP_PLUS_ONE_COUNT, `Cannot exceed ${MAX_RSVP_PLUS_ONE_COUNT} plus-one names.`)
  .optional();

export const MealOptionSchema = z.object({
  id: z.string().trim().min(1, 'Meal option ID is required.').max(100),
  label: z.string().trim().min(1, 'Meal option label is required.').max(120),
  description: z.string().trim().max(300).optional(),
  dietaryTags: z.array(z.string().trim().min(1).max(50)).optional().default([]),
});

export type MealOptionDTO = z.infer<typeof MealOptionSchema>;

export const CustomRsvpQuestionSchema = z
  .object({
    id: z.string().trim().min(1, 'Question ID is required.').max(100),
    prompt: z.string().trim().min(1, 'Question prompt is required.').max(300),
    type: z.enum(['text', 'choice']).default('text'),
    required: z.boolean().optional().default(false),
    options: z.array(z.string().trim().min(1).max(150)).optional().default([]),
  })
  .superRefine((question, ctx) => {
    if (question.type === 'choice' && question.options.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['options'],
        message: 'Multiple-choice questions require at least one option.',
      });
    }
  });

export type CustomRsvpQuestionDTO = z.infer<typeof CustomRsvpQuestionSchema>;

export function normalizeMealOptions(raw: unknown): MealOptionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: MealOptionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = MealOptionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueTags = Array.from(
      new Set(
        result.data.dietaryTags
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean)
      )
    );
    parsed.push({
      id,
      label: result.data.label.trim(),
      description: (result.data.description ?? '').trim(),
      dietaryTags: uniqueTags,
    });
  }
  return parsed;
}

export function normalizeCustomQuestions(raw: unknown): CustomRsvpQuestionDTO[] {
  if (!Array.isArray(raw)) return [];
  const parsed: CustomRsvpQuestionDTO[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const result = CustomRsvpQuestionSchema.safeParse(entry);
    if (!result.success) continue;
    const id = result.data.id.trim();
    if (seen.has(id)) continue;
    seen.add(id);
    const uniqueOptions =
      result.data.type === 'choice'
        ? Array.from(new Set(result.data.options.map((o) => o.trim()).filter(Boolean)))
        : [];
    if (result.data.type === 'choice' && uniqueOptions.length === 0) continue;
    parsed.push({
      id,
      prompt: result.data.prompt.trim(),
      type: result.data.type,
      required: Boolean(result.data.required),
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

export const RsvpDraftMemberItemSchema = z.object({
  householdMemberId: z.string().trim().min(1).max(100),
  status: z.enum(['attending', 'declined', 'pending']),
  mealOptionId: z.string().trim().max(100).nullable().optional(),
  dietaryNotes: z.string().max(500).nullable().optional(),
});

export const RsvpDraftEventItemSchema = z.object({
  status: z.enum(['attending', 'declined', 'pending']).optional(),
  plusOneCount: z.number().int().min(0).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  dietaryNotes: z.string().max(500).optional(),
  mealSelections: z.array(z.string().max(100)).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
  customAnswers: z.record(z.string().max(100), z.string().max(1000)).optional(),
  plusOneNames: z.array(z.string().max(120)).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  memberRsvps: z.array(RsvpDraftMemberItemSchema).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
});

export const RsvpDraftPartyMemberSchema = z.object({
  id: z.string().trim().min(1).max(100),
  fullName: z.string().max(120),
  email: z.string().max(254).optional(),
  phone: z.string().max(30).optional(),
  dietaryNotes: z.string().max(500).optional(),
});

export const RsvpDraftAddressSchema = z.object({
  addressLine1: z.string().max(150).optional(),
  addressLine2: z.string().max(150).optional(),
  city: z.string().max(100).optional(),
  state: z.string().max(100).optional(),
  zipCode: z.string().max(20).optional(),
  country: z.string().max(100).optional(),
});

export const RsvpDraftPatchSchema = z.object({
  partyMembers: z.array(RsvpDraftPartyMemberSchema).max(25).optional(),
  events: z.record(z.string().max(100), RsvpDraftEventItemSchema).optional(),
  address: RsvpDraftAddressSchema.nullable().optional(),
  clear: z.boolean().optional(),
  clearWorkspace: z.boolean().optional(),
});

export type RsvpDraftPatchInput = z.infer<typeof RsvpDraftPatchSchema>;

export interface RsvpDraftData {
  updatedAt: string;
  partyMembers?: Array<{
    id: string;
    fullName: string;
    email?: string;
    phone?: string;
    dietaryNotes?: string;
  }>;
  events?: Record<string, z.infer<typeof RsvpDraftEventItemSchema>>;
  address?: z.infer<typeof RsvpDraftAddressSchema>;
}

export function extractRsvpDraft(extraFields: unknown): RsvpDraftData | null {
  if (!extraFields || typeof extraFields !== 'object' || Array.isArray(extraFields)) {
    return null;
  }
  const raw = (extraFields as Record<string, unknown>).rsvpDraft;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const draftObj = raw as Record<string, unknown>;
  const parsed = RsvpDraftPatchSchema.safeParse(draftObj);
  if (!parsed.success) {
    return null;
  }
  return {
    updatedAt: typeof draftObj.updatedAt === 'string' ? draftObj.updatedAt : new Date(0).toISOString(),
    ...(parsed.data.partyMembers ? { partyMembers: parsed.data.partyMembers } : {}),
    ...(parsed.data.events ? { events: parsed.data.events } : {}),
    ...(parsed.data.address ? { address: parsed.data.address } : {}),
  };
}

/**
 * Prunes any orphaned HouseholdMember IDs from `extraFields.rsvpDraft`
 * (`partyMembers` and `events[eventId].memberRsvps`) against the set of
 * surviving member IDs. Removes `rsvpDraft` completely if no draft content remains.
 */
export function pruneRsvpDraftForMembers(
  extraFields: Record<string, unknown> | null | undefined,
  survivingMemberIds: ReadonlySet<string>
): Record<string, unknown> | null {
  if (!extraFields || typeof extraFields !== 'object' || Array.isArray(extraFields)) {
    return null;
  }

  const nextExtra: Record<string, unknown> = { ...extraFields };
  const rawDraft = nextExtra.rsvpDraft;
  if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) {
    return Object.keys(nextExtra).length > 0 ? nextExtra : null;
  }

  const draftObj = rawDraft as Record<string, unknown>;
  const prunedDraft: Record<string, unknown> = {};
  if (typeof draftObj.updatedAt === 'string') {
    prunedDraft.updatedAt = draftObj.updatedAt;
  }

  if (Array.isArray(draftObj.partyMembers)) {
    const filteredParty = draftObj.partyMembers.filter(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        survivingMemberIds.has((item as { id: string }).id)
    );
    if (filteredParty.length > 0) {
      prunedDraft.partyMembers = filteredParty;
    }
  }

  if (draftObj.events && typeof draftObj.events === 'object' && !Array.isArray(draftObj.events)) {
    const nextEvents: Record<string, unknown> = {};
    for (const [eventId, rawEvent] of Object.entries(draftObj.events as Record<string, unknown>)) {
      if (!rawEvent || typeof rawEvent !== 'object' || Array.isArray(rawEvent)) {
        continue;
      }
      const evtCopy = { ...(rawEvent as Record<string, unknown>) };
      if (Array.isArray(evtCopy.memberRsvps)) {
        const filteredMemberRsvps = evtCopy.memberRsvps.filter(
          (mr) =>
            mr &&
            typeof mr === 'object' &&
            typeof (mr as { householdMemberId?: unknown }).householdMemberId === 'string' &&
            survivingMemberIds.has((mr as { householdMemberId: string }).householdMemberId)
        );
        if (filteredMemberRsvps.length > 0) {
          evtCopy.memberRsvps = filteredMemberRsvps;
        } else {
          delete evtCopy.memberRsvps;
        }
      }
      if (Object.keys(evtCopy).length > 0) {
        nextEvents[eventId] = evtCopy;
      }
    }
    if (Object.keys(nextEvents).length > 0) {
      prunedDraft.events = nextEvents;
    }
  }

  if (
    draftObj.address &&
    typeof draftObj.address === 'object' &&
    !Array.isArray(draftObj.address) &&
    Object.keys(draftObj.address as Record<string, unknown>).length > 0
  ) {
    prunedDraft.address = draftObj.address;
  }

  const hasContent = Boolean(prunedDraft.partyMembers || prunedDraft.events || prunedDraft.address);
  if (hasContent) {
    nextExtra.rsvpDraft = prunedDraft;
  } else {
    delete nextExtra.rsvpDraft;
  }

  return Object.keys(nextExtra).length > 0 ? nextExtra : null;
}

export function applyRsvpDraftPatch(
  extraFields: unknown,
  patch: RsvpDraftPatchInput,
  nowIso: string = new Date().toISOString()
): { nextExtraFields: Record<string, unknown>; draft: RsvpDraftData | null } {
  const baseExtra =
    extraFields && typeof extraFields === 'object' && !Array.isArray(extraFields)
      ? { ...(extraFields as Record<string, unknown>) }
      : {};

  if (patch.clear) {
    delete baseExtra.rsvpDraft;
    return { nextExtraFields: baseExtra, draft: null };
  }

  const prev = extractRsvpDraft(baseExtra);

  if (patch.clearWorkspace) {
    const preservedAddress =
      patch.address === null
        ? undefined
        : patch.address !== undefined
          ? patch.address
          : prev?.address;
    if (preservedAddress && Object.keys(preservedAddress).length > 0) {
      const nextDraft: RsvpDraftData = {
        updatedAt: nowIso,
        address: preservedAddress,
      };
      baseExtra.rsvpDraft = nextDraft;
      return { nextExtraFields: baseExtra, draft: nextDraft };
    }
    delete baseExtra.rsvpDraft;
    return { nextExtraFields: baseExtra, draft: null };
  }

  const mergedEvents = patch.events !== undefined ? patch.events : prev?.events;

  const nextAddress =
    patch.address === null
      ? undefined
      : patch.address !== undefined
        ? patch.address
        : prev?.address;

  const nextPartyMembers =
    patch.partyMembers !== undefined ? patch.partyMembers : prev?.partyMembers;

  const hasContent =
    Boolean(nextPartyMembers && nextPartyMembers.length > 0) ||
    Boolean(mergedEvents && Object.keys(mergedEvents).length > 0) ||
    Boolean(nextAddress && Object.keys(nextAddress).length > 0);

  if (!hasContent) {
    delete baseExtra.rsvpDraft;
    return { nextExtraFields: baseExtra, draft: null };
  }

  const nextDraft: RsvpDraftData = {
    updatedAt: nowIso,
    ...(nextPartyMembers && nextPartyMembers.length > 0 ? { partyMembers: nextPartyMembers } : {}),
    ...(mergedEvents && Object.keys(mergedEvents).length > 0 ? { events: mergedEvents } : {}),
    ...(nextAddress ? { address: nextAddress } : {}),
  };
  baseExtra.rsvpDraft = nextDraft;
  return { nextExtraFields: baseExtra, draft: nextDraft };
}

export function filterActiveCustomAnswers(
  rawAnswers: unknown,
  activeQuestions?: ReadonlyArray<Pick<CustomRsvpQuestionDTO, 'id'>> | null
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

export interface PruneSubEventRsvpOptions {
  validQuestions: ReadonlyArray<CustomRsvpQuestionDTO>;
  validMealOptions: ReadonlyArray<MealOptionDTO>;
  choiceRenames?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export function pruneCustomAnswersForQuestions(
  rawAnswers: unknown,
  validQuestions: ReadonlyArray<CustomRsvpQuestionDTO>,
  choiceRenames?: ReadonlyMap<string, ReadonlyMap<string, string>>
): { nextAnswers: Record<string, string>; mutated: boolean } {
  const current = normalizeCustomAnswers(rawAnswers);
  const questionById = new Map(validQuestions.map((q) => [q.id, q]));
  const nextAnswers: Record<string, string> = {};
  let mutated = false;

  for (const [qId, val] of Object.entries(current)) {
    const question = questionById.get(qId);
    if (!question) {
      mutated = true;
      continue;
    }
    const renamed = choiceRenames?.get(qId)?.get(val);
    const resolvedVal = renamed ?? val;
    if (renamed && renamed !== val) {
      mutated = true;
    }
    if (question.type === 'choice' && !question.options.includes(resolvedVal)) {
      mutated = true;
      continue;
    }
    nextAnswers[qId] = resolvedVal;
  }

  return { nextAnswers, mutated };
}

export function pruneRsvpDraftForSubEvent(
  extraFields: unknown,
  subEventId: string,
  options: PruneSubEventRsvpOptions,
  nowIso: string = new Date().toISOString()
): { nextExtraFields: Record<string, unknown>; mutated: boolean } {
  const baseExtra =
    extraFields && typeof extraFields === 'object' && !Array.isArray(extraFields)
      ? { ...(extraFields as Record<string, unknown>) }
      : {};
  const draft = extractRsvpDraft(baseExtra);
  if (!draft?.events || !draft.events[subEventId]) {
    return { nextExtraFields: baseExtra, mutated: false };
  }

  const eventDraft = draft.events[subEventId];
  let mutated = false;
  const validMealIds = new Set(options.validMealOptions.map((m) => m.id));

  let nextCustomAnswers = eventDraft.customAnswers;
  if (eventDraft.customAnswers && typeof eventDraft.customAnswers === 'object') {
    const pruned = pruneCustomAnswersForQuestions(
      eventDraft.customAnswers,
      options.validQuestions,
      options.choiceRenames
    );
    if (pruned.mutated) {
      mutated = true;
      nextCustomAnswers = pruned.nextAnswers;
    }
  }

  let nextMealSelections = eventDraft.mealSelections;
  if (Array.isArray(eventDraft.mealSelections)) {
    const updatedMeals =
      validMealIds.size === 0
        ? []
        : eventDraft.mealSelections.map((mealId) => {
          const trimmed = typeof mealId === 'string' ? mealId.trim() : '';
          if (trimmed && !validMealIds.has(trimmed)) {
            mutated = true;
            return '';
          }
          return trimmed;
        });
    if (validMealIds.size === 0 && eventDraft.mealSelections.length > 0) {
      mutated = true;
    }
    if (mutated) {
      nextMealSelections = updatedMeals;
    }
  }

  let nextMemberRsvps = eventDraft.memberRsvps;
  if (Array.isArray(eventDraft.memberRsvps)) {
    let memberMutated = false;
    const updatedMembers = eventDraft.memberRsvps.map((mr) => {
      const mealId = typeof mr.mealOptionId === 'string' ? mr.mealOptionId.trim() : '';
      if (mealId && !validMealIds.has(mealId)) {
        memberMutated = true;
        return { ...mr, mealOptionId: null };
      }
      return mr;
    });
    if (memberMutated) {
      mutated = true;
      nextMemberRsvps = updatedMembers;
    }
  }

  if (!mutated) {
    return { nextExtraFields: baseExtra, mutated: false };
  }

  const nextEventDraft = {
    ...eventDraft,
    ...(nextCustomAnswers !== undefined ? { customAnswers: nextCustomAnswers } : {}),
    ...(nextMealSelections !== undefined ? { mealSelections: nextMealSelections } : {}),
    ...(nextMemberRsvps !== undefined ? { memberRsvps: nextMemberRsvps } : {}),
  };

  baseExtra.rsvpDraft = {
    ...draft,
    updatedAt: nowIso,
    events: {
      ...draft.events,
      [subEventId]: nextEventDraft,
    },
  };

  return { nextExtraFields: baseExtra, mutated: true };
}


