-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "InvitationCode_guestName_idx" ON "InvitationCode"("guestName");
