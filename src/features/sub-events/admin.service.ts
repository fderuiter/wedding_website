import { Prisma } from '@prisma/client';
import { BaseService } from '@/core/infrastructure/service';
import { BaseRepository } from '@/core/infrastructure/repository';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import { isEndTimeBeforeStartTime } from '@/utils/dateTime';
import {
  SubEventDTO,
  SubEventInputSchema,
  SubEventUpdateInputSchema,
  MealOptionDTO,
  CustomRsvpQuestionDTO,
  MealOptionsListSchema,
  CustomRsvpQuestionsListSchema,
  normalizeMealOptions,
  normalizeCustomQuestions,
  normalizeMealSelections,
} from './schemas';
import {
  pruneCustomAnswersForQuestions,
  pruneRsvpDraftForSubEvent,
} from '@/utils/rsvpPrompts';
import { SubEventService } from './service';

const DRAFT_UPDATE_BATCH_SIZE = 25;

interface SubEventTxClient {
  $executeRaw?: (query: Prisma.Sql) => Promise<number>;
  $queryRaw?: <T = unknown>(query: Prisma.Sql) => Promise<T>;
  subEventRsvp?: {
    findMany?: (args: Record<string, unknown>) => Promise<Array<{
      id: string;
      invitationCodeId?: string;
      customAnswers?: unknown;
      mealSelections?: unknown;
    }>>;
    update?: (args: Record<string, unknown>) => Promise<unknown>;
    deleteMany?: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  subEventMemberRsvp?: {
    updateMany?: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  invitationCode?: {
    findMany?: (args: Record<string, unknown>) => Promise<Array<{
      id: string;
      extraFields?: unknown;
    }>>;
    update?: (args: Record<string, unknown>) => Promise<unknown>;
  };
}

function areMealOptionsEqual(previous: MealOptionDTO[], next: MealOptionDTO[]): boolean {
  if (previous.length !== next.length) return false;
  for (let idx = 0; idx < previous.length; idx++) {
    const prevOpt = previous[idx];
    const nextOpt = next[idx];
    if (
      prevOpt.id !== nextOpt.id ||
      prevOpt.label !== nextOpt.label ||
      (prevOpt.description ?? '') !== (nextOpt.description ?? '') ||
      prevOpt.dietaryTags.length !== nextOpt.dietaryTags.length ||
      prevOpt.dietaryTags.some((tag, tagIdx) => tag !== nextOpt.dietaryTags[tagIdx])
    ) {
      return false;
    }
  }
  return true;
}

function areCustomQuestionsEqual(
  previous: CustomRsvpQuestionDTO[],
  next: CustomRsvpQuestionDTO[]
): boolean {
  if (previous.length !== next.length) return false;
  for (let idx = 0; idx < previous.length; idx++) {
    const prevQ = previous[idx];
    const nextQ = next[idx];
    if (
      prevQ.id !== nextQ.id ||
      prevQ.prompt !== nextQ.prompt ||
      prevQ.type !== nextQ.type ||
      Boolean(prevQ.required) !== Boolean(nextQ.required) ||
      prevQ.options.length !== nextQ.options.length ||
      prevQ.options.some((opt, optIdx) => opt !== nextQ.options[optIdx])
    ) {
      return false;
    }
  }
  return true;
}

function extractChoiceRenameMap(
  rawChoiceRenames: unknown,
  previousQuestions: CustomRsvpQuestionDTO[],
  nextQuestions: CustomRsvpQuestionDTO[]
): Map<string, Map<string, string>> {
  const renameMap = new Map<string, Map<string, string>>();

  const addRename = (questionId: string, oldChoice: string, newChoice: string) => {
    const qId = questionId.trim();
    const fromVal = oldChoice.trim();
    const toVal = newChoice.trim();
    if (!qId || !fromVal || !toVal || fromVal === toVal) return;
    let qMap = renameMap.get(qId);
    if (!qMap) {
      qMap = new Map<string, string>();
      renameMap.set(qId, qMap);
    }
    qMap.set(fromVal, toVal);
  };

  if (rawChoiceRenames && typeof rawChoiceRenames === 'object' && !Array.isArray(rawChoiceRenames)) {
    for (const [qId, mapping] of Object.entries(rawChoiceRenames as Record<string, unknown>)) {
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) continue;
      for (const [oldOpt, newOpt] of Object.entries(mapping as Record<string, unknown>)) {
        if (typeof newOpt === 'string') {
          addRename(qId, oldOpt, newOpt);
        }
      }
    }
  }

  const prevById = new Map(previousQuestions.map((q) => [q.id, q]));
  for (const nextQ of nextQuestions) {
    if (nextQ.type !== 'choice') continue;
    const prevQ = prevById.get(nextQ.id);
    if (!prevQ || prevQ.type !== 'choice') continue;

    const existingQMap = renameMap.get(nextQ.id);
    if (prevQ.options.length === nextQ.options.length) {
      for (let idx = 0; idx < prevQ.options.length; idx++) {
        const oldOpt = prevQ.options[idx];
        const newOpt = nextQ.options[idx];
        if (
          oldOpt !== newOpt &&
          !nextQ.options.includes(oldOpt) &&
          !prevQ.options.includes(newOpt) &&
          !existingQMap?.has(oldOpt)
        ) {
          addRename(nextQ.id, oldOpt, newOpt);
        }
      }
    } else {
      const removedOpts = prevQ.options.filter(
        (opt) => !nextQ.options.includes(opt) && !existingQMap?.has(opt)
      );
      const mappedTargets = new Set(existingQMap ? Array.from(existingQMap.values()) : []);
      const addedOpts = nextQ.options.filter(
        (opt) => !prevQ.options.includes(opt) && !mappedTargets.has(opt)
      );
      if (removedOpts.length === 1 && addedOpts.length === 1) {
        addRename(nextQ.id, removedOpts[0], addedOpts[0]);
      }
    }
  }

  return renameMap;
}

export class SubEventAdminService extends BaseService<SubEventDTO> {
  static ENTITY_KEY = 'sub-events';

