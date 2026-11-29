import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunCancelledError } from './cancel';
import { createLogger } from './logger';
import { MANIFEST_FILE, readManifest, writeManifest } from './manifest';
import type { RemoteClientFactory } from './remote/client';
import { compilePatterns, DEFAULT_EXCLUDES } from './storage';
import { deleteOrphans, isSafePath, planSync, scanRemote, syncFiles } from './sync';
import { FakeRemote } from './testing/fake-remote';

// ============ Fixtures ============

let localRoot: string;
let remote: FakeRemote;
const log = createLogger('[test]');

function writeLocal(relPath: string, content: string, mtime?: Date): void {
    const fullPath = path.join(localRoot, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
    if (mtime) fs.utimesSync(fullPath, mtime, mtime);
}

function localFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.name !== MANIFEST_FILE) out.push(path.relative(localRoot, full));
        }
    };
    walk(localRoot);
    return out.sort();
}

beforeEach(() => {
    localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reposite-sync-'));
    remote = new FakeRemote();
    remote.put('/www/index.php', '<?php');
    remote.put('/www/wp-config.php', 'config');
    remote.put('/www/wp-content/uploads/a.jpg', 'jpeg');
});

afterEach(() => {
    fs.rmSync(localRoot, { recursive: true, force: true });
});

// ============ Tests ============

describe('isSafePath', () => {
    it('accepts nested relative paths', () => {
        expect(isSafePath('www/wp-content/x.php')).toBe(true);
        expect(isSafePath('www/../www/x.php')).toBe(true);
    });

    it('rejects traversal and absolute paths', () => {
        expect(isSafePath('../etc/passwd')).toBe(false);
        expect(isSafePath('..')).toBe(false);
        expect(isSafePath('www/../../x')).toBe(false);
        expect(isSafePath('/etc/passwd')).toBe(false);
    });
});

describe('compilePatterns', () => {
    it('anchors patterns with a slash at the web root', () => {
        const excluded = compilePatterns(['wp-content/debug.log']);
        expect(excluded('wp-content/debug.log', false)).toBe(true);
        expect(excluded('wp-content/plugins/x/wp-content/debug.log', false)).toBe(false);
        expect(excluded('wp-content/debug.log.1', false)).toBe(false);
    });

    it('matches a bare name at any depth', () => {
        const excluded = compilePatterns(['error_log']);
        expect(excluded('error_log', false)).toBe(true);
        expect(excluded('wp-admin/includes/error_log', false)).toBe(true);
        expect(excluded('wp-admin/error_log.txt', false)).toBe(false);
    });

    it('restricts a trailing slash to directories and matches them exactly', () => {
        const excluded = compilePatterns(['wp-content/cache/']);
        expect(excluded('wp-content/cache', true)).toBe(true);
        expect(excluded('wp-content/cache', false)).toBe(false);
        expect(excluded('wp-content/cache-notes', true)).toBe(false);
        expect(excluded('wp-content/cache/page.html', false)).toBe(false);
    });

    it('expands * within one segment and escapes the rest', () => {
        const excluded = compilePatterns(['wp-content/temp-write-test-*', '*.mmdb']);
        expect(excluded('wp-content/temp-write-test-6a6ff4465a1ad0-99606319', false)).toBe(true);
        expect(excluded('wp-content/temp-write-test-x/y', false)).toBe(false);
        expect(excluded('wp-content/plugins/geo/GeoLite2.mmdb', false)).toBe(true);
        expect(excluded('wp-content/plugins/geo/GeoLite2ammdb', false)).toBe(false);
    });

    it('places several * in one name without sharing a character between two pieces', () => {
        const excluded = compilePatterns(['*-backup-*.zip', 'wp-content/*/cache-*-*/']);
        expect(excluded('site-backup-2026.zip', false)).toBe(true);
        expect(excluded('old/-backup-.zip', false)).toBe(true);
        expect(excluded('site-backup.zip', false)).toBe(false);
        expect(excluded('wp-content/plugins/cache-a-b', true)).toBe(true);
        expect(excluded('wp-content/plugins/cache-', true)).toBe(false);
        expect(excluded('wp-content/plugins/x/cache-a-b', true)).toBe(false);
        expect(compilePatterns(['ab*ba'])('aba', false)).toBe(false);
        expect(compilePatterns(['ab*ba'])('abba', false)).toBe(true);
    });

    it('answers at once for a pattern full of * on a name that almost matches', () => {
        // A regular expression built from this pattern retries every split of the name: seconds for one file with nine stars, and four times more with each one added.
        const excluded = compilePatterns([`${'*a'.repeat(30)}*b`]);
        const start = performance.now();
        expect(excluded(`wp-content/uploads/${'a'.repeat(250)}.jpg`, false)).toBe(false);
        expect(excluded(`wp-content/uploads/${'a'.repeat(250)}b`, false)).toBe(true);
        expect(performance.now() - start).toBeLessThan(500);
    });
});

