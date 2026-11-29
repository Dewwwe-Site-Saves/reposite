import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from './logger';
import {
    applyStorageRules,
    compilePatterns,
    DEFAULT_STORAGE_RULES,
    GITHUB_FILE_LIMIT_BYTES,
    MANAGED_BEGIN,
    MANAGED_END,
    matchLocalCopy,
    measureLocalCopy,
    renderManagedBlock,
    replaceManagedBlock,
    toGitignorePattern,
} from './storage';
import type { StorageRule } from './types';

let localRoot: string;
const quiet = createLogger('[test]');

beforeEach(() => {
    localRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'reposite-storage-'));
});

afterEach(() => {
    fs.rmSync(localRoot, { recursive: true, force: true });
});

function writeLocal(relPath: string, content: string): void {
    const fullPath = path.join(localRoot, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
}

/** A sparse file: its size is reported without taking the space on disk. */
function writeSparse(relPath: string, sizeBytes: number): void {
    const fullPath = path.join(localRoot, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, '');
    fs.truncateSync(fullPath, sizeBytes);
}

describe('DEFAULT_STORAGE_RULES', () => {
    it('has unique keys and patterns', () => {
        const keys = DEFAULT_STORAGE_RULES.map((rule) => rule.key);
        const patterns = DEFAULT_STORAGE_RULES.map((rule) => rule.pattern);
        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(patterns).size).toBe(patterns.length);
    });
});

describe('toGitignorePattern', () => {
    it('anchors a pattern with a slash under the web root of the site', () => {
        expect(toGitignorePattern('www', 'wp-content/cache/')).toBe('/www/wp-content/cache/');
        expect(toGitignorePattern('domains/site.test/public_html', 'wp-content/debug.log')).toBe(
            '/domains/site.test/public_html/wp-content/debug.log',
        );
    });

    it('matches a bare name at any depth under the web root only', () => {
        expect(toGitignorePattern('www', 'error_log')).toBe('/www/**/error_log');
        expect(toGitignorePattern('www', '*.mp4')).toBe('/www/**/*.mp4');
    });

    it('anchors at the clone root when the site is the root of the account', () => {
        expect(toGitignorePattern('', 'wp-content/cache/')).toBe('/wp-content/cache/');
        expect(toGitignorePattern('', 'error_log')).toBe('/**/error_log');
    });

    it('escapes what git would read as a glob, and keeps * as one', () => {
        expect(toGitignorePattern('www', 'uploads/[draft]?/*.zip')).toBe(
            '/www/uploads/\\[draft\\]\\?/*.zip',
        );
        expect(toGitignorePattern('web*root', 'a/b')).toBe('/web\\*root/a/b');
    });
});

describe('replaceManagedBlock', () => {
    const block = renderManagedBlock(
        'www',
        [{ pattern: 'wp-content/cache/', action: 'exclude' }],
        [],
    );

    it('appends the block after the lines written by hand', () => {
        expect(replaceManagedBlock('# mine\n*.mmdb\n', block)).toBe(`# mine\n*.mmdb\n\n${block}\n`);
        expect(replaceManagedBlock('', block)).toBe(`${block}\n`);
    });

    it('takes a block that lost its end marker to the end of the file', () => {
        const orphan = `*.mmdb\n\n${MANAGED_BEGIN}\n/www/old/\n# mine, written after\n`;
        expect(replaceManagedBlock(orphan, block)).toBe(`*.mmdb\n\n${block}\n`);
    });

    it('replaces the block in place and keeps the rest', () => {
        const first = replaceManagedBlock('*.mmdb\n', block);
        const other = renderManagedBlock(
            'www',
            [{ pattern: 'error_log', action: 'localOnly' }],
            [],
        );
        const second = replaceManagedBlock(`${first}# after\n`, other);
        expect(second).toBe(`*.mmdb\n\n${other}\n# after\n`);
        expect(replaceManagedBlock(second, other)).toBe(second);
    });
});

