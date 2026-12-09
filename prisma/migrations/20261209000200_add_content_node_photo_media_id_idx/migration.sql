-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContentNode_photo_mediaId_idx" ON "ContentNode" (("data"->>'mediaId')) WHERE "type" = 'Photo' AND ("data"->>'mediaId') IS NOT NULL;
