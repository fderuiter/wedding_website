import { z } from 'zod';
import {
  deriveAdminInputSchema,
  optionalMemberPhoneField,
  optionalNullableEmailField,
} from '@/utils/validationPrimitives';
import type { HouseholdMemberDTO } from '@/features/registry';
import {
  MAX_RSVP_PLUS_ONE_COUNT,
  MealOptionSchema,
  CustomRsvpQuestionSchema,
  PlusOneNamesSubmissionSchema,
  OPEN_PLUS_ONE_PLACEHOLDER,
  RsvpDraftPatchSchema,
  isPlaceholderPlusOneName,
  normalizeMealOptions,
  normalizeCustomQuestions,
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
  type MealOptionDTO,
  type CustomRsvpQuestionDTO,
  type RsvpDraftData,
  type RsvpDraftPatchInput,
} from '@/utils/rsvpPrompts';

export {
  isPlaceholderPlusOneName,
  normalizeMealOptions,
  normalizeCustomQuestions,
  normalizeMealSelections,
  normalizeCustomAnswers,
  normalizePlusOneNames,
  type MealOptionDTO,
  type CustomRsvpQuestionDTO,
};

export const MealOptionsListSchema = z
  .array(MealOptionSchema)
  .max(30, 'Cannot exceed 30 meal options per sub-event.')
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const normalizedId = item.id.trim();
      if (seen.has(normalizedId)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `Duplicate meal option ID "${normalizedId}".`,
        });
      }
      seen.add(normalizedId);
    });
  });

export const CustomRsvpQuestionsListSchema = z
  .array(CustomRsvpQuestionSchema)
  .max(30, 'Cannot exceed 30 custom RSVP questions per sub-event.')
  .superRefine((items, ctx) => {
    const seen = new Set<string>();
    items.forEach((item, index) => {
      const normalizedId = item.id.trim();
      if (seen.has(normalizedId)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `Duplicate custom question ID "${normalizedId}".`,
        });
      }
      seen.add(normalizedId);
    });
  });

function hasScheduledTimestamp(value: unknown): boolean {
  if (value instanceof Date) {
    return !Number.isNaN(value.getTime());
  }
  if (typeof value === 'string') {
    return value.trim().length > 0;
  }
  return false;
}

function refineSubEventScheduleWindow(
  val: Record<string, unknown>,
  ctx: z.RefinementCtx,
  options: { isPartial?: boolean } = {}
): void {
  const rawStart = val.startTime;
  const rawEnd = val.endTime;
  const hasStart = hasScheduledTimestamp(rawStart);
  const hasEnd = hasScheduledTimestamp(rawEnd);

  if (hasEnd && !hasStart && (!options.isPartial || rawStart !== undefined)) {
    ctx.addIssue({
      code: 'custom',
      path: ['endTime'],
      message: 'Start time is required when an end time is provided.',
    });
    return;
  }

  if (hasStart && hasEnd) {
    const startMs =
      rawStart instanceof Date
        ? rawStart.getTime()
        : new Date(String(rawStart).trim()).getTime();
    const endMs =
      rawEnd instanceof Date
        ? rawEnd.getTime()
        : new Date(String(rawEnd).trim()).getTime();
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
      ctx.addIssue({
        code: 'custom',
        path: ['endTime'],
        message: 'End time cannot precede start time.',
      });
    }
  }
}

const SubEventBaseSchema = z.object({
  id: z.string(),
  title: z.string().min(1, 'Title is required.'),
  description: z.string().optional().default(''),
  startTime: z.union([z.string(), z.date()]).nullish(),
  endTime: z.union([z.string(), z.date()]).nullish(),
  locationName: z.string().optional().default(''),
  location: z.string().optional().default(''),
  category: z.string().optional().default(''),
  attireRules: z
    .string()
    .trim()
    .max(300, 'Dress code / attire cannot exceed 300 characters.')
    .nullish(),
  isPrivate: z.boolean().default(false),
  mealOptions: MealOptionsListSchema.optional().default([]),
  customQuestions: CustomRsvpQuestionsListSchema.optional().default([]),
  createdAt: z.union([z.string(), z.date()]).optional(),
  updatedAt: z.union([z.string(), z.date()]).optional(),
});

export const SubEventSchema = SubEventBaseSchema.superRefine((val, ctx) => {
  refineSubEventScheduleWindow(val, ctx, { isPartial: false });
});

export type SubEventDTO = z.infer<typeof SubEventSchema>;

