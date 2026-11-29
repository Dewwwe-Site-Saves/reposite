-- AlterTable
ALTER TABLE "Job" ADD COLUMN "localCopyBytes" REAL;
ALTER TABLE "Job" ADD COLUMN "localCopyFiles" INTEGER;
ALTER TABLE "Job" ADD COLUMN "localOnlyBytes" REAL;
ALTER TABLE "Job" ADD COLUMN "localOnlyFiles" INTEGER;

-- CreateTable
CREATE TABLE "StorageRule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER,
    "pattern" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "defaultKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StorageRule_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "StorageRuleOverride" (
    "siteId" INTEGER NOT NULL,
    "ruleId" INTEGER NOT NULL,

    PRIMARY KEY ("siteId", "ruleId"),
    CONSTRAINT "StorageRuleOverride_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StorageRuleOverride_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "StorageRule" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SiteLargeFile" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "sizeBytes" REAL NOT NULL,
    "localOnly" BOOLEAN NOT NULL,
    "overLimit" BOOLEAN NOT NULL,
    "changed" BOOLEAN NOT NULL,
    CONSTRAINT "SiteLargeFile_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "StorageRule_defaultKey_key" ON "StorageRule"("defaultKey");

-- CreateIndex
CREATE INDEX "StorageRule_siteId_idx" ON "StorageRule"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "SiteLargeFile_siteId_path_key" ON "SiteLargeFile"("siteId", "path");
