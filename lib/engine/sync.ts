import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { errorMessage, throwIfAborted } from './cancel';
import type { RemoteClient, RemoteClientFactory, RemoteEntry } from './remote/client';
import {
    MANIFEST_FILE,
    readManifest,
    writeManifest,
    type Manifest,
    type ManifestEntry,
} from './manifest';
import { openClient } from './remote/connect';
import { compilePatterns, DEFAULT_EXCLUDES, type PathMatcher } from './storage';
import type { Logger, SyncStats } from './types';

/** Local root entries never touched by the sync (git metadata, the dump, the README, the manifest). */
export const PRESERVED = new Set(['.git', '.gitignore', 'README.md', 'db.sql', MANIFEST_FILE]);

export const DUMP_SCRIPT_NAME = 'dewwwe-backup.php';
export const TOKEN_FILE_NAME = '.dewwwe-backup-token';
/** The name the helper gives a dump, `db_<database>_<16 hex>.sql`, and nothing looser: a leftover is deleted from the live host, where a site may keep a `db_export.sql` of its own. */
const DUMP_FILE_PATTERN = /^db_[A-Za-z0-9_-]+_[0-9a-f]{16}\.sql$/;

/** A dump written by the helper at the web root. */
export function isRemoteDump(name: string): boolean {
    return DUMP_FILE_PATTERN.test(name);
}

/** Files the engine itself puts at the web root; never part of the synced tree. */
export function isBackupArtifact(name: string): boolean {
    return name === DUMP_SCRIPT_NAME || name === TOKEN_FILE_NAME || isRemoteDump(name);
}

/** Start of the name of a download in progress. A file is written next to its destination and renamed once complete: both clients open their target for writing before the first byte arrives, so a transfer that fails would otherwise truncate or delete the copy of the previous backup, and the commit would record that. */
const PARTIAL_PREFIX = '.reposite-part-';

/** Where a download is written until it is complete: in the folder of the file, so that the rename stays on one filesystem, under a short name derived from the file's own. Appending to the name instead would go over the 255 bytes a file name may take whenever the file's own is close to them, and that file could never be downloaded. */
function partialPath(localPath: string): string {
    const digest = createHash('sha256').update(path.basename(localPath)).digest('hex');
    return path.join(path.dirname(localPath), `${PARTIAL_PREFIX}${digest.slice(0, 16)}`);
}

/** No traversal, no absolute path: safe to join under the local root. */
export function isSafePath(relPath: string): boolean {
    const normalized = path.normalize(relPath);
    return (
        normalized !== '..' &&
        !normalized.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(normalized)
    );
}

/**
 * Path of a remote entry inside the clone. The web root folder is kept (`www/...`), which
 * is the layout of the existing repositories.
 */
export function toRelativePath(remotePath: string): string {
    return remotePath.replace(/^\/+/, '');
}

export interface ScanResult {
    files: RemoteEntry[];
    /** Directories that could not be listed. */
    listErrors: number;
}

/**
 * Breadth-first listing of `rootDir`, one worker per client. Unlistable directories are
 * counted and skipped, so a partial scan is reported rather than thrown. Excluded entries
 * are logged and left out: an excluded directory is never listed. So is a `.git` entry at any
 * depth (a theme deployed by `git clone`): inside the clone git would commit its folder as an
 * empty submodule, and at the clone root it would replace the clone's own metadata.
 */
