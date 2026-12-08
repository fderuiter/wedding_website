-- Normalize legacy mixed-case or padded Contributor.status values so exact uppercase filters use Contributor_status_idx
UPDATE "Contributor"
SET "status" = UPPER(TRIM("status"))
WHERE "status" IS DISTINCT FROM UPPER(TRIM("status"));
