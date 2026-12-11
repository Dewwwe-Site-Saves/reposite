import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { abortable, isCancellation } from '../engine/cancel';
import type { Inventory, InventoryOptions, InventoryResult } from '../engine/inventory';
import type { BackupOptions, BackupResult, LogEntry, StorageReport } from '../engine/types';
import { setupTestDatabase } from '../testing/db';
import type { DoneEvent, LogEvent, StatusEvent } from './queue';

// The engine is replaced by a fake that logs one line, then waits until the test releases it.
// Everything else — Prisma, the crypto helpers, the config loaders — runs for real on a
// throwaway SQLite database, so the database must be in place before those modules load.
const { engine } = vi.hoisted(() => ({
    engine: {
        gates: [] as (() => void)[],
        calls: [] as BackupOptions[],
        outcome: 'success' as BackupResult['status'],
        /** What the next backup reports having read from the synced files. */
        inventory: null as Inventory | null,
        /** Outcome of the next inventory run: an inventory, or the error it fails with. */
        inventoryRun: null as Inventory | Error | null,
        inventoryRuns: 0,
        /** What the next backup reports about its local copy. */
        storage: null as StorageReport | null,
    },
}));

vi.mock('../engine/backup', () => ({
    runBackup: async (
        _site: unknown,
        _github: unknown,
        _sharepoint: unknown,
        options: BackupOptions,
    ): Promise<BackupResult> => {
        engine.calls.push(options);
        const startedAt = new Date();
        options.onLog?.({ time: startedAt.toISOString(), level: 'info', msg: 'fake run' });
        let status = engine.outcome;
        try {
            await abortable(
                new Promise<void>((resolve) => engine.gates.push(resolve)),
                options.signal,
            );
        } catch (error) {
            if (!isCancellation(error)) throw error;
            status = 'cancelled';
        }
        const finishedAt = new Date();
        return {
            status,
            startedAt,
            finishedAt,
            durationMs: finishedAt.getTime() - startedAt.getTime(),
            filesDownloaded: 3,
            filesUnchanged: 7,
            filesDeleted: 1,
            dumpSizeBytes: 1024,
            commitSha: status === 'success' ? 'abc123' : null,
            tag: status === 'success' ? '20260904-120000' : null,
            releaseUrl: null,
            inventory: engine.inventory,
            storage: engine.storage,
            errorMessage: status === 'success' ? null : `fake ${status}`,
            log: 'fake log',
        };
    },
}));

vi.mock('../engine/inventory', () => ({
    runInventory: async (_site: unknown, options: InventoryOptions): Promise<InventoryResult> => {
        engine.inventoryRuns++;
        const startedAt = new Date();
        options.onLog?.({ time: startedAt.toISOString(), level: 'info', msg: 'fake inventory' });
        const outcome = engine.inventoryRun;
        const failed = outcome instanceof Error;
        return {
            status: failed ? 'error' : 'success',
            startedAt,
            finishedAt: new Date(),
            durationMs: 5,
            inventory: failed ? null : outcome,
            errorMessage: failed ? outcome.message : null,
            log: 'fake inventory log',
        };
    },
}));

const { prisma, dataDir, cleanup } = await setupTestDatabase();
const { encrypt } = await import('../crypto');
const {
    addStorageRule,
    countSiteStorageRules,
    getSettings,
    getSiteStorage,
    getStorageOverview,
    getStorageRules,
    listActiveJobs,
    listAllLargeFiles,
    listGlobalStorageRules,
    saveGlobalStorageRules,
    saveSiteStorage,
    seedStorageRules,
    StorageRuleError,
} = await import('../db');
const { DEFAULT_STORAGE_RULES } = await import('../engine/storage');
const queue = await import('./queue');

let siteA: number;
let siteB: number;

async function createSite(domain: string): Promise<number> {
    const site = await prisma.site.create({
        data: {
            domain,
            repo: domain.replace(/\./g, '-'),
            repoUrl: `https://github.com/acme/${domain}.git`,
            host: 'ftp.example.com',
            port: 21,
            username: 'user',
            passwordEnc: encrypt('secret'),
        },
    });
    return site.id;
}

function releaseNext(): void {
    engine.gates.shift()!();
}

function waitDone(jobId: number): Promise<DoneEvent> {
    return new Promise((resolve) => {
        const listener = (event: DoneEvent) => {
            if (event.jobId !== jobId) return;
            queue.events.off('done', listener);
            resolve(event);
        };
        queue.events.on('done', listener);
    });
}

