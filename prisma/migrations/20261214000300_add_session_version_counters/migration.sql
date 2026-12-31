-- AlterTable
ALTER TABLE "AppConfig" ADD COLUMN "adminSessionVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "guestSessionVersion" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "InvitationCode" ADD COLUMN "sessionVersion" INTEGER NOT NULL DEFAULT 1;
