-- CreateTable
CREATE TABLE "SiteWatchedPath" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    CONSTRAINT "SiteWatchedPath_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Alert" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "siteId" INTEGER NOT NULL,
    "jobId" INTEGER,
    "type" TEXT NOT NULL,
    "message" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "mailStatus" TEXT NOT NULL,
    "mailError" TEXT,
    "acknowledgedAt" DATETIME,
    "acknowledgedById" INTEGER,
    CONSTRAINT "Alert_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Alert_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Alert_acknowledgedById_fkey" FOREIGN KEY ("acknowledgedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryChange" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "alertId" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "name" TEXT,
    "version" TEXT,
    CONSTRAINT "InventoryChange_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Settings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "githubName" TEXT,
    "githubEmail" TEXT,
    "githubTokenEnc" TEXT,
    "spTenantId" TEXT,
    "spClientId" TEXT,
    "spCertThumbprint" TEXT,
    "spTenantName" TEXT,
    "spSiteName" TEXT,
    "spListName" TEXT,
    "spDateField" TEXT,
    "gristUrl" TEXT,
    "gristApiKeyEnc" TEXT,
    "gristDocId" TEXT,
    "gristSitesTable" TEXT,
    "gristComponentsTable" TEXT,
    "defaultCron" TEXT NOT NULL DEFAULT '0 2 1,15 * *',
    "concurrency" INTEGER NOT NULL DEFAULT 2,
    "retentionDays" INTEGER NOT NULL DEFAULT 90,
    "defaultInventoryCron" TEXT NOT NULL DEFAULT '0 4 * * *',
    "inventoryRetentionDays" INTEGER NOT NULL DEFAULT 14,
    "notifyOnError" BOOLEAN NOT NULL DEFAULT false,
    "notifyOnInventoryError" BOOLEAN NOT NULL DEFAULT false,
    "notifyOnInventoryChange" BOOLEAN NOT NULL DEFAULT false,
    "notifyTo" TEXT,
    "smtpHost" TEXT,
    "smtpPort" INTEGER NOT NULL DEFAULT 587,
    "smtpSecurity" TEXT NOT NULL DEFAULT 'starttls',
    "smtpUser" TEXT,
    "smtpPasswordEnc" TEXT,
    "smtpFrom" TEXT,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Settings" ("concurrency", "defaultCron", "defaultInventoryCron", "githubEmail", "githubName", "githubTokenEnc", "gristApiKeyEnc", "gristComponentsTable", "gristDocId", "gristSitesTable", "gristUrl", "id", "inventoryRetentionDays", "notifyOnError", "notifyOnInventoryError", "notifyTo", "retentionDays", "smtpFrom", "smtpHost", "smtpPasswordEnc", "smtpPort", "smtpSecurity", "smtpUser", "spCertThumbprint", "spClientId", "spDateField", "spListName", "spSiteName", "spTenantId", "spTenantName", "updatedAt") SELECT "concurrency", "defaultCron", "defaultInventoryCron", "githubEmail", "githubName", "githubTokenEnc", "gristApiKeyEnc", "gristComponentsTable", "gristDocId", "gristSitesTable", "gristUrl", "id", "inventoryRetentionDays", "notifyOnError", "notifyOnInventoryError", "notifyTo", "retentionDays", "smtpFrom", "smtpHost", "smtpPasswordEnc", "smtpPort", "smtpSecurity", "smtpUser", "spCertThumbprint", "spClientId", "spDateField", "spListName", "spSiteName", "spTenantId", "spTenantName", "updatedAt" FROM "Settings";
DROP TABLE "Settings";
ALTER TABLE "new_Settings" RENAME TO "Settings";
CREATE TABLE "new_Site" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "domain" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "protocol" TEXT NOT NULL DEFAULT 'ftp',
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "username" TEXT NOT NULL,
    "passwordEnc" TEXT NOT NULL,
    "webRootPath" TEXT NOT NULL DEFAULT 'www',
    "spListItemId" TEXT,
    "cronSchedule" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "cms" TEXT,
    "cmsVersion" TEXT,
    "inventoryAt" DATETIME,
    "inventoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    "inventoryCronSchedule" TEXT,
    "watchRevision" INTEGER NOT NULL DEFAULT 0,
    "gristSyncedAt" DATETIME,
    "gristSyncError" TEXT
);
INSERT INTO "new_Site" ("cms", "cmsVersion", "createdAt", "cronSchedule", "domain", "enabled", "gristSyncError", "gristSyncedAt", "host", "id", "inventoryAt", "inventoryCronSchedule", "inventoryEnabled", "passwordEnc", "port", "protocol", "repo", "repoUrl", "spListItemId", "updatedAt", "username", "webRootPath") SELECT "cms", "cmsVersion", "createdAt", "cronSchedule", "domain", "enabled", "gristSyncError", "gristSyncedAt", "host", "id", "inventoryAt", "inventoryCronSchedule", "inventoryEnabled", "passwordEnc", "port", "protocol", "repo", "repoUrl", "spListItemId", "updatedAt", "username", "webRootPath" FROM "Site";
DROP TABLE "Site";
ALTER TABLE "new_Site" RENAME TO "Site";
CREATE UNIQUE INDEX "Site_domain_key" ON "Site"("domain");
CREATE UNIQUE INDEX "Site_repo_key" ON "Site"("repo");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE UNIQUE INDEX "SiteWatchedPath_siteId_path_key" ON "SiteWatchedPath"("siteId", "path");

-- CreateIndex
CREATE INDEX "Alert_acknowledgedAt_idx" ON "Alert"("acknowledgedAt");

-- CreateIndex
CREATE INDEX "Alert_siteId_createdAt_idx" ON "Alert"("siteId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "InventoryChange_alertId_idx" ON "InventoryChange"("alertId");