/** Lines buffered for a backup right now, through a throwaway subscription. */
function buffered(jobId: number): readonly LogEntry[] {
    const subscription = queue.subscribe(jobId, { onDone: () => {} });
    subscription.unsubscribe();
    return subscription.lines;
}

async function waitStarted(count: number): Promise<void> {
    await vi.waitFor(() => expect(engine.calls.length).toBe(count));
}

beforeAll(async () => {
    siteA = await createSite('a.example.com');
    siteB = await createSite('b.example.com');
});

afterAll(cleanup);

beforeEach(async () => {
    engine.gates = [];
    engine.calls = [];
    engine.outcome = 'success';
    engine.inventory = null;
    engine.inventoryRun = null;
    engine.inventoryRuns = 0;
    engine.storage = null;
    await prisma.alert.deleteMany();
    await prisma.job.deleteMany();
    await prisma.siteComponent.deleteMany();
    await prisma.siteWatchedPath.deleteMany();
    // A site that was never inventoried: the first reading of a test has nothing to be compared with.
    await prisma.site.updateMany({ data: { inventoryAt: null, watchRevision: 0 } });
    await getSettings();
    await prisma.settings.update({
        where: { id: 1 },
        data: {
            concurrency: 2,
            githubEmail: 'bot@example.com',
            githubTokenEnc: encrypt('tok'),
            notifyOnInventoryChange: false,
        },
    });
});

describe('enqueue', () => {
    it('creates the pending row and rejects a second active backup for the same site', async () => {
        const id = await queue.enqueue(siteA, { fullDownload: true });
        const row = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(row).toMatchObject({ siteId: siteA, fullDownload: true, skipGit: false });

        await waitStarted(1);
        await expect(queue.enqueue(siteA)).rejects.toBeInstanceOf(queue.JobConflictError);
        const other = await queue.enqueue(siteB);
        expect(other).toBeGreaterThan(id);

        await waitStarted(2);
        releaseNext();
        releaseNext();
        await Promise.all([waitDone(id), waitDone(other)]);
    });

    it('rejects an unknown site', async () => {
        await expect(queue.enqueue(999999)).rejects.toThrow('Site not found');
    });
});

describe('worker', () => {
    it('runs the job and stores the engine result', async () => {
        const logs: LogEvent[] = [];
        const onLog = (event: LogEvent) => logs.push(event);
        queue.events.on('log', onLog);

        const id = await queue.enqueue(siteA, { skipGit: true, triggerType: 'scheduled' });
        await waitStarted(1);

        const running = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(running.status).toBe('running');
        expect(running.startedAt).not.toBeNull();
        expect(engine.calls[0]).toMatchObject({
            skipGit: true,
            fullDownload: false,
            triggerType: 'scheduled',
        });
        expect(engine.calls[0].localRoot).toBe(path.join(dataDir, 'files', 'a-example-com'));
        expect(buffered(id)).toEqual([expect.objectContaining({ msg: 'fake run' })]);
        expect(await listActiveJobs()).toEqual([
            { id, siteId: siteA, domain: 'a.example.com', kind: 'backup', status: 'running' },
        ]);

        releaseNext();
        const done = await waitDone(id);
        queue.events.off('log', onLog);

        expect(done.status).toBe('success');
        expect(logs).toEqual([{ jobId: id, entry: expect.objectContaining({ msg: 'fake run' }) }]);
        expect(buffered(id)).toEqual([]);
        const stored = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(stored).toMatchObject({
            status: 'success',
            filesDownloaded: 3,
            filesUnchanged: 7,
            filesDeleted: 1,
            dumpSizeBytes: 1024,
            commitSha: 'abc123',
            tag: '20260904-120000',
            errorMessage: null,
            log: 'fake log',
        });
        expect(stored.finishedAt).not.toBeNull();
        expect(await listActiveJobs()).toEqual([]);
    });

    it('copies an error outcome as-is', async () => {
        engine.outcome = 'error';
        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        releaseNext();
        expect((await waitDone(id)).status).toBe('error');
        const stored = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(stored).toMatchObject({ status: 'error', errorMessage: 'fake error' });
    });

    it('respects Settings.concurrency, oldest first', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { concurrency: 1 } });
        const first = await queue.enqueue(siteA);
        const second = await queue.enqueue(siteB);
        await waitStarted(1);

        const statuses = async () => (await listActiveJobs()).map((b) => [b.id, b.status] as const);
        expect(await statuses()).toEqual([
            [first, 'running'],
            [second, 'pending'],
        ]);

        releaseNext();
        await waitDone(first);
        await waitStarted(2);
        expect(await statuses()).toEqual([[second, 'running']]);

        releaseNext();
        await waitDone(second);
        expect(await statuses()).toEqual([]);
    });

    it('fails the job when GitHub is not configured, keeping the log', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { githubTokenEnc: null } });
        const id = await queue.enqueue(siteA);
        const done = await waitDone(id);
        expect(done.status).toBe('error');
        expect(engine.calls).toHaveLength(0);

        const stored = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(stored.status).toBe('error');
        expect(stored.errorMessage).toMatch(/GitHub token/);
        expect(stored.log).toMatch(/\[error\] GitHub token/);
    });
});

