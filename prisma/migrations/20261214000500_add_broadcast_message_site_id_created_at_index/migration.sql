-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastMessage_siteId_createdAt_idx" ON "BroadcastMessage"("siteId", "createdAt" DESC);
