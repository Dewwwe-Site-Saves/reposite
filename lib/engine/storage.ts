import fs from 'node:fs';
import path from 'node:path';
import { MANIFEST_FILE } from './manifest';
import { compilePatterns, fromWebRoot, type PathMatcher } from './patterns';
import type { Logger, StorageFile, StorageReport, StorageRule } from './types';

/**
 * What a backup leaves out, and what it reports about the size of what it keeps.
 *
 * A rule is a path pattern relative to the web root with gitignore-like semantics: a pattern containing `/` is anchored at the web root, a bare name matches at any depth, a trailing `/` matches directories only, `*` matches within one path segment. Its action says which step leaves the path out: `exclude` at the scan (never downloaded, so not in the local copy, not on GitHub, not in any snapshot), `localOnly` at the commit (downloaded into the local copy, written to the `.gitignore` of the clone). Any file over GitHub's limit is kept out of GitHub whatever the rules say, since the push would be refused.
 */

export { compilePatterns, type PathMatcher } from './patterns';

/** GitHub refuses a push that carries a file over 100 MiB. */
export const GITHUB_FILE_LIMIT_BYTES = 100 * 1024 * 1024;

/** Root entries that belong to the repository, not to the site: never measured. */
const REPOSITORY_FILES = new Set(['.git', '.gitignore', 'README.md', MANIFEST_FILE]);

/** Files at the clone root that no rule may reach: with an empty web root they sit among the site's files, and a bare-name pattern (`*.sql`) would match them. */
const UNRULED_FILES = ['db.sql', '.gitignore', 'README.md', MANIFEST_FILE];

/** How many of the largest files a report lists, besides every file over the limit. */
const LARGEST_COUNT = 50;

export interface DefaultStorageRule extends StorageRule {
    /** Stable identity of a default: the database matches the seeded rows on it, so a default can be renamed or reworded without being added twice. */
    key: string;
    category: string;
    description: string;
}

/**
 * Seed of the rules. Only what is regenerable or foreign to the site belongs here (archives produced by backup plugins, caches, update leftovers, logs): never uploads, plugins, themes or configuration, however large.
 */
export const DEFAULT_STORAGE_RULES: readonly DefaultStorageRule[] = [
    {
        key: 'updraftplus',
        pattern: 'wp-content/updraft/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'UpdraftPlus',
    },
    {
        key: 'ai1wm',
        pattern: 'wp-content/ai1wm-backups/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'All-in-One WP Migration',
    },
    {
        key: 'duplicator-lite',
        pattern: 'wp-content/backups-dup-lite/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'Duplicator',
    },
    {
        key: 'duplicator-pro',
        pattern: 'wp-content/backups-dup-pro/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'Duplicator Pro',
    },
    {
        key: 'backwpup',
        pattern: 'wp-content/uploads/backwpup-*/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'BackWPup',
    },
    {
        key: 'wpvivid',
        pattern: 'wp-content/wpvividbackups/',
        action: 'exclude',
        category: 'Backup plugin archives',
        description: 'WPvivid',
    },
    {
        key: 'cache',
        pattern: 'wp-content/cache/',
        action: 'exclude',
        category: 'Caches',
        description: 'WP Rocket, W3 Total Cache and other page caches',
    },
    {
        key: 'litespeed',
        pattern: 'wp-content/litespeed/',
        action: 'exclude',
        category: 'Caches',
        description: 'LiteSpeed Cache',
    },
    {
        key: 'divi-cache',
        pattern: 'wp-content/et-cache/',
        action: 'exclude',
        category: 'Caches',
        description: 'Divi',
    },
    {
        key: 'upgrade',
        pattern: 'wp-content/upgrade/',
        action: 'exclude',
        category: 'Logs and update leftovers',
        description: 'Core and plugin updates in progress',
    },
    {
        key: 'upgrade-temp-backup',
        pattern: 'wp-content/upgrade-temp-backup/',
        action: 'exclude',
        category: 'Logs and update leftovers',
        description: 'Copies kept by WordPress during an update',
    },
    {
        key: 'temp-write-test',
        pattern: 'wp-content/temp-write-test-*',
        action: 'exclude',
        category: 'Logs and update leftovers',
        description: 'Write tests left by updates',
    },
    {
        key: 'debug-log',
        pattern: 'wp-content/debug.log',
        action: 'exclude',
        category: 'Logs and update leftovers',
        description: 'WordPress debug log',
    },
    {
        key: 'error-log',
        pattern: 'error_log',
        action: 'exclude',
        category: 'Logs and update leftovers',
        description: 'PHP error logs, in any folder',
    },
];

