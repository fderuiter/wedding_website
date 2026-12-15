import { Prisma } from '@prisma/client';
import { qualifyPostgresTable } from '@/lib/postgres-url.js';
import type { BroadcastChannel, BroadcastTargetFilters } from './types';

const ADDRESS_COLLECTION_TAG = 'address-collection';

const STANDARD_DIETARY_TAGS = [
  'gluten-free',
  'gf',
  'vegetarian',
  'vegan',
  'dairy-free',
  'df',
  'nut-free',
] as const;

const DIETARY_PATTERNS = {
  kids: '\\y(kid|kids|child|children)\\y',
  glutenFree: '\\y(gf|gluten[- ]free|gluten)\\y',
  vegan: '\\y(vegan)\\y',
  vegetarian: '\\y(vegetarian|veg)\\y',
  dairyFree: '\\y(df|dairy[- ]free|dairy|lactose)\\y',
  nutFree: '\\y(nut[- ]free|nut|nuts|peanut|allergy|allergies)\\y',
} as const;

export interface BroadcastAudienceSqlOptions {
  filters?: BroadcastTargetFilters;
  excludeSampleGuests: boolean;
  isPublicSubEvent: boolean;
  hasHouseholdMembers: boolean;
}

export interface BroadcastPreviewAggregateSqlOptions extends BroadcastAudienceSqlOptions {
  channel: BroadcastChannel;
  needSampleGuest: boolean;
}

interface BroadcastSqlTables {
  invitationCode: Prisma.Sql;
  householdMember: Prisma.Sql;
  subEventAccess: Prisma.Sql;
  subEventRsvp: Prisma.Sql;
}

function getBroadcastSqlTables(): BroadcastSqlTables {
  return {
    invitationCode: Prisma.raw(qualifyPostgresTable('InvitationCode')),
    householdMember: Prisma.raw(qualifyPostgresTable('HouseholdMember')),
    subEventAccess: Prisma.raw(qualifyPostgresTable('SubEventAccess')),
    subEventRsvp: Prisma.raw(qualifyPostgresTable('SubEventRsvp')),
  };
}

function hasAddressCollectionFilterTag(tags?: string[]): boolean {
  if (!Array.isArray(tags) || tags.length === 0) {
    return false;
  }
  return tags.some(
    (tag) => typeof tag === 'string' && tag.trim().toLowerCase() === ADDRESS_COLLECTION_TAG
  );
}

/**
 * Trims ASCII whitespace characters matching JS String.prototype.trim() for common
 * spaces, tabs, and line breaks.
 */
function sqlTrimmed(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`BTRIM(COALESCE(${expr}, ''), E' \t\r\n')`;
}

function sqlNonEmptyTrimmed(expr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`${sqlTrimmed(expr)} <> ''`;
}

function sqlExtraObjectExpr(): Prisma.Sql {
  return Prisma.sql`(CASE WHEN jsonb_typeof(ic."extraFields") = 'object' THEN ic."extraFields" ELSE '{}'::jsonb END)`;
}

function sqlDietaryExtraSourceExpr(): Prisma.Sql {
  const baseExtra = sqlExtraObjectExpr();
  return Prisma.sql`(CASE WHEN jsonb_typeof(${baseExtra} -> 'extraFields') = 'object' THEN ${baseExtra} -> 'extraFields' ELSE ${baseExtra} END)`;
}

function sqlAdultMemberRoleFilter(): Prisma.Sql {
  return Prisma.sql`UPPER(BTRIM(COALESCE(hm."role", 'PRIMARY'), E' \t\r\n')) <> 'CHILD'`;
}

/**
 * Compiles `getAttendanceStatus` precedence and fallback rules into a PostgreSQL predicate.
 */
