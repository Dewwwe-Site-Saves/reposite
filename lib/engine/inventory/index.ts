import { errorMessage, isCancellation } from '../cancel';
import { createLogger } from '../logger';
import { createRemoteFactory, openClient, remoteRootDir } from '../remote';
import type { Logger, RunOutcome, SiteConfig } from '../types';
import { createRemoteReader } from './reader';
import { CMS_LABELS } from './types';
import type {
    CmsAdapter,
    Component,
    Inventory,
    InventoryOptions,
    InventoryReader,
    InventoryResult,
    ReadInventoryOptions,
} from './types';
import { prestashop } from './prestashop';
import { wordpress } from './wordpress';

export { createLocalReader, createRemoteReader } from './reader';
export * from './types';

/** Tried in order, the first whose `detect` accepts the web root reads the site. */
const ADAPTERS: readonly CmsAdapter[] = [wordpress, prestashop];

const TYPE_ORDER: readonly Component['type'][] = ['plugin', 'mu-plugin', 'module', 'theme'];

/**
 * Detects the CMS behind a reader and reads its version, its components and, when asked, the watched paths. Throws on anything that keeps the inventory from being complete.
 */
export async function readInventory(
    reader: InventoryReader,
    log: Logger,
    { where, watch }: ReadInventoryOptions,
): Promise<Inventory> {
    const rootEntries = await reader.list('');
    const adapter = ADAPTERS.find((candidate) => candidate.detect(rootEntries));
    if (!adapter) throw new Error(`No supported CMS found in ${where}`);
    const label = CMS_LABELS[adapter.id];
    log.info(`${label} detected in ${where}`);

    const reading = await adapter.read(reader);
    const watched = watch
        ? [...reading.watched].sort((a, b) => a.path.localeCompare(b.path, 'en'))
        : null;
    log.info(
        `${label} ${reading.version}, ${describeComponents(reading.components)}` +
            (watched
                ? `, ${watched.length} watched ${watched.length === 1 ? 'path' : 'paths'}`
                : ''),
    );
    return {
        cms: adapter.id,
        version: reading.version,
        components: sortComponents(reading.components),
        watched,
    };
}

/**
 * One inventory of one live site: which CMS runs there, in which version, with which plugins and themes, and which watched paths. Reads a handful of files over one connection and writes nothing, neither on the site nor locally. Never throws: the outcome is in `result.status`, with `errorMessage` and the complete log, and `result.inventory` is set only when everything could be read.
 */
export async function runInventory(
    site: SiteConfig,
    options: InventoryOptions = {},
): Promise<InventoryResult> {
    const { signal } = options;
    const log = createLogger(`[${site.domain}]`, options.onLog);
    const startedAt = new Date();
    const rootDir = remoteRootDir(site);
    let inventory: Inventory | null = null;
    let status: RunOutcome = 'success';
    let errorText: string | null = null;

    try {
        const client = await openClient(createRemoteFactory(site), { log, signal });
        try {
            const reader = createRemoteReader(client, rootDir, { log, signal });
            inventory = await readInventory(reader, log, { where: rootDir, watch: true });
        } finally {
            await client.close().catch(() => undefined);
        }
    } catch (error) {
        if (isCancellation(error)) {
            status = 'cancelled';
            errorText = 'Cancelled by user';
            log.warn('Inventory cancelled');
        } else {
            status = 'error';
            errorText = errorMessage(error);
            log.error(`Inventory failed: ${errorText}`);
        }
    }

    const finishedAt = new Date();
    const durationMs = finishedAt.getTime() - startedAt.getTime();
    const seconds = Math.round(durationMs / 1000);
    log.info(`Inventory ${status.toUpperCase()} in ${Math.floor(seconds / 60)}m ${seconds % 60}s`);

    return {
        status,
        startedAt,
        finishedAt,
        durationMs,
        inventory,
        errorMessage: errorText,
        log: log.text(),
    };
}

function sortComponents(components: readonly Component[]): Component[] {
    return [...components].sort(
        (a, b) =>
            TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) ||
            a.slug.localeCompare(b.slug, 'en'),
    );
}

/** `10 plugin, 1 mu-plugin, 5 theme`: the types that have something, in display order. */
function describeComponents(components: readonly Component[]): string {
    const counts = TYPE_ORDER.map((type) => ({
        type,
        count: components.filter((component) => component.type === type).length,
    })).filter(({ count }) => count > 0);
    if (counts.length === 0) return 'no component';
    return counts.map(({ type, count }) => `${count} ${type}`).join(', ');
}
