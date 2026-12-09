-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContentNode_public_photos_createdAt_idx" ON "ContentNode" ("createdAt" DESC) WHERE "type" = 'Photo' AND ("data"->>'status') = 'APPROVED' AND ("data"->>'isVisible') = 'true';