describe('inventory', () => {
    /** A component as an inventory change names it. */
    const change = (component: Inventory['components'][number]) => ({
        type: component.type,
        ref: component.slug,
        name: component.name,
        version: component.version,
    });

    const inventory: Inventory = {
        cms: 'wordpress',
        version: '6.4.3',
        components: [
            { type: 'plugin', slug: 'forms', name: 'Forms', version: '2.1.0' },
            { type: 'theme', slug: 'classic', name: 'Classic', version: null },
        ],
        watched: null,
    };

    const seo = { type: 'plugin', slug: 'seo', name: 'SEO Pack', version: '21.5' } as const;
    const index = { path: 'index.php', type: 'file' } as const;
    const shell = { path: 'wp-content/uploads/shell.php', type: 'file' } as const;

    /** Runs one inventory job that reads `read` and returns its id. */
    async function runInventoryOf(siteId: number, read: Inventory): Promise<number> {
        engine.inventoryRun = read;
        const id = await queue.enqueue(siteId, { kind: 'inventory' });
        await waitDone(id);
        return id;
    }

    function watchedPaths(siteId: number) {
        return prisma.siteWatchedPath.findMany({
            where: { siteId },
            orderBy: { path: 'asc' },
            select: { path: true, type: true },
        });
    }

    function changeAlerts() {
        return prisma.alert.findMany({
            orderBy: { id: 'asc' },
            select: {
                siteId: true,
                jobId: true,
                type: true,
                message: true,
                mailStatus: true,
                changes: {
                    orderBy: { id: 'asc' },
                    select: { action: true, type: true, ref: true, name: true, version: true },
                },
            },
        });
    }

    async function stored(siteId: number) {
        const site = await prisma.site.findUniqueOrThrow({
            where: { id: siteId },
            select: { cms: true, cmsVersion: true, inventoryAt: true },
        });
        const components = await prisma.siteComponent.findMany({
            where: { siteId },
            orderBy: { id: 'asc' },
            select: { type: true, slug: true, name: true, version: true },
        });
        return { site, components };
    }

    it('runs an inventory job through its own engine and stores what it read', async () => {
        engine.inventoryRun = inventory;
        const id = await queue.enqueue(siteA, { kind: 'inventory', triggerType: 'scheduled' });
        await waitDone(id);

        expect(engine.inventoryRuns).toBe(1);
        expect(engine.calls).toHaveLength(0);
        const row = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(row).toMatchObject({
            kind: 'inventory',
            status: 'success',
            triggerType: 'scheduled',
            durationMs: 5,
            log: 'fake inventory log',
            filesDownloaded: null,
            commitSha: null,
        });
        const { site, components } = await stored(siteA);
        expect(site).toMatchObject({ cms: 'wordpress', cmsVersion: '6.4.3' });
        expect(site.inventoryAt).toEqual(row.finishedAt);
        expect(components).toEqual(inventory.components);
    });

    it('needs no GitHub configuration', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { githubTokenEnc: null } });
        engine.inventoryRun = inventory;
        const id = await queue.enqueue(siteA, { kind: 'inventory' });

        expect((await waitDone(id)).status).toBe('success');
    });

    it('keeps the stored inventory when a run fails', async () => {
        engine.inventoryRun = inventory;
        await waitDone(await queue.enqueue(siteA, { kind: 'inventory' }));
        const before = await stored(siteA);

        engine.inventoryRun = new Error('Transfer failed');
        const id = await queue.enqueue(siteA, { kind: 'inventory' });

        expect((await waitDone(id)).status).toBe('error');
        expect(await prisma.job.findUniqueOrThrow({ where: { id } })).toMatchObject({
            status: 'error',
            errorMessage: 'Transfer failed',
        });
        expect(await stored(siteA)).toEqual(before);
    });

    it('replaces the components as a whole at each complete inventory', async () => {
        engine.inventoryRun = inventory;
        await waitDone(await queue.enqueue(siteA, { kind: 'inventory' }));

        engine.inventoryRun = {
            ...inventory,
            version: '6.5',
            components: [{ type: 'plugin', slug: 'forms', name: 'Forms', version: '2.2.0' }],
        };
        await waitDone(await queue.enqueue(siteA, { kind: 'inventory' }));

        const { site, components } = await stored(siteA);
        expect(site.cmsVersion).toBe('6.5');
        expect(components).toEqual([
            { type: 'plugin', slug: 'forms', name: 'Forms', version: '2.2.0' },
        ]);
    });

    it('raises no alert for the first inventory of a site, and stores its watched paths', async () => {
        await runInventoryOf(siteA, { ...inventory, watched: [index] });

        expect(await changeAlerts()).toEqual([]);
        expect(await watchedPaths(siteA)).toEqual([index]);
    });

    it('raises one alert with what appeared and what went since the previous inventory', async () => {
        await runInventoryOf(siteA, { ...inventory, watched: [index] });
        const id = await runInventoryOf(siteA, {
            ...inventory,
            components: [inventory.components[0]!, seo],
            watched: [index, shell],
        });

        expect(await changeAlerts()).toEqual([
            {
                siteId: siteA,
                jobId: id,
                type: 'inventory-changed',
                message: null,
                mailStatus: 'none',
                changes: [
                    { action: 'added', ...change(seo) },
                    { action: 'removed', ...change(inventory.components[1]!) },
                    { action: 'added', type: 'file', ref: shell.path, name: null, version: null },
                ],
            },
        ]);
        expect(await watchedPaths(siteA)).toEqual([index, shell]);
    });

    it('leaves the alert waiting for the recap mail when its switch is on', async () => {
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnInventoryChange: true },
        });
        await runInventoryOf(siteA, inventory);
        await runInventoryOf(siteA, { ...inventory, components: [] });

        expect(await changeAlerts()).toMatchObject([{ mailStatus: 'pending' }]);
    });

    it('raises nothing for an inventory that only moved a version', async () => {
        await runInventoryOf(siteA, { ...inventory, watched: [index] });
        await runInventoryOf(siteA, {
            ...inventory,
            version: '6.5',
            components: inventory.components.map((component) => ({ ...component, version: '9' })),
            watched: [index],
        });

        expect(await changeAlerts()).toEqual([]);
    });

    it('stores a first list of watched paths without calling it a change', async () => {
        // An inventory from before the paths were watched, or one a backup read.
        await runInventoryOf(siteA, inventory);
        await runInventoryOf(siteA, { ...inventory, watched: [index, shell] });

        expect(await changeAlerts()).toEqual([]);
        expect(await watchedPaths(siteA)).toEqual([index, shell]);

        // From then on they are compared.
        await runInventoryOf(siteA, { ...inventory, watched: [index] });
        expect(await changeAlerts()).toMatchObject([
            { changes: [{ action: 'removed', type: 'file', ref: shell.path }] },
        ]);
    });

    it('keeps the watched paths when a backup reads the inventory, and still compares the components', async () => {
        await runInventoryOf(siteB, { ...inventory, watched: [index] });
        engine.inventory = { ...inventory, components: [inventory.components[0]!] };
        const id = await queue.enqueue(siteB);
        await waitStarted(1);
        releaseNext();
        await waitDone(id);

        expect(await watchedPaths(siteB)).toEqual([index]);
        expect(await changeAlerts()).toMatchObject([
            { jobId: id, changes: [{ action: 'removed', type: 'theme', ref: 'classic' }] },
        ]);
    });

    it('stores the inventory a backup read from the synced files, whatever its outcome', async () => {
        engine.inventory = inventory;
        engine.outcome = 'error';
        const id = await queue.enqueue(siteB);
        await waitStarted(1);
        releaseNext();

        expect((await waitDone(id)).status).toBe('error');
        const { site, components } = await stored(siteB);
        expect(site.cmsVersion).toBe('6.4.3');
        expect(components).toHaveLength(2);
    });

    it('refuses a second job on a site whatever the kinds', async () => {
        const backup = await queue.enqueue(siteA);
        await waitStarted(1);

        await expect(queue.enqueue(siteA, { kind: 'inventory' })).rejects.toBeInstanceOf(
            queue.JobConflictError,
        );
        releaseNext();
        await waitDone(backup);
    });
});