/** The patterns of the default rules that skip a path at the scan. */
export const DEFAULT_EXCLUDES: readonly string[] = DEFAULT_STORAGE_RULES.filter(
    (rule) => rule.action === 'exclude',
).map((rule) => rule.pattern);

export function patternsFor(
    rules: readonly StorageRule[],
    action: StorageRule['action'],
): string[] {
    return rules.filter((rule) => rule.action === action).map((rule) => rule.pattern);
}

// ============ Size report ============

/**
 * Walks the local copy of the site (its files and the dump; not `.git` nor the files of the repository itself) and sizes it. A file is `localOnly` when a `localOnly` rule matches it or one of its folders, or when it is over GitHub's limit; files outside the web root (the dump) only fall under the limit. `changed` holds the clone-relative paths written by this run. Asynchronous on purpose: a copy of 100k files on a NAS disk takes seconds to stat, the server keeps answering meanwhile. An entry that cannot be read (gone since the listing, no permission) is left out of the report with a warning, never a failure.
 */
export async function measureLocalCopy(
    localRoot: string,
    webRootPath: string,
    localOnly: PathMatcher,
    changed: ReadonlySet<string>,
    log: Logger,
    limitBytes = GITHUB_FILE_LIMIT_BYTES,
): Promise<StorageReport> {
    const files: StorageFile[] = [];
    const unreadable: string[] = [];

    /** `relDir` is relative to the clone root, '' for the root itself. */
    async function walk(dir: string, relDir: string, inheritedLocal: boolean): Promise<void> {
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch (error) {
            if (relDir === '' && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
            unreadable.push(relDir ? `${relDir}/` : '.');
            return;
        }
        const pending: Promise<void>[] = [];
        for (const entry of entries) {
            if (relDir === '' && REPOSITORY_FILES.has(entry.name)) continue;
            const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
            const fullPath = path.join(dir, entry.name);
            const sitePath = fromWebRoot(relPath, webRootPath);
            if (entry.isDirectory()) {
                const matched = sitePath !== null && localOnly(sitePath, true);
                await walk(fullPath, relPath, inheritedLocal || matched);
            } else if (entry.isFile()) {
                const ruled = inheritedLocal || (sitePath !== null && localOnly(sitePath, false));
                pending.push(
                    fs.promises.stat(fullPath).then(
                        ({ size }) => {
                            files.push({
                                path: relPath,
                                sizeBytes: size,
                                localOnly: ruled || size > limitBytes,
                                overLimit: size > limitBytes,
                                changed: changed.has(relPath),
                            });
                        },
                        () => {
                            unreadable.push(relPath);
                        },
                    ),
                );
            }
        }
        await Promise.all(pending);
    }

    await walk(localRoot, '', false);
    if (unreadable.length > 0) {
        const shown = unreadable.slice(0, 5).join(', ');
        const more = unreadable.length > 5 ? ` and ${unreadable.length - 5} more` : '';
        log.warn(`Storage report: could not read ${shown}${more}, left out of the sizes`);
    }

    const bySize = [...files].sort(
        (a, b) => b.sizeBytes - a.sizeBytes || a.path.localeCompare(b.path),
    );
    const overLimit = bySize.filter((file) => file.overLimit);
    const largest = [
        ...overLimit,
        ...bySize.filter((file) => !file.overLimit).slice(0, LARGEST_COUNT),
    ];
    const kept = files.filter((file) => file.localOnly);
    return {
        totalFiles: files.length,
        totalBytes: sum(files),
        localOnlyFiles: kept.length,
        localOnlyBytes: sum(kept),
        largest,
    };
}

export interface PatternMatch {
    files: number;
    bytes: number;
}

/**
 * What one pattern matches in the local copy of a site today, for the preview of a rule before it is saved. A pattern anchored at the web root is only walked from its fixed folders (`wp-content/uploads/wc-logs/` reads that folder alone); a bare name walks the whole web root, minus the repository's own entries when the web root is the clone root. Unreadable entries are skipped silently: a preview is an estimate. The walk stops when `signal` fires and returns what it had counted, which nobody reads: the form asks again at each keystroke, and a walk of every site per abandoned request would pile up on a slow disk.
 */
export async function matchLocalCopy(
    localRoot: string,
    webRootPath: string,
    pattern: string,
    signal: AbortSignal,
): Promise<PatternMatch> {
    const matcher = compilePatterns([pattern]);
    const body = pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
    const fixed: string[] = [];
    if (body.includes('/')) {
        for (const segment of body.split('/').slice(0, -1)) {
            if (segment.includes('*')) break;
            fixed.push(segment);
        }
    }
    const result: PatternMatch = { files: 0, bytes: 0 };

    async function walk(dir: string, relDir: string, matched: boolean): Promise<void> {
        if (signal.aborted) return;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        const pending: Promise<void>[] = [];
        for (const entry of entries) {
            if (signal.aborted) break;
            const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
            if (!webRootPath && (relPath === '.git' || UNRULED_FILES.includes(relPath))) continue;
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                await walk(fullPath, relPath, matched || matcher(relPath, true));
            } else if (entry.isFile() && (matched || matcher(relPath, false))) {
                pending.push(
                    fs.promises.stat(fullPath).then(
                        ({ size }) => {
                            result.files++;
                            result.bytes += size;
                        },
                        () => undefined,
                    ),
                );
            }
        }
        await Promise.all(pending);
    }

    await walk(path.join(localRoot, webRootPath, ...fixed), fixed.join('/'), false);
    return result;
}

