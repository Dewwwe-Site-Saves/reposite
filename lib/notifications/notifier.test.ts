import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupTestDatabase } from '../testing/db';
import type { Mail, MailConfig } from './mailer';

// The transport is replaced: everything else (Prisma, the crypto helpers, the settings loader) runs for real on a throwaway database.
const sent = vi.hoisted(() => [] as { config: MailConfig; mail: Mail }[]);

vi.mock('./mailer', () => ({
    sendMail: async (config: MailConfig, mail: Mail) => {
        sent.push({ config, mail });
        return { accepted: config.to, rejected: [], response: '250 OK' };
    },
}));

const { prisma, cleanup } = await setupTestDatabase();
const { encrypt } = await import('../crypto');
const queue = await import('../jobs/queue');
const notifier = await import('./notifier');

const SMTP = {
    notifyOnError: true,
    notifyTo: 'ops@example.com, me@example.com',
    smtpHost: 'smtp.example.com',
    smtpPort: 465,
    smtpSecurity: 'tls',
    smtpUser: 'mailer',
    smtpPasswordEnc: encrypt('hunter2'),
    smtpFrom: 'reposite@example.com',
};

async function createJob(status: string, kind = 'backup'): Promise<number> {
    const site = await prisma.site.upsert({
        where: { domain: 'site.test' },
        update: {},
        create: {
            domain: 'site.test',
            repo: 'site-test',
            repoUrl: 'https://github.com/acme/site-test.git',
            host: 'ftp.example.com',
            port: 21,
            username: 'user',
            passwordEnc: encrypt('secret'),
        },
    });
    const backup = await prisma.job.create({
        data: {
            siteId: site.id,
            kind,
            status,
            triggerType: 'scheduled',
            startedAt: new Date(),
            finishedAt: new Date(),
            durationMs: 1000,
            errorMessage: status === 'error' ? 'boom' : null,
            log: 'line 1\nline 2',
        },
        select: { id: true },
    });
    return backup.id;
}

/** The alerts raised so far, oldest first, without their ids and dates. */
async function alerts() {
    return prisma.alert.findMany({
        orderBy: { id: 'asc' },
        select: { jobId: true, type: true, message: true, mailStatus: true, mailError: true },
    });
}

beforeEach(async () => {
    sent.length = 0;
    await prisma.alert.deleteMany();
    await prisma.job.deleteMany();
    await prisma.settings.upsert({ where: { id: 1 }, update: SMTP, create: { id: 1, ...SMTP } });
    process.env.APP_URL = 'https://backups.example.com/';
});

afterAll(cleanup);

describe('notifyJobFailed, backup', () => {
    it('sends the failure mail with the decrypted SMTP configuration', async () => {
        const id = await createJob('error');
        expect(await notifier.notifyJobFailed(id)).toBe(true);

        expect(sent).toHaveLength(1);
        const { config, mail } = sent[0]!;
        expect(config).toEqual({
            host: 'smtp.example.com',
            port: 465,
            security: 'tls',
            user: 'mailer',
            password: 'hunter2',
            from: 'reposite@example.com',
            to: ['ops@example.com', 'me@example.com'],
        });
        expect(mail.subject).toBe('[Reposite] Backup failed: site.test');
        expect(mail.text).toContain('Error: boom');
        expect(mail.text).toContain('History: https://backups.example.com/history?siteId=');
        expect(await alerts()).toEqual([
            {
                jobId: id,
                type: 'backup-failed',
                message: 'boom',
                mailStatus: 'sent',
                mailError: null,
            },
        ]);
    });

    it('raises the alert and sends nothing while the switch is off', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { notifyOnError: false } });
        const id = await createJob('error');
        expect(await notifier.notifyJobFailed(id)).toBe(false);
        expect(sent).toHaveLength(0);
        expect(await alerts()).toMatchObject([{ type: 'backup-failed', mailStatus: 'none' }]);
    });

    it('raises the alert and sends nothing while the SMTP block is incomplete', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { notifyTo: null } });
        const id = await createJob('error');
        expect(await notifier.notifyJobFailed(id)).toBe(false);
        expect(sent).toHaveLength(0);
        expect(await alerts()).toMatchObject([{ type: 'backup-failed', mailStatus: 'none' }]);
    });

    it('keeps the alert, with the reason, when the mail cannot be sent', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const id = await createJob('error');
        const refused = async () => {
            throw new Error('Connection refused');
        };

        expect(await notifier.notifyJobFailed(id, refused)).toBe(false);

        expect(await alerts()).toMatchObject([
            { type: 'backup-failed', mailStatus: 'failed', mailError: 'Connection refused' },
        ]);
        expect(error).toHaveBeenCalledOnce();
        error.mockRestore();
    });

    it('ignores a backup that did not fail or no longer exists', async () => {
        const id = await createJob('success');
        expect(await notifier.notifyJobFailed(id)).toBe(false);
        expect(await notifier.notifyJobFailed(id + 1000)).toBe(false);
        expect(sent).toHaveLength(0);
        expect(await alerts()).toEqual([]);
    });
});

