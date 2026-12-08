-- CreateIndex
CREATE INDEX CONCURRENTLY IF NOT EXISTS "RegistryItem_isMostWanted_displayOrder_createdAt_idx" ON "RegistryItem"("isMostWanted" DESC, "displayOrder", "createdAt" DESC);