describe('scanRemote', () => {
    it('skips excluded directories and files without listing them', async () => {
        remote.put('/www/wp-content/updraft/backup-uploads.zip', 'zip');
        remote.put('/www/wp-content/cache/page/index.html', 'html');
        remote.put('/www/wp-content/temp-write-test-6a6ff4465a1ad0-99606319', '');
        remote.put('/www/wp-content/debug.log', 'log');
        remote.put('/www/wp-includes/error_log', 'log');
        remote.put('/www/wp-content/uploads/cache-notes.txt', 'kept');
        remote.unlistable.add('/www/wp-content/cache');
        const result = await scanRemote([remote.client()], '/www', log);
        expect(result.listErrors).toBe(0);
        expect(result.files.map((f) => f.path).sort()).toEqual([
            '/www/index.php',
            '/www/wp-config.php',
            '/www/wp-content/uploads/a.jpg',
            '/www/wp-content/uploads/cache-notes.txt',
        ]);
    });

    it('lists every file recursively', async () => {
        const result = await scanRemote([remote.client(), remote.client()], '/www', log);
        expect(result.listErrors).toBe(0);
        expect(result.files.map((f) => f.path).sort()).toEqual([
            '/www/index.php',
            '/www/wp-config.php',
            '/www/wp-content/uploads/a.jpg',
        ]);
    });

    it('excludes backup artifacts at the web root only', async () => {
        remote.put('/www/dewwwe-backup.php', 'x');
        remote.put('/www/.dewwwe-backup-token', 'x');
        remote.put('/www/db_site_0011223344556677.sql', 'x');
        remote.put('/www/wp-content/db_site_0011223344556677.sql', 'x');
        // The site's own export: only the name the helper gives a dump is an artifact.
        remote.put('/www/db_export.sql', 'x');
        const result = await scanRemote([remote.client()], '/www', log);
        const paths = result.files.map((f) => f.path);
        expect(paths).not.toContain('/www/dewwwe-backup.php');
        expect(paths).not.toContain('/www/.dewwwe-backup-token');
        expect(paths).not.toContain('/www/db_site_0011223344556677.sql');
        expect(paths).toContain('/www/wp-content/db_site_0011223344556677.sql');
        expect(paths).toContain('/www/db_export.sql');
    });

    it('never lists git metadata, at any depth', async () => {
        remote.put('/www/.git/config', 'x');
        remote.put('/www/wp-content/themes/custom/.git/HEAD', 'x');
        remote.put('/www/wp-content/themes/custom/style.css', 'x');
        remote.put('/www/wp-content/plugins/sub/.git', 'gitdir: ../.git/modules/sub');
        remote.put('/www/.gitignore', 'x');
        const result = await scanRemote([remote.client()], '/www', log);
        expect(result.files.map((f) => f.path).sort()).toEqual([
            '/www/.gitignore',
            '/www/index.php',
            '/www/wp-config.php',
            '/www/wp-content/themes/custom/style.css',
            '/www/wp-content/uploads/a.jpg',
        ]);
    });

    it('leaves out what would overwrite the files of the repository when the web root is the login root', async () => {
        remote.put('/db.sql', 'x');
        remote.put('/.gitignore', 'x');
        remote.put('/README.md', 'x');
        remote.put('/.reposite-manifest', 'x');
        remote.put('/wp-content/README.md', 'x');
        const result = await scanRemote([remote.client()], '/', log);
        expect(result.files.map((f) => f.path).sort()).toEqual([
            '/wp-content/README.md',
            '/www/index.php',
            '/www/wp-config.php',
            '/www/wp-content/uploads/a.jpg',
        ]);
    });

    it('counts unlistable directories instead of failing', async () => {
        remote.unlistable.add('/www/wp-content');
        const result = await scanRemote([remote.client()], '/www', log);
        expect(result.listErrors).toBe(1);
        expect(result.files).toHaveLength(2);
    });

    it('throws when cancelled', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            scanRemote([remote.client()], '/www', log, controller.signal),
        ).rejects.toBeInstanceOf(RunCancelledError);
    });
});

