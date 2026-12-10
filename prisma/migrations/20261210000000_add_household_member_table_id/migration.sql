-- Add nullable per-member table assignment column to HouseholdMember
ALTER TABLE "HouseholdMember" ADD COLUMN IF NOT EXISTS "tableId" TEXT;

-- Add foreign key constraint without blocking concurrent writes (NOT VALID + VALIDATE)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'HouseholdMember_tableId_fkey'
  ) THEN
    ALTER TABLE "HouseholdMember"
      ADD CONSTRAINT "HouseholdMember_tableId_fkey"
      FOREIGN KEY ("tableId") REFERENCES "SeatingTable"("id")
      ON DELETE SET NULL ON UPDATE CASCADE NOT VALID;
  END IF;
END $$;

ALTER TABLE "HouseholdMember" VALIDATE CONSTRAINT "HouseholdMember_tableId_fkey";

-- Idempotently backfill existing seated households onto their members
UPDATE "HouseholdMember" hm
SET "tableId" = ic."tableId"
FROM "InvitationCode" ic
WHERE hm."invitationCodeId" = ic."id"
  AND hm."tableId" IS NULL
  AND ic."tableId" IS NOT NULL;
