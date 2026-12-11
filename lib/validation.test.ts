import { describe, expect, it } from 'vitest';
import {
    acknowledgeAlertsSchema,
    jobsQuerySchema,
    cronSchema,
    domainSchema,
    globalStorageRulesSchema,
    parseId,
    recipientsSchema,
    repoNameSchema,
    repoUrlSchema,
    runJobsSchema,
    settingsSchema,
    siteCreateSchema,
    siteUpdateSchema,
    storagePatternSchema,
    webRootPathSchema,
} from './validation';

const validSite = {
    domain: 'MySite.com',
    repo: 'mysite',
    repoUrl: 'https://github.com/org/mysite',
    protocol: 'ftp',
    host: 'ftp.mysite.com',
    port: 21,
    username: 'user',
    password: 'pass',
};

describe('domainSchema', () => {
    it('accepts and normalises hostnames', () => {
        expect(domainSchema.parse(' MySite.com ')).toBe('mysite.com');
        expect(domainSchema.parse('sub.my-site.co.uk')).toBe('sub.my-site.co.uk');
    });

    it('rejects anything that is not a bare hostname', () => {
        for (const value of [
            'localhost',
            'my site.com',
            'https://mysite.com',
            'mysite.com/',
            '../etc',
            '-bad.com',
        ]) {
            expect(domainSchema.safeParse(value).success, value).toBe(false);
        }
    });
});

describe('repoNameSchema', () => {
    it('accepts simple folder names', () => {
        expect(repoNameSchema.parse('my-site_v2.backup')).toBe('my-site_v2.backup');
    });

    it('rejects path traversal and separators', () => {
        for (const value of ['..', '.', 'a/b', 'a\\b', 'a b', '', 'x; rm -rf /']) {
            expect(repoNameSchema.safeParse(value).success, value).toBe(false);
        }
    });
});

describe('repoUrlSchema', () => {
    it('accepts GitHub HTTPS urls and appends .git', () => {
        expect(repoUrlSchema.parse('https://github.com/org/repo')).toBe(
            'https://github.com/org/repo.git',
        );
        expect(repoUrlSchema.parse('https://github.com/org/repo.git')).toBe(
            'https://github.com/org/repo.git',
        );
    });

    it('rejects ssh urls, credentials and other hosts', () => {
        for (const value of [
            'git@github.com:org/repo.git',
            'https://user:token@github.com/org/repo.git',
            'https://gitlab.com/org/repo.git',
            'https://github.com/org',
            'https://github.com/org/repo.git; echo pwned',
        ]) {
            expect(repoUrlSchema.safeParse(value).success, value).toBe(false);
        }
    });
});

describe('webRootPathSchema', () => {
    it('strips surrounding slashes and allows the root', () => {
        expect(webRootPathSchema.parse('/www/')).toBe('www');
        expect(webRootPathSchema.parse('public_html/site')).toBe('public_html/site');
        expect(webRootPathSchema.parse('')).toBe('');
    });

    it('rejects traversal', () => {
        expect(webRootPathSchema.safeParse('www/../etc').success).toBe(false);
        expect(webRootPathSchema.safeParse('./www').success).toBe(false);
    });
});

describe('cronSchema', () => {
    it('accepts valid expressions', () => {
        expect(cronSchema.parse('0 3 * * *')).toBe('0 3 * * *');
        expect(cronSchema.parse('*/15 * * * *')).toBe('*/15 * * * *');
    });

    it('rejects garbage', () => {
        expect(cronSchema.safeParse('every day').success).toBe(false);
        expect(cronSchema.safeParse('0 25 * * *').success).toBe(false);
    });
});

describe('siteCreateSchema', () => {
    it('applies defaults and normalisation', () => {
        const site = siteCreateSchema.parse(validSite);
        expect(site.domain).toBe('mysite.com');
        expect(site.repoUrl).toBe('https://github.com/org/mysite.git');
        expect(site.webRootPath).toBe('www');
        expect(site.cronSchedule).toBeNull();
        expect(site.spListItemId).toBeNull();
        expect(site.enabled).toBe(true);
    });

    it('turns an empty SharePoint id into null', () => {
        expect(
            siteCreateSchema.parse({ ...validSite, spListItemId: '  ' }).spListItemId,
        ).toBeNull();
        expect(siteCreateSchema.parse({ ...validSite, spListItemId: '12' }).spListItemId).toBe(
            '12',
        );
    });

    it('requires a password on create but not on update', () => {
        expect(siteCreateSchema.safeParse({ ...validSite, password: '' }).success).toBe(false);
        expect(siteUpdateSchema.parse({ ...validSite, password: '' }).password).toBeUndefined();
        expect(siteUpdateSchema.parse({ ...validSite, password: 'new' }).password).toBe('new');
    });

    it('validates port range and protocol', () => {
        expect(siteCreateSchema.safeParse({ ...validSite, port: 0 }).success).toBe(false);
        expect(siteCreateSchema.safeParse({ ...validSite, port: 70000 }).success).toBe(false);
        expect(siteCreateSchema.safeParse({ ...validSite, protocol: 'scp' }).success).toBe(false);
    });
});

