-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "BroadcastRecipient_broadcastId_status_guestName_createdAt_idx" ON "BroadcastRecipient"("broadcastId", "status", "guestName", "createdAt");
