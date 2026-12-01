-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "InvitationCode_email_idx" ON "InvitationCode"("email");