describe('planSync', () => {
    it('downloads missing files and skips identical ones', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        const mtime = new Date('2026-01-01T00:00:00Z');
        writeLocal('www/index.php', '<?php', mtime);
        const plan = planSync(localRoot, files, 'incremental', new Map());
        expect(plan.toDownload.map((f) => f.path).sort()).toEqual([
            '/www/wp-config.php',
            '/www/wp-content/uploads/a.jpg',
        ]);
        expect(plan.unchanged).toBe(1);
        expect([...plan.remoteSet].sort()).toEqual([
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/uploads/a.jpg',
        ]);
    });

    it('downloads when the size differs', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        writeLocal('www/index.php', '<?php echo 1;', new Date('2026-01-01T00:00:00Z'));
        expect(
            planSync(localRoot, files, 'incremental', new Map()).toDownload.map((f) => f.path),
        ).toContain('/www/index.php');
    });

    it('downloads when the remote is newer beyond the tolerance', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        writeLocal('www/index.php', '<?php', new Date('2025-12-31T23:59:00Z'));
        expect(
            planSync(localRoot, files, 'incremental', new Map()).toDownload.map((f) => f.path),
        ).toContain('/www/index.php');
    });

    it('keeps a local file newer than the remote', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        writeLocal('www/index.php', '<?php', new Date('2026-02-01T00:00:00Z'));
        expect(
            planSync(localRoot, files, 'incremental', new Map()).toDownload.map((f) => f.path),
        ).not.toContain('/www/index.php');
    });

    it('trusts the manifest over the date on disk', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        // Written long before the remote date (an old clone): the manifest says it matches.
        writeLocal('www/index.php', '<?php', new Date('2025-06-01T00:00:00Z'));
        const manifest = new Map([
            ['www/index.php', { size: 5, mtimeMs: Date.parse('2026-01-01T00:00:00Z') }],
        ]);
        expect(
            planSync(localRoot, files, 'incremental', manifest).toDownload.map((f) => f.path),
        ).not.toContain('/www/index.php');
    });

    it('downloads a change that kept the size, even on a freshly written file', async () => {
        remote.put('/www/index.php', '<?php', new Date('2026-03-01T00:00:00Z'));
        const { files } = await scanRemote([remote.client()], '/www', log);
        // A fresh clone: the file on disk is newer than anything on the remote.
        writeLocal('www/index.php', '<?php', new Date('2026-06-01T00:00:00Z'));
        const manifest = new Map([
            ['www/index.php', { size: 5, mtimeMs: Date.parse('2026-01-01T00:00:00Z') }],
        ]);
        expect(
            planSync(localRoot, files, 'incremental', manifest).toDownload.map((f) => f.path),
        ).toContain('/www/index.php');
    });

    it('downloads when the local file lost the size the manifest recorded', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        writeLocal('www/index.php', '<?ph', new Date('2026-06-01T00:00:00Z'));
        const manifest = new Map([
            ['www/index.php', { size: 5, mtimeMs: Date.parse('2026-01-01T00:00:00Z') }],
        ]);
        expect(
            planSync(localRoot, files, 'incremental', manifest).toDownload.map((f) => f.path),
        ).toContain('/www/index.php');
    });

    it('downloads everything in full mode', async () => {
        const { files } = await scanRemote([remote.client()], '/www', log);
        writeLocal('www/index.php', '<?php', new Date('2026-01-01T00:00:00Z'));
        expect(planSync(localRoot, files, 'full', new Map()).toDownload).toHaveLength(3);
    });
});