function sum(files: StorageFile[]): number {
    return files.reduce((total, file) => total + file.sizeBytes, 0);
}

// ============ .gitignore ============

export const MANAGED_BEGIN =
    '# >>> Managed by Reposite: rewritten at every backup, change the rules in the app';
export const MANAGED_END = '# <<< Managed by Reposite';

/**
 * The managed block of the clone's `.gitignore`. Both kinds of rules are written: an `exclude` rule has no effect on git (its paths are never on disk), it is listed so that the repository says everything its snapshots lack. Patterns are rewritten from the web root to the clone root (`webRootPath` differs per site), files over the limit are listed one by one. With an empty web root the rules are followed by negations for the repository's own files, which a bare-name pattern would otherwise take out of the snapshots; the files over the limit come last, so a dump too large to push still stays out.
 */
export function renderManagedBlock(
    webRootPath: string,
    rules: readonly StorageRule[],
    overLimit: readonly string[],
): string {
    const lines = [MANAGED_BEGIN];
    const section = (title: string, entries: string[]) => {
        if (entries.length === 0) return;
        lines.push(`# ${title}`, ...entries);
    };
    section(
        'Not downloaded: not part of any snapshot',
        patternsFor(rules, 'exclude').map((pattern) => toGitignorePattern(webRootPath, pattern)),
    );
    section(
        'Downloaded, kept out of GitHub: in the local copy on the Reposite server only',
        patternsFor(rules, 'localOnly').map((pattern) => toGitignorePattern(webRootPath, pattern)),
    );
    if (!webRootPath && rules.length > 0) {
        section(
            'Files of the backup itself: no rule applies to them',
            UNRULED_FILES.map((name) => `!/${escapeGlob(name, true)}`),
        );
    }
    section(
        "Over GitHub's 100 MB limit: in the local copy on the Reposite server only",
        overLimit.map((relPath) => `/${escapeGlob(relPath, true)}`),
    );
    lines.push(MANAGED_END);
    return lines.join('\n');
}

