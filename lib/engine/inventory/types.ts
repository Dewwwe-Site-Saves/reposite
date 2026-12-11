import type { LogEntry, RunOutcome } from '../types';

/** CMS the inventory knows how to read, one adapter each. */
export type CmsId = 'wordpress' | 'prestashop';

/** Product names, for the log and the interface. */
export const CMS_LABELS: Record<CmsId, string> = {
    wordpress: 'WordPress',
    prestashop: 'PrestaShop',
};

/** WordPress has plugins and must-use plugins, PrestaShop has modules, both have themes. */
export type ComponentType = 'plugin' | 'mu-plugin' | 'module' | 'theme';

export interface Component {
    type: ComponentType;
    /** Directory name, or the file name without its extension for a single-file plugin. Unique per type on a site. */
    slug: string;
    /** Display name from the component's own header, the slug when it has none. */
    name: string;
    /** Null when the component declares no version, which is common for must-use plugins. */
    version: string | null;
}

/**
 * A file or a folder that is not a component and still worth knowing about, because code can run from it: a script next to the core files or at the root of the uploads, a folder under `plugins/` that no plugin header names. Nothing says it is hostile; what matters is the day one appears.
 */
export interface WatchedPath {
    /** Relative to the web root. */
    path: string;
    type: 'file' | 'dir';
}

/**
 * Revision of what the adapters watch. To bump whenever a watch list changes (a folder more, a file name more): the paths a site has stored under another revision are then not compared with the next reading, which would otherwise report as new everything the longer list sees for the first time.
 */
export const WATCH_REVISION = 1;

export interface Inventory {
    cms: CmsId;
    /** Version of the CMS core. */
    version: string;
    /** Sorted by type, then slug. */
    components: Component[];
    /** Sorted by path. Null when this reading did not look, which says nothing about the site: whatever was known before still stands. */
    watched: WatchedPath[] | null;
}

/** What an adapter reads of a site. */
export interface CmsReading {
    version: string;
    components: Component[];
    /** Empty for a CMS whose adapter watches nothing. */
    watched: WatchedPath[];
}

export interface InventoryEntry {
    name: string;
    type: 'file' | 'dir';
}

/**
 * What an adapter sees of a site, live over a connection or in the local copy a backup keeps: listings and file contents, with paths relative to the web root (`''` is the web root itself, `wp-content/plugins` a directory under it). Any error is thrown as is and ends the reading: an inventory is complete or it is not stored, since whoever consumes it treats a missing component as an uninstalled one.
 */
export interface InventoryReader {
    /** Entries of a directory. A directory is listed once per run, later calls are served from memory. */
    list(dir: string): Promise<InventoryEntry[]>;
    /** Content of a file as text. Empty, with a warning in the log, when the file is larger than any header file should be. */
    readText(file: string): Promise<string>;
}

export interface CmsAdapter {
    id: CmsId;
    /** Decides from the entries of the web root alone. */
    detect(rootEntries: readonly InventoryEntry[]): boolean;
    read(reader: InventoryReader): Promise<CmsReading>;
}

export interface ReadInventoryOptions {
    /** Names the place being read, for the log and the error. */
    where: string;
    /** Whether the watched paths are part of the reading. Off for a copy that is not the whole site. */
    watch: boolean;
}

export interface InventoryOptions {
    signal?: AbortSignal;
    onLog?: (entry: LogEntry) => void;
}

export interface InventoryResult {
    status: RunOutcome;
    startedAt: Date;
    finishedAt: Date;
    durationMs: number;
    /** Null unless the run succeeded. */
    inventory: Inventory | null;
    errorMessage: string | null;
    /** Full text log of the run. */
    log: string;
}
