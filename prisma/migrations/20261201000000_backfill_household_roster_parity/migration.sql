-- Additive N-1 Compatible Backfill: HouseholdMember <-> InvitationCode Scalar Parity
-- Ensures every InvitationCode has a canonical HouseholdMember roster whose count
-- equals 1 + plusOneAllocations, backfills missing SubEventMemberRsvp rows, and
-- synchronizes InvitationCode scalar read projections from HouseholdMember rows.

-- Pass 1: Insert PRIMARY HouseholdMember for any InvitationCode with zero members
INSERT INTO "HouseholdMember" (
    "id",
    "invitationCodeId",
    "fullName",
    "firstName",
    "lastName",
    "role",
    "email",
    "phone",
    "dietaryNotes",
    "tags",
    "displayOrder",
    "seatNumber",
    "createdAt",
    "updatedAt"
)
SELECT
    substr(src.hash_hex, 1, 8) || '-' || substr(src.hash_hex, 9, 4) || '-4' || substr(src.hash_hex, 14, 3) || '-a' || substr(src.hash_hex, 18, 3) || '-' || substr(src.hash_hex, 21, 12) AS "id",
    src."invitationCodeId",
    src."fullName",
    NULLIF(split_part(src."fullName", ' ', 1), '') AS "firstName",
    NULLIF(BTRIM(substr(src."fullName", char_length(split_part(src."fullName", ' ', 1)) + 1)), '') AS "lastName",
    'PRIMARY' AS "role",
    src."email",
    src."phone",
    src."dietaryNotes",
    src."tags",
    0 AS "displayOrder",
    src."seatNumber",
    src."createdAt",
    src."updatedAt"
FROM (
    SELECT
        ic."id" AS "invitationCodeId",
        md5('hm-parity-primary:' || ic."id") AS hash_hex,
        COALESCE(NULLIF(regexp_replace(BTRIM(ic."guestName"), '\s+', ' ', 'g'), ''), 'Primary Guest') AS "fullName",
        NULLIF(BTRIM(ic."email"), '') AS "email",
        CASE
            WHEN ic."extraFields" IS NOT NULL
                 AND jsonb_typeof(ic."extraFields") = 'object'
                 AND jsonb_typeof(ic."extraFields" -> 'phone') = 'string'
            THEN NULLIF(BTRIM(ic."extraFields" ->> 'phone'), '')
            ELSE NULL
        END AS "phone",
        NULLIF(BTRIM(ic."dietaryNotes"), '') AS "dietaryNotes",
        COALESCE(ic."partyTags", ARRAY[]::TEXT[]) AS "tags",
        ic."seatNumber",
        ic."createdAt",
        ic."updatedAt"
    FROM "InvitationCode" ic
    WHERE NOT EXISTS (
        SELECT 1
        FROM "HouseholdMember" hm
        WHERE hm."invitationCodeId" = ic."id"
    )
) src
ON CONFLICT ("id") DO NOTHING;

-- Pass 2: Normalize PRIMARY role assignment and contiguous displayOrder (0..K-1)
WITH ordered_existing AS (
    SELECT
        hm."id",
        ROW_NUMBER() OVER (
            PARTITION BY hm."invitationCodeId"
            ORDER BY
                CASE WHEN hm."role" = 'PRIMARY' THEN 0 ELSE 1 END ASC,
                hm."displayOrder" ASC,
                hm."createdAt" ASC,
                hm."id" ASC
        ) - 1 AS next_order,
        hm."role" AS current_role
    FROM "HouseholdMember" hm
)
UPDATE "HouseholdMember" hm
SET
    "role" = CASE
        WHEN oe.next_order = 0 THEN 'PRIMARY'
        WHEN oe.current_role = 'PRIMARY' THEN 'PARTNER'
        ELSE oe.current_role
    END,
    "displayOrder" = oe.next_order
