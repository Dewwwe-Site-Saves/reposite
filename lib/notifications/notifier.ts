import { ACTIVE_STATUSES, INTERRUPTED_MESSAGE, type JobKind } from '../constants';
import {
    createAlert,
    getMailConfig,
    getSettings,
    listPendingInventoryChanges,
    recordAlertMail,
} from '../db';
import { errorMessage } from '../engine/cancel';
import { appUrl } from '../env';
import { events, type DoneEvent } from '../jobs/queue';
import { prisma } from '../prisma';
import { sendMail, type MailSender, type SendResult } from './mailer';
import { failureMail, interruptedMail, inventoryChangesMail } from './templates';

/**
 * Turns queue outcomes into alerts, and alerts into mails. `start` subscribes once to the queue's `done` event (process-wide flag, like the queue itself); the boot hook calls it. The alert is written first, whatever the switches say: they decide about the mail alone. A mail that cannot be sent never affects a run: the reason goes to the console and onto the alert, where the Alerts page shows it. The mail of a failure is not tried again; the recap of the inventory changes is, since its alerts wait for the next one.
 */

interface NotifierState {
    started: boolean;
    /** Recaps go out one at a time: two jobs ending together would each find the same alerts waiting. */
    recap: Promise<unknown>;
}

const globalForNotifier = globalThis as unknown as { backupNotifier?: NotifierState };
const state = (globalForNotifier.backupNotifier ??= { started: false, recap: Promise.resolve() });

export function start(): void {
    if (state.started) return;
    state.started = true;
    events.on('done', (event: DoneEvent) => {
        if (event.status === 'error') {
            notifyJobFailed(event.jobId).catch((error) => {
                console.error(`[notify] job ${event.jobId}: ${errorMessage(error)}`);
            });
        }
        const recap = () =>
            recapWhenIdle().catch((error) => {
                console.error(`[notify] inventory changes: ${errorMessage(error)}`);
            });
        state.recap = state.recap.then(recap, recap);
    });
}

/** The recap waits for the queue to empty, so the inventories of a night make one mail and not one each. */
async function recapWhenIdle(): Promise<void> {
    const active = await prisma.job.count({ where: { status: { in: [...ACTIVE_STATUSES] } } });
    if (active === 0) await notifyInventoryChanges();
}

/**
 * Raises the alert of one failed job and mails it. Every failed backup is an alert, mailed under `Settings.notifyOnError`. An inventory runs every day, so only the first failure of a series is one, mailed under `Settings.notifyOnInventoryError`: nothing is raised while the site's previous inventory run had failed too. Returns whether a mail left: false with the switch off, the SMTP block incomplete or a send that failed (the alert is there in all three cases), and false with no alert at all for a repeated inventory failure or a row that is gone (the site was deleted during the run).
 */
export async function notifyJobFailed(
    jobId: number,
    send: MailSender = sendMail,
): Promise<boolean> {
    const job = await prisma.job.findUnique({
        where: { id: jobId },
        include: { site: { select: { id: true, domain: true } } },
    });
    if (!job || job.status !== 'error') return false;
    const kind = job.kind as JobKind;
    if (kind === 'inventory' && (await previousInventoryFailed(job.siteId, job.id))) return false;

    const settings = await getSettings();
    const wanted = kind === 'inventory' ? settings.notifyOnInventoryError : settings.notifyOnError;
    const config = wanted ? await getMailConfig(settings) : null;
    const alertId = await createAlert({
        siteId: job.siteId,
        jobId: job.id,
        type: kind === 'inventory' ? 'inventory-failed' : 'backup-failed',
        message: job.errorMessage,
        mailStatus: config ? 'pending' : 'none',
    });
    if (!config) return false;

    return deliver([alertId], `${kind} ${jobId}`, 'failed', () =>
        send(
            config,
            failureMail({
                kind,
                domain: job.site.domain,
                siteId: job.site.id,
                jobId: job.id,
                triggerType: job.triggerType,
                startedAt: job.startedAt,
                finishedAt: job.finishedAt,
                durationMs: job.durationMs,
                errorMessage: job.errorMessage,
                log: job.log,
                appUrl: appUrl(),
                timeZone: process.env.TZ || undefined,
            }),
        ),
    );
}