describe('deleteOrphans', () => {
    it('removes files absent from the remote set and empty directories, keeps preserved entries', () => {
        writeLocal('www/index.php', 'x');
        writeLocal('www/old/gone.php', 'x');
        writeLocal('.git/HEAD', 'ref');
        writeLocal('.gitignore', '*.mmdb');
        writeLocal('README.md', 'readme');
        writeLocal('db.sql', 'dump');
        writeLocal('.github/workflows/auto-tagged-release.yml', 'legacy');
        const deleted = deleteOrphans(localRoot, new Set(['www/index.php']));
        expect(deleted).toBe(2);
        expect(localFiles()).toEqual([
            '.git/HEAD',
            '.gitignore',
            'README.md',
            'db.sql',
            'www/index.php',
        ]);
        expect(fs.existsSync(path.join(localRoot, 'www/old'))).toBe(false);
    });

    it('clears everything but preserved entries with an empty set', () => {
        writeLocal('www/index.php', 'x');
        writeLocal('.git/HEAD', 'ref');
        expect(deleteOrphans(localRoot, new Set())).toBe(1);
        expect(localFiles()).toEqual(['.git/HEAD']);
    });
});

describe('syncFiles', () => {
    it('performs an incremental sync with orphan deletion', async () => {
        writeLocal('www/stale.php', 'x');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(stats).toEqual({
            scanned: 3,
            downloaded: 3,
            failed: 0,
            unchanged: 0,
            deleted: 1,
            listErrors: 0,
            downloadedPaths: expect.arrayContaining([
                'www/index.php',
                'www/wp-config.php',
                'www/wp-content/uploads/a.jpg',
            ]),
        });
        expect(localFiles()).toEqual([
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/uploads/a.jpg',
        ]);
        expect(fs.readFileSync(path.join(localRoot, 'www/wp-config.php'), 'utf8')).toBe('config');
    });

    it('prunes a local file under an excluded path and honours a custom list', async () => {
        remote.put('/www/wp-content/updraft/backup-uploads.zip', 'zip');
        writeLocal('www/wp-content/updraft/backup-uploads.zip', 'zip');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(stats.scanned).toBe(3);
        expect(stats.deleted).toBe(1);
        expect(localFiles()).not.toContain('www/wp-content/updraft/backup-uploads.zip');

        const custom = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: ['wp-content/uploads/'],
        });
        expect(custom.scanned).toBe(3);
        expect(localFiles()).toEqual([
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/updraft/backup-uploads.zip',
        ]);
    });

    it('skips orphan deletion when a directory could not be listed', async () => {
        writeLocal('www/stale.php', 'x');
        remote.unlistable.add('/www/wp-content');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(stats.listErrors).toBe(1);
        expect(stats.deleted).toBe(0);
        expect(localFiles()).toContain('www/stale.php');
    });

    it('fails when nothing could be listed', async () => {
        remote.unlistable.add('/www');
        await expect(
            syncFiles(remote.factory(), localRoot, '/www', {
                mode: 'incremental',
                log,
                excludes: DEFAULT_EXCLUDES,
            }),
        ).rejects.toThrow('Could not list any remote file');
    });

    it('counts failed downloads without aborting', async () => {
        remote.undownloadable.add('/www/index.php');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(stats.downloaded).toBe(2);
        expect(stats.failed).toBe(1);
    });

    it('downloads a file whose name is as long as a file name may be', async () => {
        // 255 bytes: nothing can be appended to it for the download in progress.
        const name = `${'a'.repeat(251)}.jpg`;
        remote.put(`/www/wp-content/uploads/${name}`, 'jpeg');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'full',
            log,
            excludes: DEFAULT_EXCLUDES,
        });

        expect(stats.failed).toBe(0);
        expect(localFiles()).toContain(`www/wp-content/uploads/${name}`);
    });

    it('keeps the previous copy of a file whose transfer breaks halfway', async () => {
        const options = { mode: 'incremental' as const, log, excludes: DEFAULT_EXCLUDES };
        await syncFiles(remote.factory(), localRoot, '/www', options);

        remote.put('/www/wp-config.php', 'a new and longer config', new Date('2026-02-01'));
        remote.put('/www/new.php', 'never seen before');
        remote.truncating.add('/www/wp-config.php');
        remote.truncating.add('/www/new.php');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', options);

        expect(stats.failed).toBe(2);
        expect(fs.readFileSync(path.join(localRoot, 'www/wp-config.php'), 'utf8')).toBe('config');
        // Nothing half-written is left behind, under any name.
        expect(localFiles()).toEqual([
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/uploads/a.jpg',
        ]);

        remote.truncating.clear();
        const retry = await syncFiles(remote.factory(), localRoot, '/www', options);
        expect(retry.downloaded).toBe(2);
        expect(fs.readFileSync(path.join(localRoot, 'www/wp-config.php'), 'utf8')).toBe(
            'a new and longer config',
        );
    });

    it('refuses a full download that could not fetch every file', async () => {
        remote.undownloadable.add('/www/index.php');
        await expect(
            syncFiles(remote.factory(), localRoot, '/www', {
                mode: 'full',
                log,
                excludes: DEFAULT_EXCLUDES,
            }),
        ).rejects.toThrow('Full download aborted: 1 files could not be downloaded');
    });

    it('wipes the local tree before a full download', async () => {
        writeLocal('www/stale.php', 'x');
        writeLocal('.git/HEAD', 'ref');
        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'full',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(stats.deleted).toBe(1);
        expect(stats.downloaded).toBe(3);
        expect(localFiles()).toEqual([
            '.git/HEAD',
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/uploads/a.jpg',
        ]);
    });

    it('refuses a full download with a partial listing', async () => {
        writeLocal('www/keep.php', 'x');
        remote.unlistable.add('/www/wp-content');
        await expect(
            syncFiles(remote.factory(), localRoot, '/www', {
                mode: 'full',
                log,
                excludes: DEFAULT_EXCLUDES,
            }),
        ).rejects.toThrow('Full download aborted');
        expect(localFiles()).toContain('www/keep.php');
    });

    it('closes every connection, even when the sync fails', async () => {
        let closed = 0;
        const factory: RemoteClientFactory = {
            poolSize: 2,
            create: async () => {
                const client = remote.client();
                return {
                    ...client,
                    close: async () => {
                        closed++;
                    },
                };
            },
        };
        remote.unlistable.add('/www');
        await expect(
            syncFiles(factory, localRoot, '/www', {
                mode: 'incremental',
                log,
                excludes: DEFAULT_EXCLUDES,
            }),
        ).rejects.toThrow();
        expect(closed).toBe(2);
    });
});

