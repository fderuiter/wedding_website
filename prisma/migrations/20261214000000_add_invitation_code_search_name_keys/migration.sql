-- Add normalized guest search keys column with empty-array default (N-1 safe)
ALTER TABLE "InvitationCode"
  ADD COLUMN IF NOT EXISTS "searchNameKeys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Idempotently backfill searchNameKeys for existing InvitationCode rows using pure SQL (zero extensions)
WITH
raw_sources AS (
  -- 1. Primary guestName
  SELECT ic."id" AS invitation_id, ic."guestName" AS raw_name
  FROM "InvitationCode" ic
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND ic."guestName" IS NOT NULL
    AND btrim(ic."guestName") <> ''

  UNION ALL

  -- 2. Couple split parts (left & right) when guestName splits into exactly 2 parts on &, and, or +
  SELECT
    ic."id" AS invitation_id,
    part_val AS raw_name
  FROM "InvitationCode" ic
  CROSS JOIN LATERAL (
    SELECT regexp_split_to_array(btrim(ic."guestName"), '\s+(?:&|and|\+)\s+', 'i') AS parts
  ) sp
  CROSS JOIN LATERAL unnest(sp.parts) AS part_val
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND array_length(sp.parts, 1) = 2
    AND btrim(part_val) <> ''

  UNION ALL

  -- 3. Plus-one combined name
  SELECT
    ic."id" AS invitation_id,
    btrim(
      concat_ws(
        ' ',
        nullif(btrim(coalesce(ic."plusOneFirstName", '')), ''),
        nullif(btrim(coalesce(ic."plusOneLastName", '')), '')
      )
    ) AS raw_name
  FROM "InvitationCode" ic
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND (
      nullif(btrim(coalesce(ic."plusOneFirstName", '')), '') IS NOT NULL
      OR nullif(btrim(coalesce(ic."plusOneLastName", '')), '') IS NOT NULL
    )

  UNION ALL

  -- 4. Adult HouseholdMember fullName (excluding CHILD)
  SELECT
    hm."invitationCodeId" AS invitation_id,
    hm."fullName" AS raw_name
  FROM "HouseholdMember" hm
  INNER JOIN "InvitationCode" ic ON ic."id" = hm."invitationCodeId"
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND hm."role" <> 'CHILD'
    AND hm."fullName" IS NOT NULL
    AND btrim(hm."fullName") <> ''

  UNION ALL

  -- 5. Adult HouseholdMember firstName + lastName (excluding CHILD)
  SELECT
    hm."invitationCodeId" AS invitation_id,
    btrim(
      concat_ws(
        ' ',
        nullif(btrim(coalesce(hm."firstName", '')), ''),
        nullif(btrim(coalesce(hm."lastName", '')), '')
      )
    ) AS raw_name
  FROM "HouseholdMember" hm
  INNER JOIN "InvitationCode" ic ON ic."id" = hm."invitationCodeId"
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND hm."role" <> 'CHILD'
    AND (
      nullif(btrim(coalesce(hm."firstName", '')), '') IS NOT NULL
      OR nullif(btrim(coalesce(hm."lastName", '')), '') IS NOT NULL
    )
),
normalized_sources AS (
  SELECT
    rs.invitation_id,
    btrim(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            translate(
              lower(regexp_replace(btrim(rs.raw_name), E'[\u0300-\u036f]', '', 'g')),
              'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž',
              'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'
            ),
            E'[\u2010-\u2015-]+',
            ' ',
            'g'
          ),
          E'[.,''`’"]+',
          '',
          'g'
        ),
        '\s+',
        ' ',
        'g'
      )
    ) AS norm_name
  FROM raw_sources rs
),
stripped_sources AS (
  SELECT
    ns.invitation_id,
    ns.norm_name,
    (
      SELECT string_agg(tok, ' ' ORDER BY ord)
      FROM unnest(string_to_array(ns.norm_name, ' ')) WITH ORDINALITY AS t(tok, ord)
      WHERE tok <> ''
        AND tok NOT IN (
          '&', '+', 'and', 'the', 'family', 'household',
          'mr', 'mrs', 'ms', 'mx', 'miss', 'dr', 'prof', 'rev'
        )
    ) AS stripped_name
  FROM normalized_sources ns
  WHERE ns.norm_name <> ''
),
couple_shared_surnames AS (
  SELECT
    ic."id" AS invitation_id,
    left_tokens[1] || ' ' || right_tokens[array_length(right_tokens, 1)] AS shared_name
  FROM "InvitationCode" ic
  CROSS JOIN LATERAL (
    SELECT regexp_split_to_array(btrim(ic."guestName"), '\s+(?:&|and|\+)\s+', 'i') AS parts
  ) sp
  CROSS JOIN LATERAL (
    SELECT
      array_remove(
        ARRAY(
          SELECT tok
          FROM unnest(
            string_to_array(
              btrim(
                regexp_replace(
                  regexp_replace(
                    regexp_replace(
                      translate(
                        lower(regexp_replace(btrim(sp.parts[1]), E'[\u0300-\u036f]', '', 'g')),
                        'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž',
                        'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'
                      ),
                      E'[\u2010-\u2015-]+',
                      ' ',
                      'g'
                    ),
                    E'[.,''`’"]+',
                    '',
                    'g'
                  ),
                  '\s+',
                  ' ',
                  'g'
                )
              ),
              ' '
            )
          ) WITH ORDINALITY AS lt(tok, ord)
          WHERE tok <> ''
            AND tok NOT IN (
              '&', '+', 'and', 'the', 'family', 'household',
              'mr', 'mrs', 'ms', 'mx', 'miss', 'dr', 'prof', 'rev'
            )
          ORDER BY ord
        ),
        NULL
      ) AS left_tokens,
      array_remove(
        ARRAY(
          SELECT tok
          FROM unnest(
            string_to_array(
              btrim(
                regexp_replace(
                  regexp_replace(
                    regexp_replace(
                      translate(
                        lower(regexp_replace(btrim(sp.parts[2]), E'[\u0300-\u036f]', '', 'g')),
                        'àáâãäåçèéêëìíîïñòóôõöùúûüýÿāăąćĉċčďēĕėęěĝğġģĥĩīĭįĵķĺļľńņňōŏőŕŗřśŝşšţťũūŭůűųŵŷźżž',
                        'aaaaaaceeeeiiiinooooouuuuyyaaaccccdeeeeegggghiiiijklllnnnooorrrssssttuuuuuuwyzzz'
                      ),
                      E'[\u2010-\u2015-]+',
                      ' ',
                      'g'
                    ),
                    E'[.,''`’"]+',
                    '',
                    'g'
                  ),
                  '\s+',
                  ' ',
                  'g'
                )
              ),
              ' '
            )
          ) WITH ORDINALITY AS rt(tok, ord)
          WHERE tok <> ''
            AND tok NOT IN (
              '&', '+', 'and', 'the', 'family', 'household',
              'mr', 'mrs', 'ms', 'mx', 'miss', 'dr', 'prof', 'rev'
            )
          ORDER BY ord
        ),
        NULL
      ) AS right_tokens
  ) parsed_couple
  WHERE ic."searchNameKeys" = ARRAY[]::TEXT[]
    AND array_length(sp.parts, 1) = 2
    AND array_length(left_tokens, 1) = 1
    AND array_length(right_tokens, 1) >= 2
),
all_keys AS (
  SELECT invitation_id, norm_name AS search_key
  FROM stripped_sources
  WHERE norm_name <> ''

  UNION

  SELECT invitation_id, stripped_name AS search_key
  FROM stripped_sources
  WHERE stripped_name IS NOT NULL
    AND stripped_name <> ''
    AND array_length(string_to_array(stripped_name, ' '), 1) >= 2

  UNION

  SELECT invitation_id, shared_name AS search_key
  FROM couple_shared_surnames
  WHERE shared_name IS NOT NULL
    AND shared_name <> ''
),
aggregated AS (
  SELECT
    invitation_id,
    array_agg(DISTINCT search_key ORDER BY search_key) AS keys
  FROM all_keys
  GROUP BY invitation_id
)
UPDATE "InvitationCode" ic
SET "searchNameKeys" = agg.keys
FROM aggregated agg
WHERE ic."id" = agg.invitation_id
  AND ic."searchNameKeys" = ARRAY[]::TEXT[];