describe('cancel', () => {
    it('cancels a pending backup immediately', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { concurrency: 1 } });
        const first = await queue.enqueue(siteA);
        const second = await queue.enqueue(siteB);
        await waitStarted(1);

        const done = waitDone(second);
        expect(await queue.cancel(second)).toBe(true);
        expect((await done).status).toBe('cancelled');
        const stored = await prisma.job.findUniqueOrThrow({ where: { id: second } });
        expect(stored).toMatchObject({ status: 'cancelled', errorMessage: 'Cancelled by user' });
        expect(stored.finishedAt).not.toBeNull();

        releaseNext();
        await waitDone(first);
        // The cancelled row was never claimed by the worker.
        expect(engine.calls).toHaveLength(1);
    });

    it('aborts a running backup and lets the engine set the final status', async () => {
        const id = await queue.enqueue(siteA);
        await waitStarted(1);

        expect(await queue.cancel(id)).toBe(true);
        expect(engine.calls[0].signal?.aborted).toBe(true);
        expect((await waitDone(id)).status).toBe('cancelled');
        const stored = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(stored).toMatchObject({ status: 'cancelled', errorMessage: 'fake cancelled' });
    });

    it('returns false for finished or unknown backups', async () => {
        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        releaseNext();
        await waitDone(id);

        expect(await queue.cancel(id)).toBe(false);
        expect(await queue.cancel(999999)).toBe(false);
    });
});

