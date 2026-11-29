/**
 * Contracts between the database layer, the job queue and the engine. The engine
 * only ever sees these decrypted, validated objects, never Prisma models.
 */

import type { Inventory } from './inventory/types';

export type Protocol = 'ftp' | 'sftp';

export interface SiteConfig {
    domain: string;
    repo: string;
    repoUrl: string;
    protocol: Protocol;
    host: string;
    port: number;
    username: string;
    password: string;
    webRootPath: string;
    spListItemId: string | null;
    /** Read the CMS and component versions from the synced files at each backup. */
    inventoryEnabled: boolean;
}

/** What a remote client needs: the connection test runs on these fields before a site exists. */
export type ConnectionConfig = Pick<
    SiteConfig,
    'protocol' | 'host' | 'port' | 'username' | 'password' | 'webRootPath'
>;

export interface GithubConfig {
    /** Commit author name. */
    name: string;
    /** Commit author email. */
    email: string;
    token: string;
}

export interface SharePointConfig {
    tenantId: string;
    clientId: string;
    certThumbprint: string;
    tenantName: string;
    siteName: string;
    listName: string;
    dateField: string;
    /** Absolute path to key.pem */
    certPath: string;
}

// ============ Logging ============

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
    /** ISO 8601 */
    time: string;
    level: LogLevel;
    msg: string;
}

export interface Logger {
    info(msg: string): void;
    warn(msg: string): void;
    error(msg: string): void;
}

// ============ Runs ============

export type TriggerType = 'manual' | 'scheduled';

export type RunOutcome = 'success' | 'error' | 'cancelled';

// ============ Storage ============

/** `exclude`: never downloaded. `localOnly`: downloaded into the local copy, kept out of GitHub. */
export type StorageAction = 'exclude' | 'localOnly';

/** One rule in effect for a run, already resolved by the queue (global rules switched on for the site, then the site's own). */
export interface StorageRule {
    /** Relative to the web root, syntax in `lib/engine/storage.ts`. */
    pattern: string;
    action: StorageAction;
}

export interface StorageFile {
    /** Relative to the clone root (`www/...`, `db.sql`). */
    path: string;
    sizeBytes: number;
    /** In the local copy only: matched by a `localOnly` rule, or over GitHub's limit. */
    localOnly: boolean;
    overLimit: boolean;
    /** Written by this run. */
    changed: boolean;
}

/** What the local copy holds once the files are synced. Downloaded files only: what an `exclude` rule skips is never measured. */
export interface StorageReport {
    totalFiles: number;
    totalBytes: number;
    localOnlyFiles: number;
    localOnlyBytes: number;
    /** Every file over GitHub's limit, then the largest of the others, biggest first. */
    largest: StorageFile[];
}

export interface BackupOptions {
    /** Absolute path of the site's clone (`<FILES_DIR>/<repo>`). */
    localRoot: string;
    /** Rules in effect for this run. */
    storageRules: readonly StorageRule[];
    triggerType: TriggerType;
    /** Wipe the local tree and download everything instead of comparing size and mtime. */
    fullDownload: boolean;
    /** Skip commit, tag, push and Release. */
    skipGit: boolean;
    signal?: AbortSignal;
    onLog?: (entry: LogEntry) => void;
}

export interface SyncStats {
    scanned: number;
    downloaded: number;
    /** Files listed but not downloadable (permission, vanished, transfer error). */
    failed: number;
    unchanged: number;
    deleted: number;
    /** Remote directories that could not be listed. */
    listErrors: number;
}

export interface BackupResult {
    status: RunOutcome;
    startedAt: Date;
    finishedAt: Date;
    durationMs: number;
    filesDownloaded: number;
    filesUnchanged: number;
    filesDeleted: number;
    dumpSizeBytes: number;
    commitSha: string | null;
    tag: string | null;
    releaseUrl: string | null;
    /** What the synced files say runs on the site. Null when the site has the inventory off, when the run stopped before the sync was over, or when the reading failed (a warning in the log). */
    inventory: Inventory | null;
    /** Null when the run stopped before the files were synced. */
    storage: StorageReport | null;
    errorMessage: string | null;
    /** Full text log of the run. */
    log: string;
}
