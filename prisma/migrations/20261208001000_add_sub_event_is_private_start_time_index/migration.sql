-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "SubEvent_isPrivate_startTime_idx" ON "SubEvent"("isPrivate", "startTime");