describe('notifyJobFailed, inventory', () => {
    beforeEach(async () => {
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnError: false, notifyOnInventoryError: true },
        });
    });

    it('mails a failed inventory under its own switch, with a link to the filtered history', async () => {
        const id = await createJob('error', 'inventory');
        expect(await notifier.notifyJobFailed(id)).toBe(true);

        const { mail } = sent[0]!;
        expect(mail.subject).toBe('[Reposite] Inventory failed: site.test');
        expect(mail.text).toContain(`Inventory #${id} of site.test failed.`);
        expect(mail.text).toContain('No other mail will follow');
        expect(mail.text).toMatch(
            /History: https:\/\/backups\.example\.com\/history\?siteId=\d+&kind=inventory/,
        );
    });

    it('sends nothing while its switch is off, even with backup failures on', async () => {
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnError: true, notifyOnInventoryError: false },
        });
        const id = await createJob('error', 'inventory');
        expect(await notifier.notifyJobFailed(id)).toBe(false);
        expect(sent).toHaveLength(0);
        expect(await alerts()).toMatchObject([{ type: 'inventory-failed', mailStatus: 'none' }]);
    });

    it('raises and mails only the first failure of a series', async () => {
        await createJob('success', 'inventory');
        const first = await createJob('error', 'inventory');
        const second = await createJob('error', 'inventory');

        expect(await notifier.notifyJobFailed(first)).toBe(true);
        expect(await notifier.notifyJobFailed(second)).toBe(false);
        expect(sent).toHaveLength(1);
        expect(await alerts()).toMatchObject([{ jobId: first, type: 'inventory-failed' }]);
    });

    it('mails again once an inventory has succeeded in between', async () => {
        await createJob('error', 'inventory');
        await createJob('success', 'inventory');
        const again = await createJob('error', 'inventory');

        expect(await notifier.notifyJobFailed(again)).toBe(true);
    });

    it('looks past cancelled runs and past backups when judging the series', async () => {
        await createJob('error', 'inventory');
        await createJob('cancelled', 'inventory');
        await createJob('success');
        const next = await createJob('error', 'inventory');

        expect(await notifier.notifyJobFailed(next)).toBe(false);
    });
});

describe('notifyInterrupted', () => {
    async function interrupted(domain: string) {
        const jobId = await createJob('error');
        const { siteId } = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
        return { jobId, siteId, domain };
    }

    it('raises one alert per backup and sends one mail listing the domains', async () => {
        const backups = [await interrupted('a.test'), await interrupted('b.test')];

        expect(await notifier.notifyInterrupted(backups)).toBe(true);

        expect(sent).toHaveLength(1);
        expect(sent[0]!.mail.subject).toBe('[Reposite] 2 backups interrupted by a restart');
        expect(sent[0]!.mail.text).toContain('- b.test');
        expect(await alerts()).toEqual(
            backups.map(({ jobId }) => ({
                jobId,
                type: 'backup-interrupted',
                message: null,
                mailStatus: 'sent',
                mailError: null,
            })),
        );
    });

    it('raises the alerts without a mail while the switch is off', async () => {
        await prisma.settings.update({ where: { id: 1 }, data: { notifyOnError: false } });

        expect(await notifier.notifyInterrupted([await interrupted('a.test')])).toBe(false);

        expect(sent).toHaveLength(0);
        expect(await alerts()).toMatchObject([{ type: 'backup-interrupted', mailStatus: 'none' }]);
    });

    it('does nothing for an empty sweep', async () => {
        expect(await notifier.notifyInterrupted([])).toBe(false);
        expect(sent).toHaveLength(0);
        expect(await alerts()).toEqual([]);
    });
});

describe('start', () => {
    it('reacts to the done event of a failed backup, once even when called twice', async () => {
        notifier.start();
        notifier.start();
        const failed = await createJob('error');
        const ok = await createJob('success');

        queue.events.emit('done', { jobId: ok, status: 'success' });
        queue.events.emit('done', { jobId: failed, status: 'error' });
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]!.mail.subject).toBe('[Reposite] Backup failed: site.test');

        // A second tick with nothing new: the listener is registered once.
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sent).toHaveLength(1);
    });
});
