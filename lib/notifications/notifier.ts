import type { JobKind } from '../constants';
import { createAlert, getMailConfig, getSettings, recordAlertMail } from '../db';
import { errorMessage } from '../engine/cancel';
import { appUrl } from '../env';
import { events, type DoneEvent } from '../jobs/queue';
import { prisma } from '../prisma';
import { sendMail, type MailSender, type SendResult } from './mailer';
import { failureMail, interruptedMail } from './templates';

/**
 * Turns queue outcomes into alerts, and alerts into mails. `start` subscribes once to the queue's `done` event (process-wide flag, like the queue itself); the boot hook calls it. The alert is written first, whatever the switches say: they decide about the mail alone. A mail that cannot be sent never affects a run and is not tried again; the reason goes to the console and onto the alert, where the Alerts page shows it.
 */

const globalForNotifier = globalThis as unknown as { backupNotifier?: { started: boolean } };
const state = (globalForNotifier.backupNotifier ??= { started: false });

export function start(): void {
    if (state.started) return;
    state.started = true;
    events.on('done', (event: DoneEvent) => {
        if (event.status !== 'error') return;
        notifyJobFailed(event.jobId).catch((error) => {
            console.error(`[notify] job ${event.jobId}: ${errorMessage(error)}`);
        });
    });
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

    return deliver([alertId], `${kind} ${jobId}`, () =>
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

/** Sends the mail that carries these alerts and writes on them what became of it. Never rejects for a mail that could not be sent. */
async function deliver(
    alertIds: number[],
    what: string,
    send: () => Promise<SendResult>,
): Promise<boolean> {
    let error: string | null = null;
    try {
        logResult(what, await send());
    } catch (cause) {
        error = errorMessage(cause);
        console.error(`[notify] ${what}: mail not sent: ${error}`);
    }
    await recordAlertMail(alertIds, error);
    return error === null;
}

/** The inventory run of the site that finished just before this one, cancelled runs aside: they say nothing about the site. */
async function previousInventoryFailed(siteId: number, jobId: number): Promise<boolean> {
    const previous = await prisma.job.findFirst({
        where: {
            siteId,
            kind: 'inventory',
            id: { lt: jobId },
            status: { in: ['success', 'error'] },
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

    return deliver(alertIds, 'interrupted', () =>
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
