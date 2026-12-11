import Link from 'next/link';
import { LocalDateTime } from '@/components/LocalDateTime';
import { Badge } from '@/components/ui/badge';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import type { InventoryChangeRow } from '@/lib/db';
import { changeSubject, changeTypeLabel } from '@/lib/format';

/** Said wherever inventory changes or watched paths are shown: none of it is a statement about the backups. */
export function LiveSiteNote() {
    return (
        <p className="text-sm text-muted-foreground">
            This describes the live site, not what the backups hold: a file listed here may be one
            the backups leave out.
        </p>
    );
}

/** What happened to what: `ADDED Plugin Forms 2.1.0 (forms)`, a path in monospace for a file or a folder. */
export function InventoryChangeLine({
    change,
}: {
    change: Pick<InventoryChangeRow, 'action' | 'type' | 'ref' | 'name' | 'version'>;
}) {
    return (
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
            <Badge variant={change.action === 'added' ? 'warning' : 'secondary'}>
                {change.action.toUpperCase()}
            </Badge>
            <span className="text-muted-foreground">{changeTypeLabel(change.type)}</span>
            <span className={change.name === null ? 'font-mono text-xs break-all' : 'font-medium'}>
                {changeSubject(change)}
            </span>
        </span>
    );
}

/** The inventory changes of one site or of all, newest first, with a site column when the rows come from several. */
export function InventoryChangesTable({
    changes,
    showSite,
}: {
    changes: InventoryChangeRow[];
    showSite: boolean;
}) {
    return (
        <div className="overflow-x-auto">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Change</TableHead>
                        {showSite && <TableHead>Site</TableHead>}
                        <TableHead>Found</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {changes.map((change) => (
                        <TableRow key={change.id}>
                            <TableCell>
                                <InventoryChangeLine change={change} />
                            </TableCell>
                            {showSite && (
                                <TableCell className="font-medium">
                                    <Link
                                        href={`/sites/${change.alert.site.id}/changes`}
                                        className="hover:underline"
                                    >
                                        {change.alert.site.domain}
                                    </Link>
                                </TableCell>
                            )}
                            <TableCell className="text-muted-foreground">
                                <LocalDateTime value={change.alert.createdAt.toISOString()} />
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </div>
    );
}