function buildAttendanceStatusPredicateSql(
  targetStatus: 'attending' | 'declined' | 'pending'
): Prisma.Sql {
  const extra = sqlExtraObjectExpr();
  const rawAttendanceVal = Prisma.sql`COALESCE(
    NULLIF(${extra} -> 'attendanceStatus', 'null'::jsonb),
    NULLIF(${extra} -> 'rsvpStatus', 'null'::jsonb),
    NULLIF(${extra} -> 'attendance', 'null'::jsonb),
    NULLIF(${extra} -> 'rsvp', 'null'::jsonb),
    NULLIF(${extra} -> 'attending', 'null'::jsonb),
    NULLIF(${extra} -> 'status', 'null'::jsonb)
  )`;

  return Prisma.sql`(
    CASE
      WHEN jsonb_typeof(${rawAttendanceVal}) = 'boolean' THEN
        CASE WHEN ${rawAttendanceVal} = 'true'::jsonb THEN 'attending' ELSE 'declined' END
      WHEN jsonb_typeof(${rawAttendanceVal}) = 'string'
        AND LOWER(BTRIM(${rawAttendanceVal} #>> '{}', E' \t\r\n')) IN ('attending', 'accepted', 'yes', 'confirmed', 'true')
        THEN 'attending'
      WHEN jsonb_typeof(${rawAttendanceVal}) = 'string'
        AND LOWER(BTRIM(${rawAttendanceVal} #>> '{}', E' \t\r\n')) IN ('declined', 'no', 'rejected', 'false')
        THEN 'declined'
      WHEN jsonb_typeof(${rawAttendanceVal}) = 'string'
        AND LOWER(BTRIM(${rawAttendanceVal} #>> '{}', E' \t\r\n')) = 'pending'
        THEN 'pending'
      WHEN ic."used" IS TRUE THEN 'attending'
      ELSE 'pending'
    END
  ) = ${targetStatus}`;
}

/**
 * Compiles `isAddressComplete` into a PostgreSQL predicate.
 */
function buildAddressStatusPredicateSql(status: 'complete' | 'missing'): Prisma.Sql {
  const completeExpr = Prisma.sql`(
    ${sqlNonEmptyTrimmed(Prisma.sql`ic."addressLine1"`)}
    AND ${sqlNonEmptyTrimmed(Prisma.sql`ic."city"`)}
    AND ${sqlNonEmptyTrimmed(Prisma.sql`ic."state"`)}
    AND ${sqlNonEmptyTrimmed(Prisma.sql`ic."zipCode"`)}
  )`;

  return status === 'complete' ? completeExpr : Prisma.sql`NOT ${completeExpr}`;
}

/**
 * Extracts normalized lowercase dietary tags from `extraFields` matching `extractDietaryTags`.
 */
function buildExtractedDietaryTagsSubquerySql(): Prisma.Sql {
  const dietarySource = sqlDietaryExtraSourceExpr();
  return Prisma.sql`(
    SELECT LOWER(BTRIM(elem #>> '{}', E' \t\r\n')) AS tag
    FROM jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(${dietarySource} -> 'dietaryTags') = 'array'
          THEN ${dietarySource} -> 'dietaryTags'
        ELSE '[]'::jsonb
      END
    ) AS elem
    WHERE jsonb_typeof(elem) = 'string'
      AND BTRIM(elem #>> '{}', E' \t\r\n') <> ''
    UNION ALL
    SELECT LOWER(BTRIM(tag_elem #>> '{}', E' \t\r\n')) AS tag
    FROM jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(${dietarySource} -> 'mealSelections') = 'array'
          THEN ${dietarySource} -> 'mealSelections'
        ELSE '[]'::jsonb
      END
    ) AS entry
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(entry) = 'object' AND jsonb_typeof(entry -> 'dietaryTags') = 'array'
          THEN entry -> 'dietaryTags'
        ELSE '[]'::jsonb
      END
    ) AS tag_elem
    WHERE jsonb_typeof(tag_elem) = 'string'
      AND BTRIM(tag_elem #>> '{}', E' \t\r\n') <> ''
    UNION ALL
    SELECT LOWER(BTRIM(sel_tag #>> '{}', E' \t\r\n')) AS tag
    FROM jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(${dietarySource} -> 'mealSelections') = 'array'
          THEN ${dietarySource} -> 'mealSelections'
        ELSE '[]'::jsonb
      END
    ) AS entry
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(entry) = 'object' AND jsonb_typeof(entry -> 'selections') = 'array'
          THEN entry -> 'selections'
        ELSE '[]'::jsonb
      END
    ) AS sel
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(sel) = 'object' AND jsonb_typeof(sel -> 'dietaryTags') = 'array'
          THEN sel -> 'dietaryTags'
        ELSE '[]'::jsonb
      END
    ) AS sel_tag
    WHERE jsonb_typeof(sel_tag) = 'string'
      AND BTRIM(sel_tag #>> '{}', E' \t\r\n') <> ''
  )`;
}

