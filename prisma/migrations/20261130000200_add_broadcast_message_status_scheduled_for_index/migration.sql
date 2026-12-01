-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastMessage_status_scheduledFor_idx" ON "BroadcastMessage"("status", "scheduledFor");
