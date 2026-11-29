import fs from 'node:fs';
import path from 'node:path';

/**
 * What the site looked like when the local copy was last synced: for every file, its size and modification date on the remote. Committed with the snapshot, so that any clone of the repository (the production one, a developer's, a fresh one after a lost volume) decides what to download the same way. Git keeps no file dates: comparing the remote with the dates on disk re-downloads every file the host touched since that clone was last written, and misses a change that kept the size after a fresh clone, whose files are all dated from the clone.
 *
 * One JSON array per line, `[path, size, mtimeMs]`, sorted by path: a run that changes a few files changes a few lines.
 */
export const MANIFEST_FILE = '.reposite-manifest';

export interface ManifestEntry {
    size: number;
    /** Null when the server gives no date for the file. */
    mtimeMs: number | null;
}

/** Keyed by clone-relative path (`www/...`). */
export type Manifest = Map<string, ManifestEntry>;

/** An absent or unreadable manifest is an empty one: the sync then falls back on the dates on disk. Malformed lines are skipped. */
export function readManifest(localRoot: string): Manifest {
    const manifest: Manifest = new Map();
    let content: string;
    try {
        content = fs.readFileSync(path.join(localRoot, MANIFEST_FILE), 'utf8');
    } catch {
        return manifest;
    }
    for (const line of content.split('\n')) {
        if (!line) continue;
        try {
            const [relPath, size, mtimeMs] = JSON.parse(line) as unknown[];
            if (
                typeof relPath === 'string' &&
                typeof size === 'number' &&
                (typeof mtimeMs === 'number' || mtimeMs === null)
            ) {
                manifest.set(relPath, { size, mtimeMs });
            }
        } catch {
            // A line cut by a crash is ignored, its file is compared the old way.
        }
    }
    return manifest;
}

export function writeManifest(localRoot: string, manifest: Manifest): void {
    const lines = [...manifest.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([relPath, entry]) => JSON.stringify([relPath, entry.size, entry.mtimeMs]));
    fs.writeFileSync(
        path.join(localRoot, MANIFEST_FILE),
        lines.length ? `${lines.join('\n')}\n` : '',
    );
}