function buildDietaryNotesMatchSql(notesExpr: Prisma.Sql, normalizedCategory: string): Prisma.Sql {
  const trimmed = sqlTrimmed(notesExpr);
  const hasNotes = Prisma.sql`(${trimmed} <> '')`;
  const lower = Prisma.sql`LOWER(${trimmed})`;

  const notesGlutenFree = Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.glutenFree})`;
  const notesVegan = Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.vegan})`;
  const notesVegetarian = Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.vegetarian} AND NOT ${notesVegan})`;
  const notesDairyFree = Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.dairyFree})`;
  const notesNutFree = Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.nutFree})`;

  switch (normalizedCategory) {
    case 'kids':
      return Prisma.sql`(${hasNotes} AND ${lower} ~* ${DIETARY_PATTERNS.kids})`;
    case 'gluten-free':
      return notesGlutenFree;
    case 'vegetarian':
      return notesVegetarian;
    case 'vegan':
      return notesVegan;
    case 'dairy-free':
      return notesDairyFree;
    case 'nut-free':
      return notesNutFree;
    case 'other':
      return Prisma.sql`(
        ${hasNotes}
        AND NOT ${notesGlutenFree}
        AND NOT ${notesVegan}
        AND NOT ${notesVegetarian}
        AND NOT ${notesDairyFree}
        AND NOT ${notesNutFree}
      )`;
    case 'has_restriction':
    default:
      return hasNotes;
  }
}

function buildDietaryTagsMatchSql(normalizedCategory: string): Prisma.Sql {
  const tagsSubquery = buildExtractedDietaryTagsSubquerySql();

  switch (normalizedCategory) {
    case 'kids':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag = 'kids')`;
    case 'gluten-free':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag IN ('gluten-free', 'gf'))`;
    case 'vegetarian':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag = 'vegetarian')`;
    case 'vegan':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag = 'vegan')`;
    case 'dairy-free':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag IN ('dairy-free', 'df'))`;
    case 'nut-free':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag = 'nut-free')`;
    case 'other':
      return Prisma.sql`EXISTS (
        SELECT 1
        FROM ${tagsSubquery} AS dt
        WHERE dt.tag <> 'kids'
          AND dt.tag <> ALL(${[...STANDARD_DIETARY_TAGS]}::text[])
      )`;
    case 'has_restriction':
      return Prisma.sql`EXISTS (SELECT 1 FROM ${tagsSubquery} AS dt WHERE dt.tag <> 'kids')`;
    default:
      return Prisma.sql`EXISTS (
        SELECT 1
        FROM ${tagsSubquery} AS dt
        WHERE dt.tag <> 'kids'
          AND dt.tag = ${normalizedCategory}
      )`;
  }
}

/**
 * Compiles `matchDietaryCategory` across primary `dietaryNotes`, structured `extraFields`
 * tags, and relational `HouseholdMember.dietaryNotes` into a PostgreSQL predicate.
 */
function buildDietaryCategoryPredicateSql(
  rawCategory: string,
  tables: BroadcastSqlTables,
  hasHouseholdMembers: boolean
): Prisma.Sql {
  const normalizedCategory = rawCategory.trim().toLowerCase();
  const primaryNotesMatch = buildDietaryNotesMatchSql(
    Prisma.sql`ic."dietaryNotes"`,
    normalizedCategory
  );
  const structuredTagsMatch = buildDietaryTagsMatchSql(normalizedCategory);

  if (!hasHouseholdMembers) {
    return Prisma.sql`(${primaryNotesMatch} OR ${structuredTagsMatch})`;
  }

  const memberNotesMatch = buildDietaryNotesMatchSql(
    Prisma.sql`hm."dietaryNotes"`,
    normalizedCategory
  );

  return Prisma.sql`(
    ${primaryNotesMatch}
    OR ${structuredTagsMatch}
    OR EXISTS (
      SELECT 1
      FROM ${tables.householdMember} hm
      WHERE hm."invitationCodeId" = ic."id"
        AND hm."dietaryNotes" IS NOT NULL
        AND ${memberNotesMatch}
    )
  )`;
}

/**
 * Compiles `matchesNormalizedGuestSearchQuery` into a parameterized PostgreSQL predicate,
 * excluding `CHILD` household members from member search checks.
 */
function buildSearchQueryPredicateSql(
  normalizedQuery: string,
  tables: BroadcastSqlTables,
  hasHouseholdMembers: boolean
): Prisma.Sql {
  const contains = (expr: Prisma.Sql) =>
    Prisma.sql`STRPOS(LOWER(COALESCE(${expr}, '')), ${normalizedQuery}) > 0`;

  const addressConcat = Prisma.sql`CONCAT_WS(
    ' ',
    NULLIF(ic."addressLine1", ''),
    NULLIF(ic."addressLine2", ''),
    NULLIF(ic."city", ''),
    NULLIF(ic."state", ''),
    NULLIF(ic."zipCode", ''),
    NULLIF(ic."country", '')
  )`;

  const memberSearchPredicate = hasHouseholdMembers
    ? Prisma.sql`OR EXISTS (
        SELECT 1
        FROM ${tables.householdMember} hm
        WHERE hm."invitationCodeId" = ic."id"
          AND ${sqlAdultMemberRoleFilter()}
          AND (
            ${contains(Prisma.sql`hm."fullName"`)}
            OR ${contains(Prisma.sql`hm."firstName"`)}
            OR ${contains(Prisma.sql`hm."lastName"`)}
            OR ${contains(Prisma.sql`hm."email"`)}
            OR ${contains(Prisma.sql`hm."phone"`)}
          )
      )`
    : Prisma.empty;

  return Prisma.sql`(
    ${contains(Prisma.sql`ic."guestName"`)}
    OR ${contains(Prisma.sql`ic."code"`)}
    OR ${contains(Prisma.sql`ic."email"`)}
    OR ${contains(Prisma.sql`ic."plusOneFirstName"`)}
    OR ${contains(Prisma.sql`ic."plusOneLastName"`)}
    OR ${contains(addressConcat)}
    OR ${contains(Prisma.sql`ic."dietaryNotes"`)}
    OR ${contains(Prisma.sql`ic."householdName"`)}
    OR ${contains(Prisma.sql`ic."partyGroup"`)}
    OR EXISTS (
      SELECT 1
      FROM unnest(COALESCE(ic."partyTags", ARRAY[]::text[])) AS tag
      WHERE STRPOS(LOWER(tag), ${normalizedQuery}) > 0
    )
    ${memberSearchPredicate}
  )`;
}

/**
 * Compiles `hasBroadcastChannelContact` for EMAIL or SMS into a PostgreSQL predicate,
 * excluding `CHILD` household members from contact resolution.
 */
function buildBroadcastChannelContactSql(
  channel: BroadcastChannel,
  tables: BroadcastSqlTables,
  hasHouseholdMembers: boolean
): Prisma.Sql {
  if (channel === 'EMAIL') {
    const memberEmailSql = hasHouseholdMembers
      ? Prisma.sql`OR EXISTS (
          SELECT 1
          FROM ${tables.householdMember} hm
          WHERE hm."invitationCodeId" = ic."id"
            AND ${sqlAdultMemberRoleFilter()}
            AND ${sqlNonEmptyTrimmed(Prisma.sql`hm."email"`)}
        )`
      : Prisma.empty;

    return Prisma.sql`(
      ${sqlNonEmptyTrimmed(Prisma.sql`ic."email"`)}
      ${memberEmailSql}
    )`;
  }

  const extra = sqlExtraObjectExpr();
  const extraPhoneKeyHasValue = (key: string) => {
    const val = Prisma.sql`(${extra} -> ${key})`;
    return Prisma.sql`COALESCE(
      (jsonb_typeof(${val}) = 'string' AND BTRIM(${val} #>> '{}', E' \t\r\n') <> '')
      OR jsonb_typeof(${val}) = 'number',
      false
    )`;
  };

  const memberPhoneSql = hasHouseholdMembers
    ? Prisma.sql`OR EXISTS (
        SELECT 1
        FROM ${tables.householdMember} hm
        WHERE hm."invitationCodeId" = ic."id"
          AND ${sqlAdultMemberRoleFilter()}
          AND ${sqlNonEmptyTrimmed(Prisma.sql`hm."phone"`)}
      )`
    : Prisma.empty;

  return Prisma.sql`COALESCE(
    ${extraPhoneKeyHasValue('phone')}
    OR ${extraPhoneKeyHasValue('mobile')}
    OR ${extraPhoneKeyHasValue('phoneNumber')}
    OR ${extraPhoneKeyHasValue('Phone Number')}
    ${memberPhoneSql},
    false
  )`;
}

/**
 * Compiles every `BroadcastTargetFilters` field, `isSample` exclusion, and `address-collection`
 * tag exclusion into a parameterized PostgreSQL WHERE expression for `InvitationCode ic`.
 */
function buildBroadcastAudienceWhereSql(
  options: BroadcastAudienceSqlOptions,
  tables: BroadcastSqlTables
): Prisma.Sql {
  const { filters, excludeSampleGuests, isPublicSubEvent, hasHouseholdMembers } = options;
  const conditions: Prisma.Sql[] = [];

  if (excludeSampleGuests) {
    conditions.push(Prisma.sql`ic."isSample" = false`);
  }

  const hasSelectedIds = Boolean(filters?.selectedIds && filters.selectedIds.length > 0);
  const explicitlyIncludesAddressCollection = hasAddressCollectionFilterTag(filters?.partyTags);

  if (!hasSelectedIds && !explicitlyIncludesAddressCollection) {
    conditions.push(Prisma.sql`NOT EXISTS (
      SELECT 1
      FROM unnest(COALESCE(ic."partyTags", ARRAY[]::text[])) AS tag
      WHERE LOWER(BTRIM(tag, E' \t\r\n')) = ${ADDRESS_COLLECTION_TAG}
    )`);
  }

  if (filters) {
    if (hasSelectedIds && filters.selectedIds) {
      conditions.push(Prisma.sql`ic."id" = ANY(${filters.selectedIds}::text[])`);
    } else {
      if (filters.partyTags && filters.partyTags.length > 0) {
        conditions.push(
          Prisma.sql`COALESCE(ic."partyTags", ARRAY[]::text[]) && ${filters.partyTags}::text[]`
        );
      }

      if (filters.householdName && filters.householdName.trim()) {
        const targetHouseholdLower = filters.householdName.trim().toLowerCase();
        conditions.push(
          Prisma.sql`STRPOS(LOWER(COALESCE(ic."householdName", '')), ${targetHouseholdLower}) > 0`
        );
      }

      if (filters.status === 'redeemed') {
        conditions.push(Prisma.sql`ic."used" = true`);
      } else if (filters.status === 'unused') {
        conditions.push(Prisma.sql`ic."used" = false`);
      }

      if (filters.partyGroup && filters.partyGroup !== 'all') {
        conditions.push(Prisma.sql`COALESCE(ic."partyGroup", '') = ${filters.partyGroup}`);
      }

      const rawAddressStatus = filters.addressStatus ?? filters.addressFilter;
      if (rawAddressStatus === 'complete' || rawAddressStatus === 'missing') {
        conditions.push(buildAddressStatusPredicateSql(rawAddressStatus));
      }

      const rawDietary = filters.dietaryCategory ?? filters.dietaryFilter;
      if (rawDietary && rawDietary !== 'all') {
        conditions.push(
          buildDietaryCategoryPredicateSql(rawDietary, tables, hasHouseholdMembers)
        );
      }

      if (filters.searchQuery && filters.searchQuery.trim()) {
        const normalizedQuery = filters.searchQuery.trim().toLowerCase();
        conditions.push(
          buildSearchQueryPredicateSql(normalizedQuery, tables, hasHouseholdMembers)
        );
      }

      if (filters.subEventId) {
        const subEventId = filters.subEventId;
        const rsvpStatus = filters.subEventRsvpStatus || 'all';

        if (!isPublicSubEvent) {
          conditions.push(Prisma.sql`EXISTS (
            SELECT 1
            FROM ${tables.subEventAccess} sea
            WHERE sea."invitationCodeId" = ic."id"
              AND sea."subEventId" = ${subEventId}
          )`);
        }

        if (rsvpStatus === 'pending') {
          conditions.push(Prisma.sql`(
            NOT EXISTS (
              SELECT 1
              FROM ${tables.subEventRsvp} ser
              WHERE ser."invitationCodeId" = ic."id"
                AND ser."subEventId" = ${subEventId}
            )
            OR EXISTS (
              SELECT 1
              FROM ${tables.subEventRsvp} ser
              WHERE ser."invitationCodeId" = ic."id"
                AND ser."subEventId" = ${subEventId}
                AND ser."status" = 'pending'
            )
          )`);
        } else if (rsvpStatus !== 'all') {
          conditions.push(Prisma.sql`EXISTS (
            SELECT 1
            FROM ${tables.subEventRsvp} ser
            WHERE ser."invitationCodeId" = ic."id"
              AND ser."subEventId" = ${subEventId}
              AND ser."status" = ${rsvpStatus}
          )`);
        }
      }
    }

    if (filters.attendanceStatus && filters.attendanceStatus !== 'all') {
      conditions.push(buildAttendanceStatusPredicateSql(filters.attendanceStatus));
    }
  }

  if (conditions.length === 0) {
    return Prisma.sql`TRUE`;
  }

  return Prisma.join(conditions, ' AND ');
}

/**
 * Builds a single parameterized PostgreSQL COUNT query for target broadcast recipients.
 */
export function buildBroadcastAudienceCountQuery(
  options: BroadcastAudienceSqlOptions
): Prisma.Sql {
  const tables = getBroadcastSqlTables();
  const whereSql = buildBroadcastAudienceWhereSql(options, tables);

  return Prisma.sql`
    SELECT COUNT(*)::int AS "count"
    FROM ${tables.invitationCode} ic
    WHERE ${whereSql}
  `;
}

/**
 * Builds a single parameterized PostgreSQL aggregate query returning matched count,
 * channel-specific missing-contact count (EMAIL or SMS), and an optional sample guest ID.
 */
export function buildBroadcastPreviewAggregateQuery(
  options: BroadcastPreviewAggregateSqlOptions
): Prisma.Sql {
  const tables = getBroadcastSqlTables();
  const whereSql = buildBroadcastAudienceWhereSql(options, tables);
  const hasContactSql = buildBroadcastChannelContactSql(
    options.channel,
    tables,
    options.hasHouseholdMembers
  );
  const sampleGuestIdSelect = options.needSampleGuest
    ? Prisma.sql`MIN(ic."id") AS "sampleGuestId"`
    : Prisma.sql`NULL::text AS "sampleGuestId"`;

  return Prisma.sql`
    SELECT
      COUNT(*)::int AS "matchedCount",
      COUNT(*) FILTER (WHERE NOT ${hasContactSql})::int AS "missingContactCount",
      ${sampleGuestIdSelect}
    FROM ${tables.invitationCode} ic
    WHERE ${whereSql}
  `;
}
