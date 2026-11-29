import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LocalDateTime } from '@/components/LocalDateTime';
import { LargeFilesTable } from '@/components/storage/LargeFilesTable';
import { SiteStorageRules } from '@/components/storage/SiteStorageRules';
import {
    formatGrowth,
    plural,
    StorageStats,
    type StatCard,
} from '@/components/storage/StorageStats';
import { getSite, getSiteStorage, getStorageRules, type StorageStats as Stats } from '@/lib/db';
import { compileRuleActions, fromWebRoot } from '@/lib/engine/patterns';
import { formatSize } from '@/lib/format';
import { parseId } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Site storage' };

function statCards(stats: Stats): StatCard[] {
    const growth = stats.previousBytes === null ? null : stats.localCopyBytes - stats.previousBytes;
    const month = stats.monthAgoBytes === null ? null : stats.localCopyBytes - stats.monthAgoBytes;
    return [
        {
            label: 'On the Reposite server',
            value: formatSize(stats.localCopyBytes),
            detail: `${plural(stats.localCopyFiles, 'file')} downloaded. Paths set to Don't download are not counted.`,
        },
        {
            label: 'Not on GitHub',
            value: formatSize(stats.localOnlyBytes),
            detail:
                stats.localOnlyFiles > 0
                    ? `${plural(stats.localOnlyFiles, 'file')} in the local copy only, latest version`
                    : 'Everything downloaded is on GitHub',
            tone: stats.localOnlyFiles > 0 ? 'warning' : undefined,
        },
        {
            label: 'Since previous backup',
            value: growth === null ? '-' : formatGrowth(growth),
            detail:
                growth === null
                    ? 'First backup that measured the site'
                    : month === null
                      ? 'Downloaded files only'
                      : `${formatGrowth(month)} over 30 days, downloaded files only`,
        },
    ];
}

/** Storage tab: what the local copy of the site holds, and the rules that shape it. */
export default async function SiteStoragePage({ params }: { params: Promise<{ id: string }> }) {
    const id = parseId((await params).id);
    const site = id ? await getSite(id) : null;
    if (!site) notFound();

    const [storage, rules] = await Promise.all([getSiteStorage(site.id), getStorageRules(site.id)]);
    const actionFor = compileRuleActions(rules);
    const rows = storage.largeFiles.map((file) => {
        const webPath = fromWebRoot(file.path, site.webRootPath);
        return {
            key: String(file.id),
            path: webPath ?? file.path,
            sizeBytes: file.sizeBytes,
            localOnly: file.localOnly,
            overLimit: file.overLimit,
            changed: file.changed,
            exclude: webPath ? { siteId: site.id, domain: site.domain, path: webPath } : undefined,
            rule: webPath ? actionFor(webPath) : null,
        };
    });

    return (
        <div className="space-y-4">
            {storage.stats && <StorageStats cards={statCards(storage.stats)} />}

            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
                <section className="flex min-w-0 flex-col gap-3 rounded-surface bg-card p-5">
                    <div>
                        <h2 className="text-sm font-semibold">Largest files</h2>
                        <p className="text-sm text-muted-foreground">
                            {storage.stats ? (
                                <>
                                    From the backup of{' '}
                                    <LocalDateTime value={storage.stats.measuredAt.toISOString()} />
                                    . Paths from the web root.
                                </>
                            ) : (
                                'No backup has measured this site yet: the next one will.'
                            )}
                        </p>
                    </div>
                    {rows.length > 0 && <LargeFilesTable rows={rows} />}
                </section>

                <SiteStorageRules
                    siteId={site.id}
                    domain={site.domain}
                    rules={storage.rules}
                    globalRules={storage.globalRules}
                />
            </div>
        </div>
    );
}
