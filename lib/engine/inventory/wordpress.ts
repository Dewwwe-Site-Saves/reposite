import { isBackupArtifact } from '../sync';
import type {
    CmsAdapter,
    CmsReading,
    Component,
    InventoryEntry,
    InventoryReader,
    WatchedPath,
} from './types';

const VERSION_FILE = 'wp-includes/version.php';
const CONTENT_DIR = 'wp-content';
const UPLOADS_DIR = `${CONTENT_DIR}/uploads`;
/** WordPress looks for a header in the first 8 KB of a file and nowhere else. */
const HEADER_CHARS = 8192;

/** Extensions a web server commonly hands to PHP: `.php`, its numbered variants (`.php5`, `.php7`), `.phtml`, `.pht`, `.phar`. */
const SCRIPT_EXTENSION = /\.(?:php\d?|phtml|pht|phar)$/i;
/** Per-directory configuration, which can switch PHP on where it was off or prepend a file to every request. */
const CONFIG_FILES: readonly string[] = ['.htaccess', '.user.ini'];

/** What one of the component folders holds: its components, and what else there is watched. */
type FolderReading = Pick<CmsReading, 'components' | 'watched'>;

/**
 * WordPress, read the way WordPress reads itself: the core version from `wp-includes/version.php`, plugins and themes from the comment header of their main file. Whether a plugin is active lives in the database, not in the files, so every installed plugin is reported.
 *
 * Watched, in six folders and no deeper (the web root, `wp-content`, `plugins`, `mu-plugins`, `themes`, `uploads`): every file a server may run or obey (`isWatchedFile`) that is not itself a component, and under the three component folders every folder that is not a component. The stock files are part of it, `wp-login.php` as much as a dropped script: what counts is the comparison with the previous reading, and no list of core files has to follow WordPress.
 */
export const wordpress: CmsAdapter = {
    id: 'wordpress',

    detect: (rootEntries) => hasDir(rootEntries, 'wp-includes'),

    async read(reader) {
        const version = parseCoreVersion(await reader.readText(VERSION_FILE));
        if (!version) throw new Error(`No $wp_version found in ${VERSION_FILE}`);

        const root = await reader.list('');
        if (!hasDir(root, CONTENT_DIR)) {
            throw new Error(
                `No ${CONTENT_DIR} directory at the web root (a relocated content directory is not supported)`,
            );
        }
        const content = await reader.list(CONTENT_DIR);
        const components: Component[] = [];
        // What a backup drops at the web root is its own: a run cut short leaves the dump helper there until the next one, and it is no news about the site.
        const ownFiles = new Set(
            root.map((entry) => entry.name).filter((name) => isBackupArtifact(name)),
        );
        const watched = [
            ...watchedFiles('', root, ownFiles),
            ...watchedFiles(CONTENT_DIR, content),
        ];
        const folders = [
            ['plugins', readPlugins],
            ['mu-plugins', readMustUsePlugins],
            ['themes', readThemes],
        ] as const;
        for (const [name, readFolder] of folders) {
            if (!hasDir(content, name)) continue;
            const folder = await readFolder(reader);
            components.push(...folder.components);
            watched.push(...folder.watched);
        }
        if (hasDir(content, 'uploads')) {
            watched.push(...watchedFiles(UPLOADS_DIR, await reader.list(UPLOADS_DIR)));
        }
        return { version, components, watched };
    },
};

/** Whether a file is one a web server may run as PHP, or one that tells it what to run. */
export function isWatchedFile(name: string): boolean {
    return SCRIPT_EXTENSION.test(name) || CONFIG_FILES.includes(name.toLowerCase());
}

