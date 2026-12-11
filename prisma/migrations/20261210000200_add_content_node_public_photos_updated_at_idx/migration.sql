-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContentNode_public_photos_updatedAt_idx" ON "ContentNode" ("updatedAt" DESC) WHERE "type" = 'Photo' AND ("data"->>'status') = 'APPROVED' AND ("data"->>'isVisible') = 'true';