  protected override reorderColumn = null;

  constructor() {
    super(new BaseRepository<SubEventDTO>('subEvent'), 'SubEvent', {
      createSchema: SubEventInputSchema,
      updateSchema: SubEventUpdateInputSchema,
    });
  }

  private validateFields(data: Record<string, unknown>, isPartial: boolean = false): void {
    if (!isPartial || data.title !== undefined) {
      if (!data.title || typeof data.title !== 'string' || data.title.trim() === '') {
        throw new Error('Validation Error: Title is required.');
      }
    }

    if (data.attireRules !== undefined && data.attireRules !== null) {
      if (typeof data.attireRules !== 'string') {
        throw new Error('Validation Error: Dress code / attire must be a string.');
      }
      if (data.attireRules.trim().length > 300) {
        throw new Error('Validation Error: Dress code / attire cannot exceed 300 characters.');
      }
    }

    const rawStart = typeof data.startTime === 'string' ? data.startTime.trim() : data.startTime;
    const rawEnd = typeof data.endTime === 'string' ? data.endTime.trim() : data.endTime;

    const start =
      rawStart instanceof Date
        ? rawStart
        : typeof rawStart === 'string' && rawStart
          ? new Date(rawStart)
          : null;
    const end =
      rawEnd instanceof Date
        ? rawEnd
        : typeof rawEnd === 'string' && rawEnd
          ? new Date(rawEnd)
          : null;

    if (start && Number.isNaN(start.getTime())) {
      throw new Error('Validation Error: Invalid start time.');
    }
    if (end && Number.isNaN(end.getTime())) {
      throw new Error('Validation Error: Invalid end time.');
    }
    if (end && !start) {
      throw new Error('Validation Error: Start time is required when an end time is provided.');
    }
    if (start && end && isEndTimeBeforeStartTime(start, end)) {
      throw new Error('Validation Error: End time cannot precede start time.');
    }

    if (data.mealOptions !== undefined) {
      const mealResult = MealOptionsListSchema.safeParse(data.mealOptions);
      if (!mealResult.success) {
        const issueMessage = mealResult.error.issues.map((i) => i.message).join(', ');
        throw new Error(`Validation Error: Invalid meal options (${issueMessage})`);
      }
    }

    if (data.customQuestions !== undefined) {
      const questionResult = CustomRsvpQuestionsListSchema.safeParse(data.customQuestions);
      if (!questionResult.success) {
        const issueMessage = questionResult.error.issues.map((i) => i.message).join(', ');
        throw new Error(`Validation Error: Invalid custom questions (${issueMessage})`);
      }
    }
  }