export async function scanRemote(
    clients: RemoteClient[],
    rootDir: string,
    log: Logger,
    signal?: AbortSignal,
    isExcluded: PathMatcher = compilePatterns(DEFAULT_EXCLUDES),
): Promise<ScanResult> {
    const files: RemoteEntry[] = [];
    const pending: string[] = [rootDir];
    const waiters = new Set<() => void>();
    let active = 0;
    let listErrors = 0;

    const wakeAll = () => {
        for (const wake of waiters) wake();
        waiters.clear();
    };

    async function worker(client: RemoteClient): Promise<void> {
        for (;;) {
            throwIfAborted(signal);
            const dir = pending.shift();
            if (dir === undefined) {
                if (active === 0) return;
                await new Promise<void>((resolve) => waiters.add(resolve));
                continue;
            }
            active++;
            try {
                for (const entry of await client.list(dir)) {
                    const relPath = toRelativePath(entry.path);
                    if (!isSafePath(relPath)) continue;
                    const isDir = entry.type === 'dir';
                    const fromRoot = path.posix.relative(rootDir, entry.path);
                    if (path.posix.basename(entry.path) === '.git') {
                        log.info(`  Skipped ${fromRoot}${isDir ? '/' : ''}: git metadata`);
                        continue;
                    }
                    // Only with an empty web root: the entry would overwrite one of the clone's own files.
                    if (PRESERVED.has(relPath)) {
                        log.warn(`  Skipped ${relPath}: the backup repository uses that name`);
                        continue;
                    }
                    if (isExcluded(fromRoot, isDir)) {
                        log.info(`  Excluded ${fromRoot}${isDir ? '/' : ''}`);
                        continue;
                    }
                    if (isDir) {
                        pending.push(entry.path);
                    } else if (!(
                        dir === rootDir && isBackupArtifact(path.posix.basename(entry.path))
                    )) {
                        files.push(entry);
                        if (files.length % 500 === 0)
                            log.info(`  ${files.length} files scanned...`);
                    }
                }
            } catch (error) {
                // A listing cut short by the cancellation (client closed) is not a listing error.
                throwIfAborted(signal);
                listErrors++;
                log.warn(`  Could not list ${dir}: ${errorMessage(error)}`);
            } finally {
                active--;
                wakeAll();
            }
        }
    }

    try {
        await Promise.all(clients.map(worker));
    } finally {
        wakeAll();
    }
    return { files, listErrors };
}

export type SyncMode = 'incremental' | 'full';

export interface SyncPlan {
    toDownload: RemoteEntry[];
    unchanged: number;
    /** Relative paths of every remote file, for orphan deletion. */
    remoteSet: Set<string>;
}

/** Tolerance on mtime comparison: FTP servers report seconds, some round. */
const MTIME_TOLERANCE_MS = 2000;

/**
 * With a manifest entry, the remote is compared with what it was at the last sync: the local file is what was downloaded then, as long as it kept its size. Without one (a file new to the manifest, or a clone from before it existed), with the date on disk, which only says when this clone wrote the file.
 */
export function needsDownload(
    localPath: string,
    entry: RemoteEntry,
    recorded: ManifestEntry | undefined,
): boolean {
    const stat = fs.statSync(localPath, { throwIfNoEntry: false });
    if (!stat || !stat.isFile()) return true;
    if (stat.size !== entry.size) return true;
    if (recorded) return recorded.size !== entry.size || !sameDate(entry.mtime, recorded.mtimeMs);
    return entry.mtime !== null && entry.mtime.getTime() - stat.mtimeMs > MTIME_TOLERANCE_MS;
}

/** Exact within the tolerance, on purpose. An FTP host without MLSD lists a file older than six months with its day only, so such a file is downloaded once more when it crosses that age; a rule that read a midnight date as "same day" would depend on the server's time zone. */
function sameDate(remote: Date | null, recordedMs: number | null): boolean {
    if (remote === null || recordedMs === null) return remote === null && recordedMs === null;
    return Math.abs(remote.getTime() - recordedMs) <= MTIME_TOLERANCE_MS;
}