/**
 * One mail for every inventory change no mail has carried yet, site by site. Mailed under `Settings.notifyOnInventoryChange`; `start` calls it each time the queue empties. A recap that cannot be sent leaves its alerts waiting for the next one, with the reason on them. Alerts still waiting when the switch has been turned off are settled without a mail. Returns whether a mail left.
 */
export async function notifyInventoryChanges(send: MailSender = sendMail): Promise<boolean> {
    const pending = await listPendingInventoryChanges();
    if (pending.length === 0) return false;
    const alertIds = pending.map((alert) => alert.id);
    const settings = await getSettings();
    const config = settings.notifyOnInventoryChange ? await getMailConfig(settings) : null;
    if (!config) {
        await recordAlertMail(alertIds, 'none');
        return false;
    }

    // Two alerts of one site (a recap that failed in between) read as one list, oldest change first.
    const sites = new Map<
        number,
        { siteId: number; domain: string; changes: (typeof pending)[number]['changes'] }
    >();
    for (const alert of pending) {
        const site = sites.get(alert.site.id);
        if (site) site.changes.push(...alert.changes);
        else {
            sites.set(alert.site.id, {
                siteId: alert.site.id,
                domain: alert.site.domain,
                changes: [...alert.changes],
            });
        }
    }
    return deliver(alertIds, 'inventory changes', 'pending', () =>
        send(
            config,
            inventoryChangesMail({
                sites: [...sites.values()].sort((a, b) => a.domain.localeCompare(b.domain, 'en')),
                appUrl: appUrl(),
            }),
        ),
    );
}

/** Sends the mail that carries these alerts and writes on them what became of it: `sent`, or `onFailure` with the reason. Never rejects for a mail that could not be sent. */
async function deliver(
    alertIds: number[],
    what: string,
    onFailure: 'failed' | 'pending',
    send: () => Promise<SendResult>,
): Promise<boolean> {
    let error: string | null = null;
    try {
        logResult(what, await send());
    } catch (cause) {
        error = errorMessage(cause);
        console.error(`[notify] ${what}: mail not sent: ${error}`);
    }
    await recordAlertMail(alertIds, error === null ? 'sent' : onFailure, error);
    return error === null;
}

/** The inventory run of the site that finished just before this one, aside from the cancelled ones and those a restart interrupted: they say nothing about the site. */
async function previousInventoryFailed(siteId: number, jobId: number): Promise<boolean> {
    const previous = await prisma.job.findFirst({
        where: {
            siteId,
            kind: 'inventory',
            id: { lt: jobId },
            status: { in: ['success', 'error'] },
            // Spelled with the null case: `not` alone leaves out the rows without a message, every success among them.
            OR: [{ errorMessage: null }, { errorMessage: { not: INTERRUPTED_MESSAGE } }],
        },
        orderBy: { id: 'desc' },
        select: { status: true },
    });
    return previous?.status === 'error';
}

/** Partial refusals do not reject the send: they are only visible here. */
function logResult(what: string, result: SendResult): void {
    if (result.rejected.length > 0) {
        console.warn(
            `[notify] ${what}: recipients refused by the server: ${result.rejected.join(', ')}`,
        );
    }
}

/** A backup the boot sweep marked as failed. */
export interface InterruptedBackup {
    jobId: number;
    siteId: number;
    domain: string;
}

/** One alert per backup the boot sweep marked as interrupted, and one mail for them all. Same gating as a failure. */
export async function notifyInterrupted(
    backups: InterruptedBackup[],
    send: MailSender = sendMail,
): Promise<boolean> {
    if (backups.length === 0) return false;
    const settings = await getSettings();
    const config = settings.notifyOnError ? await getMailConfig(settings) : null;
    const alertIds: number[] = [];
    for (const backup of backups) {
        alertIds.push(
            await createAlert({
                siteId: backup.siteId,
                jobId: backup.jobId,
                type: 'backup-interrupted',
                message: null,
                mailStatus: config ? 'pending' : 'none',
            }),
        );
    }
    if (!config) return false;

    return deliver(alertIds, 'interrupted', 'failed', () =>
        send(
            config,
            interruptedMail({
                domains: backups.map((backup) => backup.domain),
                appUrl: appUrl(),
                timeZone: process.env.TZ || undefined,
            }),
        ),
    );
}
