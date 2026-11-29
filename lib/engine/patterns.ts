/**
 * Storage rule patterns, without any I/O so that the browser can use them too (the warning under a path field). Syntax: relative to the web root, a pattern containing `/` is anchored there, a bare name matches at any depth, a trailing `/` matches directories only, `*` matches within one path segment.
 */

import type { StorageAction, StorageRule } from './types';

/** `relPath` is relative to the web root, without leading slash. */
export type PathMatcher = (relPath: string, isDir: boolean) => boolean;

/** Compiles patterns into one matcher. A directory-only pattern matches the directory itself, not the files under it: callers that walk a tree carry the match down. */
export function compilePatterns(patterns: readonly string[]): PathMatcher {
    const rules = patterns.map((pattern) => {
        const dirOnly = pattern.endsWith('/');
        const body = dirOnly ? pattern.slice(0, -1) : pattern;
        const anchor = body.includes('/') ? '^' : '(^|/)';
        const source = body
            .split('*')
            .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
            .join('[^/]*');
        return { dirOnly, regex: new RegExp(`${anchor}${source}$`) };
    });
    return (relPath, isDir) =>
        rules.some((rule) => (isDir || !rule.dirOnly) && rule.regex.test(relPath));
}

/** Whether `matcher` takes `relPath` in, through the file itself or one of its folders. */
function covers(matcher: PathMatcher, relPath: string): boolean {
    const segments = relPath.split('/');
    for (let depth = 1; depth < segments.length; depth++) {
        if (matcher(segments.slice(0, depth).join('/'), true)) return true;
    }
    return matcher(relPath, false);
}

/**
 * What a set of rules does with a file, by its path from the web root: the action of the rule that takes it in, itself or one of its folders, null when none does. `exclude` wins over `localOnly`, as in a run, where a file that is not downloaded has nothing left to keep out of GitHub.
 */
export function compileRuleActions(
    rules: readonly StorageRule[],
): (relPath: string) => StorageAction | null {
    const matcherFor = (action: StorageAction) =>
        compilePatterns(rules.filter((rule) => rule.action === action).map((rule) => rule.pattern));
    const exclude = matcherFor('exclude');
    const localOnly = matcherFor('localOnly');
    return (relPath) => {
        if (covers(exclude, relPath)) return 'exclude';
        return covers(localOnly, relPath) ? 'localOnly' : null;
    };
}

/** A typical file of each part of a site that is its content, not something it rebuilds. */
const CONTENT_SAMPLES: readonly { path: string; label: string }[] = [
    {
        path: 'wp-content/uploads/2026/01/photo.jpg',
        label: 'the media library (wp-content/uploads)',
    },
    { path: 'wp-content/plugins/plugin/plugin.php', label: 'the plugins' },
    { path: 'wp-content/themes/theme/style.css', label: 'the themes' },
    { path: 'wp-config.php', label: 'wp-config.php' },
    { path: 'wp-includes/version.php', label: 'the WordPress core files' },
    { path: 'wp-admin/index.php', label: 'the WordPress core files' },
    { path: 'index.php', label: 'the entry point of the site' },
    { path: 'img/p/1/1.jpg', label: 'the PrestaShop product images (img)' },
    { path: 'modules/module/module.php', label: 'the PrestaShop modules' },
    { path: 'app/config/parameters.php', label: 'the PrestaShop configuration' },
];

/**
 * What part of a site's own content a pattern would take in, or null when it only reaches what a site can rebuild. A warning, never a refusal: a site may well keep its videos out of GitHub on purpose.
 */
export function contentCoveredBy(pattern: string): string | null {
    if (!pattern.trim()) return null;
    const matcher = compilePatterns([pattern.trim()]);
    return CONTENT_SAMPLES.find((sample) => covers(matcher, sample.path))?.label ?? null;
}

/** The rules "Exclude…" can make from a file, its path relative to the web root. */
export interface FilePatterns {
    /** The file alone; a file at the web root has no folder to anchor it, so its name matches in any folder. */
    file: string;
    fileAnyDepth: boolean;
    /** Its folder, null for a file at the web root (that would be the whole site). */
    folder: string | null;
}

export function patternsForFile(relPath: string): FilePatterns {
    const slash = relPath.lastIndexOf('/');
    return {
        file: relPath,
        fileAnyDepth: slash === -1,
        folder: slash === -1 ? null : `${relPath.slice(0, slash)}/`,
    };
}

/** A path of the clone (`www/...`, `db.sql`) from the web root of the site, null outside it: the dump, which no rule can reach. */
export function fromWebRoot(clonePath: string, webRootPath: string): string | null {
    if (!webRootPath) return clonePath === 'db.sql' ? null : clonePath;
    const prefix = `${webRootPath}/`;
    return clonePath.startsWith(prefix) ? clonePath.slice(prefix.length) : null;
}