export const SubEventInputSchema = deriveAdminInputSchema(SubEventBaseSchema, false).superRefine(
  (val, ctx) => {
    refineSubEventScheduleWindow(val, ctx, { isPartial: false });
  }
);
export const SubEventUpdateInputSchema = deriveAdminInputSchema(SubEventBaseSchema, true)
  .extend({
    choiceRenames: z
      .record(z.string().max(100), z.record(z.string().max(150), z.string().max(150)))
      .optional(),
  })
  .superRefine((val, ctx) => {
    refineSubEventScheduleWindow(val, ctx, { isPartial: true });
  });

export const SubEventMemberRsvpItemSchema = z.object({
  householdMemberId: z.string().trim().min(1, 'Household member ID is required.'),
  status: z.enum(['attending', 'declined', 'pending'], {
    message: 'Please select Attending, Declined, or Pending for each household member.',
  }),
  mealOptionId: z.string().trim().max(100).nullable().optional(),
  dietaryNotes: z.string().trim().max(500).nullable().optional(),
  fullName: z.string().trim().max(120).nullable().optional(),
});

export type SubEventMemberRsvpItem = z.infer<typeof SubEventMemberRsvpItemSchema>;

export const SubEventRsvpSubmissionItemSchema = z
  .object({
    subEventId: z.string().min(1, 'Sub-event ID is required.'),
    status: z
      .enum(['attending', 'declined'], {
        message: 'Please select Attending or Declined before saving.',
      })
      .optional(),
    plusOneCount: z
      .number()
      .int()
      .min(0)
      .max(MAX_RSVP_PLUS_ONE_COUNT, `Plus-one count cannot exceed ${MAX_RSVP_PLUS_ONE_COUNT}.`)
      .optional()
      .default(0),
    dietaryNotes: z.string().optional().default(''),
    clearDietaryNotes: z.boolean().optional(),
    mealSelections: z.array(z.string().max(100)).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
    customAnswers: z.record(z.string().max(100), z.string().max(1000)).optional(),
    plusOneNames: PlusOneNamesSubmissionSchema,
    memberRsvps: z
      .array(SubEventMemberRsvpItemSchema)
      .min(1, 'At least one household member RSVP is required.')
      .max(MAX_RSVP_PLUS_ONE_COUNT + 1)
      .optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.status && (!val.memberRsvps || val.memberRsvps.length === 0)) {
      ctx.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'Please select Attending or Declined before saving.',
      });
    } else if (
      val.memberRsvps &&
      val.memberRsvps.length > 0 &&
      !val.memberRsvps.some((mr) => mr.status === 'attending' || mr.status === 'declined')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['memberRsvps'],
        message: 'Please select Attending or Declined for at least one household member before saving.',
      });
    }
  });

const DISALLOWED_PARTY_MEMBER_NAME_PATTERN = /[<>]|\p{Cc}/u;

export const SubEventRsvpPartyMemberUpdateSchema = z.object({
  id: z.string().trim().min(1, 'Household member ID is required.'),
  fullName: z
    .string({ message: 'Guest name is required.' })
    .refine((val) => !DISALLOWED_PARTY_MEMBER_NAME_PATTERN.test(val), {
      message: 'Companion name cannot contain HTML brackets or control characters.',
    })
    .trim()
    .max(120, 'Guest name must be under 120 characters.')
    .refine(
      (val) =>
        val === '' ||
        val === OPEN_PLUS_ONE_PLACEHOLDER ||
        !isPlaceholderPlusOneName(val),
      {
        message: 'Please enter a real full name instead of a placeholder like "Plus-One #1".',
      }
    ),
  email: optionalNullableEmailField,
  phone: optionalMemberPhoneField,
  dietaryNotes: z.string().trim().max(500).nullable().optional(),
});

export type SubEventRsvpPartyMemberUpdate = z.infer<typeof SubEventRsvpPartyMemberUpdateSchema>;

export const SubEventRsvpBatchSubmissionSchema = z.object({
  rsvps: z.array(SubEventRsvpSubmissionItemSchema).min(1, 'At least one RSVP submission is required.'),
  partyMembers: z.array(SubEventRsvpPartyMemberUpdateSchema).max(25).optional(),
});

export type SubEventRsvpSubmissionItem = z.infer<typeof SubEventRsvpSubmissionItemSchema>;

export {
  RsvpDraftPatchSchema,
  type RsvpDraftData,
  type RsvpDraftPatchInput,
};

