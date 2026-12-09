-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Media_createdAt_idx" ON "Media"("createdAt" DESC);
