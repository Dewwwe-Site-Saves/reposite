import type { Metadata } from 'next';
import { PageHeader } from '@/components/PageHeader';
import { LargeFilesBrowser } from '@/components/storage/LargeFilesBrowser';
import {
    formatGrowth,
    plural,
    StorageStats,
    type StatCard,
} from '@/components/storage/StorageStats';
import {
    getStorageOverview,
    getStorageRules,
    listAllLargeFiles,
    type StorageOverview,
} from '@/lib/db';
import { compileRuleActions, fromWebRoot } from '@/lib/engine/patterns';
import { formatSize } from '@/lib/format';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Large files' };

function statCards(overview: StorageOverview): StatCard[] {
    return [
        {
            label: 'Local copies',
            value: formatSize(overview.localCopyBytes),
            detail: `Downloaded files of ${plural(overview.measuredSites, 'site')}, on the Reposite server. Paths set to Don't download are not counted.`,
        },
        {
            label: 'Not on GitHub',
            value: formatSize(overview.localOnlyBytes),
            detail:
                overview.localOnlyFiles > 0
                    ? `${plural(overview.localOnlyFiles, 'file')} in the local copies only, latest version`
                    : 'Everything downloaded is on GitHub',
            tone: overview.localOnlyFiles > 0 ? 'warning' : undefined,
        },
        {
            label: 'Growth, last 30 days',
            value:
                overview.monthGrowthBytes === null ? '-' : formatGrowth(overview.monthGrowthBytes),
            detail: overview.topGrowth
                ? `${overview.topGrowth.domain} changed the most, ${formatGrowth(overview.topGrowth.bytes)}`
                : 'Needs a backup at least 30 days old',
        },
    ];
}

/** The largest files of every site as their last backup saw them, and the way to exclude one. */
export default async function LargeFilesPage() {
    const [overview, files] = await Promise.all([getStorageOverview(), listAllLargeFiles()]);
    const overLimit = files.filter((file) => file.overLimit);
    // The rules a backup of each listed site would apply, to tell the files one already takes in.
    const siteIds = [...new Set(files.map((file) => file.site.id))];
    const actionFor = new Map(
        await Promise.all(
            siteIds.map(
                async (siteId) =>
                    [siteId, compileRuleActions(await getStorageRules(siteId))] as const,
            ),
        ),
    );

    const rows = files.map((file) => {
        const webPath = fromWebRoot(file.path, file.site.webRootPath);
        return {
            key: String(file.id),
            domain: file.site.domain,
            path: webPath ?? file.path,
            sizeBytes: file.sizeBytes,
            localOnly: file.localOnly,
            overLimit: file.overLimit,
            changed: file.changed,
            exclude: webPath
                ? { siteId: file.site.id, domain: file.site.domain, path: webPath }
                : undefined,
            rule: webPath ? (actionFor.get(file.site.id)?.(webPath) ?? null) : null,
        };
    });

    return (
        <div className="space-y-4">
            <PageHeader
                title="Large files"
                subtitle="The biggest files in the last backup of each site, and those GitHub cannot take."
            />
            <StorageStats cards={statCards(overview)} />
            <section className="flex min-w-0 flex-col gap-3 rounded-surface bg-card p-5">
                <div>
                    <h2 className="text-sm font-semibold">Largest files across sites</h2>
                    <p className="text-sm text-muted-foreground">
                        From the last backup of each site, paths from its web root. Exclude a file
                        to keep it out of the next backups.
                    </p>
                </div>
                {overLimit.length > 0 && (
                    <div className="rounded-md bg-warning/10 p-3.5 text-sm">
                        <strong className="font-medium">
                            {plural(overLimit.length, 'file')}{' '}
                            {overLimit.length === 1 ? 'is' : 'are'} not on GitHub because of their
                            size.
                        </strong>{' '}
                        GitHub refuses files over 100 MB. They stay in the local copy on the
                        Reposite server: latest version only, no history. Exclude them if they are
                        not worth keeping, or make sure that server is itself backed up.
                    </div>
                )}
                {rows.length > 0 ? (
                    <LargeFilesBrowser rows={rows} />
                ) : (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                        No backup has measured a site yet: the next ones will.
                    </p>
                )}
            </section>
        </div>
    );
}