export const UpdateSubEventAccessSchema = z.object({
  invitationCodeId: z.string().min(1, 'invitationCodeId is required.'),
  allowedSubEventIds: z.array(z.string()),
});

export const BatchUpdateSubEventAccessSchema = z.object({
  invitationCodeIds: z.array(z.string()).optional(),
  partyTags: z.array(z.string()).optional(),
  partyGroups: z.array(z.string()).optional(),
  householdName: z.union([z.string(), z.array(z.string())]).optional(),
  search: z.string().optional(),
  subEventIds: z.array(z.string()).min(1, 'At least one subEventId is required.'),
  action: z.enum(['grant', 'revoke', 'set']),
  dryRun: z.boolean().optional(),
});

export type BatchUpdateSubEventAccessDTO = z.infer<typeof BatchUpdateSubEventAccessSchema>;

const queryBooleanFlag = z
  .preprocess((val) => {
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'false' || normalized === '0') return false;
      if (normalized === 'true' || normalized === '1') return true;
    }
    return val;
  }, z.boolean())
  .default(true);

const queryInvitationCodeIds = z.preprocess((val) => {
  if (val === undefined || val === null) return undefined;
  const rawItems = Array.isArray(val) ? val : [val];
  const parsed: string[] = [];
  for (const item of rawItems) {
    if (typeof item !== 'string') return val;
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (trimmed) parsed.push(trimmed);
    }
  }
  return parsed.length > 0 ? parsed : undefined;
}, z.array(z.string().min(1)).max(100).optional());

export const GetAccessMatrixQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  search: z.string().optional(),
  partyTag: z.string().optional(),
  partyGroup: z.string().optional(),
  householdName: z.string().optional(),
  includeAllAllowedIds: queryBooleanFlag,
  includeFilterOptions: queryBooleanFlag,
  includeSubEventMetadata: queryBooleanFlag,
  invitationCodeIds: queryInvitationCodeIds,
});

export interface AccessMatrixGuestEventRsvp {
  status: 'attending' | 'declined' | 'pending';
  plusOneCount: number;
  plusOneNames: string[];
  dietaryNotes: string | null;
  meals: Array<{
    attendee: string;
    optionId: string;
    label: string;
    dietaryTags: string[];
  }>;
  answers: Array<{
    questionId: string;
    prompt: string;
    answer: string;
  }>;
}

export const AdminInvitationRsvpsQuerySchema = z.object({
  invitationCodeId: z.string().trim().min(1, 'invitationCodeId is required.'),
});

export const AdminSubEventMemberRsvpOverrideSchema = z.object({
  householdMemberId: z.string().trim().min(1, 'householdMemberId is required.'),
  status: z.enum(['attending', 'declined', 'pending']),
  mealOptionId: z.string().trim().max(100).nullable().optional(),
  dietaryNotes: z.string().trim().max(500).nullable().optional(),
});

const AdminSubEventRsvpOverrideItemSchema = z.object({
  subEventId: z.string().trim().min(1, 'subEventId is required.'),
  status: z.enum(['attending', 'declined', 'pending', 'clear']),
  plusOneCount: z
    .number()
    .int()
    .min(0)
    .max(MAX_RSVP_PLUS_ONE_COUNT, `Plus-one count cannot exceed ${MAX_RSVP_PLUS_ONE_COUNT}.`)
    .optional(),
  plusOneNames: z.array(z.string().trim().max(120)).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  mealSelections: z.array(z.string().trim().max(100)).max(MAX_RSVP_PLUS_ONE_COUNT + 1).optional(),
  dietaryNotes: z.string().trim().max(500).nullable().optional(),
  customAnswers: z.record(z.string().max(100), z.string().max(1000)).optional(),
  memberRsvps: z
    .array(AdminSubEventMemberRsvpOverrideSchema)
    .max(MAX_RSVP_PLUS_ONE_COUNT + 1)
    .optional(),
});

export type AdminSubEventRsvpOverrideItemDTO = z.infer<typeof AdminSubEventRsvpOverrideItemSchema>;

const AdminSingleGuestRsvpOverrideSchema = z.object({
  invitationCodeId: z.string().trim().min(1, 'invitationCodeId is required.'),
  clearAll: z.boolean().optional(),
  overallAttendanceStatus: z.enum(['attending', 'declined', 'pending']).optional(),
  plusOneCount: z.number().int().min(0).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  plusOneNames: z.array(z.string().trim().max(120)).max(MAX_RSVP_PLUS_ONE_COUNT).optional(),
  rsvps: z.array(AdminSubEventRsvpOverrideItemSchema).max(50).optional(),
});