export function planSync(
    localRoot: string,
    files: RemoteEntry[],
    mode: SyncMode,
    manifest: Manifest,
): SyncPlan {
    const toDownload: RemoteEntry[] = [];
    const remoteSet = new Set<string>();
    for (const entry of files) {
        const relPath = toRelativePath(entry.path);
        remoteSet.add(relPath);
        if (
            mode === 'full' ||
            needsDownload(path.join(localRoot, relPath), entry, manifest.get(relPath))
        )
            toDownload.push(entry);
    }
    return { toDownload, unchanged: files.length - toDownload.length, remoteSet };
}

/**
 * The manifest after a sync: the listing for every file the local copy now matches. A file whose download failed keeps its previous entry (its size check catches a partial file), and with a partial listing the entries of the files not listed are kept while they are still on disk, since orphan deletion was skipped.
 */
export function nextManifest(
    previous: Manifest,
    files: RemoteEntry[],
    failed: ReadonlySet<string>,
    keepUnlisted: boolean,
    localRoot: string,
): Manifest {
    const next: Manifest = new Map();
    for (const entry of files) {
        const relPath = toRelativePath(entry.path);
        if (failed.has(relPath)) {
            const old = previous.get(relPath);
            if (old) next.set(relPath, old);
        } else {
            next.set(relPath, { size: entry.size, mtimeMs: entry.mtime?.getTime() ?? null });
        }
    }
    if (keepUnlisted) {
        for (const [relPath, entry] of previous) {
            if (
                !next.has(relPath) &&
                !failed.has(relPath) &&
                fs.existsSync(path.join(localRoot, relPath))
            )
                next.set(relPath, entry);
        }
    }
    return next;
}

export interface DownloadStats {
    downloaded: number;
    failed: number;
    /** Clone-relative paths of the files written. */
    downloadedPaths: string[];
}

/** Downloads with one worker per client. A failed file is logged and counted, not fatal, and leaves the local file as it was. */
export async function downloadFiles(
    clients: RemoteClient[],
    localRoot: string,
    entries: RemoteEntry[],
    log: Logger,
    signal?: AbortSignal,
): Promise<DownloadStats> {
    let next = 0;
    let downloaded = 0;
    let failed = 0;
    const downloadedPaths: string[] = [];

    async function worker(client: RemoteClient): Promise<void> {
        for (;;) {
            throwIfAborted(signal);
            const entry = entries[next++];
            if (!entry) return;
            const relPath = toRelativePath(entry.path);
            const localPath = path.join(localRoot, relPath);
            const partial = partialPath(localPath);
            try {
                fs.mkdirSync(path.dirname(localPath), { recursive: true });
                await client.download(entry.path, partial);
                fs.renameSync(partial, localPath);
                downloaded++;
                downloadedPaths.push(relPath);
                if (downloaded % 100 === 0)
                    log.info(`  ${downloaded}/${entries.length} downloaded...`);
            } catch (error) {
                fs.rmSync(partial, { force: true });
                failed++;
                log.warn(`  Skipped ${relPath}: ${errorMessage(error)}`);
            }
        }
    }

    await Promise.all(clients.slice(0, Math.max(1, entries.length)).map(worker));
    return { downloaded, failed, downloadedPaths };
}

/**
 * Deletes local files absent from `remoteSet` (relative paths) and the directories left
 * empty, never touching PRESERVED root entries. Returns the number of files removed.
 */
export function deleteOrphans(localRoot: string, remoteSet: ReadonlySet<string>): number {
    let deleted = 0;

    function walk(dir: string): void {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const fullPath = path.join(dir, entry.name);
            const relPath = path.relative(localRoot, fullPath);
            if (dir === localRoot && PRESERVED.has(entry.name)) continue;
            if (entry.isDirectory()) {
                walk(fullPath);
                if (fs.readdirSync(fullPath).length === 0) fs.rmdirSync(fullPath);
            } else if (!remoteSet.has(relPath.split(path.sep).join('/'))) {
                fs.unlinkSync(fullPath);
                deleted++;
            }
        }
    }

    if (fs.existsSync(localRoot)) walk(localRoot);
    return deleted;
}

