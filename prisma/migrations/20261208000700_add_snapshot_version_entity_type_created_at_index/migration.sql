-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SnapshotVersion_entityType_createdAt_idx" ON "SnapshotVersion"("entityType", "createdAt" DESC);