describe('manifest', () => {
    it('is written by a sync and spares the next one from the dates on disk', async () => {
        await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect([...readManifest(localRoot).keys()]).toEqual([
            'www/index.php',
            'www/wp-config.php',
            'www/wp-content/uploads/a.jpg',
        ]);
        expect(readManifest(localRoot).get('www/index.php')).toEqual({
            size: 5,
            mtimeMs: Date.parse('2026-01-01T00:00:00Z'),
        });

        // Every local file dated before the remote, as in an old clone brought up to date by git.
        for (const relPath of localFiles()) {
            const old = new Date('2025-01-01T00:00:00Z');
            fs.utimesSync(path.join(localRoot, relPath), old, old);
        }
        const again = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });
        expect(again.downloaded).toBe(0);
    });

    it('keeps the previous entry of a file that failed and of a folder that could not be listed', async () => {
        remote.put('/www/wp-content/plugins/p.php', 'plugin');
        writeLocal('www/wp-content/plugins/p.php', 'plugin');
        writeLocal('www/wp-config.php', 'config');
        writeManifest(
            localRoot,
            new Map([
                ['www/wp-config.php', { size: 6, mtimeMs: 1 }],
                ['www/wp-content/plugins/p.php', { size: 6, mtimeMs: 2 }],
            ]),
        );
        remote.undownloadable.add('/www/wp-config.php');
        remote.unlistable.add('/www/wp-content/plugins');

        const stats = await syncFiles(remote.factory(), localRoot, '/www', {
            mode: 'incremental',
            log,
            excludes: DEFAULT_EXCLUDES,
        });

        expect(stats.failed).toBe(1);
        const manifest = readManifest(localRoot);
        expect(manifest.get('www/wp-config.php')).toEqual({ size: 6, mtimeMs: 1 });
        expect(manifest.get('www/wp-content/plugins/p.php')).toEqual({ size: 6, mtimeMs: 2 });
        expect(manifest.has('www/index.php')).toBe(true);
    });

    it('skips a malformed line', () => {
        fs.writeFileSync(
            path.join(localRoot, MANIFEST_FILE),
            '["www/a.php",1,2]\n["www/b.php",3\n["www/c.php",4,null]\n',
        );
        expect([...readManifest(localRoot)]).toEqual([
            ['www/a.php', { size: 1, mtimeMs: 2 }],
            ['www/c.php', { size: 4, mtimeMs: null }],
        ]);
    });
});