  protected override async validate(
    data: Record<string, unknown>,
    client?: unknown,
    mode: 'create' | 'update' = 'create'
  ): Promise<Record<string, unknown>> {
    this.validateFields(data, mode === 'update');
    return await super.validate(data, client, mode);
  }

  override async updateBatch(
    ids: string[],
    data: Partial<SubEventDTO> & Record<string, unknown>,
    author: string = 'Admin'
  ): Promise<SubEventDTO[]> {
    const payload =
      data && typeof data === 'object' && !Array.isArray(data)
        ? { ...data }
        : data;
    if (payload && typeof payload === 'object' && 'choiceRenames' in payload) {
      delete (payload as Record<string, unknown>).choiceRenames;
    }
    return super.updateBatch(ids, payload, author);
  }

  protected async preSave(data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const finalData: Record<string, unknown> = { ...data };
    delete finalData.choiceRenames;
    if (typeof finalData.title === 'string') {
      finalData.title = finalData.title.trim();
    }
    if (typeof finalData.attireRules === 'string') {
      finalData.attireRules = finalData.attireRules.trim();
    }
    if (finalData.startTime === '' || finalData.startTime === null) {
      finalData.startTime = null;
    } else if (finalData.startTime && typeof finalData.startTime === 'string') {
      finalData.startTime = new Date(finalData.startTime);
    }
    if (finalData.endTime === '' || finalData.endTime === null) {
      finalData.endTime = null;
    } else if (finalData.endTime && typeof finalData.endTime === 'string') {
      finalData.endTime = new Date(finalData.endTime);
    }
    if (finalData.mealOptions !== undefined) {
      finalData.mealOptions = normalizeMealOptions(finalData.mealOptions);
    }
    if (finalData.customQuestions !== undefined) {
      finalData.customQuestions = normalizeCustomQuestions(finalData.customQuestions);
    }
    return finalData;
  }

