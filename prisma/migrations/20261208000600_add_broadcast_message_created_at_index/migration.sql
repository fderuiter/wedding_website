-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastMessage_createdAt_idx" ON "BroadcastMessage"("createdAt" DESC);