export type AdminSingleGuestRsvpOverrideDTO = z.infer<typeof AdminSingleGuestRsvpOverrideSchema>;

const AdminBatchAttendanceOverrideSchema = z.object({
  invitationCodeIds: z
    .array(z.string().trim().min(1, 'Invitation code ID cannot be empty.'))
    .min(1, 'At least one invitationCodeId is required.')
    .max(1000, 'Maximum of 1000 invitation code IDs per batch attendance override.'),
  status: z.enum(['attending', 'declined', 'pending', 'clear']),
  subEventIds: z.array(z.string().trim().min(1)).max(50).optional(),
});

export type AdminBatchAttendanceOverrideDTO = z.infer<typeof AdminBatchAttendanceOverrideSchema>;

export const AdminUpdateInvitationRsvpsSchema = z.union([
  AdminSingleGuestRsvpOverrideSchema,
  AdminBatchAttendanceOverrideSchema,
]);

export interface RsvpMealOptionCount {
  optionId: string;
  label: string;
  dietaryTags: string[];
  count: number;
}

export interface GlobalRsvpMealTotal extends RsvpMealOptionCount {
  subEventId: string;
  subEventTitle: string;
}

export interface RsvpDietaryBreakdown {
  totalWithRestrictions: number;
  glutenFree: number;
  vegetarian: number;
  vegan: number;
  dairyFree: number;
  nutFree: number;
  halal: number;
  kosher: number;
  other: number;
  kids: number;
}

interface RsvpQuestionChoiceCount {
  option: string;
  count: number;
}

interface RsvpQuestionTextResponse {
  invitationCodeId: string;
  guestName: string;
  answer: string;
}

export interface RsvpQuestionBreakdown {
  subEventId: string;
  subEventTitle: string;
  questionId: string;
  prompt: string;
  type: 'text' | 'choice';
  totalResponses: number;
  optionCounts: RsvpQuestionChoiceCount[];
  textResponses: RsvpQuestionTextResponse[];
}

export interface SubEventRsvpSummaryItem {
  subEventId: string;
  title: string;
  isPrivate: boolean;
  invitedCount: number;
  attendingCount: number;
  attendingPlusOnes: number;
  attendingHeadcount: number;
  declinedCount: number;
  pendingCount: number;
  kidsCount: number;
  mealCounts: RsvpMealOptionCount[];
  dietaryCounts: RsvpDietaryBreakdown;
  questionBreakdowns: RsvpQuestionBreakdown[];
}

export interface OverviewRsvpSummary {
  totalInvitations: number;
  attendingHouseholds: number;
  declinedHouseholds: number;
  pendingHouseholds: number;
  attendingHeadcount: number;
  declinedHeadcount: number;
  pendingHeadcount: number;
}

export interface RsvpSummaryResponse {
  global: {
    totalInvitations: number;
    attendingHouseholds: number;
    declinedHouseholds: number;
    pendingHouseholds: number;
    attendingHeadcount: number;
    attendingPlusOnes: number;
    declinedHeadcount: number;
    pendingHeadcount: number;
    dietary: RsvpDietaryBreakdown;
    mealTotals: GlobalRsvpMealTotal[];
    questionBreakdowns: RsvpQuestionBreakdown[];
  };
  subEvents: SubEventRsvpSummaryItem[];
}

export interface AdminInvitationRsvpsDetail {
  invitationCode: {
    id: string;
    code: string;
    guestName: string;
    used: boolean;
    plusOneAllocations: number;
    plusOneFirstName: string | null;
    plusOneLastName: string | null;
    dietaryNotes: string | null;
    extraFields: Record<string, unknown> | null;
  };
  members?: HouseholdMemberDTO[];
  subEvents: Array<{
    id: string;
    title: string;
    isPrivate: boolean;
    hasAccess: boolean;
    mealOptions: MealOptionDTO[];
    customQuestions: CustomRsvpQuestionDTO[];
  }>;
  rsvps: Array<{
    id: string;
    subEventId: string;
    status: 'attending' | 'declined' | 'pending';
    plusOneCount: number;
    plusOneNames: string[];
    mealSelections: string[];
    dietaryNotes: string | null;
    customAnswers: Record<string, string>;
    memberRsvps?: Array<{
      id?: string;
      householdMemberId: string;
      status: 'attending' | 'declined' | 'pending';
      mealOptionId: string | null;
      dietaryNotes: string | null;
    }>;
  }>;
}