describe('recipientsSchema', () => {
    it('normalises any separator to a comma-separated list, empty to null', () => {
        expect(recipientsSchema.parse(' A@x.com; b@y.org  c@z.net,')).toBe(
            'a@x.com, b@y.org, c@z.net',
        );
        expect(recipientsSchema.parse('')).toBeNull();
        expect(recipientsSchema.parse(null)).toBeNull();
        expect(recipientsSchema.parse(undefined)).toBeNull();
    });

    it('rejects a list with one bad address', () => {
        expect(recipientsSchema.safeParse('a@x.com, nope').success).toBe(false);
    });
});

describe('settingsSchema', () => {
    const base = {
        defaultCron: '0 2 * * *',
        concurrency: 2,
        retentionDays: 90,
        defaultInventoryCron: '0 4 * * *',
        inventoryRetentionDays: 14,
    };

    it('refuses to enable notifications without host, sender and recipients', () => {
        const result = settingsSchema.safeParse({ ...base, notifyOnError: true });
        expect(result.success).toBe(false);
        const paths = result.error?.issues.map((issue) => issue.path.join('.')).sort();
        expect(paths).toEqual(['notifyTo', 'smtpFrom', 'smtpHost']);
    });

    it('asks for the same SMTP block when only the inventory changes are switched on', () => {
        const result = settingsSchema.safeParse({ ...base, notifyOnInventoryChange: true });
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => issue.path.join('.')).sort()).toEqual([
            'notifyTo',
            'smtpFrom',
            'smtpHost',
        ]);
    });

    it('asks for the same SMTP block when only the inventory alerts are switched on', () => {
        const result = settingsSchema.safeParse({ ...base, notifyOnInventoryError: true });
        expect(result.success).toBe(false);
        expect(result.error?.issues.map((issue) => issue.path.join('.')).sort()).toEqual([
            'notifyTo',
            'smtpFrom',
            'smtpHost',
        ]);
    });

    it('accepts an incomplete SMTP block while notifications are off', () => {
        const result = settingsSchema.parse({ ...base, smtpHost: 'smtp.example.com' });
        expect(result).toMatchObject({
            notifyOnError: false,
            smtpHost: 'smtp.example.com',
            smtpPort: 587,
            smtpSecurity: 'starttls',
            notifyTo: null,
        });
    });

    it('treats an empty or masked password as "keep"', () => {
        expect(settingsSchema.parse({ ...base, smtpPassword: '' }).smtpPassword).toBeUndefined();
        expect(
            settingsSchema.parse({ ...base, smtpPassword: '••••••' }).smtpPassword,
        ).toBeUndefined();
        expect(settingsSchema.parse({ ...base, smtpPassword: 'pw' }).smtpPassword).toBe('pw');
    });

    it('stores the Grist server without its trailing slash and refuses anything but http(s)', () => {
        const result = settingsSchema.parse({ ...base, gristUrl: ' https://grist.example.com/ ' });
        expect(result).toMatchObject({
            gristUrl: 'https://grist.example.com',
            gristDocId: null,
            gristSitesTable: null,
            gristComponentsTable: null,
        });
        expect(settingsSchema.parse({ ...base, gristUrl: '' }).gristUrl).toBeNull();
        expect(settingsSchema.safeParse({ ...base, gristUrl: 'grist.example.com' }).success).toBe(
            false,
        );
        expect(settingsSchema.safeParse({ ...base, gristUrl: 'ftp://grist.test' }).success).toBe(
            false,
        );
    });

    it('treats an empty or masked Grist key as "keep"', () => {
        expect(
            settingsSchema.parse({ ...base, gristApiKey: '••••••' }).gristApiKey,
        ).toBeUndefined();
        expect(settingsSchema.parse({ ...base, gristApiKey: ' key ' }).gristApiKey).toBe('key');
    });
});

