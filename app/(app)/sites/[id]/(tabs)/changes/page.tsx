import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { InventoryChangesTable, LiveSiteNote } from '@/components/InventoryChangesTable';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { getSite, listInventoryChanges, listWatchedPaths } from '@/lib/db';
import { parseId } from '@/lib/validation';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Site changes' };

/** Changes listed before the older ones are left out. */
const CHANGES_SHOWN = 200;

/** Changes tab: what appeared and what went on the site from one inventory to the next, and the scripts and folders the inventory watches there. */
export default async function SiteChangesPage({ params }: { params: Promise<{ id: string }> }) {
    const id = parseId((await params).id);
    const site = id ? await getSite(id) : null;
    if (!site) notFound();

    const [changes, watched] = await Promise.all([
        listInventoryChanges({ siteId: site.id, limit: CHANGES_SHOWN }),
        listWatchedPaths(site.id),
    ]);

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader className="space-y-2">
                    <CardTitle className="text-base">Changes</CardTitle>
                    <p className="text-sm text-muted-foreground">
                        Plugins, themes, scripts and folders that appeared or went between two
                        inventories of the site. A new version is not a change. Each inventory that
                        finds some raises an alert.
                    </p>
                    <LiveSiteNote />
                </CardHeader>
                <CardContent className="p-0">
                    {changes.length === 0 ? (
                        <div className="py-8 text-center text-sm text-muted-foreground">
                            {site.inventoryAt
                                ? 'No change on record. A change is kept as long as its alert, which goes once acknowledged and past the retention of the backups.'
                                : 'No inventory yet: the first one is stored without being compared with anything.'}
                        </div>
                    ) : (
                        <InventoryChangesTable changes={changes} showSite={false} />
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader className="space-y-2">
                    <CardTitle className="text-base">
                        Watched paths{' '}
                        <span className="text-sm font-normal text-muted-foreground">
                            {watched.length}
                        </span>
                    </CardTitle>
                    <p className="text-sm text-muted-foreground">
                        Files a web server may run or obey (PHP scripts, .htaccess, .user.ini) at
                        the web root, in wp-content and at the root of plugins, mu-plugins, themes
                        and uploads, and the folders there that are not a plugin or a theme. The
                        stock files of WordPress are among them. Read by the inventory runs of the
                        live site, never by a backup. What was already there at the first reading
                        raised no alert: this list is where to look for it.
                    </p>
                </CardHeader>
                <CardContent className="p-0">
                    {watched.length === 0 ? (
                        <div className="py-8 text-center text-sm text-muted-foreground">
                            Nothing stored yet. The watched paths are read by an inventory run of
                            the live site, on WordPress sites.
                        </div>
                    ) : (
                        <div className="overflow-x-auto">
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead>Path</TableHead>
                                        <TableHead>Kind</TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {watched.map((entry) => (
                                        <TableRow key={entry.id}>
                                            <TableCell className="font-mono text-xs break-all">
                                                {entry.path}
                                            </TableCell>
                                            <TableCell>
                                                {entry.type === 'dir' ? (
                                                    <Badge variant="warning">FOLDER</Badge>
                                                ) : (
                                                    <span className="text-muted-foreground">
                                                        File
                                                    </span>
                                                )}
                                            </TableCell>
                                        </TableRow>
                                    ))}
                                </TableBody>
                            </Table>
                        </div>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