/** A pattern relative to the web root, as a `.gitignore` line relative to the clone root. */
export function toGitignorePattern(webRootPath: string, pattern: string): string {
    const prefix = webRootPath ? `/${escapeGlob(webRootPath, true)}/` : '/';
    const body = pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
    const escaped = escapeGlob(pattern, false);
    return body.includes('/') ? `${prefix}${escaped}` : `${prefix}**/${escaped}`;
}

/** Escapes what git reads as glob or syntax and our patterns read literally; `*` too for a literal path. */
function escapeGlob(value: string, literalStar: boolean): string {
    const special = literalStar ? /[\\[\]?*!#]/g : /[\\[\]?!#]/g;
    return value.replace(special, '\\$&').replace(/ $/, '\\ ');
}

/** `content` with its managed block replaced by `block`, or with `block` appended. Lines outside the block are kept as they are. A block that lost its end marker (an edit on GitHub) runs to the end of the file: appending a second one would make the next run cut everything between the two. */
export function replaceManagedBlock(content: string, block: string): string {
    const lines = content.split('\n');
    const begin = lines.indexOf(MANAGED_BEGIN);
    if (begin !== -1) {
        const end = lines.indexOf(MANAGED_END, begin);
        if (end !== -1) {
            lines.splice(begin, end - begin + 1, block);
            return lines.join('\n');
        }
        const before = lines.slice(0, begin).join('\n').replace(/\n*$/, '');
        return `${before ? `${before}\n\n` : ''}${block}\n`;
    }
    const kept = content.replace(/\n*$/, '');
    return `${kept ? `${kept}\n\n` : ''}${block}\n`;
}

// ============ Step of a backup ============

/**
 * Sizes the local copy, writes the managed block of its `.gitignore` and logs what stays out of GitHub. Runs after the sync, before the commit: the commit then leaves out (and stops tracking) everything the block lists.
 */
export async function applyStorageRules(
    localRoot: string,
    webRootPath: string,
    rules: readonly StorageRule[],
    changed: ReadonlySet<string>,
    log: Logger,
): Promise<StorageReport> {
    const report = await measureLocalCopy(
        localRoot,
        webRootPath,
        compilePatterns(patternsFor(rules, 'localOnly')),
        changed,
        log,
    );
    const overLimit = report.largest.filter((file) => file.overLimit);
    for (const file of overLimit) {
        log.warn(
            `${file.path} is ${formatMb(file.sizeBytes)}, over GitHub's 100 MB limit: kept in the local copy only, not pushed`,
        );
    }

    const gitignore = path.join(localRoot, '.gitignore');
    const current = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8') : '';
    const next = replaceManagedBlock(
        current,
        renderManagedBlock(
            webRootPath,
            rules,
            overLimit.map((file) => file.path),
        ),
    );
    if (next !== current) fs.writeFileSync(gitignore, next);

    const changedLargest = report.largest
        .filter((file) => file.changed && !file.overLimit)
        .slice(0, 5);
    if (changedLargest.length > 0) {
        log.info(
            `Largest files written by this run: ${changedLargest.map((file) => `${file.path} (${formatMb(file.sizeBytes)})`).join(', ')}`,
        );
    }
    log.info(
        `Local copy: ${report.totalFiles} files, ${formatMb(report.totalBytes)}; kept out of GitHub: ${report.localOnlyFiles} files, ${formatMb(report.localOnlyBytes)}`,
    );
    return report;
}

function formatMb(bytes: number): string {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