describe('subscribe', () => {
    it('replays the buffer, then forwards log and done for that backup only', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { concurrency: 1 } });
        const first = await queue.enqueue(siteA);
        const second = await queue.enqueue(siteB);
        await waitStarted(1);

        const seen: string[] = [];
        const subscription = queue.subscribe(second, {
            onLog: (entry) => seen.push(`log:${entry.msg}`),
            onStatus: (event) => seen.push(`status:${event.status}`),
            onDone: (status) => seen.push(`done:${status}`),
        });
        expect(subscription.lines).toEqual([]);

        releaseNext();
        await waitDone(first);
        await waitStarted(2);
        releaseNext();
        await waitDone(second);

        expect(seen).toEqual(['status:running', 'log:fake run', 'done:success']);
        expect(queue.events.listenerCount('done')).toBe(0);
    });

    it('keeps a listener that throws away from the run and from the other listeners', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const jobId = await queue.enqueue(siteA);
        const seen: string[] = [];
        queue.subscribe(jobId, {
            onLog: () => {
                throw new Error('stream closed');
            },
            onDone: () => {
                throw new Error('stream closed');
            },
        });
        queue.subscribe(jobId, {
            onLog: (entry) => seen.push(`log:${entry.msg}`),
            onDone: (status) => seen.push(`done:${status}`),
        });
        await waitStarted(1);
        releaseNext();
        await waitDone(jobId);

        expect(seen).toEqual(['log:fake run', 'done:success']);
        expect((await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).status).toBe(
            'success',
        );
        expect(errors).toHaveBeenCalledWith('[queue] a log listener threw: stream closed');
        errors.mockRestore();
    });

    it('emits status with the claim time', async () => {
        const before = Date.now();
        const statuses: StatusEvent[] = [];
        const onStatus = (event: StatusEvent) => statuses.push(event);
        queue.events.on('status', onStatus);

        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        queue.events.off('status', onStatus);

        expect(statuses).toEqual([{ jobId: id, status: 'running', startedAt: expect.any(String) }]);
        expect(Date.parse(statuses[0].startedAt)).toBeGreaterThanOrEqual(before);
        const row = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(row.startedAt?.toISOString()).toBe(statuses[0].startedAt);

        releaseNext();
        await waitDone(id);
    });
});

describe('log lines', () => {
    it('are the LogEntry objects forwarded by the engine', async () => {
        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        const lines = buffered(id);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ level: 'info', msg: 'fake run' });
        releaseNext();
        await waitDone(id);
    });
});

