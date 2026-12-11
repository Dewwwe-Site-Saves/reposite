import type { Metadata } from 'next';
import { InventoryChangesTable, LiveSiteNote } from '@/components/InventoryChangesTable';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { listInventoryChanges } from '@/lib/db';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = { title: 'Inventory changes' };

/** Changes listed before the older ones are left out. */
const CHANGES_SHOWN = 200;

/** What appeared and what went on every site from one inventory to the next, newest first. */
export default async function InventoryChangesPage() {
    const changes = await listInventoryChanges({ limit: CHANGES_SHOWN });

    return (
        <Card>
            <CardHeader className="space-y-2">
                <p className="text-sm text-muted-foreground">
                    Plugins, themes, scripts and folders that appeared or went between two
                    inventories of a site. A new version is not a change. Each inventory that finds
                    some raises an alert.
                </p>
                <LiveSiteNote />
            </CardHeader>
            <CardContent className="p-0">
                {changes.length === 0 ? (
                    <div className="py-16 text-center text-muted-foreground">
                        No change on record. A change is kept as long as its alert, which goes once
                        acknowledged and past the retention of the backups.
                    </div>
                ) : (
                    <InventoryChangesTable changes={changes} showSite={true} />
                )}
            </CardContent>
        </Card>
    );
}