describe('jobsQuerySchema', () => {
    it('coerces query strings with defaults', () => {
        expect(jobsQuerySchema.parse({})).toEqual({ kind: 'backup', page: 1, pageSize: 20 });
        expect(
            jobsQuerySchema.parse({ siteId: '3', status: 'error', page: '2', pageSize: '50' }),
        ).toEqual({
            kind: 'backup',
            siteId: 3,
            status: 'error',
            page: 2,
            pageSize: 50,
        });
    });

    it('lists backups unless another kind, or all of them, is asked for', () => {
        expect(jobsQuerySchema.parse({ kind: 'inventory' }).kind).toBe('inventory');
        expect(jobsQuerySchema.parse({ kind: 'all' }).kind).toBe('all');
        expect(jobsQuerySchema.safeParse({ kind: 'scan' }).success).toBe(false);
    });

    it('accepts the tabs of the history as views', () => {
        expect(jobsQuerySchema.parse({ view: 'issues' }).view).toBe('issues');
        expect(jobsQuerySchema.safeParse({ view: 'done' }).success).toBe(false);
        // Two spellings of one filter: together one would win without saying so.
        expect(jobsQuerySchema.safeParse({ view: 'issues', status: 'error' }).success).toBe(false);
    });

    it('rejects unknown statuses and oversized pages', () => {
        expect(jobsQuerySchema.safeParse({ status: 'done' }).success).toBe(false);
        expect(jobsQuerySchema.safeParse({ pageSize: '500' }).success).toBe(false);
    });
});

describe('acknowledgeAlertsSchema', () => {
    it('takes the alerts named, or every open one up to an id', () => {
        expect(acknowledgeAlertsSchema.parse({ ids: [3, 7] })).toEqual({ ids: [3, 7] });
        expect(acknowledgeAlertsSchema.parse({ upTo: 12 })).toEqual({ upTo: 12 });
    });

    it('refuses a request that names nothing: "all of them" would close alerts nobody has seen', () => {
        expect(acknowledgeAlertsSchema.safeParse({}).success).toBe(false);
        expect(acknowledgeAlertsSchema.safeParse({ ids: [] }).success).toBe(false);
        expect(acknowledgeAlertsSchema.safeParse({ ids: [1], upTo: 5 }).success).toBe(false);
    });
});

describe('runJobsSchema', () => {
    it('queues backups by default', () => {
        expect(runJobsSchema.parse({})).toEqual({
            kind: 'backup',
            fullDownload: false,
            skipGit: false,
        });
    });

    it('accepts an inventory but none of the backup options with it', () => {
        expect(runJobsSchema.parse({ kind: 'inventory', siteIds: [3] }).kind).toBe('inventory');
        expect(runJobsSchema.safeParse({ kind: 'inventory', skipGit: true }).success).toBe(false);
        expect(runJobsSchema.safeParse({ kind: 'inventory', fullDownload: true }).success).toBe(
            false,
        );
    });
});

describe('parseId', () => {
    it('parses positive integers only', () => {
        expect(parseId('12')).toBe(12);
        for (const value of ['0', '-1', '1.5', 'abc', '', 'NaN']) {
            expect(parseId(value), value).toBeNull();
        }
    });
});

describe('storagePatternSchema', () => {
    it('accepts the syntax the engine and git agree on', () => {
        for (const value of [
            'wp-content/cache/',
            'error_log',
            '*.mp4',
            'wp-content/uploads/backwpup-*/',
            'wp-content/uploads/my file [1].pdf',
        ]) {
            expect(storagePatternSchema.safeParse(value).success, value).toBe(true);
        }
        expect(storagePatternSchema.parse('  wp-content/cache/  ')).toBe('wp-content/cache/');
    });

    it('refuses what one side would read differently, or nothing at all', () => {
        for (const value of [
            '',
            '   ',
            '/wp-content/cache/',
            'wp-content/**/big/',
            'wp-content\\cache',
            'wp-content//cache',
            'wp-content/../wp-config.php',
            './error_log',
            'wp-content/a\nb',
        ]) {
            expect(storagePatternSchema.safeParse(value).success, value).toBe(false);
        }
    });
});

describe('globalStorageRulesSchema', () => {
    const rule = { pattern: 'wp-content/cache/', action: 'exclude', enabled: true };

    it('defaults the optional texts to null and refuses a pattern listed twice', () => {
        expect(globalStorageRulesSchema.parse({ rules: [rule] }).rules[0]).toEqual({
            ...rule,
            description: null,
            category: null,
        });
        const twice = globalStorageRulesSchema.safeParse({ rules: [rule, { ...rule, id: 3 }] });
        expect(twice.success).toBe(false);
        expect(twice.error?.issues[0]?.path).toEqual(['rules', 1, 'pattern']);
    });

    it('refuses an unknown action', () => {
        expect(
            globalStorageRulesSchema.safeParse({ rules: [{ ...rule, action: 'skip' }] }).success,
        ).toBe(false);
    });
});