describe('renderManagedBlock', () => {
    it('lists both actions and the files over the limit, in sections', () => {
        const rules: StorageRule[] = [
            { pattern: 'wp-content/cache/', action: 'exclude' },
            { pattern: '*.mp4', action: 'localOnly' },
        ];
        expect(renderManagedBlock('www', rules, ['www/big file*.zip']).split('\n')).toEqual([
            MANAGED_BEGIN,
            '# Not downloaded: not part of any snapshot',
            '/www/wp-content/cache/',
            '# Downloaded, kept out of GitHub: in the local copy on the Reposite server only',
            '/www/**/*.mp4',
            "# Over GitHub's 100 MB limit: in the local copy on the Reposite server only",
            '/www/big file\\*.zip',
            MANAGED_END,
        ]);
    });

    it('leaves out the empty sections', () => {
        expect(renderManagedBlock('www', [], [])).toBe(`${MANAGED_BEGIN}\n${MANAGED_END}`);
        expect(renderManagedBlock('', [], [])).toBe(`${MANAGED_BEGIN}\n${MANAGED_END}`);
    });

    it('takes the files of the backup itself back from the rules when the web root is the clone root', () => {
        const rules: StorageRule[] = [{ pattern: '*.sql', action: 'exclude' }];
        expect(renderManagedBlock('', rules, ['db.sql']).split('\n')).toEqual([
            MANAGED_BEGIN,
            '# Not downloaded: not part of any snapshot',
            '/**/*.sql',
            '# Files of the backup itself: no rule applies to them',
            '!/db.sql',
            '!/.gitignore',
            '!/README.md',
            '!/.reposite-manifest',
            // After the negations: a dump GitHub would refuse still stays out.
            "# Over GitHub's 100 MB limit: in the local copy on the Reposite server only",
            '/db.sql',
            MANAGED_END,
        ]);
    });
});

describe('measureLocalCopy', () => {
    it('sizes everything but .git, and flags what stays out of GitHub', async () => {
        writeLocal('.git/objects/pack', 'x'.repeat(1000));
        writeLocal('db.sql', 'x'.repeat(40));
        writeLocal('www/index.php', 'x'.repeat(10));
        writeLocal('www/wp-content/uploads/videos/a.mp4', 'x'.repeat(30));
        writeLocal('www/wp-content/uploads/b.mov', 'x'.repeat(20));
        writeLocal('www/wp-content/logs/debug.txt', 'x'.repeat(5));

        const report = await measureLocalCopy(
            localRoot,
            'www',
            compilePatterns(['wp-content/uploads/videos/', '*.mov']),
            new Set(['www/index.php']),
            quiet,
            35,
        );

        expect(report).toMatchObject({
            totalFiles: 5,
            totalBytes: 105,
            localOnlyFiles: 3,
            localOnlyBytes: 90,
        });
        expect(report.largest.map((file) => [file.path, file.localOnly, file.overLimit])).toEqual([
            // Over the limit first, then by size.
            ['db.sql', true, true],
            ['www/wp-content/uploads/videos/a.mp4', true, false],
            ['www/wp-content/uploads/b.mov', true, false],
            ['www/index.php', false, false],
            ['www/wp-content/logs/debug.txt', false, false],
        ]);
        expect(report.largest.find((file) => file.path === 'www/index.php')?.changed).toBe(true);
        expect(report.largest.find((file) => file.path === 'db.sql')?.changed).toBe(false);
    });

    it('applies the rules from the web root only', async () => {
        writeLocal('wp-content/cache/x.html', 'x');
        writeLocal('www/wp-content/cache/y.html', 'y');
        const report = await measureLocalCopy(
            localRoot,
            'www',
            compilePatterns(['wp-content/cache/']),
            new Set(),
            quiet,
        );
        expect(report.largest.filter((file) => file.localOnly).map((file) => file.path)).toEqual([
            'www/wp-content/cache/y.html',
        ]);
    });

    it('leaves out what it cannot read, with a warning', async () => {
        writeLocal('www/index.php', 'x'.repeat(10));
        writeLocal('www/private/secret.php', 'x');
        const locked = path.join(localRoot, 'www/private');
        fs.chmodSync(locked, 0o000);
        const entries: string[] = [];
        const log = createLogger('[test]', (entry) => entries.push(`${entry.level} ${entry.msg}`));
        try {
            const report = await measureLocalCopy(
                localRoot,
                'www',
                compilePatterns([]),
                new Set(),
                log,
            );
            expect(report.totalFiles).toBe(1);
        } finally {
            fs.chmodSync(locked, 0o755);
        }
        expect(
            entries.some((entry) => entry.startsWith('warn') && entry.includes('www/private/')),
        ).toBe(true);
    });

    it('reports an empty copy when the clone does not exist yet', async () => {
        const report = await measureLocalCopy(
            path.join(localRoot, 'missing'),
            'www',
            compilePatterns([]),
            new Set(),
            quiet,
        );
        expect(report).toEqual({
            totalFiles: 0,
            totalBytes: 0,
            localOnlyFiles: 0,
            localOnlyBytes: 0,
            largest: [],
        });
    });
});