describe('storage', () => {
    beforeEach(async () => {
        await prisma.storageRule.deleteMany();
        await prisma.siteLargeFile.deleteMany();
    });

    it('seeds the defaults once and keeps an edited or switched-off default as it is', async () => {
        expect(await seedStorageRules()).toBe(DEFAULT_STORAGE_RULES.length);
        await prisma.storageRule.update({
            where: { defaultKey: 'cache' },
            data: { pattern: 'wp-content/cache/pages/', enabled: false },
        });
        await prisma.storageRule.delete({ where: { defaultKey: 'litespeed' } });

        expect(await seedStorageRules()).toBe(1);
        const cache = await prisma.storageRule.findUniqueOrThrow({
            where: { defaultKey: 'cache' },
        });
        expect(cache).toMatchObject({ pattern: 'wp-content/cache/pages/', enabled: false });
        expect(await prisma.storageRule.count()).toBe(DEFAULT_STORAGE_RULES.length);
    });

    it('saves the rules for every site as a whole, and refuses to delete a default one', async () => {
        await seedStorageRules();
        const listed = await listGlobalStorageRules();
        const cache = listed.find((rule) => rule.default?.pattern === 'wp-content/cache/')!;
        expect(cache).toMatchObject({ enabled: true, category: 'Caches' });

        const inputs = listed.map(({ default: _seed, ...rule }) => rule);
        const saved = await saveGlobalStorageRules([
            ...inputs.map((rule) =>
                rule.id === cache.id ? { ...rule, pattern: 'wp-content/cache/pages/' } : rule,
            ),
            {
                pattern: 'wp-content/uploads/wc-logs/',
                action: 'exclude',
                description: 'WooCommerce logs',
                category: 'Logs and update leftovers',
                enabled: true,
            },
        ]);
        expect(saved).toHaveLength(DEFAULT_STORAGE_RULES.length + 1);
        const edited = saved.find((rule) => rule.id === cache.id)!;
        // Edited, still known as the default it came from.
        expect(edited.pattern).toBe('wp-content/cache/pages/');
        expect(edited.default?.pattern).toBe('wp-content/cache/');

        const added = saved.at(-1)!;
        const withoutAdded = saved
            .filter((rule) => rule.id !== added.id)
            .map(({ default: _seed, ...rule }) => rule);
        expect(await saveGlobalStorageRules(withoutAdded)).toHaveLength(
            DEFAULT_STORAGE_RULES.length,
        );

        await expect(
            saveGlobalStorageRules(withoutAdded.filter((rule) => rule.id !== cache.id)),
        ).rejects.toBeInstanceOf(StorageRuleError);
        await expect(
            saveGlobalStorageRules([{ ...withoutAdded[0]!, id: 999999 }]),
        ).rejects.toBeInstanceOf(StorageRuleError);
        expect(await listGlobalStorageRules()).toHaveLength(DEFAULT_STORAGE_RULES.length);
    });

    it('resolves the rules of a site: global ones on and not switched off there, then its own', async () => {
        const global = await prisma.storageRule.create({
            data: { pattern: 'wp-content/cache/', action: 'exclude' },
        });
        const switchedOff = await prisma.storageRule.create({
            data: { pattern: '*.mp4', action: 'localOnly' },
        });
        await prisma.storageRule.create({
            data: { pattern: 'error_log', action: 'exclude', enabled: false },
        });
        await prisma.storageRule.create({
            data: { siteId: siteA, pattern: 'wp-content/uploads/2019/', action: 'exclude' },
        });
        await prisma.storageRule.create({
            data: { siteId: siteB, pattern: 'wp-content/other/', action: 'exclude' },
        });
        await prisma.storageRuleOverride.create({
            data: { siteId: siteA, ruleId: switchedOff.id },
        });

        expect(await getStorageRules(siteA)).toEqual([
            { pattern: global.pattern, action: 'exclude' },
            { pattern: 'wp-content/uploads/2019/', action: 'exclude' },
        ]);
        expect(await getStorageRules(siteB)).toEqual([
            { pattern: 'wp-content/cache/', action: 'exclude' },
            { pattern: '*.mp4', action: 'localOnly' },
            { pattern: 'wp-content/other/', action: 'exclude' },
        ]);
        await prisma.storageRuleOverride.deleteMany();
    });

    it('passes the rules to the engine and stores the report of a successful backup', async () => {
        await prisma.storageRule.create({
            data: { pattern: 'wp-content/cache/', action: 'exclude' },
        });
        await prisma.siteLargeFile.create({
            data: {
                siteId: siteA,
                path: 'www/old.zip',
                sizeBytes: 1,
                localOnly: false,
                overLimit: false,
                changed: false,
            },
        });
        engine.storage = {
            totalFiles: 15572,
            totalBytes: 3_100_000_000,
            localOnlyFiles: 1,
            localOnlyBytes: 221_000_000,
            largest: [
                {
                    path: 'www/wp-content/uploads/hero.mp4',
                    sizeBytes: 221_000_000,
                    localOnly: true,
                    overLimit: true,
                    changed: true,
                },
                {
                    path: 'db.sql',
                    sizeBytes: 66_000_000,
                    localOnly: false,
                    overLimit: false,
                    changed: true,
                },
            ],
        };

        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        expect(engine.calls[0]!.storageRules).toEqual([
            { pattern: 'wp-content/cache/', action: 'exclude' },
        ]);
        releaseNext();
        expect((await waitDone(id)).status).toBe('success');

        const row = await prisma.job.findUniqueOrThrow({ where: { id } });
        expect(row).toMatchObject({
            localCopyFiles: 15572,
            localCopyBytes: 3_100_000_000,
            localOnlyFiles: 1,
            localOnlyBytes: 221_000_000,
        });
        const files = await prisma.siteLargeFile.findMany({
            where: { siteId: siteA },
            orderBy: { sizeBytes: 'desc' },
        });
        expect(files.map((file) => [file.path, file.sizeBytes, file.overLimit])).toEqual([
            ['www/wp-content/uploads/hero.mp4', 221_000_000, true],
            ['db.sql', 66_000_000, false],
        ]);
    });

    it('keeps the list of the last successful backup when a run fails after the sync', async () => {
        await prisma.siteLargeFile.create({
            data: {
                siteId: siteA,
                path: 'www/kept.zip',
                sizeBytes: 5,
                localOnly: false,
                overLimit: false,
                changed: false,
            },
        });
        engine.outcome = 'error';
        engine.storage = {
            totalFiles: 2,
            totalBytes: 30,
            localOnlyFiles: 0,
            localOnlyBytes: 0,
            largest: [
                {
                    path: 'www/new.zip',
                    sizeBytes: 20,
                    localOnly: false,
                    overLimit: false,
                    changed: true,
                },
            ],
        };
        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        releaseNext();
        expect((await waitDone(id)).status).toBe('error');

        // The totals stay on the row of the run, the pages only read those of successful ones.
        expect(await prisma.job.findUniqueOrThrow({ where: { id } })).toMatchObject({
            localCopyFiles: 2,
            localCopyBytes: 30,
        });
        const files = await prisma.siteLargeFile.findMany({ where: { siteId: siteA } });
        expect(files.map((file) => file.path)).toEqual(['www/kept.zip']);
    });

    it('leaves the large files alone when a run stopped before the sync', async () => {
        await prisma.siteLargeFile.create({
            data: {
                siteId: siteA,
                path: 'www/kept.zip',
                sizeBytes: 5,
                localOnly: false,
                overLimit: false,
                changed: false,
            },
        });
        engine.outcome = 'error';
        const id = await queue.enqueue(siteA);
        await waitStarted(1);
        releaseNext();
        await waitDone(id);

        expect(await prisma.job.findUniqueOrThrow({ where: { id } })).toMatchObject({
            localCopyFiles: null,
            localCopyBytes: null,
        });
        expect(await prisma.siteLargeFile.count({ where: { siteId: siteA } })).toBe(1);
    });

    it('saves the rules of a site and the global rules it switches off', async () => {
        const global = await prisma.storageRule.create({
            data: { pattern: '*.mp4', action: 'localOnly' },
        });
        const view = await saveSiteStorage(
            siteA,
            [
                {
                    pattern: 'wp-content/uploads/2019/',
                    action: 'exclude',
                    description: 'Archived elsewhere',
                    category: 'Ignored for a site',
                    enabled: true,
                },
            ],
            [global.id],
        );
        expect(view.rules).toMatchObject([
            { pattern: 'wp-content/uploads/2019/', category: null, default: null },
        ]);
        expect(view.globalRules).toMatchObject([{ id: global.id, appliesHere: false }]);
        expect(await countSiteStorageRules(siteA)).toBe(2);
        expect(await getStorageRules(siteA)).toEqual([
            { pattern: 'wp-content/uploads/2019/', action: 'exclude' },
        ]);
        expect(await getStorageRules(siteB)).toEqual([{ pattern: '*.mp4', action: 'localOnly' }]);

        // Another site's rule id is refused, as is an unknown global one.
        const other = await prisma.storageRule.create({
            data: { siteId: siteB, pattern: 'x/', action: 'exclude' },
        });
        await expect(
            saveSiteStorage(
                siteA,
                [
                    {
                        id: other.id,
                        pattern: 'x/',
                        action: 'exclude',
                        description: null,
                        category: null,
                        enabled: true,
                    },
                ],
                [],
            ),
        ).rejects.toBeInstanceOf(StorageRuleError);
        await expect(saveSiteStorage(siteA, [], [other.id])).rejects.toBeInstanceOf(
            StorageRuleError,
        );

        const cleared = await saveSiteStorage(siteA, [], []);
        expect(cleared.rules).toEqual([]);
        expect(await countSiteStorageRules(siteA)).toBe(0);
    });

    it('measures the growth against the previous backup and the one 30 days before', async () => {
        const day = 24 * 60 * 60 * 1000;
        const now = Date.now();
        const measured = (daysAgo: number, bytes: number) =>
            prisma.job.create({
                data: {
                    siteId: siteA,
                    status: 'success',
                    finishedAt: new Date(now - daysAgo * day),
                    localCopyFiles: 10,
                    localCopyBytes: bytes,
                    localOnlyFiles: 1,
                    localOnlyBytes: 5,
                },
            });
        expect((await getSiteStorage(siteA)).stats).toBeNull();

        await measured(45, 1000);
        await measured(31, 1200);
        await measured(3, 1800);
        await measured(0, 2000);
        await prisma.job.create({
            data: { siteId: siteA, status: 'error', finishedAt: new Date() },
        });
        // A cancelled run that measured a partial copy is not a reference.
        await prisma.job.create({
            data: {
                siteId: siteA,
                status: 'cancelled',
                finishedAt: new Date(now - day),
                localCopyFiles: 2,
                localCopyBytes: 300,
            },
        });

        expect((await getSiteStorage(siteA)).stats).toMatchObject({
            localCopyBytes: 2000,
            previousBytes: 1800,
            monthAgoBytes: 1200,
        });
    });

    it('adds a rule from a large file once per scope', async () => {
        const rule = {
            pattern: 'wp-content/uploads/videos/',
            action: 'localOnly' as const,
            description: null,
        };
        await addStorageRule(siteA, rule);
        await addStorageRule(null, rule);
        await expect(addStorageRule(siteA, rule)).rejects.toBeInstanceOf(StorageRuleError);
        await expect(addStorageRule(null, rule)).rejects.toBeInstanceOf(StorageRuleError);
        // Another site may have the same pattern of its own.
        await addStorageRule(siteB, rule);
        expect(await getStorageRules(siteA)).toEqual([
            { pattern: 'wp-content/uploads/videos/', action: 'localOnly' },
            { pattern: 'wp-content/uploads/videos/', action: 'localOnly' },
        ]);
    });

    it('adds up the sites for the Large files page', async () => {
        const day = 24 * 60 * 60 * 1000;
        const measure = (siteId: number, daysAgo: number, bytes: number, localOnly = 0) =>
            prisma.job.create({
                data: {
                    siteId,
                    status: 'success',
                    finishedAt: new Date(Date.now() - daysAgo * day),
                    localCopyFiles: 1,
                    localCopyBytes: bytes,
                    localOnlyFiles: localOnly ? 1 : 0,
                    localOnlyBytes: localOnly,
                },
            });
        await measure(siteA, 40, 1000);
        await measure(siteA, 0, 1500, 300);
        await measure(siteB, 0, 800);
        await prisma.siteLargeFile.createMany({
            data: [
                {
                    siteId: siteA,
                    path: 'www/a.mp4',
                    sizeBytes: 300,
                    localOnly: true,
                    overLimit: false,
                    changed: false,
                },
                {
                    siteId: siteB,
                    path: 'db.sql',
                    sizeBytes: 500,
                    localOnly: false,
                    overLimit: false,
                    changed: true,
                },
            ],
        });

        expect(await getStorageOverview()).toEqual({
            measuredSites: 2,
            localCopyBytes: 2300,
            localOnlyBytes: 300,
            localOnlyFiles: 1,
            monthGrowthBytes: 500,
            topGrowth: { domain: 'a.example.com', bytes: 500 },
        });
        const files = await listAllLargeFiles();
        expect(files.map((file) => [file.site.domain, file.path])).toEqual([
            ['b.example.com', 'db.sql'],
            ['a.example.com', 'www/a.mp4'],
        ]);
    });
});