FROM ordered_existing oe
WHERE hm."id" = oe."id"
  AND (
      hm."displayOrder" <> oe.next_order
      OR (oe.next_order = 0 AND hm."role" <> 'PRIMARY')
      OR (oe.next_order > 0 AND hm."role" = 'PRIMARY')
  );

-- Pass 3: Backfill missing companion HouseholdMember slots when scalar allocations exceed existing companions
WITH existing_counts AS (
    SELECT
        hm."invitationCodeId",
        GREATEST(0, COUNT(*)::int - 1) AS existing_companions
    FROM "HouseholdMember" hm
    GROUP BY hm."invitationCodeId"
),
invite_companion_bounds AS (
    SELECT
        ic."id" AS "invitationCodeId",
        ic."plusOneFirstName",
        ic."plusOneLastName",
        ic."extraFields",
        ic."plusOneSeatNumbers",
        ic."tableId",
        ic."createdAt",
        ic."updatedAt",
        COALESCE(ec.existing_companions, 0) AS existing_companions,
        GREATEST(
            COALESCE(ec.existing_companions, 0),
            COALESCE(ic."plusOneAllocations", 0),
            CASE
                WHEN NULLIF(BTRIM(COALESCE(ic."plusOneFirstName", '') || ' ' || COALESCE(ic."plusOneLastName", '')), '') IS NOT NULL
                THEN 1
                ELSE 0
            END,
            CASE
                WHEN ic."extraFields" IS NOT NULL
                     AND jsonb_typeof(ic."extraFields") = 'object'
                     AND jsonb_typeof(ic."extraFields" -> 'plusOneNames') = 'array'
                THEN jsonb_array_length(ic."extraFields" -> 'plusOneNames')
                ELSE 0
            END,
            COALESCE(cardinality(ic."plusOneSeatNumbers"), 0),
            COALESCE((
                SELECT MAX(
                    GREATEST(
                        COALESCE(r."plusOneCount", 0),
                        CASE
                            WHEN r."plusOneNames" IS NOT NULL AND jsonb_typeof(r."plusOneNames") = 'array'
                            THEN jsonb_array_length(r."plusOneNames")
                            ELSE 0
                        END,
                        CASE
                            WHEN r."status" = 'attending'
                                 AND r."mealSelections" IS NOT NULL
                                 AND jsonb_typeof(r."mealSelections") = 'array'
                            THEN GREATEST(0, jsonb_array_length(r."mealSelections") - 1)
                            ELSE 0
                        END
                    )
                )
                FROM "SubEventRsvp" r
                WHERE r."invitationCodeId" = ic."id"
            ), 0)
        ) AS target_companions
    FROM "InvitationCode" ic
    LEFT JOIN existing_counts ec ON ec."invitationCodeId" = ic."id"
),
companion_slots AS (
    SELECT
        b."invitationCodeId",
        gs.slot_idx,
        md5('hm-parity:' || b."invitationCodeId" || ':' || gs.slot_idx::text) AS hash_hex,
        COALESCE(
            CASE
                WHEN b."extraFields" IS NOT NULL
                     AND jsonb_typeof(b."extraFields") = 'object'
                     AND jsonb_typeof(b."extraFields" -> 'plusOneNames') = 'array'
                     AND jsonb_array_length(b."extraFields" -> 'plusOneNames') >= gs.slot_idx
                THEN NULLIF(regexp_replace(BTRIM(b."extraFields" -> 'plusOneNames' ->> (gs.slot_idx - 1)), '\s+', ' ', 'g'), '')
                ELSE NULL
            END,
            CASE
                WHEN gs.slot_idx = 1
                THEN NULLIF(regexp_replace(BTRIM(COALESCE(b."plusOneFirstName", '') || ' ' || COALESCE(b."plusOneLastName", '')), '\s+', ' ', 'g'), '')
                ELSE NULL
            END,
            (
                SELECT NULLIF(regexp_replace(BTRIM(r."plusOneNames" ->> (gs.slot_idx - 1)), '\s+', ' ', 'g'), '')
                FROM "SubEventRsvp" r
                WHERE r."invitationCodeId" = b."invitationCodeId"
                  AND r."plusOneNames" IS NOT NULL
                  AND jsonb_typeof(r."plusOneNames") = 'array'
                  AND jsonb_array_length(r."plusOneNames") >= gs.slot_idx
                  AND NULLIF(BTRIM(r."plusOneNames" ->> (gs.slot_idx - 1)), '') IS NOT NULL
                ORDER BY CASE WHEN r."status" = 'attending' THEN 0 ELSE 1 END, r."updatedAt" DESC
                LIMIT 1
            )
        ) AS explicit_name,
        CASE
            WHEN b."tableId" IS NOT NULL THEN b."plusOneSeatNumbers"[gs.slot_idx]
            ELSE NULL
        END AS seat_num,
        b."createdAt",
        b."updatedAt"
    FROM invite_companion_bounds b
    CROSS JOIN LATERAL generate_series(b.existing_companions + 1, b.target_companions) AS gs(slot_idx)
    WHERE b.target_companions > b.existing_companions
      AND NOT EXISTS (
          SELECT 1
          FROM "HouseholdMember" hm
          WHERE hm."invitationCodeId" = b."invitationCodeId"
            AND hm."displayOrder" = gs.slot_idx
      )
),
resolved_companions AS (
    SELECT
        cs.*,
        COALESCE(cs.explicit_name, 'Open Plus-One Slot') AS resolved_name,
        CASE
            WHEN cs.explicit_name IS NOT NULL AND cs.explicit_name ~* '\m(child|kid|kids|infant|toddler)\M'
            THEN 'CHILD'
            WHEN cs.slot_idx = 1
                 AND cs.explicit_name IS NOT NULL
                 AND cs.explicit_name !~* '^\s*(open plus[- ]?one( slot)?|unnamed plus[- ]?one|plus[- ]?one(\s*#?\s*[0-9]+)?|guest(\s*#?\s*[0-9]+)?)\s*$'
            THEN 'PARTNER'
            ELSE 'PLUS_ONE'
        END AS resolved_role
    FROM companion_slots cs
)
INSERT INTO "HouseholdMember" (
    "id",
    "invitationCodeId",
    "fullName",
    "firstName",
    "lastName",
    "role",
    "email",
    "phone",
    "dietaryNotes",
    "tags",
    "displayOrder",
    "seatNumber",
    "createdAt",
    "updatedAt"
)
SELECT
    substr(rc.hash_hex, 1, 8) || '-' || substr(rc.hash_hex, 9, 4) || '-4' || substr(rc.hash_hex, 14, 3) || '-a' || substr(rc.hash_hex, 18, 3) || '-' || substr(rc.hash_hex, 21, 12) AS "id",
    rc."invitationCodeId",
    rc.resolved_name AS "fullName",
    CASE
        WHEN rc.explicit_name IS NOT NULL
             AND rc.explicit_name !~* '^\s*(open plus[- ]?one( slot)?|unnamed plus[- ]?one|plus[- ]?one(\s*#?\s*[0-9]+)?|guest(\s*#?\s*[0-9]+)?)\s*$'
        THEN NULLIF(split_part(rc.explicit_name, ' ', 1), '')
        ELSE NULL
    END AS "firstName",
    CASE
        WHEN rc.explicit_name IS NOT NULL
             AND rc.explicit_name !~* '^\s*(open plus[- ]?one( slot)?|unnamed plus[- ]?one|plus[- ]?one(\s*#?\s*[0-9]+)?|guest(\s*#?\s*[0-9]+)?)\s*$'
        THEN NULLIF(BTRIM(substr(rc.explicit_name, char_length(split_part(rc.explicit_name, ' ', 1)) + 1)), '')
        ELSE NULL
    END AS "lastName",
    rc.resolved_role AS "role",
    NULL AS "email",
    NULL AS "phone",
    NULL AS "dietaryNotes",
    CASE
        WHEN rc.resolved_role = 'CHILD' THEN ARRAY['kids']::TEXT[]
        ELSE ARRAY[]::TEXT[]
    END AS "tags",
    rc.slot_idx AS "displayOrder",
    rc.seat_num AS "seatNumber",
    rc."createdAt",
    rc."updatedAt"
