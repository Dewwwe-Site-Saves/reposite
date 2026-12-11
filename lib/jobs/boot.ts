import { schedule, type ScheduledTask } from 'node-cron';
import { assertEncryptionKey } from '../crypto';
import {
    deleteAlertsAcknowledgedBefore,
    failUnsentAlertMails,
    getSettings,
    seedStorageRules,
} from '../db';
import { errorMessage } from '../engine/cancel';
import * as gristPush from '../grist/push';
import * as notifier from '../notifications/notifier';
import { initDatabase, prisma } from '../prisma';
import { ACTIVE_STATUSES, INTERRUPTED_MESSAGE, JOB_KINDS, type JobKind } from '../constants';
import * as scheduler from './scheduler';

/**
 * Server start-up, called once from `instrumentation.ts`: environment checks, database pragmas, default storage rules, orphan job sweep, notifier, Grist push, scheduler, daily retention. A second call in the same process (dev hot reload) skips the sweep, the queue is still alive and its rows are not orphans.
 */

/** Jobs of each kind to keep per site whatever their age. */
export const RETENTION_KEEP_LAST = 5;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Runs at 04:00 in `TZ`, an hour after the default backup slot. */
const RETENTION_CRON = '0 4 * * *';

interface BootState {
    booted: boolean;
    retention: ScheduledTask | null;
}

// Process-wide, like the queue and scheduler state: the boot hook and the route bundles may not share a module instance.
const globalForBoot = globalThis as unknown as { backupBoot?: BootState };
const state: BootState = (globalForBoot.backupBoot ??= { booted: false, retention: null });

export async function boot(): Promise<void> {
    checkEnvironment();
    await initDatabase();
    // Before the scheduler: the first backup must find the rules in place.
    const seeded = await seedStorageRules();
    if (seeded > 0) console.log(`[boot] ${seeded} default storage rule(s) added`);

    if (!state.booted) {
        // A mail that was leaving when the previous process stopped: its alert would say so for ever.
        await failUnsentAlertMails(INTERRUPTED_MESSAGE);
        const swept = await sweepInterruptedJobs();
        if (swept.length > 0) {
            console.warn(`[boot] ${swept.length} backup(s) interrupted by the last restart`);
            // In the background: the first request must not wait for the mail server.
            notifier
                .notifyInterrupted(swept)
                .catch((error) => console.error(`[notify] interrupted: ${errorMessage(error)}`));
        }
        state.booted = true;
    }

    notifier.start();
    gristPush.start();
    await scheduler.reload();

    await state.retention?.destroy();
    state.retention = schedule(RETENTION_CRON, runRetention, {
        timezone: process.env.TZ || undefined,
    });
    // Catch-up run in the background: the first request must not wait for the deletions.
    void runRetention();
}

/** Drops the retention task and the scheduler. Tests and graceful shutdown. */
export async function shutdown(): Promise<void> {
    await state.retention?.destroy();
    state.retention = null;
    await scheduler.stop();
}

/** Production refuses to start without its secrets; development gets a warning. */
export function checkEnvironment(): void {
    const missing = ['ENCRYPTION_KEY', 'SESSION_SECRET'].filter((name) => !process.env[name]);
    if (missing.length === 0) {
        assertEncryptionKey();
        return;
    }
    const message = `Missing environment variable(s): ${missing.join(', ')}`;
    if (process.env.NODE_ENV === 'production') throw new Error(message);
    console.warn(`[boot] ${message}`);
}

/** Rows still `pending` or `running` at start-up belonged to the previous process: nothing will ever finish them. Returns each backup swept, for the alert and its mail: an interrupted inventory is failed like the others but is not worth telling, the next one replaces it. */
export async function sweepInterruptedJobs(): Promise<notifier.InterruptedBackup[]> {
    const rows = await prisma.job.findMany({
        where: { status: { in: [...ACTIVE_STATUSES] } },
        select: { id: true, kind: true, siteId: true, site: { select: { domain: true } } },
        orderBy: { id: 'asc' },
    });
    if (rows.length === 0) return [];
    await prisma.job.updateMany({
        where: { id: { in: rows.map((row) => row.id) } },
        data: {
            status: 'error',
            finishedAt: new Date(),
            errorMessage: INTERRUPTED_MESSAGE,
        },
    });
    return rows
        .filter((row) => row.kind === 'backup')
        .map((row) => ({ jobId: row.id, siteId: row.siteId, domain: row.site.domain }));
}

/** Deletes the jobs older than their kind allows (`Settings.retentionDays` for backups, `Settings.inventoryRetentionDays` for inventories), always keeping the last `RETENTION_KEEP_LAST` of each kind per site and never an active one. Returns the number of rows deleted. */
export async function pruneJobs(now = new Date()): Promise<number> {
    const settings = await getSettings();
    const retention: Record<JobKind, number> = {
        backup: settings.retentionDays,
        inventory: settings.inventoryRetentionDays,
    };
    const sites = await prisma.site.findMany({ select: { id: true } });

    let deleted = 0;
    for (const site of sites) {
        for (const kind of JOB_KINDS) {
            const kept = await prisma.job.findMany({
                where: { siteId: site.id, kind },
                orderBy: { id: 'desc' },
                take: RETENTION_KEEP_LAST,
                select: { id: true },
            });
            const { count } = await prisma.job.deleteMany({
                where: {
                    siteId: site.id,
                    kind,
                    id: { notIn: kept.map((job) => job.id) },
                    status: { notIn: [...ACTIVE_STATUSES] },
                    queuedAt: { lt: new Date(now.getTime() - retention[kind] * DAY_MS) },
                },
            });
            deleted += count;
        }
    }
    return deleted;
}

/** Deletes the alerts acknowledged longer ago than backups are kept (`Settings.retentionDays`), with their inventory changes. An alert nobody acknowledged stays, whatever its age. */
export async function pruneAlerts(now = new Date()): Promise<number> {
    const { retentionDays } = await getSettings();
    return deleteAlertsAcknowledgedBefore(new Date(now.getTime() - retentionDays * DAY_MS));
}

async function runRetention(): Promise<void> {
    try {
        const deleted = await pruneJobs();
        if (deleted > 0) console.log(`[retention] deleted ${deleted} old job(s)`);
        const alerts = await pruneAlerts();
        if (alerts > 0) console.log(`[retention] deleted ${alerts} old alert(s)`);
    } catch (error) {
        console.error(`[retention] ${errorMessage(error)}`);
    }
}
