import Link from 'next/link';
import { AcknowledgeButton } from '@/components/alerts/AcknowledgeButton';
import { InventoryChangeLine } from '@/components/InventoryChangesTable';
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
import type { AlertRow } from '@/lib/db';
import { alertTypeLabel } from '@/lib/format';

/** Changes listed under an inventory alert before the rest is left to the Changes tab of the site. */
const CHANGES_SHOWN = 10;

/** What the alert is about, in the words of its type when it carries no message of its own. */
function AlertDetail({ alert }: { alert: AlertRow }) {
    if (alert.type === 'inventory-changed') {
        const hidden = alert.changes.length - CHANGES_SHOWN;
        return (
            <div className="flex flex-col gap-1.5">
                {alert.changes.slice(0, CHANGES_SHOWN).map((change) => (
                    <InventoryChangeLine key={change.id} change={change} />
                ))}
                {hidden > 0 && (
                    <span className="text-xs text-muted-foreground">and {hidden} more</span>
                )}
                <span className="text-xs text-muted-foreground">
                    About the live site, not about its backups.
                </span>
            </div>
        );
    }
    if (alert.type === 'backup-interrupted') {
        return (
            <span className="text-sm">
                A server restart cut the backup short. The next scheduled run catches up.
            </span>
        );
    }
    return <span className="text-sm break-words">{alert.message ?? 'Unknown error'}</span>;
}

/** Where the mail of the alert stands, the reason included when it did not leave. */
function MailState({ alert }: { alert: AlertRow }) {
    switch (alert.mailStatus) {
        case 'sent':
            // The server took the mail but not for everybody.
            return alert.mailError ? (
                <span className="text-warning">Mail sent. {alert.mailError}</span>
            ) : (
                <span>Mail sent</span>
            );
        case 'failed':
            return <span className="text-destructive">Mail not sent: {alert.mailError}</span>;
        case 'pending':
            // Only the inventory changes wait for a recap; any other mail leaves as its alert is raised.
            if (alert.type !== 'inventory-changed') return <span>Mail being sent</span>;
            return alert.mailError ? (
                <span className="text-warning">
                    Mail waiting for the next recap, the last one failed: {alert.mailError}
                </span>
            ) : (
                <span>Mail waiting for the next recap</span>
            );
        default:
            return <span>No mail, its notification was off</span>;
    }
}

/** Where to read more: the changes of the site for an inventory change, its runs that did not end well otherwise. */
function detailLink(alert: AlertRow): { href: string; label: string } {
    if (alert.type === 'inventory-changed') {
        return { href: `/sites/${alert.site.id}/changes`, label: 'Changes' };
    }
    const kind = alert.type === 'inventory-failed' ? '&kind=inventory' : '';
    return { href: `/history?siteId=${alert.site.id}&view=issues${kind}`, label: 'History' };
}

/**
 * The alerts, newest first, two lines per row like the history: what happened and to which site, when and what became of the mail. `canAcknowledge` is the admin's: anyone else reads the list without closing anything.
 */
export function AlertsTable({
    alerts,
    canAcknowledge,
}: {
    alerts: AlertRow[];
    canAcknowledge: boolean;
}) {
    return (
        <div className="overflow-x-auto">
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Alert</TableHead>
                        <TableHead>Site</TableHead>
                        <TableHead>Raised</TableHead>
                        <TableHead />
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {alerts.map((alert) => {
                        const link = detailLink(alert);
                        const failed = alert.type.endsWith('-failed');
                        return (
                            <TableRow key={alert.id} className="align-top">
                                <TableCell className="whitespace-normal">
                                    <div className="flex flex-col items-start gap-2">
                                        <Badge variant={failed ? 'destructive' : 'warning'}>
                                            {alertTypeLabel(alert.type).toUpperCase()}
                                        </Badge>
                                        <AlertDetail alert={alert} />
                                    </div>
                                </TableCell>
                                <TableCell>
                                    <div className="flex flex-col gap-1">
                                        <Link
                                            href={`/sites/${alert.site.id}`}
                                            className="font-medium hover:underline"
                                        >
                                            {alert.site.domain}
                                        </Link>
                                        <Link
                                            href={link.href}
                                            className="text-xs text-muted-foreground hover:underline"
                                        >
                                            {link.label}
                                        </Link>
                                    </div>
                                </TableCell>
                                <TableCell className="whitespace-normal">
                                    <div className="flex flex-col gap-1">
                                        <LocalDateTime value={alert.createdAt.toISOString()} />
                                        <span className="text-xs text-muted-foreground">
                                            <MailState alert={alert} />
                                        </span>
                                    </div>
                                </TableCell>
                                <TableCell className="text-right">
                                    {alert.acknowledgedAt ? (
                                        <div className="flex flex-col gap-1 text-xs text-muted-foreground">
                                            <span>
                                                Acknowledged
                                                {alert.acknowledgedBy &&
                                                    ` by ${alert.acknowledgedBy.email}`}
                                            </span>
                                            <LocalDateTime
                                                value={alert.acknowledgedAt.toISOString()}
                                            />
                                        </div>
                                    ) : (
                                        canAcknowledge && (
                                            <AcknowledgeButton
                                                target={{ ids: [alert.id] }}
                                                label="Acknowledge"
                                            />
                                        )
                                    )}
                                </TableCell>
                            </TableRow>
                        );
                    })}
                </TableBody>
            </Table>
        </div>
    );
}