export interface SyncOptions {
    mode: SyncMode;
    log: Logger;
    signal?: AbortSignal;
    /** Patterns of the `exclude` rules, relative to the web root. */
    excludes: readonly string[];
}

export interface SyncResult extends SyncStats {
    /** Clone-relative paths of the files written by this sync. */
    downloadedPaths: string[];
}

/**
 * Scan, plan, download, prune. Incremental mode keeps files it could not verify: when any
 * directory failed to list, orphan deletion is skipped so a flaky listing never deletes a
 * site from the backup. Full mode needs a complete listing and every download, and fails
 * otherwise: it clears the tree first, so a file it could not fetch would be missing from the
 * snapshot. A local file under an excluded path is an orphan like any other: it leaves the
 * tree at the next prune.
 */
export async function syncFiles(
    factory: RemoteClientFactory,
    localRoot: string,
    rootDir: string,
    options: SyncOptions,
): Promise<SyncResult> {
    const { mode, log, signal } = options;
    const isExcluded = compilePatterns(options.excludes);
    const clients = await openPool(factory, log, signal);
    try {
        log.info(`Scanning remote files (${mode})...`);
        const { files, listErrors } = await scanRemote(clients, rootDir, log, signal, isExcluded);
        if (files.length === 0 && listErrors > 0) throw new Error('Could not list any remote file');
        if (mode === 'full' && listErrors > 0)
            throw new Error(`Full download aborted: ${listErrors} directories could not be listed`);
        log.info(`  ${files.length} files found`);
        throwIfAborted(signal);

        let deleted = 0;
        if (mode === 'full') {
            deleted = deleteOrphans(localRoot, new Set());
            log.info(`  Local tree cleared (${deleted} files)`);
        }

        const manifest = readManifest(localRoot);
        const plan = planSync(localRoot, files, mode, manifest);
        log.info(`  ${plan.toDownload.length} files to download, ${plan.unchanged} unchanged`);
        const { downloaded, failed, downloadedPaths } = await downloadFiles(
            clients,
            localRoot,
            plan.toDownload,
            log,
            signal,
        );
        throwIfAborted(signal);
        if (mode === 'full' && failed > 0)
            throw new Error(`Full download aborted: ${failed} files could not be downloaded`);

        if (mode === 'incremental') {
            if (listErrors > 0) {
                log.warn(
                    `  Orphan deletion skipped: ${listErrors} directories could not be listed`,
                );
            } else {
                deleted = deleteOrphans(localRoot, plan.remoteSet);
            }
        }

        const written = new Set(downloadedPaths);
        const failedPaths = new Set(
            plan.toDownload
                .map((entry) => toRelativePath(entry.path))
                .filter((p) => !written.has(p)),
        );
        writeManifest(
            localRoot,
            nextManifest(manifest, files, failedPaths, listErrors > 0, localRoot),
        );

        const stats: SyncResult = {
            scanned: files.length,
            downloaded,
            failed,
            unchanged: plan.unchanged,
            deleted,
            listErrors,
            downloadedPaths,
        };
        log.info(
            `Sync complete: ${downloaded} downloaded, ${plan.unchanged} unchanged, ${deleted} deleted${failed ? `, ${failed} failed` : ''}`,
        );
        return stats;
    } finally {
        await Promise.allSettled(clients.map((client) => client.close()));
    }
}

/** Opens `poolSize` connections, each with the connection retries; closes the ones opened if any fails. */
async function openPool(
    factory: RemoteClientFactory,
    log: Logger,
    signal?: AbortSignal,
): Promise<RemoteClient[]> {
    const results = await Promise.allSettled(
        Array.from({ length: factory.poolSize }, () => openClient(factory, { log, signal })),
    );
    const clients = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) {
        await Promise.allSettled(clients.map((client) => client.close()));
        throw failure.reason instanceof Error ? failure.reason : new Error(String(failure.reason));
    }
    return clients;
}
