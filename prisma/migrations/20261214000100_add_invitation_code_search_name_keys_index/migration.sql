CREATE INDEX CONCURRENTLY IF NOT EXISTS "InvitationCode_searchNameKeys_idx" ON "InvitationCode" USING GIN ("searchNameKeys");
