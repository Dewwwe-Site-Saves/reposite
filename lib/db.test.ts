import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { setupTestDatabase } from './testing/db';

const { prisma, cleanup } = await setupTestDatabase();
const { encrypt } = await import('./crypto');
const db = await import('./db');

let siteId: number;
let adminId: number;

/** An alert raised `minutesAgo`, with an inventory change when it is one. */
async function raise(type: string, minutesAgo: number): Promise<number> {
    const alert = await prisma.alert.create({
        data: {
            siteId,
            type,
            message: type.endsWith('-failed') ? 'boom' : null,
            mailStatus: 'none',
            createdAt: new Date(Date.now() - minutesAgo * 60_000),
            ...(type === 'inventory-changed' && {
                changes: { create: [{ action: 'added', type: 'file', ref: 'shell.php' }] },
            }),
        },
    });
    return alert.id;
}

beforeEach(async () => {
    await prisma.site.deleteMany();
    await prisma.user.deleteMany();
    const site = await prisma.site.create({
        data: {
            domain: 'site.test',
            repo: 'site-test',
            repoUrl: 'https://github.com/acme/site-test.git',
            host: 'ftp.example.com',
            port: 21,
            username: 'user',
            passwordEnc: encrypt('secret'),
        },
    });
    siteId = site.id;
    adminId = (await db.createUser('admin@example.com', 'hash')).id;
});

afterAll(cleanup);

describe('alerts', () => {
    it('lists the open alerts newest first, with their site and their changes', async () => {
        const failed = await raise('backup-failed', 30);
        const changed = await raise('inventory-changed', 10);

        const page = await db.listAlerts({ view: 'open', page: 1, pageSize: 25 });

        expect(page.total).toBe(2);
        expect(page.items.map((alert) => alert.id)).toEqual([changed, failed]);
        expect(page.items[0]).toMatchObject({
            type: 'inventory-changed',
            site: { id: siteId, domain: 'site.test' },
            acknowledgedBy: null,
            changes: [{ action: 'added', type: 'file', ref: 'shell.php', name: null }],
        });
        expect(page.items[1]).toMatchObject({ message: 'boom', changes: [] });
    });

    it('acknowledges the alerts asked for, in the name of who did it, once', async () => {
        const first = await raise('backup-failed', 30);
        const second = await raise('inventory-failed', 20);
        const other = await db.createUser('other@example.com', 'hash');

        expect(await db.acknowledgeAlerts(adminId, { ids: [first] })).toBe(1);
        // Already acknowledged: the first author stays.
        expect(await db.acknowledgeAlerts(other.id, { ids: [first] })).toBe(0);

        expect(await db.countAlerts()).toEqual({ open: 1, all: 2 });
        expect(await db.countOpenAlerts()).toBe(1);
        const open = await db.listAlerts({ view: 'open', page: 1, pageSize: 25 });
        expect(open.items.map((alert) => alert.id)).toEqual([second]);
        const all = await db.listAlerts({ view: 'all', page: 1, pageSize: 25 });
        expect(all.items[1]).toMatchObject({
            id: first,
            acknowledgedBy: { email: 'admin@example.com' },
        });
        expect(all.items[1]!.acknowledgedAt).not.toBeNull();
    });

    it('acknowledges the open alerts up to the newest one a page knew of, and none raised since', async () => {
        await raise('backup-failed', 30);
        const shown = await raise('backup-interrupted', 20);
        expect(await db.getOpenAlertSummary()).toEqual({ count: 2, newestId: shown });
        const unseen = await raise('inventory-changed', 1);

        expect(await db.acknowledgeAlerts(adminId, { upTo: shown })).toBe(2);

        expect(await db.getOpenAlertSummary()).toEqual({ count: 1, newestId: unseen });
    });

    it('has no newest open alert once all are acknowledged', async () => {
        const id = await raise('backup-failed', 30);
        await db.acknowledgeAlerts(adminId, { ids: [id] });

        expect(await db.getOpenAlertSummary()).toEqual({ count: 0, newestId: null });
    });

    it('settles the mails a restart left unsent, except the inventory changes that wait for a recap', async () => {
        const pending = (type: string) =>
            prisma.alert.create({ data: { siteId, type, mailStatus: 'pending' } });
        const failed = await pending('backup-failed');
        const changed = await pending('inventory-changed');
        const sent = await prisma.alert.create({
            data: { siteId, type: 'backup-failed', mailStatus: 'sent' },
        });

        expect(await db.failUnsentAlertMails('Interrupted by server restart')).toBe(1);

        const state = async (id: number) =>
            prisma.alert.findUniqueOrThrow({
                where: { id },
                select: { mailStatus: true, mailError: true },
            });
        expect(await state(failed.id)).toEqual({
            mailStatus: 'failed',
            mailError: 'Interrupted by server restart',
        });
        expect(await state(changed.id)).toEqual({ mailStatus: 'pending', mailError: null });
        expect(await state(sent.id)).toEqual({ mailStatus: 'sent', mailError: null });
    });

    it('keeps an acknowledged alert when its author is deleted', async () => {
        const id = await raise('backup-failed', 30);
        await db.acknowledgeAlerts(adminId, { ids: [id] });
        await prisma.user.delete({ where: { id: adminId } });

        const { items } = await db.listAlerts({ view: 'all', page: 1, pageSize: 25 });
        expect(items[0]).toMatchObject({ id, acknowledgedBy: null });
        expect(items[0]!.acknowledgedAt).not.toBeNull();
    });

    it('pages through the alerts', async () => {
        for (let i = 5; i >= 1; i--) await raise('backup-failed', i);

        const page = await db.listAlerts({ view: 'all', page: 2, pageSize: 2 });

        expect(page).toMatchObject({ total: 5, page: 2, pageSize: 2 });
        expect(page.items).toHaveLength(2);
    });
});

describe('inventory changes', () => {
    it('lists the changes of one site or of all, newest first, with the day they were found', async () => {
        await raise('inventory-changed', 30);
        const other = await prisma.site.create({
            data: {
                domain: 'blog.test',
                repo: 'blog-test',
                repoUrl: 'https://github.com/acme/blog-test.git',
                host: 'ftp.example.com',
                port: 21,
                username: 'user',
                passwordEnc: encrypt('secret'),
            },
        });
        await prisma.alert.create({
            data: {
                siteId: other.id,
                type: 'inventory-changed',
                mailStatus: 'none',
                changes: {
                    create: [
                        {
                            action: 'removed',
                            type: 'plugin',
                            ref: 'forms',
                            name: 'Forms',
                            version: '2.1',
                        },
                    ],
                },
            },
        });

        const all = await db.listInventoryChanges({ limit: 10 });
        expect(all.map((change) => change.alert.site.domain)).toEqual(['blog.test', 'site.test']);
        expect(all[0]).toMatchObject({ action: 'removed', ref: 'forms', version: '2.1' });

        const mine = await db.listInventoryChanges({ siteId, limit: 10 });
        expect(mine.map((change) => change.ref)).toEqual(['shell.php']);
        expect(await db.listInventoryChanges({ limit: 1 })).toHaveLength(1);
    });
});