  async update(
    id: string,
    data: Partial<SubEventDTO> & Record<string, unknown>,
    author: string = 'Admin'
  ): Promise<SubEventDTO> {
    return this.repo.transaction(async (txRepo) => {
      const rawData = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
      const needsExisting =
        (rawData.startTime === undefined && rawData.endTime !== undefined) ||
        (rawData.startTime !== undefined && rawData.endTime === undefined) ||
        rawData.title !== undefined ||
        rawData.mealOptions !== undefined ||
        rawData.customQuestions !== undefined ||
        rawData.choiceRenames !== undefined;

      const existing =
        needsExisting && typeof txRepo.findUnique === 'function'
          ? await txRepo.findUnique(id)
          : null;

      let validationInput: Record<string, unknown> = rawData;
      if (
        existing &&
        ((rawData.startTime === undefined && rawData.endTime !== undefined) ||
          (rawData.startTime !== undefined && rawData.endTime === undefined))
      ) {
        validationInput = {
          ...rawData,
          startTime: rawData.startTime !== undefined ? rawData.startTime : existing.startTime,
          endTime: rawData.endTime !== undefined ? rawData.endTime : existing.endTime,
        };
      }

      this.validateFields(validationInput, true);
      const validated = (await super.validate(data, txRepo.client, 'update')) as Record<
        string,
        unknown
      >;
      const processedData = await this.preSave(validated);

      const previousMealOptions = existing ? normalizeMealOptions(existing.mealOptions) : [];
      const nextMealOptions =
        processedData.mealOptions !== undefined
          ? (processedData.mealOptions as MealOptionDTO[])
          : previousMealOptions;
      const previousQuestions = existing ? normalizeCustomQuestions(existing.customQuestions) : [];
      const nextQuestions =
        processedData.customQuestions !== undefined
          ? (processedData.customQuestions as CustomRsvpQuestionDTO[])
          : previousQuestions;
      const choiceRenameMap = extractChoiceRenameMap(
        validated.choiceRenames,
        previousQuestions,
        nextQuestions
      );

      const shouldSyncProjections = existing
        ? (processedData.title !== undefined && processedData.title !== existing.title) ||
          (processedData.mealOptions !== undefined &&
            !areMealOptionsEqual(previousMealOptions, nextMealOptions)) ||
          (processedData.customQuestions !== undefined &&
            !areCustomQuestionsEqual(previousQuestions, nextQuestions)) ||
          choiceRenameMap.size > 0
        : processedData.title !== undefined ||
          processedData.mealOptions !== undefined ||
          processedData.customQuestions !== undefined ||
          choiceRenameMap.size > 0;

      const record = await txRepo.update(id, processedData);
      await this.createSnapshot(record.id, record, author, txRepo.client);

      const txClient = txRepo.client as SubEventTxClient | undefined;
      const hasRawMutationSupport =
        typeof txClient?.$executeRaw === 'function' &&
        typeof txClient?.$queryRaw === 'function';

      const validMealIdSet = new Set(nextMealOptions.map((m) => m.id));
      const hasMealRemovals =
        processedData.mealOptions !== undefined &&
        previousMealOptions.some((m) => !validMealIdSet.has(m.id));
      const nextQuestionById = new Map(nextQuestions.map((q) => [q.id, q]));
      const hasPromptOrChoiceRemovals =
        processedData.customQuestions !== undefined &&
        (previousQuestions.some((prevQ) => {
          const nextQ = nextQuestionById.get(prevQ.id);
          if (!nextQ) return true;
          if (nextQ.type === 'choice') {
            if (prevQ.type !== 'choice') return true;
            const qRenames = choiceRenameMap.get(prevQ.id);
            return prevQ.options.some(
              (opt) => !nextQ.options.includes(opt) && !qRenames?.has(opt)
            );
          }
          return false;
        }) ||
          choiceRenameMap.size > 0);
      const shouldPruneAnswers =
        processedData.customQuestions !== undefined &&
        (!areCustomQuestionsEqual(previousQuestions, nextQuestions) || choiceRenameMap.size > 0);

      if (
        shouldSyncProjections &&
        (hasRawMutationSupport || typeof txClient?.subEventRsvp?.findMany === 'function')
      ) {
        let affectedInviteIds: string[] = [];
        const nowIso = new Date().toISOString();

        if (hasRawMutationSupport && txClient?.$queryRaw && txClient?.$executeRaw) {
          const subEventRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventRsvp'));
          const subEventMemberRsvpTable = Prisma.raw(qualifyPostgresTable('SubEventMemberRsvp'));
          const invitationCodeTable = Prisma.raw(qualifyPostgresTable('InvitationCode'));
          const renameQuestionIds: string[] = [];
          const renameOldChoices: string[] = [];
          const renameNewChoices: string[] = [];

          for (const [qId, qRenames] of choiceRenameMap.entries()) {
            for (const [oldChoice, newChoice] of qRenames.entries()) {
              renameQuestionIds.push(qId);
              renameOldChoices.push(oldChoice);
              renameNewChoices.push(newChoice);
            }
          }

          if (shouldPruneAnswers || renameQuestionIds.length > 0) {
            const validQuestionIds = nextQuestions.map((q) => q.id);
            const choiceTypeQuestionIds = nextQuestions
              .filter((q) => q.type === 'choice')
              .map((q) => q.id);
            const validChoiceQIds: string[] = [];
            const validChoiceVals: string[] = [];
            for (const q of nextQuestions) {
              if (q.type !== 'choice') continue;
              for (const opt of q.options) {
                validChoiceQIds.push(q.id);
                validChoiceVals.push(opt);
              }
            }

            const rows = await txClient.$queryRaw<Array<{ invitationCodeId: string | null }>>(
              Prisma.sql`
                WITH rename_rules AS (
                  SELECT *
                  FROM UNNEST(
                    ${renameQuestionIds}::text[],
                    ${renameOldChoices}::text[],
                    ${renameNewChoices}::text[]
                  ) AS r("questionId", "oldChoice", "newChoice")
                ),
                valid_choices AS (
                  SELECT *
                  FROM UNNEST(
                    ${validChoiceQIds}::text[],
                    ${validChoiceVals}::text[]
                  ) AS vc("questionId", "choice")
                ),
                event_rsvps AS (
                  SELECT "id", "invitationCodeId", "customAnswers"
                  FROM ${subEventRsvpTable}
                  WHERE "subEventId" = ${id}
                ),
                evaluated AS (
                  SELECT
                    er."id",
                    kv.trimmed_key,
                    COALESCE(rr."newChoice", kv.trimmed_val) AS resolved_val,
                    (rr."newChoice" IS NOT NULL) AS was_renamed,
                    (
                      kv.trimmed_key = ANY(${validQuestionIds}::text[])
                      AND (
                        NOT (kv.trimmed_key = ANY(${choiceTypeQuestionIds}::text[]))
                        OR EXISTS (
                          SELECT 1
                          FROM valid_choices vc
                          WHERE vc."questionId" = kv.trimmed_key
                            AND vc."choice" = COALESCE(rr."newChoice", kv.trimmed_val)
                        )
                      )
                    ) AS is_valid
                  FROM event_rsvps er
                  CROSS JOIN LATERAL (
                    SELECT
                      regexp_replace(e.key, '^[[:space:]]+|[[:space:]]+$', '', 'g') AS trimmed_key,
                      regexp_replace(e.value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g') AS trimmed_val
                    FROM jsonb_each(
                      CASE
                        WHEN jsonb_typeof(er."customAnswers") = 'object' THEN er."customAnswers"
                        ELSE '{}'::jsonb
                      END
                    ) AS e(key, value)
                    WHERE jsonb_typeof(e.value) = 'string'
                      AND regexp_replace(e.key, '^[[:space:]]+|[[:space:]]+$', '', 'g') <> ''
                      AND regexp_replace(e.value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g') <> ''
                  ) AS kv
                  LEFT JOIN rename_rules rr
                    ON rr."questionId" = kv.trimmed_key
                   AND rr."oldChoice" = kv.trimmed_val
                ),
                recomputed AS (
                  SELECT
                    ev."id",
                    COALESCE(
                      jsonb_object_agg(ev.trimmed_key, ev.resolved_val) FILTER (WHERE ev.is_valid),
                      '{}'::jsonb
                    ) AS "nextAnswers",
                    BOOL_OR(ev.was_renamed OR NOT ev.is_valid) AS "mutated"
                  FROM evaluated ev
                  GROUP BY ev."id"
                ),
                applied AS (
                  UPDATE ${subEventRsvpTable} AS sr
                  SET
                    "customAnswers" = rec."nextAnswers",
                    "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                  FROM recomputed rec
                  WHERE sr."id" = rec."id"
                    AND rec."mutated" = TRUE
                  RETURNING sr."id"
                )
                SELECT DISTINCT er."invitationCodeId"
                FROM event_rsvps er
                WHERE er."invitationCodeId" IS NOT NULL
                  AND er."invitationCodeId" <> ''
              `
            );
            affectedInviteIds = (Array.isArray(rows) ? rows : [])
              .map((r) => r.invitationCodeId)
              .filter((val): val is string => typeof val === 'string' && Boolean(val));
          } else {
            const rows = await txClient.$queryRaw<Array<{ invitationCodeId: string | null }>>(
              Prisma.sql`
                SELECT DISTINCT "invitationCodeId"
                FROM ${subEventRsvpTable}
                WHERE "subEventId" = ${id}
                  AND "invitationCodeId" IS NOT NULL
                  AND "invitationCodeId" <> ''
              `
            );
            affectedInviteIds = (Array.isArray(rows) ? rows : [])
              .map((r) => r.invitationCodeId)
              .filter((val): val is string => typeof val === 'string' && Boolean(val));
          }

          if (hasMealRemovals) {
            const validMealIdsArray = nextMealOptions.map((m) => m.id);
            if (validMealIdsArray.length === 0) {
              await txClient.$executeRaw(Prisma.sql`
                UPDATE ${subEventRsvpTable}
                SET
                  "mealSelections" = '[]'::jsonb,
                  "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                WHERE "subEventId" = ${id}
                  AND jsonb_typeof("mealSelections") = 'array'
                  AND jsonb_array_length("mealSelections") > 0
              `);
              await txClient.$executeRaw(Prisma.sql`
                UPDATE ${subEventMemberRsvpTable}
                SET
                  "mealOptionId" = NULL,
                  "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                WHERE "subEventRsvpId" IN (
                  SELECT "id" FROM ${subEventRsvpTable} WHERE "subEventId" = ${id}
                )
                  AND "mealOptionId" IS NOT NULL
              `);
            } else {
              await txClient.$executeRaw(Prisma.sql`
                WITH event_rsvps AS (
                  SELECT "id", "mealSelections"
                  FROM ${subEventRsvpTable}
                  WHERE "subEventId" = ${id}
                    AND jsonb_typeof("mealSelections") = 'array'
                    AND jsonb_array_length("mealSelections") > 0
                ),
                recomputed_meals AS (
                  SELECT
                    er."id",
                    COALESCE(
                      jsonb_agg(elem.val ORDER BY elem.ord)
                        FILTER (WHERE elem.val = ANY(${validMealIdsArray}::text[])),
                      '[]'::jsonb
                    ) AS "nextMeals",
                    BOOL_OR(elem.val <> '' AND NOT (elem.val = ANY(${validMealIdsArray}::text[]))) AS "mutated"
                  FROM event_rsvps er
                  CROSS JOIN LATERAL jsonb_array_elements_text(er."mealSelections")
                    WITH ORDINALITY AS elem(val, ord)
                  GROUP BY er."id"
                )
                UPDATE ${subEventRsvpTable} AS sr
                SET
                  "mealSelections" = rm."nextMeals",
                  "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                FROM recomputed_meals rm
                WHERE sr."id" = rm."id"
                  AND rm."mutated" = TRUE
              `);
              await txClient.$executeRaw(Prisma.sql`
                UPDATE ${subEventMemberRsvpTable}
                SET
                  "mealOptionId" = NULL,
                  "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                WHERE "subEventRsvpId" IN (
                  SELECT "id" FROM ${subEventRsvpTable} WHERE "subEventId" = ${id}
                )
                  AND "mealOptionId" IS NOT NULL
                  AND NOT ("mealOptionId" = ANY(${validMealIdsArray}::text[]))
              `);
            }
          }

          if (hasPromptOrChoiceRemovals || hasMealRemovals) {
            const draftContainmentFilter = JSON.stringify({
              rsvpDraft: { events: { [id]: {} } },
            });
            const draftRows = await txClient.$queryRaw<
              Array<{ id: string; extraFields: unknown }>
            >(Prisma.sql`
              SELECT "id", "extraFields"
              FROM ${invitationCodeTable}
              WHERE "extraFields" @> ${draftContainmentFilter}::jsonb
                AND jsonb_typeof("extraFields") = 'object'
                AND jsonb_typeof("extraFields"->'rsvpDraft'->'events') = 'object'
                AND ("extraFields"->'rsvpDraft'->'events') ? ${id}
            `);
            if (Array.isArray(draftRows)) {
              const mutatedDraftIds: string[] = [];
              const mutatedDraftPayloads: string[] = [];
              for (const row of draftRows) {
                const prunedDraft = pruneRsvpDraftForSubEvent(
                  row.extraFields,
                  id,
                  {
                    validQuestions: nextQuestions,
                    validMealOptions: nextMealOptions,
                    choiceRenames: choiceRenameMap,
                  },
                  nowIso
                );
                if (prunedDraft.mutated) {
                  mutatedDraftIds.push(row.id);
                  mutatedDraftPayloads.push(JSON.stringify(prunedDraft.nextExtraFields));
                }
              }
              if (mutatedDraftIds.length > 0) {
                await txClient.$executeRaw(Prisma.sql`
                  UPDATE ${invitationCodeTable} AS ic
                  SET
                    "extraFields" = u."extraFields",
                    "updatedAt" = (${nowIso}::timestamptz AT TIME ZONE 'UTC')
                  FROM UNNEST(
                    ${mutatedDraftIds}::text[],
                    ${mutatedDraftPayloads}::jsonb[]
                  ) AS u("id", "extraFields")
                  WHERE ic."id" = u."id"
                `);
              }
            }
          }
        } else if (typeof txClient?.subEventRsvp?.findMany === 'function') {
          const eventRsvps = await txClient.subEventRsvp.findMany({
            where: { subEventId: id },
          });

          if (Array.isArray(eventRsvps) && eventRsvps.length > 0) {
            if (
              (shouldPruneAnswers || hasMealRemovals || choiceRenameMap.size > 0) &&
              typeof txClient.subEventRsvp.update === 'function'
            ) {
              for (const rsvp of eventRsvps) {
                const updateData: Record<string, unknown> = {};

                if (shouldPruneAnswers || choiceRenameMap.size > 0) {
                  const pruned = pruneCustomAnswersForQuestions(
                    rsvp.customAnswers,
                    nextQuestions,
                    choiceRenameMap
                  );
                  if (pruned.mutated) {
                    updateData.customAnswers = pruned.nextAnswers;
                  }
                }

                if (hasMealRemovals) {
                  const currentMeals = normalizeMealSelections(rsvp.mealSelections);
                  const nextMeals =
                    validMealIdSet.size === 0
                      ? []
                      : currentMeals.filter((mealId) => mealId && validMealIdSet.has(mealId));
                  if (
                    nextMeals.length !== currentMeals.length ||
                    nextMeals.some((m, idx) => m !== currentMeals[idx])
                  ) {
                    updateData.mealSelections = nextMeals;
                  }
                }

                if (Object.keys(updateData).length > 0) {
                  await txClient.subEventRsvp.update({
                    where: { id: rsvp.id },
                    data: updateData,
                  });
                }
              }
            }

            if (
              hasMealRemovals &&
              typeof txClient.subEventMemberRsvp?.updateMany === 'function'
            ) {
              const rsvpIds = eventRsvps.map((r) => r.id).filter(Boolean);
              if (rsvpIds.length > 0) {
                await txClient.subEventMemberRsvp.updateMany({
                  where: {
                    subEventRsvpId: { in: rsvpIds },
                    mealOptionId:
                      validMealIdSet.size === 0
                        ? { not: null }
                        : { notIn: Array.from(validMealIdSet), not: null },
                  },
                  data: { mealOptionId: null },
                });
              }
            }

            affectedInviteIds = Array.from(
              new Set(
                eventRsvps
                  .map((r: { invitationCodeId?: string }) => r.invitationCodeId)
                  .filter((val): val is string => typeof val === 'string' && Boolean(val))
              )
            );
          }

          if (
            (hasPromptOrChoiceRemovals || hasMealRemovals) &&
            typeof txClient.invitationCode?.findMany === 'function' &&
            typeof txClient.invitationCode?.update === 'function'
          ) {
            const updateInvitationCode = txClient.invitationCode.update;
            const invites = await txClient.invitationCode.findMany({
              select: { id: true, extraFields: true },
            });
            if (Array.isArray(invites)) {
              const mutatedDraftUpdates: Array<{
                id: string;
                nextExtraFields: Record<string, unknown>;
              }> = [];
              for (const inv of invites) {
                const prunedDraft = pruneRsvpDraftForSubEvent(
                  inv.extraFields,
                  id,
                  {
                    validQuestions: nextQuestions,
                    validMealOptions: nextMealOptions,
                    choiceRenames: choiceRenameMap,
                  },
                  nowIso
                );
                if (prunedDraft.mutated) {
                  mutatedDraftUpdates.push({
                    id: inv.id,
                    nextExtraFields: prunedDraft.nextExtraFields,
                  });
                }
              }
              for (let i = 0; i < mutatedDraftUpdates.length; i += DRAFT_UPDATE_BATCH_SIZE) {
                const batch = mutatedDraftUpdates.slice(i, i + DRAFT_UPDATE_BATCH_SIZE);
                await Promise.all(
                  batch.map((entry) =>
                    updateInvitationCode({
                      where: { id: entry.id },
                      data: { extraFields: entry.nextExtraFields },
                    })
                  )
                );
              }
            }
          }
        }

        if (affectedInviteIds.length > 0) {
          const syncService = new SubEventService(txRepo.client);
          await syncService.resyncInvitationCodesByIds(affectedInviteIds, author);
        }
      }

      return record;
    });
  }

  async delete(id: string, author: string = 'Admin'): Promise<SubEventDTO> {
    if (typeof this.repo.client?.subEventRsvp?.findMany !== 'function') {
      return super.delete(id, author);
    }

    return this.repo.transaction(async (txRepo) => {
      const existingRsvps = await txRepo.client.subEventRsvp.findMany({
        where: { subEventId: id },
        select: { invitationCodeId: true },
      });
      const affectedInviteIds = Array.from(
        new Set(
          (Array.isArray(existingRsvps) ? existingRsvps : [])
            .map((r: { invitationCodeId?: string }) => r.invitationCodeId)
            .filter((val): val is string => typeof val === 'string' && Boolean(val))
        )
      );

      if (affectedInviteIds.length > 0 && typeof txRepo.client?.subEventRsvp?.deleteMany === 'function') {
        await txRepo.client.subEventRsvp.deleteMany({
          where: { subEventId: id },
        });
      }

      const record = await txRepo.delete(id, author);

      if (affectedInviteIds.length > 0) {
        const syncService = new SubEventService(txRepo.client);
        await syncService.resyncInvitationCodesByIds(affectedInviteIds, author);
      }

      return record;
    });
  }
}
