CREATE INDEX CONCURRENTLY IF NOT EXISTS "InvitationCode_extraFields_idx" ON "InvitationCode" USING GIN ("extraFields");
