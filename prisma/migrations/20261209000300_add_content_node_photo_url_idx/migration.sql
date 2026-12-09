-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "ContentNode_photo_url_idx" ON "ContentNode" (("data"->>'url')) WHERE "type" = 'Photo' AND ("data"->>'url') IS NOT NULL;
