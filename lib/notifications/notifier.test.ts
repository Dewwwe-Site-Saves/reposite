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

async function createJob(status: string, kind = 'backup', domain = 'site.test'): Promise<number> {
    const repo = domain.replace('.', '-');
    const site = await prisma.site.upsert({
        where: { domain },
        update: {},
        create: {
            domain,
            repo,
            repoUrl: `https://github.com/acme/${repo}.git`,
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

    it('says on the alert which recipients the server refused', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const id = await createJob('error');
        const partial = async () => ({
            accepted: ['ops@example.com'],
            rejected: ['me@example.com'],
            response: '250 OK',
        });

        expect(await notifier.notifyJobFailed(id, partial)).toBe(true);

        expect(await alerts()).toMatchObject([
            { mailStatus: 'sent', mailError: 'Refused for me@example.com' },
        ]);
        expect(warn).toHaveBeenCalledOnce();
        warn.mockRestore();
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

    it('does not take a run the restart interrupted for a failure of the site', async () => {
        await createJob('success', 'inventory');
        const swept = await createJob('error', 'inventory');
        await prisma.job.update({
            where: { id: swept },
            data: { errorMessage: 'Interrupted by server restart' },
        });
        const failed = await createJob('error', 'inventory');

        expect(await notifier.notifyJobFailed(failed)).toBe(true);
        expect(await alerts()).toMatchObject([{ jobId: failed, type: 'inventory-failed' }]);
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

describe('notifyInventoryChanges', () => {
    const added = { action: 'added', type: 'plugin', ref: 'forms', name: 'Forms', version: '2.1' };
    const gone = { action: 'removed', type: 'file', ref: 'old.php', name: null, version: null };

    /** An inventory-changed alert as `saveInventory` writes it with the switch on. */
    async function changed(domain: string, changes: object[], mailStatus = 'pending') {
        const jobId = await createJob('success', 'inventory', domain);
        const { siteId } = await prisma.job.findUniqueOrThrow({ where: { id: jobId } });
        await prisma.alert.create({
            data: {
                siteId,
                jobId,
                type: 'inventory-changed',
                mailStatus,
                changes: { create: changes as never },
            },
        });
    }

    beforeEach(async () => {
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnError: false, notifyOnInventoryChange: true },
        });
    });

    it('sends one mail for every site that changed, in the order of their names', async () => {
        await changed('site.test', [added]);
        await changed('blog.test', [gone]);
        await changed('site.test', [gone]);

        expect(await notifier.notifyInventoryChanges()).toBe(true);

        expect(sent).toHaveLength(1);
        const { mail } = sent[0]!;
        expect(mail.subject).toBe('[Reposite] Inventory changed on 2 sites');
        expect(mail.text).toContain(
            ['blog.test', '- File: old.php', '', 'site.test', '+ Plugin: Forms 2.1 (forms)'].join(
                '\n',
            ),
        );
        expect(mail.text).toContain('+ Plugin: Forms 2.1 (forms)\n- File: old.php');
        expect(await alerts()).toMatchObject([
            { mailStatus: 'sent' },
            { mailStatus: 'sent' },
            { mailStatus: 'sent' },
        ]);
    });

    it('sends nothing twice, and nothing for an alert raised with the switch off', async () => {
        await changed('site.test', [added]);
        await changed('blog.test', [gone], 'none');

        expect(await notifier.notifyInventoryChanges()).toBe(true);
        expect(await notifier.notifyInventoryChanges()).toBe(false);

        expect(sent).toHaveLength(1);
        expect(sent[0]!.mail.subject).toBe('[Reposite] Inventory changed: site.test');
    });

    it('keeps the alerts waiting, with the reason, when the recap cannot be sent', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        await changed('site.test', [added]);
        const refused = async () => {
            throw new Error('Connection refused');
        };

        expect(await notifier.notifyInventoryChanges(refused)).toBe(false);
        expect(await alerts()).toMatchObject([
            { mailStatus: 'pending', mailError: 'Connection refused' },
        ]);

        // The next recap carries them, along with what changed since.
        await changed('blog.test', [gone]);
        expect(await notifier.notifyInventoryChanges()).toBe(true);
        expect(sent[0]!.mail.subject).toBe('[Reposite] Inventory changed on 2 sites');
        expect(await alerts()).toMatchObject([
            { mailStatus: 'sent', mailError: null },
            { mailStatus: 'sent', mailError: null },
        ]);
        error.mockRestore();
    });

    it('settles without a mail the alerts still waiting once the switch is off', async () => {
        await changed('site.test', [added]);
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnInventoryChange: false },
        });

        expect(await notifier.notifyInventoryChanges()).toBe(false);

        expect(sent).toHaveLength(0);
        expect(await alerts()).toMatchObject([{ mailStatus: 'none' }]);
    });
});

describe('start', () => {
    it('sends the recap of the inventory changes once no job is left in the queue', async () => {
        notifier.start();
        await prisma.settings.update({
            where: { id: 1 },
            data: { notifyOnInventoryChange: true },
        });
        const first = await createJob('success', 'inventory');
        const { siteId } = await prisma.job.findUniqueOrThrow({ where: { id: first } });
        await prisma.alert.create({
            data: {
                siteId,
                jobId: first,
                type: 'inventory-changed',
                mailStatus: 'pending',
                changes: { create: [{ action: 'added', type: 'dir', ref: 'wp-content/x' }] },
            },
        });
        const second = await createJob('running', 'inventory', 'blog.test');

        // Another inventory is still running: the recap waits for it.
        queue.events.emit('done', { jobId: first, status: 'success' });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(sent).toHaveLength(0);

        await prisma.job.update({ where: { id: second }, data: { status: 'success' } });
        queue.events.emit('done', { jobId: second, status: 'success' });
        await vi.waitFor(() => expect(sent).toHaveLength(1));
        expect(sent[0]!.mail.text).toContain('+ Folder: wp-content/x');
    });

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