FROM resolved_companions rc
ON CONFLICT ("id") DO NOTHING;

-- Pass 4: Backfill missing SubEventMemberRsvp rows for all SubEventRsvp x HouseholdMember pairs
INSERT INTO "SubEventMemberRsvp" (
    "id",
    "subEventRsvpId",
    "householdMemberId",
    "status",
    "mealOptionId",
    "dietaryNotes",
    "createdAt",
    "updatedAt"
)
SELECT
    substr(src.hash_hex, 1, 8) || '-' || substr(src.hash_hex, 9, 4) || '-4' || substr(src.hash_hex, 14, 3) || '-a' || substr(src.hash_hex, 18, 3) || '-' || substr(src.hash_hex, 21, 12) AS "id",
    src."subEventRsvpId",
    src."householdMemberId",
    src."status",
    src."mealOptionId",
    src."dietaryNotes",
    src."createdAt",
    src."updatedAt"
FROM (
    SELECT
        r."id" AS "subEventRsvpId",
        hm."id" AS "householdMemberId",
        md5('semr:' || r."id" || ':' || hm."id") AS hash_hex,
        CASE
            WHEN hm."displayOrder" = 0 THEN
                CASE
                    WHEN r."status" IN ('attending', 'declined', 'pending') THEN r."status"
                    ELSE 'pending'
                END
            WHEN r."status" = 'attending' AND hm."displayOrder" <= COALESCE(r."plusOneCount", 0) THEN 'attending'
            WHEN r."status" IN ('attending', 'declined') THEN 'declined'
            ELSE 'pending'
        END AS "status",
        CASE
            WHEN hm."displayOrder" = 0
                 AND r."status" = 'attending'
                 AND r."mealSelections" IS NOT NULL
                 AND jsonb_typeof(r."mealSelections") = 'array'
                 AND jsonb_array_length(r."mealSelections") >= 1
            THEN NULLIF(BTRIM(r."mealSelections" ->> 0), '')
            WHEN hm."displayOrder" >= 1
                 AND r."status" = 'attending'
                 AND hm."displayOrder" <= COALESCE(r."plusOneCount", 0)
                 AND r."mealSelections" IS NOT NULL
                 AND jsonb_typeof(r."mealSelections") = 'array'
                 AND jsonb_array_length(r."mealSelections") > hm."displayOrder"
            THEN NULLIF(BTRIM(r."mealSelections" ->> hm."displayOrder"), '')
            ELSE NULL
        END AS "mealOptionId",
        CASE
            WHEN hm."displayOrder" = 0 THEN NULLIF(BTRIM(r."dietaryNotes"), '')
            ELSE NULL
        END AS "dietaryNotes",
        r."createdAt",
        r."updatedAt"
    FROM "SubEventRsvp" r
    INNER JOIN "HouseholdMember" hm ON hm."invitationCodeId" = r."invitationCodeId"
) src
ON CONFLICT ("subEventRsvpId", "householdMemberId") DO NOTHING;

