-- CreateTable
CREATE TABLE "ExternalRegistry" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'custom',
    "url" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isVisible" BOOLEAN NOT NULL DEFAULT true,
    "isSample" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalRegistry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalRegistry_isVisible_displayOrder_idx" ON "ExternalRegistry"("isVisible", "displayOrder");