/** `$wp_version = '6.4.3';` */
export function parseCoreVersion(text: string): string | null {
    return /\$wp_version\s*=\s*(['"])([^'"]+)\1/.exec(text)?.[2] ?? null;
}

/**
 * Value of a `Field: value` header line, matched like `get_file_data()` does: in the first 8 KB, any comment decoration in front, a comment terminator or `?>` trimmed off the end. Null when the field is absent or empty.
 */
export function headerField(text: string, field: string): string | null {
    const head = text.slice(0, HEADER_CHARS).replace(/\r/g, '\n');
    const match = new RegExp(`^(?:[ \\t]*<\\?php)?[ \\t/*#@]*${field}:(.*)$`, 'mi').exec(head);
    if (!match) return null;
    const value = match[1].replace(/\s*(?:\*\/|\?>).*/, '').trim();
    return value === '' ? null : value;
}

function hasDir(entries: readonly InventoryEntry[], name: string): boolean {
    return entries.some((entry) => entry.type === 'dir' && entry.name === name);
}

function phpFiles(entries: readonly InventoryEntry[]): string[] {
    return entries
        .filter((entry) => entry.type === 'file' && entry.name.endsWith('.php'))
        .map((entry) => entry.name)
        .sort();
}

function withoutExtension(fileName: string): string {
    return fileName.slice(0, fileName.lastIndexOf('.'));
}

/** The watched files of one directory, without those named in `except`: the ones reported as components, the backup's own at the web root. `dir` is `''` for the web root. */
function watchedFiles(
    dir: string,
    entries: readonly InventoryEntry[],
    except: ReadonlySet<string> = new Set(),
): WatchedPath[] {
    return entries
        .filter(
            (entry) =>
                entry.type === 'file' && isWatchedFile(entry.name) && !except.has(entry.name),
        )
        .map((entry) => ({ path: dir === '' ? entry.name : `${dir}/${entry.name}`, type: 'file' }));
}

/** The folders of a component directory that turned out not to be components. */
function otherDirs(
    dir: string,
    entries: readonly InventoryEntry[],
    components: ReadonlySet<string>,
): WatchedPath[] {
    return entries
        .filter((entry) => entry.type === 'dir' && !components.has(entry.name))
        .map((entry) => ({ path: `${dir}/${entry.name}`, type: 'dir' }));
}

async function readPlugins(reader: InventoryReader): Promise<FolderReading> {
    const dir = `${CONTENT_DIR}/plugins`;
    const entries = await reader.list(dir);
    const plugins: Component[] = [];
    /** Names of the entries that are plugins: a file and a folder cannot share one. */
    const found = new Set<string>();

    // A PHP file directly under plugins/ is a plugin of its own when it carries a header; the stock index.php never does.
    for (const file of phpFiles(entries)) {
        if (file === 'index.php') continue;
        const text = await reader.readText(`${dir}/${file}`);
        const name = headerField(text, 'Plugin Name');
        if (name) {
            found.add(file);
            plugins.push({
                type: 'plugin',
                slug: withoutExtension(file),
                name,
                version: headerField(text, 'Version'),
            });
        }
    }

    for (const entry of entries) {
        if (entry.type !== 'dir') continue;
        const pluginDir = `${dir}/${entry.name}`;
        // Any PHP file at the root of the directory may be the main file. `<dir>/<dir>.php` is the convention and comes first, so one read settles almost every plugin; index.php is the least likely and comes last.
        const candidates = phpFiles(await reader.list(pluginDir)).sort(
            (a, b) => mainFileRank(a, entry.name) - mainFileRank(b, entry.name),
        );
        for (const file of candidates) {
            const text = await reader.readText(`${pluginDir}/${file}`);
            const name = headerField(text, 'Plugin Name');
            if (!name) continue;
            found.add(entry.name);
            plugins.push({
                type: 'plugin',
                slug: entry.name,
                name,
                version: headerField(text, 'Version'),
            });
            break;
        }
    }
    return {
        components: plugins,
        watched: [...watchedFiles(dir, entries, found), ...otherDirs(dir, entries, found)],
    };
}

function mainFileRank(fileName: string, dirName: string): number {
    if (fileName === `${dirName}.php`) return 0;
    return fileName === 'index.php' ? 2 : 1;
}

/** WordPress loads every PHP file at the root of mu-plugins/, header or not, and nothing from its folders: a must-use plugin that lives in one is loaded by a file at the root, so every folder there is watched. */
async function readMustUsePlugins(reader: InventoryReader): Promise<FolderReading> {
    const dir = `${CONTENT_DIR}/mu-plugins`;
    const entries = await reader.list(dir);
    const plugins: Component[] = [];
    const found = new Set<string>();
    for (const file of phpFiles(entries)) {
        if (file === 'index.php') continue;
        const text = await reader.readText(`${dir}/${file}`);
        const slug = withoutExtension(file);
        found.add(file);
        plugins.push({
            type: 'mu-plugin',
            slug,
            name: headerField(text, 'Plugin Name') ?? slug,
            version: headerField(text, 'Version'),
        });
    }
    return {
        components: plugins,
        watched: [...watchedFiles(dir, entries, found), ...otherDirs(dir, entries, found)],
    };
}

/** A theme is a directory with a style.css, whose header names it. */
async function readThemes(reader: InventoryReader): Promise<FolderReading> {
    const dir = `${CONTENT_DIR}/themes`;
    const entries = await reader.list(dir);
    const themes: Component[] = [];
    const found = new Set<string>();
    for (const entry of entries) {
        if (entry.type !== 'dir') continue;
        const themeDir = `${dir}/${entry.name}`;
        const hasStylesheet = (await reader.list(themeDir)).some(
            (file) => file.type === 'file' && file.name === 'style.css',
        );
        if (!hasStylesheet) continue;
        const text = await reader.readText(`${themeDir}/style.css`);
        found.add(entry.name);
        themes.push({
            type: 'theme',
            slug: entry.name,
            name: headerField(text, 'Theme Name') ?? entry.name,
            version: headerField(text, 'Version'),
        });
    }
    return {
        components: themes,
        watched: [...watchedFiles(dir, entries), ...otherDirs(dir, entries, found)],
    };
}