describe('matchLocalCopy', () => {
    /** The signal of a request nobody abandons. */
    const NEVER = new AbortController().signal;

    beforeEach(() => {
        writeLocal('www/wp-content/uploads/wc-logs/a.log', 'x'.repeat(10));
        writeLocal('www/wp-content/uploads/wc-logs/old/b.log', 'x'.repeat(5));
        writeLocal('www/wp-content/uploads/photo.jpg', 'x'.repeat(100));
        writeLocal('www/error_log', 'x'.repeat(3));
        writeLocal('www/wp-admin/error_log', 'x'.repeat(4));
        writeLocal('db.sql', 'x'.repeat(1000));
    });

    it('counts every file under a matching folder', async () => {
        expect(
            await matchLocalCopy(localRoot, 'www', 'wp-content/uploads/wc-logs/', NEVER),
        ).toEqual({
            files: 2,
            bytes: 15,
        });
    });

    it('stops walking once the request is abandoned', async () => {
        const controller = new AbortController();
        controller.abort();
        expect(await matchLocalCopy(localRoot, 'www', 'error_log', controller.signal)).toEqual({
            files: 0,
            bytes: 0,
        });
    });

    it('finds a bare name at any depth of the web root only', async () => {
        expect(await matchLocalCopy(localRoot, 'www', 'error_log', NEVER)).toEqual({
            files: 2,
            bytes: 7,
        });
        expect(await matchLocalCopy(localRoot, 'www', '*.sql', NEVER)).toEqual({
            files: 0,
            bytes: 0,
        });
    });

    it('never counts the files of the repository when the web root is the clone root', async () => {
        writeLocal('.git/objects/pack/old.sql', 'x'.repeat(50));
        writeLocal('README.md', 'x'.repeat(20));
        writeLocal('wp-content/export.sql', 'x'.repeat(8));
        writeLocal('wp-content/README.md', 'x'.repeat(2));
        expect(await matchLocalCopy(localRoot, '', '*.sql', NEVER)).toEqual({ files: 1, bytes: 8 });
        expect(await matchLocalCopy(localRoot, '', 'README.md', NEVER)).toEqual({
            files: 1,
            bytes: 2,
        });
    });

    it('matches nothing when the fixed folders do not exist', async () => {
        expect(await matchLocalCopy(localRoot, 'www', 'wp-content/missing/*.zip', NEVER)).toEqual({
            files: 0,
            bytes: 0,
        });
        expect(
            await matchLocalCopy(path.join(localRoot, 'gone'), 'www', 'error_log', NEVER),
        ).toEqual({
            files: 0,
            bytes: 0,
        });
    });
});

describe('applyStorageRules', () => {
    it('writes the block next to the lines written by hand and warns about files over the limit', async () => {
        writeLocal('.gitignore', '*.mmdb\n');
        writeLocal('www/index.php', '<?php');
        writeSparse('www/wp-content/uploads/hero.mp4', GITHUB_FILE_LIMIT_BYTES + 1);
        const entries: string[] = [];
        const log = createLogger('[test]', (entry) => entries.push(`${entry.level} ${entry.msg}`));

        const report = await applyStorageRules(
            localRoot,
            'www',
            [{ pattern: 'wp-content/cache/', action: 'exclude' }],
            new Set(['www/index.php']),
            log,
        );

        expect(report.localOnlyFiles).toBe(1);
        const gitignore = fs.readFileSync(path.join(localRoot, '.gitignore'), 'utf8');
        expect(gitignore.startsWith('*.mmdb\n\n')).toBe(true);
        expect(gitignore).toContain('/www/wp-content/cache/\n');
        expect(gitignore).toContain('/www/wp-content/uploads/hero.mp4\n');
        expect(
            entries.some(
                (entry) =>
                    entry.startsWith('warn') &&
                    entry.endsWith(
                        "www/wp-content/uploads/hero.mp4 is 100.0 MB, over GitHub's 100 MB limit: kept in the local copy only, not pushed",
                    ),
            ),
        ).toBe(true);
    });

    it('drops a file from the block once it is back under the limit', async () => {
        writeSparse('www/big.zip', GITHUB_FILE_LIMIT_BYTES + 1);
        const log = createLogger('[test]');
        await applyStorageRules(localRoot, 'www', [], new Set(), log);
        expect(fs.readFileSync(path.join(localRoot, '.gitignore'), 'utf8')).toContain(
            '/www/big.zip',
        );

        fs.truncateSync(path.join(localRoot, 'www/big.zip'), 10);
        await applyStorageRules(localRoot, 'www', [], new Set(), log);
        expect(fs.readFileSync(path.join(localRoot, '.gitignore'), 'utf8')).toBe(
            `${MANAGED_BEGIN}\n${MANAGED_END}\n`,
        );
    });
});