-- Pass 5: Project InvitationCode scalar columns from canonical HouseholdMember roster
WITH roster_projection AS (
    SELECT
        ic."id" AS "invitationCodeId",
        GREATEST(0, COUNT(hm."id")::int - 1) AS projected_allocations,
        (
            SELECT hm0."fullName"
            FROM "HouseholdMember" hm0
            WHERE hm0."invitationCodeId" = ic."id"
            ORDER BY CASE WHEN hm0."role" = 'PRIMARY' THEN 0 ELSE 1 END, hm0."displayOrder" ASC
            LIMIT 1
        ) AS primary_full_name,
        (
            SELECT hm0."seatNumber"
            FROM "HouseholdMember" hm0
            WHERE hm0."invitationCodeId" = ic."id"
            ORDER BY CASE WHEN hm0."role" = 'PRIMARY' THEN 0 ELSE 1 END, hm0."displayOrder" ASC
            LIMIT 1
        ) AS primary_seat,
        (
            SELECT COALESCE(
                NULLIF(BTRIM(hm1."firstName"), ''),
                NULLIF(split_part(BTRIM(hm1."fullName"), ' ', 1), '')
            )
            FROM "HouseholdMember" hm1
            WHERE hm1."invitationCodeId" = ic."id"
              AND hm1."displayOrder" >= 1
              AND hm1."fullName" !~* '^\s*(open plus[- ]?one( slot)?|unnamed plus[- ]?one|plus[- ]?one(\s*#?\s*[0-9]+)?|guest(\s*#?\s*[0-9]+)?)\s*$'
            ORDER BY hm1."displayOrder" ASC
            LIMIT 1
        ) AS companion_first_name,
        (
            SELECT COALESCE(
                NULLIF(BTRIM(hm1."lastName"), ''),
                NULLIF(BTRIM(substr(BTRIM(hm1."fullName"), char_length(split_part(BTRIM(hm1."fullName"), ' ', 1)) + 1)), '')
            )
            FROM "HouseholdMember" hm1
            WHERE hm1."invitationCodeId" = ic."id"
              AND hm1."displayOrder" >= 1
              AND hm1."fullName" !~* '^\s*(open plus[- ]?one( slot)?|unnamed plus[- ]?one|plus[- ]?one(\s*#?\s*[0-9]+)?|guest(\s*#?\s*[0-9]+)?)\s*$'
            ORDER BY hm1."displayOrder" ASC
            LIMIT 1
        ) AS companion_last_name,
        COALESCE((
            SELECT ARRAY_AGG(hmc."seatNumber" ORDER BY hmc."displayOrder" ASC)
            FROM "HouseholdMember" hmc
            WHERE hmc."invitationCodeId" = ic."id"
              AND hmc."displayOrder" >= 1
              AND hmc."seatNumber" IS NOT NULL
        ), ARRAY[]::INTEGER[]) AS companion_seats
    FROM "InvitationCode" ic
    INNER JOIN "HouseholdMember" hm ON hm."invitationCodeId" = ic."id"
    GROUP BY ic."id"
)
UPDATE "InvitationCode" ic
SET
    "plusOneAllocations" = rp.projected_allocations,
    "guestName" = COALESCE(NULLIF(BTRIM(rp.primary_full_name), ''), ic."guestName"),
    "plusOneFirstName" = rp.companion_first_name,
    "plusOneLastName" = rp.companion_last_name,
    "seatNumber" = CASE
        WHEN ic."tableId" IS NOT NULL THEN COALESCE(rp.primary_seat, ic."seatNumber")
        ELSE NULL
    END,
    "plusOneSeatNumbers" = CASE
        WHEN ic."tableId" IS NOT NULL THEN rp.companion_seats
        ELSE ARRAY[]::INTEGER[]
    END
FROM roster_projection rp
WHERE ic."id" = rp."invitationCodeId"
  AND (
      ic."plusOneAllocations" IS DISTINCT FROM rp.projected_allocations
      OR ic."plusOneFirstName" IS DISTINCT FROM rp.companion_first_name
      OR ic."plusOneLastName" IS DISTINCT FROM rp.companion_last_name
      OR ic."seatNumber" IS DISTINCT FROM (CASE WHEN ic."tableId" IS NOT NULL THEN COALESCE(rp.primary_seat, ic."seatNumber") ELSE NULL END)
      OR ic."plusOneSeatNumbers" IS DISTINCT FROM (CASE WHEN ic."tableId" IS NOT NULL THEN rp.companion_seats ELSE ARRAY[]::INTEGER[] END)
  );
