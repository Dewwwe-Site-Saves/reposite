import path from 'node:path';
import { Prisma } from './generated/prisma/client';
import type {
    Job,
    Settings,
    Site,
    SiteComponent,
    SiteLargeFile,
    SiteWatchedPath,
    User,
} from './generated/prisma/client';
import type { Role } from './auth';
import { decrypt, encrypt } from './crypto';
import { DEFAULT_AUTHOR_NAME } from './engine/git';
import { DEFAULT_STORAGE_RULES, type DefaultStorageRule } from './engine/storage';
import { WATCH_REVISION } from './engine/inventory/types';
import type { CmsId, Component, Inventory, WatchedPath } from './engine/inventory/types';
import type { GristConfig, SiteSnapshot } from './grist/sync';
import { diffInventory } from './inventory';
import type { ComponentRow, InventoryChangeEntry, InventoryState } from './inventory';
import type {
    GithubConfig,
    Protocol,
    RunOutcome,
    SharePointConfig,
    SiteConfig,
    StorageAction,
    StorageReport,
    StorageRule,
} from './engine/types';
import type { MailConfig } from './notifications/mailer';
import { spCertDir } from './paths';
import { prisma } from './prisma';
import { JOB_VIEWS } from './constants';
import type { AlertType, AlertView, MailStatus } from './constants';
import { ACTIVE_STATUSES, SECRET_MASK } from './validation';
import type {
    ActiveStatus,
    AlertsQuery,
    JobKind,
    JobView,
    JobsQuery,
    SettingsInput,
    SiteCreateInput,
    SiteUpdateInput,
    SmtpSecurity,
    StorageRuleInput,
} from './validation';

// ============ Users ============

/** Every User column except the password hash: the shape exposed to pages and the API. */
export const userSelect = {
    id: true,
    email: true,
    role: true,
    createdAt: true,
    lastLoginAt: true,
} satisfies Prisma.UserSelect;

export type UserSummary = Omit<User, 'passwordHash'>;

export function countUsers(): Promise<number> {
    return prisma.user.count();
}

/** Full row including the hash: login and password change only. */
export function findUserByEmail(email: string): Promise<User | null> {
    return prisma.user.findUnique({ where: { email } });
}

/** Full row including the hash, for `session.ts`: a session is only as good as the password it was opened with. */
export function findUserById(id: number): Promise<User | null> {
    return prisma.user.findUnique({ where: { id } });
}

export function getPasswordHash(id: number): Promise<string | null> {
    return prisma.user
        .findUnique({ where: { id }, select: { passwordHash: true } })
        .then((user) => user?.passwordHash ?? null);
}

export function createUser(
    email: string,
    passwordHash: string,
    role: Role = 'admin',
): Promise<UserSummary> {
    return prisma.user.create({ data: { email, passwordHash, role }, select: userSelect });
}

export async function touchLastLogin(id: number): Promise<void> {
    await prisma.user.update({ where: { id }, data: { lastLoginAt: new Date() } });
}

export async function setPasswordHash(id: number, passwordHash: string): Promise<void> {
    await prisma.user.update({ where: { id }, data: { passwordHash } });
}

// ============ Sites ============

/** Every Site column except the encrypted password: the shape exposed to pages and the API. */
export const siteSelect = {
    id: true,
    domain: true,
    repo: true,
    repoUrl: true,
    protocol: true,
    host: true,
    port: true,
    username: true,
    webRootPath: true,
    spListItemId: true,
    cronSchedule: true,
    enabled: true,
    createdAt: true,
    updatedAt: true,
    cms: true,
    cmsVersion: true,
    inventoryAt: true,
    inventoryEnabled: true,
    inventoryCronSchedule: true,
    gristSyncedAt: true,
    gristSyncError: true,
} satisfies Prisma.SiteSelect;

/** Without `watchRevision` either: bookkeeping of `saveInventory`, of no use to a page. */
export type SiteSummary = Omit<Site, 'passwordEnc' | 'watchRevision'>;

export function listSites(): Promise<SiteSummary[]> {
    return prisma.site.findMany({ select: siteSelect, orderBy: { domain: 'asc' } });
}

/** For the sidebar badge: the shell has no use for the rows themselves. */
export function countSites(): Promise<number> {
    return prisma.site.count();
}

export function getSite(id: number): Promise<SiteSummary | null> {
    return prisma.site.findUnique({ where: { id }, select: siteSelect });
}

export function createSite(input: SiteCreateInput): Promise<SiteSummary> {
    const { password, ...data } = input;
    return prisma.site.create({
        data: { ...data, passwordEnc: encrypt(password) },
        select: siteSelect,
    });
}

/** An undefined password keeps the stored one. */
export function updateSite(id: number, input: SiteUpdateInput): Promise<SiteSummary> {
    const { password, ...data } = input;
    return prisma.site.update({
        where: { id },
        data: { ...data, ...(password ? { passwordEnc: encrypt(password) } : {}) },
        select: siteSelect,
    });
}

export async function deleteSite(id: number): Promise<void> {
    await prisma.site.delete({ where: { id } });
}

export type SiteWithLastBackup = SiteSummary & { lastBackup: JobRow | null };

export async function listSitesWithLastBackup(): Promise<SiteWithLastBackup[]> {
    const sites = await prisma.site.findMany({
        select: {
            ...siteSelect,
            jobs: {
                where: { kind: 'backup' },
                orderBy: { queuedAt: 'desc' },
                take: 1,
                omit: { log: true },
            },
        },
        orderBy: { domain: 'asc' },
    });
    return sites.map(({ jobs, ...site }) => ({ ...site, lastBackup: jobs[0] ?? null }));
}

/** True when a Prisma error is a unique constraint violation (duplicate domain or repo). */
export function isUniqueViolation(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

// ============ Jobs ============

/** A Job without its log: lists never carry the log text, only the detail does. */
export type JobRow = Omit<Job, 'log'>;

export type JobWithDomain = JobRow & { site: { domain: string } };

export type JobDetail = Job & { site: { domain: string } };

export interface JobPage {
    items: JobWithDomain[];
    total: number;
    page: number;
    pageSize: number;
}

/** The kind and site filters of a query, without its status or view. */
function jobsScope(query: Pick<JobsQuery, 'kind' | 'siteId'>): Prisma.JobWhereInput {
    return {
        ...(query.kind === 'all' ? {} : { kind: query.kind }),
        ...(query.siteId ? { siteId: query.siteId } : {}),
    };
}

export async function listJobs(query: JobsQuery): Promise<JobPage> {
    const where: Prisma.JobWhereInput = {
        ...jobsScope(query),
        ...(query.view ? { status: { in: [...JOB_VIEWS[query.view]] } } : {}),
        ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await prisma.$transaction([
        prisma.job.findMany({
            where,
            omit: { log: true },
            include: { site: { select: { domain: true } } },
            orderBy: { queuedAt: 'desc' },
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
        }),
        prisma.job.count({ where }),
    ]);
    return { items, total, page: query.page, pageSize: query.pageSize };
}

/** How many jobs each tab of the history holds, under the same kind and site filters as the list. */
export async function countJobViews(
    query: Pick<JobsQuery, 'kind' | 'siteId'>,
): Promise<Record<'all' | JobView, number>> {
    const groups = await prisma.job.groupBy({
        by: ['status'],
        where: jobsScope(query),
        _count: { _all: true },
    });
    const count = (statuses?: readonly string[]) =>
        groups
            .filter((group) => !statuses || statuses.includes(group.status))
            .reduce((total, group) => total + group._count._all, 0);
    return { all: count(), active: count(JOB_VIEWS.active), issues: count(JOB_VIEWS.issues) };
}

export function getJob(id: number): Promise<JobDetail | null> {
    return prisma.job.findUnique({
        where: { id },
        include: { site: { select: { domain: true } } },
    });
}

export interface ActiveJob {
    id: number;
    siteId: number;
    domain: string;
    kind: JobKind;
    status: ActiveStatus;
}

/** Jobs still in the queue or executing, oldest first. The queue state is the database. */
export async function listActiveJobs(): Promise<ActiveJob[]> {
    const rows = await prisma.job.findMany({
        where: { status: { in: [...ACTIVE_STATUSES] } },
        select: {
            id: true,
            siteId: true,
            kind: true,
            status: true,
            site: { select: { domain: true } },
        },
        orderBy: { id: 'asc' },
    });
    return rows.map((row) => ({
        id: row.id,
        siteId: row.siteId,
        domain: row.site.domain,
        kind: row.kind as JobKind,
        status: row.status as ActiveStatus,
    }));
}

// ============ Alerts ============

export interface AlertInput {
    siteId: number;
    /** The run that raised it. */
    jobId: number;
    type: AlertType;
    /** The error of a failed run. Null when the type says it all. */
    message: string | null;
    /** `pending` when a mail is about to be sent for it, `none` when none is due. */
    mailStatus: 'pending' | 'none';
}

/** Writes an alert and returns its id. The alert comes before its mail, so the page shows it whatever becomes of the mail. */
export async function createAlert(input: AlertInput): Promise<number> {
    const created = await prisma.alert.create({ data: input, select: { id: true } });
    return created.id;
}

/** Where the mail of these alerts stands after an attempt, with the reason when it did not leave. */
export async function recordAlertMail(
    ids: number[],
    mailStatus: MailStatus,
    mailError: string | null = null,
): Promise<void> {
    await prisma.alert.updateMany({ where: { id: { in: ids } }, data: { mailStatus, mailError } });
}

const alertSelect = {
    id: true,
    type: true,
    message: true,
    createdAt: true,
    mailStatus: true,
    mailError: true,
    acknowledgedAt: true,
    acknowledgedBy: { select: { email: true } },
    jobId: true,
    site: { select: { id: true, domain: true } },
    changes: {
        orderBy: { id: 'asc' },
        select: { id: true, action: true, type: true, ref: true, name: true, version: true },
    },
} satisfies Prisma.AlertSelect;

/** An alert as the Alerts page shows it, with its site and, for an inventory change, what changed. */
export type AlertRow = Prisma.AlertGetPayload<{ select: typeof alertSelect }>;

export interface AlertPage {
    items: AlertRow[];
    total: number;
    page: number;
    pageSize: number;
}

/** Newest first. `open` keeps the alerts nobody has acknowledged. */
export async function listAlerts(query: AlertsQuery): Promise<AlertPage> {
    const where = query.view === 'open' ? { acknowledgedAt: null } : {};
    const [items, total] = await Promise.all([
        prisma.alert.findMany({
            where,
            orderBy: { id: 'desc' },
            skip: (query.page - 1) * query.pageSize,
            take: query.pageSize,
            select: alertSelect,
        }),
        prisma.alert.count({ where }),
    ]);
    return { items, total, page: query.page, pageSize: query.pageSize };
}

/** For the badge of the sidebar and the dot of the header bell. */
export function countOpenAlerts(): Promise<number> {
    return prisma.alert.count({ where: { acknowledgedAt: null } });
}

/** How many alerts are open and which is the newest. The pair moves whenever one is raised or acknowledged: the status poll carries it so a page left open notices, and "Acknowledge all" stops at the newest one its page knew of. */
export async function getOpenAlertSummary(): Promise<{ count: number; newestId: number | null }> {
    const { _count, _max } = await prisma.alert.aggregate({
        where: { acknowledgedAt: null },
        _count: true,
        _max: { id: true },
    });
    return { count: _count, newestId: _max.id };
}

/** For the tabs of the Alerts page. */
export async function countAlerts(): Promise<Record<AlertView, number>> {
    const [open, all] = await Promise.all([countOpenAlerts(), prisma.alert.count()]);
    return { open, all };
}

/** The alerts to acknowledge: those named, or every open one up to an id, the newest the page had shown. Never "all of them": an alert raised since the page was loaded has not been seen. */
export type AlertTarget = { ids: number[] } | { upTo: number };

/**
 * Acknowledges the open alerts of the target and returns how many. One state for everybody: an alert is dealt with once, and who did it is kept. An alert already acknowledged keeps its first author.
 */
export async function acknowledgeAlerts(userId: number, target: AlertTarget): Promise<number> {
    const { count } = await prisma.alert.updateMany({
        where: {
            acknowledgedAt: null,
            id: 'ids' in target ? { in: target.ids } : { lte: target.upTo },
        },
        data: { acknowledgedAt: new Date(), acknowledgedById: userId },
    });
    return count;
}

/**
 * Settles the alerts whose mail was being sent when the process stopped: nothing will ever send it. The inventory changes are left waiting, the next recap carries them. Returns how many were settled.
 */
export async function failUnsentAlertMails(reason: string): Promise<number> {
    const { count } = await prisma.alert.updateMany({
        where: { mailStatus: 'pending', type: { not: 'inventory-changed' } },
        data: { mailStatus: 'failed', mailError: reason },
    });
    return count;
}

/** Deletes the alerts acknowledged before `date`, with their inventory changes. An open alert is never deleted. */
export async function deleteAlertsAcknowledgedBefore(date: Date): Promise<number> {
    const { count } = await prisma.alert.deleteMany({ where: { acknowledgedAt: { lt: date } } });
    return count;
}

const inventoryChangeSelect = {
    id: true,
    action: true,
    type: true,
    ref: true,
    name: true,
    version: true,
    alert: {
        select: { createdAt: true, site: { select: { id: true, domain: true } } },
    },
} satisfies Prisma.InventoryChangeSelect;

/** One inventory change with the site it is about and the day it was found. */
export type InventoryChangeRow = Prisma.InventoryChangeGetPayload<{
    select: typeof inventoryChangeSelect;
}>;

/** The most recent inventory changes, of one site or of all, newest first. They live as long as their alert does. */
export function listInventoryChanges(options: {
    siteId?: number;
    limit: number;
}): Promise<InventoryChangeRow[]> {
    return prisma.inventoryChange.findMany({
        where: options.siteId === undefined ? {} : { alert: { siteId: options.siteId } },
        orderBy: { id: 'desc' },
        take: options.limit,
        select: inventoryChangeSelect,
    });
}

/** An inventory-changed alert that waits for the next recap mail. */
export interface PendingInventoryChange {
    id: number;
    site: { id: number; domain: string };
    changes: InventoryChangeEntry[];
}

/** The inventory changes no mail has carried yet, oldest first. */
export async function listPendingInventoryChanges(): Promise<PendingInventoryChange[]> {
    const alerts = await prisma.alert.findMany({
        where: { type: 'inventory-changed', mailStatus: 'pending' },
        orderBy: { id: 'asc' },
        select: {
            id: true,
            site: { select: { id: true, domain: true } },
            changes: {
                orderBy: { id: 'asc' },
                select: { action: true, type: true, ref: true, name: true, version: true },
            },
        },
    });
    return alerts as PendingInventoryChange[];
}

// ============ Inventory ============

/** Stores a complete inventory: the CMS and its version on the site row, the components replaced as a whole. One batch, so a reader never sees half of it. Rejects when the site is gone. */
export async function saveInventory(
    siteId: number,
    inventory: Inventory,
    readAt: Date,
    jobId: number,
): Promise<void> {
    const changes = await compareWithStored(siteId, inventory);
    const { watched } = inventory;
    // The recap mail is the notifier's business; whether one is due is settled here, with the alert.
    const mailStatus: MailStatus =
        changes.length > 0 && (await getSettings()).notifyOnInventoryChange ? 'pending' : 'none';

    await prisma.$transaction([
        prisma.site.update({
            where: { id: siteId },
            data: {
                cms: inventory.cms,
                cmsVersion: inventory.version,
                inventoryAt: readAt,
                ...(watched && { watchRevision: WATCH_REVISION }),
            },
        }),
        prisma.siteComponent.deleteMany({ where: { siteId } }),
        prisma.siteComponent.createMany({
            data: inventory.components.map((component) => ({ siteId, ...component })),
        }),
        // A reading that did not look at the watched paths leaves the stored ones as they are.
        ...(watched
            ? [
                  prisma.siteWatchedPath.deleteMany({ where: { siteId } }),
                  prisma.siteWatchedPath.createMany({
                      data: watched.map((entry) => ({ siteId, ...entry })),
                  }),
              ]
            : []),
        ...(changes.length > 0
            ? [
                  prisma.alert.create({
                      data: {
                          siteId,
                          jobId,
                          type: 'inventory-changed' satisfies AlertType,
                          mailStatus,
                          changes: { create: changes },
                      },
                  }),
              ]
            : []),
    ]);
}

/**
 * What the inventory just read changes to the one stored for the site. Nothing for a first inventory, and nothing about the watched paths while the site has none stored under the current watch list: there is nothing to compare with, and everything would look new. Read before the transaction of `saveInventory`, not inside it: a site has one job at a time, so nothing else writes its inventory in between.
 */
async function compareWithStored(
    siteId: number,
    inventory: Inventory,
): Promise<InventoryChangeEntry[]> {
    const site = await prisma.site.findUniqueOrThrow({
        where: { id: siteId },
        select: {
            inventoryAt: true,
            watchRevision: true,
            components: { select: { type: true, slug: true, name: true, version: true } },
            watchedPaths: { select: { path: true, type: true } },
        },
    });
    if (!site.inventoryAt) return [];
    const stored: InventoryState = {
        components: site.components as Component[],
        watched:
            site.watchRevision === WATCH_REVISION ? (site.watchedPaths as WatchedPath[]) : null,
    };
    return diffInventory(stored, inventory);
}

/** The watched paths of a site as the last inventory run of the live site listed them, by path. */
export function listWatchedPaths(siteId: number): Promise<SiteWatchedPath[]> {
    return prisma.siteWatchedPath.findMany({ where: { siteId }, orderBy: { path: 'asc' } });
}

/** The components of the last complete inventory, by type then slug. */
export function listSiteComponents(siteId: number): Promise<SiteComponent[]> {
    return prisma.siteComponent.findMany({
        where: { siteId },
        orderBy: [{ type: 'asc' }, { slug: 'asc' }],
    });
}

export function countSiteComponents(siteId: number): Promise<number> {
    return prisma.siteComponent.count({ where: { siteId } });
}

/** The most recent inventory run of a site, finished or not, without its log. A backup that read the inventory on its way is not one. */
export function getLastInventoryJob(siteId: number): Promise<JobRow | null> {
    return prisma.job.findFirst({
        where: { siteId, kind: 'inventory' },
        orderBy: { id: 'desc' },
        omit: { log: true },
    });
}

/** A site with what its last inventory found, for the cross-site view. */
export interface SiteInventory {
    id: number;
    domain: string;
    cms: string | null;
    cmsVersion: string | null;
    inventoryAt: Date | null;
    inventoryEnabled: boolean;
    /** Number of components per type, absent types included as zero by the reader. */
    counts: Record<string, number>;
}

export async function listSiteInventories(): Promise<SiteInventory[]> {
    const sites = await prisma.site.findMany({
        select: {
            id: true,
            domain: true,
            cms: true,
            cmsVersion: true,
            inventoryAt: true,
            inventoryEnabled: true,
            components: { select: { type: true } },
        },
        orderBy: { domain: 'asc' },
    });
    return sites.map(({ components, ...site }) => {
        const counts: Record<string, number> = {};
        for (const { type } of components) counts[type] = (counts[type] ?? 0) + 1;
        return { ...site, counts };
    });
}

/** Every component of every site, with the site it is installed on and the CMS that site runs. */
export async function listInstalledComponents(): Promise<ComponentRow[]> {
    const rows = await prisma.siteComponent.findMany({
        select: {
            type: true,
            slug: true,
            name: true,
            version: true,
            site: { select: { id: true, domain: true, cms: true } },
        },
    });
    // Components and the CMS are stored in one batch, so a site that has components has a CMS.
    return rows.map(({ site: { cms, ...site }, ...row }) => ({ ...row, cms: cms ?? '', site }));
}

// ============ Storage ============

/** Adds the default rules the table lacks, matched on `defaultKey`: a default from a new version arrives at the next start, a default switched off or edited keeps its state. A default is never deleted, only switched off (the API refuses it), since this would bring it back. Returns the number of rules added. */
export async function seedStorageRules(): Promise<number> {
    const existing = await prisma.storageRule.findMany({
        where: { defaultKey: { not: null } },
        select: { defaultKey: true },
    });
    const known = new Set(existing.map((rule) => rule.defaultKey));
    const missing = DEFAULT_STORAGE_RULES.filter((rule) => !known.has(rule.key));
    if (missing.length === 0) return 0;
    await prisma.storageRule.createMany({
        data: missing.map((rule) => ({
            pattern: rule.pattern,
            action: rule.action,
            description: rule.description,
            category: rule.category,
            defaultKey: rule.key,
        })),
    });
    return missing.length;
}

/** The rules a backup of the site applies: the global ones switched on and not switched off for it, then its own switched on. */
export async function getStorageRules(siteId: number): Promise<StorageRule[]> {
    const rows = await prisma.storageRule.findMany({
        where: {
            enabled: true,
            OR: [{ siteId: null, overrides: { none: { siteId } } }, { siteId }],
        },
        orderBy: [{ siteId: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
        select: { pattern: true, action: true },
    });
    return rows.map((row) => ({ pattern: row.pattern, action: row.action as StorageAction }));
}

/** What a default rule looked like when it shipped, for "Reset to default" and the Modified badge. */
export type StorageRuleDefault = Pick<
    DefaultStorageRule,
    'pattern' | 'action' | 'description' | 'category'
>;

/** A rule as the Storage section shows it. */
export interface StorageRuleView {
    id: number;
    pattern: string;
    action: StorageAction;
    description: string | null;
    category: string | null;
    enabled: boolean;
    /** Set for a seeded rule, even once edited; null for a rule added by hand. */
    default: StorageRuleDefault | null;
}

const DEFAULTS_BY_KEY = new Map(DEFAULT_STORAGE_RULES.map((rule) => [rule.key, rule]));

function toStorageRuleView(row: {
    id: number;
    pattern: string;
    action: string;
    description: string | null;
    category: string | null;
    enabled: boolean;
    defaultKey: string | null;
}): StorageRuleView {
    const seed = row.defaultKey ? DEFAULTS_BY_KEY.get(row.defaultKey) : undefined;
    return {
        id: row.id,
        pattern: row.pattern,
        action: row.action as StorageAction,
        description: row.description,
        category: row.category,
        enabled: row.enabled,
        default: seed
            ? {
                  pattern: seed.pattern,
                  action: seed.action,
                  description: seed.description,
                  category: seed.category,
              }
            : null,
    };
}

/** The rules for every site, in the order they were added. */
export async function listGlobalStorageRules(): Promise<StorageRuleView[]> {
    const rows = await prisma.storageRule.findMany({
        where: { siteId: null },
        orderBy: { id: 'asc' },
    });
    return rows.map(toStorageRuleView);
}

export function countGlobalStorageRules(): Promise<number> {
    return prisma.storageRule.count({ where: { siteId: null } });
}

/** A change to the rules that is refused as a whole, with a message for the form. */
export class StorageRuleError extends Error {}

/**
 * The writes that make the rules of one scope (`siteId` null for every site) be `rules`: a rule with an `id` is updated, one without is added, an existing rule left out is deleted. A default rule cannot be deleted, only switched off: the seed at the next start would bring it back. Throws `StorageRuleError` before writing anything.
 */
async function ruleWrites(siteId: number | null, rules: StorageRuleInput[]) {
    const existing = await prisma.storageRule.findMany({
        where: { siteId },
        select: { id: true, pattern: true, defaultKey: true },
    });
    const byId = new Map(existing.map((rule) => [rule.id, rule]));
    const kept = new Set<number>();
    for (const rule of rules) {
        if (rule.id === undefined) continue;
        if (!byId.has(rule.id)) throw new StorageRuleError(`Rule ${rule.id} no longer exists`);
        kept.add(rule.id);
    }
    const removed = existing.filter((rule) => !kept.has(rule.id));
    const removedDefault = removed.find((rule) => rule.defaultKey);
    if (removedDefault) {
        throw new StorageRuleError(
            `${removedDefault.pattern} is a default rule: switch it off instead of deleting it`,
        );
    }

    const fields = (rule: StorageRuleInput) => ({
        siteId,
        pattern: rule.pattern,
        action: rule.action,
        description: rule.description,
        // A site's own rules are a short flat list.
        category: siteId === null ? rule.category : null,
        enabled: rule.enabled,
    });
    return [
        prisma.storageRule.deleteMany({ where: { id: { in: removed.map((rule) => rule.id) } } }),
        ...rules.map((rule) =>
            rule.id === undefined
                ? prisma.storageRule.create({ data: fields(rule) })
                : prisma.storageRule.update({ where: { id: rule.id }, data: fields(rule) }),
        ),
    ];
}

/** Replaces the rules for every site with `rules`, in one batch. */
export async function saveGlobalStorageRules(
    rules: StorageRuleInput[],
): Promise<StorageRuleView[]> {
    await prisma.$transaction(await ruleWrites(null, rules));
    return listGlobalStorageRules();
}

/** A global rule as a site sees it. */
export interface SiteGlobalRuleView extends StorageRuleView {
    /** False when the site switched it off. A rule switched off for every site stays off whatever this says. */
    appliesHere: boolean;
}

/** Sizes of the local copy as measured by successful backups, for the stat cards. Downloaded files only. */
export interface StorageStats {
    measuredAt: Date;
    localCopyFiles: number;
    localCopyBytes: number;
    localOnlyFiles: number;
    localOnlyBytes: number;
    /** The size measured by the backup before, null when this is the first. */
    previousBytes: number | null;
    /** The last size measured at least 30 days earlier, null when there is none that old. */
    monthAgoBytes: number | null;
}

export interface SiteStorageView {
    rules: StorageRuleView[];
    globalRules: SiteGlobalRuleView[];
    stats: StorageStats | null;
    largeFiles: SiteLargeFile[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The stats of a site from its successful backups that measured it, null before the first. */
async function getSiteStats(siteId: number): Promise<{ stats: StorageStats | null }> {
    // Successful backups only: a cancelled or failed run may have measured a partial copy.
    const measured = await prisma.job.findMany({
        where: {
            siteId,
            status: 'success',
            localCopyBytes: { not: null },
            finishedAt: { not: null },
        },
        orderBy: { finishedAt: 'desc' },
        take: 2,
    });
    const [latest, previous] = measured;
    if (!latest?.finishedAt) return { stats: null };
    const monthAgo = await prisma.job.findFirst({
        where: {
            siteId,
            status: 'success',
            localCopyBytes: { not: null },
            finishedAt: { lte: new Date(latest.finishedAt.getTime() - 30 * DAY_MS) },
        },
        orderBy: { finishedAt: 'desc' },
        select: { localCopyBytes: true },
    });
    return {
        stats: {
            measuredAt: latest.finishedAt,
            localCopyFiles: latest.localCopyFiles ?? 0,
            localCopyBytes: latest.localCopyBytes ?? 0,
            localOnlyFiles: latest.localOnlyFiles ?? 0,
            localOnlyBytes: latest.localOnlyBytes ?? 0,
            previousBytes: previous?.localCopyBytes ?? null,
            monthAgoBytes: monthAgo?.localCopyBytes ?? null,
        },
    };
}

/** Everything the Storage tab of a site shows. */
export async function getSiteStorage(siteId: number): Promise<SiteStorageView> {
    const [own, global, overrides, largeFiles, { stats }] = await Promise.all([
        prisma.storageRule.findMany({ where: { siteId }, orderBy: { id: 'asc' } }),
        listGlobalStorageRules(),
        prisma.storageRuleOverride.findMany({ where: { siteId }, select: { ruleId: true } }),
        prisma.siteLargeFile.findMany({ where: { siteId }, orderBy: { sizeBytes: 'desc' } }),
        getSiteStats(siteId),
    ]);
    const off = new Set(overrides.map((override) => override.ruleId));
    return {
        rules: own.map(toStorageRuleView),
        globalRules: global.map((rule) => ({ ...rule, appliesHere: !off.has(rule.id) })),
        stats,
        largeFiles,
    };
}

/** The count of the Storage tab: the site's own rules and the global rules it switched off. */
export async function countSiteStorageRules(siteId: number): Promise<number> {
    const [own, off] = await Promise.all([
        prisma.storageRule.count({ where: { siteId } }),
        prisma.storageRuleOverride.count({ where: { siteId } }),
    ]);
    return own + off;
}

/** Replaces the site's own rules and the set of global rules switched off for it, in one batch. */
export async function saveSiteStorage(
    siteId: number,
    rules: StorageRuleInput[],
    disabledRuleIds: number[],
): Promise<SiteStorageView> {
    const globalIds = new Set(
        (await prisma.storageRule.findMany({ where: { siteId: null }, select: { id: true } })).map(
            (rule) => rule.id,
        ),
    );
    const unknown = disabledRuleIds.find((id) => !globalIds.has(id));
    if (unknown !== undefined) throw new StorageRuleError(`Rule ${unknown} no longer exists`);
    await prisma.$transaction([
        ...(await ruleWrites(siteId, rules)),
        prisma.storageRuleOverride.deleteMany({ where: { siteId } }),
        prisma.storageRuleOverride.createMany({
            data: [...new Set(disabledRuleIds)].map((ruleId) => ({ siteId, ruleId })),
        }),
    ]);
    return getSiteStorage(siteId);
}

/** A large file of some site, for the page that lists every site. */
export interface LargeFileWithSite extends SiteLargeFile {
    site: { id: number; domain: string; webRootPath: string };
}

/** The largest files of every site, biggest first. */
export function listAllLargeFiles(): Promise<LargeFileWithSite[]> {
    return prisma.siteLargeFile.findMany({
        orderBy: { sizeBytes: 'desc' },
        include: { site: { select: { id: true, domain: true, webRootPath: true } } },
    });
}

/** The stat cards of the Large files page: every site's last successful measure, added up. */
export interface StorageOverview {
    measuredSites: number;
    localCopyBytes: number;
    localOnlyBytes: number;
    localOnlyFiles: number;
    /** Growth over 30 days, summed over the sites measured that long ago; null when none was. */
    monthGrowthBytes: number | null;
    /** The site that grew the most over 30 days. */
    topGrowth: { domain: string; bytes: number } | null;
}

export async function getStorageOverview(): Promise<StorageOverview> {
    const sites = await prisma.site.findMany({ select: { id: true, domain: true } });
    const overview: StorageOverview = {
        measuredSites: 0,
        localCopyBytes: 0,
        localOnlyBytes: 0,
        localOnlyFiles: 0,
        monthGrowthBytes: null,
        topGrowth: null,
    };
    for (const site of sites) {
        const { stats } = await getSiteStats(site.id);
        if (!stats) continue;
        overview.measuredSites++;
        overview.localCopyBytes += stats.localCopyBytes;
        overview.localOnlyBytes += stats.localOnlyBytes;
        overview.localOnlyFiles += stats.localOnlyFiles;
        if (stats.monthAgoBytes !== null) {
            const growth = stats.localCopyBytes - stats.monthAgoBytes;
            overview.monthGrowthBytes = (overview.monthGrowthBytes ?? 0) + growth;
            if (!overview.topGrowth || growth > overview.topGrowth.bytes) {
                overview.topGrowth = { domain: site.domain, bytes: growth };
            }
        }
    }
    return overview;
}

/**
 * Adds one rule from a file of the Large files lists, for one site or every site. Refused when the same pattern already exists there, since the list would then hold it twice.
 */
export async function addStorageRule(
    siteId: number | null,
    rule: { pattern: string; action: StorageAction; description: string | null },
): Promise<void> {
    const existing = await prisma.storageRule.findFirst({
        where: { siteId, pattern: rule.pattern },
        select: { id: true },
    });
    if (existing) {
        throw new StorageRuleError(
            `${rule.pattern} is already a rule ${siteId === null ? 'for every site' : 'of this site'}`,
        );
    }
    await prisma.storageRule.create({ data: { siteId, ...rule } });
}

/** The report's totals, as columns of the job that measured them. */
export function storageColumns(report: StorageReport) {
    return {
        localCopyFiles: report.totalFiles,
        localCopyBytes: report.totalBytes,
        localOnlyFiles: report.localOnlyFiles,
        localOnlyBytes: report.localOnlyBytes,
    };
}

/** Replaces the large files of the site with those of the report. One batch, so a reader never sees half of it. Rejects when the site is gone. */
export async function saveLargeFiles(siteId: number, report: StorageReport): Promise<void> {
    await prisma.$transaction([
        prisma.siteLargeFile.deleteMany({ where: { siteId } }),
        prisma.siteLargeFile.createMany({
            data: report.largest.map((file) => ({ siteId, ...file })),
        }),
    ]);
}

// ============ Grist ============

/**
 * What Grist is told of a site, read in one go: the last complete inventory, and three facts drawn from its backups, each from the run that carries it (the last one that succeeded, the last one that ended whatever its outcome, the last one that created a Release). `baseUrl` is the public URL of the app, for the link back to the site. Null when the site is gone.
 */
export async function getSiteSnapshot(
    siteId: number,
    baseUrl: string | null,
): Promise<SiteSnapshot | null> {
    const site = await prisma.site.findUnique({
        where: { id: siteId },
        select: {
            domain: true,
            cms: true,
            cmsVersion: true,
            inventoryAt: true,
            components: {
                select: { type: true, slug: true, name: true, version: true },
                orderBy: [{ type: 'asc' }, { slug: 'asc' }],
            },
        },
    });
    if (!site) return null;

    const backups = { siteId, kind: 'backup' };
    const [succeeded, ended, released] = await Promise.all([
        prisma.job.findFirst({
            where: { ...backups, status: 'success' },
            orderBy: { id: 'desc' },
            select: { finishedAt: true },
        }),
        prisma.job.findFirst({
            where: { ...backups, status: { notIn: [...ACTIVE_STATUSES] } },
            orderBy: { id: 'desc' },
            select: { status: true },
        }),
        prisma.job.findFirst({
            where: { ...backups, releaseUrl: { not: null } },
            orderBy: { id: 'desc' },
            select: { releaseUrl: true },
        }),
    ]);

    return {
        domain: site.domain,
        cms: site.cms as CmsId | null,
        cmsVersion: site.cmsVersion,
        inventoryAt: site.inventoryAt,
        components: site.components as Component[],
        lastBackupAt: succeeded?.finishedAt ?? null,
        lastBackupStatus: (ended?.status as RunOutcome | undefined) ?? null,
        lastBackupUrl: released?.releaseUrl ?? null,
        repositeUrl: baseUrl ? `${baseUrl}/sites/${siteId}` : null,
    };
}

/** Keeps the outcome of a push on the site row: the date when it went through, the reason when it did not (the date of the last good one stays). `updateMany`: the site may have been deleted meanwhile. */
export async function recordGristSync(siteId: number, error: string | null): Promise<void> {
    await prisma.site.updateMany({
        where: { id: siteId },
        data:
            error === null
                ? { gristSyncedAt: new Date(), gristSyncError: null }
                : { gristSyncError: error },
    });
}

// ============ Settings ============

/** The singleton row, created with defaults on first access. A plain read afterwards: `upsert` would take a write transaction on every call. */
export async function getSettings(): Promise<Settings> {
    const existing = await prisma.settings.findUnique({ where: { id: 1 } });
    if (existing) return existing;
    try {
        return await prisma.settings.create({ data: { id: 1 } });
    } catch (error) {
        // Two first calls at once: the loser reads the row the winner created.
        if (!isUniqueViolation(error)) throw error;
        return prisma.settings.findUniqueOrThrow({ where: { id: 1 } });
    }
}

/** Settings as the page and the API expose them: the secrets never leave the server, only whether one is stored (`SECRET_MASK`). Sending the mask back keeps it. */
export type SettingsView = Omit<
    Settings,
    'githubTokenEnc' | 'smtpPasswordEnc' | 'gristApiKeyEnc'
> & {
    githubToken: string;
    smtpPassword: string;
    gristApiKey: string;
};

export function toSettingsView(settings: Settings): SettingsView {
    const { githubTokenEnc, smtpPasswordEnc, gristApiKeyEnc, ...rest } = settings;
    return {
        ...rest,
        githubToken: githubTokenEnc ? SECRET_MASK : '',
        smtpPassword: smtpPasswordEnc ? SECRET_MASK : '',
        gristApiKey: gristApiKeyEnc ? SECRET_MASK : '',
    };
}

/** An undefined secret keeps the stored one. The caller reloads the scheduler: `defaultCron` may have changed. */
export async function updateSettings(input: SettingsInput): Promise<Settings> {
    await getSettings();
    const { githubToken, smtpPassword, gristApiKey, ...data } = input;
    return prisma.settings.update({
        where: { id: 1 },
        data: {
            ...data,
            ...(githubToken ? { githubTokenEnc: encrypt(githubToken) } : {}),
            ...(smtpPassword ? { smtpPasswordEnc: encrypt(smtpPassword) } : {}),
            ...(gristApiKey ? { gristApiKeyEnc: encrypt(gristApiKey) } : {}),
        },
    });
}

// ============ Engine configs (decrypted) ============

export async function getSiteConfig(id: number): Promise<SiteConfig | null> {
    const site = await prisma.site.findUnique({ where: { id } });
    if (!site) return null;
    return {
        domain: site.domain,
        repo: site.repo,
        repoUrl: site.repoUrl,
        protocol: site.protocol as Protocol,
        host: site.host,
        port: site.port,
        username: site.username,
        password: decrypt(site.passwordEnc),
        webRootPath: site.webRootPath,
        spListItemId: site.spListItemId,
        inventoryEnabled: site.inventoryEnabled,
    };
}

/** The decrypted GitHub token alone, for the token check in Settings. */
export async function getGithubToken(): Promise<string | null> {
    const settings = await getSettings();
    return settings.githubTokenEnc ? decrypt(settings.githubTokenEnc) : null;
}

/** Null until both the token and the commit email are configured. The author name falls back to the engine default. */
export async function getGithubConfig(): Promise<GithubConfig | null> {
    const settings = await getSettings();
    if (!settings.githubTokenEnc || !settings.githubEmail) return null;
    return {
        name: settings.githubName || DEFAULT_AUTHOR_NAME,
        email: settings.githubEmail,
        token: decrypt(settings.githubTokenEnc),
    };
}

/** The SMTP columns without the password, as stored or as typed in the form. */
export type MailFields = Pick<
    Settings,
    'smtpHost' | 'smtpPort' | 'smtpSecurity' | 'smtpUser' | 'smtpFrom' | 'notifyTo'
>;

/** Null until host, sender and at least one recipient are set. The password is taken separately so the SMTP test can use the typed one. */
export function toMailConfig(fields: MailFields, password: string | null): MailConfig | null {
    if (!fields.smtpHost || !fields.smtpFrom || !fields.notifyTo) return null;
    return {
        host: fields.smtpHost,
        port: fields.smtpPort,
        security: fields.smtpSecurity as SmtpSecurity,
        user: fields.smtpUser,
        password,
        from: fields.smtpFrom,
        to: fields.notifyTo.split(',').map((address) => address.trim()),
    };
}

export async function getSmtpPassword(settings: Settings): Promise<string | null> {
    return settings.smtpPasswordEnc ? decrypt(settings.smtpPasswordEnc) : null;
}

/** Decrypted SMTP configuration, or null while incomplete. Does not look at `notifyOnError`: that switch belongs to the notifier, the test button works either way. */
export async function getMailConfig(settings?: Settings): Promise<MailConfig | null> {
    const s = settings ?? (await getSettings());
    return toMailConfig(s, await getSmtpPassword(s));
}

/** The Grist columns without the key, as stored or as typed in the form. */
export type GristFields = Pick<
    Settings,
    'gristUrl' | 'gristDocId' | 'gristSitesTable' | 'gristComponentsTable'
>;

/** Null until the server, the key, the document and the sites table are set. The key is taken separately so the test can use the typed one. */
export function toGristConfig(fields: GristFields, apiKey: string | null): GristConfig | null {
    if (!fields.gristUrl || !apiKey || !fields.gristDocId || !fields.gristSitesTable) return null;
    return {
        serverUrl: fields.gristUrl,
        apiKey,
        docId: fields.gristDocId,
        sitesTable: fields.gristSitesTable,
        componentsTable: fields.gristComponentsTable,
    };
}

export async function getGristApiKey(settings: Settings): Promise<string | null> {
    return settings.gristApiKeyEnc ? decrypt(settings.gristApiKeyEnc) : null;
}

/** Decrypted Grist configuration, or null while the push is off. */
export async function getGristConfig(settings?: Settings): Promise<GristConfig | null> {
    const s = settings ?? (await getSettings());
    return toGristConfig(s, await getGristApiKey(s));
}

/** Null unless every SharePoint field is filled in. */
export async function getSharePointConfig(): Promise<SharePointConfig | null> {
    const s = await getSettings();
    if (
        !s.spTenantId ||
        !s.spClientId ||
        !s.spCertThumbprint ||
        !s.spTenantName ||
        !s.spSiteName ||
        !s.spListName ||
        !s.spDateField
    ) {
        return null;
    }
    return {
        tenantId: s.spTenantId,
        clientId: s.spClientId,
        certThumbprint: s.spCertThumbprint,
        tenantName: s.spTenantName,
        siteName: s.spSiteName,
        listName: s.spListName,
        dateField: s.spDateField,
        certPath: path.join(spCertDir(), 'key.pem'),
    };
}
